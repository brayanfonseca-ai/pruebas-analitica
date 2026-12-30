package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.FieldOverrides;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.ConnectionExecutor;
import io.datasense.engine.connect.ConnectionExecutors;
import io.datasense.engine.connect.LoadScripts;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.repo.AppRepository;
import io.datasense.repo.ConnectionRepository;
import io.datasense.repo.FieldOverrideRepository;
import io.datasense.repo.Ids;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import io.datasense.repo.ScriptVersionRepository;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Editor de carga: get/put del script y ejecución (rebuild + log).
 *
 * <p>Las tablas cargadas desde una conexión ("Conexiones realizadas") aparecen
 * en el script auto-generado con su bloque {@code LIB CONNECT TO} + {@code SQL
 * SELECT} (o {@code FROM [lib://…]} para S3), y al ejecutar la carga se vuelven
 * a extraer de su origen con los mismos parámetros.
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}")
public class ScriptController {

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.BigTables bigTables;
    @org.springframework.beans.factory.annotation.Autowired
    private BigLoadService bigLoads;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.direct.DirectTables directTables;

    @org.springframework.beans.factory.annotation.Autowired
    private DirectLoadService directLoads;

    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final FieldOverrideRepository fieldOverrides;
    private final ConnectionRepository connections;
    private final ConnectionExecutors executors;
    private final JdbcTemplate jdbc;
    private final ScriptVersionRepository versions;

    public ScriptController(AppRepository apps, TableRepository tables, TableStore store,
                            FieldOverrideRepository fieldOverrides, ConnectionRepository connections,
                            ConnectionExecutors executors, JdbcTemplate jdbc, ScriptVersionRepository versions) {
        this.versions = versions;
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.fieldOverrides = fieldOverrides;
        this.connections = connections;
        this.executors = executors;
        this.jdbc = jdbc;
    }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }

    /** Genera un script QDF a partir de las tablas cargadas. */
    @SuppressWarnings("unchecked")
    private String generated(String appId) {
        StringBuilder sb = new StringBuilder();
        sb.append("///$tab Principal\n");
        sb.append("SET ThousandSep='.';\nSET DecimalSep=',';\n\n");
        Map<String, Map<String, Object>> sources = connections.tableSources(appId);
        for (Map<String, Object> row : tables.listTables(appId)) {
            String name = (String) row.get("name");
            String tableId = (String) row.get("id");
            // Los campos calculados no vienen de la fuente: se reflejan aparte en el bloque #calculados.
            java.util.Set<String> calcNames = new java.util.HashSet<>();
            calcFields.list(tableId).forEach(d -> calcNames.add(d.name()));
            // Una tabla registrada puede no tener datos en disco si su carga falló a medias (p. ej. la fuente
            // ya no existe en el origen). No se puede generar su bloque: se deja anotada y se sigue, en vez de
            // romper con 500 toda la generación del script.
            DataFrame df;
            try {
                df = io.datasense.engine.CalculatedFields.without(store.load(appId, (String) row.get("id")), calcNames);
            } catch (RuntimeException ex) {
                sb.append("-- La tabla [").append(name).append("] está registrada pero no tiene datos cargados")
                  .append(" (su última carga no se completó). Vuelve a cargarla o retírala del modelo.\n\n");
                continue;
            }
            Map<String, Object> src = sources.get(tableId);
            if (src != null && "capsule".equals(src.get("connector"))) {
                // Tabla alimentada por una cápsula: cada recarga trae su versión más reciente.
                sb.append("[").append(name).append("]:\nLOAD *\nFROM [capsule://").append(src.get("conn_name")).append("];\n\n");
                continue;
            }
            if (src != null) {
                // Extracción desde una conexión: mismo bloque que mostró el selector de datos.
                Map<String, Object> config = connections.getRaw((String) src.get("conn_id"))
                        .map(c -> (Map<String, Object>) c.get("config")).orElse(Map.of());
                sb.append(LoadScripts.block((String) src.get("conn_name"), (String) src.get("connector"), config,
                        (Map<String, Object>) src.get("params"), name, df.columns())).append("\n");
                continue;
            }
            // Refleja la preparación visual: omite columnas ocultas y aplica el
            // nombre efectivo (alias AS cuando hay renombre). Fuente de nombres
            // originales = df.columns(); nombres efectivos = FieldOverrides.
            List<Map<String, Object>> overrides = fieldOverrides.list(appId, tableId);
            FieldOverrides.Effective eff = FieldOverrides.apply(df, overrides);
            sb.append(name).append(":\nLOAD\n");
            for (int i = 0; i < eff.size(); i++) {
                String source = df.columns().get(eff.sourceIndexAt(i));
                String exposed = eff.names().get(i);
                sb.append("    [").append(source).append("]");
                if (!source.equals(exposed)) {
                    sb.append(" AS [").append(exposed).append("]");
                }
                sb.append(i < eff.size() - 1 ? ",\n" : "\n");
            }
            sb.append("FROM [lib://DataFiles/").append(name).append(".csv]\n")
              .append("(txt, utf8, embedded labels, delimiter is ',');\n\n");
        }
        return sb.toString();
    }

    @GetMapping("/script")
    public Map<String, Object> get(@PathVariable String appId) {
        requireApp(appId);
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT text FROM scripts WHERE app_id = ?", appId);
        if (!rows.isEmpty()) {
            String text = String.valueOf(rows.get(0).get("text"));
            return Map.of("app_id", appId, "text", text, "is_custom", true, "language", io.datasense.engine.connect.ScriptSql.isSql(text) ? "sql" : "qlik");
        }
        // Script nuevo: en SQL (el lenguaje por defecto).
        String gen = io.datasense.engine.connect.ScriptSql.toSql(generated(appId));
        return Map.of("app_id", appId, "text", gen, "is_custom", false, "language", "sql");
    }

    /**
     * Convierte un script entre SQL y la sintaxis anterior sin guardarlo: body {text?, to: "sql"|"qlik"}. Sin text se
     * convierte el script actual. Devuelve {text, language}.
     */
    @PostMapping("/script/convert")
    public Map<String, Object> convert(@PathVariable String appId, @RequestBody(required = false) Map<String, String> body,
                                       jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        String to = body == null || body.get("to") == null ? "sql" : body.get("to");
        String text = body == null ? null : body.get("text");
        if (text == null) text = String.valueOf(get(appId).get("text"));
        // Nombres de las conexiones que la persona puede usar: un LIB CONNECT a otra queda marcado con «-- REVISAR:».
        java.util.Set<String> known = new java.util.HashSet<>();
        try {
            io.datasense.auth.UserRecord user = io.datasense.auth.AccessService.current(request);
            if (user != null) for (Map<String, Object> c : connections.listFor(user.id()))
                known.add(String.valueOf(c.get("name")).strip().toLowerCase(java.util.Locale.ROOT));
        } catch (RuntimeException ignored) { /* sin comprobar conexiones */ }
        try {
            String out = "qlik".equals(to) ? io.datasense.engine.connect.ScriptSql.toNative(text)
                    : io.datasense.engine.connect.ScriptSql.toSql(text, n -> known.contains(n.strip().toLowerCase(java.util.Locale.ROOT)));
            return Map.of("text", out, "language", "qlik".equals(to) ? "qlik" : "sql");
        } catch (IllegalArgumentException | io.datasense.engine.Expressions.ExpressionError e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    /**
     * Guarda el script. Si cambió respecto a la versión principal, crea una versión nueva (control de versiones):
     * body {text, message?}. Devuelve además {version, version_created, version_message}.
     */
    @PutMapping("/script")
    public Map<String, Object> put(@PathVariable String appId, @RequestBody Map<String, String> body,
                                   jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        // Los bloques de comentario #preparar / #modelo de versiones anteriores ya no se guardan.
        String text = ScriptMirror.stripDocBlocks(body.getOrDefault("text", ""));
        // Un script SQL debe poder interpretarse antes de guardarlo (el error dice la tabla y la línea).
        String draftWarning = null;
        if (io.datasense.engine.connect.ScriptSql.isSql(text)) {
            try { io.datasense.engine.connect.ScriptSql.toNative(text); }
            catch (io.datasense.engine.connect.ScriptSql.QlikSyntaxException e) {
                // Una pestaña pegada en sintaxis Qlik es un borrador: se guarda (no se pierde lo escrito), pero no se ejecuta.
                draftWarning = e.getMessage();
            }
            catch (IllegalArgumentException | io.datasense.engine.Expressions.ExpressionError e) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El script tiene un error: " + e.getMessage());
            }
        }
        // Una sentencia = una tabla: el nombre repetido se puede guardar (es un borrador), pero no se ejecutará.
        if (draftWarning == null) {
            try { draftWarning = io.datasense.engine.connect.ScriptSql.duplicateError(text); } catch (RuntimeException ignored) { /* sin aviso */ }
        }
        io.datasense.auth.UserRecord user = io.datasense.auth.AccessService.current(request);
        List<Map<String, Object>> cur = jdbc.queryForList("SELECT text FROM scripts WHERE app_id = ?", appId);
        String previous = cur.isEmpty() ? null : String.valueOf(cur.get(0).get("text"));
        // Primer guardado: el script que mostraba el editor era el generado desde las tablas. Queda como v1 para que se sepa
        // qué tablas gestionaba el script (si luego se borran de él, se retiran del modelo al ejecutar).
        if (cur.isEmpty()) {
            try { previous = io.datasense.engine.connect.ScriptSql.toSql(generated(appId)); } catch (RuntimeException ignored) { previous = null; }
        }
        writeScript(appId, text);
        ScriptVersionRepository.Saved v = versions.record(appId, text, body.get("message"),
                user == null ? null : user.id(), user == null ? null : user.name(), previous);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("app_id", appId);
        out.put("text", text);
        out.put("is_custom", true);
        out.put("version", v.version());
        out.put("version_created", v.created());
        out.put("version_message", v.message());
        if (draftWarning != null) out.put("warning", draftWarning);
        return out;
    }

    private void writeScript(String appId, String text) {
        int n = jdbc.update("UPDATE scripts SET text = ?, updated_at = ? WHERE app_id = ?", text, Ids.now(), appId);
        if (n == 0) jdbc.update("INSERT INTO scripts (app_id, text, updated_at) VALUES (?, ?, ?)", appId, text, Ids.now());
    }

    /* ---------------- Control de versiones del script ---------------- */

    /** Historial (la primera es la principal / HEAD). */
    @GetMapping("/script/versions")
    public List<Map<String, Object>> versions(@PathVariable String appId) {
        requireApp(appId);
        return versions.list(appId);
    }

    /** Una versión con su texto y el diff contra la anterior ({op, text} por línea). */
    @GetMapping("/script/versions/{version}")
    public Map<String, Object> version(@PathVariable String appId, @PathVariable int version) {
        requireApp(appId);
        Map<String, Object> v = versions.get(appId, version).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "Versión no encontrada: v" + version));
        String prev = versions.get(appId, version - 1).map(p -> String.valueOf(p.get("text"))).orElse("");
        v.put("diff", ScriptVersionRepository.diff(prev, String.valueOf(v.get("text"))));
        v.put("is_head", versions.latest(appId).map(h -> ((Number) h.get("version")).intValue() == version).orElse(false));
        return v;
    }

    /** Restaura una versión: no borra nada, crea una versión nueva con ese contenido y la deja como principal. */
    @PostMapping("/script/versions/{version}/restore")
    public Map<String, Object> restore(@PathVariable String appId, @PathVariable int version,
                                       jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        Map<String, Object> v = versions.get(appId, version).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "Versión no encontrada: v" + version));
        String text = String.valueOf(v.get("text"));
        io.datasense.auth.UserRecord user = io.datasense.auth.AccessService.current(request);
        writeScript(appId, text);
        ScriptVersionRepository.Saved s = versions.record(appId, text, "Restaurada desde v" + version,
                user == null ? null : user.id(), user == null ? null : user.name(), null);
        return Map.of("ok", true, "text", text, "version", s.version(), "version_created", s.created(), "restored_from", version);
    }

    /**
     * Bloque de una tabla dentro del script completo: desde su cabecera {@code [nombre]:} hasta la siguiente
     * cabecera, {@code LIB CONNECT} o {@code ///$tab}. null si la tabla no aparece (o su cabecera está comentada).
     */
    private static String blockFor(String script, String table) {
        String[] lines = script.split("\\r?\\n");
        java.util.regex.Pattern head = java.util.regex.Pattern.compile(
                "^\\s*(?:\\[" + java.util.regex.Pattern.quote(table) + "\\]|" + java.util.regex.Pattern.quote(table) + ")\\s*:\\s*$",
                java.util.regex.Pattern.CASE_INSENSITIVE);
        java.util.regex.Pattern other = java.util.regex.Pattern.compile("^\\s*(\\[[^\\]]+\\]\\s*:\\s*$|LIB\\s+CONNECT\\b|///\\$tab\\b)",
                java.util.regex.Pattern.CASE_INSENSITIVE);
        int start = -1;
        for (int i = 0; i < lines.length; i++) if (head.matcher(lines[i]).matches()) { start = i; break; }
        if (start < 0) return null;
        StringBuilder sb = new StringBuilder(lines[start]).append('\n');
        for (int i = start + 1; i < lines.length; i++) {
            if (other.matcher(lines[i]).find()) break;
            sb.append(lines[i]).append('\n');
        }
        return sb.toString();
    }

    /** ¿La sentencia de la tabla lleva la marca {@code #bigdata} en la línea (comentario) anterior a su cabecera? */
    static boolean isBigMarked(String script, String table) {
        return isMarked(script, table, io.datasense.engine.connect.LoadScripts.BIG_MARK);
    }

    /** ¿La sentencia de la tabla lleva la marca {@code #directquery} (consulta directa) antes de su cabecera? */
    static boolean isDirectMarked(String script, String table) {
        return isMarked(script, table, io.datasense.engine.connect.LoadScripts.DIRECT_MARK);
    }

    private static boolean isMarked(String script, String table, String mark) {
        if (script == null) return false;
        String[] lines = script.split("\\r?\\n");
        java.util.regex.Pattern head = java.util.regex.Pattern.compile(
                "^\\s*(?:\\[" + java.util.regex.Pattern.quote(table) + "\\]|" + java.util.regex.Pattern.quote(table) + ")\\s*:\\s*$",
                java.util.regex.Pattern.CASE_INSENSITIVE);
        for (int i = 0; i < lines.length; i++) {
            if (!head.matcher(lines[i]).matches()) continue;
            for (int k = i - 1; k >= 0; k--) {
                String t = lines[k].trim();
                if (t.isEmpty()) continue;
                return t.startsWith("//") && t.contains(mark);
            }
        }
        return false;
    }

    /**
     * Aplica el script guardado a los parámetros de una tabla cargada por conexión: columnas comentadas con
     * {@code //} (o quitadas del LOAD) no se cargan, renombres AS, WHERE y DISTINCT. Las columnas excluidas se
     * conservan en el spec para poder volver a incluirlas descomentándolas. null si no hay nada que aplicar.
     */
    @SuppressWarnings("unchecked")
    private Map<String, Object> paramsFromScript(String script, String table, Map<String, Object> params, String appId, String tableId) {
        if (script == null) return null;
        String block = blockFor(script, table);
        if (block == null) return null;
        List<String> known = new ArrayList<>(io.datasense.engine.transform.DataTransform.from(params.get("transform")).sources());
        if (known.isEmpty()) {
            try { known.addAll(store.load(appId, tableId).columns()); } catch (Exception ignored) { /* sin datos previos */ }
        }
        // Columnas mencionadas en el bloque (también las comentadas) que aún no se conocían.
        java.util.regex.Matcher fm = java.util.regex.Pattern.compile("^\\s*(?://\\s*)?\\[([^\\]]+)\\]").matcher("");
        for (String line : block.split("\\r?\\n")) {
            if (fm.reset(line).find() && !line.trim().endsWith(":") && !known.contains(fm.group(1))) known.add(fm.group(1));
        }
        // Si se comentó el ÚLTIMO campo («// [x];»), su «;» cerraba el LOAD: se conserva como terminador.
        StringBuilder fixed = new StringBuilder();
        for (String line : block.split("\\r?\\n")) {
            String t = line.trim();
            if (t.startsWith("//") && !t.startsWith("///") && t.endsWith(";")) fixed.append(line).append("\n;\n");
            else fixed.append(line).append('\n');
        }
        var parsed = io.datasense.engine.transform.DataTransform.parseBlock(fixed.toString(), known);
        Map<String, Object> out = new LinkedHashMap<>(params);
        out.put("transform", parsed.spec().toMap());
        return out;
    }

    @PostMapping("/script/run")
    public Map<String, Object> run(@PathVariable String appId, jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        io.datasense.auth.UserRecord user = io.datasense.auth.AccessService.current(request);
        long t0 = System.currentTimeMillis();
        Map<String, Object> out = runAs(appId, user);
        if (Boolean.FALSE.equals(out.get("ok"))) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, String.valueOf(out.get("error")));
        // Historial de cargas, salud de datos y alertas «al recargar» (lo atiende AutomationService).
        events.publishEvent(new ReloadDone(appId, "manual", user == null ? null : user.id(), out, System.currentTimeMillis() - t0));
        return out;
    }

    /**
     * Trae la versión más reciente de la cápsula que alimenta la tabla, si quien recarga puede verla. Si no puede, o la
     * cápsula ya no existe, la tabla conserva los datos de la última carga y queda la advertencia en el registro.
     */
    private void reloadFromCapsule(String appId, String tableId, String name, Map<String, Object> src,
                                   io.datasense.auth.UserRecord user, List<String> log) {
        String capName = String.valueOf(src.get("conn_name"));
        var cap = capsules.get(String.valueOf(src.get("conn_id")));
        if (cap.isEmpty()) {
            log.add("ADVERTENCIA: la cápsula «" + capName + "» ya no existe; " + name + " conserva los datos de la última carga.");
            return;
        }
        if (capsules.level(user, cap.get()) < io.datasense.capsule.CapsuleRepository.VIEW) {
            log.add("ADVERTENCIA: no tienes acceso a la cápsula «" + capName + "»; " + name
                    + " conserva los datos de la última carga. Pide a su dueño que te la comparta.");
            return;
        }
        try {
            DataFrame fresh = withCalculated(capsules.data(cap.get(), 0, 0), tableId, name, log);
            store.save(appId, tableId, fresh);
            List<ColumnProfile> profiles = new ArrayList<>();
            for (int c = 0; c < fresh.columns().size(); c++) profiles.add(Profiler.profile(fresh.columns().get(c), fresh.columnValues(c)));
            tables.replaceColumns(tableId, profiles);
            log.add("Cápsula «" + capName + "» v" + cap.get().get("current_version") + " → " + name + ".");
        } catch (RuntimeException e) {
            log.add("ADVERTENCIA: no se pudo leer la cápsula «" + capName + "» (" + e.getMessage() + "); " + name + " conserva los datos anteriores.");
        }
    }

    @org.springframework.beans.factory.annotation.Autowired
    private OrphanTables orphanTables;

    /** Tablas del modelo que el script guardado ya no produce (se retiran al ejecutar, o con el botón «Retirar del modelo»). */
    @GetMapping("/script/orphans")
    public Map<String, Object> orphans(@PathVariable String appId) {
        requireApp(appId);
        List<Map<String, Object>> list = orphanTables.orphans(appId);
        return Map.of("app_id", appId, "orphans", list, "count", list.size());
    }

    /** Retira del modelo las tablas huérfanas: body {tables?: [nombres]} (sin body, todas). Nunca toca tablas que el script produce. */
    @PostMapping("/script/orphans/retire")
    @SuppressWarnings("unchecked")
    public Map<String, Object> retireOrphans(@PathVariable String appId, @RequestBody(required = false) Map<String, Object> body) {
        requireApp(appId);
        List<String> names = null;
        if (body != null && body.get("tables") instanceof List<?> l) {
            names = new ArrayList<>();
            for (Object o : l) names.add(String.valueOf(o));
        }
        List<String> done = orphanTables.retire(appId, names);
        List<String> errors = orphanTables.lastErrors(appId);
        String msg = done.isEmpty() ? "No había tablas huérfanas que retirar."
                : "Tablas retiradas del modelo: " + String.join(", ", done) + ". Respaldo en " + orphanTables.backupDir(appId) + ".";
        if (!errors.isEmpty()) msg += " " + String.join(" ", errors);
        return Map.of("app_id", appId, "retired", done, "errors", errors, "backup_dir", orphanTables.backupDir(appId), "message", msg);
    }

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.capsule.CapsuleRepository capsules;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.capsule.CapsuleService capsuleSvc;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.CalculatedFieldRepository calcFields;

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.prepare.PrepareService prepareSvc;

    /** Reaplica los campos calculados de la tabla sobre los datos recién traídos (la recarga sobrescribe el CSV). */
    private DataFrame withCalculated(DataFrame df, String tableId, String name, List<String> log) {
        String appId = jdbc.query("SELECT app_id FROM tables WHERE id = ?", (rs, i) -> rs.getString(1), tableId).stream().findFirst().orElse(null);
        // Preparar datos va antes que los campos calculados: estos se escriben sobre las columnas ya preparadas.
        if (appId != null) df = prepareSvc.reapply(appId, tableId, name, df, log);
        List<io.datasense.repo.CalculatedFieldRepository.Def> defs = calcFields.list(tableId);
        if (df == null || defs.isEmpty()) return df;
        List<String> warnings = new ArrayList<>();
        DataFrame out = io.datasense.engine.CalculatedFields.apply(df, defs, false, warnings);
        warnings.forEach(w -> log.add("ADVERTENCIA: " + name + ": " + w));
        log.add("  · " + name + ": " + (defs.size() - warnings.size()) + " campo(s) calculado(s) aplicado(s).");
        return out;
    }

    /** Origen que se anota en una tabla que nace de una sentencia del script (no de un archivo subido). */
    static final String SCRIPT_SOURCE = "Script SQL";

    private Map<String, Object> findTable(String appId, String name) {
        String k = name.strip().toLowerCase(java.util.Locale.ROOT);
        for (Map<String, Object> t : tables.listTables(appId))
            if (String.valueOf(t.get("name")).strip().toLowerCase(java.util.Locale.ROOT).equals(k)) return t;
        return null;
    }

    private static List<ColumnProfile> profilesOf(DataFrame df) {
        List<ColumnProfile> profiles = new ArrayList<>();
        for (int c = 0; c < df.columns().size(); c++) profiles.add(Profiler.profile(df.columns().get(c), df.columnValues(c)));
        return profiles;
    }

    /**
     * Una sentencia = una tabla (como en Qlik). Recorre los {@code CREATE TABLE} del script en orden y construye con su
     * propio SELECT cada tabla que no existe todavía en el modelo (la crea y la perfila) y cada tabla que ya nació de una
     * sentencia del script (se reconstruye en cada carga, tras las tablas de las que depende). El SELECT puede leer un
     * archivo ({@code read_file('lib://DataFiles/x.csv')}), otra tabla del modelo o creada antes en el script, o una
     * conexión ({@code USE CONNECTION}); admite {@code *}, alias, CASE WHEN, funciones y WHERE. Las tablas de archivos
     * subidos o de conexiones ya registradas siguen su camino de siempre. Devuelve los ids de las tablas construidas.
     */
    @SuppressWarnings("unchecked")
    private java.util.Set<String> buildScriptTables(String appId, io.datasense.auth.UserRecord user, String sqlText, List<String> log) {
        return buildScriptTables(appId, user, sqlText, log, null);
    }

    /** Origen de una tabla de archivo: su dato crudo ({@code .raw}) si ya existe, si no el CSV vigente. */
    private java.nio.file.Path sourceCsv(String appId, String tableName) {
        Map<String, Object> t = findTable(appId, tableName);
        if (t == null) return null;
        java.nio.file.Path raw = store.rawPath(appId, String.valueOf(t.get("id")));
        return java.nio.file.Files.exists(raw) ? raw : store.csvPath(appId, String.valueOf(t.get("id")));
    }

    private static final java.util.regex.Pattern READ_FILE_STEM =
            java.util.regex.Pattern.compile("(?is)read_file\\s*\\(\\s*'lib://DataFiles/((?:[^']|'')+?)\\.csv'\\s*\\)");

    /** Nombre de la tabla/archivo del {@code read_file('lib://DataFiles/x.csv')} de la sentencia, o null. */
    private static String fileStem(io.datasense.engine.connect.ScriptSql.Stmt st) {
        var m = READ_FILE_STEM.matcher(io.datasense.engine.connect.ScriptSql.stripComments(st.select()));
        return m.find() ? m.group(1).replace("''", "'") : null;
    }

    /**
     * Como {@link #buildScriptTables(String, io.datasense.auth.UserRecord, String, List)} pero solo para las tablas de
     * {@code only} (nombres en minúsculas; null = todas). Una sentencia con JOIN, GROUP BY, ORDER BY o que lee su propia
     * tabla, y el primer bloque de una tabla de archivo ({@code read_file} de su propio CSV), se ejecutan con
     * {@link io.datasense.engine.connect.ScriptDuck}: la tabla es exactamente lo que dice el script.
     */
    @SuppressWarnings("unchecked")
    public java.util.Set<String> buildScriptTables(String appId, io.datasense.auth.UserRecord user, String sqlText, List<String> log,
                                                   java.util.Set<String> only) {
        java.util.Set<String> built = new java.util.HashSet<>();
        List<io.datasense.engine.connect.ScriptSql.Stmt> stmts;
        try { stmts = io.datasense.engine.connect.ScriptSql.statements(sqlText); } catch (RuntimeException e) { return built; }
        java.util.Set<String> seen = new java.util.HashSet<>();
        String nat = null;   // el script en formato interno, solo si alguna sentencia va contra una conexión
        // Última sentencia de cada tabla: los campos calculados se añaden solo al final de su cadena de CREATE OR REPLACE.
        Map<String, Integer> lastAt = new java.util.HashMap<>();
        for (int k = 0; k < stmts.size(); k++) lastAt.put(stmts.get(k).name().strip().toLowerCase(java.util.Locale.ROOT), k);
        int idx = -1;
        for (io.datasense.engine.connect.ScriptSql.Stmt st : stmts) {
            idx++;
            if (st.nativeBlock() == null) continue;
            String name = st.name();
            boolean lastOfTable = lastAt.get(name.strip().toLowerCase(java.util.Locale.ROOT)) == idx;
            boolean again = !seen.add(name.strip().toLowerCase(java.util.Locale.ROOT));   // CREATE OR REPLACE sobre una tabla creada antes
            if (only != null && !only.contains(name.strip().toLowerCase(java.util.Locale.ROOT))) continue;
            Map<String, Object> ex = findTable(appId, name);
            boolean fresh = ex == null;
            // Sentencia contra una conexión (USE CONNECTION): el SELECT va al conector de esa conexión, sea cual sea
            // (SQL Server, Postgres, MySQL, Oracle, Redshift, Athena, vía gateway), también con #bigdata o #directquery.
            if (st.connection() != null && !again && remoteStatement(appId, st, ex, seen)) {
                if (nat == null) {
                    try { nat = io.datasense.engine.connect.ScriptSql.toNative(sqlText); } catch (RuntimeException e) { nat = ""; }
                }
                buildRemote(appId, user, st, ex, nat, lastOfTable, log, built);
                continue;
            }
            // Motor SQL completo: JOIN / GROUP BY / ORDER BY / lectura de la propia tabla, o el bloque de carga de una tabla de archivo.
            // Un bloque que lee su propio archivo (con o sin funciones que exijan el motor SQL, como CONCAT_WS o QUALIFY) parte
            // siempre del dato de origen intacto.
            String stem = fileStem(st);
            boolean ownFile = !fresh && (st.advanced() || "file".equals(st.from())) && stem != null && stem.equalsIgnoreCase(name)
                    && !connections.tableSources(appId).containsKey(String.valueOf(ex.get("id")))
                    && !prepareSvc.isApplied(String.valueOf(ex.get("id")));
            if (st.advanced() || ownFile) {
                // Tabla de una conexión: la recarga de siempre, salvo que su sentencia de conexión la acabe de construir
                // (entonces un CREATE OR REPLACE posterior la sigue transformando aquí).
                if (!fresh && connections.tableSources(appId).containsKey(String.valueOf(ex.get("id")))
                        && !built.contains(String.valueOf(ex.get("id")))) continue;
                try {
                    if (ownFile) {
                        // El origen intacto (el archivo subido, sin campos calculados): el script parte siempre de él.
                        String tid = String.valueOf(ex.get("id"));
                        if (!java.nio.file.Files.exists(store.rawPath(appId, tid))) {
                            java.util.Set<String> calcNames = new java.util.HashSet<>();
                            calcFields.list(tid).forEach(d -> calcNames.add(d.name()));
                            store.saveRaw(appId, tid, io.datasense.engine.CalculatedFields.without(store.load(appId, tid), calcNames));
                        }
                    }
                    List<String> names = new ArrayList<>();
                    for (Map<String, Object> t : tables.listTables(appId)) names.add(String.valueOf(t.get("name")));
                    DataFrame df = io.datasense.engine.connect.ScriptDuck.run(st.select(),
                            n -> { Map<String, Object> t = findTable(appId, n); return t == null ? null : store.csvPath(appId, String.valueOf(t.get("id"))); },
                            n -> sourceCsv(appId, n), names);
                    if (df.columns().isEmpty()) throw new IllegalArgumentException("la sentencia no devolvió columnas");
                    String tableId = fresh
                            ? String.valueOf(tables.createTable(appId, name, SCRIPT_SOURCE, profilesOf(df)).get("id"))
                            : String.valueOf(ex.get("id"));
                    try {
                        DataFrame fin = lastOfTable ? withCalculated(df, tableId, name, log) : df;
                        store.save(appId, tableId, fin);
                        if (!fresh || fin != df) tables.replaceColumns(tableId, profilesOf(fin));
                        df = fin;
                    } catch (RuntimeException e) {
                        if (fresh) tables.deleteTable(tableId);
                        throw e;
                    }
                    built.add(tableId);
                    if (lastOfTable) log.add(String.format("%s «%s» %s desde su sentencia del script: %,d filas y %d campos.", fresh ? "Tabla nueva" : "Tabla", name,
                            fresh ? "creada" : "recalculada", df.rowCount(), df.columns().size()).replace(',', '.'));
                } catch (Exception e) {
                    log.add("ADVERTENCIA: no se pudo crear la tabla «" + name + "» desde el script: " + e.getMessage());
                }
                continue;
            }
            if (!fresh) {
                String id = String.valueOf(ex.get("id"));
                if (connections.tableSources(appId).containsKey(id)) continue;      // tabla de una conexión: la recarga de siempre
                boolean derived = SCRIPT_SOURCE.equals(String.valueOf(ex.get("source_name")));
                if (!derived && !again) continue;                                    // archivo subido: el script solo la describe
            }
            if (fresh && (st.big() || st.direct())) {
                log.add("ADVERTENCIA: la tabla «" + name + "» lleva la marca " + (st.big() ? "#bigdata" : "#directquery")
                        + " pero su SELECT no va contra una conexión: escribe antes USE CONNECTION 'conexión'; y una consulta a la tabla remota.");
                continue;
            }
            try {
                var capm = java.util.regex.Pattern.compile("(?i)\\[capsule://([^\\]]+)\\]").matcher(st.nativeBlock());
                if (capm.find()) {
                    // Una sentencia que lee una cápsula la crea si la tabla no existe (p. ej. se borró del modelo): el script manda.
                    String capRef = capm.group(1).strip();
                    if (!fresh || user == null) {
                        log.add("La tabla «" + name + "» lee la cápsula «" + capRef + "»: " + (fresh ? "se necesita una persona con acceso a ella."
                                : "cada carga trae su versión más reciente."));
                        continue;
                    }
                    try {
                        Map<String, Object> cap = capsuleSvc.requireRef(user, capRef, io.datasense.capsule.CapsuleRepository.VIEW);
                        Map<String, Object> r = capsuleSvc.loadInto(user, appId, String.valueOf(cap.get("id")), name);
                        Map<String, Object> t = (Map<String, Object>) r.get("table");
                        built.add(String.valueOf(t.get("id")));
                        log.add(String.format("Tabla nueva «%s» creada desde la cápsula «%s» v%s: %,d filas.", name, cap.get("name"), cap.get("current_version"),
                                ((Number) t.get("rows")).longValue()).replace(',', '.'));
                    } catch (RuntimeException e) {
                        log.add("ADVERTENCIA: no se pudo crear la tabla «" + name + "» desde la cápsula «" + capRef + "»: "
                                + (e instanceof ResponseStatusException r ? r.getReason() : e.getMessage()));
                    }
                    continue;
                }
                var p0 = io.datasense.engine.transform.DataTransform.parseBlock(st.nativeBlock(), null);
                DataFrame source = null;
                boolean viaConnection = false;
                String srcName = null;
                switch (st.from()) {
                    case "file" -> {
                        var lm = java.util.regex.Pattern.compile("(?i)\\[lib://([^/\\]]+)/([^\\]]+)\\]").matcher(st.nativeBlock());
                        if (!lm.find()) throw new IllegalArgumentException("no se reconoce el archivo del FROM");
                        if (!"datafiles".equalsIgnoreCase(lm.group(1).strip())) {
                            log.add("La tabla «" + name + "» lee «" + lm.group(1) + "»: las tablas de otras conexiones se registran desde Conexiones realizadas.");
                            continue;
                        }
                        String f = lm.group(2).substring(lm.group(2).lastIndexOf('/') + 1);
                        int dot = f.lastIndexOf('.');
                        srcName = dot > 0 ? f.substring(0, dot) : f;
                        if (findTable(appId, srcName) == null)
                            throw new IllegalArgumentException("no encuentro el archivo «" + f + "» de DataFiles entre los datos de la app");
                    }
                    case "table" -> {
                        var tm = java.util.regex.Pattern.compile("(?is)^SELECT\\s+\\*\\s+FROM\\s+(.+)$").matcher(String.valueOf(p0.sql()).trim());
                        if (!tm.matches()) throw new IllegalArgumentException("no se entiende el FROM");
                        srcName = tm.group(1).trim();
                        if (srcName.startsWith("\"") && srcName.endsWith("\"") && srcName.length() > 1)
                            srcName = srcName.substring(1, srcName.length() - 1).replace("\"\"", "\"");
                        if (findTable(appId, srcName) == null) {
                            if (st.connection() == null)
                                throw new IllegalArgumentException("la tabla «" + srcName + "» no existe todavía: defínela antes en el script o súbela como archivo");
                            viaConnection = true;
                        }
                    }
                    case "query" -> viaConnection = true;
                    default -> { log.add("La tabla «" + name + "» no se construye desde el script (su origen lo entrega la conexión)."); continue; }
                }
                if (srcName != null && !viaConnection && srcName.equalsIgnoreCase(name)) {
                    if (fresh) throw new IllegalArgumentException("la tabla no puede leerse a sí misma antes de existir");
                    log.add("La tabla «" + name + "» se lee a sí misma: no se vuelve a calcular (cámbiale el nombre para derivar otra tabla).");
                    continue;
                }
                io.datasense.engine.transform.DataTransform.Result res;
                Map<String, Object> params = null, connRow = null;
                if (!viaConnection) {
                    source = store.load(appId, String.valueOf(findTable(appId, srcName).get("id")));
                    var parsed = io.datasense.engine.transform.DataTransform.parseBlock(st.nativeBlock(), source.columns());
                    res = io.datasense.engine.transform.DataTransform.apply(source, parsed.spec());
                } else {
                    if (st.connection() == null) throw new IllegalArgumentException("falta USE CONNECTION 'conexión'; antes de la sentencia");
                    if (user == null) throw new IllegalArgumentException("se necesita una persona con acceso a la conexión «" + st.connection() + "»");
                    connRow = connections.listFor(user.id()).stream()
                            .filter(c -> st.connection().strip().equalsIgnoreCase(String.valueOf(c.get("name")).strip())).findFirst()
                            .orElseThrow(() -> new IllegalArgumentException("la conexión «" + st.connection() + "» no existe o no está compartida contigo"));
                    var raw = connections.getRawFor(user.id(), String.valueOf(connRow.get("id")))
                            .orElseThrow(() -> new IllegalArgumentException("no tienes acceso a la conexión «" + st.connection() + "»"));
                    ConnectionExecutor exec = executors.get(String.valueOf(connRow.get("connector")));
                    if (exec == null) throw new IllegalArgumentException("la conexión «" + st.connection() + "» no se puede consultar con SQL");
                    params = new LinkedHashMap<>();
                    params.put("mode", "all");
                    params.put("query", p0.sql());
                    params.put("transform", p0.spec().toMap());
                    log.add("Conectando con «" + st.connection() + "» y trayendo " + name + "…");
                    res = io.datasense.engine.connect.Extraction.load(exec, (Map<String, Object>) raw.get("config"), params);
                }
                DataFrame df = res == null ? null : res.df();
                if (df == null || df.columns().isEmpty()) throw new IllegalArgumentException("la sentencia no devolvió columnas");
                res.warnings().forEach(w -> log.add("  · " + name + ": " + w));
                String tableId = fresh
                        ? String.valueOf(tables.createTable(appId, name, SCRIPT_SOURCE, profilesOf(df)).get("id"))
                        : String.valueOf(ex.get("id"));
                try {
                    DataFrame fin = withCalculated(df, tableId, name, log);   // Preparar datos y campos calculados
                    store.save(appId, tableId, fin);
                    if (!fresh || fin != df) tables.replaceColumns(tableId, profilesOf(fin));
                    if (viaConnection)
                        connections.saveTableSource(tableId, appId, String.valueOf(connRow.get("id")), String.valueOf(connRow.get("name")),
                                String.valueOf(connRow.get("connector")), params);
                    df = fin;
                } catch (RuntimeException e) {
                    if (fresh) tables.deleteTable(tableId);
                    throw e;
                }
                built.add(tableId);
                log.add(String.format("%s «%s» %s desde su sentencia del script: %,d filas.", fresh ? "Tabla nueva" : "Tabla", name,
                        fresh ? "creada" : "recalculada", df.rowCount()).replace(',', '.'));
            } catch (Exception e) {
                log.add("ADVERTENCIA: no se pudo crear la tabla «" + name + "» desde el script: "
                        + (e instanceof RuntimeException ? e.getMessage() : ConnectionController.message(e)));
            }
        }
        return built;
    }

    /* ---------------- Sentencias contra una conexión (USE CONNECTION) ---------------- */

    /** Marca en los parámetros guardados de una tabla cuya extracción define su sentencia del script (no el asistente). */
    static final String FROM_SCRIPT = "from_script";

    private static final java.util.regex.Pattern FROM_TARGET = java.util.regex.Pattern.compile(
            "(?i)\\b(?:FROM|JOIN)\\s+(\"(?:[^\"]|\"\")+\"(?:\\.\"(?:[^\"]|\"\")+\")*|\\[[^\\]]+\\](?:\\.\\[[^\\]]+\\])*|[\\p{L}_][\\p{L}\\w.$#]*)");

    /** Tablas que nombra el SELECT tras FROM / JOIN (sin comillas; «esquema.tabla» tal cual). */
    private static List<String> fromTargets(String select) {
        List<String> out = new ArrayList<>();
        var m = FROM_TARGET.matcher(io.datasense.engine.connect.ScriptSql.stripComments(select));
        while (m.find()) out.add(m.group(1).replace("\"\"", "\u0001").replace("\"", "").replace("[", "").replace("]", "").replace("\u0001", "\""));
        return out;
    }

    /**
     * ¿La sentencia (con {@code USE CONNECTION} activo) se ejecuta en la conexión? Sí si su origen es una consulta entre
     * paréntesis, o si las tablas que lee no son del modelo ni se crean antes en el script (entonces son tablas remotas).
     * Leer un archivo ({@code read_file}) o una tabla del modelo se resuelve en ZENTRA, como siempre.
     */
    private boolean remoteStatement(String appId, io.datasense.engine.connect.ScriptSql.Stmt st, Map<String, Object> ex, java.util.Set<String> seen) {
        String self = st.name().strip().toLowerCase(java.util.Locale.ROOT);
        if (ex != null) {
            Map<String, Object> src = connections.tableSources(appId).get(String.valueOf(ex.get("id")));
            if (src != null && "capsule".equals(src.get("connector"))) return false;
        }
        switch (st.from()) {
            case "query": return true;
            case "table": case "sql": break;
            default: return false;
        }
        String clean = io.datasense.engine.connect.ScriptSql.stripComments(st.select());
        if (clean.matches("(?is).*\\bread_(?:file|csv|csv_auto|xlsx|parquet|json)\\s*\\(.*")) return false;
        List<String> targets = fromTargets(clean);
        if (targets.isEmpty()) return "sql".equals(st.from()) && clean.contains("(");   // p. ej. WITH … AS (…) SELECT …
        for (String t : targets) {
            String k = t.strip().toLowerCase(java.util.Locale.ROOT);
            if (k.equals(self)) {
                // La propia tabla: remota si aún no existe o ya viene de una conexión; si es un archivo, se lee a sí misma.
                if (ex != null && !connections.tableSources(appId).containsKey(String.valueOf(ex.get("id")))) return false;
                continue;
            }
            if ((seen.contains(k) && !k.equals(self)) || findTable(appId, t) != null) return false;
        }
        return true;
    }

    /** El SELECT de la sentencia tal cual (sin comentarios ni «;» final): lo que se manda al conector. */
    private static String remoteQuery(io.datasense.engine.connect.ScriptSql.Stmt st) {
        return io.datasense.engine.connect.ScriptSql.stripComments(st.select()).strip().replaceAll(";\\s*$", "").strip();
    }

    private static String norm(Object sql) {
        return sql == null ? "" : String.valueOf(sql).replaceAll("\\s+", " ").strip().replaceAll(";\\s*$", "").strip();
    }

    /** Conexión por nombre entre las propias o compartidas con {@code user}: {row, raw (config sin enmascarar + id)}. */
    @SuppressWarnings("unchecked")
    private Map<String, Object>[] connectionFor(io.datasense.auth.UserRecord user, String connName) {
        if (user == null) throw new IllegalArgumentException("se necesita una persona con acceso a la conexión «" + connName + "»");
        Map<String, Object> row = connections.listFor(user.id()).stream()
                .filter(c -> connName.strip().equalsIgnoreCase(String.valueOf(c.get("name")).strip())).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("la conexión «" + connName + "» no existe o no está compartida contigo"));
        Map<String, Object> raw = new LinkedHashMap<>(connections.getRawFor(user.id(), String.valueOf(row.get("id")))
                .orElseThrow(() -> new IllegalArgumentException("no tienes acceso a la conexión «" + connName + "»")));
        raw.put("id", row.get("id"));
        raw.putIfAbsent("name", row.get("name"));
        raw.putIfAbsent("connector", row.get("connector"));
        return new Map[] {row, raw};
    }

    /**
     * Construye la tabla de una sentencia {@code USE CONNECTION …; CREATE TABLE x AS SELECT …}: la consulta va a la conexión
     * con su conector y la tabla queda registrada con su origen (las recargas siguientes la traen igual). Con {@code #bigdata}
     * encola la carga completa por segmentos y con {@code #directquery} registra la tabla en consulta directa, ambas con el
     * SELECT de la sentencia. Las tablas big data o directas creadas desde Conexiones realizadas siguen su recarga de siempre.
     */
    @SuppressWarnings("unchecked")
    private void buildRemote(String appId, io.datasense.auth.UserRecord user, io.datasense.engine.connect.ScriptSql.Stmt st,
                             Map<String, Object> ex, String nat, boolean lastOfTable, List<String> log, java.util.Set<String> built) {
        String name = st.name();
        boolean fresh = ex == null;
        String oldId = fresh ? null : String.valueOf(ex.get("id"));
        Map<String, Object> src = fresh ? null : connections.tableSources(appId).get(oldId);
        Map<String, Object> stored = src == null ? null : (Map<String, Object>) src.get("params");
        boolean scripted = stored != null && Boolean.TRUE.equals(stored.get(FROM_SCRIPT));
        boolean isBig = !fresh && bigTables.isBig(appId, oldId), isDirect = !fresh && directTables.isDirect(appId, oldId);
        // Big data / directa creadas desde Conexiones realizadas: las recarga el bucle de siempre con sus parámetros.
        if ((isBig || isDirect) && !scripted) return;
        String tableId = null;
        try {
            Map<String, Object>[] c = connectionFor(user, st.connection());
            Map<String, Object> connRow = c[0], raw = c[1];
            String connector = String.valueOf(connRow.get("connector"));
            Map<String, Object> config = (Map<String, Object>) raw.getOrDefault("config", Map.of());
            if (st.big() || st.direct()) {
                Map<String, Object> p = new LinkedHashMap<>();
                p.put("query", remoteQuery(st));
                p.put("tableName", name);
                p.put(FROM_SCRIPT, true);
                if (st.big()) {
                    p.put("mode", "big");
                    Map<String, Object> job = bigLoads.start(appId, user == null ? "" : user.id(), raw, p);
                    if (!fresh) built.add(oldId);   // sigue con los datos de la última carga mientras termina
                    log.add("Tabla " + name + ": carga big data en segundo plano desde «" + connRow.get("name") + "» con la consulta de su sentencia"
                            + (fresh ? "; la tabla aparece en el modelo al terminar" : "; mientras tanto se usan los datos de la última carga")
                            + " (avance en Conexiones realizadas, trabajo " + job.get("id") + ").");
                } else {
                    p.put("mode", "direct");
                    Map<String, Object> r = directLoads.register(appId, raw, p);
                    Map<String, Object> t = (Map<String, Object>) r.get("table");
                    built.add(String.valueOf(t.get("id")));
                    log.add("Tabla " + name + " en consulta directa desde su sentencia del script: " + r.get("message"));
                }
                return;
            }
            ConnectionExecutor exec = executors.get(connector);
            if (exec == null) throw new IllegalArgumentException("la conexión «" + st.connection() + "» no se puede consultar con SQL");
            boolean sameConn = src != null && String.valueOf(connRow.get("id")).equals(String.valueOf(src.get("conn_id")));
            Map<String, Object> params = sameConn ? new LinkedHashMap<>(stored) : new LinkedHashMap<>();
            params.putIfAbsent("mode", "all");
            if ("big".equals(io.datasense.engine.connect.LoadScripts.mode(params)) || "direct".equals(io.datasense.engine.connect.LoadScripts.mode(params)))
                params.put("mode", "all");   // la marca se quitó del script: vuelve a ser una carga normal
            if (st.advanced() || "table".equals(st.from())) {
                // FROM una tabla remota, o JOIN / GROUP BY / ORDER BY…: el SELECT completo va tal cual al conector, que
                // conoce las columnas (CASE WHEN, alias y WHERE se resuelven en el origen).
                params.put("query", remoteQuery(st));
                params.remove("transform");
            } else {
                var p0 = io.datasense.engine.transform.DataTransform.parseBlock(st.nativeBlock(), null);
                // La consulta del origen: la del script si se editó (o la tabla es nueva); si no, la guardada (misma SQL).
                if (!sameConn || !norm(p0.sql()).equals(norm(io.datasense.engine.connect.LoadScripts.sqlFor(connector, config, params))))
                    params.put("query", p0.sql());
                Map<String, Object> fromScript = null;
                if (sameConn) {
                    try { fromScript = paramsFromScript(nat, name, params, appId, oldId); } catch (IllegalArgumentException e) { fromScript = null; }
                }
                params.put("transform", fromScript != null ? fromScript.get("transform") : p0.spec().toMap());
            }
            if (fresh || scripted) params.put(FROM_SCRIPT, true);
            log.add("Conectando con «" + connRow.get("name") + "» y trayendo " + name + "…");
            var res = io.datasense.engine.connect.Extraction.load(exec, config, params);
            DataFrame df = res == null ? null : res.df();
            if (df == null || df.columns().isEmpty()) throw new IllegalArgumentException("la consulta no devolvió columnas");
            res.warnings().forEach(w -> log.add("  · " + name + ": " + w));
            tableId = fresh ? String.valueOf(tables.createTable(appId, name, "conn:" + connector, profilesOf(df)).get("id")) : oldId;
            DataFrame fin = lastOfTable ? withCalculated(df, tableId, name, log) : df;
            store.save(appId, tableId, fin);
            if (!fresh || fin != df) tables.replaceColumns(tableId, profilesOf(fin));
            connections.saveTableSource(tableId, appId, String.valueOf(connRow.get("id")), String.valueOf(connRow.get("name")), connector, params);
            built.add(tableId);
            if (lastOfTable) log.add(String.format("%s «%s» %s desde su sentencia del script (conexión «%s»): %,d filas y %d campos.",
                    fresh ? "Tabla nueva" : "Tabla", name, fresh ? "creada" : "recargada", connRow.get("name"), fin.rowCount(), fin.columns().size()).replace(',', '.'));
        } catch (Exception e) {
            if (fresh && tableId != null) { tables.deleteTable(tableId); store.delete(appId, tableId); }
            log.add("ADVERTENCIA: no se pudo " + (fresh ? "crear" : "recargar") + " la tabla «" + name + "» desde su conexión: "
                    + (e instanceof IllegalArgumentException ? e.getMessage() : ConnectionController.message(e))
                    + (fresh ? "" : " (se conservan los datos anteriores)."));
        }
    }

    /** Recarga terminada (manual o programada): {@code result} = {ok, log, tables}. */
    public record ReloadDone(String appId, String trigger, String userId, Map<String, Object> result, long durationMs) {}

    @org.springframework.beans.factory.annotation.Autowired
    private org.springframework.context.ApplicationEventPublisher events;

    /**
     * Ejecuta la carga con los permisos de {@code user} (las conexiones privadas solo se usan si son suyas o se las
     * compartieron). La usa el botón «Cargar datos» y la carga programada.
     */
    @SuppressWarnings("unchecked")
    public Map<String, Object> runAs(String appId, io.datasense.auth.UserRecord user) {
        List<String> log = new ArrayList<>();
        List<Map<String, Object>> summary = new ArrayList<>();
        long t0 = System.currentTimeMillis();
        log.add("Preparando la carga del modelo…");
        List<Map<String, Object>> saved = jdbc.queryForList("SELECT text FROM scripts WHERE app_id = ?", appId);
        String script = saved.isEmpty() ? null : String.valueOf(saved.get(0).get("text"));
        String sqlText = script;
        java.util.Set<String> built = new java.util.HashSet<>();
        // Script en SQL: se traduce al formato interno de la extracción (misma lógica de siempre).
        if (io.datasense.engine.connect.ScriptSql.isSql(script)) {
            String bad = null;
            try {
                script = io.datasense.engine.connect.ScriptSql.toNative(script);
                // Una sentencia = una tabla: dos CREATE TABLE con el mismo nombre no se ejecutan.
                bad = io.datasense.engine.connect.ScriptSql.duplicateError(sqlText);
            } catch (RuntimeException e) { bad = e.getMessage(); }
            if (bad != null) {
                // Un script que no se interpreta entero no se ejecuta: ni se recarga ni se retira ninguna tabla del modelo.
                String msg = "El script no se ejecutó: " + bad + " No se cambió ni se retiró ninguna tabla.";
                log.add("ERROR: " + msg);
                Map<String, Object> res = new LinkedHashMap<>();
                res.put("ok", false); res.put("error", msg); res.put("log", log); res.put("tables", List.of()); res.put("retired", List.of());
                res.put("rows", 0); res.put("duration_ms", System.currentTimeMillis() - t0);
                return res;
            }
            log.add("Script en SQL interpretado.");
            // Cada CREATE TABLE sin tabla en el modelo (o derivada de una tabla del script) se construye desde su sentencia.
            built = buildScriptTables(appId, user, sqlText, log);
        }
        Map<String, Map<String, Object>> sources = connections.tableSources(appId);
        int total = 0;
        // Tablas del modelo que ningún bloque del script produce: no se recargan; al final se retiran si la carga salió limpia.
        List<Map<String, Object>> orphanList = orphanTables.orphans(appId);
        java.util.Set<String> orphanNames = new java.util.HashSet<>();
        for (Map<String, Object> o : orphanList) orphanNames.add(String.valueOf(o.get("name")).strip().toLowerCase(java.util.Locale.ROOT));
        for (Map<String, Object> row : tables.listTables(appId)) {
            String name = (String) row.get("name");
            String tableId = (String) row.get("id");
            if (orphanNames.contains(name.strip().toLowerCase(java.util.Locale.ROOT))) continue;
            Map<String, Object> src = sources.get(tableId);
            if (built.contains(tableId)) {
                // Recién construida desde su sentencia del script: no hay nada que recargar.
            } else if (src != null && "capsule".equals(src.get("connector"))) {
                reloadFromCapsule(appId, tableId, name, src, user, log);
            } else if (src != null) {
                // Re-extracción real desde la conexión de origen (mismos parámetros).
                String connName = (String) src.get("conn_name");
                // Solo se usa una conexión propia o compartida contigo: las conexiones son privadas de su dueño.
                var conn = connections.getRawFor(user.id(), (String) src.get("conn_id"));
                ConnectionExecutor exec = executors.get((String) src.get("connector"));
                if (conn.isEmpty() && connections.exists((String) src.get("conn_id"))) {
                    log.add("ADVERTENCIA: no tienes acceso a la conexión '" + connName + "' (es privada de otra persona); " + name
                            + " conserva los datos de la última carga. Pide a su dueño que te la comparta.");
                } else if (conn.isEmpty() || exec == null) {
                    log.add("ADVERTENCIA: la conexión '" + connName + "' ya no existe; " + name + " conserva los datos de la última carga.");
                } else if (bigTables.isBig(appId, tableId) || isBigMarked(script, name)) {
                    // Tabla grande (o sentencia marcada #bigdata en el script): se recarga completa por segmentos en
                    // segundo plano, nunca como un SELECT con límite en memoria.
                    try {
                        Map<String, Object> withId = new LinkedHashMap<>(conn.get());
                        withId.put("id", src.get("conn_id"));
                        bigLoads.start(appId, "", withId, (Map<String, Object>) src.get("params"));
                        log.add("Tabla grande " + name + ": la recarga completa por segmentos sigue en segundo plano; "
                                + "mientras tanto se usan los datos de la última carga.");
                    } catch (IllegalArgumentException e) {
                        log.add("ADVERTENCIA: " + name + ": " + e.getMessage());
                    }
                } else if (directTables.isDirect(appId, tableId) || isDirectMarked(script, name)) {
                    // Consulta directa: solo se actualiza el esquema (campos, tipos, particiones); no se baja ninguna fila.
                    try {
                        Map<String, Object> withId = new LinkedHashMap<>(conn.get());
                        withId.put("id", src.get("conn_id"));
                        directLoads.register(appId, withId, (Map<String, Object>) src.get("params"));
                        log.add("Tabla " + name + " en consulta directa: esquema actualizado desde «" + connName + "» (no se descargan filas).");
                    } catch (RuntimeException e) {
                        log.add("ADVERTENCIA: " + name + " (consulta directa): " + e.getMessage() + " (se conserva el esquema anterior).");
                    }
                } else {
                    log.add("Conectando con «" + connName + "» y trayendo " + name + "…");
                    Map<String, Object> params = (Map<String, Object>) src.get("params");
                    Map<String, Object> fromScript = null;
                    try {
                        fromScript = paramsFromScript(script, name, params, appId, tableId);
                    } catch (IllegalArgumentException e) {
                        log.add("ADVERTENCIA: el bloque de " + name + " en el script no se pudo interpretar (" + e.getMessage()
                                + "); se usan los parámetros de la última carga.");
                    }
                    if (fromScript != null) {
                        params = fromScript;
                        long off = ((List<Map<String, Object>>) ((Map<String, Object>) params.get("transform")).getOrDefault("columns", List.of()))
                                .stream().filter(c -> Boolean.FALSE.equals(c.get("include"))).count();
                        if (off > 0) log.add("  · " + name + ": " + off + " columna(s) comentada(s) o quitada(s) en el script no se cargan.");
                    }
                    try {
                        var res = io.datasense.engine.connect.Extraction.load(exec, (Map<String, Object>) conn.get().get("config"), params);
                        if (fromScript != null) connections.saveTableSource(tableId, appId, (String) src.get("conn_id"), connName,
                                (String) src.get("connector"), params);
                        DataFrame fresh = res == null ? null : res.df();
                        if (res != null) res.warnings().forEach(w -> log.add("  · " + name + ": " + w));
                        if (fresh != null && !fresh.columns().isEmpty()) {
                            fresh = withCalculated(fresh, tableId, name, log);
                            store.save(appId, tableId, fresh);
                            List<ColumnProfile> profiles = new ArrayList<>();
                            for (int c = 0; c < fresh.columns().size(); c++)
                                profiles.add(Profiler.profile(fresh.columns().get(c), fresh.columnValues(c)));
                            tables.replaceColumns(tableId, profiles);
                        }
                    } catch (Exception e) {
                        log.add("ADVERTENCIA: no se pudo recargar " + name + " desde '" + connName + "': "
                                + ConnectionController.message(e) + " (se conservan los datos anteriores).");
                    }
                }
            }
            DataFrame df;
            try { df = store.load(appId, tableId); }
            catch (RuntimeException e) {
                // Una carga big data en segundo plano acaba de reemplazar la tabla (nueva identidad): no es un error de la carga.
                boolean gone = tables.listTables(appId).stream().noneMatch(t -> tableId.equals(String.valueOf(t.get("id"))));
                if (!gone) throw e;
                log.add("Tabla " + name + ": su carga big data en segundo plano la acaba de reemplazar con los datos nuevos.");
                continue;
            }
            if (directTables.isDirect(appId, tableId)) {
                var dm = directTables.meta(appId, tableId);
                Long remoteRows = dm == null ? null : dm.rows();
                log.add(remoteRows == null
                        ? String.format("Tabla %s lista en consulta directa: %d campos, sin filas locales (filas en origen sin contar).", name, df.columns().size())
                        : String.format("Tabla %s lista en consulta directa: %,d filas en origen y %d campos, sin filas locales.", name, remoteRows, df.columns().size()).replace(',', '.'));
                Map<String, Object> s = new LinkedHashMap<>();
                s.put("table", name); s.put("rows", remoteRows == null ? 0 : remoteRows); s.put("rows_known", remoteRows != null);
                s.put("fields", df.columns()); s.put("mode", "direct");
                s.put("source", src == null ? "archivo" : String.valueOf(src.get("conn_name")));
                s.put("connector", src == null ? "file" : String.valueOf(src.get("connector")));
                summary.add(s);
                continue;
            }
            int rows = bigTables.isBig(appId, tableId)
                    ? (int) Math.min(Integer.MAX_VALUE, ((Number) bigTables.meta(appId, tableId).getOrDefault("rows", df.rowCount())).longValue())
                    : df.rowCount();
            total += rows;
            log.add(String.format("Tabla %s lista: %,d filas y %d campos.", name, rows, df.columns().size()).replace(',', '.'));
            Map<String, Object> s = new LinkedHashMap<>();
            s.put("table", name); s.put("rows", rows); s.put("fields", df.columns());
            s.put("source", src == null ? "archivo" : String.valueOf(src.get("conn_name")));
            s.put("connector", src == null ? "file" : String.valueOf(src.get("connector")));
            summary.add(s);
        }
        log.add(String.format("Carga completa: %d tabla(s) y %,d filas.", summary.size(), total).replace(',', '.'));
        // Tablas creadas con «Unificar» (Preparar datos): se reconstruyen con los datos recién cargados.
        try {
            Map<String, String> idToName = new LinkedHashMap<>();
            for (Map<String, Object> t : tables.listTables(appId)) idToName.put(String.valueOf(t.get("id")), String.valueOf(t.get("name")));
            prepareSvc.rebuildUnified(appId, idToName, log);
        } catch (RuntimeException e) {
            log.add("ADVERTENCIA: no se pudieron reconstruir las tablas unificadas: " + e.getMessage());
        }
        List<String> retired = new ArrayList<>();
        if (!orphanList.isEmpty()) {
            List<String> names = new ArrayList<>();
            for (Map<String, Object> o : orphanList) names.add(String.valueOf(o.get("name")));
            // Una tabla huérfana es la que el script no nombra: una advertencia de OTRA tabla (una conexión caída, una cápsula que
            // ya no existe, una tabla borrada a mano) no puede mantenerla viva. La retirada tiene respaldo y es recuperable.
            // Solo la detiene una carga big data en curso de alguna de esas mismas tablas.
            java.util.Set<String> lower = new java.util.HashSet<>();
            names.forEach(n -> lower.add(n.strip().toLowerCase(java.util.Locale.ROOT)));
            boolean busy = bigLoads.list(appId).stream().anyMatch(j -> ("queued".equals(j.get("state")) || "running".equals(j.get("state")))
                    && lower.contains(String.valueOf(j.get("table_name")).strip().toLowerCase(java.util.Locale.ROOT)));
            if (!busy) {
                retired = orphanTables.retire(appId, names);
                if (!retired.isEmpty())
                    log.add("Tablas retiradas porque ya no están en el script: " + String.join(", ", retired)
                            + " (respaldo en " + orphanTables.backupDir(appId) + ")");
                for (String e : orphanTables.lastErrors(appId)) log.add("ADVERTENCIA: " + e);
            } else {
                log.add("ADVERTENCIA: " + (names.size() == 1 ? "la tabla " : "las tablas ") + String.join(", ", names)
                        + " ya no " + (names.size() == 1 ? "está" : "están") + " en el script, pero no se retiraron porque hay una carga big data en curso. Vuelve a ejecutar el script.");
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true); out.put("log", log); out.put("tables", summary); out.put("retired", retired);
        out.put("rows", total); out.put("duration_ms", System.currentTimeMillis() - t0);
        return out;
    }
}
