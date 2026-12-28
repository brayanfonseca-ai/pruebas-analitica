package io.datasense.engine.connect;

import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Inicio de sesión con la cuenta de Microsoft para OneDrive / SharePoint, igual que Qlik: la persona pulsa
 * «Autenticar», se abre la ventana de Microsoft (correo y contraseña), al entrar Microsoft muestra una página con el
 * código en la dirección y la persona la copia y la pega en ZENTRA («Verificar»). No se escribe tenant ni nada más.
 *
 * <p>Flujo OAuth2 de código de autorización con PKCE para cliente público, con la aplicación de ZENTRA
 * ({@code DATASENSE_MS_CLIENT_ID}) y la página de retorno de Microsoft ({@link MsGraphClient#NATIVE_REDIRECT}), que es
 * https: ZENTRA no necesita https ni dominio propio.</p>
 *
 * <p>El refresh token se queda en el servidor: el navegador solo tiene el {@code authRef} (id del inicio de sesión),
 * que al crear o probar la conexión se cambia por el token ({@link #resolve}). Cada inicio de sesión vale 30 minutos y
 * solo lo puede usar quien lo empezó.</p>
 */
public final class MicrosoftAuth {

    private MicrosoftAuth() {}

    private static volatile String clientId = "";
    private static volatile String tenant = "organizations";
    private static final MsGraphClient CLIENT = new MsGraphClient();
    private static final Map<String, Flow> FLOWS = new ConcurrentHashMap<>();
    private static final long KEEP_MS = 30 * 60_000L;
    private static final SecureRandom RANDOM = new SecureRandom();

    /** Lo fija la configuración al arrancar ({@code datasense.microsoft.client-id} / {@code tenant}). */
    public static void configure(String id, String tenantOrNull) {
        clientId = id == null ? "" : id.trim();
        tenant = tenantOrNull == null || tenantOrNull.isBlank() ? "organizations" : tenantOrNull.trim();
    }

    public static String platformClientId() { return clientId; }

    public static boolean enabled() { return !clientId.isBlank(); }

    /** Guarda en la conexión el refresh token nuevo cuando Microsoft lo rota al renovar el acceso. */
    public interface Rotation { void rotated(String oldRefreshToken, String newRefreshToken); }

    public static void onRotation(Rotation l) { MsGraphClient.onRotation(l == null ? null : l::rotated); }

    private static final class Flow {
        final String owner, verifier;
        final long createdAt = System.currentTimeMillis();
        volatile String refreshToken = "";
        volatile Map<String, String> account = Map.of();
        Flow(String owner, String verifier) { this.owner = owner; this.verifier = verifier; }
    }

    /** Empieza un inicio de sesión: devuelve la ventana de Microsoft que hay que abrir. */
    public static Map<String, Object> start(String owner) {
        if (!enabled()) throw new IllegalStateException("ZENTRA aún no tiene configurada su aplicación de Microsoft. "
                + "El administrador debe definir DATASENSE_MS_CLIENT_ID en el servidor (ver docs/modulos/29-onedrive-sharepoint.md).");
        cleanup();
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String verifier = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        String ref = "msa_" + UUID.randomUUID().toString().replace("-", "");
        FLOWS.put(ref, new Flow(owner, verifier));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("authRef", ref);
        out.put("authorizeUrl", CLIENT.authorizeUrl(clientId, tenant, ref, challenge(verifier)));
        return out;
    }

    /**
     * «Verificar»: canjea lo que pegó la persona (la dirección completa de la página de Microsoft o solo el código).
     * Devuelve la cuenta que inició sesión; lanza {@link IllegalArgumentException} con el motivo en español.
     */
    public static Map<String, Object> verify(String owner, String ref, String pasted) {
        Flow f = ref == null ? null : FLOWS.get(ref);
        if (f == null || !f.owner.equals(owner)) throw new IllegalArgumentException("El inicio de sesión no existe o caducó. Pulsa «Autenticar» otra vez.");
        String text = pasted == null ? "" : pasted.trim();
        if (text.isEmpty()) throw new IllegalArgumentException("Pega el código o la dirección de la página de Microsoft.");
        Map<String, String> q = query(text);
        if (q.containsKey("error"))
            throw new IllegalArgumentException("Microsoft no completó el inicio de sesión: "
                    + q.getOrDefault("error_description", q.get("error")).split("\\r?\\n")[0].replace('+', ' '));
        String code = q.containsKey("code") ? q.get("code") : text;
        if (q.containsKey("state") && !ref.equals(q.get("state")))
            throw new IllegalArgumentException("Esa dirección es de otro inicio de sesión. Pulsa «Autenticar» otra vez.");
        if (code.length() < 20 || code.length() > 4096 || code.chars().anyMatch(ch -> ch < 33))
            throw new IllegalArgumentException("Eso no parece el código de Microsoft. Copia la dirección completa de la página que abrió Microsoft.");
        MsGraphClient.Redeemed r;
        try { r = CLIENT.redeemCode(clientId, tenant, code, f.verifier); }
        catch (MsGraphClient.GraphException e) { throw new IllegalArgumentException(e.getMessage()); }
        if (r.refreshToken().isBlank()) throw new IllegalArgumentException("Microsoft no dio permiso de acceso sin conexión (offline_access). Revisa los permisos de la aplicación.");
        Map<String, String> account;
        try { account = CLIENT.me(r.accessToken()); }
        catch (MsGraphClient.GraphException e) { account = Map.of("upn", "", "name", "", "tenantId", MsGraphClient.tenantOf(r.accessToken())); }
        f.refreshToken = r.refreshToken();
        f.account = account;
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("status", "authenticated");
        out.put("account", account);
        return out;
    }

    /**
     * Cambia {@code config.authRef} por la autenticación real (refresh token, directorio y cuenta). Sin {@code authRef}
     * no toca nada. Lanza {@link IllegalArgumentException} si el inicio de sesión no está verificado o es de otra persona.
     */
    public static Map<String, Object> resolve(String owner, Map<String, Object> config) {
        if (config == null) return null;
        Object ref = config.get("authRef");
        if (ref == null || String.valueOf(ref).isBlank()) return config;
        Flow f = FLOWS.get(String.valueOf(ref));
        if (f == null || !f.owner.equals(owner) || f.refreshToken.isBlank())
            throw new IllegalArgumentException("Falta autenticarse con Microsoft (o el inicio de sesión caducó). Pulsa «Autenticar» y luego «Verificar».");
        Map<String, Object> out = new LinkedHashMap<>(config);
        out.remove("authRef");
        out.remove("clientSecret");
        out.put("authMode", "delegated");
        out.put("refreshToken", f.refreshToken);
        String tid = f.account.getOrDefault("tenantId", "");
        out.put("tenantId", tid.isBlank() ? tenant : tid);
        out.put("clientId", clientId);
        out.put("accountUpn", f.account.getOrDefault("upn", ""));
        out.put("accountName", f.account.getOrDefault("name", ""));
        out.put("authenticatedAt", Instant.now().toString());
        return out;
    }

    /** Parámetros de una dirección pegada ({@code …nativeclient?code=…&state=…}); vacío si es solo el código. */
    static Map<String, String> query(String text) {
        Map<String, String> out = new LinkedHashMap<>();
        int i = text.indexOf('?');
        String qs = i >= 0 ? text.substring(i + 1) : (text.contains("code=") || text.contains("error=") ? text : "");
        int hash = qs.indexOf('#');
        if (hash >= 0) qs = qs.substring(0, hash);
        for (String kv : qs.split("&")) {
            int eq = kv.indexOf('=');
            if (eq <= 0) continue;
            out.put(kv.substring(0, eq), URLDecoder.decode(kv.substring(eq + 1), StandardCharsets.UTF_8));
        }
        return out;
    }

    private static String challenge(String verifier) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(d);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static void cleanup() {
        long now = System.currentTimeMillis();
        FLOWS.entrySet().removeIf(e -> now - e.getValue().createdAt > KEEP_MS);
    }
}
