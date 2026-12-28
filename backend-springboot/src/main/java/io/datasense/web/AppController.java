package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.model.AppModels.AppCreate;
import io.datasense.model.AppModels.AppOut;
import io.datasense.repo.AppRepository;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;

/**
 * Endpoints de aplicaciones. Cada app pertenece a un <b>espacio</b> (o es personal) y tiene un dueño; la etapa
 * ({@code personal}, {@code desarrollo}, {@code produccion}) se deriva de él. {@code GET} devuelve solo las apps que el
 * usuario puede ver (ver {@link AccessService}), con {@code space_id}, {@code space_name}, {@code space_type},
 * {@code source_app_id}, {@code publish_version} y {@code published_at}. Mover, publicar y duplicar están en
 * {@link AppSpaceController}.
 */
@RestController
@RequestMapping("/api/v1/apps")
public class AppController {

    private final AppRepository repo;
    private final AccessService access;

    public AppController(AppRepository repo, AccessService access) {
        this.repo = repo;
        this.access = access;
    }

    @GetMapping
    public List<AppOut> list(HttpServletRequest req) {
        return access.visibleApps(AccessService.current(req), repo.listApps());
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public AppOut create(HttpServletRequest req, @Valid @RequestBody AppCreate body) {
        AppOut app = repo.createApp(body.name(), AccessService.current(req).id());
        // App nueva: como en Qlik, sus tablas se asocian solas por los campos con el mismo nombre (se puede apagar en
        // Modelado de datos).
        if (dataModels != null) {
            try { dataModels.setAutoAssociate(app.id(), new java.util.LinkedHashMap<>(), true); }
            catch (RuntimeException ignored) { /* el modelo se crea igual al abrirlo */ }
        }
        return app;
    }

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private io.datasense.engine.DataModelService dataModels;

    @GetMapping("/{appId}")
    public AppOut get(@PathVariable String appId) {
        return repo.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }

    @DeleteMapping("/{appId}")
    public ResponseEntity<Void> delete(@PathVariable String appId) {
        if (!repo.deleteApp(appId)) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId);
        }
        return ResponseEntity.noContent().build();
    }
}
