package io.datasense.engine.connect;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Inicio de sesión con la cuenta de Microsoft para OneDrive / SharePoint, como en Qlik: la persona pulsa «Autenticar
 * con Microsoft», ZENTRA le muestra un código, ella lo escribe en la página de Microsoft y entra con su cuenta.
 * Usa el flujo «device code» de Microsoft Entra ID con la aplicación pública de ZENTRA ({@code DATASENSE_MS_CLIENT_ID}):
 * no necesita URL de retorno ni https en ZENTRA, ni que cada cliente registre su propia aplicación en Azure.
 *
 * <p>El refresh token se queda en el servidor: el navegador solo recibe un {@code authRef} (el id del inicio de sesión),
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
        final String owner, deviceCode;
        final long expiresAt, createdAt = System.currentTimeMillis();
        volatile long nextPollAt;
        volatile int interval;
        volatile String status = "pending", message = "", refreshToken = "";
        volatile Map<String, String> account = Map.of();
        Flow(String owner, String deviceCode, long expiresAt, int interval) {
            this.owner = owner; this.deviceCode = deviceCode; this.expiresAt = expiresAt; this.interval = interval;
            this.nextPollAt = System.currentTimeMillis() + interval * 1000L;
        }
    }

    /** Empieza un inicio de sesión: devuelve el código para la persona y la página de Microsoft donde escribirlo. */
    public static Map<String, Object> start(String owner) {
        if (!enabled()) throw new IllegalStateException("ZENTRA aún no tiene configurada su aplicación de Microsoft. "
                + "El administrador debe definir DATASENSE_MS_CLIENT_ID en el servidor (ver docs/modulos/29-onedrive-sharepoint.md).");
        cleanup();
        MsGraphClient.DeviceCode dc;
        try {
            dc = CLIENT.startDeviceCode(clientId, tenant);
        } catch (MsGraphClient.GraphException e) {
            throw new IllegalStateException(e.getMessage());
        }
        String ref = "msa_" + UUID.randomUUID().toString().replace("-", "");
        FLOWS.put(ref, new Flow(owner, dc.deviceCode(), System.currentTimeMillis() + dc.expiresIn() * 1000L, dc.interval()));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("authRef", ref);
        out.put("userCode", dc.userCode());
        out.put("verificationUri", dc.verificationUri());
        out.put("expiresIn", dc.expiresIn());
        out.put("interval", dc.interval());
        return out;
    }

    /** Estado del inicio de sesión. Si la persona ya entró, devuelve la cuenta (nunca el token). */
    public static Map<String, Object> poll(String owner, String ref) {
        Flow f = FLOWS.get(ref);
        if (f == null || !f.owner.equals(owner)) return Map.of("status", "expired", "message", "El inicio de sesión no existe o caducó. Pulsa «Autenticar» otra vez.");
        long now = System.currentTimeMillis();
        if ("pending".equals(f.status) && now > f.expiresAt) { f.status = "expired"; f.message = "El código caducó. Pulsa «Autenticar» otra vez."; }
        if ("pending".equals(f.status) && now >= f.nextPollAt) {
            synchronized (f) {
                if ("pending".equals(f.status) && System.currentTimeMillis() >= f.nextPollAt) {
                    MsGraphClient.DevicePoll p;
                    try { p = CLIENT.pollDeviceCode(clientId, tenant, f.deviceCode); }
                    catch (MsGraphClient.GraphException e) { p = new MsGraphClient.DevicePoll("error", "", "", e.getMessage()); }
                    if ("slow_down".equals(p.status())) f.interval += 5;
                    f.nextPollAt = System.currentTimeMillis() + f.interval * 1000L;
                    if ("authenticated".equals(p.status())) {
                        if (p.refreshToken().isBlank()) { f.status = "error"; f.message = "Microsoft no devolvió permiso de acceso sin conexión (offline_access)."; }
                        else {
                            try { f.account = CLIENT.me(p.accessToken()); }
                            catch (MsGraphClient.GraphException e) { f.account = Map.of("upn", "", "name", "", "tenantId", MsGraphClient.tenantOf(p.accessToken())); }
                            f.refreshToken = p.refreshToken();
                            f.status = "authenticated";
                        }
                    } else if (!"pending".equals(p.status()) && !"slow_down".equals(p.status())) {
                        f.status = p.status();
                        f.message = p.message();
                    }
                }
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("status", f.status);
        if (!f.message.isBlank()) out.put("message", f.message);
        if ("authenticated".equals(f.status)) out.put("account", f.account);
        return out;
    }

    /**
     * Cambia {@code config.authRef} por la autenticación real (refresh token, directorio y cuenta). Sin {@code authRef}
     * no toca nada. Lanza {@link IllegalArgumentException} si el inicio de sesión no está completo o es de otra persona.
     */
    public static Map<String, Object> resolve(String owner, Map<String, Object> config) {
        if (config == null) return null;
        Object ref = config.get("authRef");
        if (ref == null || String.valueOf(ref).isBlank()) return config;
        Flow f = FLOWS.get(String.valueOf(ref));
        if (f == null || !f.owner.equals(owner) || !"authenticated".equals(f.status) || f.refreshToken.isBlank())
            throw new IllegalArgumentException("Falta autenticarse con Microsoft (o el inicio de sesión caducó). Pulsa «Autenticar con Microsoft».");
        Map<String, Object> out = new LinkedHashMap<>(config);
        out.remove("authRef");
        out.remove("tenantId");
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

    private static void cleanup() {
        long now = System.currentTimeMillis();
        FLOWS.entrySet().removeIf(e -> now - e.getValue().createdAt > KEEP_MS);
    }
}
