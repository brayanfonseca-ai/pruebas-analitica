package io.datasense.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Notificaciones (campana). Una sola fuente: {@code automation_events}, donde cada fila pertenece a una persona
 * ({@code user_id}) y la escribe {@link ActivityLog} en el momento de la acción o el aviso. La campana de cada
 * usuario, administrador incluido, muestra únicamente:
 * <ul>
 *   <li>lo que esa persona hizo (crear una app, hoja, maestro, conexión, colección, cargar datos, publicar, ML);</li>
 *   <li>lo que le concierne: alertas, recargas, agentes, flujos y cápsulas de los que es dueña, y lo que otra
 *   persona dirige a ella (espacio o conexión compartidos, cápsula compartida, comentario en su app).</li>
 * </ul>
 * La actividad de otros nunca entra. No existe vista global de actividad de contenido; si se necesitara, iría
 * fuera de la campana (módulo de auditoría con permiso {@code audit:view}).
 *
 * <p>El estado de lectura es por usuario: {@code notification_state} (claves {@code <userId>:read_all_at} /
 * {@code <userId>:cleared_at}) y {@code notification_reads} ({@code <userId>|<nid>}).
 */
@Repository
public class NotificationRepository {

    /** Una notificación lista para pintar. {@code link} es la ruta del frontend. */
    public record NotificationOut(String id, String kind, String title, String detail,
                                  String app_id, String ref_id, String extra,
                                  String created_at, boolean read, String link) {}

    /** Feed + contadores. */
    public record NotificationFeed(List<NotificationOut> items, int unread, int total) {}

    /** Días hacia atrás del histórico propio que se atribuye al estrenar el registro de actividad. */
    private static final int BACKFILL_DAYS = 30;

    private final JdbcTemplate jdbc;
    /** Usuarios cuyo histórico propio ya se atribuyó en este arranque. */
    private final Set<String> backfilled = ConcurrentHashMap.newKeySet();

    public NotificationRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /** Registra un evento de automatización para {@code userId} (aparece en su campana). */
    public void addEvent(String kind, String title, String detail, String appId, String refId, String extra, String userId) {
        ActivityLog.record(jdbc, userId, kind, title, detail, appId, refId, extra);
    }

    private String state(String userId, String key) {
        List<String> v = jdbc.queryForList("SELECT value FROM notification_state WHERE key = ?", String.class, userId + ":" + key);
        return v.isEmpty() ? "" : v.get(0);
    }

    private void setState(String userId, String key, String value) {
        jdbc.update("INSERT INTO notification_state (key, value) VALUES (?, ?) "
                + "ON CONFLICT(key) DO UPDATE SET value = excluded.value", userId + ":" + key, value);
    }

    /**
     * Histórico anterior al registro de actividad: solo donde hay un dueño fiable ({@code owner_id} de apps,
     * colecciones y conexiones). Hojas, tablas, maestros y ML no guardan autor y no se atribuyen a nadie.
     * Ids deterministas ({@code bf-...}): es idempotente.
     */
    private void backfill(String userId) {
        if (!backfilled.add(userId)) return;
        String since = OffsetDateTime.now(ZoneOffset.UTC).minusDays(BACKFILL_DAYS).toString();
        try {
            jdbc.update("INSERT INTO automation_events (id, kind, title, detail, app_id, ref_id, extra, user_id, created_at) "
                    + "SELECT 'bf-app-' || id, 'app', name, NULL, id, id, NULL, owner_id, created_at FROM apps "
                    + "WHERE owner_id = ? AND created_at > ? AND NOT EXISTS (SELECT 1 FROM automation_events e "
                    + "WHERE e.user_id = apps.owner_id AND e.ref_id = apps.id AND e.kind IN ('app','publish')) ON CONFLICT DO NOTHING", userId, since);
            jdbc.update("INSERT INTO automation_events (id, kind, title, detail, app_id, ref_id, extra, user_id, created_at) "
                    + "SELECT 'bf-collection-' || id, 'collection', name, description, NULL, id, NULL, owner_id, created_at FROM collections "
                    + "WHERE owner_id = ? AND created_at > ? AND NOT EXISTS (SELECT 1 FROM automation_events e "
                    + "WHERE e.user_id = collections.owner_id AND e.ref_id = collections.id AND e.kind = 'collection') ON CONFLICT DO NOTHING", userId, since);
            jdbc.update("INSERT INTO automation_events (id, kind, title, detail, app_id, ref_id, extra, user_id, created_at) "
                    + "SELECT 'bf-connection-' || id, 'connection', name, NULL, NULL, id, connector, owner_id, created_at FROM data_connections "
                    + "WHERE owner_id = ? AND created_at > ? AND NOT EXISTS (SELECT 1 FROM automation_events e "
                    + "WHERE e.user_id = data_connections.owner_id AND e.ref_id = data_connections.id AND e.kind = 'connection') ON CONFLICT DO NOTHING", userId, since);
        } catch (RuntimeException e) {
            backfilled.remove(userId);
        }
    }

    /**
     * @param userId     quien consulta (solo ve sus eventos)
     * @param limit      máximo de notificaciones (1..200)
     * @param unreadOnly solo las no leídas
     */
    public NotificationFeed feed(String userId, int limit, boolean unreadOnly) {
        int lim = Math.max(1, Math.min(200, limit));
        backfill(userId);
        String cleared = state(userId, "cleared_at");
        String readAll = state(userId, "read_all_at");
        List<NotificationOut> all = jdbc.query(
                "SELECT 'evt:' || id AS nid, kind, title, detail, app_id, ref_id, extra, created_at FROM automation_events "
                        + "WHERE user_id = ? AND created_at > ? ORDER BY created_at DESC LIMIT 1000",
                (rs, i) -> new NotificationOut(rs.getString("nid"), rs.getString("kind"), rs.getString("title"), rs.getString("detail"),
                        rs.getString("app_id"), rs.getString("ref_id"), rs.getString("extra"), rs.getString("created_at"),
                        false, link(rs.getString("kind"), rs.getString("app_id"), rs.getString("ref_id"))), userId, cleared);

        Set<String> reads = new HashSet<>();
        String prefix = userId + "|";
        for (String id : jdbc.queryForList("SELECT id FROM notification_reads WHERE id LIKE ?", String.class, prefix + "%")) {
            reads.add(id.substring(prefix.length()));
        }
        List<NotificationOut> marked = new ArrayList<>();
        int unread = 0;
        for (NotificationOut n : all) {
            boolean read = n.created_at().compareTo(readAll) <= 0 || reads.contains(n.id());
            if (!read) unread++;
            if (unreadOnly && read) continue;
            if (marked.size() < lim) marked.add(new NotificationOut(n.id(), n.kind(), n.title(), n.detail(), n.app_id(), n.ref_id(),
                    n.extra(), n.created_at(), read, n.link()));
        }
        return new NotificationFeed(marked, unread, all.size());
    }

    /** Marca todas como leídas (las futuras seguirán llegando como no leídas). */
    public void markAllRead(String userId) {
        setState(userId, "read_all_at", Ids.now());
        jdbc.update("DELETE FROM notification_reads WHERE id LIKE ?", userId + "|%");
    }

    /** Marca una como leída. */
    public void markRead(String userId, String id) {
        jdbc.update("INSERT INTO notification_reads (id, read_at) VALUES (?, ?) ON CONFLICT DO NOTHING", userId + "|" + id, Ids.now());
    }

    /** Oculta del panel todo lo existente de esa persona (no borra ningún dato de la plataforma). */
    public void clear(String userId) {
        String now = Ids.now();
        setState(userId, "cleared_at", now);
        setState(userId, "read_all_at", now);
        jdbc.update("DELETE FROM notification_reads WHERE id LIKE ?", userId + "|%");
    }

    private static String enc(String s) {
        return URLEncoder.encode(s == null ? "" : s, StandardCharsets.UTF_8);
    }

    /** Ruta del frontend que abre el elemento. */
    static String link(String kind, String appId, String refId) {
        String app = "/pages/app.html?app=" + enc(appId);
        return switch (kind) {
            case "app", "publish", "comment" -> app;
            case "table" -> app + "#datos";
            case "sheet" -> app + "&sheet=" + enc(refId) + "#hoja";
            case "collection" -> "/pages/hub.html?page=colecciones";
            case "master" -> app + "#logico";
            case "connection", "share_connection" -> "/pages/conexiones.html";
            case "share_space" -> "/pages/hub.html?page=espacios";
            case "experiment", "run" -> "/pages/experimento.html?id=" + enc(refId);
            case "alert", "alert_ok", "reload", "reload_fail", "health" -> app + "#automatizar";
            case "insight" -> app + "#insights";
            case "flow" -> "/pages/automatizaciones.html?flow=" + enc(refId);
            case "capsule", "capsule_fail" -> "/pages/capsulas.html?id=" + enc(refId);
            default -> "/pages/inicio.html";
        };
    }
}
