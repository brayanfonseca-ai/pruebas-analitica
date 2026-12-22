package io.datasense.engine.direct;

import io.datasense.engine.direct.DirectException.Kind;
import io.datasense.engine.direct.DirectRunner.Options;
import io.datasense.engine.direct.DirectRunner.Result;
import io.datasense.engine.direct.DirectSql.Filter;
import io.datasense.engine.direct.DirectTables.Meta;
import io.datasense.model.AppModels.FieldRef;
import io.datasense.model.AppModels.MeasureSpec;
import io.datasense.model.AppModels.QueryResult;
import io.datasense.model.AppModels.QuerySpec;
import io.datasense.model.AppModels.SeriesOut;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import io.datasense.engine.connect.AthenaDirectRunner;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Motor de la consulta directa: traduce cada objeto a SQL ({@link DirectSql}) y lo ejecuta en el motor remoto con
 * las protecciones que evitan coste y carga innecesarios:
 * <ul>
 *   <li>caché LRU en memoria (clave = conexión + SQL normalizado) con TTL y tope de bytes;</li>
 *   <li>deduplicación de consultas idénticas simultáneas;</li>
 *   <li>cola con un máximo de consultas simultáneas por conexión;</li>
 *   <li>tiempo máximo por consulta, tope de filas y caché breve de errores por límite de bytes.</li>
 * </ul>
 */
@Service
public class DirectQueryService {

    private static final Logger log = LoggerFactory.getLogger(DirectQueryService.class);
    private static final long NEGATIVE_TTL_MS = 60_000;

    private final AthenaDirectRunner athena;
    private final LocalDirectRunner local;
    private final long ttlMs;
    private final long maxCacheBytes;
    private final int concurrency;
    private final long timeoutMs;
    private final int maxRows;
    private final int maxCells;
    private final int reuseMinutes;
    private final int sampleRows;

    public DirectQueryService(AthenaDirectRunner athena, LocalDirectRunner local,
                              @Value("${datasense.direct.cache-ttl-seconds:300}") long ttlSeconds,
                              @Value("${datasense.direct.cache-max-mb:32}") long cacheMb,
                              @Value("${datasense.direct.concurrency:3}") int concurrency,
                              @Value("${datasense.direct.timeout-seconds:60}") long timeoutSeconds,
                              @Value("${datasense.direct.max-rows:5000}") int maxRows,
                              @Value("${datasense.direct.max-cells:50000}") int maxCells,
                              @Value("${datasense.direct.reuse-minutes:60}") int reuseMinutes,
                              @Value("${datasense.direct.sample-rows:100}") int sampleRows) {
        this.athena = athena;
        this.local = local;
        this.ttlMs = Math.max(0, ttlSeconds) * 1000;
        this.maxCacheBytes = Math.max(1, cacheMb) * 1024 * 1024;
        this.concurrency = Math.max(1, concurrency);
        this.timeoutMs = Math.max(1, timeoutSeconds) * 1000;
        this.maxRows = Math.max(1, maxRows);
        this.maxCells = Math.max(1, maxCells);
        this.reuseMinutes = Math.max(0, reuseMinutes);
        this.sampleRows = Math.max(1, sampleRows);
    }

    public DirectRunner runner() { return local.active() ? local : athena; }

    public int sampleRows() { return sampleRows; }

    // ------------------------------------------------------------------ caché, cola y deduplicación

    private record Cached(Result result, long expires, long size) {}
    private record Failed(DirectException error, long expires) {}
    /** Resultado de pedir una consulta: de dónde salió ({@code hit}, {@code shared}, {@code miss}) y cuánto se esperó. */
    public record Fetch(Result result, String cache, long waitedMs) {}

    private final LinkedHashMap<String, Cached> cache = new LinkedHashMap<>(64, 0.75f, true);
    private long cacheBytes;
    private final Map<String, Failed> failures = new ConcurrentHashMap<>();
    private final Map<String, CompletableFuture<Result>> inflight = new ConcurrentHashMap<>();
    private final Map<String, Semaphore> queues = new ConcurrentHashMap<>();

    private final AtomicLong hits = new AtomicLong(), shared = new AtomicLong(), executed = new AtomicLong(),
            errors = new AtomicLong(), bytesScanned = new AtomicLong(), engineMs = new AtomicLong(), reusedByEngine = new AtomicLong();
    private final AtomicInteger running = new AtomicInteger(), waiting = new AtomicInteger(), peakRunning = new AtomicInteger(), peakWaiting = new AtomicInteger();

    private static long sizeOf(String key, Result r) {
        long s = 128 + key.length() * 2L;
        for (List<String> row : r.rows()) { s += 40; for (String c : row) s += c == null ? 8 : 40 + c.length() * 2L; }
        return s;
    }

    private Result cached(String key) {
        synchronized (cache) {
            Cached c = cache.get(key);
            if (c == null) return null;
            if (c.expires < System.currentTimeMillis()) { cache.remove(key); cacheBytes -= c.size; return null; }
            return c.result;
        }
    }

    private void store(String key, Result r) {
        if (ttlMs <= 0) return;
        long size = sizeOf(key, r);
        if (size > maxCacheBytes / 4) return; // un resultado enorme no debe desalojar al resto
        synchronized (cache) {
            Cached old = cache.put(key, new Cached(r, System.currentTimeMillis() + ttlMs, size));
            if (old != null) cacheBytes -= old.size;
            cacheBytes += size;
            var it = cache.entrySet().iterator();
            while (cacheBytes > maxCacheBytes && it.hasNext()) { Cached e = it.next().getValue(); cacheBytes -= e.size; it.remove(); }
        }
    }

    /** Ejecuta (o recupera) una consulta. {@code rowCap} = filas máximas que se leen del motor. */
    public Fetch fetch(String connId, Map<String, Object> config, String sql, int rowCap) {
        String key = connId + "\u0001" + rowCap + "\u0001" + DirectSql.normalize(sql);
        Result hit = cached(key);
        if (hit != null) { hits.incrementAndGet(); return new Fetch(hit, "hit", 0); }
        Failed f = failures.get(key);
        if (f != null) {
            if (f.expires > System.currentTimeMillis())
                throw new DirectException(f.error.kind(), f.error.getMessage() + " (Se evita repetir la consulta durante un minuto para no pagar otro escaneo.)");
            failures.remove(key);
        }
        CompletableFuture<Result> mine = new CompletableFuture<>();
        CompletableFuture<Result> other = inflight.putIfAbsent(key, mine);
        long t0 = System.currentTimeMillis();
        if (other != null) {
            try {
                Result r = other.get(timeoutMs * 2, TimeUnit.MILLISECONDS);
                shared.incrementAndGet();
                return new Fetch(r, "shared", System.currentTimeMillis() - t0);
            } catch (ExecutionException e) {
                throw e.getCause() instanceof DirectException d ? d : new DirectException(Kind.FAILED, String.valueOf(e.getCause()), e.getCause());
            } catch (TimeoutException e) {
                throw new DirectException(Kind.TIMEOUT, "La consulta compartida tardó demasiado.");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new DirectException(Kind.FAILED, "Consulta interrumpida.");
            }
        }
        // Otro hilo pudo terminar y guardar el resultado entre la primera consulta a la caché y el registro como dueño.
        Result late = cached(key);
        if (late != null) {
            hits.incrementAndGet();
            mine.complete(late);
            inflight.remove(key);
            return new Fetch(late, "hit", 0);
        }
        Semaphore sem = queues.computeIfAbsent(connId, k -> new Semaphore(concurrency, true));
        boolean acquired = false;
        try {
            int w = waiting.incrementAndGet();
            peakWaiting.accumulateAndGet(w, Math::max);
            try { acquired = sem.tryAcquire(timeoutMs, TimeUnit.MILLISECONDS); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); }
            finally { waiting.decrementAndGet(); }
            if (!acquired) throw new DirectException(Kind.BUSY, "Hay demasiadas consultas en cola para esta conexión (máximo " + concurrency
                    + " a la vez). Espera unos segundos y reintenta.");
            long waited = System.currentTimeMillis() - t0;
            peakRunning.accumulateAndGet(running.incrementAndGet(), Math::max);
            Result r;
            try { r = runner().run(connId, config, sql, new Options(rowCap, timeoutMs, reuseMinutes)); }
            finally { running.decrementAndGet(); }
            executed.incrementAndGet();
            bytesScanned.addAndGet(r.bytesScanned());
            engineMs.addAndGet(r.engineMs());
            if (r.reused()) reusedByEngine.incrementAndGet();
            store(key, r);
            mine.complete(r);
            return new Fetch(r, "miss", waited);
        } catch (DirectException e) {
            errors.incrementAndGet();
            if (e.kind() == Kind.BYTES_LIMIT) failures.put(key, new Failed(e, System.currentTimeMillis() + NEGATIVE_TTL_MS));
            mine.completeExceptionally(e);
            throw e;
        } catch (RuntimeException e) {
            errors.incrementAndGet();
            DirectException d = new DirectException(Kind.FAILED, e.getMessage() == null ? e.toString() : e.getMessage(), e);
            mine.completeExceptionally(d);
            log.warn("Consulta directa falló: {}", e.toString());
            throw d;
        } finally {
            if (acquired) sem.release();
            inflight.remove(key);
        }
    }

    public void clearCache() {
        synchronized (cache) { cache.clear(); cacheBytes = 0; }
        failures.clear();
    }

    public Map<String, Object> stats() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("engine", runner().name());
        m.put("cache_hits", hits.get());
        m.put("shared_with_inflight", shared.get());
        m.put("executed", executed.get());
        m.put("errors", errors.get());
        m.put("reused_by_engine", reusedByEngine.get());
        m.put("bytes_scanned", bytesScanned.get());
        m.put("engine_ms_total", engineMs.get());
        m.put("running", running.get());
        m.put("waiting", waiting.get());
        m.put("peak_running", peakRunning.get());
        m.put("peak_waiting", peakWaiting.get());
        synchronized (cache) { m.put("cache_entries", cache.size()); m.put("cache_bytes", cacheBytes); }
        m.put("cache_max_bytes", maxCacheBytes);
        m.put("cache_ttl_seconds", ttlMs / 1000);
        m.put("concurrency_per_connection", concurrency);
        m.put("timeout_seconds", timeoutMs / 1000);
        m.put("max_rows", maxRows);
        m.put("estimated_cost_usd", costOf(bytesScanned.get(), (int) Math.min(Integer.MAX_VALUE, executed.get())));
        return m;
    }

    /** Coste aproximado en USD (5 USD/TB, mínimo de 10 MB por consulta). */
    static double costOf(long bytes, int queries) {
        long billed = Math.max(bytes, 10L * 1024 * 1024 * Math.max(0, queries));
        return billed * 5.0 / 1e12;
    }

    // ------------------------------------------------------------------ esquema (carga)

    public record Schema(List<String> columns, List<String> rawTypes, List<String> types, List<List<String>> sample,
                         long bytesScanned, List<String> partitions) {}

    /** Lee el esquema con una consulta mínima ({@code SELECT * … LIMIT n}); no guarda filas. */
    public Schema describe(String connId, Map<String, Object> config, String from, String database, String table) {
        Fetch f = fetch(connId, config, "SELECT * FROM " + from + " LIMIT " + sampleRows, sampleRows);
        Result r = f.result();
        List<String> types = new ArrayList<>();
        for (String t : r.types()) types.add(DirectSql.logical(t));
        List<String> parts = table == null || table.isBlank() ? List.of() : runner().partitionKeys(config, database, table);
        // Las claves de partición solo cuentan si salen en el SELECT *.
        List<String> keys = new ArrayList<>();
        for (String p : parts) if (r.columns().contains(p)) keys.add(p);
        return new Schema(r.columns(), r.types(), types, r.rows(), r.bytesScanned(), keys);
    }

    /**
     * Filas reales de la tabla remota ({@code SELECT COUNT(*)}; en Parquet Athena lo responde casi sin escanear datos).
     * Devuelve {@code null} si no se pudo contar: el recuento es informativo y no debe impedir registrar la tabla.
     */
    public Long countRows(String connId, Map<String, Object> config, String from) {
        try {
            Fetch f = fetch(connId, config, "SELECT COUNT(*) AS \"n\" FROM " + from, 1);
            if (f.result().rows().isEmpty() || f.result().rows().get(0).isEmpty()) return null;
            String v = f.result().rows().get(0).get(0);
            return v == null ? null : (long) Double.parseDouble(v.trim());
        } catch (RuntimeException e) {
            log.warn("No se pudo contar las filas de la tabla directa: {}", e.toString());
            return null;
        }
    }

    // ------------------------------------------------------------------ consultas de objetos

    private static double dbl(String s) {
        if (s == null) return 0;
        try { double v = Double.parseDouble(s.trim()); return Double.isFinite(v) ? v : 0; }
        catch (NumberFormatException e) { return 0; }
    }

    private Map<String, Object> info(Fetch f, long ms, Filter filter, Meta meta, boolean truncated) {
        Map<String, Object> d = new LinkedHashMap<>();
        d.put("engine", runner().name());
        d.put("cache", f.cache());
        d.put("ms", ms);
        d.put("engine_ms", f.result().engineMs());
        d.put("bytes_scanned", f.result().bytesScanned());
        d.put("estimated_cost_usd", "miss".equals(f.cache()) ? costOf(f.result().bytesScanned(), 1) : 0.0);
        d.put("reused", f.result().reused());
        d.put("truncated", truncated);
        List<String> warnings = new ArrayList<>();
        if (!filter.foreign().isEmpty())
            warnings.add("Las selecciones en " + String.join(", ", filter.foreign().stream().map(s -> "«" + s + "»").toList())
                    + " no filtran este objeto: son de otras tablas y la consulta directa no asocia tablas.");
        if (truncated) warnings.add("Resultado limitado a " + maxRows + " filas; filtra para ver el resto.");
        d.put("warnings", warnings);
        Set<String> un = DirectSql.unprunedPartitions(meta, filter);
        d.put("partitions", meta.partitions());
        d.put("partition_pruned", !meta.partitions().isEmpty() && un.isEmpty());
        if (!un.isEmpty())
            d.put("partition_warning", "Esta consulta no filtra por partición (" + String.join(", ", un) + "): Athena escanea toda la tabla. "
                    + "Selecciona un valor de «" + un.iterator().next() + "» para reducir el coste.");
        return d;
    }

    public QueryResult query(Meta meta, Map<String, Object> config, QuerySpec spec, Map<String, String> effectiveTypes, Map<String, String> displays) {
        List<MeasureSpec> measures = spec.measures() == null ? List.of() : spec.measures();
        if (measures.isEmpty() && !spec.distinctOnly()) return new QueryResult(List.of(), List.of(), null, List.of());
        List<FieldRef> all = new ArrayList<>(java.util.Arrays.asList(spec.dimension(), spec.dimension2()));
        all.addAll(spec.chainDims());
        for (FieldRef d : all)
            if (d != null && d.expr() != null && !d.expr().isBlank())
                throw new DirectException(Kind.UNSUPPORTED, "Las dimensiones calculadas no están disponibles en consulta directa: usa un campo de la tabla o carga la tabla en modo Big data.");
        Filter f = DirectSql.where(meta, spec.selections(), null);
        List<String> ms = DirectSql.measures(meta, measures, effectiveTypes);
        long t0 = System.currentTimeMillis();

        // Tabla simple con varias dimensiones (o sin medidas): una fila por combinación, GROUP BY de todas las dimensiones.
        if (spec.chained() || measures.isEmpty()) {
            List<String> dims = new ArrayList<>();
            for (FieldRef d : spec.chainDims()) {
                if (!meta.columns().contains(d.field()))
                    throw new DirectException(Kind.UNSUPPORTED, "El campo «" + d.field() + "» no está en la tabla en consulta directa.");
                dims.add(d.field());
            }
            Fetch fe = fetch(meta.connectionId(), config, DirectSql.chain(meta, dims, ms, f, maxRows + 1), maxRows + 1);
            boolean trunc = fe.result().rows().size() > maxRows;
            int n = Math.min(maxRows, fe.result().rows().size());
            List<List<Object>> dimLabels = new ArrayList<>();
            for (int k = 0; k < dims.size(); k++) dimLabels.add(new ArrayList<>());
            List<List<Double>> values = new ArrayList<>();
            for (int i = 0; i < ms.size(); i++) values.add(new ArrayList<>());
            for (int r = 0; r < n; r++) {
                List<String> row = fe.result().rows().get(r);
                for (int k = 0; k < dims.size(); k++) dimLabels.get(k).add(row.get(k) == null ? "" : row.get(k));
                for (int i = 0; i < ms.size(); i++) values.get(i).add(dbl(row.get(dims.size() + i)));
            }
            List<SeriesOut> series = new ArrayList<>();
            for (int i = 0; i < measures.size(); i++) series.add(new SeriesOut(label(measures.get(i), displays), values.get(i)));
            Map<String, Object> warning = trunc
                    ? Map.of("code", "truncated", "message", "Consulta directa: la tabla muestra las primeras " + maxRows + " combinaciones. Filtra con una selección para ver el resto.")
                    : null;
            return new QueryResult(new ArrayList<>(dimLabels.get(0)), series.isEmpty() ? List.of() : series.get(0).values(), null, series,
                    null, null, null, warning, dimLabels).withDirect(info(fe, System.currentTimeMillis() - t0, f, meta, trunc));
        }

        if (spec.dimension() == null) {
            Fetch fe = fetch(meta.connectionId(), config, DirectSql.total(meta, ms, f), 1);
            List<Double> vals = new ArrayList<>();
            List<String> row = fe.result().rows().isEmpty() ? List.of() : fe.result().rows().get(0);
            for (int i = 0; i < ms.size(); i++) vals.add(i < row.size() ? dbl(row.get(i)) : 0.0);
            return new QueryResult(List.of(), vals, vals.get(0), List.of()).withDirect(info(fe, System.currentTimeMillis() - t0, f, meta, false));
        }
        String d1 = spec.dimension().field();
        if (!meta.columns().contains(d1)) return new QueryResult(List.of(), List.of(), null, List.of());

        if (spec.dimension2() != null) {
            String d2 = spec.dimension2().field();
            if (!meta.columns().contains(d2)) return new QueryResult(List.of(), List.of(), null, List.of());
            Fetch fe = fetch(meta.connectionId(), config, DirectSql.twoDimensions(meta, d1, d2, ms, f, maxCells + 1), maxCells + 1);
            boolean trunc = fe.result().rows().size() > maxCells;
            LinkedHashMap<String, Integer> i1 = new LinkedHashMap<>(), i2 = new LinkedHashMap<>();
            List<Object[]> cells = new ArrayList<>();
            Map<String, double[]> totals = new LinkedHashMap<>();
            int n = Math.min(maxCells, fe.result().rows().size());
            for (int r = 0; r < n; r++) {
                List<String> row = fe.result().rows().get(r);
                String a = row.get(0) == null ? "" : row.get(0);
                double[] vs = new double[ms.size()];
                for (int i = 0; i < vs.length; i++) vs[i] = dbl(row.get(i + 3));
                if ("1".equals(row.get(2))) { totals.put(a, vs); i1.putIfAbsent(a, i1.size()); continue; }
                String b = row.get(1) == null ? "" : row.get(1);
                i1.putIfAbsent(a, i1.size());
                i2.putIfAbsent(b, i2.size());
                cells.add(new Object[]{i1.get(a), i2.get(b), vs});
            }
            List<List<List<Double>>> matrix = new ArrayList<>();
            for (int mi = 0; mi < ms.size(); mi++) {
                List<List<Double>> mm = new ArrayList<>();
                for (int i = 0; i < i1.size(); i++) { List<Double> row = new ArrayList<>(); for (int j = 0; j < i2.size(); j++) row.add(null); mm.add(row); }
                for (Object[] c : cells) mm.get((Integer) c[0]).set((Integer) c[1], ((double[]) c[2])[mi]);
                matrix.add(mm);
            }
            List<SeriesOut> ser = new ArrayList<>();
            for (int mi = 0; mi < measures.size(); mi++) {
                List<Double> t = new ArrayList<>();
                for (String lab : i1.keySet()) { double[] v = totals.get(lab); t.add(v == null ? 0.0 : v[mi]); }
                ser.add(new SeriesOut(label(measures.get(mi), displays), t));
            }
            return new QueryResult(new ArrayList<Object>(i1.keySet()), ser.get(0).values(), null, ser, new ArrayList<Object>(i2.keySet()), matrix)
                    .withDirect(info(fe, System.currentTimeMillis() - t0, f, meta, trunc));
        }

        boolean dateDim = "date".equals(meta.type(d1));
        Fetch fe = fetch(meta.connectionId(), config, DirectSql.oneDimension(meta, d1, dateDim, ms, f, maxRows + 1), maxRows + 1);
        boolean trunc = fe.result().rows().size() > maxRows;
        int n = Math.min(maxRows, fe.result().rows().size());
        List<Object> labels = new ArrayList<>();
        List<List<Double>> values = new ArrayList<>();
        for (int i = 0; i < ms.size(); i++) values.add(new ArrayList<>());
        for (int r = 0; r < n; r++) {
            List<String> row = fe.result().rows().get(r);
            labels.add(row.get(0) == null ? "" : row.get(0));
            for (int i = 0; i < ms.size(); i++) values.get(i).add(dbl(row.get(i + 1)));
        }
        List<SeriesOut> series = new ArrayList<>();
        for (int i = 0; i < measures.size(); i++) series.add(new SeriesOut(label(measures.get(i), displays), values.get(i)));
        return new QueryResult(labels, values.get(0), null, series).withDirect(info(fe, System.currentTimeMillis() - t0, f, meta, trunc));
    }

    private static String label(MeasureSpec m, Map<String, String> displays) {
        if (m.label() != null && !m.label().isBlank()) return m.label();
        String d = displays == null ? null : displays.get(m.field());
        return d != null && !d.isBlank() ? d : String.valueOf(m.field());
    }

    /** Valores de un campo para el panel de filtrado: {@code values:[{value,state}]} y {@code direct}. */
    public Map<String, Object> values(Meta meta, Map<String, Object> config, String field, Map<String, List<Object>> selections,
                                      String search, int limit) {
        int cap = Math.max(1, Math.min(limit, 5000));
        Filter f = DirectSql.where(meta, selections, field);
        long t0 = System.currentTimeMillis();
        Fetch fe = fetch(meta.connectionId(), config, DirectSql.values(meta, field, f, search, cap + 1), cap + 1);
        boolean trunc = fe.result().rows().size() > cap;
        Set<String> chosen = new HashSet<>();
        if (selections != null && selections.get(field) != null) for (Object o : selections.get(field)) chosen.add(String.valueOf(o));
        List<Map<String, Object>> out = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        int n = Math.min(cap, fe.result().rows().size());
        for (int i = 0; i < n; i++) {
            String v = fe.result().rows().get(i).get(0);
            if (v == null || v.isBlank()) continue;
            seen.add(v);
            out.add(Map.of("value", v, "state", chosen.contains(v) ? "selected" : chosen.isEmpty() ? "possible" : "alternative"));
        }
        // Lo seleccionado siempre se ve, aunque no entre en el tope o en la búsqueda.
        if (search == null || search.isBlank()) for (String c : chosen) if (!seen.contains(c)) out.add(0, Map.of("value", c, "state", "selected"));
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("field", field);
        res.put("values", out);
        res.put("direct", info(fe, System.currentTimeMillis() - t0, f, meta, trunc));
        return res;
    }
}
