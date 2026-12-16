package io.datasense.repo;

import io.datasense.model.AppModels.AppOut;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/** Acceso a la tabla {@code apps}. Equivalente a db.create_app/list_apps/... */
@Repository
public class AppRepository {

    private final JdbcTemplate jdbc;

    public AppRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    private static final String SELECT = """
            SELECT a.id, a.name, a.created_at, a.stage, a.owner_id, u.name AS owner_name,
                   (SELECT COUNT(*) FROM app_sheets s WHERE s.app_id = a.id) AS sheets,
                   (SELECT COUNT(*) FROM app_sheets s WHERE s.app_id = a.id AND s.visibility = 'publica') AS published,
                   a.space_id, sp.name AS space_name, sp.type AS space_type, a.source_app_id,
                   a.publish_version, a.published_at, a.published_by
              FROM apps a LEFT JOIN users u ON u.id = a.owner_id LEFT JOIN spaces sp ON sp.id = a.space_id""";

    private static final RowMapper<AppOut> MAPPER = (rs, i) ->
            new AppOut(rs.getString("id"), rs.getString("name"), rs.getString("created_at"),
                    rs.getString("stage"), rs.getString("owner_id"), rs.getString("owner_name"),
                    rs.getInt("sheets"), rs.getInt("published"),
                    rs.getString("space_id"), rs.getString("space_name"), rs.getString("space_type"),
                    rs.getString("source_app_id"), rs.getInt("publish_version"),
                    rs.getString("published_at"), rs.getString("published_by"));

    public List<AppOut> listApps() {
        return jdbc.query(SELECT + " ORDER BY a.created_at DESC", MAPPER);
    }

    public Optional<AppOut> getApp(String id) {
        return jdbc.query(SELECT + " WHERE a.id = ?", MAPPER, id).stream().findFirst();
    }

    /** Copias publicadas de una app (las que tienen {@code source_app_id} = id), la más reciente primero. */
    public List<AppOut> listCopies(String sourceId) {
        return jdbc.query(SELECT + " WHERE a.source_app_id = ? ORDER BY a.created_at DESC", MAPPER, sourceId);
    }

    /** Apps de un espacio. */
    public List<AppOut> listBySpace(String spaceId) {
        return jdbc.query(SELECT + " WHERE a.space_id = ? ORDER BY a.created_at DESC", MAPPER, spaceId);
    }

    /** Toda app nueva nace en la etapa {@code personal} (sin espacio) y pertenece a quien la crea. */
    public AppOut createApp(String name, String ownerId) {
        String id = Ids.newId();
        String now = Ids.now();
        jdbc.update("INSERT INTO apps (id, name, created_at, owner_id, stage) VALUES (?, ?, ?, ?, 'personal')",
                id, name, now, ownerId);
        ActivityLog.record(jdbc, ownerId, "app", name, null, id, id, null);
        return getApp(id).orElseThrow();
    }

    /** Etapa derivada de un espacio: sin espacio → personal, compartido → desarrollo, gestionado → produccion. */
    public static String stageOf(String spaceType) {
        if (spaceType == null) return "personal";
        return "managed".equals(spaceType) ? "produccion" : "desarrollo";
    }

    /** Mueve una app a un espacio (o a personal con {@code null}) y actualiza la etapa derivada. */
    public Optional<AppOut> setSpace(String id, String spaceId, String spaceType) {
        int n = jdbc.update("UPDATE apps SET space_id = ?, stage = ? WHERE id = ?", spaceId, stageOf(spaceType), id);
        return n > 0 ? getApp(id) : Optional.empty();
    }

    public Optional<AppOut> setOwner(String id, String ownerId) {
        int n = jdbc.update("UPDATE apps SET owner_id = ? WHERE id = ?", ownerId, id);
        return n > 0 ? getApp(id) : Optional.empty();
    }

    public boolean deleteApp(String id) {
        return jdbc.update("DELETE FROM apps WHERE id = ?", id) > 0;
    }
}
