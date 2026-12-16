package io.datasense.web;

import io.datasense.engine.BigTables;
import io.datasense.engine.DataFrame;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.AthenaExecutor;
import io.datasense.engine.connect.ConnectionExecutors;
import io.datasense.engine.connect.JdbcExecutor;
import io.datasense.engine.connect.LoadScripts;
import io.datasense.engine.connect.RowSink;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.repo.ConnectionRepository;
import io.datasense.repo.TableRepository;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Cargas big data en segundo plano: Athena exporta la tabla completa en segmentos Parquet, se descargan a disco y la
 * tabla queda consultable con {@link BigTables} (sin tope de filas). Una carga a la vez para no competir por disco y
 * red; las demás esperan en cola. El avance se consulta con {@link #get}.
 */
@Service
public class BigLoadService {

    private static final Logger log = LoggerFactory.getLogger(BigLoadService.class);
    /** Espacio libre mínimo para empezar una carga. */
    private static final long MIN_FREE = 2L * 1024 * 1024 * 1024;

    private final ConnectionRepository repo;
    private final TableRepository tables;
    private final TableStore store;
    private final BigTables big;
    private final AthenaExecutor athena;
    private final ConnectionExecutors executors;
    private final ExecutorService pool = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "big-load");
        t.setDaemon(true);
        return t;
    });
    private final Map<String, Job> jobs = new ConcurrentHashMap<>();

    /** Conectores con carga big data: Athena (UNLOAD a Parquet) y SQL Server (cursor directo o gateway → CSV → Parquet). */
    static final java.util.Set<String> BIG_CONNECTORS = java.util.Set.of("athena", "sqlserver");

    public BigLoadService(ConnectionRepository repo, TableRepository tables, TableStore store, BigTables big, AthenaExecutor athena,
                          ConnectionExecutors executors) {
        this.repo = repo;
        this.tables = tables;
        this.store = store;
        this.big = big;
        this.athena = athena;
        this.executors = executors;
    }

    /** Estado de una carga. Los campos son públicos de solo lectura vía {@link #view}. */
    static final class Job {
        final String id, appId, userId, connId, connName, tableName;
        volatile String connector = "athena";
        final Map<String, Object> params;
        volatile String state = "queued", step = "En cola", message, tableId, script;
        volatile int segDone, segTotal;
        volatile long bytes, rows;
        volatile int columns;
        volatile boolean cancel;
        final Instant created = Instant.now();
        volatile Instant finished;

        Job(String appId, String userId, String connId, String connName, String tableName, Map<String, Object> params) {
            this.id = UUID.randomUUID().toString().replace("-", "");
            this.appId = appId; this.userId = userId; this.connId = connId; this.connName = connName;
            this.tableName = tableName; this.params = params;
        }
    }

    /** Encola la carga completa de una tabla de una conexión Athena. */
    @SuppressWarnings("unchecked")
    public Map<String, Object> start(String appId, String userId, Map<String, Object> conn, Map<String, Object> params) {
        String connector = String.valueOf(conn.getOrDefault("connector", ""));
        if (!BIG_CONNECTORS.contains(connector))
            throw new IllegalArgumentException("La carga big data por segmentos está disponible para Amazon Athena y Microsoft SQL Server.");
        Map<String, Object> p = new LinkedHashMap<>(params == null ? Map.of() : params);
        p.remove("maxRows");
        p.remove("transform");
        // Big data trae todo: el límite que mande el asistente (1000 por defecto) no aplica y no debe quedar en el origen guardado.
        p.remove("limit");
        p.put("mode", "big");
        String tableName = ConnectionController.targetName(p, conn);
        boolean running = jobs.values().stream().anyMatch(j -> j.appId.equals(appId) && j.tableName.equals(tableName)
                && (j.state.equals("queued") || j.state.equals("running")));
        if (running) throw new IllegalArgumentException("Ya hay una carga en curso de la tabla «" + tableName + "».");
        Job job = new Job(appId, userId, String.valueOf(conn.get("id")), String.valueOf(conn.getOrDefault("name", "")), tableName, p);
        job.connector = connector;
        jobs.put(job.id, job);
        Map<String, Object> config = (Map<String, Object>) conn.getOrDefault("config", Map.of());
        pool.submit(() -> run(job, config));
        return view(job);
    }

    public Map<String, Object> get(String appId, String jobId) {
        Job j = jobs.get(jobId);
        return j == null || !j.appId.equals(appId) ? null : view(j);
    }

    public List<Map<String, Object>> list(String appId) {
        return jobs.values().stream().filter(j -> j.appId.equals(appId))
                .sorted(Comparator.comparing((Job j) -> j.created).reversed()).map(BigLoadService::view).toList();
    }

    public boolean cancel(String appId, String jobId) {
        Job j = jobs.get(jobId);
        if (j == null || !j.appId.equals(appId)) return false;
        j.cancel = true;
        if (j.state.equals("queued")) finish(j, "cancelled", "Carga cancelada.");
        return true;
    }

    private void run(Job job, Map<String, Object> config) {
        if (job.cancel) return;
        job.state = "running";
        Path tmp = store.appDir(job.appId).resolve("_carga-" + job.id + ".big");
        try {
            Files.createDirectories(tmp);
            long free = Files.getFileStore(tmp).getUsableSpace();
            if (free < MIN_FREE)
                throw new IllegalStateException("El servidor tiene " + (free / (1024 * 1024)) + " MB libres; se necesitan al menos 2 GB para una carga big data.");

            BigTables.Summary s;
            if ("athena".equals(job.connector)) {
                athena.unload(config, job.params, job.id, tmp, new AthenaExecutor.UnloadProgress() {
                    @Override public void step(String message) { job.step = message; }
                    @Override public void segments(int done, int total, long bytes) {
                        job.segDone = done; job.segTotal = total; job.bytes = bytes;
                        job.step = "Descargando segmentos: " + done + " de " + total;
                    }
                    @Override public boolean cancelled() { return job.cancel; }
                });
                if (job.cancel) throw new java.util.concurrent.CancellationException("Carga cancelada.");
                job.step = "Contando filas y preparando la muestra…";
                s = big.summarize(tmp);
            } else {
                s = streamJdbc(job, config, tmp);
            }

            // Volver a cargar la misma tabla la reemplaza.
            for (Map<String, Object> t : tables.listTables(job.appId)) {
                if (job.tableName.equals(t.get("name"))) {
                    tables.deleteTable((String) t.get("id"));
                    store.delete(job.appId, (String) t.get("id"));
                    repo.deleteTableSource((String) t.get("id"));
                }
            }
            List<ColumnProfile> profiles = new ArrayList<>();
            DataFrame sample = s.sample();
            for (int c = 0; c < sample.columns().size(); c++) profiles.add(Profiler.profile(sample.columns().get(c), sample.columnValues(c)));
            Map<String, Object> row = tables.createTable(job.appId, job.tableName, "conn:" + job.connector, profiles);
            String tableId = (String) row.get("id");
            try {
                Path dest = big.dir(job.appId, tableId);
                Files.move(tmp, dest, StandardCopyOption.ATOMIC_MOVE);
                Map<String, Object> meta = new LinkedHashMap<>();
                meta.put("rows", s.rows());
                meta.put("columns", s.columns());
                meta.put("types", s.types());
                meta.put("segments", job.segTotal);
                meta.put("bytes", job.bytes);
                meta.put("sample_rows", sample.rowCount());
                meta.put("loaded_at", Instant.now().toString());
                meta.put("connection", job.connName);
                big.writeMeta(job.appId, tableId, meta);
                store.save(job.appId, tableId, sample);
            } catch (Exception ex) {
                tables.deleteTable(tableId);
                store.delete(job.appId, tableId);
                throw ex;
            }
            Map<String, Object> stored = new LinkedHashMap<>(job.params);
            stored.put("mode", "big");
            repo.saveTableSource(tableId, job.appId, job.connId, job.connName, job.connector, stored);
            job.tableId = tableId;
            // Sentencia de carga real (sin LIMIT, marcada #bigdata) para la Carga de datos, lista antes de dar el trabajo por terminado.
            job.script = LoadScripts.blockSql(job.connName, job.connector, config, stored, job.tableName, s.columns());
            job.rows = s.rows();
            job.columns = s.columns().size();
            finish(job, "done", "Tabla " + job.tableName + " cargada completa: " + String.format("%,d", s.rows()).replace(',', '.')
                    + " filas en " + job.segTotal + " segmentos.");
            log.info("Carga big data {} lista: {} filas, {} segmentos, {} MB.", job.tableName, s.rows(), job.segTotal, job.bytes / (1024 * 1024));
        } catch (java.util.concurrent.CancellationException e) {
            finish(job, "cancelled", "Carga cancelada.");
        } catch (Exception e) {
            log.warn("Carga big data {} falló: {}", job.tableName, e.toString());
            finish(job, "error", e.getMessage() == null ? e.toString() : e.getMessage());
        } finally {
            BigTables.deleteDir(tmp);
        }
    }

    /** Filas por segmento recibido (solo para mostrar el avance; el Parquet final se arma en un solo paso). */
    private static final long SEGMENT_ROWS = 100_000;

    /**
     * SQL Server (directo o vía gateway): lee la tabla con un cursor, la escribe en un CSV en disco a medida que llega
     * y DuckDB la convierte a Parquet detectando el tipo de cada columna con todas las filas. Nunca junta la tabla en
     * memoria.
     */
    private BigTables.Summary streamJdbc(Job job, Map<String, Object> config, Path tmp) throws Exception {
        if (!(executors.get(job.connector) instanceof JdbcExecutor jdbc))
            throw new IllegalStateException("No hay motor JDBC para " + job.connector + ".");
        boolean viaGateway = config.get("gatewayId") != null && !String.valueOf(config.get("gatewayId")).isBlank();
        job.step = viaGateway ? "Pidiendo la tabla al gateway…" : "Conectando con SQL Server…";
        Path csv = tmp.resolveSibling("_carga-" + job.id + ".csv");
        try {
            long total;
            int[] cols = {0};
            try (java.io.Writer w = Files.newBufferedWriter(csv, java.nio.charset.StandardCharsets.UTF_8);
                 org.apache.commons.csv.CSVPrinter out = new org.apache.commons.csv.CSVPrinter(w, org.apache.commons.csv.CSVFormat.DEFAULT)) {
                total = jdbc.stream(config, job.params, new RowSink() {
                    @Override public void columns(List<String> columns) throws Exception {
                        cols[0] = columns.size();
                        out.printRecord(columns);
                        job.step = "Recibiendo filas" + (viaGateway ? " del gateway" : "") + "…";
                    }
                    @Override public boolean rows(List<List<String>> batch) throws Exception {
                        if (job.cancel) return false;
                        for (List<String> r : batch) out.printRecord(r);
                        job.rows += batch.size();
                        job.segDone = (int) Math.ceil(job.rows / (double) SEGMENT_ROWS);
                        job.segTotal = job.segDone;
                        job.bytes = Files.size(csv);
                        job.step = "Recibidas " + String.format("%,d", job.rows).replace(',', '.') + " filas" + (viaGateway ? " del gateway" : "");
                        return true;
                    }
                });
            }
            if (job.cancel) throw new java.util.concurrent.CancellationException("Carga cancelada.");
            if (cols[0] == 0) throw new IllegalArgumentException("La consulta no devolvió columnas.");
            job.rows = total;
            job.segTotal = Math.max(1, (int) Math.ceil(total / (double) SEGMENT_ROWS));
            job.segDone = job.segTotal;
            job.step = "Convirtiendo " + String.format("%,d", total).replace(',', '.') + " filas a formato columnar…";
            BigTables.Summary s = big.ingestCsv(csv, tmp);
            job.bytes = Files.size(tmp.resolve("segmento-00000.parquet"));
            return s;
        } finally {
            Files.deleteIfExists(csv);
        }
    }

    private static void finish(Job j, String state, String message) {
        j.state = state;
        j.message = message;
        j.step = message;
        j.finished = Instant.now();
    }

    private static Map<String, Object> view(Job j) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", j.id);
        m.put("state", j.state);
        m.put("step", j.step);
        m.put("table_name", j.tableName);
        m.put("connection", j.connName);
        m.put("segments_done", j.segDone);
        m.put("segments_total", j.segTotal);
        m.put("bytes", j.bytes);
        m.put("rows", j.rows);
        m.put("columns", j.columns);
        m.put("table_id", j.tableId);
        m.put("script", j.script);
        m.put("message", j.message);
        m.put("created_at", j.created.toString());
        m.put("finished_at", j.finished == null ? null : j.finished.toString());
        return m;
    }
}
