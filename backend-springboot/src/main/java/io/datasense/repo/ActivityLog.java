package io.datasense.repo;

import io.datasense.auth.AccessService;
import io.datasense.auth.UserRecord;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.util.List;

/**
 * Único punto donde se escribe la actividad de la campana. Cada evento se guarda en {@code automation_events} con
 * {@code user_id} = la persona a quien le concierne: quien hizo la acción (crear, cargar, publicar…) o quien la
 * recibe (invitación a un espacio, conexión o cápsula compartida, comentario en su app). La lectura filtra siempre
 * por ese {@code user_id}, así nadie, tampoco el administrador, ve lo de otros.
 *
 * <p>Se llama desde los repositorios que crean los objetos, de modo que UI, API REST y MCP (que usa la API) quedan
 * cubiertos por el mismo camino. Fuera de una petición HTTP (programaciones, agentes) no hay actor y
 * {@link #recordAsActor} no escribe nada: esos procesos avisan a su dueño con {@code NotificationRepository.addEvent}.
 */
public final class ActivityLog {

    private ActivityLog() {}

    /** Usuario de la petición en curso, o {@code null} si no hay petición (hilo de fondo). */
    public static UserRecord actor() {
        try {
            if (RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes sra) {
                return AccessService.current(sra.getRequest());
            }
        } catch (RuntimeException ignored) { /* petición ya finalizada */ }
        return null;
    }

    /** Registra una acción de {@code userId} (la persona a quien se le muestra). No hace nada si el usuario es nulo. */
    public static void record(JdbcTemplate jdbc, String userId, String kind, String title, String detail,
                              String appId, String refId, String extra) {
        if (userId == null || userId.isBlank()) return;
        try {
            jdbc.update("INSERT INTO automation_events (id, kind, title, detail, app_id, ref_id, extra, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    Ids.newId(), kind, title, detail, appId, refId, extra, userId, Ids.now());
        } catch (RuntimeException ignored) { /* la actividad nunca debe romper la acción original */ }
    }

    /** Registra una acción de la persona que hace la petición actual. Sin petición no hay actor y se omite. */
    public static void recordAsActor(JdbcTemplate jdbc, String kind, String title, String detail,
                                     String appId, String refId, String extra) {
        UserRecord u = actor();
        if (u != null) record(jdbc, u.id(), kind, title, detail, appId, refId, extra);
    }

    /** Avisa a cada destinatario (menos a quien actúa) de algo que otra persona hizo y le concierne. */
    public static void notifyOthers(JdbcTemplate jdbc, List<String> recipients, String actorId, String kind, String title,
                                    String detail, String appId, String refId, String extra) {
        if (recipients == null) return;
        for (String r : new java.util.LinkedHashSet<>(recipients)) {
            if (r != null && !r.equals(actorId)) record(jdbc, r, kind, title, detail, appId, refId, extra);
        }
    }

    /** Nombre del usuario o un texto neutro. */
    public static String nameOf(JdbcTemplate jdbc, String userId) {
        if (userId == null) return "Alguien";
        List<String> n = jdbc.queryForList("SELECT name FROM users WHERE id = ?", String.class, userId);
        return n.isEmpty() || n.get(0) == null ? "Alguien" : n.get(0);
    }

    /** Nombre de una app o vacío. */
    public static String appName(JdbcTemplate jdbc, String appId) {
        if (appId == null) return "";
        List<String> n = jdbc.queryForList("SELECT name FROM apps WHERE id = ?", String.class, appId);
        return n.isEmpty() || n.get(0) == null ? "" : n.get(0);
    }
}
