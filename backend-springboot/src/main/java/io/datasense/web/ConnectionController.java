package io.datasense.web;

import io.datasense.auth.AccessService;
import io.datasense.engine.DataFrame;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.ConnectionExecutor;
import io.datasense.engine.connect.ConnectionExecutors;
import io.datasense.engine.connect.Extraction;
import io.datasense.engine.connect.LoadScripts;
import io.datasense.engine.transform.DataTransform;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.repo.AppRepository;
import io.datasense.repo.ConnectionRepository;
import io.datasense.repo.TableRepository;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Conexiones de datos (DataFiles, Amazon Athena, S3, bases de datos…).
 * Equivalente a cómo Qlik gestiona las data connections. El "test" valida los
 * campos requeridos por conector y, si están completos, abre una conexión REAL
 * (AWS/JDBC/HTTP) vía {@link ConnectionExecutors}; {@code /load} materializa una
 * tabla real por el mismo camino que un archivo subido.
 *
 * <p>Contrato defensivo: errores de conexión -> {@code {ok:false, message:<error
 * real>}} con HTTP 200; input inválido -> 400; NUNCA 500 sin controlar. Las
 * credenciales nunca se devuelven en las respuestas.
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}/connections")
public class ConnectionController {

    private final AppRepository apps;
    private final ConnectionRepository repo;
    private final ConnectionExecutors executors;
    private final TableRepository tables;
    private final TableStore store;

    // Campos requeridos por conector (según la documentación de Qlik).
    private static final Map<String, List<String>> REQUIRED = Map.ofEntries(
            Map.entry("athena", List.of("awsRegion", "dataSource", "database", "workgroup")),
            Map.entry("s3", List.of("bucket", "awsRegion")),
            Map.entry("redshift", List.of("host", "port", "database")),
            Map.entry("postgres", List.of("host", "port", "database")),
            Map.entry("mysql", List.of("host", "port", "database")),
            Map.entry("sqlserver", List.of("host", "database")), // puerto opcional: 1433 por defecto o el de la instancia nombrada
            Map.entry("odbc", List.of("dsn")),
            Map.entry("rest", List.of("url")),
            // Microsoft 365 (Graph): la unidad (usuario, Drive ID o sitio) se valida en MsGraphClient.Conn.from.
            Map.entry("onedrive", List.of("tenantId", "clientId", "clientSecret")),
            Map.entry("sharepoint", List.of("tenantId", "clientId", "clientSecret"))
    );

    public ConnectionController(AppRepository apps, ConnectionRepository repo,
                                ConnectionExecutors executors, TableRepository tables, TableStore store) {
        this.apps = apps;
        this.repo = repo;
        this.executors = executors;
        this.tables = tables;
        this.store = store;
    }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }

    /*
     * Las conexiones ya NO son de la app: son del usuario y se comparten (ver GlobalConnectionController).
     * Estas rutas por app se conservan por compatibilidad (editor de carga, MCP) y delegan en el mismo modelo.
     */

    @GetMapping
    public List<Map<String, Object>> list(@PathVariable String appId, HttpServletRequest req) {
        requireApp(appId);
        return repo.listFor(AccessService.current(req).id());
    }

    @SuppressWarnings("unchecked")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(@PathVariable String appId, HttpServletRequest req, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        String name = str(body.get("name"));
        String connector = str(body.get("connector"));
        Map<String, Object> config = withMicrosoftAuth(req, (Map<String, Object>) body.getOrDefault("config", Map.of()));
        if (name.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El nombre de la conexión es obligatorio.");
        if (connector.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Debe elegir un conector.");
        List<String> missing = missingFields(connector, config);
        if (!missing.isEmpty())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Faltan campos obligatorios: " + String.join(", ", missing));
        String invalid = invalidConfig(connector, config);
        if (invalid != null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, invalid);
        String gid = str(config.get("gatewayId")).trim();
        if (!gid.isBlank()) {
            try { gatewayService.requireOwned(AccessService.current(req).id(), gid); }
            catch (io.datasense.gateway.GatewayService.GatewayException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); }
        }
        return repo.create(AccessService.current(req).id(), name, connector, str(body.get("space")), str(body.get("description")), config);
    }

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.gateway.GatewayService gatewayService;

    /**
     * Prueba de conexión. Si faltan campos requeridos devuelve el error de
     * campos (HTTP 200). Si están completos, obtiene el executor del conector y
     * abre una conexión REAL; el resultado o el error real de AWS/JDBC/HTTP se
     * devuelve como {@code {ok, message}}. Todo envuelto para no propagar 5xx.
     */
    @PostMapping("/test")
    public Map<String, Object> test(HttpServletRequest req, @PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        // Probar con un gateway ajeno no se permite (igual que al crear la conexión).
        Object cfg = body.get("config");
        String gid = cfg instanceof Map<?, ?> m && m.get("gatewayId") != null ? String.valueOf(m.get("gatewayId")).trim() : "";
        if (!gid.isBlank()) {
            try { gatewayService.requireOwned(AccessService.current(req).id(), gid); }
            catch (io.datasense.gateway.GatewayService.GatewayException e) { return Map.of("ok", false, "message", e.getMessage()); }
        }
        try { return runTest(executors, testBody(req, body)); }
        catch (IllegalArgumentException e) { return Map.of("ok", false, "message", e.getMessage()); }
    }

    /**
     * Cambia {@code config.authRef} (inicio de sesión con Microsoft hecho en el navegador) por la autenticación real,
     * que solo vive en el servidor. 400 si el inicio de sesión caducó o es de otra persona.
     */
    static Map<String, Object> withMicrosoftAuth(HttpServletRequest req, Map<String, Object> config) {
        if (config == null || isBlank(config.get("authRef"))) return config;
        try { return io.datasense.engine.connect.MicrosoftAuth.resolve(AccessService.current(req).id(), config); }
        catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); }
    }

    /** Cuerpo de /test con {@code config.authRef} ya resuelto. {@link IllegalArgumentException} si el inicio de sesión no vale. */
    @SuppressWarnings("unchecked")
    static Map<String, Object> testBody(HttpServletRequest req, Map<String, Object> body) {
        if (!(body.get("config") instanceof Map<?, ?> cfg) || isBlank(cfg.get("authRef"))) return body;
        Map<String, Object> out = new LinkedHashMap<>(body);
        out.put("config", io.datasense.engine.connect.MicrosoftAuth.resolve(AccessService.current(req).id(), (Map<String, Object>) cfg));
        return out;
    }

    /** Lógica de la prueba de conexión, compartida con {@code POST /api/v1/connections/test}. */
    @SuppressWarnings("unchecked")
    static Map<String, Object> runTest(ConnectionExecutors executors, Map<String, Object> body) {
        String connector = str(body.get("connector"));
        Map<String, Object> config = (Map<String, Object>) body.getOrDefault("config", Map.of());
        List<String> missing = missingFields(connector, config);
        if (!missing.isEmpty())
            return Map.of("ok", false, "message", "Faltan campos obligatorios: " + String.join(", ", missing));

        ConnectionExecutor exec = executors.get(connector);
        if (exec == null)
            return Map.of("ok", false, "message", "Conector no soportado: " + connector);
        try {
            ConnectionExecutor.ExecResult res = exec.test(config);
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("ok", res.ok());
            out.put("message", res.message());
            if (res.details() != null && !res.details().isEmpty()) out.put("details", res.details());
            return out;
        } catch (Exception e) {
            return Map.of("ok", false, "message", message(e));
        }
    }

    /**
     * Carga REAL: abre la conexión con la config sin enmascarar, trae datos y los
     * materializa como una tabla del motor (mismo camino que un archivo). Nunca
     * devuelve credenciales ni 5xx.
     */
    @SuppressWarnings("unchecked")
    @PostMapping("/{connId}/load")
    public Map<String, Object> load(@PathVariable String appId, @PathVariable String connId, HttpServletRequest req,
                                    @RequestBody(required = false) Map<String, Object> params) {
        requireApp(appId);
        // Las conexiones son del usuario (propias o compartidas contigo), no de la app: sirven en cualquier proyecto.
        Map<String, Object> conn = repo.getRawFor(AccessService.current(req).id(), connId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "Conexión no encontrada: " + connId));

        String connector = str(conn.get("connector"));
        Map<String, Object> config = (Map<String, Object>) conn.getOrDefault("config", Map.of());
        Map<String, Object> p = params == null ? Map.of() : params;

        ConnectionExecutor exec = executors.get(connector);
        if (exec == null)
            return Map.of("ok", false, "message", "Conector no soportado: " + connector);
        if ("big".equals(LoadScripts.mode(p)))
            return Map.of("ok", false, "message", "El modo big data se carga por segmentos en segundo plano: usa POST /big-load.");
        if ("direct".equals(LoadScripts.mode(p))) {
            try {
                Map<String, Object> withId = new LinkedHashMap<>(conn);
                withId.put("id", connId);
                return directLoads.register(appId, withId, p);
            } catch (Exception e) {
                return Map.of("ok", false, "message", message(e));
            }
        }

        try {
            DataTransform.Result tr = Extraction.load(exec, config, p);
            DataFrame df = tr == null ? null : tr.df();
            if (df == null || df.columns().isEmpty())
                return Map.of("ok", false, "message", "La carga no devolvió datos.");

            String tableName = targetName(p, conn);

            // Volver a cargar la misma tabla la reemplaza (no duplica nombres en el modelo).
            boolean replaced = false;
            List<io.datasense.repo.CalculatedFieldRepository.Def> carried = new ArrayList<>();
            for (Map<String, Object> t : tables.listTables(appId)) {
                if (tableName.equals(t.get("name"))) {
                    carried.addAll(calcFields.list((String) t.get("id"))); // los campos calculados sobreviven a la recarga
                    tables.deleteTable((String) t.get("id"));
                    store.delete(appId, (String) t.get("id"));
                    repo.deleteTableSource((String) t.get("id"));
                    replaced = true;
                }
            }

            List<String> calcWarnings = new ArrayList<>();
            if (!carried.isEmpty()) df = io.datasense.engine.CalculatedFields.apply(df, carried, false, calcWarnings);
            List<ColumnProfile> profiles = new ArrayList<>();
            for (int c = 0; c < df.columns().size(); c++) {
                profiles.add(Profiler.profile(df.columns().get(c), df.columnValues(c)));
            }
            Map<String, Object> row = tables.createTable(appId, tableName, "conn:" + connector, profiles);
            try { store.save(appId, (String) row.get("id"), df); }
            catch (RuntimeException ex) { tables.deleteTable((String) row.get("id")); throw ex; }
            Map<String, Object> stored = new LinkedHashMap<>(p);
            stored.remove("maxRows");
            repo.saveTableSource((String) row.get("id"), appId, connId, str(conn.get("name")), connector, stored);
            for (var d : carried) calcFields.create(appId, (String) row.get("id"), d.name(), d.expr(), d.description());

            Map<String, Object> table = new LinkedHashMap<>();
            table.put("id", row.get("id"));
            table.put("name", tableName);
            table.put("rows", df.rowCount());
            table.put("fields", df.columns().size());
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("ok", true);
            out.put("message", "Tabla " + tableName + (replaced ? " recargada (" : " cargada (") + df.rowCount() + " filas, "
                    + df.columns().size() + " columnas)");
            out.put("table", table);
            out.put("replaced", replaced);
            if (!calcWarnings.isEmpty()) out.put("calculated_warnings", calcWarnings);
            out.put("rowsExtracted", tr.rowsIn());
            if (!tr.warnings().isEmpty()) out.put("warnings", tr.warnings());
            out.put("script", LoadScripts.blockSql(str(conn.get("name")), connector, config, stored, tableName, df.columns()));
            return out;
        } catch (IllegalArgumentException e) {
            return Map.of("ok", false, "message", message(e));
        } catch (Exception e) {
            return Map.of("ok", false, "message", message(e));
        }
    }

    /**
     * Big data: carga la tabla COMPLETA (sin tope de filas) en segundo plano, por segmentos Parquet. Responde al
     * momento con el trabajo; el avance se consulta en {@code GET /big-loads/{jobId}}.
     */
    @PostMapping("/{connId}/big-load")
    public Map<String, Object> bigLoad(@PathVariable String appId, @PathVariable String connId, HttpServletRequest req,
                                       @RequestBody(required = false) Map<String, Object> params) {
        requireApp(appId);
        String userId = AccessService.current(req).id();
        Map<String, Object> conn = repo.getRawFor(userId, connId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "Conexión no encontrada: " + connId));
        Map<String, Object> p = params == null ? Map.of() : params;
        if (str(p.get("query")).isBlank() && str(p.get("table")).isBlank())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Indica 'table' o 'query'.");
        try {
            Map<String, Object> withId = new LinkedHashMap<>(conn);
            withId.put("id", connId);
            return bigLoads.start(appId, userId, withId, p);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    /** Cargas big data de la app (la más reciente primero). */
    @GetMapping("/big-loads")
    public List<Map<String, Object>> bigLoads(@PathVariable String appId) {
        requireApp(appId);
        return bigLoads.list(appId);
    }

    /** Avance de una carga big data: state queued|running|done|error|cancelled, segmentos, bytes y filas. */
    @GetMapping("/big-loads/{jobId}")
    public Map<String, Object> bigLoadStatus(@PathVariable String appId, @PathVariable String jobId) {
        requireApp(appId);
        Map<String, Object> j = bigLoads.get(appId, jobId);
        if (j == null) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Carga no encontrada: " + jobId);
        return j;
    }

    /** Cancela una carga big data en cola o en curso. */
    @DeleteMapping("/big-loads/{jobId}")
    public Map<String, Object> cancelBigLoad(@PathVariable String appId, @PathVariable String jobId) {
        requireApp(appId);
        if (!bigLoads.cancel(appId, jobId)) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Carga no encontrada: " + jobId);
        return Map.of("ok", true);
    }

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.CalculatedFieldRepository calcFields;

    @org.springframework.beans.factory.annotation.Autowired
    private BigLoadService bigLoads;

    @org.springframework.beans.factory.annotation.Autowired
    private DirectLoadService directLoads;

    @DeleteMapping("/{connId}")
    public ResponseEntity<Void> delete(@PathVariable String appId, @PathVariable String connId, HttpServletRequest req) {
        requireApp(appId);
        String me = AccessService.current(req).id();
        if (repo.getFor(me, connId).isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Conexión no encontrada: " + connId);
        if (!repo.isOwner(me, connId))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Solo el dueño de la conexión puede eliminarla.");
        repo.delete(connId);
        return ResponseEntity.noContent().build();
    }

    /** Validación de formato propia de cada conector al crear (hoy Microsoft 365). {@code null} si es válida. */
    static String invalidConfig(String connector, Map<String, Object> config) {
        if ("onedrive".equals(connector) || "sharepoint".equals(connector))
            return io.datasense.engine.connect.MsGraphExecutor.validate(connector, config);
        return null;
    }

    static List<String> missingFields(String connector, Map<String, Object> config) {
        // Microsoft 365 con la cuenta de la persona (como Qlik): no lleva tenant, client id ni secreto propios.
        if (("onedrive".equals(connector) || "sharepoint".equals(connector))
                && (!isBlank(config.get("refreshToken")) || !isBlank(config.get("authRef")) || "delegated".equals(str(config.get("authMode")))))
            return List.of();
        List<String> req = REQUIRED.getOrDefault(connector, List.of());
        List<String> missing = new ArrayList<>();
        for (String f : req) {
            Object v = config.get(f);
            if (v == null || String.valueOf(v).isBlank()) missing.add(f);
        }
        // IAM auth exige claves cuando no es "default".
        if ("athena".equals(connector) && "iam".equals(str(config.get("authType")))) {
            if (isBlank(config.get("accessKeyId"))) missing.add("accessKeyId");
            if (isBlank(config.get("secretKey"))) missing.add("secretKey");
        }
        return missing;
    }

    /** Nombre de la tabla destino: el indicado, o el de la tabla/objeto (sin carpeta ni extensión), o el de la conexión. */
    static String targetName(Map<String, Object> p, Map<String, Object> conn) {
        String n = str(p.get("tableName")).trim();
        if (n.isBlank()) n = str(p.get("table")).trim();
        if (n.isBlank()) {
            String k = str(p.get("key")).isBlank() ? str(p.get("object")) : str(p.get("key"));
            if (!k.isBlank()) {
                k = k.substring(k.lastIndexOf('/') + 1);
                int dot = k.lastIndexOf('.');
                n = dot > 0 ? k.substring(0, dot) : k;
            }
        }
        if (n.contains(".")) n = n.substring(n.lastIndexOf('.') + 1); // esquema.tabla -> tabla
        n = n.replace("\"", "").trim();
        if (n.isBlank()) n = str(conn.get("name"));
        return n.isBlank() ? "tabla" : n;
    }

    static String message(Exception e) {
        String aws = io.datasense.ai.AwsCredentialErrors.forConnection(e);
        if (aws != null) return aws;
        String m = e.getMessage();
        return (m == null || m.isBlank()) ? e.getClass().getSimpleName() : m;
    }

    private static boolean isBlank(Object o) { return o == null || String.valueOf(o).isBlank(); }
    private static String str(Object o) { return o == null ? "" : String.valueOf(o); }
}
