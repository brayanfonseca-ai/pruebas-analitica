package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.auth.AuditRepository;
import io.datasense.auth.Permissions;
import io.datasense.auth.UserRecord;
import io.datasense.auth.UserRepository;
import io.datasense.repo.GroupRepository;
import io.datasense.repo.SpaceRepository;
import io.datasense.repo.SpaceRepository.MemberIn;
import io.datasense.repo.SpaceRepository.MemberRow;
import io.datasense.repo.SpaceRepository.SpaceRow;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

/**
 * Espacios (modelo de Qlik Cloud). Un espacio es <b>compartido</b> ({@code shared}: desarrollo y colaboración; roles
 * {@code manage}, {@code edit}, {@code view}) o <b>gestionado</b> ({@code managed}: producción y consumo; roles
 * {@code manage}, {@code publish}, {@code contribute}, {@code view}, {@code operate}). El dueño ({@code owner}) es implícito.
 * <ul>
 *   <li>{@code GET    /api/v1/spaces}: los espacios de los que eres miembro (el administrador, todos), con
 *       {@code my_roles}, {@code members_count} y {@code apps_count}.</li>
 *   <li>{@code POST   /api/v1/spaces} {name, type, description?}: compartido con {@code apps:create}; gestionado solo el administrador.</li>
 *   <li>{@code GET/PUT/DELETE /api/v1/spaces/{id}}: ver (miembros), editar y borrar (dueño, «manage» o administrador; borrar exige que esté vacío).</li>
 *   <li>{@code GET/PUT /api/v1/spaces/{id}/members}: lista y reemplazo de miembros
 *       [{principal_type: user|group|all, principal_id ('*' para todos), roles:[…]}].</li>
 *   <li>{@code GET    /api/v1/spaces/share-targets}: personas y grupos a los que se puede dar acceso.</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1/spaces")
public class SpaceController {

    private final SpaceRepository spaces;
    private final GroupRepository groups;
    private final UserRepository users;
    private final AccessService access;
    private final AuditRepository audit;

    public SpaceController(SpaceRepository spaces, GroupRepository groups, UserRepository users, AccessService access, AuditRepository audit) {
        this.spaces = spaces;
        this.groups = groups;
        this.users = users;
        this.access = access;
        this.audit = audit;
    }

    private static ResponseStatusException bad(String m) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, m); }
    private static ResponseStatusException forbidden(String m) { return new ResponseStatusException(HttpStatus.FORBIDDEN, m); }
    private static ResponseStatusException notFound() { return new ResponseStatusException(HttpStatus.NOT_FOUND, "Espacio no encontrado."); }

    private Map<String, Object> view(SpaceRow s, Set<String> roles, int members, int apps) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", s.id());
        m.put("name", s.name());
        m.put("type", s.type());
        m.put("description", s.description());
        m.put("owner_id", s.owner_id());
        m.put("owner_name", s.owner_name());
        m.put("created_at", s.created_at());
        m.put("updated_at", s.updated_at());
        m.put("my_roles", roles.stream().sorted().toList());
        m.put("members_count", members);
        m.put("apps_count", apps);
        return m;
    }

    private Map<String, Object> view(SpaceRow s, Set<String> roles) {
        return view(s, roles, spaces.members(s.id()).size(), spaces.appsCount(s.id()));
    }

    /** Roles de la persona en el espacio; si no es miembro (ni administrador) el espacio «no existe» para ella. */
    private Set<String> rolesOrHide(UserRecord me, SpaceRow s) {
        Set<String> roles = access.rolesIn(me, s.id());
        if (roles.isEmpty()) throw notFound();
        return roles;
    }

    private Set<String> requireManage(UserRecord me, SpaceRow s) {
        Set<String> roles = rolesOrHide(me, s);
        if (!AccessService.canManageIn(roles)) throw forbidden("Necesitas el rol «Puede gestionar» (o ser dueño) del espacio «" + s.name() + "».");
        return roles;
    }

    private SpaceRow space(String id) {
        return spaces.get(id).orElseThrow(SpaceController::notFound);
    }

    @GetMapping
    public List<Map<String, Object>> list(HttpServletRequest req) {
        UserRecord me = AccessService.current(req);
        Map<String, Set<String>> mine = access.rolesInAll(me);
        Map<String, Integer> apps = spaces.appsCounts(), members = spaces.membersCounts();
        List<Map<String, Object>> out = new ArrayList<>();
        for (SpaceRow s : spaces.list()) {
            Set<String> roles = me.isAdmin() ? Set.of("owner") : mine.getOrDefault(s.id(), Set.of());
            if (roles.isEmpty()) continue;
            out.add(view(s, roles, members.getOrDefault(s.id(), 0), apps.getOrDefault(s.id(), 0)));
        }
        return out;
    }

    @GetMapping("/share-targets")
    public Map<String, Object> shareTargets(HttpServletRequest req) {
        UserRecord me = AccessService.current(req);
        boolean manager = me.isAdmin() || me.has(Permissions.APPS_CREATE)
                || access.rolesInAll(me).values().stream().anyMatch(AccessService::canManageIn);
        if (!manager) throw forbidden("Solo quien crea o gestiona espacios puede ver a quién dar acceso.");
        List<Map<String, Object>> us = users.list().stream().filter(UserRecord::active).map(u -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", u.id());
            m.put("name", u.name());
            m.put("email", u.email());
            return m;
        }).toList();
        List<Map<String, Object>> gs = groups.list().stream().map(g -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", g.get("id"));
            m.put("name", g.get("name"));
            m.put("description", g.get("description"));
            m.put("members_count", g.get("members_count"));
            return m;
        }).toList();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("users", us);
        out.put("groups", gs);
        return out;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(HttpServletRequest req, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        String name = str(body.get("name"));
        String type = str(body.get("type")) == null ? SpaceRepository.SHARED : str(body.get("type"));
        if (name == null) throw bad("El espacio necesita un nombre.");
        if (name.length() > 120) throw bad("El nombre del espacio es demasiado largo (máximo 120).");
        if (!type.equals(SpaceRepository.SHARED) && !type.equals(SpaceRepository.MANAGED)) throw bad("type debe ser «shared» (compartido) o «managed» (gestionado).");
        if (SpaceRepository.MANAGED.equals(type) && !me.isAdmin() && !me.has(Permissions.PUBLISH)) throw forbidden("Crear espacios gestionados (producción) requiere el permiso «Publicación» (apps:publish).");
        if (!me.isAdmin() && !me.has(Permissions.APPS_CREATE)) throw forbidden("Crear espacios requiere el permiso «Crear aplicaciones» (apps:create).");
        if (spaces.findByName(name).isPresent()) throw new ResponseStatusException(HttpStatus.CONFLICT, "Ya existe un espacio llamado «" + name + "».");
        SpaceRow s = spaces.create(name, type, str(body.get("description")), me.id());
        audit.log(me, "space.create", "space", s.id(), s.name(), "Creó el espacio " + (SpaceRepository.MANAGED.equals(type) ? "gestionado" : "compartido"),
                Map.of("type", type));
        return view(s, Set.of("owner"), 0, 0);
    }

    @GetMapping("/{id}")
    public Map<String, Object> get(HttpServletRequest req, @PathVariable String id) {
        SpaceRow s = space(id);
        return view(s, rolesOrHide(AccessService.current(req), s));
    }

    @PutMapping("/{id}")
    public Map<String, Object> update(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        SpaceRow s = space(id);
        Set<String> roles = requireManage(me, s);
        String name = body.containsKey("name") ? str(body.get("name")) : s.name();
        String description = body.containsKey("description") ? str(body.get("description")) : s.description();
        if (name == null) throw bad("El espacio necesita un nombre.");
        if (name.length() > 120) throw bad("El nombre del espacio es demasiado largo (máximo 120).");
        if (body.containsKey("type") && !String.valueOf(body.get("type")).equals(s.type())) throw bad("El tipo de un espacio no se puede cambiar.");
        spaces.findByName(name).filter(o -> !o.id().equals(id)).ifPresent(o -> {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Ya existe un espacio llamado «" + o.name() + "».");
        });
        SpaceRow saved = spaces.update(id, name, description).orElseThrow(SpaceController::notFound);
        if (!name.equals(s.name())) audit.log(me, "space.rename", "space", id, saved.name(), "Renombró el espacio: " + s.name() + " → " + name, null);
        return view(saved, roles);
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> delete(HttpServletRequest req, @PathVariable String id) {
        UserRecord me = AccessService.current(req);
        SpaceRow s = space(id);
        requireManage(me, s);
        int n = spaces.appsCount(id);
        if (n > 0) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "El espacio «" + s.name() + "» tiene " + n + " app(s). Muévelas o elimínalas antes de borrarlo.");
        spaces.delete(id);
        audit.log(me, "space.delete", "space", id, s.name(), "Eliminó el espacio", Map.of("type", s.type()));
        return Map.of("ok", true);
    }

    /* ---------------- Miembros ---------------- */

    @GetMapping("/{id}/members")
    public List<Map<String, Object>> members(HttpServletRequest req, @PathVariable String id) {
        SpaceRow s = space(id);
        rolesOrHide(AccessService.current(req), s);
        return membersView(s);
    }

    private List<Map<String, Object>> membersView(SpaceRow s) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (s.owner_id() != null) {
            Optional<UserRecord> owner = users.get(s.owner_id());
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("principal_type", "user");
            m.put("principal_id", s.owner_id());
            m.put("name", owner.map(UserRecord::name).orElse(s.owner_name()));
            m.put("email", owner.map(UserRecord::email).orElse(null));
            m.put("roles", List.of("owner"));
            m.put("is_owner", true);
            m.put("created_at", s.created_at());
            out.add(m);
        }
        for (MemberRow r : spaces.members(s.id())) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("principal_type", r.principal_type());
            m.put("principal_id", r.principal_id());
            m.put("name", r.name());
            m.put("email", r.email());
            m.put("roles", r.roles());
            m.put("is_owner", false);
            m.put("created_at", r.created_at());
            out.add(m);
        }
        return out;
    }

    @PutMapping("/{id}/members")
    public List<Map<String, Object>> setMembers(HttpServletRequest req, @PathVariable String id, @RequestBody Object body) {
        UserRecord me = AccessService.current(req);
        SpaceRow s = space(id);
        requireManage(me, s);
        Object list = body instanceof Map<?, ?> m ? m.get("members") : body;
        if (!(list instanceof List<?> items)) throw bad("El cuerpo debe ser una lista de miembros [{principal_type, principal_id, roles}].");
        List<String> allowed = SpaceRepository.rolesFor(s.type());
        Map<String, LinkedHashSet<String>> merged = new LinkedHashMap<>();
        for (Object o : items) {
            if (!(o instanceof Map<?, ?> row)) throw bad("Cada miembro debe ser un objeto {principal_type, principal_id, roles}.");
            String type = str(row.get("principal_type"));
            String pid = str(row.get("principal_id"));
            if (type == null || !SpaceRepository.PRINCIPALS.contains(type)) throw bad("principal_type debe ser user, group o all.");
            if ("all".equals(type)) pid = "*";
            if (pid == null) throw bad("Falta principal_id en un miembro.");
            if ("user".equals(type) && users.get(pid).isEmpty()) throw bad("El usuario no existe: " + pid);
            if ("group".equals(type) && groups.get(pid).isEmpty()) throw bad("El grupo no existe: " + pid);
            if (!(row.get("roles") instanceof List<?> rl)) throw bad("Cada miembro necesita una lista de roles.");
            LinkedHashSet<String> roles = new LinkedHashSet<>();
            for (Object r : rl) {
                String role = String.valueOf(r);
                if ("owner".equals(role)) continue; // el dueño es implícito
                if (!allowed.contains(role))
                    throw bad("Rol «" + role + "» no válido en un espacio " + ("managed".equals(s.type()) ? "gestionado" : "compartido") + ". Usa: " + String.join(", ", allowed) + ".");
                roles.add(role);
            }
            if (roles.isEmpty()) {
                if (rl.stream().anyMatch(r -> "owner".equals(String.valueOf(r)))) continue;
                throw bad("Cada miembro necesita al menos un rol.");
            }
            if ("user".equals(type) && pid.equals(s.owner_id())) continue; // el dueño ya lo tiene todo
            merged.computeIfAbsent(type + "\u0000" + pid, k -> new LinkedHashSet<>()).addAll(roles);
        }
        List<MemberIn> toSave = new ArrayList<>();
        merged.forEach((k, roles) -> {
            String[] p = k.split("\u0000", 2);
            toSave.add(new MemberIn(p[0], p[1], List.copyOf(roles)));
        });
        spaces.setMembers(id, toSave);
        audit.log(me, "space.members", "space", id, s.name(), "Cambió los miembros del espacio (" + toSave.size() + ")", Map.of("count", toSave.size()));
        return membersView(s);
    }

    private static String str(Object o) {
        if (o == null) return null;
        String s = String.valueOf(o).trim();
        return s.isEmpty() ? null : s;
    }
}
