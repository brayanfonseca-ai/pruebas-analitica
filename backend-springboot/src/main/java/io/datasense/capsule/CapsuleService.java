package io.datasense.capsule;

import io.datasense.auth.AccessService;
import io.datasense.auth.Permissions;
import io.datasense.auth.UserRecord;
import io.datasense.auth.UserRepository;
import io.datasense.automation.AutomationEvents;
import io.datasense.automation.AutomationService;
import io.datasense.engine.DataFrame;
import io.datasense.engine.FieldOverrides;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableReader;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.ConnectionExecutor;
import io.datasense.engine.connect.ConnectionExecutors;
import io.datasense.engine.connect.Extraction;
import io.datasense.engine.transform.DataTransform;
import io.datasense.model.AppModels.AppOut;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.repo.AppRepository;
import io.datasense.repo.ConnectionRepository;
import io.datasense.repo.FieldOverrideRepository;
import io.datasense.repo.NotificationRepository;
import io.datasense.repo.TableRepository;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;
import java.util.regex.Pattern;

/**
 * Reglas de negocio de las cápsulas: crearlas desde la tabla de una app (con su preparación visual: renombres,
 * ocultos y tipos) o desde un archivo, actualizarlas (opcionalmente recargando antes la app de origen),
 * propagar los datos nuevos a las apps que se alimentan de ellas, cargarlas en una app, compartirlas y decir quién
 * puede verlas. Lo usan la API, las automatizaciones y la recarga de datos.
 */
@Service
public class CapsuleService {

    private static final Pattern NAME = Pattern.compile("^[\\p{L}\\p{N}][\\p{L}\\p{N} _.()\\-]{1,79}$");

    private final CapsuleRepository repo;
    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final FieldOverrideRepository overrides;
    private final ConnectionRepository connections;
    private final AccessService access;
    private final UserRepository users;
    private final NotificationRepository notifications;
    private final AutomationService automation;
    private final ApplicationEventPublisher events;
    private final ConnectionExecutors executors;

    public CapsuleService(CapsuleRepository repo, AppRepository apps, TableRepository tables, TableStore store,
                          FieldOverrideRepository overrides, ConnectionRepository connections, AccessService access,
                          UserRepository users, NotificationRepository notifications, @Lazy AutomationService automation,
                          ApplicationEventPublisher events, ConnectionExecutors executors) {
        this.executors = executors;
        this.repo = repo;
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.overrides = overrides;
        this.connections = connections;
        this.access = access;
        this.users = users;
        this.notifications = notifications;
        this.automation = automation;
        this.events = events;
    }

    /* ================================ lectura ================================ */

    public List<Map<String, Object>> list(UserRecord u) { return repo.listFor(u); }

    /** La cápsula si la persona puede verla al nivel pedido; si no, 404 (o 403 si la ve pero no le alcanza). */
    public Map<String, Object> require(UserRecord u, String id, int need) {
        Map<String, Object> c = repo.get(id).orElseThrow(() -> notFound(id));
        int lvl = repo.level(u, c);
        if (lvl == CapsuleRepository.NONE) throw notFound(id);
        if (lvl < need) throw new ResponseStatusException(HttpStatus.FORBIDDEN, need >= CapsuleRepository.MANAGE
                ? "Solo el dueño de la cápsula (o un administrador) puede compartirla, cambiar su visibilidad o eliminarla."
                : "Tienes acceso de solo lectura a esta cápsula: pide a su dueño permiso para editarla.");
        return repo.decorate(c, u, lvl);
    }

    /** Detalle completo: metadatos, esquema, versiones, apps que la usan y quién puede verla. */
    public Map<String, Object> detail(UserRecord u, String id) {
        Map<String, Object> c = require(u, id, CapsuleRepository.VIEW);
        c.put("versions", repo.versions(id));
        c.put("usages", repo.usages(id));
        c.put("used_by", ((List<?>) c.get("usages")).size());
        c.put("experiments", repo.experiments(id));
        c.put("audience", audience(c));
        return c;
    }

    /**
     * Quién puede ver la cápsula y por qué: su dueño, las personas con quienes se compartió (con su acceso), si está
     * abierta a toda la organización (y a cuántas personas alcanza) y los administradores, que ven todas.
     */
    public Map<String, Object> audience(Map<String, Object> c) {
        List<Map<String, Object>> shared = repo.sharedWith(String.valueOf(c.get("id")));
        List<UserRecord> active = users.list().stream().filter(UserRecord::active).toList();
        Set<String> sharedIds = new HashSet<>();
        for (Map<String, Object> s : shared) sharedIds.add(String.valueOf(s.get("user_id")));
        long admins = active.stream().filter(UserRecord::isAdmin).count();
        boolean org = "org".equals(c.get("visibility"));
        List<Map<String, Object>> orgPeople = org ? active.stream()
                .filter(x -> !x.isAdmin() && !x.id().equals(c.get("owner_id")) && !sharedIds.contains(x.id()) && x.has(Permissions.CAPSULES_VIEW))
                .map(x -> person(x, "view", "org")).toList() : List.of();
        List<Map<String, Object>> people = new ArrayList<>();
        users.get(String.valueOf(c.get("owner_id"))).ifPresent(o -> people.add(person(o, "manage", "owner")));
        for (Map<String, Object> s : shared) {
            Map<String, Object> p = new LinkedHashMap<>(s);
            p.put("via", "shared");
            people.add(p);
        }
        people.addAll(orgPeople);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("visibility", c.get("visibility"));
        out.put("shared_with", shared);
        out.put("org", org);
        out.put("org_count", orgPeople.size());
        out.put("admins", admins);
        out.put("people", people);
        out.put("total", people.size());
        return out;
    }

    private static Map<String, Object> person(UserRecord u, String acc, String via) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("user_id", u.id()); m.put("name", u.name()); m.put("email", u.email()); m.put("role", u.role());
        m.put("access", acc); m.put("via", via);
        return m;
    }

    public Map<String, Object> preview(UserRecord u, String id, int version, int limit) {
        Map<String, Object> c = require(u, id, CapsuleRepository.VIEW);
        DataFrame df = repo.data(c, version, Math.max(1, Math.min(500, limit)));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("columns", df.columns());
        out.put("rows", df.rows());
        out.put("shown", df.rowCount());
        out.put("total", version > 0 ? repo.version(id, version).map(v -> v.get("rows")).orElse(0) : c.get("rows"));
        out.put("version", version > 0 ? version : c.get("current_version"));
        return out;
    }

    /** Datos completos (CSV, automatizaciones y carga en apps). */
    public DataFrame data(UserRecord u, String id, int version) {
        return repo.data(require(u, id, CapsuleRepository.VIEW), version, 0);
    }

    /**
     * La cápsula por id o por nombre (los agentes y el MCP la nombran como la ve la persona), con el mismo control de
     * acceso que {@link #require}.
     */
    public Map<String, Object> requireRef(UserRecord u, String ref, int need) {
        if (ref == null || ref.isBlank()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Indica la cápsula (id o nombre).");
        String r = ref.trim();
        if (repo.get(r).isPresent()) return require(u, r, need);
        Map<String, Object> c = repo.byName(r).orElse(null);
        if (c == null) {
            // Sin distinguir mayúsculas entre las que la persona puede ver.
            for (Map<String, Object> x : repo.listFor(u))
                if (String.valueOf(x.get("name")).equalsIgnoreCase(r)) { c = x; break; }
        }
        if (c == null) throw notFound(r);
        return require(u, String.valueOf(c.get("id")), need);
    }

    /**
     * Analiza la cápsula sin cargarla en una app: filtra, agrupa y calcula (ver {@link CapsuleQuery}). {@code version}
     * 0 = la actual.
     */
    public Map<String, Object> query(UserRecord u, String ref, Map<String, Object> body) {
        Map<String, Object> c = requireRef(u, ref, CapsuleRepository.VIEW);
        int version = body != null && body.get("version") instanceof Number n ? n.intValue() : 0;
        DataFrame df = repo.data(c, version, 0);
        Map<String, Object> r;
        try { r = CapsuleQuery.run(df, body); }
        catch (IllegalArgumentException ex) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, ex.getMessage()); }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("capsule_id", c.get("id"));
        out.put("capsule", c.get("name"));
        out.put("version", version > 0 ? version : c.get("current_version"));
        out.putAll(r);
        return out;
    }

    /** Resumen para un agente o el MCP: campos con su tipo y estadísticas, sin traer las filas. */
    @SuppressWarnings("unchecked")
    public String describeForAgent(UserRecord u, String ref) {
        Map<String, Object> c = requireRef(u, ref, CapsuleRepository.VIEW);
        StringBuilder sb = new StringBuilder("Cápsula «").append(c.get("name")).append("» v").append(c.get("current_version"))
                .append(": ").append(c.get("rows")).append(" filas, ").append(c.get("columns")).append(" columnas. Actualizada ")
                .append(c.get("refreshed_at")).append('.');
        if (!str(c.get("description")).isBlank()) sb.append(" Descripción: ").append(c.get("description"));
        sb.append("\nCampos:");
        for (Map<String, Object> s : (List<Map<String, Object>>) c.get("schema")) {
            sb.append("\n• ").append(s.get("name")).append(" (").append(s.get("type")).append(", ").append(s.get("distinct")).append(" distintos");
            if (s.get("avg") != null) sb.append(", mín ").append(s.get("min")).append(", máx ").append(s.get("max")).append(", prom ").append(s.get("avg"));
            if (s.get("top") instanceof List<?> top && !top.isEmpty()) {
                sb.append(", más frecuentes: ");
                sb.append(String.join(", ", ((List<Map<String, Object>>) top).stream().limit(5).map(t -> t.get("value") + " (" + t.get("count") + ")").toList()));
            }
            sb.append(')');
        }
        return sb.toString();
    }

    /* ================================ crear ================================ */

    /** Crea una cápsula con los datos de una tabla de una app (con la preparación visual de sus campos). */
    public Map<String, Object> fromTable(UserRecord u, String name, String appId, String table, String description, List<String> tags,
                                         String color, String visibility) {
        name = validName(name, null);
        AppOut app = visibleApp(u, appId);
        Map<String, Object> t = tableOf(app.id(), table);
        Built b = build(app.id(), String.valueOf(t.get("id")));
        Map<String, Object> c = repo.create(name, description, joinTags(tags), color, u.id(), visibility, "table", app.id(), String.valueOf(t.get("name")));
        String id = String.valueOf(c.get("id"));
        try { repo.saveVersion(id, b.df, b.schema, "Creada desde «" + app.name() + " › " + t.get("name") + "»", u); }
        catch (RuntimeException e) { repo.delete(id); throw e; }
        return detail(u, id);
    }

    /** Crea una cápsula a partir de un archivo CSV o Excel. */
    public Map<String, Object> fromFile(UserRecord u, String name, byte[] bytes, String filename, String description, List<String> tags,
                                        String color, String visibility) {
        name = validName(name == null || name.isBlank() ? stripExt(filename) : name, null);
        DataFrame df = readFile(bytes, filename);
        Map<String, Object> c = repo.create(name, description, joinTags(tags), color, u.id(), visibility, "upload", null, filename);
        String id = String.valueOf(c.get("id"));
        try { repo.saveVersion(id, df, schema(df, null), "Creada desde el archivo «" + filename + "»", u); }
        catch (RuntimeException e) { repo.delete(id); throw e; }
        return detail(u, id);
    }

    /**
     * Crea una cápsula extrayendo directamente de una conexión (Athena, SQL, S3, API…), sin pasar por una app.
     * {@code params} son los mismos de la carga de una conexión: {table|query|key, database?, mode (all|partial|sample),
     * limit?, transform?}. Se guardan (sin secretos) para que «Actualizar» vuelva a extraer igual.
     */
    public Map<String, Object> fromConnection(UserRecord u, String name, String connId, Map<String, Object> params, String description,
                                              List<String> tags, String color, String visibility) {
        if (!u.has(Permissions.CONNECTIONS))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Crear una cápsula desde una conexión requiere el permiso de conexiones.");
        Map<String, Object> conn = connections.getRawFor(u.id(), connId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Conexión no encontrada o no compartida contigo."));
        Map<String, Object> p = cleanParams(params);
        // Archivo web y REST traen un único recurso (la URL de la conexión): no piden tabla ni consulta.
        boolean single = Set.of("webfile", "rest").contains(String.valueOf(conn.get("connector")));
        if (!single && p.get("table") == null && p.get("query") == null && p.get("key") == null)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Elige la tabla, el archivo o escribe la consulta que se va a encapsular.");
        String label = sourceLabel(conn, p);
        if (name == null || name.isBlank()) {
            String base = p.get("table") != null ? String.valueOf(p.get("table"))
                    : p.get("key") != null ? stripExt(String.valueOf(p.get("key")).replaceAll("^.*/", ""))
                    : String.valueOf(conn.get("name"));
            name = base;
        }
        name = validName(name, null);
        DataFrame df = extract(conn, p);
        Map<String, Object> c = repo.create(name, description, joinTags(tags), color, u.id(), visibility, "connection", null, label);
        String id = String.valueOf(c.get("id"));
        try {
            repo.setConnectionSource(id, connId, p, label);
            repo.saveVersion(id, df, schema(df, null), "Extraída de la conexión «" + conn.get("name") + "»", u);
        } catch (RuntimeException e) { repo.delete(id); throw e; }
        return detail(u, id);
    }

    /** Extracción completa desde la conexión con sus transformaciones. Errores de la fuente → 400 legible. */
    @SuppressWarnings("unchecked")
    private DataFrame extract(Map<String, Object> conn, Map<String, Object> params) {
        String connector = String.valueOf(conn.get("connector"));
        ConnectionExecutor exec = executors.get(connector);
        if (exec == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Conector no soportado: " + connector);
        try {
            DataTransform.Result r = Extraction.load(exec, (Map<String, Object>) conn.getOrDefault("config", Map.of()), params);
            DataFrame df = r == null ? null : r.df();
            if (df == null || df.columns().isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La extracción no devolvió columnas.");
            return df;
        } catch (ResponseStatusException e) {
            throw e;
        } catch (Exception e) {
            String m = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo extraer de «" + conn.get("name") + "»: " + m);
        }
    }

    /** Solo los parámetros de extracción conocidos (nunca credenciales). */
    private static Map<String, Object> cleanParams(Map<String, Object> in) {
        Map<String, Object> p = new LinkedHashMap<>();
        if (in == null) return p;
        for (String k : List.of("table", "query", "key", "database", "mode", "limit", "transform", "sheet", "format", "path"))
            if (in.get(k) != null && !String.valueOf(in.get(k)).isBlank()) p.put(k, in.get(k));
        p.putIfAbsent("mode", "all");
        return p;
    }

    /** «Athena › ventas.pedidos» o «PostgreSQL › consulta SQL» para mostrar el origen. */
    private static String sourceLabel(Map<String, Object> conn, Map<String, Object> p) {
        if (p.get("query") != null) return "consulta SQL";
        if (p.get("key") != null) return String.valueOf(p.get("key"));
        if (p.get("table") != null) return (p.get("database") != null ? p.get("database") + "." : "") + p.get("table");
        return String.valueOf(conn.get("name"));
    }

    /* ================================ actualizar ================================ */

    /**
     * Versión nueva con los datos actuales de su origen. {@code reloadSource}: recarga antes la app de origen desde
     * sus conexiones. {@code propagate}: actualiza también las tablas de las apps que se alimentan de la cápsula.
     */
    public Map<String, Object> refresh(UserRecord u, String id, boolean reloadSource, boolean propagate, String message, String trigger) {
        Map<String, Object> c = require(u, id, CapsuleRepository.EDIT);
        String name = String.valueOf(c.get("name"));
        try {
            if ("connection".equals(c.get("source_kind"))) {
                // Vuelve a extraer con los mismos parámetros. La conexión se usa con el acceso de su dueño (quien la
                // encapsuló), así quien tiene permiso de editar la cápsula la actualiza sin ver las credenciales.
                if (c.get("source_conn_id") == null)
                    throw new IllegalStateException("La conexión de origen de «" + name + "» fue eliminada: sube un archivo o crea la cápsula de nuevo.");
                String connId = String.valueOf(c.get("source_conn_id"));
                Map<String, Object> conn = connections.getRawFor(String.valueOf(c.get("owner_id")), connId)
                        .orElseThrow(() -> new IllegalStateException("El dueño de la cápsula ya no tiene acceso a la conexión de origen."));
                DataFrame df = extract(conn, repo.sourceParams(id));
                int v = repo.saveVersion(id, df, schema(df, null), message == null || message.isBlank() ? "Extraída de «" + conn.get("name") + "» (" + trigger + ")" : message, u);
                int pushed = propagate ? propagate(id, df) : 0;
                List<String> notes = new ArrayList<>(List.of("Extraída de la conexión «" + conn.get("name") + "»."));
                if (pushed > 0) notes.add("Datos nuevos en " + pushed + " tabla(s) que la usan.");
                events.publishEvent(new AutomationEvents.CapsuleRefreshed(id, name, "ok", String.join(" ", notes), v, df.rowCount(), trigger));
                Map<String, Object> out = detail(u, id);
                out.put("refreshed_version", v);
                out.put("propagated", pushed);
                out.put("notes", notes);
                return out;
            }
            if (!"table".equals(c.get("source_kind")) || c.get("source_app_id") == null)
                throw new IllegalStateException("La cápsula «" + name + "» viene de un archivo: para actualizarla sube una versión nueva del archivo.");
            String appId = String.valueOf(c.get("source_app_id"));
            AppOut app = apps.getApp(appId).orElseThrow(() -> new IllegalStateException("La app de origen ya no existe."));
            if (!access.canSee(u, app)) throw new IllegalStateException("No tienes acceso a la app de origen «" + app.name() + "».");
            List<String> notes = new ArrayList<>();
            if (reloadSource) {
                if (!(u.has(Permissions.DATA_RELOAD) && access.canWrite(u, app)))
                    throw new IllegalStateException("Recargar «" + app.name() + "» requiere el permiso «Cargar datos» y poder modificar la app.");
                Map<String, Object> r = automation.runNow(appId, u, "capsule");
                notes.add("App de origen recargada (" + r.get("status") + ").");
            }
            Map<String, Object> t = tableOf(appId, String.valueOf(c.get("source_table")));
            Built b = build(appId, String.valueOf(t.get("id")));
            int v = repo.saveVersion(id, b.df, b.schema, message == null || message.isBlank() ? "Actualizada (" + trigger + ")" : message, u);
            int pushed = propagate ? propagate(id, b.df) : 0;
            if (pushed > 0) notes.add("Datos nuevos en " + pushed + " tabla(s) que la usan.");
            events.publishEvent(new AutomationEvents.CapsuleRefreshed(id, name, "ok", String.join(" ", notes), v, b.df.rowCount(), trigger));
            Map<String, Object> out = detail(u, id);
            out.put("refreshed_version", v);
            out.put("propagated", pushed);
            out.put("notes", notes);
            return out;
        } catch (RuntimeException e) {
            String msg = e instanceof ResponseStatusException r ? r.getReason() : e.getMessage();
            repo.markFailed(id, msg);
            notifications.addEvent("capsule_fail", "No se pudo actualizar la cápsula «" + name + "»", msg, null, id, null, c.get("owner_id") == null ? null : String.valueOf(c.get("owner_id")));
            events.publishEvent(new AutomationEvents.CapsuleRefreshed(id, name, "error", msg, ((Number) c.get("current_version")).intValue(), ((Number) c.get("rows")).intValue(), trigger));
            if (e instanceof ResponseStatusException r) throw r;
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, msg);
        }
    }

    /** Versión nueva desde un archivo (cápsulas que vienen de un archivo, o para reemplazar los datos a mano). */
    public Map<String, Object> uploadVersion(UserRecord u, String id, byte[] bytes, String filename, boolean propagate, String message) {
        Map<String, Object> c = require(u, id, CapsuleRepository.EDIT);
        DataFrame df = readFile(bytes, filename);
        int v = repo.saveVersion(id, df, schema(df, null), message == null || message.isBlank() ? "Archivo «" + filename + "»" : message, u);
        if ("upload".equals(c.get("source_kind"))) repo.setSource(id, null, filename);
        int pushed = propagate ? propagate(id, df) : 0;
        events.publishEvent(new AutomationEvents.CapsuleRefreshed(id, String.valueOf(c.get("name")), "ok", "Archivo " + filename, v, df.rowCount(), "upload"));
        Map<String, Object> out = detail(u, id);
        out.put("refreshed_version", v);
        out.put("propagated", pushed);
        return out;
    }

    public Map<String, Object> restore(UserRecord u, String id, int version, boolean propagate) {
        require(u, id, CapsuleRepository.EDIT);
        int v;
        try { v = repo.restore(id, version, u); }
        catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.NOT_FOUND, e.getMessage()); }
        int pushed = propagate ? propagate(id, repo.data(repo.get(id).orElseThrow(), v, 0)) : 0;
        Map<String, Object> out = detail(u, id);
        out.put("refreshed_version", v);
        out.put("propagated", pushed);
        return out;
    }

    /** Copia los datos a las tablas de las apps que se alimentan de la cápsula. Devuelve cuántas tablas. */
    private int propagate(String id, DataFrame df) {
        int n = 0;
        List<ColumnProfile> profiles = profiles(df);
        String capName = repo.get(id).map(c -> String.valueOf(c.get("name"))).orElse("");
        for (Map<String, Object> us : repo.usages(id)) {
            String app = String.valueOf(us.get("app_id")), table = String.valueOf(us.get("table_id"));
            List<String> before = columnsOf(table);
            calcFields.list(table).forEach(d -> before.remove(d.name()));
            store.save(app, table, df);
            tables.replaceColumns(table, profiles);
            syncScript(app, String.valueOf(us.get("table_name")), before, df.columns(), capName);
            n++;
        }
        return n;
    }

    /* ================================ usar en una app ================================ */

    /**
     * Carga la cápsula en una app como tabla (la reemplaza si ya existe con ese nombre) y la deja «alimentada» por la
     * cápsula: cada recarga de la app trae su versión más reciente. El permiso sobre la app lo valida el interceptor.
     */
    public Map<String, Object> loadInto(UserRecord u, String appId, String id, String tableName) {
        return loadInto(u, appId, id, tableName, true);
    }

    /**
     * Carga varias cápsulas en la app de una vez (selector «Cargar cápsulas» de Carga de datos): cada una queda como tabla
     * alimentada por su cápsula y el script recibe UNA versión nueva con todos los bloques. Una que falla (sin acceso, ya no
     * existe) no impide cargar las demás: va en {@code errors}. {@code items}: [{id (o nombre), table_name?}].
     */
    public Map<String, Object> loadManyInto(UserRecord u, String appId, List<Map<String, Object>> items) {
        List<Map<String, Object>> loaded = new ArrayList<>(), errors = new ArrayList<>();
        List<Blk> blocks = new ArrayList<>();
        java.util.Set<String> taken = new java.util.HashSet<>();
        for (Map<String, Object> it : items) {
            String ref = str(it.get("id")), want = str(it.get("table_name"));
            try {
                Map<String, Object> cap = requireRef(u, ref, CapsuleRepository.VIEW);
                String name = want.isBlank() ? String.valueOf(cap.get("name")) : want.trim();
                if (!taken.add(name.toLowerCase(java.util.Locale.ROOT)))
                    throw new IllegalArgumentException("Dos cápsulas se llamarían «" + name + "»: cambia el nombre de una de las tablas.");
                Map<String, Object> r = loadInto(u, appId, String.valueOf(cap.get("id")), name, false);
                @SuppressWarnings("unchecked") Map<String, Object> t = (Map<String, Object>) r.get("table");
                blocks.add(new Blk(name, String.valueOf(cap.get("name")), columnsOf(String.valueOf(t.get("id")))));
                loaded.add(r);
            } catch (ResponseStatusException e) {
                errors.add(Map.of("capsule", ref, "message", e.getReason() == null ? "No se pudo cargar." : e.getReason()));
            } catch (RuntimeException e) {
                errors.add(Map.of("capsule", ref, "message", String.valueOf(e.getMessage())));
            }
        }
        String note = blocks.isEmpty() ? null : addToScript(u, appId, blocks);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("loaded", loaded);
        out.put("errors", errors);
        if (note != null) out.put("script_note", note);
        out.put("message", loaded.size() + (loaded.size() == 1 ? " cápsula cargada" : " cápsulas cargadas") + " como tabla" + (loaded.size() == 1 ? "" : "s")
                + (errors.isEmpty() ? "." : "; " + errors.size() + " no se pudo cargar.") + (note == null ? "" : " " + note));
        return out;
    }

    private List<String> columnsOf(String tableId) {
        List<String> cols = new ArrayList<>();
        for (Map<String, Object> c : tables.listColumns(tableId)) cols.add(String.valueOf(c.get("name")));
        return cols;
    }

    private Map<String, Object> loadInto(UserRecord u, String appId, String id, String tableName, boolean writeScript) {
        Map<String, Object> c = require(u, id, CapsuleRepository.VIEW);
        String name = tableName == null || tableName.isBlank() ? String.valueOf(c.get("name")) : tableName.trim();
        DataFrame df = repo.data(c, 0, 0);
        boolean replaced = false;
        for (Map<String, Object> t : tables.listTables(appId)) {
            if (name.equalsIgnoreCase(String.valueOf(t.get("name")))) {
                tables.deleteTable(String.valueOf(t.get("id")));
                store.delete(appId, String.valueOf(t.get("id")));
                connections.deleteTableSource(String.valueOf(t.get("id")));
                replaced = true;
            }
        }
        Map<String, Object> row = tables.createTable(appId, name, "capsule:" + c.get("name"), profiles(df));
        String tableId = String.valueOf(row.get("id"));
        try { store.save(appId, tableId, df); }
        catch (RuntimeException e) { tables.deleteTable(tableId); throw e; }
        connections.saveTableSource(tableId, appId, id, String.valueOf(c.get("name")), "capsule", Map.of("version", "latest"));
        String scriptNote = writeScript ? addToScript(u, appId, List.of(new Blk(name, String.valueOf(c.get("name")), df.columns()))) : null;
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        if (scriptNote != null) out.put("script_note", scriptNote);
        out.put("table", Map.of("id", tableId, "name", name, "rows", df.rowCount(), "fields", df.columns().size(), "columns", df.columns()));
        out.put("capsule", c.get("name"));
        out.put("replaced", replaced);
        out.put("version", c.get("current_version"));
        out.put("message", "Tabla «" + name + "» " + (replaced ? "reemplazada" : "creada") + " desde la cápsula «" + c.get("name") + "» v"
                + c.get("current_version") + " (" + df.rowCount() + " filas). Cada recarga de la app traerá su versión más reciente."
                + (scriptNote == null ? "" : " " + scriptNote));
        return out;
    }

    @org.springframework.beans.factory.annotation.Autowired
    private org.springframework.jdbc.core.JdbcTemplate jdbc;
    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.ScriptVersionRepository versions;

    /**
     * Si la app ya tiene un script SQL guardado, le añade el bloque de la tabla de la cápsula en su propia pestaña (con los
     * campos explícitos), como cualquier otra carga: así la próxima carga la trae y no la retira por no estar en el script.
     * Devuelve qué se hizo, o null si no hacía falta (script auto-generado o la tabla ya tiene bloque).
     */
    private record Blk(String table, String capsule, List<String> columns) {}

    private String addToScript(UserRecord u, String appId, List<Blk> blocks) {
        try {
            List<Map<String, Object>> rows = jdbc.queryForList("SELECT text FROM scripts WHERE app_id = ?", appId);
            if (rows.isEmpty()) return null;
            String text = String.valueOf(rows.get(0).get("text"));
            if (!io.datasense.engine.connect.ScriptSql.isSql(text))
                return "El script de la app está en la sintaxis anterior y no se pudo añadir el bloque: conviértelo a SQL en Carga de datos y añade la cápsula, "
                        + "o la próxima carga retirará la tabla por no estar en el script.";
            String next = text;
            List<String> added = new ArrayList<>();
            for (Blk b : blocks) {
                if (io.datasense.engine.connect.ScriptSqlEdit.hasBlock(next, b.table())) continue;
                List<String> cols = new ArrayList<>();
                for (String col : b.columns()) cols.add(io.datasense.engine.connect.ScriptSqlEdit.ident(col));
                String stmt = "CREATE TABLE " + io.datasense.engine.connect.ScriptSqlEdit.ident(b.table()) + " AS\nSELECT\n    "
                        + (cols.isEmpty() ? "*" : String.join(",\n    ", cols)) + "\nFROM read_file('capsule://" + b.capsule().replace("'", "''") + "');";
                next = io.datasense.engine.connect.ScriptSqlEdit.appendTab(next, b.table(), stmt);
                added.add(b.table());
            }
            if (added.isEmpty()) return null;
            jdbc.update("UPDATE scripts SET text = ?, updated_at = ? WHERE app_id = ?", next, io.datasense.repo.Ids.now(), appId);
            String msg = blocks.size() == 1 ? "Cápsula «" + blocks.get(0).capsule() + "» cargada como " + added.get(0) : "Cápsulas cargadas: " + String.join(", ", added);
            var v = versions.record(appId, next, msg, u == null ? null : u.id(), u == null ? null : u.name(), text);
            return (added.size() == 1 ? "Bloque de " + added.get(0) + " añadido al script en su pestaña" : "Bloques añadidos al script, uno por pestaña: " + String.join(", ", added))
                    + " (v" + v.version() + ").";
        } catch (RuntimeException e) {
            return "La tabla se cargó, pero no se pudo añadir su bloque al script (" + e.getMessage() + "): añádelo en Carga de datos.";
        }
    }

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.CalculatedFieldRepository calcFields;

    /**
     * Cuando cambian las columnas de la cápsula, el bloque de su tabla en el script de cada app que la usa se pone al día
     * (lista de campos que escribió el sistema) o se respeta (SELECT personalizado). Nunca interrumpe la actualización.
     */
    private void syncScript(String appId, String table, List<String> before, List<String> after, String capsule) {
        try {
            List<Map<String, Object>> rows = jdbc.queryForList("SELECT text FROM scripts WHERE app_id = ?", appId);
            if (rows.isEmpty()) return;
            String text = String.valueOf(rows.get(0).get("text"));
            var r = io.datasense.engine.connect.ScriptColumns.sync(text, table, before, after);
            if (!r.changed()) return;
            jdbc.update("UPDATE scripts SET text = ?, updated_at = ? WHERE app_id = ?", r.text(), io.datasense.repo.Ids.now(), appId);
            versions.record(appId, r.text(), "Cápsula «" + capsule + "» actualizada: " + String.join(" ", r.notes()), null, null, text);
        } catch (RuntimeException ignored) { /* el script se queda como estaba */ }
    }

    /* ================================ gestionar ================================ */

    @SuppressWarnings("unchecked")
    public Map<String, Object> update(UserRecord u, String id, Map<String, Object> body) {
        Map<String, Object> c = require(u, id, CapsuleRepository.EDIT);
        boolean manage = Boolean.TRUE.equals(c.get("can_manage"));
        String name = body.containsKey("name") ? str(body.get("name")).trim() : null;
        String visibility = body.containsKey("visibility") ? str(body.get("visibility")) : null;
        if ((name != null && !name.equals(c.get("name")) || visibility != null) && !manage)
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Solo el dueño (o un administrador) puede renombrarla o cambiar su visibilidad.");
        if (name != null) name = validName(name, id);
        if (visibility != null && !Set.of("private", "org").contains(visibility))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Visibilidad inválida: usa private u org.");
        String tags = body.get("tags") instanceof List<?> l ? joinTags((List<String>) l) : body.containsKey("tags") ? str(body.get("tags")) : null;
        String color = body.containsKey("color") ? str(body.get("color")) : null;
        if (color != null && !color.isBlank() && !color.matches("#[0-9a-fA-F]{6}"))
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El color debe ser hexadecimal, por ejemplo #22d3ee.");
        repo.update(id, name, body.containsKey("description") ? str(body.get("description")) : null, tags, color, visibility);
        return detail(u, id);
    }

    /** Reemplaza las personas con acceso: [{user_id, access: view|edit}] y, opcionalmente, la visibilidad. */
    @SuppressWarnings("unchecked")
    public Map<String, Object> share(UserRecord u, String id, List<Map<String, Object>> people, String visibility) {
        Map<String, Object> c = require(u, id, CapsuleRepository.MANAGE);
        Map<String, String> acc = new LinkedHashMap<>();
        for (Map<String, Object> p : people == null ? List.<Map<String, Object>>of() : people) {
            String uid = str(p.get("user_id"));
            String a = str(p.getOrDefault("access", "view"));
            if (!Set.of("view", "edit").contains(a)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Acceso inválido: usa view o edit.");
            if (uid.equals(c.get("owner_id"))) continue;
            UserRecord t = users.get(uid).orElseThrow(() -> new ResponseStatusException(HttpStatus.BAD_REQUEST, "Usuario no encontrado: " + uid));
            if (!t.active() || !t.has(Permissions.CAPSULES_VIEW))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, t.name() + " no puede ver cápsulas (rol o permiso).");
            if ("edit".equals(a) && !t.has(Permissions.CAPSULES_CREATE))
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, t.name() + " solo puede recibir acceso de lectura: su rol no crea ni actualiza cápsulas.");
            acc.put(uid, a);
        }
        Set<String> before = new HashSet<>();
        for (Map<String, Object> s : repo.sharedWith(id)) before.add(String.valueOf(s.get("user_id")));
        repo.setShares(id, acc, u.id());
        if (visibility != null) {
            if (!Set.of("private", "org").contains(visibility)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Visibilidad inválida: usa private u org.");
            repo.update(id, null, null, null, null, visibility);
        }
        for (var e : acc.entrySet()) {
            if (before.contains(e.getKey())) continue;
            notifications.addEvent("capsule", u.name() + " compartió contigo la cápsula «" + c.get("name") + "»",
                    "edit".equals(e.getValue()) ? "Puedes verla, usarla en tus apps y actualizarla." : "Puedes verla y usarla en tus apps.",
                    null, id, e.getValue(), e.getKey());
        }
        return detail(u, id);
    }

    /** Personas a las que se les puede compartir: activas, con permiso para ver cápsulas, distintas del dueño. */
    public List<Map<String, Object>> shareTargets(UserRecord u, String id) {
        Map<String, Object> c = require(u, id, CapsuleRepository.MANAGE);
        return users.list().stream().filter(x -> x.active() && !x.id().equals(c.get("owner_id")) && x.has(Permissions.CAPSULES_VIEW))
                .map(x -> {
                    Map<String, Object> m = person(x, null, null);
                    m.remove("access"); m.remove("via");
                    m.put("can_edit", x.has(Permissions.CAPSULES_CREATE));
                    m.put("is_admin", x.isAdmin());
                    return m;
                }).toList();
    }

    public Map<String, Object> certify(UserRecord u, String id, boolean on) {
        require(u, id, CapsuleRepository.MANAGE);
        if (!u.has(Permissions.BUSINESS_CERTIFY))
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Certificar requiere el permiso «Certificar métricas».");
        repo.certify(id, on, u.name());
        return detail(u, id);
    }

    public Map<String, Object> delete(UserRecord u, String id) {
        Map<String, Object> c = require(u, id, CapsuleRepository.MANAGE);
        int used = repo.usages(id).size();
        repo.delete(id);
        return Map.of("ok", true, "message", "Cápsula «" + c.get("name") + "» eliminada." + (used > 0
                ? " Las " + used + " tabla(s) que la usaban conservan sus datos, pero ya no se actualizan desde ella." : ""));
    }

    /* ================================ helpers ================================ */

    private record Built(DataFrame df, List<Map<String, Object>> schema) {}

    /** Datos de la tabla tal como se ven en la app: renombres, columnas ocultas fuera y tipo forzado. */
    private Built build(String appId, String tableId) {
        DataFrame raw = store.load(appId, tableId);
        FieldOverrides.Effective eff = FieldOverrides.apply(raw, overrides.list(appId, tableId));
        List<String> cols = new ArrayList<>(eff.names());
        List<List<String>> rows = new ArrayList<>(raw.rowCount());
        for (List<String> r : raw.rows()) {
            List<String> row = new ArrayList<>(eff.size());
            for (int i = 0; i < eff.size(); i++) { int s = eff.sourceIndexAt(i); row.add(s < r.size() ? r.get(s) : null); }
            rows.add(row);
        }
        DataFrame df = new DataFrame(cols, rows);
        List<String> types = new ArrayList<>();
        for (int i = 0; i < eff.size(); i++) types.add(eff.typeAt(i));
        return new Built(df, schema(df, types));
    }

    /**
     * Perfil de cada columna: tipo, distintos, vacíos, muestra, valores más frecuentes y mínimo/máximo. Es lo que
     * pintan las tarjetas («ADN» de columnas) y el detalle.
     */
    static List<Map<String, Object>> schema(DataFrame df, List<String> forced) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (int c = 0; c < df.columns().size(); c++) {
            List<String> vals = df.columnValues(c);
            ColumnProfile p = Profiler.profile(df.columns().get(c), vals);
            String type = forced != null && c < forced.size() && forced.get(c) != null ? forced.get(c) : p.type();
            Map<String, Integer> freq = new HashMap<>();
            String min = null, max = null;
            double nmin = Double.POSITIVE_INFINITY, nmax = Double.NEGATIVE_INFINITY, sum = 0;
            int nums = 0;
            for (String v : vals) {
                if (v == null || v.isBlank()) continue;
                freq.merge(v, 1, Integer::sum);
                if ("number".equals(type)) {
                    try { double d = Double.parseDouble(v.replace(",", ".")); nmin = Math.min(nmin, d); nmax = Math.max(nmax, d); sum += d; nums++; }
                    catch (NumberFormatException ignored) { /* valor no numérico en columna numérica */ }
                } else {
                    if (min == null || v.compareTo(min) < 0) min = v;
                    if (max == null || v.compareTo(max) > 0) max = v;
                }
            }
            List<Map<String, Object>> top = freq.entrySet().stream()
                    .sorted((a, b) -> b.getValue() - a.getValue()).limit(5)
                    .map(e -> Map.<String, Object>of("value", e.getKey(), "count", e.getValue())).toList();
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", p.name());
            m.put("type", type);
            m.put("distinct", p.distinct_count());
            m.put("nulls", p.null_count());
            m.put("total", p.total_count());
            m.put("top", top);
            if (nums > 0) { m.put("min", round(nmin)); m.put("max", round(nmax)); m.put("avg", round(sum / nums)); }
            else if (min != null) { m.put("min", min); m.put("max", max); }
            out.add(m);
        }
        return out;
    }

    private static double round(double d) { return Math.round(d * 10000) / 10000.0; }

    private static List<ColumnProfile> profiles(DataFrame df) {
        List<ColumnProfile> out = new ArrayList<>();
        for (int c = 0; c < df.columns().size(); c++) out.add(Profiler.profile(df.columns().get(c), df.columnValues(c)));
        return out;
    }

    private AppOut visibleApp(UserRecord u, String appId) {
        AppOut app = apps.getApp(str(appId)).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        if (!access.canSee(u, app)) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId);
        return app;
    }

    private Map<String, Object> tableOf(String appId, String table) {
        String t = str(table);
        return tables.listTables(appId).stream()
                .filter(r -> t.equals(r.get("id")) || t.equalsIgnoreCase(String.valueOf(r.get("name"))))
                .findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.BAD_REQUEST,
                        t.isBlank() ? "Elige la tabla de la app." : "La tabla «" + t + "» no existe en la app."));
    }

    private String validName(String name, String exceptId) {
        String n = str(name).trim().replaceAll("\\s+", " ");
        if (!NAME.matcher(n).matches())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Nombre inválido: de 2 a 80 caracteres; letras, números, espacios y . _ - ( ).");
        if (repo.nameTaken(n, exceptId)) throw new ResponseStatusException(HttpStatus.CONFLICT, "Ya existe una cápsula llamada «" + n + "».");
        return n;
    }

    private static DataFrame readFile(byte[] bytes, String filename) {
        try {
            DataFrame df = TableReader.read(bytes, filename == null ? "archivo.csv" : filename);
            if (df.columns().isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El archivo no tiene columnas.");
            return df;
        } catch (ResponseStatusException e) {
            throw e;
        } catch (Exception e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo leer el archivo: " + e.getMessage());
        }
    }

    private static String joinTags(List<String> tags) {
        if (tags == null) return "";
        return String.join(",", tags.stream().map(t -> t.trim().replace(",", " ")).filter(t -> !t.isEmpty()).distinct().limit(8).toList());
    }

    private static String stripExt(String f) { return f == null ? "" : f.contains(".") ? f.substring(0, f.lastIndexOf('.')) : f; }

    private static ResponseStatusException notFound(String id) { return new ResponseStatusException(HttpStatus.NOT_FOUND, "Cápsula no encontrada: " + id); }

    static String str(Object o) { return o == null ? "" : String.valueOf(o); }
}
