package io.datasense.usage;

import io.datasense.auth.AccessService;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.web.bind.annotation.*;

import java.util.Map;

/**
 * Uso de los tableros ({@code /api/v1/usage}). Fuera de {@code /apps/{id}} a propósito: registrar una visita es leer,
 * no modificar la app, así que un visualizador también la registra (el permiso de ver la app se comprueba aquí).
 */
@RestController
@RequestMapping("/api/v1/usage")
public class UsageController {

    private final UsageService svc;

    public UsageController(UsageService svc) { this.svc = svc; }

    /** Tablero de uso de los últimos {@code days} días (7 a 365, por defecto 30) para las apps que la persona ve. */
    @GetMapping
    public Map<String, Object> dashboard(HttpServletRequest req, @RequestParam(value = "days", defaultValue = "30") int days) {
        return svc.dashboard(AccessService.current(req), days);
    }

    /** Registra una visita: {app_id, sheet_id?}. Lo llama la app al abrirse y al cambiar de hoja. */
    @PostMapping("/views")
    public Map<String, Object> record(HttpServletRequest req, @RequestBody Map<String, Object> b) {
        Object sheet = b.get("sheet_id");
        return svc.record(AccessService.current(req), String.valueOf(b.getOrDefault("app_id", "")), sheet == null ? null : String.valueOf(sheet));
    }
}
