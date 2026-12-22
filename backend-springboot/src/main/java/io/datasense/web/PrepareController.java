package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.DataModel;
import io.datasense.engine.DataModelService;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.ScriptSqlEdit;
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
import java.util.HashSet;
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
        String text;
        try { text = scriptText(appId); } catch (RuntimeException e) { text = ""; }
        for (Map<String, Object> t : tables.listTables(appId)) {
            String id = String.valueOf(t.get("id"));
            if (!prep.hasData(appId, id)) continue; // big data / consulta directa: sin dato local que preparar
            Map<String, Object> m = summary(appId, t, rows.get(id));
            // own_block: tiene su propio CREATE TABLE en el script (se puede duplicar, referenciar, renombrar y eliminar desde «⋮»).
            m.put("own_block", scriptMode(appId, t) && connections.tableSources(appId).get(id) == null);
            // used_by: tablas cuyo SELECT la lee (no se puede eliminar mientras tenga alguna).
            List<String> deps;
            try { deps = ScriptSqlEdit.dependents(text, String.valueOf(t.get("name"))); } catch (RuntimeException e) { deps = List.of(); }
            m.put("used_by", deps);
            out.add(m);
        }
        return out;
    }

    @GetMapping("/{tableId}")
    public Map<String, Object> get(@PathVariable String appId, @PathVariable String tableId) {
        Map<String, Object> t = requireTable(appId, tableId);
        PrepareRepository.Row r = prep.row(tableId).orElse(null);
        Map<String, Object> out = summary(appId, t, r);
        out.put("steps", r == null ? List.of() : PrepareService.parse(r.stepsJson()));
        boolean sm = scriptMode(appId, t);
        out.put("mode", sm ? "script" : "legacy");
        if (sm) {
            List<Map<String, Object>> ss = new ArrayList<>();
            for (var s : ScriptSqlEdit.describe(scriptText(appId), String.valueOf(t.get("name")))) ss.add(s.toMap());
            out.put("script_steps", ss);
        } else {
            out.put("mode_reason", "Esta tabla viene de una cápsula, de big data o de consulta directa (o su bloque no es un CREATE TABLE en SQL): sus pasos se guardan aparte y se reaplican al cargar.");
        }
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

    @org.springframework.beans.factory.annotation.Autowired @org.springframework.context.annotation.Lazy
    private ScriptController scripts;
    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.ConnectionRepository connections;
    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.CalculatedFieldRepository calcFields;

    private Map<String, String> tableNames(String appId) {
        Map<String, String> m = new HashMap<>();
        for (Map<String, Object> t : tables.listTables(appId)) m.put(String.valueOf(t.get("id")), String.valueOf(t.get("name")));
        return m;
    }

    /* ------------------------------ El script manda ------------------------------ */

    private String scriptText(String appId) { return String.valueOf(scripts.get(appId).get("text")); }

    /**
     * «script»: la tabla tiene su bloque {@code CREATE TABLE} en el script (de un archivo, de otra tabla o de una conexión con
     * {@code USE CONNECTION}); Preparar datos escribe SQL en ese bloque. «legacy»: cápsula, big data o consulta directa (o su bloque no está en SQL):
     * conserva el mecanismo anterior, con los pasos guardados aparte y reaplicados al cargar.
     */
    private boolean scriptMode(String appId, Map<String, Object> t) {
        String id = String.valueOf(t.get("id")), name = String.valueOf(t.get("name"));
        // Big data y consulta directa: su consulta va entera al origen y no se transforma en PROTHEO.
        if (bigTables.isBig(appId, id) || directTables.isDirect(appId, id)) return false;
        try {
            String text = scriptText(appId);
            if (!ScriptSqlEdit.hasBlock(text, name)) return false;
            Map<String, Object> src = connections.tableSources(appId).get(id);
            if (src == null) return true;
            if ("capsule".equals(src.get("connector"))) return false;
            // Tabla de una conexión: modo script si su bloque es «USE CONNECTION …; CREATE TABLE … AS SELECT …» (cualquier conector SQL).
            for (var st : io.datasense.engine.connect.ScriptSql.statements(text)) {
                if (!st.name().equalsIgnoreCase(name)) continue;
                return st.connection() != null && !st.big() && !st.direct() && Set.of("query", "table", "sql").contains(st.from());
            }
            return false;
        } catch (RuntimeException e) { return false; }
    }

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.BigTables bigTables;
    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.direct.DirectTables directTables;

    private List<String> header(String appId, String tableId, boolean raw) {
        java.nio.file.Path p = raw && java.nio.file.Files.exists(store.rawPath(appId, tableId)) ? store.rawPath(appId, tableId) : store.csvPath(appId, tableId);
        try (java.io.Reader r = java.nio.file.Files.newBufferedReader(p, java.nio.charset.StandardCharsets.UTF_8);
             org.apache.commons.csv.CSVParser parser = org.apache.commons.csv.CSVParser.parse(r,
                     org.apache.commons.csv.CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build())) {
            return new ArrayList<>(parser.getHeaderNames());
        } catch (java.io.IOException e) {
            throw new java.io.UncheckedIOException(e);
        }
    }

    @PostMapping("/{tableId}/apply")
    public Map<String, Object> apply(@PathVariable String appId, @PathVariable String tableId, jakarta.servlet.http.HttpServletRequest request) {
        Map<String, Object> t = requireTable(appId, tableId);
        if (!scriptMode(appId, t)) {
            try { return prep.apply(appId, tableId); }
            catch (PrepareEngine.StepError e) { throw bad(e.getMessage()); }
        }
        long t0 = System.currentTimeMillis();
        String name = String.valueOf(t.get("name"));
        List<Map<String, Object>> steps = prep.steps(tableId);
        if (steps.stream().noneMatch(s -> !Boolean.FALSE.equals(s.get("enabled")))) throw bad("No hay pasos activos que aplicar.");
        Map<String, String> idToName = tableNames(appId);
        Set<String> calc = new HashSet<>();
        calcFields.list(tableId).forEach(d -> calc.add(d.name()));
        boolean legacy = prep.isApplied(tableId);   // pasos del mecanismo anterior: parten del dato crudo, como ahora el script
        List<String> cols = header(appId, tableId, legacy);
        cols.removeIf(calc::contains);
        String before = scriptText(appId);
        ScriptSqlEdit.Applied a;
        try {
            a = ScriptSqlEdit.apply(before, name, steps, cols, env(appId, idToName));
        } catch (ScriptSqlEdit.Unsupported | IllegalArgumentException | io.datasense.engine.Expressions.ExpressionError e) { throw bad(e.getMessage()); }
        if (a.text().equals(before)) { prep.clearSteps(appId, tableId); return Map.of("rows", rowCount(appId, tableId, false) == null ? 0 : rowCount(appId, tableId, false), "columns", cols.size(), "duration_ms", 0, "script_changed", false, "warnings", a.warnings()); }
        io.datasense.auth.UserRecord user = io.datasense.auth.AccessService.current(request);
        PrepareRepository.Row saved0 = prep.row(tableId).orElse(null);
        if (legacy) prep.clearSteps(appId, tableId);   // la tabla vuelve a partir de su bloque del script
        List<String> log = new ArrayList<>();
        Set<String> built = scripts.buildScriptTables(appId, user, a.text(), log, Set.of(name.toLowerCase(java.util.Locale.ROOT)));
        if (!built.contains(tableId)) {
            if (legacy) prep.restore(appId, tableId, saved0);
            String why = log.stream().filter(l -> l.startsWith("ADVERTENCIA")).findFirst().orElse("la sentencia no se pudo ejecutar.")
                    .replaceFirst("^ADVERTENCIA: no se pudo crear la tabla «[^»]*» desde el script: ", "");
            throw bad("No se aplicó (el script no se modificó): " + why);
        }
        String msg = "Preparar datos: " + name + " — " + a.message();
        Map<String, String> body = new LinkedHashMap<>();
        body.put("text", a.text());
        body.put("message", msg.length() > 240 ? msg.substring(0, 237) + "…" : msg);
        Map<String, Object> saved = scripts.put(appId, body, request);
        prep.clearSteps(appId, tableId);
        Map<String, Object> out = new LinkedHashMap<>();
        Integer rows = rowCount(appId, tableId, false);
        out.put("rows", rows == null ? 0 : rows);
        out.put("columns", tables.listColumns(tableId).size());
        out.put("duration_ms", System.currentTimeMillis() - t0);
        out.put("script_changed", true);
        out.put("warnings", a.warnings());
        out.put("version", saved.get("version"));
        out.put("message", body.get("message"));
        return out;
    }

    @PostMapping("/{tableId}/reset")
    public Map<String, Object> reset(@PathVariable String appId, @PathVariable String tableId,
                                     @RequestParam(name = "keep_steps", defaultValue = "false") boolean keepSteps) {
        Map<String, Object> t = requireTable(appId, tableId);
        // Con bloque en el script, los pasos que se aplicaron ya son SQL del script (se deshacen desde su historial de versiones):
        // restablecer solo descarta los pasos pendientes.
        if (scriptMode(appId, t) && !prep.isApplied(tableId)) { prep.clearSteps(appId, tableId); return Map.of("ok", true, "keep_steps", false); }
        prep.reset(appId, tableId, keepSteps);
        return Map.of("ok", true, "keep_steps", keepSteps);
    }

    /**
     * Une en UNA tabla las tablas elegidas siguiendo las relaciones explícitas del Modelado de datos (como «Combinar
     * consultas» de Power BI). Body: {@code {name, tables:[ids], kind: left|inner|full, replace}}.
     */
    @PostMapping("/unify")
    @SuppressWarnings("unchecked")
    public Map<String, Object> unify(@PathVariable String appId, @RequestBody Map<String, Object> body, jakarta.servlet.http.HttpServletRequest request) {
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

        // Recorre el grafo desde la primera tabla y encadena un JOIN por cada tabla alcanzada.
        record Join(String inside, String outside, List<String> lk, List<String> rk) {}
        Set<String> joined = new LinkedHashSet<>(List.of(idToName.get(ids.get(0))));
        List<Join> joins = new ArrayList<>();
        boolean grew = true;
        while (grew && joined.size() < ids.size()) {
            grew = false;
            for (Map<String, Object> r : rels) {
                String a = String.valueOf(r.get("from_table")), b = String.valueOf(r.get("to_table"));
                List<String> af = fields(r, "from"), bf = fields(r, "to");
                if (joined.contains(a) && !joined.contains(b)) { joins.add(new Join(a, b, af, bf)); joined.add(b); grew = true; }
                else if (joined.contains(b) && !joined.contains(a)) { joins.add(new Join(b, a, bf, af)); joined.add(a); grew = true; }
            }
        }
        if (joined.size() < ids.size()) {
            List<String> miss = ids.stream().map(idToName::get).filter(n -> !joined.contains(n)).toList();
            throw bad("Estas tablas no están relacionadas con las demás en «Modelado de datos»: " + String.join(", ", miss) + ".");
        }

        // SQL real: CREATE TABLE <nombre> AS SELECT … FROM a LEFT JOIN b ON a.k = b.k …
        String first = idToName.get(ids.get(0));
        List<String> items = new ArrayList<>(), used = new ArrayList<>();
        for (String c : header(appId, ids.get(0), false)) { items.add(ScriptSqlEdit.ident(first) + "." + ScriptSqlEdit.ident(c)); used.add(c); }
        StringBuilder from = new StringBuilder(ScriptSqlEdit.ident(first));
        String join = switch (kind) { case "inner" -> "INNER JOIN"; case "full" -> "FULL JOIN"; default -> "LEFT JOIN"; };
        for (Join j : joins) {
            String outId = nameToId.get(j.outside());
            List<String> rc = header(appId, outId, false);
            for (String k : j.rk()) if (!rc.contains(k)) throw bad("La tabla «" + j.outside() + "» no tiene la columna «" + k + "» de la relación.");
            List<Integer> take = new ArrayList<>();
            for (int i = 0; i < rc.size(); i++) if (!j.rk().contains(rc.get(i))) take.add(i);
            List<String> names = PrepareEngine.mergedNames(used, rc, take, null, j.outside());
            for (int k = 0; k < take.size(); k++) {
                String col = ScriptSqlEdit.ident(j.outside()) + "." + ScriptSqlEdit.ident(rc.get(take.get(k)));
                items.add(rc.get(take.get(k)).equals(names.get(k)) ? col : col + " AS " + ScriptSqlEdit.ident(names.get(k)));
                used.add(names.get(k));
            }
            List<String> on = new ArrayList<>();
            for (int k = 0; k < j.lk().size(); k++)
                on.add(ScriptSqlEdit.ident(j.inside()) + "." + ScriptSqlEdit.ident(j.lk().get(k)) + " = " + ScriptSqlEdit.ident(j.outside()) + "." + ScriptSqlEdit.ident(j.rk().get(k)));
            from.append('\n').append(join).append(' ').append(ScriptSqlEdit.ident(j.outside())).append(" ON ").append(String.join(" AND ", on));
        }
        String stmt = "CREATE TABLE " + ScriptSqlEdit.ident(name) + " AS\nSELECT\n    " + String.join(",\n    ", items) + "\nFROM " + from + ";";
        String text = ScriptSqlEdit.appendTab(scriptText(appId), name, stmt);
        io.datasense.auth.UserRecord user = io.datasense.auth.AccessService.current(request);
        List<String> log = new ArrayList<>();
        Set<String> built = scripts.buildScriptTables(appId, user, text, log, Set.of(name.toLowerCase(java.util.Locale.ROOT)));
        if (built.isEmpty()) {
            String why = log.stream().filter(l -> l.startsWith("ADVERTENCIA")).findFirst().orElse("la sentencia no se pudo ejecutar.")
                    .replaceFirst("^ADVERTENCIA: no se pudo crear la tabla «[^»]*» desde el script: ", "");
            throw bad("No se creó la tabla (el script no se modificó): " + why);
        }
        if (replace) {
            // Las originales salen del modelo y del script: ya no hay de dónde volver a unir, así que la tabla unificada
            // queda como una tabla de datos propia (su bloque lee su archivo, con todos los campos explícitos).
            List<String> outCols = header(appId, built.iterator().next(), false);
            String own = "CREATE TABLE " + ScriptSqlEdit.ident(name) + " AS\nSELECT\n    "
                    + String.join(",\n    ", outCols.stream().map(ScriptSqlEdit::ident).toList())
                    + "\nFROM read_file('lib://DataFiles/" + name.replace("'", "''") + ".csv');";
            text = ScriptSqlEdit.appendTab(scriptText(appId), name, own);
            for (String n : joined) text = ScriptSqlEdit.removeBlock(text, n);
        }
        Map<String, String> put = new LinkedHashMap<>();
        put.put("text", text);
        put.put("message", "Preparar datos: unificar " + String.join(" + ", joined) + " en " + name + " (" + kind + ")");
        scripts.put(appId, put, request);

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
        String newId = built.iterator().next();
        DataFrame df = store.loadShared(appId, newId);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("table_id", newId);
        out.put("name", name);
        out.put("rows", df.rowCount());
        out.put("columns", df.columns().size());
        out.put("joined", new ArrayList<>(joined));
        out.put("retired", retired);
        return out;
    }

    /* ------------------------- Menú «⋮» de la tabla (como el de las consultas de Power Query) ------------------------- */

    @org.springframework.beans.factory.annotation.Autowired
    private org.springframework.jdbc.core.JdbcTemplate jdbc;

    private static final java.util.regex.Pattern TABLE_NAME = java.util.regex.Pattern.compile("[\\p{L}\\p{N}_ ()\\-.]{1,64}");

    /** Tabla con bloque propio en el script y sin conexión registrada: la que se puede duplicar, renombrar o eliminar. */
    private Map<String, Object> requireOwnBlock(String appId, String tableId, String what) {
        Map<String, Object> t = requireTable(appId, tableId);
        String name = String.valueOf(t.get("name"));
        if (!scriptMode(appId, t) || connections.tableSources(appId).get(tableId) != null)
            throw bad("«" + name + "» no tiene su propio bloque CREATE TABLE en el script (viene de una conexión, una cápsula, big data o consulta directa): "
                    + what + " desde Carga de datos o Conexiones realizadas.");
        return t;
    }

    /** Valida el nombre de una tabla nueva (único en la app, sin distinguir mayúsculas) o propone «<base>_2», «<base>_3»… */
    private String newTableName(String appId, Object wanted, String base) {
        Set<String> used = new HashSet<>();
        for (Map<String, Object> t : tables.listTables(appId)) used.add(String.valueOf(t.get("name")).strip().toLowerCase(java.util.Locale.ROOT));
        try { for (var st : io.datasense.engine.connect.ScriptSql.statements(scriptText(appId))) used.add(st.name().strip().toLowerCase(java.util.Locale.ROOT)); }
        catch (RuntimeException ignored) { /* script no SQL */ }
        String n = wanted == null ? "" : String.valueOf(wanted).strip();
        if (n.isEmpty()) {
            n = base;
            for (int k = 2; used.contains(n.toLowerCase(java.util.Locale.ROOT)); k++) n = base + "_" + k;
            return n;
        }
        if (!TABLE_NAME.matcher(n).matches()) throw bad("Nombre de tabla inválido: usa letras, números, espacios, «_», «-», «.» o paréntesis (máximo 64).");
        if (used.contains(n.toLowerCase(java.util.Locale.ROOT))) throw bad("Ya existe una tabla llamada «" + n + "».");
        return n;
    }

    /** Ejecuta solo la tabla nueva del texto; si no se construye, 400 con el motivo y nada se guarda. */
    private String buildNew(String appId, jakarta.servlet.http.HttpServletRequest request, String text, String name) {
        List<String> log = new ArrayList<>();
        Set<String> built = scripts.buildScriptTables(appId, io.datasense.auth.AccessService.current(request), text, log,
                Set.of(name.toLowerCase(java.util.Locale.ROOT)));
        String id = null;
        for (Map<String, Object> t : tables.listTables(appId)) if (String.valueOf(t.get("name")).equalsIgnoreCase(name)) id = String.valueOf(t.get("id"));
        if (id == null || !built.contains(id)) {
            if (id != null) { tables.deleteTable(id); store.delete(appId, id); }
            String why = log.stream().filter(l -> l.startsWith("ADVERTENCIA")).findFirst().orElse("la sentencia no se pudo ejecutar.")
                    .replaceFirst("^ADVERTENCIA: no se pudo crear la tabla «[^»]*» desde el script: ", "");
            throw bad("No se creó la tabla (el script no se modificó): " + why);
        }
        return id;
    }

    /**
     * Tabla nueva a partir de otra, como «Duplicar» y «Referencia» de Power Query. Body {@code {mode: duplicate|reference,
     * name?, steps?}}. duplicate copia el bloque entero (mismo origen y mismos pasos); reference escribe
     * {@code CREATE TABLE <nuevo> AS SELECT <columnas> FROM <tabla>} y lee el resultado de la original. Con {@code steps}
     * (p. ej. un merge, append o map) los pasos se escriben en el SELECT de la tabla nueva («Combinar consultas como
     * nuevas»). La sentencia va justo después del bloque original. Devuelve {@code {table_id, name, rows, columns, version}}.
     */
    @PostMapping("/{tableId}/derive")
    public Map<String, Object> derive(@PathVariable String appId, @PathVariable String tableId,
                                      @RequestBody(required = false) Map<String, Object> body, jakarta.servlet.http.HttpServletRequest request) {
        Map<String, Object> b = body == null ? Map.of() : body;
        String mode = b.get("mode") == null ? "reference" : String.valueOf(b.get("mode"));
        if (!Set.of("duplicate", "reference").contains(mode)) throw bad("Modo inválido: «" + mode + "» (duplicate o reference).");
        Map<String, Object> t = requireOwnBlock(appId, tableId, mode.equals("duplicate") ? "duplícala" : "referénciala");
        String orig = String.valueOf(t.get("name"));
        List<Map<String, Object>> steps = steps(b);
        String name = newTableName(appId, b.get("name"), mode.equals("duplicate") ? orig + "_2" : orig + (steps.isEmpty() ? "_ref" : "_nueva"));
        String before = scriptText(appId);
        String stmt;
        try {
            stmt = mode.equals("duplicate") ? ScriptSqlEdit.copyBlock(before, orig, name)
                    : ScriptSqlEdit.referenceBlock(orig, name, header(appId, tableId, false));
        } catch (IllegalArgumentException e) { throw bad(e.getMessage()); }
        String text = ScriptSqlEdit.insertAfter(before, orig, stmt);
        String newId = buildNew(appId, request, text, name);
        String msg = "Preparar datos: " + (mode.equals("duplicate") ? "duplicar " : "referenciar ") + orig + " como " + name;
        List<String> warnings = new ArrayList<>();
        if (steps.stream().anyMatch(s -> !Boolean.FALSE.equals(s.get("enabled")))) {
            try {
                ScriptSqlEdit.Applied a = ScriptSqlEdit.apply(text, name, steps, header(appId, newId, false), env(appId, tableNames(appId)));
                warnings.addAll(a.warnings());
                List<String> log = new ArrayList<>();
                Set<String> built = scripts.buildScriptTables(appId, io.datasense.auth.AccessService.current(request), a.text(), log,
                        Set.of(name.toLowerCase(java.util.Locale.ROOT)));
                if (!built.contains(newId)) throw new IllegalArgumentException(log.stream().filter(l -> l.startsWith("ADVERTENCIA")).findFirst()
                        .orElse("la sentencia no se pudo ejecutar.").replaceFirst("^ADVERTENCIA: no se pudo crear la tabla «[^»]*» desde el script: ", ""));
                text = a.text();
                if (!a.message().isBlank()) msg += " — " + a.message();
            } catch (ScriptSqlEdit.Unsupported | IllegalArgumentException | io.datasense.engine.Expressions.ExpressionError e) {
                tables.deleteTable(newId); store.delete(appId, newId);
                throw bad("No se creó la tabla (el script no se modificó): " + e.getMessage());
            }
        }
        Map<String, Object> saved = saveScript(appId, text, msg, request);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("table_id", newId);
        out.put("name", name);
        out.put("rows", rowCount(appId, newId, false));
        out.put("columns", tables.listColumns(newId).size());
        out.put("version", saved.get("version"));
        out.put("warnings", warnings);
        return out;
    }

    /**
     * Renombra la tabla: su bloque del script, las sentencias que la leen (FROM, JOIN, UNION, calificadores y su archivo
     * {@code read_file('lib://DataFiles/<tabla>.csv')}), el registro de la tabla y el Modelado de datos. Body {@code {name}}.
     */
    @PostMapping("/{tableId}/rename")
    @SuppressWarnings("unchecked")
    public Map<String, Object> renameTable(@PathVariable String appId, @PathVariable String tableId, @RequestBody Map<String, Object> body,
                                           jakarta.servlet.http.HttpServletRequest request) {
        Map<String, Object> t = requireOwnBlock(appId, tableId, "renómbrala");
        String old = String.valueOf(t.get("name"));
        String name = body.get("name") == null ? "" : String.valueOf(body.get("name")).strip();
        if (name.isEmpty()) throw bad("Escribe el nombre nuevo de la tabla.");
        if (name.equals(old)) return Map.of("table_id", tableId, "name", name, "changed", false);
        if (!name.equalsIgnoreCase(old)) newTableName(appId, name, name);
        else if (!TABLE_NAME.matcher(name).matches()) throw bad("Nombre de tabla inválido.");
        String text = ScriptSqlEdit.renameTable(scriptText(appId), old, name);
        jdbc.update("UPDATE tables SET name = ? WHERE id = ? AND app_id = ?", name, tableId, appId);
        Map<String, Object> saved;
        try { saved = saveScript(appId, text, "Preparar datos: renombrar la tabla " + old + " → " + name, request); }
        catch (RuntimeException e) { jdbc.update("UPDATE tables SET name = ? WHERE id = ? AND app_id = ?", old, tableId, appId); throw e; }
        // Modelado de datos: relaciones, asociaciones, posiciones y tablas de enlace van por nombre.
        Map<String, Object> doc = models.doc(appId);
        boolean changed = false;
        if (doc.get("relations") instanceof List<?> l) for (Object o : l) if (o instanceof Map<?, ?> m)
            for (String k : List.of("from_table", "to_table", "link_table")) changed |= swap((Map<String, Object>) m, k, old, name);
        if (doc.get("auto_overrides") instanceof List<?> l) for (Object o : l) if (o instanceof Map<?, ?> m)
            for (String k : List.of("left", "right", "by_link")) changed |= swap((Map<String, Object>) m, k, old, name);
        if (doc.get("link_tables") instanceof List<?> l) for (Object o : l)
            if (o instanceof Map<?, ?> m && m.get("tables") instanceof List<?> ts) {
                List<Object> tl = (List<Object>) ts;
                for (int k = 0; k < tl.size(); k++) if (old.equals(String.valueOf(tl.get(k)))) { tl.set(k, name); changed = true; }
            }
        if (doc.get("positions") instanceof Map<?, ?> p && p.containsKey(old)) {
            Map<String, Object> pm = (Map<String, Object>) p;
            pm.put(name, pm.remove(old));
            changed = true;
        }
        if (changed) models.save(appId, doc);
        return Map.of("table_id", tableId, "name", name, "changed", true, "version", saved.get("version"));
    }

    private static boolean swap(Map<String, Object> m, String k, String old, String now) {
        if (!old.equals(String.valueOf(m.get(k)))) return false;
        m.put(k, now);
        return true;
    }

    /**
     * ACCIÓN DESTRUCTIVA: elimina la tabla. Quita su bloque del script, respalda sus datos en
     * {@code backups/tablas-retiradas/{app}/} y la retira del modelo. 409 si otras tablas la leen.
     */
    @DeleteMapping("/{tableId}")
    public Map<String, Object> deleteTable(@PathVariable String appId, @PathVariable String tableId, jakarta.servlet.http.HttpServletRequest request) {
        Map<String, Object> t = requireOwnBlock(appId, tableId, "elimínala");
        String name = String.valueOf(t.get("name"));
        String before = scriptText(appId);
        List<String> deps = ScriptSqlEdit.dependents(before, name);
        if (!deps.isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "No se puede eliminar «" + name + "»: la usan " + String.join(", ", deps) + ". Elimina o cambia primero esas tablas.");
        String text = ScriptSqlEdit.removeBlock(before, name);
        Map<String, Object> saved = saveScript(appId, text, "Preparar datos: eliminar la tabla " + name, request);
        List<String> files;
        try { files = store.moveToBackup(appId, tableId, store.backupRoot().resolve("tablas-retiradas").resolve(appId)); }
        catch (Exception e) { throw bad("Se quitó del script, pero no se pudo respaldar «" + name + "»: " + e.getMessage()); }
        tables.deleteTable(tableId);
        prep.clearSteps(appId, tableId);
        models.forgetTables(appId, List.of(name));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("deleted", name);
        out.put("backup", files);
        out.put("version", saved.get("version"));
        return out;
    }

    private Map<String, Object> saveScript(String appId, String text, String msg, jakarta.servlet.http.HttpServletRequest request) {
        Map<String, String> put = new LinkedHashMap<>();
        put.put("text", text);
        put.put("message", msg.length() > 240 ? msg.substring(0, 237) + "…" : msg);
        return scripts.put(appId, put, request);
    }

    private ScriptSqlEdit.Env env(String appId, Map<String, String> idToName) {
        return new ScriptSqlEdit.Env() {
            @Override public List<String> columnsOf(String table) {
                String id = idToName.entrySet().stream().filter(e -> e.getValue().equals(table)).map(Map.Entry::getKey).findFirst().orElse(null);
                if (id == null) throw new IllegalArgumentException("No existe la tabla «" + table + "» en esta app.");
                return header(appId, id, false);
            }
            @Override public String tableName(String idOrName) {
                if (idOrName == null || idOrName.isBlank()) throw new IllegalArgumentException("Falta la tabla a combinar.");
                return idToName.getOrDefault(idOrName, idOrName);
            }
        };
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
            if (source && prep.isApplied(tableId) && java.nio.file.Files.exists(store.rawPath(appId, tableId))) {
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
