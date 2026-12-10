package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.auth.UserRecord;
import io.datasense.model.AppModels.AppOut;
import io.datasense.model.AppModels.CollectionCreate;
import io.datasense.model.AppModels.CollectionOut;
import io.datasense.repo.AppRepository;
import io.datasense.repo.CollectionRepository;
import io.datasense.repo.CollectionRepository.CollRow;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

/**
 * Colecciones (modelo de Qlik Cloud): <b>solo organizan</b> apps, no dan acceso a ellas.
 * <ul>
 *   <li>{@code GET  /api/v1/collections}: las públicas y las privadas propias (el administrador ve todas), cada una con
 *       {@code items}: solo las apps que la persona puede ver.</li>
 *   <li>{@code POST /api/v1/collections} {name, description?, visibility: privada|publica}</li>
 *   <li>{@code GET/PUT/DELETE /api/v1/collections/{id}} (editar y borrar: su dueño o un administrador)</li>
 *   <li>{@code POST   /api/v1/collections/{id}/items} {app_id}</li>
 *   <li>{@code DELETE /api/v1/collections/{id}/items/{appId}}</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1/collections")
public class CollectionController {

    private final CollectionRepository repo;
    private final AppRepository apps;
    private final AccessService access;

    public CollectionController(CollectionRepository repo, AppRepository apps, AccessService access) {
        this.repo = repo;
        this.apps = apps;
        this.access = access;
    }

    private static ResponseStatusException notFound(String id) {
        return new ResponseStatusException(HttpStatus.NOT_FOUND, "Colección no encontrada: " + id);
    }

    private static boolean visibleTo(UserRecord me, CollRow c) {
        return me.isAdmin() || "publica".equals(c.visibility()) || me.id().equals(c.owner_id());
    }

    private static boolean ownedBy(UserRecord me, CollRow c) {
        return me.isAdmin() || me.id().equals(c.owner_id());
    }

    private CollRow visible(UserRecord me, String id) {
        CollRow c = repo.get(id).orElseThrow(() -> notFound(id));
        if (!visibleTo(me, c)) throw notFound(id);
        return c;
    }

    private CollRow editable(UserRecord me, String id) {
        CollRow c = visible(me, id);
        if (!ownedBy(me, c)) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Solo el dueño de la colección (o un administrador) puede modificarla.");
        return c;
    }

    private static CollectionOut out(CollRow c, List<AppOut> items) {
        return new CollectionOut(c.id(), c.name(), c.description(), c.visibility(), c.owner_id(), c.owner_name(),
                c.created_at(), c.updated_at(), items.size(), items);
    }

    /** Apps de la colección que la persona puede ver, en orden. Nunca revela una app a quien no puede abrirla. */
    private CollectionOut build(UserRecord me, CollRow c) {
        Map<String, AppOut> visible = new HashMap<>();
        for (AppOut a : access.visibleApps(me, apps.listApps())) visible.put(a.id(), a);
        return build(c, repo.items(c.id()), visible);
    }

    private static CollectionOut build(CollRow c, List<String> ids, Map<String, AppOut> visible) {
        List<AppOut> items = new ArrayList<>();
        for (String id : ids) {
            AppOut a = visible.get(id);
            if (a != null) items.add(a);
        }
        return out(c, items);
    }

    private static String vis(Object raw, String fallback) {
        if (raw == null || String.valueOf(raw).isBlank()) return fallback;
        String v = String.valueOf(raw).trim();
        if (!v.equals("privada") && !v.equals("publica")) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "visibility debe ser «privada» o «publica».");
        return v;
    }

    @GetMapping
    public List<CollectionOut> list(HttpServletRequest req) {
        UserRecord me = AccessService.current(req);
        Map<String, AppOut> visibleApps = new HashMap<>();
        for (AppOut a : access.visibleApps(me, apps.listApps())) visibleApps.put(a.id(), a);
        Map<String, List<String>> items = repo.allItems();
        List<CollectionOut> out = new ArrayList<>();
        for (CollRow c : repo.list()) {
            if (visibleTo(me, c)) out.add(build(c, items.getOrDefault(c.id(), List.of()), visibleApps));
        }
        return out;
    }

    @GetMapping("/{id}")
    public CollectionOut get(HttpServletRequest req, @PathVariable String id) {
        UserRecord me = AccessService.current(req);
        return build(me, visible(me, id));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public CollectionOut create(HttpServletRequest req, @Valid @RequestBody CollectionCreate body) {
        UserRecord me = AccessService.current(req);
        CollRow c = repo.create(body.name().trim(), body.description(), vis(body.visibility(), "privada"), me.id());
        return out(c, List.of());
    }

    @PutMapping("/{id}")
    public CollectionOut update(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        CollRow c = editable(me, id);
        String name = body.containsKey("name") ? String.valueOf(body.get("name")).trim() : c.name();
        if (name.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La colección necesita un nombre.");
        String description = body.containsKey("description") ? (body.get("description") == null ? null : String.valueOf(body.get("description"))) : c.description();
        String visibility = vis(body.get("visibility"), c.visibility());
        CollRow saved = repo.update(id, name, description, visibility).orElseThrow(() -> notFound(id));
        return build(me, saved);
    }

    @DeleteMapping("/{id}")
    public ResponseEntity<Void> delete(HttpServletRequest req, @PathVariable String id) {
        editable(AccessService.current(req), id);
        if (!repo.delete(id)) throw notFound(id);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/{id}/items")
    public CollectionOut addItem(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        UserRecord me = AccessService.current(req);
        CollRow c = editable(me, id);
        String appId = body.get("app_id") == null ? "" : String.valueOf(body.get("app_id")).trim();
        if (appId.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Falta app_id.");
        AppOut app = apps.getApp(appId).filter(a -> access.canSee(me, a))
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        repo.addItem(c.id(), app.id());
        return build(me, repo.get(id).orElseThrow(() -> notFound(id)));
    }

    @DeleteMapping("/{id}/items/{appId}")
    public CollectionOut removeItem(HttpServletRequest req, @PathVariable String id, @PathVariable String appId) {
        UserRecord me = AccessService.current(req);
        CollRow c = editable(me, id);
        repo.removeItem(c.id(), appId);
        return build(me, repo.get(id).orElseThrow(() -> notFound(id)));
    }
}
