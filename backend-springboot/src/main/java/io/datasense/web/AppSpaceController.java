package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.auth.Permissions;
import io.datasense.auth.UserRecord;
import io.datasense.auth.UserRepository;
import io.datasense.model.AppModels.AppOut;
import io.datasense.repo.AppRepository;
import io.datasense.repo.Ids;
import io.datasense.repo.SpaceRepository;
import io.datasense.repo.SpaceRepository.SpaceRow;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

/**
 * Apps y espacios (modelo de Qlik Cloud):
 * <ul>
 *   <li>{@code PUT  /api/v1/apps/{id}/space} {space_id|null}: mueve entre el espacio personal y los espacios COMPARTIDOS.</li>
 *   <li>{@code POST /api/v1/apps/{id}/publish} {space_id, mode: new|replace, target_app_id?, name?}: publica una copia en un
 *       espacio GESTIONADO (nueva o reemplazando el contenido de una copia existente, conservando su id).</li>
 *   <li>{@code GET  /api/v1/apps/{id}/publications}: {source, copies}.</li>
 *   <li>{@code POST /api/v1/apps/{id}/duplicate} {name?}: copia a tu espacio personal.</li>
 *   <li>{@code PUT  /api/v1/apps/{id}/stage} {stage, owner_id?}: compatibilidad; la etapa se deriva del espacio.</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1/apps")
public class AppSpaceController {

    /** Espacio compartido por defecto al que lleva el antiguo «pasar a Desarrollo». */
    public static final String DEFAULT_SHARED = "Desarrollo";

    private final AppRepository apps;
    private final SpaceRepository spaces;
    private final AccessService access;
    private final UserRepository users;
    private final AppCopier copier;

    public AppSpaceController(AppRepository apps, SpaceRepository spaces, AccessService access, UserRepository users, AppCopier copier) {
        this.apps = apps;
        this.spaces = spaces;
        this.access = access;
        this.users = users;
        this.copier = copier;
    }

    private AppOut app(String id) {
        return apps.getApp(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + id));
    }

    private static ResponseStatusException bad(String m) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, m); }
    private static ResponseStatusException forbidden(String m) { return new ResponseStatusException(HttpStatus.FORBIDDEN, m); }

    /* ---------------- Mover entre personal y espacios compartidos ---------------- */

    @PutMapping("/{appId}/space")
    public AppOut move(HttpServletRequest req, @PathVariable String appId, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        AppOut app = app(appId);
        Object raw = body.get("space_id");
        String target = raw == null || String.valueOf(raw).isBlank() || "null".equals(String.valueOf(raw)) ? null : String.valueOf(raw);
        return moveTo(me, app, target);
    }

    private AppOut moveTo(UserRecord me, AppOut app, String targetSpaceId) {
        if (!me.has(Permissions.APPS_EDIT)) throw forbidden("No tienes permiso para mover aplicaciones (apps:edit).");
        if (SpaceRepository.MANAGED.equals(app.space_type())) {
            throw bad("Una app publicada en un espacio gestionado no se puede mover. Edita la app original y vuelve a publicarla, o elimina la copia.");
        }
        if (!access.canWrite(me, app)) throw forbidden("No tienes derechos de edición sobre esta app.");
        if (Objects.equals(app.space_id(), targetSpaceId)) return app;
        if (targetSpaceId == null) {
            if (!me.isAdmin() && !me.id().equals(app.owner_id()))
                throw forbidden("Solo el dueño de la app puede devolverla a su espacio personal.");
            return apps.setSpace(app.id(), null, null).orElseThrow();
        }
        SpaceRow target = spaces.get(targetSpaceId).orElseThrow(() -> bad("El espacio de destino no existe."));
        if (SpaceRepository.MANAGED.equals(target.type())) {
            throw bad("A un espacio gestionado no se mueve una app: se publica una copia con POST /api/v1/apps/{id}/publish.");
        }
        Set<String> roles = access.rolesIn(me, target.id());
        if (!AccessService.canEditIn(target.type(), roles)) {
            throw forbidden("Necesitas el rol «Puede editar» o «Puede gestionar» en el espacio «" + target.name() + "» para mover apps a él.");
        }
        return apps.setSpace(app.id(), target.id(), target.type()).orElseThrow();
    }

    /* ---------------- Etapa (compatibilidad) ---------------- */

    @PutMapping("/{appId}/stage")
    public AppOut stage(HttpServletRequest req, @PathVariable String appId, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        AppOut app = app(appId);
        String stage = String.valueOf(body.getOrDefault("stage", ""));
        if (!Permissions.validStage(stage)) {
            throw bad("Etapa inválida. Usa: personal, desarrollo o produccion.");
        }
        if ("produccion".equals(stage)) {
            throw bad("Una app pasa a Producción publicándola en un espacio gestionado: usa POST /api/v1/apps/{id}/publish {space_id, mode}.");
        }
        if (SpaceRepository.MANAGED.equals(app.space_type())) {
            throw bad("La app está publicada en un espacio gestionado (Producción) y su etapa no se cambia. Actualiza la original y vuelve a publicar, o elimina la copia.");
        }
        if (body.get("owner_id") != null && me.isAdmin()) {
            String owner = String.valueOf(body.get("owner_id"));
            if (users.get(owner).isEmpty()) throw bad("El nuevo dueño no existe.");
            apps.setOwner(appId, owner);
            app = app(appId);
        }
        if (stage.equals(app.stage())) return app;
        if ("personal".equals(stage)) return moveTo(me, app, null);
        SpaceRow dev = spaces.findByName(DEFAULT_SHARED).filter(s -> SpaceRepository.SHARED.equals(s.type())).orElseGet(() -> {
            if (!me.isAdmin() && !me.has(Permissions.APPS_CREATE)) throw forbidden("No existe el espacio «" + DEFAULT_SHARED + "». Pide a un administrador que lo cree.");
            SpaceRow created = spaces.create(DEFAULT_SHARED, SpaceRepository.SHARED, "Espacio compartido de desarrollo.", me.id());
            spaces.setMembers(created.id(), List.of(new SpaceRepository.MemberIn("all", "*", List.of("edit"))));
            return created;
        });
        return moveTo(me, app, dev.id());
    }

    /* ---------------- Publicar ---------------- */

    @PostMapping("/{appId}/publish")
    public ResponseEntity<AppOut> publish(HttpServletRequest req, @PathVariable String appId, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        AppOut src = app(appId);
        if (SpaceRepository.MANAGED.equals(src.space_type()))
            throw bad("Solo se publican apps personales o de un espacio compartido; esta ya está en un espacio gestionado.");
        if (!access.canWrite(me, src)) throw forbidden("Para publicar una app necesitas poder editarla (ser su dueño o tener «Puede editar» en su espacio).");
        String spaceId = str(body.get("space_id"));
        if (spaceId == null) throw bad("Indica el espacio gestionado de destino (space_id).");
        SpaceRow space = spaces.get(spaceId).orElseThrow(() -> bad("El espacio de destino no existe."));
        if (!SpaceRepository.MANAGED.equals(space.type())) throw bad("Solo se publica en espacios gestionados; «" + space.name() + "» es compartido.");
        if (!AccessService.canPublishIn(space.type(), access.rolesIn(me, space.id())))
            throw forbidden("Necesitas el rol «Puede publicar» o «Puede gestionar» en el espacio «" + space.name() + "» para publicar en él.");
        String mode = str(body.get("mode")) == null ? "new" : str(body.get("mode"));
        if (!mode.equals("new") && !mode.equals("replace")) throw bad("mode debe ser «new» o «replace».");

        if ("replace".equals(mode)) {
            String targetId = str(body.get("target_app_id"));
            if (targetId == null) {
                List<AppOut> candidates = apps.listCopies(src.id()).stream().filter(c -> space.id().equals(c.space_id())).toList();
                if (candidates.isEmpty()) throw bad("Esta app aún no tiene una copia en «" + space.name() + "»: publícala con mode «new».");
                if (candidates.size() > 1) throw bad("Hay varias copias en «" + space.name() + "»: indica cuál reemplazar con target_app_id.");
                targetId = candidates.get(0).id();
            }
            AppOut target = app(targetId);
            if (!src.id().equals(target.source_app_id())) throw bad("La app de destino no es una copia publicada de esta app.");
            if (!space.id().equals(target.space_id())) throw bad("La copia indicada no está en el espacio «" + space.name() + "».");
            copier.replaceContent(src.id(), target.id(), me.id());
            return ResponseEntity.ok(app(target.id()));
        }
        String name = str(body.get("name")) == null ? src.name() : str(body.get("name"));
        // Como en Qlik Cloud, quien publica es el dueño de la copia publicada.
        String newId = copier.copyToNew(src.id(), name, me.id(), space.id(), "produccion",
                src.id(), 1, me.id(), true, true);
        return ResponseEntity.status(HttpStatus.CREATED).body(app(newId));
    }

    @GetMapping("/{appId}/publications")
    public Map<String, Object> publications(HttpServletRequest req, @PathVariable String appId) {
        UserRecord me = AccessService.current(req);
        AppOut app = app(appId);
        AppOut source = app.source_app_id() == null ? null
                : apps.getApp(app.source_app_id()).filter(s -> access.canSee(me, s)).orElse(null);
        List<AppOut> copies = apps.listCopies(app.id()).stream().filter(c -> access.canSee(me, c)).toList();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("source", source);
        out.put("copies", copies);
        return out;
    }

    /* ---------------- Duplicar ---------------- */

    @PostMapping("/{appId}/duplicate")
    @ResponseStatus(HttpStatus.CREATED)
    public AppOut duplicate(HttpServletRequest req, @PathVariable String appId, @RequestBody(required = false) Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        AppOut src = app(appId);
        if (!me.has(Permissions.APPS_CREATE)) throw forbidden("No tienes permiso para crear aplicaciones (apps:create).");
        String name = body == null || str(body.get("name")) == null ? "Copia de " + src.name() : str(body.get("name"));
        String newId = copier.copyToNew(src.id(), name, me.id(), null, "personal", null, 0, null, false, false);
        return app(newId);
    }

    private static String str(Object o) {
        if (o == null) return null;
        String s = String.valueOf(o).trim();
        return s.isEmpty() ? null : s;
    }
}
