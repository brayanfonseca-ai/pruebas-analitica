package io.datasense.web;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.datasense.auth.AccessService;
import io.datasense.auth.UserRecord;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.*;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Extensiones de visualización («Gráficas personalizadas»), compatibles con las extensiones de Qlik Sense: un .zip
 * con un manifiesto {@code .qext} y un módulo AMD del mismo nombre (más css, imágenes…). Se instalan desde
 * Configuración → Extensiones y aparecen en el editor de hojas. Los archivos se guardan en
 * {@code {data-dir}/extensions/{id}/} y el navegador los pide con la sesión.
 *
 * <p>GET /api/v1/extensions · POST /api/v1/extensions (multipart «file») · PUT /api/v1/extensions/{id} {enabled} ·
 * DELETE /api/v1/extensions/{id} · GET /api/v1/extensions/{id}/files/{ruta}</p>
 */
@RestController
@RequestMapping("/api/v1/extensions")
public class ExtensionController {

    private static final long MAX_ZIP = 10L * 1024 * 1024, MAX_TOTAL = 40L * 1024 * 1024;
    private static final Set<String> ALLOWED = Set.of("js", "css", "json", "qext", "html", "htm", "txt", "md", "png", "jpg",
            "jpeg", "gif", "svg", "webp", "ico", "woff", "woff2", "ttf", "eot", "map", "less");
    private static final Map<String, String> TYPES = Map.ofEntries(
            Map.entry("js", "application/javascript; charset=utf-8"), Map.entry("css", "text/css; charset=utf-8"),
            Map.entry("json", "application/json; charset=utf-8"), Map.entry("qext", "application/json; charset=utf-8"),
            Map.entry("html", "text/plain; charset=utf-8"), Map.entry("htm", "text/plain; charset=utf-8"),
            Map.entry("txt", "text/plain; charset=utf-8"), Map.entry("md", "text/plain; charset=utf-8"),
            Map.entry("less", "text/plain; charset=utf-8"), Map.entry("map", "application/json; charset=utf-8"),
            Map.entry("png", "image/png"), Map.entry("jpg", "image/jpeg"), Map.entry("jpeg", "image/jpeg"),
            Map.entry("gif", "image/gif"), Map.entry("svg", "image/svg+xml"), Map.entry("webp", "image/webp"),
            Map.entry("ico", "image/x-icon"), Map.entry("woff", "font/woff"), Map.entry("woff2", "font/woff2"),
            Map.entry("ttf", "font/ttf"), Map.entry("eot", "application/vnd.ms-fontobject"));

    private final JdbcTemplate jdbc;
    private final Path root;
    private final ObjectMapper json = new ObjectMapper();

    public ExtensionController(JdbcTemplate jdbc, @Value("${datasense.data-dir}") String dataDir) {
        this.jdbc = jdbc;
        this.root = Path.of(dataDir, "extensions");
    }

    private static boolean isAdmin(UserRecord u) {
        return u != null && (u.isAdmin() || u.has(io.datasense.auth.Permissions.USERS));
    }

    private Map<String, Object> out(Map<String, Object> r) {
        Map<String, Object> m = new LinkedHashMap<>(r);
        m.put("enabled", Boolean.TRUE.equals(r.get("enabled")));
        m.put("base_url", "/api/v1/extensions/" + r.get("id") + "/files/");
        return m;
    }

    /** Extensiones activas (quien administra ve también las desactivadas). */
    @GetMapping
    public List<Map<String, Object>> list(HttpServletRequest req) {
        boolean admin = isAdmin(AccessService.current(req));
        return jdbc.queryForList("SELECT * FROM extensions" + (admin ? "" : " WHERE enabled = true") + " ORDER BY title")
                .stream().map(this::out).toList();
    }

    @GetMapping("/{id}")
    public Map<String, Object> get(HttpServletRequest req, @PathVariable String id) {
        Map<String, Object> r = find(id);
        if (!Boolean.TRUE.equals(r.get("enabled")) && !isAdmin(AccessService.current(req)))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Extensión no encontrada.");
        return out(r);
    }

    private Map<String, Object> find(String id) {
        List<Map<String, Object>> l = jdbc.queryForList("SELECT * FROM extensions WHERE id = ?", id);
        if (l.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Extensión no encontrada: " + id);
        return l.get(0);
    }

    /** Instala (o reemplaza, si ya hay una con el mismo nombre) una extensión desde un .zip. */
    @PostMapping(consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    @ResponseStatus(HttpStatus.CREATED)
    @SuppressWarnings("unchecked")
    public Map<String, Object> upload(HttpServletRequest req, @RequestParam("file") MultipartFile file) throws IOException {
        UserRecord me = AccessService.current(req);
        if (!isAdmin(me)) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Solo un administrador instala extensiones.");
        if (file == null || file.isEmpty()) throw bad("Elige un archivo .zip.");
        if (file.getSize() > MAX_ZIP) throw bad("El .zip supera 10 MB.");
        String fname = String.valueOf(file.getOriginalFilename()).toLowerCase(Locale.ROOT);
        if (!fname.endsWith(".zip")) throw bad("La extensión debe venir en un archivo .zip.");

        // 1) Leer el zip en memoria validando rutas y tipos.
        Map<String, byte[]> files = new LinkedHashMap<>();
        long total = 0;
        try (ZipInputStream zin = new ZipInputStream(file.getInputStream())) {
            ZipEntry e;
            while ((e = zin.getNextEntry()) != null) {
                if (e.isDirectory()) continue;
                String name = e.getName().replace('\\', '/');
                if (name.startsWith("__MACOSX/") || name.endsWith(".DS_Store")) continue;
                if (name.startsWith("/") || name.contains("../") || name.contains(":"))
                    throw bad("El .zip tiene una ruta no permitida: " + name);
                String ext = name.contains(".") ? name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT) : "";
                if (!ALLOWED.contains(ext)) throw bad("Tipo de archivo no permitido en una extensión: " + name);
                byte[] b = zin.readAllBytes();
                total += b.length;
                if (total > MAX_TOTAL) throw bad("El contenido de la extensión supera 40 MB.");
                files.put(name, b);
            }
        } catch (IllegalArgumentException ex) {
            throw bad("El .zip no se pudo leer: " + ex.getMessage());
        }

        // 2) Manifiesto Qlik (.qext) y módulo principal del mismo nombre.
        List<String> qexts = files.keySet().stream().filter(n -> n.toLowerCase(Locale.ROOT).endsWith(".qext")).toList();
        if (qexts.isEmpty()) throw bad("El .zip no tiene manifiesto .qext (formato de extensión de Qlik Sense).");
        if (qexts.size() > 1) throw bad("El .zip tiene varios .qext; sube una extensión por archivo.");
        String qext = qexts.get(0);
        String dir = qext.contains("/") ? qext.substring(0, qext.lastIndexOf('/') + 1) : "";
        String base = qext.substring(dir.length(), qext.length() - 5);
        String entry = base + ".js";
        if (!files.containsKey(dir + entry)) throw bad("Falta el módulo " + entry + " junto al manifiesto " + base + ".qext.");
        Map<String, Object> man;
        try {
            String txt = new String(files.get(qext), java.nio.charset.StandardCharsets.UTF_8).replace("\uFEFF", "");
            man = json.readValue(txt, Map.class);
        } catch (Exception ex) { throw bad("El manifiesto " + qext + " no es JSON válido."); }
        String type = str(man.getOrDefault("type", "visualization"));
        if (!"visualization".equalsIgnoreCase(type)) throw bad("Solo se admiten extensiones de tipo visualization (este .qext dice «" + type + "»).");
        String title = str(man.getOrDefault("name", base)).trim();
        if (title.isEmpty()) title = base;

        // 3) Guardar en disco (solo lo que cuelga de la carpeta del manifiesto) y registrar.
        List<Map<String, Object>> existing = jdbc.queryForList("SELECT id FROM extensions WHERE name = ?", base);
        String id = existing.isEmpty() ? UUID.randomUUID().toString().replace("-", "") : String.valueOf(existing.get(0).get("id"));
        Path target = root.resolve(id);
        Path tmp = root.resolve("_tmp-" + id);
        deleteDir(tmp);
        for (var f : files.entrySet()) {
            if (!f.getKey().startsWith(dir)) continue;
            Path p = tmp.resolve(f.getKey().substring(dir.length())).normalize();
            if (!p.startsWith(tmp)) throw bad("Ruta no permitida: " + f.getKey());
            Files.createDirectories(p.getParent());
            Files.write(p, f.getValue());
        }
        deleteDir(target);
        Files.createDirectories(root);
        Files.move(tmp, target);

        String now = Instant.now().toString();
        if (existing.isEmpty()) {
            jdbc.update("INSERT INTO extensions (id, name, title, description, version, author, icon, type, entry, enabled, created_by, created_at, updated_at) "
                    + "VALUES (?,?,?,?,?,?,?,?,?,true,?,?,?)", id, base, title, str(man.get("description")), str(man.get("version")),
                    str(man.get("author")), str(man.get("icon")), "visualization", entry, me.id(), now, now);
        } else {
            jdbc.update("UPDATE extensions SET title=?, description=?, version=?, author=?, icon=?, entry=?, updated_at=? WHERE id=?",
                    title, str(man.get("description")), str(man.get("version")), str(man.get("author")), str(man.get("icon")), entry, now, id);
        }
        Map<String, Object> r = out(find(id));
        r.put("replaced", !existing.isEmpty());
        return r;
    }

    @PutMapping("/{id}")
    public Map<String, Object> update(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        if (!isAdmin(AccessService.current(req))) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Solo un administrador gestiona extensiones.");
        find(id);
        if (body.containsKey("enabled"))
            jdbc.update("UPDATE extensions SET enabled = ?, updated_at = ? WHERE id = ?", Boolean.TRUE.equals(body.get("enabled")), Instant.now().toString(), id);
        return out(find(id));
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> delete(HttpServletRequest req, @PathVariable String id) {
        if (!isAdmin(AccessService.current(req))) throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Solo un administrador gestiona extensiones.");
        find(id);
        jdbc.update("DELETE FROM extensions WHERE id = ?", id);
        deleteDir(root.resolve(id));
        return Map.of("ok", true);
    }

    /** Archivos de la extensión (el módulo, su css, imágenes…). */
    @GetMapping("/{id}/files/**")
    public ResponseEntity<byte[]> file(HttpServletRequest req, @PathVariable String id) throws IOException {
        Map<String, Object> r = find(id);
        if (!Boolean.TRUE.equals(r.get("enabled")) && !isAdmin(AccessService.current(req)))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Extensión no encontrada.");
        String uri = java.net.URLDecoder.decode(req.getRequestURI(), java.nio.charset.StandardCharsets.UTF_8);
        String marker = "/extensions/" + id + "/files/";
        String rel = uri.substring(uri.indexOf(marker) + marker.length());
        Path dir = root.resolve(id).normalize();
        Path p = dir.resolve(rel).normalize();
        if (!p.startsWith(dir) || !Files.isRegularFile(p)) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Archivo no encontrado: " + rel);
        String ext = rel.contains(".") ? rel.substring(rel.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT) : "";
        return ResponseEntity.ok()
                .header("Content-Type", TYPES.getOrDefault(ext, "application/octet-stream"))
                .header("X-Content-Type-Options", "nosniff")
                .cacheControl(CacheControl.noCache())
                .body(Files.readAllBytes(p));
    }

    private static void deleteDir(Path dir) {
        if (!Files.exists(dir)) return;
        try (var walk = Files.walk(dir)) {
            walk.sorted(Comparator.reverseOrder()).forEach(p -> { try { Files.deleteIfExists(p); } catch (IOException ignored) {} });
        } catch (IOException ignored) {}
    }

    private static String str(Object o) { return o == null ? null : String.valueOf(o); }

    private static ResponseStatusException bad(String m) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, m); }
}
