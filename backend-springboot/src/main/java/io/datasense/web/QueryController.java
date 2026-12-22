package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.EffectiveFields;
import io.datasense.engine.QueryEngine;
import io.datasense.engine.TableStore;
import io.datasense.model.AppModels.QueryResult;
import io.datasense.model.AppModels.QuerySpec;
import io.datasense.repo.AppRepository;
import io.datasense.repo.FieldOverrideRepository;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Consulta de agregación (Analizar). Equivale a routers/query.py.
 *
 * <p>Propaga la capa de {@code field_overrides} (rename/tipo/ocultar) por todo
 * el flujo: {@code /fields} devuelve identidad física + display + tipo efectivo
 * y excluye los ocultos del catálogo construible; {@code /query} resuelve SIEMPRE
 * por identidad física (el nombre de columna crudo que guardan las hojas) pero
 * respeta el tipo forzado para decidir la agregación. El rename es solo un alias
 * de presentación, así que renombrar NO rompe las hojas existentes.
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}")
public class QueryController {

    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final FieldOverrideRepository fieldOverrides;
    private final io.datasense.repo.MasterItemRepository masters;

    public QueryController(AppRepository apps, TableRepository tables, TableStore store,
                           FieldOverrideRepository fieldOverrides, io.datasense.repo.MasterItemRepository masters) {
        this.masters = masters;
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.fieldOverrides = fieldOverrides;
    }

    @PostMapping("/query")
    public QueryResult query(@PathVariable String appId, @RequestBody QuerySpec spec) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        Map<String, DataFrame> loaded = new HashMap<>();
        // tipos efectivos por tabla -> {campo físico -> tipo efectivo} y displays.
        Map<String, Map<String, String>> effectiveTypes = new HashMap<>();
        Map<String, Map<String, String>> displays = new HashMap<>();
        Map<String, String> idByName = new HashMap<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            String name = (String) row.get("name");
            String tableId = (String) row.get("id");
            idByName.put(name, tableId);
            DataFrame df = store.loadShared(appId, tableId);
            loaded.put(name, df);

            List<Map<String, Object>> overrides = fieldOverrides.list(appId, tableId);
            Map<String, String> typesByField = new LinkedHashMap<>();
            Map<String, String> displayByField = new LinkedHashMap<>();
            for (EffectiveFields.Field f : EffectiveFields.resolve(name, df, overrides)) {
                typesByField.put(f.sourceField(), f.type());
                displayByField.put(f.sourceField(), f.display());
            }
            effectiveTypes.put(name, typesByField);
            displays.put(name, displayByField);
        }
        QueryResult onDirect = directQuery(appId, spec, idByName, effectiveTypes, displays);
        if (onDirect != null) return onDirect;
        QueryResult onBig = bigQuery(appId, spec, idByName, effectiveTypes, displays);
        if (onBig != null) return onBig;
        addCalculated(appId, loaded, spec);
        try {
            // El motor degrada combinaciones imposibles (sum sobre texto -> count) sin lanzar 500.
            // Modelado de datos: relaciones explícitas, asociaciones automáticas activas y tablas de enlace.
            io.datasense.engine.DataModelService.Prepared prep = dataModels.prepare(appId, loaded);
            return QueryEngine.run(prep.tables(), spec, effectiveTypes, displays, prep.links());
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    /**
     * Distribución de una medida por grupo para el diagrama de caja y el de distribución: min, Q1, mediana, Q3, max,
     * media, bigotes y atípicos (1,5×IQR), calculados sobre todos los datos filtrados por las selecciones. Cuerpo igual
     * al de {@code /query}: {@code dimension} (el grupo), {@code measures[0]} (la medida), {@code detail} opcional
     * (campo en el que se evalúa la medida; sin él, cada fila es un punto) y {@code selections}. Con
     * {@code chart_type = "distribution"} cada grupo trae también {@code points} (hasta 600, ordenados).
     */
    @PostMapping("/query/distribution")
    public io.datasense.model.AppModels.DistributionResult distribution(@PathVariable String appId, @RequestBody QuerySpec spec) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        Map<String, DataFrame> loaded = new HashMap<>();
        Map<String, Map<String, String>> effectiveTypes = new HashMap<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            String name = (String) row.get("name");
            String tableId = (String) row.get("id");
            if (spec.measures() != null && !spec.measures().isEmpty() && name.equals(spec.measures().get(0).table()) && big.isBig(appId, tableId))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El diagrama de caja y el de distribución aún no están disponibles sobre tablas grandes.");
            if (spec.measures() != null && !spec.measures().isEmpty() && name.equals(spec.measures().get(0).table()) && directTables.isDirect(appId, tableId))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El diagrama de caja y el de distribución necesitan las filas y no están disponibles en consulta directa.");
            DataFrame df = store.loadShared(appId, tableId);
            loaded.put(name, df);
            Map<String, String> typesByField = new LinkedHashMap<>();
            for (EffectiveFields.Field f : EffectiveFields.resolve(name, df, fieldOverrides.list(appId, tableId)))
                typesByField.put(f.sourceField(), f.type());
            effectiveTypes.put(name, typesByField);
        }
        addCalculated(appId, loaded, spec);
        try {
            io.datasense.engine.DataModelService.Prepared prep = dataModels.prepare(appId, loaded);
            return QueryEngine.distribution(prep.tables(), spec, effectiveTypes, prep.links());
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    /**
     * Tabla grande (big data): la consulta de una sola tabla se calcula con DuckDB sobre TODAS las filas de sus
     * segmentos. {@code null} = no aplica (tabla normal, varias tablas o medida compuesta): se usa el motor en memoria.
     */
    private QueryResult bigQuery(String appId, QuerySpec spec, Map<String, String> idByName,
                                 Map<String, Map<String, String>> effectiveTypes, Map<String, Map<String, String>> displays) {
        if (spec.chained() || spec.distinctOnly()) return bigChain(appId, spec, idByName, effectiveTypes, displays);
        if (spec.measures() == null || spec.measures().isEmpty()) return null;
        String table = spec.measures().get(0).table();
        if (spec.measures().stream().anyMatch(m -> !java.util.Objects.equals(m.table(), table))) return null;
        if (spec.dimension() != null && !java.util.Objects.equals(spec.dimension().table(), table)) return null;
        if (spec.dimension2() != null && !java.util.Objects.equals(spec.dimension2().table(), table)) return null;
        String tableId = idByName.get(table);
        if (tableId == null || !big.isBig(appId, tableId)) return null;
        try { return big.query(appId, tableId, spec, effectiveTypes.get(table), displays.get(table)); }
        catch (java.sql.SQLException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo consultar la tabla grande: " + e.getMessage());
        }
    }

    /**
     * Tabla simple con varias dimensiones (o sin medidas) sobre una tabla grande: GROUP BY de todas las dimensiones en
     * DuckDB. Si el objeto mezcla la tabla grande con otra, o usa algo que este motor no resuelve, se avisa con un 400
     * claro en vez de quitar columnas en silencio. {@code null} = no hay tabla grande: se usa el motor en memoria.
     */
    private QueryResult bigChain(String appId, QuerySpec spec, Map<String, String> idByName,
                                 Map<String, Map<String, String>> effectiveTypes, Map<String, Map<String, String>> displays) {
        Set<String> refs = new java.util.LinkedHashSet<>();
        for (var d : spec.chainDims()) if (d.table() != null) refs.add(d.table());
        if (spec.measures() != null) spec.measures().forEach(m -> { if (m.table() != null) refs.add(m.table()); });
        String bigTable = null;
        for (String t : refs) { String id = idByName.get(t); if (id != null && big.isBig(appId, id)) { bigTable = t; break; } }
        if (bigTable == null) return null;
        if (refs.size() > 1)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Una tabla grande (Big data) no asocia tablas: este objeto mezcla campos de "
                    + String.join(" y ", refs.stream().map(s -> "«" + s + "»").toList()) + ". Usa campos de una sola tabla, o carga las tablas en memoria.");
        String tableId = idByName.get(bigTable);
        try { return big.query(appId, tableId, spec, effectiveTypes.get(bigTable), displays.get(bigTable)); }
        catch (java.sql.SQLException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo consultar la tabla grande: " + e.getMessage());
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.BigTables big;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.DataModelService dataModels;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.direct.DirectTables directTables;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.direct.DirectQueryService directQuery;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.ConnectionRepository connections;

    /** Config (sin enmascarar) de la conexión de una tabla directa. */
    @SuppressWarnings("unchecked")
    private Map<String, Object> directConfig(io.datasense.engine.direct.DirectTables.Meta meta) {
        Map<String, Object> conn = connections.getRaw(meta.connectionId()).orElseThrow(() -> new ResponseStatusException(HttpStatus.BAD_REQUEST,
                "La conexión «" + meta.connection() + "» de esta tabla en consulta directa ya no existe."));
        return (Map<String, Object>) conn.getOrDefault("config", Map.of());
    }

    private static ResponseStatusException directError(io.datasense.engine.direct.DirectException e) {
        return new ResponseStatusException(HttpStatus.valueOf(e.kind().status), e.getMessage());
    }

    /**
     * Consulta directa (Athena sin almacenar datos): si el objeto usa una tabla directa, la consulta se traduce a SQL de
     * agregación y se ejecuta en Athena. Mezclar la tabla directa con otra no se admite (no hay asociación entre ambas).
     * {@code null} = no aplica.
     */
    private QueryResult directQuery(String appId, QuerySpec spec, Map<String, String> idByName,
                                    Map<String, Map<String, String>> effectiveTypes, Map<String, Map<String, String>> displays) {
        java.util.Set<String> refs = new java.util.LinkedHashSet<>();
        if (spec.measures() != null) spec.measures().forEach(m -> { if (m.table() != null) refs.add(m.table()); });
        if (spec.dimension() != null && spec.dimension().table() != null) refs.add(spec.dimension().table());
        if (spec.dimension2() != null && spec.dimension2().table() != null) refs.add(spec.dimension2().table());
        for (var d : spec.chainDims()) if (d.table() != null) refs.add(d.table());
        String direct = null;
        for (String t : refs) { String id = idByName.get(t); if (id != null && directTables.isDirect(appId, id)) { direct = t; break; } }
        if (direct == null) return null;
        if (refs.size() > 1)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La consulta directa no asocia tablas: este objeto mezcla campos de "
                    + String.join(" y ", refs.stream().map(s -> "«" + s + "»").toList()) + ". Usa campos de una sola tabla, o carga las tablas en memoria o en Big data.");
        io.datasense.engine.direct.DirectTables.Meta meta = directTables.meta(appId, idByName.get(direct));
        if (meta == null) return null;
        try { return directQuery.query(meta, directConfig(meta), spec, effectiveTypes.get(direct), displays.get(direct)); }
        catch (io.datasense.engine.direct.DirectException e) { throw directError(e); }
    }

    /** Dimensiones calculadas maestras de la app: [{table, field, expr}]. */
    private List<Map<String, Object>> calculatedMasters(String appId) {
        List<Map<String, Object>> out = new java.util.ArrayList<>();
        for (Map<String, Object> m : masters.list(appId, "dimension")) {
            if (m.get("resolved") instanceof Map<?, ?> r && r.get("expr") != null && r.get("table") != null && r.get("field") != null) {
                out.add(Map.of("table", String.valueOf(r.get("table")), "field", String.valueOf(r.get("field")), "expr", String.valueOf(r.get("expr"))));
            }
        }
        return out;
    }

    /**
     * Añade a cada tabla las columnas de las dimensiones calculadas: las maestras (así sus valores se pueden
     * seleccionar y filtrar desde cualquier objeto) y las de la propia consulta si vienen con {@code expr}.
     * Una maestra solo se evalúa si la consulta la nombra (selección, dimensión, detalle o fórmula de una medida):
     * evaluar la expresión por fila de cada dimensión calculada en cada consulta era un coste innecesario.
     */
    private void addCalculated(String appId, Map<String, DataFrame> loaded, QuerySpec spec) {
        StringBuilder blob = new StringBuilder();
        if (spec.selections() != null) spec.selections().keySet().forEach(k -> blob.append('\u0001').append(k));
        List<io.datasense.model.AppModels.FieldRef> refs = new java.util.ArrayList<>(java.util.Arrays.asList(spec.dimension(), spec.dimension2(), spec.detail()));
        if (spec.dimensions() != null) refs.addAll(spec.dimensions());
        for (var d : refs)
            if (d != null) blob.append('\u0001').append(d.field());
        if (spec.measures() != null) for (var m : spec.measures()) blob.append('\u0001').append(m.field()).append(m.formula()).append(m.parts());
        addCalculated(appId, loaded, blob.toString(), refs.toArray(new io.datasense.model.AppModels.FieldRef[0]));
    }

    private void addCalculated(String appId, Map<String, DataFrame> loaded, String blob, io.datasense.model.AppModels.FieldRef... refs) {
        List<Map<String, Object>> calc = new java.util.ArrayList<>();
        for (Map<String, Object> c : calculatedMasters(appId)) if (blob.contains((String) c.get("field"))) calc.add(c);
        for (var ref : refs)
            if (ref != null && ref.expr() != null && !ref.expr().isBlank())
                calc.add(Map.of("table", ref.table(), "field", ref.field(), "expr", ref.expr()));
        for (Map<String, Object> c : calc) {
            String t = (String) c.get("table");
            DataFrame df = loaded.get(t);
            if (df == null) continue;
            try { loaded.put(t, io.datasense.engine.Expressions.withCalculated(df, (String) c.get("field"), (String) c.get("expr"))); }
            catch (RuntimeException ignored) { /* expresión inválida: la dimensión queda vacía, no rompe la hoja */ }
        }
    }

    /**
     * Campos candidatos con la capa de overrides aplicada. Cada campo conserva su
     * IDENTIDAD física en {@code field} y expone el {@code display} (rename o
     * físico). El rol (dimensión/medida) se decide por el TIPO EFECTIVO: number
     * -> medidas; text/date -> dimensiones. Los ocultos se EXCLUYEN del catálogo.
     */
    @GetMapping("/fields")
    public Map<String, Object> fields(@PathVariable String appId) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        List<Map<String, Object>> dims = new java.util.ArrayList<>();
        List<Map<String, Object>> meas = new java.util.ArrayList<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            String tableName = (String) row.get("name");
            String tableId = (String) row.get("id");
            DataFrame df = store.loadShared(appId, tableId);
            List<Map<String, Object>> overrides = fieldOverrides.list(appId, tableId);
            for (EffectiveFields.Field f : EffectiveFields.resolve(tableName, df, overrides)) {
                if (f.hidden()) continue; // oculto: fuera del catálogo construible
                Map<String, Object> cand = new LinkedHashMap<>();
                cand.put("table", tableName);
                cand.put("field", f.sourceField());   // identidad física estable
                cand.put("display", f.display());      // alias de presentación
                cand.put("type", f.type());            // tipo efectivo
                if (directTables.isDirect(appId, tableId)) cand.put("direct", true); // consulta directa (Athena)
                if (EffectiveFields.isMeasureType(f.type())) meas.add(cand); else dims.add(cand);
            }
        }
        return Map.of("dimensions", dims, "measures", meas);
    }

    /**
     * Valores distintos de un campo con su estado asociativo (panel de filtrado y desplegable de la barra de filtros).
     * Body: {@code {field, selections?, table?, expr?}}. Cada valor sale como {@code {value, state}} con
     * {@code selected} (seleccionado), {@code possible} (compatible con las demás selecciones),
     * {@code alternative} (este campo tiene selección y el valor la cambiaría sin romper las demás) o
     * {@code excluded} (incompatible con las selecciones de los otros campos). Las selecciones de TODOS los campos se
     * propagan entre las tablas asociadas por sus campos comunes, igual que en {@code /query}.
     * Resuelve por identidad física; si llega un display de un campo renombrado, lo mapea a su columna física.
     */
    @PostMapping("/fields/values")
    @SuppressWarnings("unchecked")
    public Map<String, Object> fieldValues(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        String field = String.valueOf(body.get("field"));
        Map<String, List<Object>> selections = new LinkedHashMap<>();
        if (body.get("selections") instanceof Map<?, ?> sm)
            for (Map.Entry<?, ?> e : sm.entrySet())
                if (e.getValue() instanceof List<?> l && !l.isEmpty()) selections.put(String.valueOf(e.getKey()), new java.util.ArrayList<Object>(l));

        // Tablas del app (con la capa de overrides para resolver un display renombrado a su campo físico).
        Map<String, DataFrame> loaded = new LinkedHashMap<>();
        Map<String, String> idByName = new HashMap<>();
        String physical = field;
        boolean found = false;
        List<Map<String, Object>> rows = tables.listTables(appId);
        for (Map<String, Object> row : rows) {
            String name = (String) row.get("name"), tableId = (String) row.get("id");
            DataFrame df = store.loadShared(appId, tableId);
            loaded.put(name, df);
            idByName.put(name, tableId);
            if (df.indexOf(field) >= 0) found = true;
        }
        if (!found) {
            outer:
            for (Map<String, Object> row : rows) {
                String name = (String) row.get("name"), tableId = (String) row.get("id");
                for (EffectiveFields.Field f : EffectiveFields.resolve(name, loaded.get(name), fieldOverrides.list(appId, tableId)))
                    if (field.equals(f.display())) { physical = f.sourceField(); break outer; }
            }
        }

        // ¿Es una dimensión calculada (maestra, o enviada con su expresión)? Se añade como columna de su tabla.
        io.datasense.model.AppModels.FieldRef extra = null;
        Map<String, Object> calc = null;
        for (Map<String, Object> c : calculatedMasters(appId)) if (field.equals(c.get("field"))) { calc = c; break; }
        if (calc == null && body.get("expr") != null && body.get("table") != null)
            calc = Map.of("table", String.valueOf(body.get("table")), "field", field, "expr", String.valueOf(body.get("expr")));
        if (calc != null && loaded.containsKey((String) calc.get("table"))) {
            try {
                loaded.put((String) calc.get("table"), io.datasense.engine.Expressions.withCalculated(loaded.get((String) calc.get("table")), field, (String) calc.get("expr")));
            } catch (RuntimeException e) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Dimensión calculada no válida: " + e.getMessage());
            }
        }
        // Otras dimensiones calculadas maestras que intervienen en las selecciones.
        StringBuilder blob = new StringBuilder();
        selections.keySet().forEach(k -> blob.append('\u0001').append(k));
        addCalculated(appId, loaded, blob.toString());

        // Consulta directa: SELECT DISTINCT en Athena con las selecciones de las demás, tope y búsqueda en el servidor.
        for (Map<String, Object> row : rows) {
            String tableId = (String) row.get("id");
            DataFrame df = loaded.get((String) row.get("name"));
            if (df.indexOf(physical) < 0 || !directTables.isDirect(appId, tableId)) continue;
            io.datasense.engine.direct.DirectTables.Meta meta = directTables.meta(appId, tableId);
            if (meta == null) continue;
            int limit = body.get("limit") instanceof Number n ? n.intValue() : 1000;
            String search = body.get("search") == null ? "" : String.valueOf(body.get("search"));
            try { return directQuery.values(meta, directConfig(meta), physical, selections, search, limit); }
            catch (io.datasense.engine.direct.DirectException e) { throw directError(e); }
        }

        // Tabla grande: los valores salen de TODAS las filas (no solo de la muestra), con las selecciones de su tabla.
        for (Map<String, Object> row : rows) {
            String tableId = (String) row.get("id");
            DataFrame df = loaded.get((String) row.get("name"));
            if (df.indexOf(physical) < 0 || !big.isBig(appId, tableId)) continue;
            try {
                Map<String, List<Object>> others = new LinkedHashMap<>(selections);
                others.remove(physical);
                List<Object> own = selections.get(physical);
                Set<String> chosen = new java.util.HashSet<>();
                if (own != null) own.forEach(o -> chosen.add(String.valueOf(o)));
                Set<String> possible = new java.util.HashSet<>();
                for (Map<String, Object> v : big.values(appId, tableId, physical, others, 50_000)) possible.add(String.valueOf(v.get("value")));
                List<Map<String, Object>> vals = new java.util.ArrayList<>();
                for (Map<String, Object> v : big.values(appId, tableId, physical, null, 50_000)) {
                    if (v.get("value") == null || String.valueOf(v.get("value")).isBlank()) continue;
                    String s = String.valueOf(v.get("value"));
                    String state = chosen.contains(s) ? "selected"
                            : possible.contains(s) ? (chosen.isEmpty() ? "possible" : "alternative") : "excluded";
                    vals.add(Map.of("value", s, "state", state));
                }
                return Map.of("field", field, "values", vals);
            } catch (java.sql.SQLException e) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo leer la tabla grande: " + e.getMessage());
            }
        }
        io.datasense.engine.DataModelService.Prepared prep = dataModels.prepare(appId, loaded);
        return Map.of("field", field, "values", QueryEngine.fieldStates(prep.tables(), physical, selections, prep.links()));
    }

    private void addCalculated(String appId, Map<String, DataFrame> loaded, String blob) {
        addCalculated(appId, loaded, blob, new io.datasense.model.AppModels.FieldRef[0]);
    }
}
