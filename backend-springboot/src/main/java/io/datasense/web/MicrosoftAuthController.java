package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.engine.connect.MicrosoftAuth;
import io.datasense.repo.ConnectionRepository;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;

/**
 * «Autenticar» con Microsoft para OneDrive / SharePoint, como Qlik: {@code POST /start} devuelve la ventana de
 * inicio de sesión de Microsoft; la persona entra, copia la dirección (o el código) de la página que le muestra
 * Microsoft y la pega en {@code POST /verify}. El {@code authRef} se manda luego en {@code config.authRef} al crear,
 * editar o probar la conexión.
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

    @PostMapping("/start")
    public Map<String, Object> start(HttpServletRequest req) {
        try {
            return MicrosoftAuth.start(AccessService.current(req).id());
        } catch (IllegalStateException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    /** Body {@code {authRef, code}}: {@code code} es la dirección completa de la página de Microsoft o solo el código. */
    @PostMapping("/verify")
    public Map<String, Object> verify(HttpServletRequest req, @RequestBody Map<String, Object> body) {
        try {
            return MicrosoftAuth.verify(AccessService.current(req).id(),
                    body.get("authRef") == null ? null : String.valueOf(body.get("authRef")),
                    body.get("code") == null ? null : String.valueOf(body.get("code")));
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }
}
