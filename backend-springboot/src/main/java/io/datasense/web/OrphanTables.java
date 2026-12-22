package io.datasense.web;

import io.datasense.ask.AskService;
import io.datasense.engine.DataModelService;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.ScriptSql;
import io.datasense.repo.TableRepository;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Tablas huérfanas: tablas del modelo que ningún bloque del script de carga produce. Como en Qlik, la recarga reconstruye
 * el modelo desde el script, así que una tabla cuyo bloque se borró del script se retira del modelo (con sus asociaciones,
 * relaciones del Modelado, campos calculados, origen, preparación de campos y archivos de datos en disco).
 *
 * <p>Solo opera sobre una app; nunca toca las tablas que el script sí produce ni las de otras apps.</p>
 */
@Component
public class OrphanTables {

    private final JdbcTemplate jdbc;
    private final TableRepository tables;
    private final TableStore store;
    private final DataModelService models;
    private final AskService ask;

    public OrphanTables(JdbcTemplate jdbc, TableRepository tables, TableStore store, DataModelService models, AskService ask) {
        this.jdbc = jdbc;
        this.tables = tables;
        this.store = store;
        this.models = models;
        this.ask = ask;
    }

    /** Cabecera de tabla en el formato interno: {@code [Nombre]:} o {@code Nombre:} (solo, o seguido de LOAD). */
    private static final Pattern HEAD = Pattern.compile(
            "^\\s*(?:\\[([^\\]]+)\\]|([\\p{L}_][\\p{L}\\w.]*))\\s*:\\s*(?:LOAD\\b.*)?$", Pattern.CASE_INSENSITIVE);
    private static final Pattern FROM_FILE = Pattern.compile("(?i)\\bFROM\\s+\\[(?:lib://[^/\\]]+/)?([^\\]]+?)\\]");

    /** ¿El script (ya en formato interno) tiene alguna sentencia que no sea comentario ni ajuste? */
    private static boolean hasStatements(String nativeScript) {
        for (String l : nativeScript.split("\\r?\\n")) {
            String t = l.trim();
            if (t.isEmpty() || t.startsWith("//") || t.startsWith("--")) continue;
            return true;
        }
        return false;
    }

    /**
     * Nombres (en minúscula) de las tablas que produce el script, o {@code null} si el script no se puede interpretar
     * (en ese caso no se retira nada). Un script vacío o solo con comentarios produce el conjunto vacío.
     */
    public static Set<String> produced(String script) {
        if (script == null) return null;
        String nat;
        try { nat = ScriptSql.isSql(script) ? ScriptSql.toNative(script) : script; }
        catch (RuntimeException e) { return null; }
        Set<String> out = new LinkedHashSet<>();
        boolean anyStatement = false;
        for (String l : nat.split("\\r?\\n")) {
            String t = l.trim();
            if (t.isEmpty() || t.startsWith("//") || t.startsWith("--")) continue;
            if (t.regionMatches(true, 0, "SET ", 0, 4) || t.regionMatches(true, 0, "LIB CONNECT", 0, 11)) continue;
            anyStatement = true;
            Matcher h = HEAD.matcher(l);
            if (h.matches()) { out.add((h.group(1) != null ? h.group(1) : h.group(2)).strip().toLowerCase(Locale.ROOT)); continue; }
            // LOAD sin etiqueta: Qlik la nombra con el archivo de origen.
            Matcher f = FROM_FILE.matcher(l);
            if (f.find()) {
                String base = f.group(1);
                base = base.substring(base.lastIndexOf('/') + 1);
                int dot = base.lastIndexOf('.');
                out.add((dot > 0 ? base.substring(0, dot) : base).strip().toLowerCase(Locale.ROOT));
            }
        }
        // Con sentencias pero sin ninguna tabla reconocida: no se sabe qué produce; no se retira nada.
        if (anyStatement && out.isEmpty() && hasStatements(nat)) return null;
        return out;
    }

    /** Script guardado de la app (null si la app aún usa el auto-generado, que lista todas sus tablas). */
    public String savedScript(String appId) {
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT text FROM scripts WHERE app_id = ?", appId);
        return rows.isEmpty() ? null : String.valueOf(rows.get(0).get("text"));
    }

    /**
     * Nombres de las tablas que alguna versión guardada del script llegó a producir. Una tabla que nunca estuvo en el
     * script (la subió el Gestor de datos, la trajo una cápsula o el MCP sin tocar el script) no la maneja el script: no
     * se retira sola. Solo se retira lo que el script producía y la persona quitó.
     */
    private Set<String> everProduced(String appId) {
        Set<String> out = new LinkedHashSet<>();
        for (Map<String, Object> v : jdbc.queryForList("SELECT text FROM script_versions WHERE app_id = ? ORDER BY version DESC LIMIT 300", appId)) {
            Set<String> p = produced(String.valueOf(v.get("text")));
            if (p != null) out.addAll(p);
        }
        return out;
    }

    /** Tablas de la app que el script guardado ya no produce (pero sí producía una versión anterior): {id, name}. Vacío si el script no se puede interpretar. */
    public List<Map<String, Object>> orphans(String appId) {
        String script = savedScript(appId);
        Set<String> made = produced(script);
        List<Map<String, Object>> out = new ArrayList<>();
        if (made == null) return out;
        // El script es la fuente de verdad (como en Qlik): lo que no produce sale del modelo, aunque se haya subido por
        // otra vía. Solo se respetan las tablas que crea Preparar datos (unificar) y las de ML.
        for (Map<String, Object> t : tables.listTables(appId)) {
            String name = String.valueOf(t.get("name")), src = String.valueOf(t.get("source_name"));
            if (made.contains(name.strip().toLowerCase(Locale.ROOT))) continue;
            if (name.startsWith("ML_") || src.startsWith("Preparar datos")) continue;
            Map<String, Object> o = new LinkedHashMap<>();
            o.put("id", t.get("id"));
            o.put("name", name);
            out.add(o);
        }
        return out;
    }

    /**
     * Tablas de la app que el script guardado NO produce hoy (en minúsculas), lo hayan producido antes o no. No cuenta las
     * que crea Preparar datos (unificar) ni las de ML. Vacío si no hay script o no se puede interpretar.
     */
    public Set<String> notInScript(String appId) {
        Set<String> out = new LinkedHashSet<>();
        String script = savedScript(appId);
        if (script != null && io.datasense.engine.connect.ScriptSql.isSql(script)) {
            try { script = io.datasense.engine.connect.ScriptSql.toNative(script); } catch (RuntimeException e) { return out; }
        }
        Set<String> made = produced(script);
        if (made == null) return out; // script vacío = ninguna tabla está en el script
        for (Map<String, Object> t : tables.listTables(appId)) {
            String name = String.valueOf(t.get("name")), src = String.valueOf(t.get("source_name"));
            String key = name.strip().toLowerCase(Locale.ROOT);
            if (made.contains(key) || name.startsWith("ML_") || src.startsWith("Preparar datos")) continue;
            out.add(key);
        }
        return out;
    }

    private final Map<String, List<String>> lastErrors = new java.util.concurrent.ConcurrentHashMap<>();

    /** Tablas que la última retirada de la app no pudo retirar (sin respaldo no se borra nada), con el motivo. */
    public List<String> lastErrors(String appId) { return lastErrors.getOrDefault(appId, List.of()); }

    /** Carpeta donde quedan los respaldos de las tablas retiradas de una app. */
    public String backupDir(String appId) { return store.backupRoot().resolve("tablas-retiradas").resolve(appId).toString(); }

    /** Retira del modelo las tablas dadas (por nombre; todas las huérfanas si {@code names} es nulo). Devuelve los nombres retirados. */
    public List<String> retire(String appId, java.util.Collection<String> names) {
        List<Map<String, Object>> victims = new ArrayList<>();
        Set<String> wanted = null;
        if (names != null) {
            wanted = new LinkedHashSet<>();
            for (String n : names) if (n != null) wanted.add(n.strip().toLowerCase(Locale.ROOT));
        }
        for (Map<String, Object> o : orphans(appId)) {
            if (wanted == null || wanted.contains(String.valueOf(o.get("name")).strip().toLowerCase(Locale.ROOT))) victims.add(o);
        }
        List<String> done = new ArrayList<>();
        lastErrors.remove(appId);
        List<String> failed = new ArrayList<>();
        for (Map<String, Object> v : victims) {
            try {
                remove(appId, String.valueOf(v.get("id")), String.valueOf(v.get("name")));
                done.add(String.valueOf(v.get("name")));
            } catch (IllegalStateException e) {
                failed.add(e.getMessage());   // sin respaldo no se borra: la tabla sigue en el modelo
            }
        }
        if (!failed.isEmpty()) lastErrors.put(appId, failed);
        if (!done.isEmpty()) {
            pruneModelDoc(appId, done);
            ask.invalidate(appId);
        }
        return done;
    }

    /**
     * Retira del modelo las tablas dadas aunque el script las siga produciendo (unificar tablas con reemplazo). Cada una
     * queda respaldada y es recuperable; sin respaldo no se borra nada. Devuelve los nombres retirados.
     */
    public List<String> retireNow(String appId, java.util.Collection<String> names) {
        Set<String> wanted = new LinkedHashSet<>();
        for (String n : names) if (n != null) wanted.add(n.strip().toLowerCase(Locale.ROOT));
        List<String> done = new ArrayList<>(), failed = new ArrayList<>();
        lastErrors.remove(appId);
        for (Map<String, Object> t : tables.listTables(appId)) {
            String name = String.valueOf(t.get("name"));
            if (!wanted.contains(name.strip().toLowerCase(Locale.ROOT))) continue;
            try { remove(appId, String.valueOf(t.get("id")), name); done.add(name); }
            catch (IllegalStateException e) { failed.add(e.getMessage()); }
        }
        if (!failed.isEmpty()) lastErrors.put(appId, failed);
        if (!done.isEmpty()) { pruneModelDoc(appId, done); ask.invalidate(appId); }
        return done;
    }

    private static final com.fasterxml.jackson.databind.ObjectMapper JSON = new com.fasterxml.jackson.databind.ObjectMapper();

    /**
     * Respaldo recuperable antes de retirar: {@code {data-dir}/backups/tablas-retiradas/{appId}/{fecha}_{tabla}/} con
     * {@code manifest.json} (filas de la base: tabla, columnas, origen, campos calculados, preparación de campos,
     * asociaciones y notas) y los archivos de datos MOVIDOS (CSV, {@code .big}, {@code .direct}). Lanza si no se pudo
     * dejar el respaldo: en ese caso la tabla no se retira.
     */
    private java.nio.file.Path backup(String appId, String tableId, String name) throws java.io.IOException {
        String stamp = java.time.LocalDateTime.now().format(java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss"));
        String safe = name.replaceAll("[^\\p{L}\\p{N}_.-]", "_");
        java.nio.file.Path dir = store.backupRoot().resolve("tablas-retiradas").resolve(appId).resolve(stamp + "_" + safe + "_" + tableId);
        java.nio.file.Files.createDirectories(dir);
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("app_id", appId);
        m.put("table_id", tableId);
        m.put("table_name", name);
        m.put("retired_at", java.time.Instant.now().toString());
        m.put("reason", "La tabla ya no está en el script de carga");
        m.put("tables", jdbc.queryForList("SELECT * FROM tables WHERE id = ?", tableId));
        m.put("columns", jdbc.queryForList("SELECT * FROM columns WHERE table_id = ?", tableId));
        m.put("table_sources", jdbc.queryForList("SELECT * FROM table_sources WHERE table_id = ?", tableId));
        m.put("calculated_fields", jdbc.queryForList("SELECT * FROM calculated_fields WHERE table_id = ?", tableId));
        m.put("field_overrides", jdbc.queryForList("SELECT * FROM field_overrides WHERE table_id = ?", tableId));
        m.put("table_prepare", jdbc.queryForList("SELECT * FROM table_prepare WHERE table_id = ?", tableId));
        m.put("associations", jdbc.queryForList("SELECT * FROM associations WHERE app_id = ? AND (left_table = ? OR right_table = ?)", appId, name, name));
        m.put("column_notes", jdbc.queryForList("SELECT * FROM column_notes WHERE app_id = ? AND table_name = ?", appId, name));
        m.put("table_notes", jdbc.queryForList("SELECT * FROM table_notes WHERE app_id = ? AND table_name = ?", appId, name));
        java.nio.file.Path manifest = dir.resolve("manifest.json");
        JSON.writerWithDefaultPrettyPrinter().writeValue(manifest.toFile(), m);
        if (java.nio.file.Files.size(manifest) == 0) throw new java.io.IOException("El manifiesto del respaldo quedó vacío.");
        m.put("files", store.moveToBackup(appId, tableId, dir));
        JSON.writerWithDefaultPrettyPrinter().writeValue(manifest.toFile(), m);
        return dir;
    }

    private void remove(String appId, String tableId, String name) {
        try { backup(appId, tableId, name); }
        catch (java.io.IOException | RuntimeException e) {
            throw new IllegalStateException("No se retiró «" + name + "»: no se pudo dejar su respaldo (" + e.getMessage() + ").", e);
        }
        jdbc.update("DELETE FROM calculated_fields WHERE table_id = ?", tableId);
        jdbc.update("DELETE FROM field_overrides WHERE table_id = ?", tableId);
        jdbc.update("DELETE FROM table_sources WHERE table_id = ?", tableId);
        jdbc.update("DELETE FROM table_prepare WHERE table_id = ?", tableId);
        jdbc.update("DELETE FROM associations WHERE app_id = ? AND (left_table = ? OR right_table = ?)", appId, name, name);
        jdbc.update("DELETE FROM column_notes WHERE app_id = ? AND table_name = ?", appId, name);
        jdbc.update("DELETE FROM table_notes WHERE app_id = ? AND table_name = ?", appId, name);
        store.delete(appId, tableId);          // por si quedó algo: los archivos ya se movieron al respaldo
        tables.deleteTable(tableId);           // columnas y la tabla
    }

    /** Quita del documento del Modelado de datos lo que menciona las tablas retiradas (relaciones, enlaces, posiciones). */
    private void pruneModelDoc(String appId, List<String> names) {
        models.forgetTables(appId, names);
    }
}
