package io.datasense.capsule;

import io.datasense.auth.AccessService;
import io.datasense.engine.DataFrame;

import jakarta.servlet.http.HttpServletRequest;

import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVPrinter;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.io.StringWriter;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * API de las cápsulas ({@code /api/v1/capsules}). Permisos: leer = {@code capsules:view}; crear, actualizar,
 * restaurar, certificar y borrar = {@code capsules:create}; compartir = {@code capsules:share}. Encima, cada cápsula
 * exige su nivel de acceso (ver, editar o gestionar) — ver {@link CapsuleRepository#level}.
 * Cargar una cápsula en una app: {@link AppCapsuleController}.
 */
@RestController
@RequestMapping("/api/v1/capsules")
public class CapsuleController {

    private static final long MAX_UPLOAD = 50L * 1024 * 1024;

    private final CapsuleService svc;
    private final CapsuleRepository repo;

    public CapsuleController(CapsuleService svc, CapsuleRepository repo) {
        this.svc = svc;
        this.repo = repo;
    }

    private static io.datasense.auth.UserRecord me(HttpServletRequest r) { return AccessService.current(r); }

    @GetMapping
    public List<Map<String, Object>> list(HttpServletRequest req) { return svc.list(me(req)); }

    /** Crea una cápsula desde la tabla de una app: {name, app_id, table, description?, tags?, color?, visibility?}. */
    @SuppressWarnings("unchecked")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(HttpServletRequest req, @RequestBody Map<String, Object> b) {
        return svc.fromTable(me(req), str(b.get("name")), str(b.get("app_id")), str(b.get("table")), str(b.get("description")),
                b.get("tags") instanceof List<?> l ? (List<String>) l : splitTags(str(b.get("tags"))), str(b.get("color")), str(b.get("visibility")));
    }

    /**
     * Crea una cápsula extrayendo de una conexión (Athena, SQL, S3, API…), sin pasar por una app:
     * {name?, connection_id, params: {table|query|key, database?, mode?, limit?, transform?}, description?, tags?, color?, visibility?}.
     */
    @SuppressWarnings("unchecked")
    @PostMapping("/from-connection")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> fromConnection(HttpServletRequest req, @RequestBody Map<String, Object> b) {
        Map<String, Object> params = b.get("params") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
        return svc.fromConnection(me(req), str(b.get("name")), str(b.get("connection_id")), params, str(b.get("description")),
                b.get("tags") instanceof List<?> l ? (List<String>) l : splitTags(str(b.get("tags"))), str(b.get("color")), str(b.get("visibility")));
    }

    /** Crea una cápsula desde un archivo CSV/Excel (multipart: file, name?, description?, tags?, visibility?). */
    @PostMapping("/upload")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> upload(HttpServletRequest req, @RequestParam("file") MultipartFile file,
                                      @RequestParam(value = "name", required = false) String name,
                                      @RequestParam(value = "description", required = false) String description,
                                      @RequestParam(value = "tags", required = false) String tags,
                                      @RequestParam(value = "color", required = false) String color,
                                      @RequestParam(value = "visibility", required = false) String visibility) {
        return svc.fromFile(me(req), name, bytes(file), file.getOriginalFilename(), description, splitTags(tags), color, visibility);
    }

    @GetMapping("/{id}")
    public Map<String, Object> detail(HttpServletRequest req, @PathVariable String id) { return svc.detail(me(req), id); }

    /** {name?, description?, tags?, color?, visibility?}. Renombrar o cambiar la visibilidad: solo el dueño. */
    @PutMapping("/{id}")
    public Map<String, Object> update(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> b) {
        return svc.update(me(req), id, b);
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> delete(HttpServletRequest req, @PathVariable String id) { return svc.delete(me(req), id); }

    /** Versión nueva desde su origen: {reload_source? (recargar antes la app), propagate? (por defecto true), message?}. */
    @PostMapping("/{id}/refresh")
    public Map<String, Object> refresh(HttpServletRequest req, @PathVariable String id, @RequestBody(required = false) Map<String, Object> b) {
        Map<String, Object> body = b == null ? Map.of() : b;
        return svc.refresh(me(req), id, bool(body.get("reload_source"), false), bool(body.get("propagate"), true), str(body.get("message")), "manual");
    }

    /** Versión nueva desde un archivo (multipart: file, propagate?, message?). */
    @PostMapping("/{id}/upload")
    public Map<String, Object> uploadVersion(HttpServletRequest req, @PathVariable String id, @RequestParam("file") MultipartFile file,
                                             @RequestParam(value = "propagate", required = false) String propagate,
                                             @RequestParam(value = "message", required = false) String message) {
        return svc.uploadVersion(me(req), id, bytes(file), file.getOriginalFilename(), bool(propagate, true), message);
    }

    @GetMapping("/{id}/preview")
    public Map<String, Object> preview(HttpServletRequest req, @PathVariable String id,
                                       @RequestParam(value = "version", defaultValue = "0") int version,
                                       @RequestParam(value = "limit", defaultValue = "50") int limit) {
        return svc.preview(me(req), id, version, limit);
    }

    /**
     * Analiza la cápsula sin cargarla en una app: {filters?, conditions?, group_by?, measures?, fields?, sort?, order?,
     * limit?, version?}. Ver {@link CapsuleQuery}. Requiere solo ver la cápsula.
     */
    @PostMapping("/{id}/query")
    public Map<String, Object> query(HttpServletRequest req, @PathVariable String id, @RequestBody(required = false) Map<String, Object> b) {
        return svc.query(me(req), id, b == null ? Map.of() : b);
    }

    @GetMapping("/{id}/versions")
    public List<Map<String, Object>> versions(HttpServletRequest req, @PathVariable String id) {
        svc.require(me(req), id, CapsuleRepository.VIEW);
        return repo.versions(id);
    }

    @PostMapping("/{id}/versions/{version}/restore")
    public Map<String, Object> restore(HttpServletRequest req, @PathVariable String id, @PathVariable int version,
                                       @RequestBody(required = false) Map<String, Object> b) {
        return svc.restore(me(req), id, version, bool(b == null ? null : b.get("propagate"), true));
    }

    /** Descarga los datos: {@code format=csv} (por defecto) o {@code pcap} (el archivo de la cápsula). */
    @GetMapping("/{id}/download")
    public ResponseEntity<byte[]> download(HttpServletRequest req, @PathVariable String id,
                                           @RequestParam(value = "format", defaultValue = "csv") String format,
                                           @RequestParam(value = "version", defaultValue = "0") int version) {
        Map<String, Object> c = svc.require(me(req), id, CapsuleRepository.VIEW);
        int v = version > 0 ? version : ((Number) c.get("current_version")).intValue();
        String base = String.valueOf(c.get("name")).replaceAll("[^\\p{L}\\p{N}_. -]", "_") + "-v" + v;
        byte[] body;
        MediaType type;
        String filename;
        if ("pcap".equals(format)) {
            body = repo.bytes(id, v);
            type = MediaType.APPLICATION_OCTET_STREAM;
            filename = base + ".pcap";
        } else {
            DataFrame df = repo.data(c, v, 0);
            StringWriter w = new StringWriter();
            try (CSVPrinter p = new CSVPrinter(w, CSVFormat.DEFAULT.builder().setHeader(df.columns().toArray(new String[0])).build())) {
                for (List<String> r : df.rows()) p.printRecord(r);
            } catch (IOException e) {
                throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "No se pudo generar el CSV.");
            }
            body = ("\uFEFF" + w).getBytes(StandardCharsets.UTF_8);
            type = new MediaType("text", "csv", StandardCharsets.UTF_8);
            filename = base + ".csv";
        }
        return ResponseEntity.ok().contentType(type)
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment().filename(filename, StandardCharsets.UTF_8).build().toString())
                .body(body);
    }

    @GetMapping("/{id}/audience")
    public Map<String, Object> audience(HttpServletRequest req, @PathVariable String id) {
        return svc.audience(svc.require(me(req), id, CapsuleRepository.VIEW));
    }

    @GetMapping("/{id}/share-targets")
    public List<Map<String, Object>> shareTargets(HttpServletRequest req, @PathVariable String id) { return svc.shareTargets(me(req), id); }

    /** Reemplaza quién tiene acceso: {people: [{user_id, access: view|edit}], visibility?: private|org}. Solo el dueño. */
    @SuppressWarnings("unchecked")
    @PutMapping("/{id}/shares")
    public Map<String, Object> share(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> b) {
        List<Map<String, Object>> people = new ArrayList<>();
        if (b.get("people") instanceof List<?> l) for (Object o : l) if (o instanceof Map<?, ?> m) people.add((Map<String, Object>) m);
        return svc.share(me(req), id, people, b.containsKey("visibility") ? str(b.get("visibility")) : null);
    }

    @PostMapping("/{id}/certify")
    public Map<String, Object> certify(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> b) {
        return svc.certify(me(req), id, bool(b.get("certified"), true));
    }

    private static byte[] bytes(MultipartFile f) {
        if (f == null || f.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Adjunta un archivo CSV o Excel.");
        if (f.getSize() > MAX_UPLOAD) throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "El archivo supera 50 MB.");
        try { return f.getBytes(); } catch (IOException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo leer el archivo."); }
    }

    private static List<String> splitTags(String s) {
        return s == null || s.isBlank() ? List.of() : Arrays.stream(s.split(",")).map(String::trim).filter(x -> !x.isEmpty()).toList();
    }

    private static boolean bool(Object o, boolean def) {
        if (o == null || String.valueOf(o).isBlank()) return def;
        return o instanceof Boolean b ? b : "true".equalsIgnoreCase(String.valueOf(o)) || "1".equals(String.valueOf(o));
    }

    private static String str(Object o) { return o == null ? "" : String.valueOf(o); }
}
