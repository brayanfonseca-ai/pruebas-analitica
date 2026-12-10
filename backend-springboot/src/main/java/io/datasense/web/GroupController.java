package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.auth.AuditRepository;
import io.datasense.auth.UserRecord;
import io.datasense.repo.GroupRepository;
import io.datasense.repo.SpaceRepository;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

/**
 * Grupos de usuarios. Requieren {@code users:manage} (lo aplica el interceptor por la ruta {@code /users/…}).
 * <ul>
 *   <li>{@code GET    /api/v1/users/groups}: grupos con {@code members_count} y {@code members} [{id, name, email}].</li>
 *   <li>{@code POST   /api/v1/users/groups} {name, description?, user_ids?}</li>
 *   <li>{@code GET/PUT/DELETE /api/v1/users/groups/{id}} (PUT: {name?, description?})</li>
 *   <li>{@code PUT    /api/v1/users/groups/{id}/members} {user_ids:[…]}: reemplaza los miembros.</li>
 * </ul>
 * Borrar un grupo también lo quita de los espacios donde tenía acceso. Los cambios quedan en la auditoría.
 */
@RestController
@RequestMapping("/api/v1/users/groups")
public class GroupController {

    private final GroupRepository groups;
    private final SpaceRepository spaces;
    private final AuditRepository audit;

    public GroupController(GroupRepository groups, SpaceRepository spaces, AuditRepository audit) {
        this.groups = groups;
        this.spaces = spaces;
        this.audit = audit;
    }

    private static ResponseStatusException bad(String m) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, m); }

    private Map<String, Object> group(String id) {
        return groups.get(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Grupo no encontrado: " + id));
    }

    private static String clean(Object o) {
        if (o == null) return null;
        String s = String.valueOf(o).trim();
        return s.isEmpty() ? null : s;
    }

    private List<String> userIds(Object raw) {
        if (raw == null) return List.of();
        if (!(raw instanceof List<?> l)) throw bad("user_ids debe ser una lista de ids de usuario.");
        List<String> ids = new ArrayList<>();
        for (Object o : l) {
            String id = String.valueOf(o);
            if (!ids.contains(id)) ids.add(id);
        }
        Set<String> found = groups.existingUserIds(ids);
        for (String id : ids) if (!found.contains(id)) throw bad("El usuario no existe: " + id);
        return ids;
    }

    @GetMapping
    public List<Map<String, Object>> list() {
        return groups.list();
    }

    @GetMapping("/{id}")
    public Map<String, Object> get(@PathVariable String id) {
        return group(id);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(HttpServletRequest req, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        String name = clean(body.get("name"));
        if (name == null) throw bad("El grupo necesita un nombre.");
        if (name.length() > 120) throw bad("El nombre del grupo es demasiado largo (máximo 120).");
        if (groups.findIdByName(name).isPresent()) throw new ResponseStatusException(HttpStatus.CONFLICT, "Ya existe un grupo llamado «" + name + "».");
        List<String> ids = userIds(body.get("user_ids"));
        Map<String, Object> g = groups.create(name, clean(body.get("description")), ids);
        audit.log(me, "group.create", "group", (String) g.get("id"), name, "Creó el grupo con " + ids.size() + " miembro(s)", Map.of("user_ids", ids));
        return g;
    }

    @PutMapping("/{id}")
    public Map<String, Object> update(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        Map<String, Object> g = group(id);
        String name = body.containsKey("name") ? clean(body.get("name")) : (String) g.get("name");
        String description = body.containsKey("description") ? clean(body.get("description")) : (String) g.get("description");
        if (name == null) throw bad("El grupo necesita un nombre.");
        if (name.length() > 120) throw bad("El nombre del grupo es demasiado largo (máximo 120).");
        groups.findIdByName(name).filter(o -> !o.equals(id)).ifPresent(o -> {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Ya existe un grupo llamado «" + clean(body.get("name")) + "».");
        });
        Map<String, Object> saved = groups.update(id, name, description).orElseThrow();
        audit.log(me, "group.update", "group", id, name, name.equals(g.get("name")) ? "Editó el grupo" : "Renombró el grupo: " + g.get("name") + " → " + name, null);
        return saved;
    }

    @PutMapping("/{id}/members")
    public Map<String, Object> setMembers(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        Map<String, Object> g = group(id);
        if (!body.containsKey("user_ids")) throw bad("Falta user_ids (lista de ids de usuario).");
        List<String> ids = userIds(body.get("user_ids"));
        groups.setMembers(id, ids);
        audit.log(me, "group.members", "group", id, (String) g.get("name"), "Cambió los miembros del grupo (" + ids.size() + ")", Map.of("user_ids", ids));
        return group(id);
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> delete(HttpServletRequest req, @PathVariable String id) {
        UserRecord me = AccessService.current(req);
        Map<String, Object> g = group(id);
        spaces.removePrincipal("group", id);
        groups.delete(id);
        audit.log(me, "group.delete", "group", id, (String) g.get("name"), "Eliminó el grupo", null);
        return Map.of("ok", true);
    }
}
