package io.datasense.repo;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import io.datasense.auth.UserRecord;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.*;

/**
 * Espacios (modelo de Qlik Cloud) y sus miembros. Un espacio es <b>compartido</b> ({@code shared}: desarrollo y
 * colaboración) o <b>gestionado</b> ({@code managed}: producción y consumo). Los roles se suman: una persona recibe la
 * unión de los roles que tiene directamente, por sus grupos y por la pertenencia «todos».
 */
@Repository
public class SpaceRepository {

    public static final String SHARED = "shared", MANAGED = "managed";
    /** Roles asignables (el dueño, {@code owner}, es implícito por {@code spaces.owner_id}). */
    public static final List<String> SHARED_ROLES = List.of("manage", "edit", "view");
    public static final List<String> MANAGED_ROLES = List.of("manage", "publish", "contribute", "view", "operate");
    public static final List<String> PRINCIPALS = List.of("user", "group", "all");

    public record SpaceRow(String id, String name, String type, String description, String owner_id, String owner_name,
                           String created_at, String updated_at) {}

    /** Miembro de un espacio tal como lo ve la API (con el nombre resuelto). */
    public record MemberRow(String principal_type, String principal_id, String name, String email, List<String> roles, String created_at) {}

    /** Miembro a guardar. */
    public record MemberIn(String principal_type, String principal_id, List<String> roles) {}

    private final JdbcTemplate jdbc;
    private final ObjectMapper mapper = new ObjectMapper();

    public SpaceRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public static List<String> rolesFor(String type) {
        return MANAGED.equals(type) ? MANAGED_ROLES : SHARED_ROLES;
    }

    private static final String SELECT = "SELECT s.id, s.name, s.type, s.description, s.owner_id, u.name AS owner_name, s.created_at, s.updated_at "
            + "FROM spaces s LEFT JOIN users u ON u.id = s.owner_id";

    private static final RowMapper<SpaceRow> MAPPER = (rs, i) -> new SpaceRow(rs.getString("id"), rs.getString("name"), rs.getString("type"),
            rs.getString("description"), rs.getString("owner_id"), rs.getString("owner_name"), rs.getString("created_at"), rs.getString("updated_at"));

    public List<SpaceRow> list() {
        return jdbc.query(SELECT + " ORDER BY lower(s.name)", MAPPER);
    }

    public Optional<SpaceRow> get(String id) {
        return jdbc.query(SELECT + " WHERE s.id = ?", MAPPER, id).stream().findFirst();
    }

    public Optional<SpaceRow> findByName(String name) {
        return jdbc.query(SELECT + " WHERE lower(s.name) = lower(?)", MAPPER, name).stream().findFirst();
    }

    public SpaceRow create(String name, String type, String description, String ownerId) {
        String id = Ids.newId();
        String now = Ids.now();
        jdbc.update("INSERT INTO spaces (id, name, type, description, owner_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)",
                id, name, type, description, ownerId, now, now);
        return get(id).orElseThrow();
    }

    public Optional<SpaceRow> update(String id, String name, String description) {
        int n = jdbc.update("UPDATE spaces SET name = ?, description = ?, updated_at = ? WHERE id = ?", name, description, Ids.now(), id);
        return n > 0 ? get(id) : Optional.empty();
    }

    public boolean delete(String id) {
        return jdbc.update("DELETE FROM spaces WHERE id = ?", id) > 0;
    }

    public int appsCount(String id) {
        Integer n = jdbc.queryForObject("SELECT COUNT(*) FROM apps WHERE space_id = ?", Integer.class, id);
        return n == null ? 0 : n;
    }

    /** {space_id → nº de apps}. */
    public Map<String, Integer> appsCounts() {
        Map<String, Integer> out = new HashMap<>();
        jdbc.query("SELECT space_id, COUNT(*) AS n FROM apps WHERE space_id IS NOT NULL GROUP BY space_id",
                rs -> { out.put(rs.getString(1), rs.getInt(2)); });
        return out;
    }

    /** {space_id → nº de filas de miembros}. */
    public Map<String, Integer> membersCounts() {
        Map<String, Integer> out = new HashMap<>();
        jdbc.query("SELECT space_id, COUNT(*) AS n FROM space_members GROUP BY space_id",
                rs -> { out.put(rs.getString(1), rs.getInt(2)); });
        return out;
    }

    /* ---------------- Miembros ---------------- */

    public List<MemberRow> members(String spaceId) {
        return jdbc.query("""
                SELECT m.principal_type, m.principal_id, m.roles_json, m.created_at,
                       CASE m.principal_type WHEN 'user' THEN u.name WHEN 'group' THEN g.name ELSE 'Todos' END AS name,
                       u.email AS email
                  FROM space_members m
                  LEFT JOIN users u ON m.principal_type = 'user' AND u.id = m.principal_id
                  LEFT JOIN user_groups g ON m.principal_type = 'group' AND g.id = m.principal_id
                 WHERE m.space_id = ?
                 ORDER BY CASE m.principal_type WHEN 'all' THEN 0 WHEN 'group' THEN 1 ELSE 2 END, lower(COALESCE(u.name, g.name, ''))""",
                (rs, i) -> new MemberRow(rs.getString("principal_type"), rs.getString("principal_id"),
                        rs.getString("name") == null ? rs.getString("principal_id") : rs.getString("name"),
                        rs.getString("email"), parseRoles(rs.getString("roles_json")), rs.getString("created_at")), spaceId);
    }

    /** Personas (directas o por grupo) que forman parte del espacio ahora mismo. */
    private Set<String> memberUserIds(String spaceId) {
        Set<String> out = new java.util.LinkedHashSet<>(jdbc.queryForList(
                "SELECT principal_id FROM space_members WHERE space_id = ? AND principal_type = 'user'", String.class, spaceId));
        out.addAll(jdbc.queryForList("SELECT gm.user_id FROM space_members m JOIN user_group_members gm ON gm.group_id = m.principal_id "
                + "WHERE m.space_id = ? AND m.principal_type = 'group'", String.class, spaceId));
        return out;
    }

    public void setMembers(String spaceId, List<MemberIn> members) {
        Set<String> before = memberUserIds(spaceId);
        replaceMembers(spaceId, members);
        Set<String> added = memberUserIds(spaceId);
        added.removeAll(before);
        if (!added.isEmpty()) {
            UserRecord actor = ActivityLog.actor();
            String by = actor == null ? null : actor.id();
            List<String> sn = jdbc.queryForList("SELECT name FROM spaces WHERE id = ?", String.class, spaceId);
            ActivityLog.notifyOthers(jdbc, new java.util.ArrayList<>(added), by, "share_space",
                    (actor == null ? "Alguien" : actor.name()) + " te añadió al espacio «" + (sn.isEmpty() ? "" : sn.get(0)) + "»",
                    "Ya puedes ver sus apps según tus roles.", null, spaceId, null);
        }
    }

    private void replaceMembers(String spaceId, List<MemberIn> members) {
        jdbc.update("DELETE FROM space_members WHERE space_id = ?", spaceId);
        String now = Ids.now();
        for (MemberIn m : members) {
            jdbc.update("INSERT INTO space_members (space_id, principal_type, principal_id, roles_json, created_at) VALUES (?,?,?,?,?)",
                    spaceId, m.principal_type(), m.principal_id(), writeRoles(m.roles()), now);
        }
        jdbc.update("UPDATE spaces SET updated_at = ? WHERE id = ?", now, spaceId);
    }

    /**
     * Roles que tiene un usuario en cada espacio: la unión de los directos, los de sus grupos, los de «todos» y
     * {@code owner} si es el dueño. Si se indica {@code onlySpace} solo se calcula ese espacio.
     */
    public Map<String, Set<String>> rolesOf(UserRecord u, String onlySpace) {
        Map<String, Set<String>> out = new HashMap<>();
        String sql = """
                SELECT s.id AS space_id, s.owner_id, m.roles_json
                  FROM spaces s
                  LEFT JOIN space_members m ON m.space_id = s.id AND (m.principal_type = 'all'
                        OR (m.principal_type = 'user' AND m.principal_id = ?)
                        OR (m.principal_type = 'group' AND m.principal_id IN (SELECT group_id FROM user_group_members WHERE user_id = ?)))"""
                + (onlySpace == null ? "" : " WHERE s.id = ?");
        Object[] args = onlySpace == null ? new Object[]{u.id(), u.id()} : new Object[]{u.id(), u.id(), onlySpace};
        jdbc.query(sql, rs -> {
            Set<String> set = out.computeIfAbsent(rs.getString("space_id"), k -> new LinkedHashSet<>());
            if (u.id().equals(rs.getString("owner_id"))) set.add("owner");
            String json = rs.getString("roles_json");
            if (json != null) set.addAll(parseRoles(json));
        }, args);
        return out;
    }

    /** Quita de los espacios las pertenencias de un usuario o grupo que se elimina. */
    public void removePrincipal(String type, String id) {
        jdbc.update("DELETE FROM space_members WHERE principal_type = ? AND principal_id = ?", type, id);
    }

    private List<String> parseRoles(String json) {
        try { return mapper.readValue(json == null ? "[]" : json, new TypeReference<List<String>>() {}); }
        catch (Exception e) { return List.of(); }
    }

    private String writeRoles(List<String> roles) {
        try { return mapper.writeValueAsString(roles == null ? List.of() : roles); }
        catch (Exception e) { return "[]"; }
    }
}
