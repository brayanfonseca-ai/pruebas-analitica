package io.datasense.capsule;

import io.datasense.auth.AccessService;
import io.datasense.repo.AppRepository;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

/**
 * Cápsulas dentro de una app ({@code /api/v1/apps/{appId}/capsules}). El interceptor exige ver la app para leer y
 * {@code data:upload} + poder modificarla (según su etapa) para cargar.
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}/capsules")
public class AppCapsuleController {

    private final CapsuleService svc;
    private final CapsuleRepository repo;
    private final AppRepository apps;

    public AppCapsuleController(CapsuleService svc, CapsuleRepository repo, AppRepository apps) {
        this.svc = svc;
        this.repo = repo;
        this.apps = apps;
    }

    /** Tablas de la app que se alimentan de una cápsula: [{table_id, table_name, capsule_id, capsule_name, current_version, refreshed_at}]. */
    @GetMapping
    public List<Map<String, Object>> used(@PathVariable String appId) {
        requireApp(appId);
        return repo.usedByApp(appId);
    }

    /** Carga la cápsula en la app como tabla {table_name?} (la reemplaza si ya existe con ese nombre). */
    @PostMapping("/{capsuleId}/load")
    public Map<String, Object> load(HttpServletRequest req, @PathVariable String appId, @PathVariable String capsuleId,
                                    @RequestBody(required = false) Map<String, Object> b) {
        requireApp(appId);
        Object name = b == null ? null : b.get("table_name");
        return svc.loadInto(AccessService.current(req), appId, capsuleId, name == null ? null : String.valueOf(name));
    }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }
}
