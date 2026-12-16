package io.datasense.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.*;

/** Acceso a las tablas {@code collections} y {@code collection_items}. Una colección solo organiza apps: no da acceso. */
@Repository
public class CollectionRepository {

    /** Fila de una colección (sin sus apps). */
    public record CollRow(String id, String name, String description, String visibility, String owner_id, String owner_name,
                          String created_at, String updated_at) {}

    private final JdbcTemplate jdbc;

    public CollectionRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private static final String SELECT = "SELECT c.id, c.name, c.description, c.visibility, c.owner_id, u.name AS owner_name, c.created_at, c.updated_at "
            + "FROM collections c LEFT JOIN users u ON u.id = c.owner_id";

    private static final RowMapper<CollRow> MAPPER = (rs, i) -> new CollRow(
            rs.getString("id"), rs.getString("name"), rs.getString("description"), rs.getString("visibility"),
            rs.getString("owner_id"), rs.getString("owner_name"), rs.getString("created_at"), rs.getString("updated_at"));

    public List<CollRow> list() {
        return jdbc.query(SELECT + " ORDER BY c.updated_at DESC", MAPPER);
    }

    public Optional<CollRow> get(String id) {
        return jdbc.query(SELECT + " WHERE c.id = ?", MAPPER, id).stream().findFirst();
    }

    public CollRow create(String name, String description, String visibility, String ownerId) {
        String id = Ids.newId();
        String now = Ids.now();
        String vis = (visibility == null || visibility.isBlank()) ? "privada" : visibility;
        jdbc.update("INSERT INTO collections (id, name, description, visibility, owner_id, created_at, updated_at) "
                + "VALUES (?, ?, ?, ?, ?, ?, ?)", id, name, description, vis, ownerId, now, now);
        ActivityLog.record(jdbc, ownerId, "collection", name, description, null, id, null);
        return get(id).orElseThrow();
    }

    public Optional<CollRow> update(String id, String name, String description, String visibility) {
        int n = jdbc.update("UPDATE collections SET name = ?, description = ?, visibility = ?, updated_at = ? WHERE id = ?",
                name, description, visibility, Ids.now(), id);
        return n > 0 ? get(id) : Optional.empty();
    }

    public boolean delete(String id) {
        return jdbc.update("DELETE FROM collections WHERE id = ?", id) > 0;
    }

    /** {collection_id → ids de app en orden}. */
    public Map<String, List<String>> allItems() {
        Map<String, List<String>> out = new HashMap<>();
        jdbc.query("SELECT collection_id, app_id FROM collection_items ORDER BY position, app_id",
                rs -> { out.computeIfAbsent(rs.getString(1), k -> new ArrayList<>()).add(rs.getString(2)); });
        return out;
    }

    public List<String> items(String collectionId) {
        return jdbc.queryForList("SELECT app_id FROM collection_items WHERE collection_id = ? ORDER BY position, app_id", String.class, collectionId);
    }

    public void addItem(String collectionId, String appId) {
        Integer pos = jdbc.queryForObject("SELECT COALESCE(MAX(position), -1) + 1 FROM collection_items WHERE collection_id = ?", Integer.class, collectionId);
        jdbc.update("INSERT INTO collection_items (collection_id, app_id, position) VALUES (?, ?, ?) ON CONFLICT (collection_id, app_id) DO NOTHING",
                collectionId, appId, pos == null ? 0 : pos);
        jdbc.update("UPDATE collections SET updated_at = ? WHERE id = ?", Ids.now(), collectionId);
    }

    public boolean removeItem(String collectionId, String appId) {
        boolean ok = jdbc.update("DELETE FROM collection_items WHERE collection_id = ? AND app_id = ?", collectionId, appId) > 0;
        if (ok) jdbc.update("UPDATE collections SET updated_at = ? WHERE id = ?", Ids.now(), collectionId);
        return ok;
    }
}
