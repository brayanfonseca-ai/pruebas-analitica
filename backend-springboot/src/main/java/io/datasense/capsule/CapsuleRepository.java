package io.datasense.capsule;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import io.datasense.auth.Permissions;
import io.datasense.auth.UserRecord;
import io.datasense.engine.DataFrame;
import io.datasense.repo.Ids;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.*;

/**
 * Persistencia de las cápsulas: metadatos en PostgreSQL ({@code capsules}, {@code capsule_versions},
 * {@code capsule_shares}) y el archivo de cada versión en {@code <data-dir>/capsules/<id>/v<n>.pcap}.
 *
 * <p><b>Acceso</b> ({@link #level}): el dueño y los administradores gestionan (compartir, visibilidad, borrar);
 * quien la recibe con «editar» puede además actualizarla; con «ver» puede verla y cargarla en sus apps. Una cápsula
 * con visibilidad {@code org} la ve toda persona con el permiso {@code capsules:view}.</p>
 */
@Repository
public class CapsuleRepository {

    public static final int NONE = 0, VIEW = 1, EDIT = 2, MANAGE = 3;
    /** Versiones que se conservan por cápsula (las más antiguas se borran con su archivo). */
    static final int KEEP_VERSIONS = 10;

    private final JdbcTemplate jdbc;
    private final Path dir;
    private final ObjectMapper mapper = new ObjectMapper();

    public CapsuleRepository(JdbcTemplate jdbc, @Value("${datasense.data-dir}") String dataDir) {
        this.jdbc = jdbc;
        this.dir = Path.of(dataDir, "capsules");
    }

    private static final String SELECT = "SELECT c.*, u.name AS owner_name, u.email AS owner_email, a.name AS source_app_name, "
            + "dc.name AS source_conn_name, dc.connector AS source_connector "
            + "FROM capsules c LEFT JOIN users u ON u.id = c.owner_id LEFT JOIN apps a ON a.id = c.source_app_id "
            + "LEFT JOIN data_connections dc ON dc.id = c.source_conn_id";

    /* ================================ lectura ================================ */

    public Optional<Map<String, Object>> get(String id) {
        return jdbc.queryForList(SELECT + " WHERE c.id = ?", id).stream().findFirst().map(this::shape);
    }

    public Optional<Map<String, Object>> byName(String name) {
        return jdbc.queryForList(SELECT + " WHERE LOWER(c.name) = LOWER(?)", name).stream().findFirst().map(this::shape);
    }

    public boolean nameTaken(String name, String exceptId) {
        Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM capsules WHERE LOWER(name) = LOWER(?) AND id <> ?", Integer.class,
                name, exceptId == null ? "" : exceptId);
        return n != null && n > 0;
    }

    /** Todas las cápsulas que la persona puede ver, con su nivel de acceso en {@code access}. */
    public List<Map<String, Object>> listFor(UserRecord u) {
        List<Map<String, Object>> all = jdbc.queryForList(SELECT + " ORDER BY c.updated_at DESC").stream().map(this::shape).toList();
        Map<String, String> mine = sharesOf(u.id());
        Map<String, Integer> usage = counts("SELECT conn_id, COUNT(*) FROM table_sources WHERE connector = 'capsule' GROUP BY conn_id");
        Map<String, Integer> shared = counts("SELECT capsule_id, COUNT(*) FROM capsule_shares GROUP BY capsule_id");
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> c : all) {
            String id = String.valueOf(c.get("id"));
            int lvl = level(u, c, mine.get(id));
            if (lvl == NONE) continue;
            decorate(c, u, lvl);
            c.put("used_by", usage.getOrDefault(id, 0));
            c.put("shared_count", shared.getOrDefault(id, 0));
            out.add(c);
        }
        return out;
    }

    /** Nivel de acceso de la persona a la cápsula. */
    public int level(UserRecord u, Map<String, Object> c) {
        if (u == null || c == null) return NONE;
        List<String> a = jdbc.queryForList("SELECT access FROM capsule_shares WHERE capsule_id = ? AND user_id = ?", String.class, c.get("id"), u.id());
        return level(u, c, a.isEmpty() ? null : a.get(0));
    }

    private static int level(UserRecord u, Map<String, Object> c, String shared) {
        if (u.isAdmin() || u.id().equals(c.get("owner_id"))) return MANAGE;
        if (!u.has(Permissions.CAPSULES_VIEW)) return NONE;
        if ("edit".equals(shared)) return u.has(Permissions.CAPSULES_CREATE) ? EDIT : VIEW;
        if ("view".equals(shared)) return VIEW;
        return "org".equals(c.get("visibility")) ? VIEW : NONE;
    }

    /** Añade lo que depende de quien mira: nivel, si es suya y qué puede hacer. */
    public Map<String, Object> decorate(Map<String, Object> c, UserRecord u, int lvl) {
        c.put("access", lvl >= MANAGE ? "manage" : lvl == EDIT ? "edit" : "view");
        c.put("mine", u.id().equals(c.get("owner_id")));
        c.put("can_edit", lvl >= EDIT);
        c.put("can_manage", lvl >= MANAGE);
        return c;
    }

    private Map<String, String> sharesOf(String userId) {
        Map<String, String> m = new HashMap<>();
        jdbc.query("SELECT capsule_id, access FROM capsule_shares WHERE user_id = ?", rs -> { m.put(rs.getString(1), rs.getString(2)); }, userId);
        return m;
    }

    /** id → cantidad, de una consulta {@code SELECT id, COUNT(*) … GROUP BY id}. */
    private Map<String, Integer> counts(String sql) {
        Map<String, Integer> m = new HashMap<>();
        jdbc.query(sql, rs -> { m.put(rs.getString(1), rs.getInt(2)); });
        return m;
    }

    /** Tablas de apps que se cargan desde la cápsula: [{app_id, app_name, table_id, table_name, loaded_at}]. */
    public List<Map<String, Object>> usages(String capsuleId) {
        return jdbc.queryForList("SELECT s.app_id, a.name AS app_name, s.table_id, t.name AS table_name, s.created_at AS loaded_at "
                + "FROM table_sources s JOIN apps a ON a.id = s.app_id JOIN tables t ON t.id = s.table_id "
                + "WHERE s.connector = 'capsule' AND s.conn_id = ? ORDER BY a.name, t.name", capsuleId);
    }

    /** Cápsulas de las que se alimenta una app. */
    public List<Map<String, Object>> usedByApp(String appId) {
        return jdbc.queryForList("SELECT s.table_id, t.name AS table_name, s.conn_id AS capsule_id, c.name AS capsule_name, c.current_version, c.refreshed_at "
                + "FROM table_sources s JOIN tables t ON t.id = s.table_id JOIN capsules c ON c.id = s.conn_id "
                + "WHERE s.connector = 'capsule' AND s.app_id = ? ORDER BY t.name", appId);
    }

    /** Experimentos de ML que entrenan directamente sobre la cápsula: [{id, name, runs, last_algorithm, updated_at}]. */
    public List<Map<String, Object>> experiments(String capsuleId) {
        return jdbc.queryForList("SELECT e.id, e.name, e.updated_at, "
                + "(SELECT COUNT(*) FROM ml_runs r WHERE r.experiment_id = e.id) AS runs, "
                + "(SELECT r.algorithm FROM ml_runs r WHERE r.experiment_id = e.id ORDER BY r.created_at DESC LIMIT 1) AS last_algorithm "
                + "FROM ml_experiments e WHERE e.capsule_id = ? ORDER BY e.updated_at DESC", capsuleId);
    }

    public List<Map<String, Object>> sharedWith(String capsuleId) {
        return jdbc.queryForList("SELECT s.user_id, u.name, u.email, u.role, s.access, s.created_at FROM capsule_shares s "
                + "JOIN users u ON u.id = s.user_id WHERE s.capsule_id = ? ORDER BY u.name", capsuleId);
    }

    public List<Map<String, Object>> versions(String capsuleId) {
        return jdbc.queryForList("SELECT version, rows, columns, size_bytes, raw_bytes, checksum, message, author_name, created_at "
                + "FROM capsule_versions WHERE capsule_id = ? ORDER BY version DESC", capsuleId);
    }

    public Optional<Map<String, Object>> version(String capsuleId, int version) {
        return jdbc.queryForList("SELECT * FROM capsule_versions WHERE capsule_id = ? AND version = ?", capsuleId, version).stream().findFirst();
    }

    /* ================================ archivos ================================ */

    private Path file(String id, int version) { return dir.resolve(safe(id)).resolve("v" + version + ".pcap"); }

    private static String safe(String id) {
        if (id == null || !id.matches("[A-Za-z0-9_-]+")) throw new IllegalArgumentException("Id de cápsula inválido.");
        return id;
    }

    public byte[] bytes(String id, int version) {
        try { return Files.readAllBytes(file(id, version)); }
        catch (IOException e) { throw new IllegalStateException("No se encontró el archivo de la versión v" + version + " de la cápsula."); }
    }

    /** Datos de una versión (la actual si {@code version} &lt;= 0). {@code limit} &gt; 0 = solo las primeras filas. */
    public DataFrame data(Map<String, Object> c, int version, int limit) {
        int v = version > 0 ? version : ((Number) c.get("current_version")).intValue();
        if (v <= 0) throw new IllegalStateException("La cápsula «" + c.get("name") + "» todavía no tiene datos.");
        return CapsuleFormat.read(bytes(String.valueOf(c.get("id")), v), limit);
    }

    /* ================================ escritura ================================ */

    public Map<String, Object> create(String name, String description, String tags, String color, String ownerId, String visibility,
                                      String sourceKind, String sourceAppId, String sourceTable) {
        String id = Ids.newId(), now = Ids.now();
        jdbc.update("INSERT INTO capsules (id, name, description, tags, color, owner_id, visibility, source_kind, source_app_id, source_table, created_at, updated_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, name, description == null ? "" : description, tags == null ? "" : tags, color, ownerId,
                "org".equals(visibility) ? "org" : "private", sourceKind, sourceAppId, sourceTable, now, now);
        return get(id).orElseThrow();
    }

    /**
     * Guarda los datos como versión nueva: escribe el archivo, registra la versión, actualiza la cápsula y conserva
     * solo las {@link #KEEP_VERSIONS} más recientes. Devuelve el número de versión.
     */
    public int saveVersion(String id, DataFrame df, List<Map<String, Object>> schema, String message, UserRecord author) {
        List<String> types = schema.stream().map(s -> String.valueOf(s.get("type"))).toList();
        CapsuleFormat.Written w = CapsuleFormat.write(df, types);
        Integer cur = jdbc.queryForObject("SELECT COALESCE(MAX(version), 0) FROM capsule_versions WHERE capsule_id = ?", Integer.class, id);
        int v = (cur == null ? 0 : cur) + 1;
        Path p = file(id, v);
        try {
            Files.createDirectories(p.getParent());
            Path tmp = p.resolveSibling(p.getFileName() + ".tmp");
            Files.write(tmp, w.bytes());
            Files.move(tmp, p, java.nio.file.StandardCopyOption.REPLACE_EXISTING, java.nio.file.StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        String now = Ids.now(), json = write(schema);
        jdbc.update("INSERT INTO capsule_versions (capsule_id, version, rows, columns, size_bytes, raw_bytes, schema_json, checksum, message, author_id, author_name, created_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                id, v, df.rowCount(), df.columns().size(), (long) w.bytes().length, w.rawBytes(), json, w.sha256(),
                message == null ? "" : message, author == null ? null : author.id(), author == null ? "Automatización" : author.name(), now);
        jdbc.update("UPDATE capsules SET current_version = ?, rows = ?, columns = ?, size_bytes = ?, raw_bytes = ?, schema_json = ?, "
                        + "refreshed_at = ?, last_status = 'ok', last_message = ?, updated_at = ? WHERE id = ?",
                v, df.rowCount(), df.columns().size(), (long) w.bytes().length, w.rawBytes(), json, now, message, now, id);
        prune(id);
        return v;
    }

    private void prune(String id) {
        List<Integer> old = jdbc.queryForList("SELECT version FROM capsule_versions WHERE capsule_id = ? ORDER BY version DESC OFFSET ?",
                Integer.class, id, KEEP_VERSIONS);
        for (Integer v : old) {
            jdbc.update("DELETE FROM capsule_versions WHERE capsule_id = ? AND version = ?", id, v);
            try { Files.deleteIfExists(file(id, v)); } catch (IOException ignored) { /* se reintenta en la próxima poda */ }
        }
    }

    /** Vuelve a una versión anterior copiándola como versión nueva (no se pierde nada). */
    public int restore(String id, int version, UserRecord author) {
        Map<String, Object> v = version(id, version).orElseThrow(() -> new IllegalArgumentException("Versión no encontrada: v" + version));
        DataFrame df = CapsuleFormat.read(bytes(id, version), 0);
        return saveVersion(id, df, parse(String.valueOf(v.get("schema_json"))), "Restaurada desde v" + version, author);
    }

    public void markFailed(String id, String message) {
        jdbc.update("UPDATE capsules SET last_status = 'error', last_message = ?, updated_at = ? WHERE id = ?", message, Ids.now(), id);
    }

    public void update(String id, String name, String description, String tags, String color, String visibility) {
        Map<String, Object> c = jdbc.queryForMap("SELECT name, description, tags, color, visibility FROM capsules WHERE id = ?", id);
        jdbc.update("UPDATE capsules SET name = ?, description = ?, tags = ?, color = ?, visibility = ?, updated_at = ? WHERE id = ?",
                name != null ? name : c.get("name"),
                description != null ? description : c.get("description"),
                tags != null ? tags : c.get("tags"),
                color != null ? (color.isBlank() ? null : color) : c.get("color"),
                visibility != null ? ("org".equals(visibility) ? "org" : "private") : c.get("visibility"),
                Ids.now(), id);
        // Las tablas que se alimentan de ella muestran el nombre nuevo en su origen.
        if (name != null) jdbc.update("UPDATE table_sources SET conn_name = ? WHERE connector = 'capsule' AND conn_id = ?", name, id);
    }

    /** Origen = conexión: guarda la conexión y los parámetros de extracción (sin secretos: la config vive en la conexión). */
    public void setConnectionSource(String id, String connId, Map<String, Object> params, String label) {
        jdbc.update("UPDATE capsules SET source_conn_id = ?, source_params = ?, source_table = ?, updated_at = ? WHERE id = ?",
                connId, write(params), label, Ids.now(), id);
    }

    /** Parámetros de extracción guardados (vacío si no es de una conexión). */
    public Map<String, Object> sourceParams(String id) {
        List<String> l = jdbc.queryForList("SELECT source_params FROM capsules WHERE id = ?", String.class, id);
        if (l.isEmpty() || l.get(0) == null) return new LinkedHashMap<>();
        try { return mapper.readValue(l.get(0), new TypeReference<LinkedHashMap<String, Object>>() {}); }
        catch (Exception e) { return new LinkedHashMap<>(); }
    }

    public void setSource(String id, String appId, String table) {
        jdbc.update("UPDATE capsules SET source_app_id = ?, source_table = ?, updated_at = ? WHERE id = ?", appId, table, Ids.now(), id);
    }

    public void certify(String id, boolean on, String by) {
        jdbc.update("UPDATE capsules SET certified = ?, certified_by = ?, certified_at = ?, updated_at = ? WHERE id = ?",
                on ? 1 : 0, on ? by : null, on ? Ids.now() : null, Ids.now(), id);
    }

    /** Reemplaza la lista de personas con acceso: {user_id → view|edit}. */
    public void setShares(String id, Map<String, String> access, String sharedBy) {
        jdbc.update("DELETE FROM capsule_shares WHERE capsule_id = ?", id);
        String now = Ids.now();
        for (var e : access.entrySet()) {
            jdbc.update("INSERT INTO capsule_shares (capsule_id, user_id, access, shared_by, created_at) VALUES (?, ?, ?, ?, ?)",
                    id, e.getKey(), "edit".equals(e.getValue()) ? "edit" : "view", sharedBy, now);
        }
    }

    public void delete(String id) {
        jdbc.update("DELETE FROM table_sources WHERE connector = 'capsule' AND conn_id = ?", id);
        jdbc.update("DELETE FROM capsules WHERE id = ?", id);
        Path d = dir.resolve(safe(id));
        if (!Files.exists(d)) return;
        try (var walk = Files.walk(d)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> { try { Files.deleteIfExists(p); } catch (IOException ignored) { } });
        } catch (IOException ignored) { /* los archivos huérfanos no afectan a la plataforma */ }
    }

    /** Al eliminar a un usuario: sus cápsulas pasan a otro y desaparecen sus accesos compartidos. */
    public int reassign(String fromUserId, String toUserId) {
        jdbc.update("DELETE FROM capsule_shares WHERE user_id = ?", fromUserId);
        jdbc.update("DELETE FROM capsule_shares WHERE user_id = ? AND capsule_id IN (SELECT id FROM capsules WHERE owner_id = ?)", toUserId, fromUserId);
        return jdbc.update("UPDATE capsules SET owner_id = ? WHERE owner_id = ?", toUserId, fromUserId);
    }

    /* ================================ formato de salida ================================ */

    private Map<String, Object> shape(Map<String, Object> r) {
        Map<String, Object> m = new LinkedHashMap<>();
        for (String k : List.of("id", "name", "description", "color", "owner_id", "owner_name", "owner_email", "visibility",
                "source_kind", "source_app_id", "source_app_name", "source_table", "source_conn_id", "source_conn_name", "source_connector",
                "certified_by", "certified_at",
                "refreshed_at", "last_status", "last_message", "created_at", "updated_at")) m.put(k, r.get(k));
        String tags = String.valueOf(r.getOrDefault("tags", ""));
        m.put("tags", Arrays.stream(tags.split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList());
        m.put("current_version", num(r.get("current_version")));
        m.put("rows", num(r.get("rows")));
        m.put("columns", num(r.get("columns")));
        long size = lng(r.get("size_bytes")), raw = lng(r.get("raw_bytes"));
        m.put("size_bytes", size);
        m.put("raw_bytes", raw);
        m.put("saving_pct", raw > 0 ? Math.max(0, Math.round((1 - (double) size / raw) * 1000) / 10.0) : 0.0);
        m.put("certified", num(r.get("certified")) == 1);
        m.put("schema", parse(String.valueOf(r.getOrDefault("schema_json", "[]"))));
        m.put("script", "LOAD * FROM [capsule://" + r.get("name") + "];");
        return m;
    }

    private static int num(Object o) { return o instanceof Number n ? n.intValue() : 0; }
    private static long lng(Object o) { return o instanceof Number n ? n.longValue() : 0L; }

    List<Map<String, Object>> parse(String json) {
        try { return mapper.readValue(json, new TypeReference<List<Map<String, Object>>>() {}); }
        catch (Exception e) { return List.of(); }
    }

    private String write(Object o) {
        try { return mapper.writeValueAsString(o); } catch (Exception e) { return "[]"; }
    }
}
