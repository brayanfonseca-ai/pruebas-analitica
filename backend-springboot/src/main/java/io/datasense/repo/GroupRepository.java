package io.datasense.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.*;

/** Grupos de usuarios ({@code user_groups}) y sus miembros ({@code user_group_members}). */
@Repository
public class GroupRepository {

    private final JdbcTemplate jdbc;

    public GroupRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Grupos con su lista de miembros {id, name, email} y {@code members_count}. */
    public List<Map<String, Object>> list() {
        return build(null);
    }

    public Optional<Map<String, Object>> get(String id) {
        return build(id).stream().findFirst();
    }

    public Optional<String> findIdByName(String name) {
        return jdbc.queryForList("SELECT id FROM user_groups WHERE lower(name) = lower(?)", String.class, name).stream().findFirst();
    }

    public Map<String, Object> create(String name, String description, List<String> userIds) {
        String id = Ids.newId();
        String now = Ids.now();
        jdbc.update("INSERT INTO user_groups (id, name, description, created_at, updated_at) VALUES (?,?,?,?,?)", id, name, description, now, now);
        if (userIds != null && !userIds.isEmpty()) setMembers(id, userIds);
        return get(id).orElseThrow();
    }

    public Optional<Map<String, Object>> update(String id, String name, String description) {
        int n = jdbc.update("UPDATE user_groups SET name = ?, description = ?, updated_at = ? WHERE id = ?", name, description, Ids.now(), id);
        return n > 0 ? get(id) : Optional.empty();
    }

    public boolean delete(String id) {
        return jdbc.update("DELETE FROM user_groups WHERE id = ?", id) > 0;
    }

    /** Reemplaza los miembros del grupo. */
    public void setMembers(String groupId, Collection<String> userIds) {
        jdbc.update("DELETE FROM user_group_members WHERE group_id = ?", groupId);
        for (String uid : new LinkedHashSet<>(userIds)) {
            jdbc.update("INSERT INTO user_group_members (group_id, user_id) VALUES (?, ?)", groupId, uid);
        }
        jdbc.update("UPDATE user_groups SET updated_at = ? WHERE id = ?", Ids.now(), groupId);
    }

    public Set<String> existingUserIds(Collection<String> ids) {
        Set<String> found = new HashSet<>();
        for (String id : ids) {
            if (!jdbc.queryForList("SELECT id FROM users WHERE id = ?", String.class, id).isEmpty()) found.add(id);
        }
        return found;
    }

    private List<Map<String, Object>> build(String onlyId) {
        List<Map<String, Object>> groups = jdbc.query(
                "SELECT id, name, description, created_at, updated_at FROM user_groups" + (onlyId == null ? "" : " WHERE id = ?") + " ORDER BY lower(name)",
                (rs, i) -> {
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", rs.getString("id"));
                    m.put("name", rs.getString("name"));
                    m.put("description", rs.getString("description"));
                    m.put("created_at", rs.getString("created_at"));
                    m.put("updated_at", rs.getString("updated_at"));
                    m.put("members", new ArrayList<Map<String, Object>>());
                    return m;
                }, onlyId == null ? new Object[0] : new Object[]{onlyId});
        Map<String, Map<String, Object>> byId = new HashMap<>();
        for (Map<String, Object> g : groups) byId.put((String) g.get("id"), g);
        jdbc.query("SELECT gm.group_id, u.id, u.name, u.email FROM user_group_members gm JOIN users u ON u.id = gm.user_id ORDER BY lower(u.name)", rs -> {
            Map<String, Object> g = byId.get(rs.getString("group_id"));
            if (g == null) return;
            Map<String, Object> mem = new LinkedHashMap<>();
            mem.put("id", rs.getString("id"));
            mem.put("name", rs.getString("name"));
            mem.put("email", rs.getString("email"));
            @SuppressWarnings("unchecked") List<Map<String, Object>> l = (List<Map<String, Object>>) g.get("members");
            l.add(mem);
        });
        for (Map<String, Object> g : groups) g.put("members_count", ((List<?>) g.get("members")).size());
        return groups;
    }
}
