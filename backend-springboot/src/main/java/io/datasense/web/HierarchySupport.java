package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.TableStore;
import io.datasense.repo.MasterItemRepository;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Dimensiones jerárquicas (drill-down). Se guardan como un elemento maestro {@code kind = dimension} cuyo
 * {@code resolved_json} es {@code {hierarchy: true, table, field, levels: [{table, field, expr?}]}}; {@code table/field}
 * repiten el primer nivel para que los consumidores de dimensiones maestras sigan funcionando. Es el ÚNICO almacén:
 * lo usan «Elementos maestros» y la «Capa de negocio» (que lo expone como su colección {@code hierarchies}).
 */
@Component
public class HierarchySupport {

    private final MasterItemRepository items;
    private final TableRepository tables;
    private final TableStore store;

    public HierarchySupport(MasterItemRepository items, TableRepository tables, TableStore store) {
        this.items = items;
        this.tables = tables;
        this.store = store;
    }

    public static boolean isHierarchy(Map<String, Object> masterItem) {
        return "dimension".equals(masterItem.get("kind"))
                && masterItem.get("resolved") instanceof Map<?, ?> r && Boolean.TRUE.equals(r.get("hierarchy"));
    }

    /** Texto de «expression» de la maestra: «País > Departamento > Ciudad». */
    public static String expressionOf(List<Map<String, Object>> levels) {
        List<String> names = new ArrayList<>();
        for (Map<String, Object> l : levels) names.add(String.valueOf(l.get("field")));
        return String.join(" > ", names);
    }

    /**
     * Resuelve los niveles pedidos (nombres de campo, {@code "Tabla.Campo"} u objetos {@code {table, field}}) contra los datos
     * de la app. Mínimo 2 niveles, sin repetidos; cada campo debe existir (o ser una dimensión calculada maestra).
     */
    public List<Map<String, Object>> resolveLevels(String appId, Object raw, String exceptId) {
        if (!(raw instanceof List<?> list) || list.size() < 2)
            throw bad("Una dimensión jerárquica necesita al menos 2 niveles, de lo general a lo específico.");
        Map<String, List<String>> idx = new LinkedHashMap<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            DataFrame df = store.loadShared(appId, (String) row.get("id"));
            for (String col : df.columns()) idx.computeIfAbsent(col, k -> new ArrayList<>()).add((String) row.get("name"));
        }
        Map<String, Map<String, Object>> calc = new LinkedHashMap<>();
        for (Map<String, Object> m : items.list(appId, "dimension")) {
            if (m.get("id").equals(exceptId) || isHierarchy(m)) continue;
            if (m.get("resolved") instanceof Map<?, ?> r && r.get("expr") != null && r.get("table") != null && r.get("field") != null) {
                Map<String, Object> c = new LinkedHashMap<>();
                c.put("table", String.valueOf(r.get("table")));
                c.put("field", String.valueOf(r.get("field")));
                c.put("expr", String.valueOf(r.get("expr")));
                calc.put(String.valueOf(r.get("field")).toLowerCase(), c);
            }
        }
        List<Map<String, Object>> out = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (Object o : list) {
            String table = null, field;
            if (o instanceof Map<?, ?> m) { field = m.get("field") == null ? "" : String.valueOf(m.get("field")).strip(); table = m.get("table") == null ? null : String.valueOf(m.get("table")); }
            else field = o == null ? "" : String.valueOf(o).strip();
            if (field.isEmpty()) throw bad("Hay un nivel sin campo.");
            Map<String, Object> level = new LinkedHashMap<>();
            String hit = null;
            for (String k : idx.keySet()) if (k.equals(field)) { hit = k; break; }
            if (hit == null) for (String k : idx.keySet()) if (k.equalsIgnoreCase(field)) { hit = k; break; }
            if (hit != null) {
                List<String> inTables = idx.get(hit);
                level.put("table", table != null && inTables.contains(table) ? table : inTables.get(0));
                level.put("field", hit);
            } else if (calc.containsKey(field.toLowerCase())) {
                level.putAll(calc.get(field.toLowerCase()));
            } else {
                int dot = field.indexOf('.');
                String t = dot > 0 ? field.substring(0, dot) : null, f = dot > 0 ? field.substring(dot + 1) : null;
                if (t != null && idx.containsKey(f) && idx.get(f).contains(t)) { level.put("table", t); level.put("field", f); }
                else throw bad("El campo «" + field + "» no existe en los datos de la app.");
            }
            if (!seen.add(String.valueOf(level.get("field")).toLowerCase()))
                throw bad("El campo «" + level.get("field") + "» está repetido: cada nivel debe ser distinto.");
            out.add(level);
        }
        return out;
    }

    public Map<String, Object> resolved(List<Map<String, Object>> levels) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("hierarchy", true);
        r.put("table", levels.get(0).get("table"));
        r.put("field", levels.get(0).get("field"));
        r.put("levels", levels);
        return r;
    }

    public Map<String, Object> create(String appId, String name, String description, Object rawLevels, String author) {
        String n = name == null ? "" : name.strip();
        if (n.isEmpty()) throw bad("Escribe un nombre para la jerarquía.");
        uniqueName(appId, n, null);
        List<Map<String, Object>> levels = resolveLevels(appId, rawLevels, null);
        return items.create(appId, "dimension", n, expressionOf(levels), blankToNull(description), resolved(levels), author);
    }

    public Map<String, Object> update(String appId, String itemId, String name, String description, Object rawLevels, String author, String message) {
        String n = name == null ? "" : name.strip();
        if (n.isEmpty()) throw bad("Escribe un nombre para la jerarquía.");
        uniqueName(appId, n, itemId);
        List<Map<String, Object>> levels = resolveLevels(appId, rawLevels, itemId);
        return items.update(itemId, n, expressionOf(levels), blankToNull(description), resolved(levels), author, message)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Elemento maestro no encontrado: " + itemId));
    }

    private void uniqueName(String appId, String name, String exceptId) {
        for (Map<String, Object> m : items.list(appId, "dimension"))
            if (!m.get("id").equals(exceptId) && isHierarchy(m) && String.valueOf(m.get("name")).equalsIgnoreCase(name))
                throw bad("Ya existe una dimensión jerárquica llamada «" + name + "».");
    }

    /** Vista de una jerarquía maestra para la capa de negocio: {id, name, description, levels:[campo…], masterId}. */
    @SuppressWarnings("unchecked")
    public static Map<String, Object> toLogical(Map<String, Object> m) {
        Map<String, Object> h = new LinkedHashMap<>();
        h.put("id", m.get("id"));
        h.put("masterId", m.get("id"));
        h.put("name", m.get("name"));
        h.put("description", m.get("description"));
        List<String> names = new ArrayList<>();
        for (Object l : (List<Object>) ((Map<String, Object>) m.get("resolved")).getOrDefault("levels", List.of()))
            if (l instanceof Map<?, ?> lm) names.add(String.valueOf(lm.get("field")));
        h.put("levels", names);
        return h;
    }

    private static String blankToNull(String s) { return s == null || s.isBlank() ? null : s.strip(); }

    private static ResponseStatusException bad(String msg) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, msg); }
}
