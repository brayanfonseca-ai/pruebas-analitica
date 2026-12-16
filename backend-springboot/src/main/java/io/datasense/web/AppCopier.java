package io.datasense.web;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import io.datasense.engine.BigTables;
import io.datasense.engine.TableStore;
import io.datasense.repo.Ids;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/**
 * Copia profunda de una app: todo lo que DEFINE la app (tablas y columnas, sus datos en disco incluidas las tablas
 * grandes {@code *.big}, hojas y objetos, elementos maestros y sus versiones, script y su historial, asociaciones,
 * orígenes de las tablas, preparación de campos, modelo lógico y notas para el agente).
 *
 * <p><b>No</b> se copia lo que es de uso o de ejecución de cada app: visitas ({@code app_views}), comentarios,
 * cuadernos personales, alertas, listas de acción y vigilante (con su historial), cargas programadas e historial de
 * cargas, experimentos de ML y tokens de embedding.</p>
 *
 * <p>Al <b>reemplazar</b> el contenido de una copia publicada se conserva el id de la app y el de las hojas y
 * elementos maestros que ya existían (se emparejan por hoja de origen y por tipo + nombre), de modo que los enlaces,
 * embeds, comentarios, alertas y estadísticas de uso siguen funcionando.</p>
 */
@Service
public class AppCopier {

    /** Clave de {@code props} de una hoja copiada: id de la hoja de la app de origen (para emparejar al reemplazar). */
    public static final String SOURCE_SHEET_KEY = "source_sheet_id";

    private final JdbcTemplate jdbc;
    private final TableStore store;
    private final ObjectMapper mapper = new ObjectMapper();

    public AppCopier(JdbcTemplate jdbc, TableStore store) {
        this.jdbc = jdbc;
        this.store = store;
    }

    /**
     * Crea una app nueva con el contenido de {@code srcId}.
     *
     * @param publishAll   true = todas las hojas quedan públicas (publicación); false = conservan su visibilidad
     * @param markSource   true = guarda el id de la hoja de origen en {@code props} (para poder reemplazar después)
     */
    @Transactional(rollbackFor = Exception.class)
    public String copyToNew(String srcId, String name, String ownerId, String spaceId, String stage,
                            String sourceAppId, int publishVersion, String publishedBy, boolean publishAll, boolean markSource) {
        String dstId = Ids.newId();
        String now = Ids.now();
        jdbc.update("INSERT INTO apps (id, name, created_at, owner_id, stage, space_id, source_app_id, published_at, published_by, publish_version) "
                        + "VALUES (?,?,?,?,?,?,?,?,?,?)",
                dstId, name, now, ownerId, stage, spaceId, sourceAppId, publishVersion > 0 ? now : null, publishedBy, publishVersion);
        List<Path> created = new ArrayList<>();
        try {
            copyContent(srcId, dstId, false, publishAll, markSource, created);
        } catch (RuntimeException e) {
            deleteQuietly(created);
            throw e;
        }
        registerRollbackCleanup(created);
        io.datasense.repo.ActivityLog.record(jdbc, ownerId, publishVersion > 0 ? "publish" : "app", name,
                publishVersion > 0 ? "Publicada en el espacio" : "Copia de una app", dstId, dstId, null);
        return dstId;
    }

    /** Reemplaza el contenido de la copia {@code dstId} (conserva su id) por el de {@code srcId}. */
    @Transactional(rollbackFor = Exception.class)
    public void replaceContent(String srcId, String dstId, String publishedBy) {
        List<Path> created = new ArrayList<>();
        List<String> oldTableIds = jdbc.queryForList("SELECT id FROM tables WHERE app_id = ?", String.class, dstId);
        try {
            copyContent(srcId, dstId, true, true, true, created);
            jdbc.update("UPDATE apps SET published_at = ?, published_by = ?, publish_version = publish_version + 1 WHERE id = ?",
                    Ids.now(), publishedBy, dstId);
        } catch (RuntimeException e) {
            deleteQuietly(created);
            throw e;
        }
        registerRollbackCleanup(created);
        // Los archivos de las tablas anteriores solo se borran cuando la transacción se confirma.
        Runnable cleanup = () -> {
            for (String tid : oldTableIds) store.delete(dstId, tid);
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override public void afterCommit() { cleanup.run(); }
            });
        } else {
            cleanup.run();
        }
    }

    /* ---------------- Copia del contenido ---------------- */

    private void copyContent(String src, String dst, boolean replace, boolean publishAll, boolean markSource, List<Path> created) {
        Map<String, String> ids = new LinkedHashMap<>(); // id de origen → id de destino (tablas, elementos maestros, hojas)

        if (replace) {
            jdbc.update("DELETE FROM tables WHERE app_id = ?", dst); // las columnas caen en cascada
            for (String t : List.of("table_sources", "field_overrides", "associations", "data_model", "script_versions", "scripts", "logical_model",
                    "app_notes", "table_notes", "column_notes")) {
                jdbc.update("DELETE FROM " + t + " WHERE app_id = ?", dst);
            }
        }

        // 1. Tablas y columnas: ids nuevos.
        List<Map<String, Object>> tables = jdbc.queryForList(
                "SELECT id, name, source_name, created_at FROM tables WHERE app_id = ? ORDER BY created_at, id", src);
        Map<String, String> tableIds = new LinkedHashMap<>();
        for (Map<String, Object> t : tables) {
            String oldId = (String) t.get("id"), newId = Ids.newId();
            tableIds.put(oldId, newId);
            ids.put(oldId, newId);
            jdbc.update("INSERT INTO tables (id, app_id, name, source_name, created_at) VALUES (?,?,?,?,?)",
                    newId, dst, t.get("name"), t.get("source_name"), t.get("created_at"));
            for (Map<String, Object> c : jdbc.queryForList(
                    "SELECT name, logical_type, null_count, distinct_count FROM columns WHERE table_id = ? ORDER BY seq", oldId)) {
                jdbc.update("INSERT INTO columns (id, table_id, name, logical_type, null_count, distinct_count) VALUES (?,?,?,?,?,?)",
                        Ids.newId(), newId, c.get("name"), c.get("logical_type"), c.get("null_count"), c.get("distinct_count"));
            }
        }

        // 2. Elementos maestros: al reemplazar se emparejan por tipo + nombre y conservan su id.
        Map<String, String> existingItems = new HashMap<>();
        if (replace) {
            for (Map<String, Object> r : jdbc.queryForList("SELECT id, kind, name FROM master_items WHERE app_id = ?", dst))
                existingItems.put(r.get("kind") + "|" + String.valueOf(r.get("name")).toLowerCase(), (String) r.get("id"));
        }
        List<Map<String, Object>> items = jdbc.queryForList(
                "SELECT id, kind, name, expression, description, resolved_json, created_at, updated_at, certified, certified_by, certified_at, "
                        + "certified_note, version, format_json FROM master_items WHERE app_id = ? ORDER BY created_at, id", src);
        Set<String> keptItems = new HashSet<>();
        for (Map<String, Object> it : items) {
            String key = it.get("kind") + "|" + String.valueOf(it.get("name")).toLowerCase();
            String target = existingItems.get(key);
            ids.put((String) it.get("id"), target != null ? target : Ids.newId());
            if (target != null) keptItems.add(target);
        }
        // 3. Hojas: al reemplazar se emparejan por la hoja de origen guardada en props.
        Map<String, String> existingSheets = new HashMap<>();
        if (replace) {
            for (Map<String, Object> r : jdbc.queryForList("SELECT id, doc_json FROM app_sheets WHERE app_id = ?", dst)) {
                Object from = parse(String.valueOf(r.get("doc_json"))).get("props") instanceof Map<?, ?> p ? p.get(SOURCE_SHEET_KEY) : null;
                if (from != null) existingSheets.put(String.valueOf(from), (String) r.get("id"));
            }
        }
        List<Map<String, Object>> sheets = jdbc.queryForList(
                "SELECT id, title, description, position, doc_json, visibility, created_at FROM app_sheets WHERE app_id = ? ORDER BY position, created_at", src);
        Set<String> keptSheets = new HashSet<>();
        for (Map<String, Object> s : sheets) {
            String target = existingSheets.get((String) s.get("id"));
            ids.put((String) s.get("id"), target != null ? target : Ids.newId());
            if (target != null) keptSheets.add(target);
        }

        // 4. Escribe elementos maestros (con las referencias reescritas).
        if (replace) {
            for (String existing : new HashSet<>(existingItems.values())) {
                if (!keptItems.contains(existing)) jdbc.update("DELETE FROM master_items WHERE id = ?", existing);
            }
        }
        for (Map<String, Object> it : items) {
            String oldId = (String) it.get("id"), newId = ids.get(oldId);
            boolean exists = replace && existingItems.containsValue(newId);
            if (exists) {
                jdbc.update("UPDATE master_items SET name = ?, expression = ?, description = ?, resolved_json = ?, updated_at = ?, certified = ?, "
                                + "certified_by = ?, certified_at = ?, certified_note = ?, version = ?, format_json = ? WHERE id = ?",
                        it.get("name"), remap((String) it.get("expression"), ids), it.get("description"), remap((String) it.get("resolved_json"), ids),
                        it.get("updated_at"), it.get("certified"), it.get("certified_by"), it.get("certified_at"), it.get("certified_note"),
                        it.get("version"), remap((String) it.get("format_json"), ids), newId);
                jdbc.update("DELETE FROM master_item_versions WHERE item_id = ?", newId);
            } else {
                jdbc.update("INSERT INTO master_items (id, app_id, kind, name, expression, description, resolved_json, created_at, updated_at, certified, "
                                + "certified_by, certified_at, certified_note, version, format_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        newId, dst, it.get("kind"), it.get("name"), remap((String) it.get("expression"), ids), it.get("description"),
                        remap((String) it.get("resolved_json"), ids), it.get("created_at"), it.get("updated_at"), it.get("certified"),
                        it.get("certified_by"), it.get("certified_at"), it.get("certified_note"), it.get("version"), remap((String) it.get("format_json"), ids));
            }
            jdbc.update("INSERT INTO master_item_versions (item_id, version, name, expression, description, message, author_name, created_at) "
                    + "SELECT ?, version, name, expression, description, message, author_name, created_at FROM master_item_versions WHERE item_id = ?", newId, oldId);
        }

        // 5. Escribe hojas.
        if (replace) {
            for (String existing : new HashSet<>(existingSheets.values())) {
                if (!keptSheets.contains(existing)) jdbc.update("DELETE FROM app_sheets WHERE id = ?", existing);
            }
        }
        String now = Ids.now();
        int pos = 0;
        for (Map<String, Object> s : sheets) {
            String oldId = (String) s.get("id"), newId = ids.get(oldId);
            // Primero se reescriben las referencias (tablas, elementos maestros, hojas) y luego se marca la hoja de
            // origen: así ese id no se reescribe y permite emparejar la hoja al volver a publicar.
            Map<String, Object> doc = parse(remap((String) s.get("doc_json"), ids));
            Map<String, Object> props = new LinkedHashMap<>();
            if (doc.get("props") instanceof Map<?, ?> p) p.forEach((k, v) -> props.put(String.valueOf(k), v));
            if (markSource) props.put(SOURCE_SHEET_KEY, oldId);
            else props.remove(SOURCE_SHEET_KEY);
            doc.put("props", props);
            String docJson = write(doc);
            String visibility = publishAll ? "publica" : (String) s.get("visibility");
            if (replace && keptSheets.contains(newId)) {
                jdbc.update("UPDATE app_sheets SET title = ?, description = ?, position = ?, doc_json = ?, visibility = ?, updated_at = ? WHERE id = ?",
                        s.get("title"), s.get("description"), pos, docJson, visibility, now, newId);
            } else {
                jdbc.update("INSERT INTO app_sheets (id, app_id, title, description, position, doc_json, visibility, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                        newId, dst, s.get("title"), s.get("description"), pos, docJson, visibility, now, now);
            }
            pos++;
        }

        // 6. Script, asociaciones, orígenes, preparación de campos, modelo lógico y notas.
        jdbc.update("INSERT INTO scripts (app_id, text, updated_at) SELECT ?, text, updated_at FROM scripts WHERE app_id = ?", dst, src);
        jdbc.update("INSERT INTO script_versions (app_id, version, text, message, author_id, author_name, created_at) "
                + "SELECT ?, version, text, message, author_id, author_name, created_at FROM script_versions WHERE app_id = ?", dst, src);
        for (Map<String, Object> a : jdbc.queryForList("SELECT left_table, right_table, fields_json, basis, confidence, is_custom FROM associations WHERE app_id = ?", src)) {
            jdbc.update("INSERT INTO associations (id, app_id, left_table, right_table, fields_json, basis, confidence, is_custom) VALUES (?,?,?,?,?,?,?,?)",
                    Ids.newId(), dst, a.get("left_table"), a.get("right_table"), remap((String) a.get("fields_json"), ids), a.get("basis"), a.get("confidence"), a.get("is_custom"));
        }
        // Modelado de datos (relaciones por nombre de tabla y campo: se copia tal cual).
        jdbc.update("INSERT INTO data_model (app_id, doc_json, updated_at) SELECT ?, doc_json, updated_at FROM data_model WHERE app_id = ?", dst, src);
        for (Map<String, Object> ts : jdbc.queryForList("SELECT table_id, conn_id, conn_name, connector, params_json, created_at FROM table_sources WHERE app_id = ?", src)) {
            String nt = tableIds.get((String) ts.get("table_id"));
            if (nt == null) continue;
            jdbc.update("INSERT INTO table_sources (table_id, app_id, conn_id, conn_name, connector, params_json, created_at) VALUES (?,?,?,?,?,?,?)",
                    nt, dst, ts.get("conn_id"), ts.get("conn_name"), ts.get("connector"), remap((String) ts.get("params_json"), ids), ts.get("created_at"));
        }
        for (Map<String, Object> fo : jdbc.queryForList("SELECT table_id, source_field, rename, forced_type, hidden, updated_at FROM field_overrides WHERE app_id = ? ORDER BY seq", src)) {
            String nt = tableIds.get((String) fo.get("table_id"));
            if (nt == null) continue;
            jdbc.update("INSERT INTO field_overrides (id, app_id, table_id, source_field, rename, forced_type, hidden, updated_at) VALUES (?,?,?,?,?,?,?,?)",
                    Ids.newId(), dst, nt, fo.get("source_field"), fo.get("rename"), fo.get("forced_type"), fo.get("hidden"), fo.get("updated_at"));
        }
        for (Map<String, Object> cf : jdbc.queryForList("SELECT table_id, name, expr, description, position, created_at, updated_at FROM calculated_fields WHERE app_id = ? ORDER BY position", src)) {
            String nt = tableIds.get((String) cf.get("table_id"));
            if (nt == null) continue;
            jdbc.update("INSERT INTO calculated_fields (id, app_id, table_id, name, expr, description, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                    Ids.newId(), dst, nt, cf.get("name"), cf.get("expr"), cf.get("description"), cf.get("position"), cf.get("created_at"), cf.get("updated_at"));
        }
        for (Map<String, Object> lm : jdbc.queryForList("SELECT enabled, doc_json, updated_at FROM logical_model WHERE app_id = ?", src)) {
            jdbc.update("INSERT INTO logical_model (app_id, enabled, doc_json, updated_at) VALUES (?,?,?,?)",
                    dst, lm.get("enabled"), remap((String) lm.get("doc_json"), ids), lm.get("updated_at"));
        }
        jdbc.update("INSERT INTO app_notes (app_id, text, updated_by, updated_at) SELECT ?, text, updated_by, updated_at FROM app_notes WHERE app_id = ?", dst, src);
        jdbc.update("INSERT INTO table_notes (app_id, table_name, description, grain, updated_by, updated_at) "
                + "SELECT ?, table_name, description, grain, updated_by, updated_at FROM table_notes WHERE app_id = ?", dst, src);
        jdbc.update("INSERT INTO column_notes (app_id, table_name, column_name, description, semantic, synonyms, joins_json, updated_by, updated_at) "
                + "SELECT ?, table_name, column_name, description, semantic, synonyms, joins_json, updated_by, updated_at FROM column_notes WHERE app_id = ?", dst, src);

        // 7. Datos en disco (CSV y tablas grandes *.big). Solo los de las tablas registradas.
        Path from = store.appDir(src), to = store.appDir(dst);
        for (Map.Entry<String, String> e : tableIds.entrySet()) {
            copyIfExists(from.resolve(e.getKey() + ".csv"), to.resolve(e.getValue() + ".csv"), created);
            copyIfExists(from.resolve(e.getKey() + ".big"), to.resolve(e.getValue() + ".big"), created);
            copyIfExists(from.resolve(e.getKey() + ".direct"), to.resolve(e.getValue() + ".direct"), created);
        }
    }

    /* ---------------- Utilidades ---------------- */

    private static String remap(String text, Map<String, String> ids) {
        if (text == null) return null;
        String out = text;
        for (Map.Entry<String, String> e : ids.entrySet()) {
            if (out.contains(e.getKey())) out = out.replace(e.getKey(), e.getValue());
        }
        return out;
    }

    private Map<String, Object> parse(String json) {
        try { return new LinkedHashMap<>(mapper.readValue(json == null ? "{}" : json, new TypeReference<Map<String, Object>>() {})); }
        catch (Exception e) { return new LinkedHashMap<>(); }
    }

    private String write(Object o) {
        try { return mapper.writeValueAsString(o); }
        catch (Exception e) { throw new IllegalStateException("No se pudo serializar la hoja.", e); }
    }

    private static void copyIfExists(Path from, Path to, List<Path> created) {
        if (!Files.exists(from)) return;
        try {
            Files.createDirectories(to.getParent());
            created.add(to);
            if (Files.isDirectory(from)) {
                try (var walk = Files.walk(from)) {
                    for (Path p : (Iterable<Path>) walk::iterator) {
                        Path target = to.resolve(from.relativize(p).toString());
                        if (Files.isDirectory(p)) Files.createDirectories(target);
                        else Files.copy(p, target);
                    }
                }
            } else {
                Files.copy(from, to);
            }
        } catch (IOException e) {
            throw new UncheckedIOException("No se pudieron copiar los datos de la app: " + e.getMessage(), e);
        }
    }

    /** Si la transacción se revierte, borra los archivos que ya se habían copiado. */
    private void registerRollbackCleanup(List<Path> created) {
        if (!TransactionSynchronizationManager.isSynchronizationActive() || created.isEmpty()) return;
        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override public void afterCompletion(int status) {
                if (status != STATUS_COMMITTED) deleteQuietly(created);
            }
        });
    }

    private static void deleteQuietly(List<Path> paths) {
        for (Path p : paths) {
            if (p.getFileName().toString().endsWith(".big") || p.getFileName().toString().endsWith(".direct")) BigTables.deleteDir(p);
            else try { Files.deleteIfExists(p); } catch (IOException ignored) {}
        }
    }
}
