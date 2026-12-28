package io.datasense.engine.connect;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.InetAddress;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;

/**
 * Cliente mínimo de Microsoft Graph para OneDrive / SharePoint (Microsoft 365) con credenciales de aplicación
 * (OAuth2 «client credentials» contra Microsoft Entra ID).
 *
 * <ul>
 *   <li>El token se pide a {@code login.microsoftonline.com/{tenant}/oauth2/v2.0/token} y se guarda en memoria hasta
 *       un minuto antes de caducar. El secreto nunca se escribe en logs ni en mensajes de error.</li>
 *   <li>Solo se llama a {@code graph.microsoft.com}; los enlaces de paginación ({@code @odata.nextLink}) se rechazan
 *       si apuntan a otro host.</li>
 *   <li>429/503/504: se respeta {@code Retry-After} (hasta 30 s por espera y 4 intentos) y después se informa en español.</li>
 *   <li>La descarga ({@code /content}) responde 302 a una URL prefirmada: se sigue a mano y SIN la cabecera Authorization.</li>
 * </ul>
 * Los errores de Graph/Entra se traducen a mensajes en español ({@link GraphException}).
 */
final class MsGraphClient {

    static final String GRAPH = "https://graph.microsoft.com/v1.0";
    static final String LOGIN = "https://login.microsoftonline.com";
    /** Tope de un archivo: se descarga y se parsea en memoria, como el resto de conectores de archivo. */
    static final long MAX_FILE_BYTES = 100L * 1024 * 1024;

    private static final int MAX_ATTEMPTS = 4;
    private static final long MAX_WAIT_MS = 30_000;
    private static final int MAX_PAGES = 20;

    private static final Pattern TENANT = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9.\\-]{1,253}$");
    private static final Pattern GUID = Pattern.compile("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$");
    private static final Pattern DRIVE_ID = Pattern.compile("^[A-Za-z0-9!_\\-.=,]{5,256}$");
    private static final Pattern UPN = Pattern.compile("^[A-Za-z0-9._%+\\-@']{3,254}$");
    private static final Pattern BAD_SEGMENT = Pattern.compile("[\\u0000-\\u001f\"*:<>?|]");

    /** Pausa entre reintentos (se sustituye en las pruebas). */
    interface Sleeper { void sleep(long ms) throws InterruptedException; }

    /** Error ya redactado para la persona (nunca contiene secretos). */
    static final class GraphException extends RuntimeException {
        final int status;
        GraphException(int status, String message) { super(message); this.status = status; }
    }

    /**
     * Datos de la conexión ya validados. {@code refreshToken} no vacío = acceso DELEGADO (la persona inició sesión con
     * su cuenta de Microsoft, como en Qlik); vacío = credenciales de aplicación (tenant + client id + secreto).
     */
    record Conn(String tenant, String clientId, String secret, String driveId, String upn, String siteUrl, String library, String folder,
                String refreshToken) {

        Conn(String tenant, String clientId, String secret, String driveId, String upn, String siteUrl, String library, String folder) {
            this(tenant, clientId, secret, driveId, upn, siteUrl, library, folder, "");
        }

        boolean delegated() { return refreshToken != null && !refreshToken.isBlank(); }

        static Conn from(Map<String, Object> cfg, String connector) {
            String rt = AwsSupport.str(cfg.get("refreshToken")).trim();
            if (!rt.isEmpty()) return delegatedFrom(cfg, connector, rt);
            String tenant = s(cfg, "tenantId");
            String clientId = s(cfg, "clientId");
            String secret = AwsSupport.str(cfg.get("clientSecret")).trim();
            if (tenant.isBlank()) throw new IllegalArgumentException("Falta el ID de directorio (Tenant ID).");
            if (!TENANT.matcher(tenant).matches()) throw new IllegalArgumentException("El Tenant ID no es válido: usa el GUID del directorio (o su dominio, por ejemplo contoso.onmicrosoft.com).");
            if (clientId.isBlank()) throw new IllegalArgumentException("Falta el ID de aplicación (Client ID).");
            if (!GUID.matcher(clientId).matches()) throw new IllegalArgumentException("El Client ID no es válido: debe ser un GUID como 00000000-0000-0000-0000-000000000000.");
            if (secret.isBlank()) throw new IllegalArgumentException("Falta el secreto de cliente (Client Secret).");
            if (secret.length() > 512 || secret.chars().anyMatch(ch -> ch < 32))
                throw new IllegalArgumentException("El secreto de cliente tiene un formato no válido.");

            String driveId = s(cfg, "driveId");
            String upn = s(cfg, "userPrincipalName");
            String siteUrl = s(cfg, "siteUrl");
            String library = s(cfg, "library");
            if (!driveId.isBlank() && !DRIVE_ID.matcher(driveId).matches())
                throw new IllegalArgumentException("El Drive ID no es válido. Es un texto como b!AbC… que devuelve Graph en /drives.");
            if (!upn.isBlank() && !UPN.matcher(upn).matches())
                throw new IllegalArgumentException("El usuario no es válido: escribe su correo (UPN), por ejemplo ana@empresa.com, o su Object ID.");
            if (!siteUrl.isBlank()) siteUrl = checkSite(siteUrl);
            if (library.length() > 128) throw new IllegalArgumentException("El nombre de la biblioteca es demasiado largo.");
            if ("sharepoint".equals(connector)) {
                if (siteUrl.isBlank() && driveId.isBlank())
                    throw new IllegalArgumentException("Falta la URL del sitio de SharePoint (https://empresa.sharepoint.com/sites/datos).");
            } else if (driveId.isBlank() && upn.isBlank() && siteUrl.isBlank()) {
                throw new IllegalArgumentException("Indica de quién es el OneDrive: el usuario (correo), un Drive ID o la URL de un sitio de SharePoint.");
            }
            return new Conn(tenant, clientId, secret, driveId, upn, siteUrl, library, normalizePath(AwsSupport.str(cfg.get("folder"))));
        }

        /** Acceso delegado: la unidad por defecto es el OneDrive de la cuenta que inició sesión (/me/drive). */
        private static Conn delegatedFrom(Map<String, Object> cfg, String connector, String rt) {
            String tenant = s(cfg, "tenantId");
            if (tenant.isBlank()) tenant = "organizations";
            String clientId = s(cfg, "clientId");
            if (clientId.isBlank()) clientId = MicrosoftAuth.platformClientId();
            if (!TENANT.matcher(tenant).matches()) throw new IllegalArgumentException("El directorio de la cuenta de Microsoft no es válido.");
            if (clientId.isBlank() || !GUID.matcher(clientId).matches())
                throw new IllegalArgumentException("ZENTRA no tiene configurada su aplicación de Microsoft (DATASENSE_MS_CLIENT_ID). Pide al administrador que la configure.");
            if (rt.length() > 8192 || rt.chars().anyMatch(ch -> ch < 32)) throw new IllegalArgumentException("La autenticación de Microsoft guardada no es válida: vuelve a autenticarte.");
            String driveId = s(cfg, "driveId"), siteUrl = s(cfg, "siteUrl"), library = s(cfg, "library");
            if (!driveId.isBlank() && !DRIVE_ID.matcher(driveId).matches())
                throw new IllegalArgumentException("El Drive ID no es válido. Es un texto como b!AbC… que devuelve Graph en /drives.");
            if (!siteUrl.isBlank()) siteUrl = checkSite(siteUrl);
            if (library.length() > 128) throw new IllegalArgumentException("El nombre de la biblioteca es demasiado largo.");
            if ("sharepoint".equals(connector) && siteUrl.isBlank() && driveId.isBlank())
                throw new IllegalArgumentException("Falta la URL del sitio de SharePoint (https://empresa.sharepoint.com/sites/datos).");
            return new Conn(tenant, clientId, "", driveId, "", siteUrl, library, normalizePath(AwsSupport.str(cfg.get("folder"))), rt);
        }

        private static String s(Map<String, Object> cfg, String k) { return AwsSupport.str(cfg.get(k)).trim(); }
    }

    /** Permisos delegados que pide ZENTRA: solo lectura de archivos y sitios, el perfil y la renovación sin volver a entrar. */
    static final String DELEGATED_SCOPE = "offline_access openid profile User.Read Files.Read.All Sites.Read.All";

    /**
     * Quien guarda la autenticación renovada: Microsoft puede devolver un refresh token nuevo al renovar el acceso y
     * hay que conservarlo en la conexión (lo registra {@code MicrosoftAuthStore} al arrancar).
     */
    interface RotationListener { void rotated(String oldRefreshToken, String newRefreshToken); }
    private static volatile RotationListener rotation = (a, b) -> { };
    static void onRotation(RotationListener l) { rotation = l == null ? (a, b) -> { } : l; }

    /** Unidad resuelta. */
    record Drive(String id, String name, String type) {}

    private final HttpClient http;
    private final String graph;
    private final String login;
    private final Sleeper sleeper;
    private final LongSupplier clock;
    private final boolean secure;
    private final ObjectMapper mapper = new ObjectMapper();
    private final Map<String, Long> tokenExpiry = new ConcurrentHashMap<>();
    private final Map<String, String> tokens = new ConcurrentHashMap<>();
    private final Map<String, Drive> drives = new ConcurrentHashMap<>();

    MsGraphClient() {
        this(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).followRedirects(HttpClient.Redirect.NEVER).build(),
                GRAPH, LOGIN, Thread::sleep, System::currentTimeMillis, true);
    }

    /** Constructor para pruebas: servidores simulados, sin pausas reales. */
    MsGraphClient(HttpClient http, String graph, String login, Sleeper sleeper, LongSupplier clock, boolean secure) {
        this.http = http;
        this.graph = graph;
        this.login = login;
        this.sleeper = sleeper;
        this.clock = clock;
        this.secure = secure;
    }

    /* ======================= rutas ======================= */

    /** Ruta de carpeta/archivo relativa a la raíz de la unidad: sin barras iniciales, sin «..» ni caracteres que OneDrive no admite. */
    static String normalizePath(String raw) {
        String s = raw == null ? "" : raw.trim().replace('\\', '/');
        if (s.length() > 1024) throw new IllegalArgumentException("La ruta es demasiado larga.");
        List<String> out = new ArrayList<>();
        for (String seg : s.split("/")) {
            String t = seg.trim();
            if (t.isEmpty()) continue;
            if (t.equals(".") || t.equals("..")) throw new IllegalArgumentException("La ruta no puede contener «.» ni «..».");
            if (t.length() > 255 || BAD_SEGMENT.matcher(t).find())
                throw new IllegalArgumentException("La ruta contiene caracteres que OneDrive no admite: \" * : < > ? |");
            out.add(t);
        }
        return String.join("/", out);
    }

    /** {@code path} está dentro de {@code folder} (o es esa carpeta). Sin carpeta configurada, todo vale. */
    static boolean within(String folder, String path) {
        if (folder == null || folder.isBlank()) return true;
        String f = folder.toLowerCase(Locale.ROOT), p = path.toLowerCase(Locale.ROOT);
        return p.equals(f) || p.startsWith(f + "/");
    }

    private static String enc(String s) { return URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20"); }

    private static String encPath(String path) {
        List<String> parts = new ArrayList<>();
        for (String seg : path.split("/")) if (!seg.isEmpty()) parts.add(enc(seg));
        return String.join("/", parts);
    }

    private static String site(String siteUrl) {
        URI u = URI.create(siteUrl);
        String path = u.getPath() == null ? "" : u.getPath().replaceAll("/+$", "");
        return enc(u.getHost()) + (path.isEmpty() ? "" : ":/" + encPath(path));   // /sites/{host}:/{ruta-del-sitio}
    }

    private static String checkSite(String url) {
        URI u;
        try { u = URI.create(url.trim()); } catch (IllegalArgumentException e) { throw new IllegalArgumentException("La URL del sitio no es válida."); }
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        if (!"https".equalsIgnoreCase(u.getScheme()) || !host.endsWith(".sharepoint.com") || u.getUserInfo() != null || u.getPort() != -1)
            throw new IllegalArgumentException("La URL del sitio debe ser https://<empresa>.sharepoint.com/sites/<sitio>.");
        return url.trim();
    }

    private String itemUrl(String driveId, String path) {
        return graph + "/drives/" + enc(driveId) + (path.isEmpty() ? "/root" : "/root:/" + encPath(path) + ":");
    }

    /* ======================= token ======================= */

    private static String sha(String s) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder sb = new StringBuilder();
            for (byte b : d) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Exception e) { throw new IllegalStateException(e); }
    }

    /** Refresh tokens ya rotados por Microsoft en esta ejecución: el viejo de la conexión apunta al nuevo. */
    private final Map<String, String> rotated = new ConcurrentHashMap<>();

    private String token(Conn c, boolean force) {
        if (c.delegated()) return delegatedToken(c, force);
        String key = c.tenant() + "|" + c.clientId() + "|" + sha(c.secret());
        Long exp = tokenExpiry.get(key);
        String cached = tokens.get(key);
        if (!force && exp != null && cached != null && exp - 60_000 > clock.getAsLong()) return cached;
        String form = "client_id=" + enc(c.clientId()) + "&client_secret=" + enc(c.secret())
                + "&grant_type=client_credentials&scope=" + enc("https://graph.microsoft.com/.default");
        HttpRequest req = HttpRequest.newBuilder(URI.create(login + "/" + enc(c.tenant()) + "/oauth2/v2.0/token"))
                .timeout(Duration.ofSeconds(30))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form)).build();
        Resp r = exec(req);
        JsonNode j = json(r.body());
        if (r.status() != 200 || j.path("access_token").asText("").isEmpty()) throw tokenError(r.status(), j);
        long ttl = Math.max(60, j.path("expires_in").asLong(3600));
        tokens.put(key, j.path("access_token").asText());
        tokenExpiry.put(key, clock.getAsLong() + ttl * 1000);
        return j.path("access_token").asText();
    }

    /** Acceso delegado: renueva con el refresh token (grant refresh_token, cliente público, sin secreto). */
    private String delegatedToken(Conn c, boolean force) {
        String rt = c.refreshToken();
        for (int i = 0; i < 5 && rotated.containsKey(sha(rt)); i++) rt = rotated.get(sha(rt));
        String key = "rt|" + sha(rt);
        Long exp = tokenExpiry.get(key);
        String cached = tokens.get(key);
        if (!force && exp != null && cached != null && exp - 60_000 > clock.getAsLong()) return cached;
        String form = "client_id=" + enc(c.clientId()) + "&grant_type=refresh_token&refresh_token=" + enc(rt) + "&scope=" + enc(DELEGATED_SCOPE);
        HttpRequest req = HttpRequest.newBuilder(URI.create(login + "/" + enc(c.tenant()) + "/oauth2/v2.0/token"))
                .timeout(Duration.ofSeconds(30))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form)).build();
        Resp r = exec(req);
        JsonNode j = json(r.body());
        if (r.status() != 200 || j.path("access_token").asText("").isEmpty()) throw delegatedError(r.status(), j);
        long ttl = Math.max(60, j.path("expires_in").asLong(3600));
        String access = j.path("access_token").asText();
        String next = j.path("refresh_token").asText("");
        if (!next.isEmpty() && !next.equals(rt)) {
            rotated.put(sha(rt), next);
            try { rotation.rotated(rt, next); } catch (RuntimeException ignored) { /* se reintenta en la próxima renovación */ }
            key = "rt|" + sha(next);
        }
        tokens.put(key, access);
        tokenExpiry.put(key, clock.getAsLong() + ttl * 1000);
        return access;
    }

    static GraphException delegatedError(int status, JsonNode j) {
        String desc = j.path("error_description").asText("");
        String code = j.path("error").asText("");
        if ("invalid_grant".equals(code) || desc.contains("AADSTS70008") || desc.contains("AADSTS700082") || desc.contains("AADSTS50173"))
            return new GraphException(401, "La autenticación con Microsoft caducó o se revocó (por ejemplo, cambió la contraseña). Edita la conexión y pulsa «Actualizar» para autenticarte otra vez.");
        if (desc.contains("AADSTS65001"))
            return new GraphException(403, "La cuenta no dio permiso a ZENTRA para leer sus archivos. Autentícate otra vez y acepta los permisos.");
        return tokenError(status, j);
    }

    /* ======================= inicio de sesión con código (device code) ======================= */

    /** Código para iniciar sesión: la persona lo escribe en {@code verification_uri} y entra con su cuenta. */
    record DeviceCode(String deviceCode, String userCode, String verificationUri, int expiresIn, int interval, String message) {}

    /** Resultado de una consulta: {@code status} = pending | slow_down | authenticated | declined | expired. */
    record DevicePoll(String status, String refreshToken, String accessToken, String message) {}

    DeviceCode startDeviceCode(String clientId, String tenant) {
        String form = "client_id=" + enc(clientId) + "&scope=" + enc(DELEGATED_SCOPE);
        HttpRequest req = HttpRequest.newBuilder(URI.create(login + "/" + enc(tenant) + "/oauth2/v2.0/devicecode"))
                .timeout(Duration.ofSeconds(30))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form)).build();
        Resp r = exec(req);
        JsonNode j = json(r.body());
        if (r.status() != 200 || j.path("device_code").asText("").isEmpty()) {
            String desc = j.path("error_description").asText("");
            if (desc.contains("AADSTS7000218") || desc.contains("AADSTS70002"))
                throw new GraphException(r.status(), "La aplicación de ZENTRA en Microsoft no permite este inicio de sesión: en Azure, «Autenticación» → «Permitir flujos de clientes públicos» debe estar en Sí.");
            if (desc.contains("AADSTS700016") || desc.contains("AADSTS50059"))
                throw new GraphException(r.status(), "Microsoft no reconoce la aplicación de ZENTRA (DATASENSE_MS_CLIENT_ID). Revisa el ID de aplicación configurado.");
            throw tokenError(r.status(), j);
        }
        return new DeviceCode(j.path("device_code").asText(), j.path("user_code").asText(),
                j.path("verification_uri").asText("https://microsoft.com/devicelogin"),
                j.path("expires_in").asInt(900), Math.max(2, j.path("interval").asInt(5)), j.path("message").asText(""));
    }

    DevicePoll pollDeviceCode(String clientId, String tenant, String deviceCode) {
        String form = "client_id=" + enc(clientId) + "&grant_type=" + enc("urn:ietf:params:oauth:grant-type:device_code")
                + "&device_code=" + enc(deviceCode);
        HttpRequest req = HttpRequest.newBuilder(URI.create(login + "/" + enc(tenant) + "/oauth2/v2.0/token"))
                .timeout(Duration.ofSeconds(30))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form)).build();
        Resp r = exec(req);
        JsonNode j = json(r.body());
        if (r.status() == 200 && !j.path("access_token").asText("").isEmpty())
            return new DevicePoll("authenticated", j.path("refresh_token").asText(""), j.path("access_token").asText(), "");
        String err = j.path("error").asText("");
        return switch (err) {
            case "authorization_pending" -> new DevicePoll("pending", "", "", "");
            case "slow_down" -> new DevicePoll("slow_down", "", "", "");
            case "authorization_declined" -> new DevicePoll("declined", "", "", "Se canceló el inicio de sesión en Microsoft.");
            case "expired_token", "bad_verification_code" -> new DevicePoll("expired", "", "", "El código caducó. Pulsa «Autenticar» otra vez.");
            default -> new DevicePoll("error", "", "", delegatedError(r.status(), j).getMessage());
        };
    }

    /** Cuenta de la sesión delegada ({@code /me}): correo, nombre e id del directorio. */
    Map<String, String> me(String accessToken) {
        Resp r = exec(get(graph + "/me?$select=userPrincipalName,displayName,mail", accessToken, Duration.ofSeconds(30)));
        if (r.status() != 200) throw graphError(r.status(), json(r.body()));
        JsonNode j = json(r.body());
        Map<String, String> out = new java.util.LinkedHashMap<>();
        out.put("upn", j.path("userPrincipalName").asText(j.path("mail").asText("")));
        out.put("name", j.path("displayName").asText(""));
        out.put("tenantId", tenantOf(accessToken));
        return out;
    }

    /** Id del directorio ({@code tid}) del token de acceso (JWT); vacío si no se puede leer. */
    static String tenantOf(String jwt) {
        try {
            String[] p = jwt.split("\\.");
            if (p.length < 2) return "";
            JsonNode j = new ObjectMapper().readTree(java.util.Base64.getUrlDecoder().decode(p[1]));
            String tid = j.path("tid").asText("");
            return GUID.matcher(tid).matches() ? tid : "";
        } catch (Exception e) {
            return "";
        }
    }

    static GraphException tokenError(int status, JsonNode j) {
        String desc = j.path("error_description").asText("");
        String first = desc.split("\\r?\\n")[0].trim();
        String code = j.path("error").asText("");
        String m;
        if (desc.contains("AADSTS7000215") || desc.contains("AADSTS7000216"))
            m = "Microsoft rechazó el secreto de cliente. Copia el VALOR del secreto (no su ID) al crearlo en Certificados y secretos.";
        else if (desc.contains("AADSTS7000222"))
            m = "El secreto de cliente caducó. Crea uno nuevo en Certificados y secretos de la app y actualiza la conexión.";
        else if (desc.contains("AADSTS700016"))
            m = "No se encontró la aplicación (Client ID) en ese directorio. Revisa el Client ID y el Tenant ID.";
        else if (desc.contains("AADSTS90002") || desc.contains("AADSTS900023") || desc.contains("AADSTS50020"))
            m = "No se encontró el directorio (Tenant ID). Revisa el ID de directorio de la app.";
        else if (desc.contains("AADSTS65001"))
            m = "Falta el consentimiento de administrador para los permisos de la app. Pulsa «Conceder consentimiento de administrador» en Permisos de API.";
        else if (status == 429 || status >= 500)
            m = "Microsoft Entra ID no está disponible ahora (HTTP " + status + "). Reintenta en unos minutos.";
        else
            m = "Microsoft Entra ID rechazó la autenticación" + (code.isEmpty() ? "" : " (" + code + ")") + (first.isEmpty() ? "." : ": " + first);
        return new GraphException(status, m);
    }

    /* ======================= HTTP ======================= */

    private record Resp(int status, byte[] body, java.net.http.HttpHeaders headers) {}

    private Resp exec(HttpRequest req) {
        for (int attempt = 1; ; attempt++) {
            HttpResponse<byte[]> r;
            try {
                r = http.send(req, HttpResponse.BodyHandlers.ofByteArray());
            } catch (HttpTimeoutException e) {
                throw new GraphException(0, "Microsoft no respondió a tiempo. Reintenta en unos minutos.");
            } catch (IOException e) {
                if (attempt < MAX_ATTEMPTS) { pause(Math.min(MAX_WAIT_MS, 1000L << attempt)); continue; }
                throw new GraphException(0, "No se pudo contactar con Microsoft (" + e.getClass().getSimpleName()
                        + "). Revisa que el servidor tenga salida a graph.microsoft.com y login.microsoftonline.com.");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new GraphException(0, "La operación se interrumpió.");
            }
            int s = r.statusCode();
            if (s == 429 || s == 503 || s == 504) {
                long wait = retryAfterMs(r.headers(), attempt);
                if (attempt >= MAX_ATTEMPTS || wait > MAX_WAIT_MS) {
                    long secs = Math.max(1, wait / 1000);
                    throw new GraphException(s, s == 429
                            ? "Microsoft Graph está limitando las solicitudes (429, demasiadas peticiones). Espera " + secs + " s y vuelve a intentarlo."
                            : "Microsoft Graph no está disponible ahora (HTTP " + s + "). Reintenta en unos minutos.");
                }
                pause(wait);
                continue;
            }
            return new Resp(s, r.body(), r.headers());
        }
    }

    private void pause(long ms) {
        try { sleeper.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    private static long retryAfterMs(java.net.http.HttpHeaders h, int attempt) {
        try {
            String v = h.firstValue("Retry-After").orElse("").trim();
            if (!v.isEmpty()) return Math.max(0, Long.parseLong(v)) * 1000;
        } catch (NumberFormatException ignored) { /* fecha HTTP: se usa la espera exponencial */ }
        return 1000L << attempt;
    }

    private JsonNode json(byte[] body) {
        try { return body == null || body.length == 0 ? mapper.createObjectNode() : mapper.readTree(body); }
        catch (IOException e) { return mapper.createObjectNode(); }
    }

    private HttpRequest get(String url, String token, Duration timeout) {
        return HttpRequest.newBuilder(URI.create(url)).timeout(timeout)
                .header("Authorization", "Bearer " + token).header("Accept", "application/json").GET().build();
    }

    private Resp authed(Conn c, String url) {
        if (!url.startsWith(graph + "/") ) throw new GraphException(0, "Enlace no permitido: solo se admiten llamadas a Microsoft Graph.");
        Resp r = exec(get(url, token(c, false), Duration.ofSeconds(60)));
        if (r.status() == 401) r = exec(get(url, token(c, true), Duration.ofSeconds(60)));
        return r;
    }

    private JsonNode getJson(Conn c, String url) {
        Resp r = authed(c, url);
        if (r.status() < 200 || r.status() >= 300) throw error(c, r);
        return json(r.body());
    }

    /** Error de Graph; con acceso delegado, 401/403 se explican en términos de la cuenta que inició sesión. */
    private GraphException error(Conn c, Resp r) {
        if (c.delegated() && r.status() == 403)
            return new GraphException(403, "Tu cuenta de Microsoft no tiene acceso a esa unidad, sitio, carpeta o archivo (403).");
        if (c.delegated() && r.status() == 401)
            return new GraphException(401, "Microsoft no aceptó la sesión guardada (401). Edita la conexión y pulsa «Actualizar» para autenticarte otra vez.");
        return graphError(r.status(), json(r.body()));
    }

    static GraphException graphError(int status, JsonNode j) {
        String code = j.path("error").path("code").asText("");
        String msg = j.path("error").path("message").asText("");
        String m;
        if (status == 401)
            m = "Microsoft Graph no aceptó el token (401). Revisa el Tenant ID, el Client ID y el secreto de la aplicación.";
        else if (status == 403 || "accessDenied".equalsIgnoreCase(code))
            m = "Microsoft Graph denegó el acceso (403). Concede a la app permisos de APLICACIÓN Files.Read.All y Sites.Read.All "
                    + "(o Sites.Selected con permiso sobre el sitio) y pulsa «Conceder consentimiento de administrador».";
        else if (status == 404 || "itemNotFound".equalsIgnoreCase(code) || "ResourceNotFound".equalsIgnoreCase(code))
            m = "No se encontró lo que se pidió (usuario, sitio, biblioteca, carpeta o archivo). Revisa el usuario/sitio/Drive ID y la ruta"
                    + (msg.isEmpty() ? "." : " (" + msg + ").");
        else if (status == 400)
            m = "Microsoft Graph rechazó la solicitud (400)" + (msg.isEmpty() ? "." : ": " + msg);
        else if (status >= 500)
            m = "Microsoft Graph tuvo un error interno (HTTP " + status + "). Reintenta en unos minutos.";
        else
            m = "Microsoft Graph respondió HTTP " + status + (msg.isEmpty() ? "." : ": " + msg);
        return new GraphException(status, m);
    }

    /* ======================= operaciones ======================= */

    /** Resuelve la unidad (OneDrive del usuario, biblioteca de un sitio o Drive ID) y la recuerda en memoria. */
    Drive drive(Conn c) {
        String key = c.tenant() + "|" + c.clientId() + "|" + c.driveId() + "|" + c.upn() + "|" + c.siteUrl() + "|" + c.library()
                + (c.delegated() ? "|me|" + sha(c.refreshToken()) : "");
        Drive cached = drives.get(key);
        if (cached != null) return cached;
        JsonNode d;
        if (!c.driveId().isBlank()) {
            d = getJson(c, graph + "/drives/" + enc(c.driveId()) + "?$select=id,name,driveType");
        } else if (!c.siteUrl().isBlank()) {
            JsonNode s = getJson(c, graph + "/sites/" + site(c.siteUrl()) + "?$select=id,displayName");
            String siteId = s.path("id").asText("");
            if (siteId.isEmpty()) throw new GraphException(404, "No se encontró el sitio de SharePoint indicado.");
            if (c.library().isBlank()) {
                d = getJson(c, graph + "/sites/" + enc(siteId) + "/drive?$select=id,name,driveType");
            } else {
                JsonNode list = getJson(c, graph + "/sites/" + enc(siteId) + "/drives?$select=id,name,driveType");
                d = null;
                List<String> names = new ArrayList<>();
                for (JsonNode x : list.path("value")) {
                    names.add(x.path("name").asText());
                    if (x.path("name").asText().equalsIgnoreCase(c.library())) { d = x; break; }
                }
                if (d == null) throw new GraphException(404, "No existe la biblioteca «" + c.library() + "» en el sitio."
                        + (names.isEmpty() ? "" : " Disponibles: " + String.join(", ", names) + "."));
            }
        } else if (c.delegated()) {
            d = getJson(c, graph + "/me/drive?$select=id,name,driveType");
        } else {
            d = getJson(c, graph + "/users/" + enc(c.upn()) + "/drive?$select=id,name,driveType");
        }
        String id = d.path("id").asText("");
        if (id.isEmpty()) throw new GraphException(404, "Microsoft Graph no devolvió la unidad de OneDrive.");
        Drive out = new Drive(id, d.path("name").asText("OneDrive"), d.path("driveType").asText(""));
        drives.put(key, out);
        return out;
    }

    /** Hijos de una carpeta (todas las páginas, hasta 4.000 elementos). */
    List<JsonNode> children(Conn c, Drive drive, String path) {
        String url = itemUrl(drive.id(), path) + "/children?$top=200&$select=id,name,size,folder,file,lastModifiedDateTime";
        List<JsonNode> out = new ArrayList<>();
        for (int page = 0; url != null && page < MAX_PAGES; page++) {
            JsonNode j = getJson(c, url);
            for (JsonNode n : j.path("value")) out.add(n);
            url = j.hasNonNull("@odata.nextLink") ? j.get("@odata.nextLink").asText() : null;
        }
        return out;
    }

    /** Descarga el archivo {@code path} (relativa a la raíz de la unidad). */
    byte[] download(Conn c, Drive drive, String path) {
        if (path.isEmpty()) throw new IllegalArgumentException("Indica la ruta del archivo (key), por ejemplo Documentos/Datos/ventas.xlsx.");
        JsonNode meta = getJson(c, itemUrl(drive.id(), path) + "?$select=id,name,size,folder,file");
        if (meta.has("folder")) throw new IllegalArgumentException("«" + path + "» es una carpeta; elige un archivo.");
        long size = meta.path("size").asLong(0);
        if (size > MAX_FILE_BYTES)
            throw new IllegalArgumentException("El archivo pesa " + (size / (1024 * 1024)) + " MB y el máximo es " + (MAX_FILE_BYTES / (1024 * 1024))
                    + " MB. Divídelo o carga un extracto.");
        String url = itemUrl(drive.id(), path) + "/content";
        Resp r = authed(c, url);
        if (r.status() >= 300 && r.status() < 400) {
            String loc = r.headers().firstValue("Location").orElse("");
            URI u = safeRedirect(loc);
            Resp d = exec(HttpRequest.newBuilder(u).timeout(Duration.ofMinutes(5)).GET().build());
            if (d.status() != 200) throw graphError(d.status(), json(d.body()));
            return checkSize(d.body());
        }
        if (r.status() != 200) throw error(c, r);
        return checkSize(r.body());
    }

    private static byte[] checkSize(byte[] b) {
        if (b.length > MAX_FILE_BYTES) throw new IllegalArgumentException("El archivo supera el máximo de " + (MAX_FILE_BYTES / (1024 * 1024)) + " MB.");
        return b;
    }

    /** La URL prefirmada de descarga debe ser https y de un host público (no IP literal ni localhost). */
    private URI safeRedirect(String loc) {
        URI u;
        try { u = URI.create(loc); } catch (Exception e) { throw new GraphException(0, "Microsoft devolvió un enlace de descarga no válido."); }
        if (!secure) return u;
        String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
        boolean ip = host.matches("[0-9.]+") || host.contains(":");
        if (!"https".equalsIgnoreCase(u.getScheme()) || host.isEmpty() || ip || host.equals("localhost") || !host.contains("."))
            throw new GraphException(0, "Microsoft devolvió un enlace de descarga no permitido.");
        try {
            InetAddress a = InetAddress.getByName(host);
            if (a.isLoopbackAddress() || a.isSiteLocalAddress() || a.isLinkLocalAddress() || a.isAnyLocalAddress())
                throw new GraphException(0, "Microsoft devolvió un enlace de descarga no permitido.");
        } catch (java.net.UnknownHostException e) {
            throw new GraphException(0, "No se pudo resolver el servidor de descarga de Microsoft.");
        }
        return u;
    }
}
