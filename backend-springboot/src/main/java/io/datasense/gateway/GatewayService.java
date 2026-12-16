package io.datasense.gateway;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.datasense.engine.DataFrame;
import io.datasense.gateway.GatewayRepository.Gateway;
import io.datasense.repo.Ids;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/**
 * Corazón del gateway de datos. El agente del cliente se conecta SIEMPRE hacia PROTHEO (HTTPS, sin abrir puertos en su
 * red) y pregunta por trabajo con long-polling ({@code POST /gateway-agent/poll}). Cuando PROTHEO necesita algo de la
 * base de datos del cliente (probar, explorar, previsualizar, cargar), deja un trabajo en la cola del gateway y espera
 * los resultados, que el agente devuelve por lotes ({@code POST /gateway-agent/jobs/{id}/chunk}).
 *
 * <p>Protecciones: máximo de trabajos simultáneos por gateway, tope de filas, tiempo máximo de espera por lote y por
 * trabajo, contrapresión (cola acotada de lotes) y un único reintento si el agente no recogió el trabajo. La
 * contraseña de la base de datos viaja cifrada con la clave pública del gateway y nunca se escribe en los registros.</p>
 */
@Service
public class GatewayService {

    /** Error legible (en español) de una operación contra un gateway. */
    public static class GatewayException extends RuntimeException {
        public GatewayException(String message) { super(message); }
    }

    /** Filas de una consulta ejecutada en el gateway. */
    public record Rows(List<String> columns, List<List<String>> rows, boolean truncated) {
        public DataFrame toFrame() { return new DataFrame(columns, rows); }
    }

    /** Cuánto hace que el gateway no da señal para considerarlo desconectado (el agente pregunta cada ~20 s). */
    static final long ONLINE_MS = 60_000;
    private static final long POLL_WAIT_MS = 20_000;
    private static final long PICKUP_MS = 20_000;
    private static final long ACK_MS = 10_000;

    private final GatewayRepository repo;
    private final ObjectMapper mapper = new ObjectMapper();
    private final int maxConcurrent;
    private final long jobTimeoutMs;
    private final long bigTimeoutMs;
    private final long idleTimeoutMs;
    private final Map<String, State> states = new ConcurrentHashMap<>();
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();

    public GatewayService(GatewayRepository repo,
                          @Value("${datasense.gateway.max-concurrent:2}") int maxConcurrent,
                          @Value("${datasense.gateway.job-timeout-seconds:900}") long jobTimeoutSeconds,
                          @Value("${datasense.gateway.big-timeout-seconds:14400}") long bigTimeoutSeconds,
                          @Value("${datasense.gateway.idle-timeout-seconds:120}") long idleTimeoutSeconds) {
        this.repo = repo;
        this.maxConcurrent = Math.max(1, maxConcurrent);
        this.jobTimeoutMs = Math.max(30, jobTimeoutSeconds) * 1000;
        this.bigTimeoutMs = Math.max(jobTimeoutSeconds, bigTimeoutSeconds) * 1000;
        this.idleTimeoutMs = Math.max(10, idleTimeoutSeconds) * 1000;
    }

    /* ------------------------------------------------------------------ estado en memoria */

    private static final class State {
        volatile long lastSeen;
        volatile long persistedAt;
        volatile String publicKey;
        final LinkedBlockingQueue<Job> pending = new LinkedBlockingQueue<>();
        final Semaphore slots;
        State(int n) { slots = new Semaphore(n, true); }
    }

    private static final class Job {
        final String id = Ids.newId();
        final String gatewayId;
        final String op;
        final Map<String, Object> payload;
        final BlockingQueue<Map<String, Object>> results = new ArrayBlockingQueue<>(8);
        volatile boolean cancelled;
        volatile boolean picked;
        /** El agente confirmó que recibió el trabajo (primer lote o «ack»). */
        volatile boolean acked;
        volatile long pickedAt;
        Job(String gatewayId, String op, Map<String, Object> payload) {
            this.gatewayId = gatewayId;
            this.op = op;
            this.payload = payload;
        }
    }

    private State state(String id) { return states.computeIfAbsent(id, k -> new State(maxConcurrent)); }

    public boolean online(String id) {
        State s = states.get(id);
        return s != null && System.currentTimeMillis() - s.lastSeen < ONLINE_MS;
    }

    /** Última señal en memoria (epoch ms) o 0. */
    public long lastSeenMs(String id) {
        State s = states.get(id);
        return s == null ? 0 : s.lastSeen;
    }

    /** Quita el estado en memoria de un gateway revocado o eliminado y cancela lo que tenga en curso. */
    public void forget(String id) {
        State s = states.remove(id);
        if (s != null) for (Job j : s.pending) j.cancelled = true;
        jobs.values().stream().filter(j -> j.gatewayId.equals(id)).forEach(j -> j.cancelled = true);
    }

    /* ------------------------------------------------------------------ lado del agente */

    /** Autentica el token del agente. Vacío si no existe o fue revocado. */
    public java.util.Optional<Gateway> authenticate(String token) {
        if (token == null || !token.startsWith(GatewayRepository.TOKEN_PREFIX)) return java.util.Optional.empty();
        return repo.byToken(token).filter(g -> !g.revoked());
    }

    /** Señal de vida; guarda la clave pública del agente y, como mucho cada 30 s, la última señal en la base. */
    public void heartbeat(Gateway g, Map<String, Object> hello) {
        State s = state(g.id());
        long now = System.currentTimeMillis();
        s.lastSeen = now;
        String pub = hello == null ? null : str(hello.get("publicKey"));
        if (pub != null && pub.isBlank()) pub = null;
        boolean changedKey = pub != null && !pub.equals(s.publicKey);
        if (changedKey) s.publicKey = pub;
        if (changedKey || now - s.persistedAt > 30_000) {
            s.persistedAt = now;
            repo.touch(g.id(), hello == null ? null : cut(str(hello.get("version")), 40),
                    hello == null ? null : cut(str(hello.get("host")), 200), changedKey ? pub : null, Ids.now());
        }
    }

    /** Espera hasta POLL_WAIT_MS un trabajo para el gateway. {@code null} si no hay. */
    public Map<String, Object> poll(Gateway g, Map<String, Object> hello) throws InterruptedException {
        heartbeat(g, hello);
        State s = state(g.id());
        long until = System.currentTimeMillis() + POLL_WAIT_MS;
        while (true) {
            long left = until - System.currentTimeMillis();
            if (left <= 0) return null;
            Job j = s.pending.poll(left, TimeUnit.MILLISECONDS);
            if (j == null) return null;
            if (j.cancelled) continue;
            j.pickedAt = System.currentTimeMillis();
            j.picked = true;
            s.lastSeen = System.currentTimeMillis();
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("id", j.id);
            out.put("op", j.op);
            out.put("payload", j.payload);
            return out;
        }
    }

    /** Recibe un lote del agente. Devuelve {@code false} si el trabajo ya no interesa (cancelado o vencido). */
    public boolean accept(Gateway g, String jobId, Map<String, Object> chunk) throws InterruptedException {
        state(g.id()).lastSeen = System.currentTimeMillis();
        Job j = jobs.get(jobId);
        if (j == null || !j.gatewayId.equals(g.id()) || j.cancelled) return false;
        j.acked = true;
        if ("ack".equals(chunk.get("type"))) return true; // solo confirma la recepción; no es un resultado
        // Contrapresión: si PROTHEO va más lento que el agente, el POST espera y el agente se detiene.
        return j.results.offer(chunk, 30, TimeUnit.SECONDS) && !j.cancelled;
    }

    /* ------------------------------------------------------------------ lado de PROTHEO */

    /** Trabajo abierto: lee lotes hasta {@code done}/{@code error}. Cierra siempre (libera el cupo del gateway). */
    public final class Stream implements AutoCloseable {
        private final Job job;
        private final State st;
        private final long deadline;
        private final long timeoutMs;
        private volatile long lastActivity = System.currentTimeMillis();
        private boolean closed;

        private Stream(Job job, State st, long timeoutMs) {
            this.job = job;
            this.st = st;
            this.timeoutMs = timeoutMs;
            this.deadline = System.currentTimeMillis() + timeoutMs;
        }

        /** Siguiente lote; lanza {@link GatewayException} si el agente reporta un error o deja de responder. */
        Map<String, Object> next() {
            try {
                long since = lastActivity;
                Map<String, Object> c;
                while ((c = job.results.poll(500, TimeUnit.MILLISECONDS)) == null) {
                    long now = System.currentTimeMillis();
                    if (now >= deadline)
                        throw new GatewayException("El gateway superó el tiempo máximo del trabajo (" + (timeoutMs / 60_000) + " min). Trae menos filas o filtra la consulta.");
                    if (job.cancelled && !closed) throw new GatewayException("El gateway fue revocado o eliminado durante la operación.");
                    if (!job.picked && now - since >= PICKUP_MS) throw new Retry();
                    // Un agente reiniciado puede dejar una petición de long-polling colgada en el servidor que se «lleva» el
                    // trabajo y nunca lo entrega: sin confirmación en ACK_MS se reencola (el agente confirma al recibirlo).
                    if (job.picked && !job.acked && now - job.pickedAt >= ACK_MS) throw new Retry();
                    if (job.picked && now - Math.max(since, job.pickedAt) >= idleTimeoutMs)
                        throw new GatewayException("El gateway dejó de responder en mitad del trabajo (sin datos en " + (idleTimeoutMs / 1000)
                                + " s). Revisa que siga en ejecución en el servidor del cliente y que la base de datos responda.");
                }
                lastActivity = System.currentTimeMillis();
                if ("error".equals(c.get("type"))) throw new GatewayException(cleanMessage(str(c.get("message"))));
                return c;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new GatewayException("La operación con el gateway fue interrumpida.");
            }
        }

        @Override
        public void close() {
            if (closed) return;
            closed = true;
            job.cancelled = true;
            st.pending.remove(job);
            jobs.remove(job.id);
            st.slots.release();
        }
    }

    /** El agente no recogió el trabajo a tiempo (se reintenta una vez). */
    private static final class Retry extends RuntimeException {
        Retry() { super(null, null, false, false); }
    }

    private Stream open(Gateway g, String op, Map<String, Object> payload) {
        return open(g, op, payload, jobTimeoutMs);
    }

    private Stream open(Gateway g, String op, Map<String, Object> payload, long timeoutMs) {
        if (g.revoked()) throw new GatewayException("El gateway «" + g.name() + "» fue revocado. Crea uno nuevo o regenera su token.");
        if (!online(g.id())) throw new GatewayException(offlineMessage(g));
        State st = state(g.id());
        try {
            if (!st.slots.tryAcquire(30, TimeUnit.SECONDS))
                throw new GatewayException("El gateway «" + g.name() + "» está ocupado con otras cargas (máximo " + maxConcurrent + " a la vez). Inténtalo en unos minutos.");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new GatewayException("La operación con el gateway fue interrumpida.");
        }
        Job job = new Job(g.id(), op, payload);
        jobs.put(job.id, job);
        st.pending.add(job);
        return new Stream(job, st, timeoutMs);
    }

    private String offlineMessage(Gateway g) {
        String last = g.lastSeenAt();
        return "El gateway «" + g.name() + "» está desconectado" + (last == null ? " (nunca se ha conectado)" : " (última señal: " + last + ")")
                + ". Comprueba que el servicio del gateway esté en ejecución en el servidor del cliente y que pueda salir a internet por HTTPS hacia PROTHEO.";
    }

    private Gateway requireGateway(String gatewayId) {
        return repo.get(gatewayId).orElseThrow(() ->
                new GatewayException("El gateway de esta conexión ya no existe. Edita la conexión y elige otro gateway."));
    }

    /** Arma la carga útil de un trabajo; la contraseña va cifrada con la clave pública del gateway. */
    private Map<String, Object> payload(Gateway g, Map<String, Object> config, Map<String, Object> extra) {
        Map<String, Object> conn = new LinkedHashMap<>();
        for (String k : List.of("host", "port", "instance", "database", "authType", "domain", "username", "encrypt", "trustServerCertificate"))
            if (config.get(k) != null && !String.valueOf(config.get(k)).isBlank()) conn.put(k, config.get(k));
        if (!conn.containsKey("username") && config.get("user") != null) conn.put("username", config.get("user"));
        String password = str(config.get("password"));
        if (!password.isBlank()) {
            State st = states.get(g.id());
            String pub = st != null && st.publicKey != null ? st.publicKey : g.publicKey();
            if (pub == null || pub.isBlank())
                throw new GatewayException("El gateway «" + g.name() + "» aún no registró su clave de cifrado. Espera a que se conecte y vuelve a intentarlo.");
            try {
                conn.put("secret", GatewayCrypto.seal(pub, mapper.writeValueAsString(Map.of("password", password))));
            } catch (Exception e) {
                throw new GatewayException("No se pudo cifrar la contraseña para el gateway: " + e.getClass().getSimpleName());
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("driver", "sqlserver");
        out.put("conn", conn);
        if (extra != null) out.putAll(extra);
        return out;
    }

    /** Ejecuta una operación puntual (test, browse, ping) y devuelve el {@code data} del resultado. */
    public Map<String, Object> call(String gatewayId, String op, Map<String, Object> config, Map<String, Object> extra) {
        Gateway g = requireGateway(gatewayId);
        for (int attempt = 1; ; attempt++) {
            try (Stream s = open(g, op, payload(g, config == null ? Map.of() : config, extra))) {
                while (true) {
                    Map<String, Object> c = s.next();
                    if ("result".equals(c.get("type"))) {
                        Object d = c.get("data");
                        @SuppressWarnings("unchecked") Map<String, Object> m = d instanceof Map<?, ?> ? (Map<String, Object>) d : Map.of();
                        return m;
                    }
                    if ("done".equals(c.get("type"))) return Map.of();
                }
            } catch (Retry r) {
                if (attempt >= 2) throw new GatewayException(notPicked(g));
            }
        }
    }

    /** Ejecuta una consulta de solo lectura y junta las filas (hasta {@code maxRows}; 0 = sin tope extra). */
    public Rows query(String gatewayId, Map<String, Object> config, String sql, long maxRows) {
        Gateway g = requireGateway(gatewayId);
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("sql", sql);
        extra.put("maxRows", maxRows);
        for (int attempt = 1; ; attempt++) {
            try (Stream s = open(g, "query", payload(g, config == null ? Map.of() : config, extra))) {
                List<String> cols = List.of();
                List<List<String>> rows = new ArrayList<>();
                boolean truncated = false;
                while (true) {
                    Map<String, Object> c = s.next();
                    String type = str(c.get("type"));
                    if ("columns".equals(type)) {
                        cols = strings(c.get("columns"));
                    } else if ("rows".equals(type) && c.get("rows") instanceof List<?> batch) {
                        for (Object r : batch) {
                            List<String> row = new ArrayList<>(cols.size());
                            if (r instanceof List<?> rl) for (Object v : rl) row.add(v == null ? null : String.valueOf(v));
                            rows.add(row);
                            if (maxRows > 0 && rows.size() >= maxRows) { truncated = true; break; }
                        }
                        if (truncated) break; // el cierre cancela el trabajo y el agente deja de leer
                    } else if ("done".equals(type)) {
                        truncated = Boolean.TRUE.equals(c.get("truncated"));
                        break;
                    }
                }
                return new Rows(cols, rows, truncated);
            } catch (Retry r) {
                if (attempt >= 2) throw new GatewayException(notPicked(g));
            }
        }
    }

    /**
     * Big data: ejecuta la consulta en el gateway y entrega las filas lote a lote a {@code sink} sin juntarlas en
     * memoria. Usa el tiempo máximo de big data y el tope de filas big data del agente; si el agente corta por su tope,
     * falla con un mensaje claro en vez de dejar la tabla incompleta. Devuelve el total de filas.
     */
    public long stream(String gatewayId, Map<String, Object> config, String sql, io.datasense.engine.connect.RowSink sink) throws Exception {
        Gateway g = requireGateway(gatewayId);
        Map<String, Object> extra = new LinkedHashMap<>();
        extra.put("sql", sql);
        extra.put("maxRows", 0);
        extra.put("big", true);
        for (int attempt = 1; ; attempt++) {
            long total = 0;
            boolean started = false;
            try (Stream s = open(g, "query", payload(g, config == null ? Map.of() : config, extra), bigTimeoutMs)) {
                while (true) {
                    Map<String, Object> c = s.next();
                    String type = str(c.get("type"));
                    if ("columns".equals(type)) {
                        started = true;
                        sink.columns(strings(c.get("columns")));
                    } else if ("rows".equals(type) && c.get("rows") instanceof List<?> batch) {
                        List<List<String>> rows = new ArrayList<>(batch.size());
                        for (Object r : batch) {
                            List<String> row = new ArrayList<>();
                            if (r instanceof List<?> rl) for (Object v : rl) row.add(v == null ? null : String.valueOf(v));
                            rows.add(row);
                        }
                        total += rows.size();
                        if (!sink.rows(rows)) return total; // cancelada: el cierre avisa al agente
                    } else if ("done".equals(type)) {
                        if (Boolean.TRUE.equals(c.get("truncated")))
                            throw new GatewayException("El gateway «" + g.name() + "» cortó la extracción en " + String.format("%,d", total).replace(',', '.')
                                    + " filas (su tope «maxRowsBigJob» de gateway.config.json). Súbelo en el equipo del gateway o filtra la consulta.");
                        return total;
                    }
                }
            } catch (Retry r) {
                if (started || attempt >= 2) throw new GatewayException(notPicked(g));
            }
        }
    }

    private String notPicked(Gateway g) {
        return "El gateway «" + g.name() + "» no recogió la petición a tiempo. Puede estar saturado o reconectándose; inténtalo de nuevo.";
    }

    /** Estado para la API: online | offline | pending (nunca se conectó) | revoked. */
    public String status(Gateway g) {
        if (g.revoked()) return "revoked";
        if (online(g.id())) return "online";
        return g.lastSeenAt() == null ? "pending" : "offline";
    }

    /** Verifica que el gateway sea del usuario (para crear o usar conexiones). */
    public Gateway requireOwned(String userId, String gatewayId) {
        Gateway g = repo.get(gatewayId).orElseThrow(() -> new GatewayException("El gateway elegido no existe."));
        if (!userId.equals(g.ownerId())) throw new GatewayException("El gateway elegido pertenece a otra persona.");
        if (g.revoked()) throw new GatewayException("El gateway elegido fue revocado.");
        return g;
    }

    /* ------------------------------------------------------------------ utilidades */

    /** Sin saltos de línea ni credenciales por si el motor de BD devolviera la cadena de conexión. */
    private static String cleanMessage(String m) {
        if (m == null || m.isBlank()) return "El gateway devolvió un error sin detalle.";
        String s = m.replaceAll("(?i)(password|pwd)\\s*=\\s*[^;\\s]+", "$1=***");
        return s.length() > 800 ? s.substring(0, 800) + "…" : s;
    }

    private static List<String> strings(Object o) {
        List<String> out = new ArrayList<>();
        if (o instanceof List<?> l) for (Object x : l) out.add(String.valueOf(x));
        return out;
    }

    private static String str(Object o) { return o == null ? "" : String.valueOf(o); }

    private static String cut(String s, int n) { return s == null || s.isBlank() ? null : (s.length() > n ? s.substring(0, n) : s); }
}
