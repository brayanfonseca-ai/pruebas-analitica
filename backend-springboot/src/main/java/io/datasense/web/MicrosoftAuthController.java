package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.engine.connect.MicrosoftAuth;
import io.datasense.repo.ConnectionRepository;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;

/**
 * Iniciar sesión con Microsoft para OneDrive / SharePoint (como Qlik): {@code POST /device} devuelve un código y la
 * página de Microsoft donde escribirlo; {@code GET /device/{authRef}} dice si la persona ya entró y con qué cuenta.
 * El {@code authRef} se manda luego en {@code config.authRef} al crear, editar o probar la conexión.
 */
@RestController
@RequestMapping("/api/v1/connections/microsoft")
public class MicrosoftAuthController {

    public MicrosoftAuthController(@Value("${datasense.microsoft.client-id:}") String clientId,
                                   @Value("${datasense.microsoft.tenant:organizations}") String tenant,
                                   ConnectionRepository connections) {
        MicrosoftAuth.configure(clientId, tenant);
        MicrosoftAuth.onRotation(connections::replaceRefreshToken);
    }

    /** ¿Está configurada la aplicación de Microsoft de ZENTRA? (la interfaz deshabilita el botón si no). */
    @GetMapping("/config")
    public Map<String, Object> config() {
        return Map.of("enabled", MicrosoftAuth.enabled());
    }

    @PostMapping("/device")
    public Map<String, Object> start(HttpServletRequest req) {
        try {
            return MicrosoftAuth.start(AccessService.current(req).id());
        } catch (IllegalStateException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    @GetMapping("/device/{authRef}")
    public Map<String, Object> poll(HttpServletRequest req, @PathVariable String authRef) {
        return MicrosoftAuth.poll(AccessService.current(req).id(), authRef);
    }
}
