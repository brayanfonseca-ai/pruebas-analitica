package io.datasense.auth;

import io.datasense.model.AppModels.AppOut;
import io.datasense.repo.SpaceRepository;

import org.springframework.stereotype.Service;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import jakarta.servlet.http.HttpServletRequest;

import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Reglas de acceso a las apps según su <b>espacio</b> (modelo de Qlik Cloud).
 *
 * <ul>
 *   <li><b>Personal</b> (sin espacio): solo su dueño y el administrador.</li>
 *   <li><b>Espacio compartido</b> (desarrollo): lo ve cualquier miembro (roles {@code view}, {@code edit}, {@code manage}
 *       o dueño); editar exige {@code edit}, {@code manage} o ser dueño.</li>
 *   <li><b>Espacio gestionado</b> (producción): se abre con {@code view}, {@code contribute}, {@code operate},
 *       {@code manage} o dueño. El rol {@code publish} por sí solo NO permite abrir. La app es de solo lectura para todos:
 *       solo {@code operate} (y {@code manage}/dueño) puede recargar los datos, y quien gestiona puede borrarla.
 *       Se cambia republicando.</li>
 * </ul>
 * El administrador lo ve y lo hace todo. Los roles de una persona son la unión de los directos, los de sus grupos y
 * los de «todos» ({@link SpaceRepository#rolesOf}). Además de esto, el interceptor exige el permiso global de cada ruta.
 * Un visualizador sigue viendo solo las hojas publicadas ({@link #visibleSheets}).
 */
@Service
public class AccessService {

    public static final String USER_ATTR = "ds.user";

    /** Roles que dejan abrir una app en cada tipo de espacio. */
    private static final Set<String> OPEN_SHARED = Set.of("owner", "manage", "edit", "view");
    private static final Set<String> OPEN_MANAGED = Set.of("owner", "manage", "contribute", "view", "operate");
    private static final Set<String> EDIT_SHARED = Set.of("owner", "manage", "edit");
    private static final Set<String> RELOAD_MANAGED = Set.of("owner", "manage", "operate");
    private static final Set<String> MANAGE = Set.of("owner", "manage");
    private static final Set<String> PUBLISH_MANAGED = Set.of("owner", "manage", "publish");

    private final SpaceRepository spaces;

    public AccessService(SpaceRepository spaces) {
        this.spaces = spaces;
    }

    public static UserRecord current(HttpServletRequest req) {
        Object u = req.getAttribute(USER_ATTR);
        return u instanceof UserRecord ur ? ur : null;
    }

    /* ---------------- Roles en un espacio ---------------- */

    /** Roles de la persona en un espacio (el administrador cuenta como dueño). */
    public Set<String> rolesIn(UserRecord u, String spaceId) {
        if (u == null || spaceId == null) return Set.of();
        if (u.isAdmin()) return Set.of("owner");
        return spaces.rolesOf(u, spaceId).getOrDefault(spaceId, Set.of());
    }

    /** Roles de la persona en todos los espacios, en una sola consulta (el administrador es dueño de todos). */
    public Map<String, Set<String>> rolesInAll(UserRecord u) {
        if (u == null) return Map.of();
        return spaces.rolesOf(u, null);
    }

    public static boolean canOpenIn(String type, Set<String> roles) {
        return !Collections.disjoint(SpaceRepository.MANAGED.equals(type) ? OPEN_MANAGED : OPEN_SHARED, roles);
    }

    public static boolean canEditIn(String type, Set<String> roles) {
        return !SpaceRepository.MANAGED.equals(type) && !Collections.disjoint(EDIT_SHARED, roles);
    }

    public static boolean canManageIn(Set<String> roles) {
        return !Collections.disjoint(MANAGE, roles);
    }

    public static boolean canPublishIn(String type, Set<String> roles) {
        return SpaceRepository.MANAGED.equals(type) && !Collections.disjoint(PUBLISH_MANAGED, roles);
    }

    /* ---------------- Apps ---------------- */

    public boolean canSee(UserRecord u, AppOut app) {
        if (u == null) return false;
        if (u.isAdmin()) return true;
        if (u.id().equals(app.owner_id())) return true;
        if (app.space_id() == null) return false; // personal
        return canOpenIn(app.space_type(), rolesIn(u, app.space_id()));
    }

    public boolean canWrite(UserRecord u, AppOut app) {
        if (u == null) return false;
        if (u.isAdmin()) return true;
        if (app.space_id() == null) return u.id().equals(app.owner_id());
        Set<String> roles = rolesIn(u, app.space_id());
        if (!SpaceRepository.MANAGED.equals(app.space_type())) return canEditIn(app.space_type(), roles);
        // Espacio gestionado: solo lectura. Excepciones: recargar datos (operate) y borrar la app (quien gestiona).
        String[] rq = currentRequest();
        if (rq == null) return false;
        String method = rq[0], path = rq[1];
        if ("DELETE".equals(method) && path.matches("/apps/[^/]+")) return !Collections.disjoint(MANAGE, roles);
        if (!Collections.disjoint(RELOAD_MANAGED, roles)) {
            if ("POST".equals(method) && (path.matches("/apps/[^/]+/script/run") || path.matches("/apps/[^/]+/schedule/run"))) return true;
            if (path.matches("/apps/[^/]+/schedule")) return true;
        }
        return false;
    }

    /**
     * ¿Puede recargar los datos de la app (fuera de una petición HTTP, p. ej. desde una automatización)? Igual que
     * editar, salvo en un espacio gestionado, donde basta el rol {@code operate} (o {@code manage}/dueño).
     */
    public boolean canReload(UserRecord u, AppOut app) {
        if (u == null) return false;
        if (u.isAdmin()) return true;
        if (SpaceRepository.MANAGED.equals(app.space_type()))
            return !Collections.disjoint(RELOAD_MANAGED, rolesIn(u, app.space_id()));
        return canWrite(u, app);
    }

    /** Método y ruta (sin /api/v1) de la petición en curso, o null si no hay petición. */
    private static String[] currentRequest() {
        RequestAttributes ra = RequestContextHolder.getRequestAttributes();
        if (!(ra instanceof ServletRequestAttributes sra)) return null;
        HttpServletRequest r = sra.getRequest();
        String uri = r.getRequestURI();
        String path = uri.startsWith("/api/v1") ? uri.substring("/api/v1".length()) : uri;
        if (path.endsWith("/") && path.length() > 1) path = path.substring(0, path.length() - 1);
        return new String[]{r.getMethod(), path};
    }

    public List<AppOut> visibleApps(UserRecord u, List<AppOut> all) {
        if (u == null) return List.of();
        if (u.isAdmin()) return all;
        Map<String, Set<String>> roles = rolesInAll(u);
        return all.stream().filter(a -> u.id().equals(a.owner_id())
                || (a.space_id() != null && canOpenIn(a.space_type(), roles.getOrDefault(a.space_id(), Set.of())))).toList();
    }

    /** Un visualizador (sin permiso de edición) solo recibe las hojas publicadas. */
    public List<Map<String, Object>> visibleSheets(UserRecord u, List<Map<String, Object>> sheets) {
        if (u != null && (u.isAdmin() || u.has(Permissions.SHEETS_EDIT) || u.has(Permissions.SHEETS_PUBLISH))) return sheets;
        return sheets.stream().filter(s -> "publica".equals(s.get("visibility"))).toList();
    }
}
