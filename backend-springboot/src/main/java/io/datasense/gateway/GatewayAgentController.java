package io.datasense.gateway;

import io.datasense.gateway.GatewayRepository.Gateway;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * API que consume el AGENTE del gateway instalado en la red del cliente. Es pública para la sesión de usuario
 * ({@code AuthInterceptor}) y se autentica con el token del gateway ({@code Authorization: Bearer gwt_…}).
 * El agente solo hace peticiones salientes a estas rutas: el cliente no abre puertos.
 */
@RestController
@RequestMapping("/api/v1/gateway-agent")
public class GatewayAgentController {

    private final GatewayService service;

    public GatewayAgentController(GatewayService service) {
        this.service = service;
    }

    private Gateway auth(HttpServletRequest req) {
        String h = req.getHeader("Authorization");
        String token = h != null && h.regionMatches(true, 0, "Bearer ", 0, 7) ? h.substring(7).trim() : null;
        return service.authenticate(token).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.UNAUTHORIZED, "Token de gateway no válido o revocado."));
    }

    /** Señal de vida (el agente la envía mientras ejecuta trabajos largos). */
    @PostMapping("/heartbeat")
    public Map<String, Object> heartbeat(HttpServletRequest req, @RequestBody(required = false) Map<String, Object> hello) {
        Gateway g = auth(req);
        service.heartbeat(g, hello);
        return Map.of("ok", true, "name", g.name());
    }

    /**
     * Long-polling: espera hasta ~20 s un trabajo. Devuelve {@code {job:{id, op, payload}}} o {@code {job:null}}.
     * El cuerpo trae {version, host, publicKey} del agente.
     */
    @PostMapping("/poll")
    public Map<String, Object> poll(HttpServletRequest req, @RequestBody(required = false) Map<String, Object> hello) throws InterruptedException {
        Gateway g = auth(req);
        Map<String, Object> job = service.poll(g, hello);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("job", job);
        out.put("name", g.name());
        return out;
    }

    /** Lote de resultados de un trabajo: {type: columns|rows|result|done|error, ...}. {@code cancel:true} = detenerse. */
    @PostMapping("/jobs/{jobId}/chunk")
    public Map<String, Object> chunk(HttpServletRequest req, @PathVariable String jobId, @RequestBody Map<String, Object> body) throws InterruptedException {
        Gateway g = auth(req);
        boolean keep = service.accept(g, jobId, new HashMap<>(body));
        return Map.of("cancel", !keep);
    }
}
