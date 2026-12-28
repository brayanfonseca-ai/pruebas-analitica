package io.datasense.gateway;

import io.datasense.auth.AccessService;
import io.datasense.gateway.GatewayRepository.Gateway;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Gestión de gateways de datos desde ZENTRA (Conexiones → Gateways): crear (el token en claro se muestra una sola
 * vez), ver el estado (online / offline / pendiente / revocado) y la última señal, probar, regenerar el token,
 * revocar y eliminar. Cada gateway es de su dueño; las conexiones que lo usan se comparten como cualquier conexión.
 */
@RestController
@RequestMapping("/api/v1/gateways")
public class GatewayController {

    private final GatewayRepository repo;
    private final GatewayService service;

    public GatewayController(GatewayRepository repo, GatewayService service) {
        this.repo = repo;
        this.service = service;
    }

    private Map<String, Object> view(Gateway g) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", g.id());
        m.put("name", g.name());
        m.put("status", service.status(g));
        m.put("last_seen_at", g.lastSeenAt());
        m.put("version", g.version());
        m.put("host", g.hostInfo());
        m.put("token_hint", g.tokenHint());
        m.put("created_at", g.createdAt());
        m.put("revoked_at", g.revokedAt());
        m.put("connections", repo.connectionsUsing(g.id()));
        return m;
    }

    private Gateway mine(HttpServletRequest req, String id) {
        Gateway g = repo.get(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Gateway no encontrado: " + id));
        if (!AccessService.current(req).id().equals(g.ownerId()))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Gateway no encontrado: " + id);
        return g;
    }

    @GetMapping
    public List<Map<String, Object>> list(HttpServletRequest req) {
        return repo.listFor(AccessService.current(req).id()).stream().map(this::view).toList();
    }

    @org.springframework.beans.factory.annotation.Value("${datasense.gateway-dir:}")
    private String gatewayDir;
    @org.springframework.beans.factory.annotation.Value("${datasense.frontend-dir:../frontend}")
    private String frontendDir;

    /** Archivos del agente que se reparten (nunca la configuración con el token, las claves ni los registros). */
    private static final java.util.Set<String> GATEWAY_FILES = java.util.Set.of(
            "package.json", "package-lock.json", "README.md", "install-service.ps1", "uninstall-service.ps1",
            "start-gateway.bat", "gateway.config.example.json");

    /**
     * {@code GET /api/v1/gateways/download}: el agente en un .zip (carpeta {@code gateway/}: {@code src/}, instalador y
     * README) para instalarlo en el equipo o servidor del cliente. No incluye {@code node_modules} (el instalador las
     * descarga), ni {@code gateway.config.json}, {@code gateway.keys.json} o {@code logs/}.
     */
    @GetMapping(value = "/download", produces = "application/zip")
    public org.springframework.http.ResponseEntity<byte[]> download() throws java.io.IOException {
        java.nio.file.Path root = (gatewayDir == null || gatewayDir.isBlank()
                ? java.nio.file.Path.of(frontendDir).toAbsolutePath().normalize().getParent().resolve("gateway")
                : java.nio.file.Path.of(gatewayDir)).toAbsolutePath().normalize();
        if (!java.nio.file.Files.isDirectory(root.resolve("src")))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "El paquete del gateway no está disponible en este servidor.");
        java.io.ByteArrayOutputStream buf = new java.io.ByteArrayOutputStream();
        try (java.util.zip.ZipOutputStream zip = new java.util.zip.ZipOutputStream(buf);
             java.util.stream.Stream<java.nio.file.Path> walk = java.nio.file.Files.walk(root)) {
            for (java.nio.file.Path p : (Iterable<java.nio.file.Path>) walk.sorted()::iterator) {
                if (!java.nio.file.Files.isRegularFile(p)) continue;
                String rel = root.relativize(p).toString().replace('\\', '/');
                boolean ok = GATEWAY_FILES.contains(rel) || (rel.startsWith("src/") && rel.endsWith(".js"));
                if (!ok) continue;
                zip.putNextEntry(new java.util.zip.ZipEntry("gateway/" + rel));
                java.nio.file.Files.copy(p, zip);
                zip.closeEntry();
            }
        }
        return org.springframework.http.ResponseEntity.ok()
                .header("Content-Disposition", "attachment; filename=\"zentra-gateway.zip\"")
                .body(buf.toByteArray());
    }

    /** Body {name}. Devuelve {gateway, token}: el token solo se ve aquí; guárdalo en el gateway. */
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(HttpServletRequest req, @RequestBody Map<String, Object> body) {
        String name = body.get("name") == null ? "" : String.valueOf(body.get("name")).trim();
        if (name.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El nombre del gateway es obligatorio.");
        if (name.length() > 80) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El nombre del gateway admite hasta 80 caracteres.");
        Map<String, Object> created = repo.create(AccessService.current(req).id(), name);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("gateway", view((Gateway) created.get("gateway")));
        out.put("token", created.get("token"));
        return out;
    }

    @PutMapping("/{id}")
    public Map<String, Object> rename(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        mine(req, id);
        String name = body.get("name") == null ? "" : String.valueOf(body.get("name")).trim();
        if (name.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El nombre del gateway es obligatorio.");
        repo.rename(id, name.length() > 80 ? name.substring(0, 80) : name);
        return view(repo.get(id).orElseThrow());
    }

    /** Genera un token nuevo (el anterior deja de valer y el gateway se reactiva si estaba revocado). */
    @PostMapping("/{id}/token")
    public Map<String, Object> regenerate(HttpServletRequest req, @PathVariable String id) {
        mine(req, id);
        String token = repo.regenerateToken(id).orElseThrow();
        service.forget(id);
        return Map.of("gateway", view(repo.get(id).orElseThrow()), "token", token);
    }

    /** Revoca el gateway: su token deja de valer al instante y el agente se desconecta. */
    @PostMapping("/{id}/revoke")
    public Map<String, Object> revoke(HttpServletRequest req, @PathVariable String id) {
        mine(req, id);
        repo.revoke(id);
        service.forget(id);
        return view(repo.get(id).orElseThrow());
    }

    /** Elimina el gateway. Las conexiones que lo usaban dejan de poder conectarse hasta que elijan otro. */
    @DeleteMapping("/{id}")
    public Map<String, Object> delete(HttpServletRequest req, @PathVariable String id) {
        mine(req, id);
        repo.delete(id);
        service.forget(id);
        return Map.of("ok", true);
    }

    /** Prueba el gateway: le pide un ping y mide el tiempo de ida y vuelta. Errores → {ok:false, message} con 200. */
    @PostMapping("/{id}/test")
    public Map<String, Object> test(HttpServletRequest req, @PathVariable String id) {
        Gateway g = mine(req, id);
        long t0 = System.currentTimeMillis();
        try {
            Map<String, Object> data = service.call(id, "ping", Map.of(), Map.of());
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("ok", true);
            out.put("message", "El gateway «" + g.name() + "» respondió en " + (System.currentTimeMillis() - t0) + " ms.");
            out.put("details", data);
            return out;
        } catch (GatewayService.GatewayException e) {
            return Map.of("ok", false, "message", e.getMessage());
        }
    }
}
