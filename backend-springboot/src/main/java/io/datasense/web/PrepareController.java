package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.DataModel;
import io.datasense.engine.DataModelService;
import io.datasense.engine.TableStore;
import io.datasense.engine.prepare.PrepareEngine;
import io.datasense.engine.prepare.PrepareService;
import io.datasense.repo.AppRepository;
import io.datasense.repo.PrepareRepository;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * «Preparar datos» (pasos aplicados estilo Power Query) bajo {@code /api/v1/apps/{appId}/prepare}: lista de tablas,
 * pasos de una tabla, vista previa, aplicar, restablecer y unificar tablas relacionadas en el Modelado de datos.
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}/prepare")
public class PrepareController {

    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final PrepareService prep;
    private final DataModelService models;

    public PrepareController(AppRepository apps, TableRepository tables, TableStore store, PrepareService prep, DataModelService models) {
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.prep = prep;
        this.models = models;
    }

    @GetMapping
    public List<Map<String, Object>> list(@PathVariable String appId) {
        requireApp(appId);
        Map<String, PrepareRepository.Row> rows = new HashMap<>();
        for (var r : prep.rows(appId)) rows.put(r.tableId(), r);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> t : tables.listTables(appId)) {
            String id = String.valueOf(t.get("id"));
            if (!prep.hasData(appId, id)) continue; // big data / consulta directa: sin dato local que preparar
            out.add(summary(appId, t, rows.get(id)));
        }
        return out;
    }

    @GetMapping("/{tableId}")
    public Map<String, Object> get(@PathVariable String appId, @PathVariable String tableId) {
        Map<String, Object> t = requireTable(appId, tableId);
        PrepareRepository.Row r = prep.row(tableId).orElse(null);
        Map<String, Object> out = summary(appId, t, r);
        out.put("steps", r == null ? List.of() : PrepareService.parse(r.stepsJson()));
        Map<String, Object> source = new LinkedHashMap<>();
        Map<String, Object> pv = prep.preview(appId, tableId, List.of(), 200);
        source.put("columns", pv.get("columns"));
        source.put("rows", rowCount(appId, tableId, true));
        out.put("source", source);
        return out;
    }

    @PutMapping("/{tableId}/steps")
    public Map<String, Object> saveSteps(@PathVariable String appId, @PathVariable String tableId, @RequestBody Map<String, Object> body) {
        requireTable(appId, tableId);
        try {
            return Map.of("steps", prep.saveSteps(appId, tableId, steps(body)));
        } catch (PrepareEngine.StepError e) { throw bad(e.getMessage()); }
    }

    @PostMapping("/{tableId}/preview")
    public Map<String, Object> preview(@PathVariable String appId, @PathVariable String tableId,
                                       @RequestBody(required = false) Map<String, Object> body) {
        requireTable(appId, tableId);
        Map<String, Object> b = body == null ? Map.of() : body;
        List<Map<String, Object>> steps = b.containsKey("steps") ? steps(b) : prep.steps(tableId);
        int limit = b.get("limit") instanceof Number n ? n.intValue() : 200;
        try {
            // Con «offset» la vista recorre TODAS las filas y se pagina; sin él es una muestra rápida (primeras 20.000).
            if (b.get("offset") instanceof Number o) return prep.page(appId, tableId, steps, o.intValue(), limit);
            return prep.preview(appId, tableId, steps, limit);
        } catch (PrepareEngine.StepError e) { throw bad(e.getMessage()); }
    }

    @org.springframework.beans.factory.annotation.Autowired
    private ScriptMirror mirror;

    private Map<String, String> tableNames(String appId) {
        Map<String, String> m = new HashMap<>();
        for (Map<String, Object> t : tables.listTables(appId)) m.put(String.valueOf(t.get("id")), String.valueOf(t.get("name")));
        return m;
    }

    @PostMapping("/{tableId}/apply")
    public Map<String, Object> apply(@PathVariable String appId, @PathVariable String tableId) {
        Map<String, Object> t = requireTable(appId, tableId);
        Map<String, Object> res;
        try {
            res = prep.apply(appId, tableId);
        } catch (PrepareEngine.StepError e) { throw bad(e.getMessage()); }
        // El script refleja los pasos aplicados (bloque #preparar): se reaplican solos en cada carga.
        mirror.syncPrepare(appId, String.valueOf(t.get("name")), prep.steps(tableId), null, tableNames(appId));
        return res;
    }

    @PostMapping("/{tableId}/reset")
    public Map<String, Object> reset(@PathVariable String appId, @PathVariable String tableId,
                                     @RequestParam(name = "keep_steps", defaultValue = "false") boolean keepSteps) {
        Map<String, Object> t = requireTable(appId, tableId);
        prep.reset(appId, tableId, keepSteps);
        mirror.syncPrepare(appId, String.valueOf(t.get("name")), List.of(), null, null);
        return Map.of("ok", true, "keep_steps", keepSteps);
    }

    /**
     * Une en UNA tabla las tablas elegidas siguiendo las relaciones explícitas del Modelado de datos (como «Combinar
     * consultas» de Power BI). Body: {@code {name, tables:[ids], kind: left|inner|full, replace}}.
     */
    @PostMapping("/unify")
    @SuppressWarnings("unchecked")
    public Map<String, Object> unify(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        String name = body.get("name") == null ? "" : String.valueOf(body.get("name")).trim();
        if (name.isEmpty()) throw bad("Escribe el nombre de la tabla nueva.");
        List<String> ids = DataModel.strings(body.get("tables"));
        if (ids.size() < 2) throw bad("Elige al menos dos tablas relacionadas.");
        String kind = body.get("kind") == null ? "left" : String.valueOf(body.get("kind"));
        if (!Set.of("left", "inner", "full").contains(kind)) throw bad("Tipo de unión inválido: «" + kind + "» (left, inner o full).");
        boolean replace = Boolean.TRUE.equals(body.get("replace"));

        Map<String, String> idToName = new LinkedHashMap<>();
        for (Map<String, Object> t : tables.listTables(appId)) idToName.put(String.valueOf(t.get("id")), String.valueOf(t.get("name")));
        for (String id : ids) if (!idToName.containsKey(id)) throw bad("No existe la tabla «" + id + "» en esta app.");
        if (idToName.containsValue(name)) throw bad("Ya existe una tabla llamada «" + name + "».");
        Map<String, String> nameToId = new HashMap<>();
        ids.forEach(id -> nameToId.put(idToName.get(id), id));

        // Relaciones explícitas activas entre las tablas elegidas.
        Map<String, Object> doc = models.doc(appId);
        List<Map<String, Object>> rels = new ArrayList<>();
        if (doc.get("relations") instanceof List<?> l) for (Object o : l) if (o instanceof Map<?, ?> m) {
            Map<String, Object> r = (Map<String, Object>) m;
            if (Boolean.FALSE.equals(r.get("active")) || "deleted".equals(r.get("state"))) continue;
            if (nameToId.containsKey(String.valueOf(r.get("from_table"))) && nameToId.containsKey(String.valueOf(r.get("to_table")))) rels.add(r);
        }

        // Recorre el grafo desde la primera tabla y encadena un paso «merge» por cada tabla alcanzada.
        Set<String> joined = new LinkedHashSet<>(List.of(idToName.get(ids.get(0))));
        List<Map<String, Object>> steps = new ArrayList<>();
        boolean grew = true;
        while (grew && joined.size() < ids.size()) {
            grew = false;
            for (Map<String, Object> r : rels) {
                String a = String.valueOf(r.get("from_table")), b = String.valueOf(r.get("to_table"));
                List<String> af = fields(r, "from"), bf = fields(r, "to");
                String inside, outside; List<String> lk, rk;
                if (joined.contains(a) && !joined.contains(b)) { inside = a; outside = b; lk = af; rk = bf; }
                else if (joined.contains(b) && !joined.contains(a)) { inside = b; outside = a; lk = bf; rk = af; }
                else continue;
                Map<String, Object> params = new LinkedHashMap<>();
                params.put("with_table", outside); // por nombre: la receta sigue valiendo aunque la recarga cambie los ids
                params.put("left_keys", lk);
                params.put("right_keys", rk);
                params.put("kind", kind);
                steps.add(Map.of("id", "u" + steps.size(), "type", "merge", "enabled", true, "params", params));
                joined.add(outside);
                grew = true;
            }
        }
        if (joined.size() < ids.size()) {
            List<String> miss = ids.stream().map(idToName::get).filter(n -> !joined.contains(n)).toList();
            throw bad("Estas tablas no están relacionadas con las demás en «Modelado de datos»: " + String.join(", ", miss) + ".");
        }

        DataFrame df;
        List<AutoCloseable> closers = new ArrayList<>();
        try {
            PrepareEngine.Flow first = PrepareService.open(store.csvPath(appId, ids.get(0)), 0, closers);
            df = PrepareService.drain(PrepareEngine.build(first, steps, prep.ctx(appId, closers), false, new ArrayList<>()));
        } catch (PrepareEngine.StepError e) {
            throw bad(e.getMessage());
        } finally {
            for (AutoCloseable c : closers) try { c.close(); } catch (Exception ignored) {}
        }
        Map<String, Object> created = tables.createTable(appId, name, "Preparar datos: unión de " + String.join(", ", joined),
                PrepareService.profiles(df));
        String newId = String.valueOf(created.get("id"));
        store.save(appId, newId, df);
        prep.saveRecipe(appId, newId, idToName.get(ids.get(0)), steps);

        List<String> retired = new ArrayList<>();
        if (replace) {
            var dest = store.backupRoot().resolve("tablas-retiradas").resolve(appId);
            for (String id : ids) {
                try { store.moveToBackup(appId, id, dest); } catch (Exception e) { throw bad("No se pudo respaldar «" + idToName.get(id) + "»: " + e.getMessage()); }
                tables.deleteTable(id);
                retired.add(idToName.get(id));
            }
            models.forgetTables(appId, retired);
        }
        mirror.syncPrepare(appId, name, steps, "Tabla creada uniendo " + String.join(" + ", joined) + " (" + kind + ") por sus relaciones del Modelado"
                + (replace ? "; las originales se retiraron del modelo." : "."), idToName);
        for (String r : retired) mirror.syncPrepare(appId, r, List.of(), null, null);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("table_id", newId);
        out.put("name", name);
        out.put("rows", df.rowCount());
        out.put("columns", df.columns().size());
        out.put("joined", new ArrayList<>(joined));
        out.put("retired", retired);
        return out;
    }

    /* ------------------------------ Utilidades ------------------------------ */

    private Map<String, Object> summary(String appId, Map<String, Object> t, PrepareRepository.Row r) {
        String id = String.valueOf(t.get("id"));
        List<Map<String, Object>> steps = r == null ? List.of() : PrepareService.parse(r.stepsJson());
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("table_id", id);
        m.put("name", t.get("name"));
        m.put("rows", rowCount(appId, id, false));
        m.put("columns", tables.listColumns(id).size());
        m.put("steps_count", steps.size());
        m.put("state", r == null ? "none" : r.state());
        m.put("applied_at", r == null ? null : r.appliedAt());
        m.put("dirty", r != null && "draft".equals(r.state()) && !steps.isEmpty());
        return m;
    }

    private Integer rowCount(String appId, String tableId, boolean source) {
        try {
            if (source && java.nio.file.Files.exists(store.rawPath(appId, tableId))) {
                try (var lines = java.nio.file.Files.lines(store.rawPath(appId, tableId))) { return (int) Math.max(0, lines.count() - 1); }
            }
            return store.loadShared(appId, tableId).rowCount();
        } catch (Exception e) {
            return null;
        }
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> steps(Map<String, Object> body) {
        Object s = body.get("steps");
        if (s == null) return new ArrayList<>();
        if (!(s instanceof List<?> l)) throw bad("«steps» debe ser una lista de pasos.");
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object o : l) { if (!(o instanceof Map<?, ?>)) throw bad("Cada paso debe ser un objeto {id, type, enabled, params}."); out.add((Map<String, Object>) o); }
        return out;
    }

    private static List<String> fields(Map<String, Object> r, String side) {
        List<String> f = DataModel.strings(r.get(side + "_fields"));
        return f.isEmpty() ? DataModel.strings(r.get(side + "_field")) : f;
    }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }

    private Map<String, Object> requireTable(String appId, String tableId) {
        requireApp(appId);
        Map<String, Object> t = tables.listTables(appId).stream().filter(x -> tableId.equals(String.valueOf(x.get("id")))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Tabla no encontrada: " + tableId));
        if (!prep.hasData(appId, tableId)) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "La tabla «" + t.get("name") + "» no tiene datos locales (big data o consulta directa) y no se puede preparar aquí.");
        return t;
    }

    private static ResponseStatusException bad(String m) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, m); }
}
