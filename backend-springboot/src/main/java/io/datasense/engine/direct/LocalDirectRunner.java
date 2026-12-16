package io.datasense.engine.direct;

import io.datasense.engine.direct.DirectException.Kind;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * Sustituto local de Athena para desarrollo y pruebas: ejecuta el MISMO SQL con DuckDB sobre archivos
 * {@code <carpeta>/<base>/<tabla>/[clave=valor/...]*.parquet|csv}. Solo se activa con
 * {@code datasense.direct.simulator-dir} (variable {@code DATASENSE_DIRECT_SIMULATOR}); apagado por defecto.
 *
 * <p>Simula también la latencia ({@code simulator-latency-ms}) y el límite de bytes por consulta del workgroup
 * ({@code simulator-byte-limit}) con una ESTIMACIÓN (tamaño de los archivos × fracción de columnas leídas ÷ particiones
 * seleccionadas). No reproduce cobros ni los mensajes exactos de Athena.
 */
@Component
public class LocalDirectRunner implements DirectRunner {

    private static final Logger log = LoggerFactory.getLogger(LocalDirectRunner.class);
    private static final Pattern FROM = Pattern.compile("(?i)FROM\\s+\"([^\"]+)\"\\.\"([^\"]+)\"");
    private static final Pattern IDENT = Pattern.compile("\"([^\"]+)\"");

    private final Path dir;
    private final long latencyMs;
    private final long byteLimit;
    private Connection base;

    public LocalDirectRunner(@Value("${datasense.direct.simulator-dir:}") String dir,
                             @Value("${datasense.direct.simulator-latency-ms:0}") long latencyMs,
                             @Value("${datasense.direct.simulator-byte-limit:0}") long byteLimit) {
        this.dir = dir == null || dir.isBlank() ? null : Path.of(dir);
        this.latencyMs = latencyMs;
        this.byteLimit = byteLimit;
        if (this.dir != null) log.warn("Consulta directa en modo SIMULADOR (DuckDB sobre {}): no se consulta Athena.", this.dir);
    }

    public boolean active() { return dir != null; }

    @Override public String name() { return "Simulador (DuckDB)"; }

    private synchronized Connection connection() throws SQLException {
        if (base == null || base.isClosed()) {
            base = DriverManager.getConnection("jdbc:duckdb:");
            try (Statement st = base.createStatement()) { st.execute("SET memory_limit='512MB'"); st.execute("SET threads=2"); }
        }
        ensureViews();
        return ((org.duckdb.DuckDBConnection) base).duplicate();
    }

    private final Set<String> views = new HashSet<>();

    private void ensureViews() throws SQLException {
        if (!Files.isDirectory(dir)) return;
        try (Stream<Path> dbs = Files.list(dir)) {
            for (Path db : (Iterable<Path>) dbs.filter(Files::isDirectory)::iterator) {
                try (Stream<Path> tbs = Files.list(db)) {
                    for (Path t : (Iterable<Path>) tbs.filter(Files::isDirectory)::iterator) {
                        String key = db.getFileName() + "." + t.getFileName();
                        if (views.contains(key)) continue;
                        boolean parquet = hasFiles(t, ".parquet");
                        String glob = t.toString().replace('\\', '/') + (parquet ? "/**/*.parquet" : "/**/*.csv");
                        String reader = parquet ? "read_parquet('" + glob + "', hive_partitioning=true)"
                                                : "read_csv('" + glob + "', header=true, hive_partitioning=true)";
                        try (Statement st = base.createStatement()) {
                            st.execute("CREATE SCHEMA IF NOT EXISTS \"" + db.getFileName() + "\"");
                            // Parquet se lee en cada consulta (como Athena); el CSV de pruebas se carga una vez en memoria
                            // para que el simulador no tarde más que el motor al que sustituye.
                            st.execute((parquet ? "CREATE OR REPLACE VIEW " : "CREATE OR REPLACE TABLE ") + "\"" + db.getFileName() + "\".\"" + t.getFileName() + "\" AS SELECT * FROM " + reader);
                        }
                        views.add(key);
                    }
                }
            }
        } catch (IOException e) { throw new SQLException(e); }
    }

    private static boolean hasFiles(Path root, String ext) throws IOException {
        try (Stream<Path> w = Files.walk(root)) { return w.anyMatch(p -> p.toString().endsWith(ext)); }
    }

    @Override
    public Result run(String connId, Map<String, Object> config, String sql, Options o) {
        long t0 = System.currentTimeMillis();
        if (latencyMs > o.timeoutMs()) throw new DirectException(Kind.TIMEOUT, "Athena tardó más de " + (o.timeoutMs() / 1000) + " s y la consulta se canceló (simulado).");
        long bytes = estimateBytes(sql);
        if (byteLimit > 0 && bytes > byteLimit) {
            String wg = String.valueOf(config.getOrDefault("workgroup", ""));
            throw new DirectException(Kind.BYTES_LIMIT, "Athena canceló la consulta porque supera el límite de bytes escaneados por consulta"
                    + (wg.isBlank() ? "" : " del workgroup «" + wg + "»") + ". Filtra por una partición (año, mes, día) antes de consultar "
                    + "o carga la tabla en modo Big data. (Simulado: estimados " + bytes + " bytes, límite " + byteLimit + ".)");
        }
        try { if (latencyMs > 0) Thread.sleep(latencyMs); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        try (Connection c = connection(); Statement st = c.createStatement(); ResultSet rs = st.executeQuery(sql)) {
            ResultSetMetaData md = rs.getMetaData();
            int n = md.getColumnCount();
            List<String> cols = new ArrayList<>(), types = new ArrayList<>();
            for (int i = 1; i <= n; i++) { cols.add(md.getColumnLabel(i)); types.add(md.getColumnTypeName(i).toLowerCase()); }
            List<List<String>> rows = new ArrayList<>();
            boolean truncated = false;
            while (rs.next()) {
                if (o.maxRows() > 0 && rows.size() >= o.maxRows()) { truncated = true; break; }
                List<String> row = new ArrayList<>(n);
                for (int i = 1; i <= n; i++) row.add(rs.getString(i));
                rows.add(row);
            }
            return new Result(cols, types, rows, bytes, System.currentTimeMillis() - t0 + latencyMs, false, truncated);
        } catch (SQLException e) {
            throw new DirectException(Kind.FAILED, "Motor de consulta: " + e.getMessage(), e);
        }
    }

    /** Estimación de bytes: archivos de la tabla × columnas citadas / columnas ÷ valores de las claves de partición filtradas. */
    private long estimateBytes(String sql) {
        Matcher m = FROM.matcher(sql);
        if (!m.find()) return 0;
        Path t = dir.resolve(m.group(1)).resolve(m.group(2));
        if (!Files.isDirectory(t)) return 0;
        try (Stream<Path> w = Files.walk(t)) {
            long total = w.filter(Files::isRegularFile).mapToLong(p -> p.toFile().length()).sum();
            List<String> keys = new ArrayList<>();
            try (Stream<Path> w2 = Files.walk(t)) {
                w2.filter(Files::isRegularFile).findFirst().ifPresent(f -> {
                    for (Path part : t.relativize(f.getParent())) { String s = part.toString(); if (s.contains("=")) keys.add(s.substring(0, s.indexOf('='))); }
                });
            }
            Set<String> used = new HashSet<>();
            Matcher im = IDENT.matcher(sql.substring(m.end()).isEmpty() ? sql : sql);
            while (im.find()) used.add(im.group(1));
            used.remove(m.group(1)); used.remove(m.group(2));
            used.removeIf(s -> s.startsWith("__"));
            double colFrac = Math.min(1.0, Math.max(1, used.size()) / 30.0);
            double divisor = 1;
            int wi = sql.toUpperCase().indexOf(" WHERE ");
            String where = wi >= 0 ? sql.substring(wi) : "";
            for (String k : keys) {
                if (!where.contains("\"" + k + "\"")) continue;
                try (Stream<Path> w3 = Files.walk(t)) {
                    long values = w3.filter(Files::isDirectory).filter(p -> p.getFileName().toString().startsWith(k + "=")).count();
                    divisor *= Math.max(1, values);
                }
            }
            return (long) (total * colFrac / divisor);
        } catch (IOException e) { return 0; }
    }

    /** Ejecuta un SELECT y lo devuelve como tabla (vista previa y carga normal en modo simulador). */
    public io.datasense.engine.DataFrame load(String sql, int maxRows) {
        Result r = run("local", Map.of(), sql, new Options(maxRows, 60_000, 0));
        return new io.datasense.engine.DataFrame(r.columns(), r.rows());
    }

    /** Equivalente del {@code UNLOAD} de la carga big data: escribe el resultado del SELECT en un archivo Parquet. */
    public void exportParquet(String sql, Path file) {
        try (Connection c = connection(); Statement st = c.createStatement()) {
            st.execute("COPY (" + sql + ") TO '" + file.toString().replace('\\', '/').replace("'", "''") + "' (FORMAT PARQUET)");
        } catch (SQLException e) {
            throw new DirectException(Kind.FAILED, "Simulador: " + e.getMessage(), e);
        }
    }

    public long count(String sql) {
        Result r = run("local", Map.of(), "SELECT count(*) FROM (" + sql + ") t", new Options(1, 60_000, 0));
        return r.rows().isEmpty() ? -1 : Long.parseLong(r.rows().get(0).get(0));
    }

    /** Equivalente de {@code AthenaExecutor.browse}: bases (carpetas) y tablas con sus campos. */
    public Map<String, Object> browse(String database) {
        List<Map<String, Object>> items = new ArrayList<>();
        try {
            if (database == null || database.isBlank()) {
                try (Stream<Path> s = Files.list(dir)) {
                    s.filter(Files::isDirectory).sorted().forEach(d -> items.add(new java.util.LinkedHashMap<>(Map.of("name", d.getFileName().toString(), "type", "database"))));
                }
                return Map.of("level", "databases", "catalog", "AwsDataCatalog", "defaultDatabase", items.isEmpty() ? "" : items.get(0).get("name"), "items", items);
            }
            try (Stream<Path> s = Files.list(dir.resolve(database)); Connection c = connection()) {
                for (Path t : (Iterable<Path>) s.filter(Files::isDirectory).sorted()::iterator) {
                    List<Map<String, Object>> cols = new ArrayList<>();
                    List<String> keys = partitionKeys(Map.of(), database, t.getFileName().toString());
                    try (Statement st = c.createStatement(); ResultSet rs = st.executeQuery("DESCRIBE \"" + database + "\".\"" + t.getFileName() + "\"")) {
                        while (rs.next()) cols.add(Map.of("name", rs.getString(1), "type", rs.getString(2).toLowerCase() + (keys.contains(rs.getString(1)) ? " (partición)" : "")));
                    }
                    items.add(new java.util.LinkedHashMap<>(Map.of("name", t.getFileName().toString(), "type", "TABLE", "columns", cols)));
                }
            }
        } catch (IOException | SQLException e) {
            throw new DirectException(Kind.FAILED, "Simulador: " + e.getMessage(), e);
        }
        return Map.of("level", "tables", "catalog", "AwsDataCatalog", "database", database, "items", items);
    }

    @Override
    public List<String> partitionKeys(Map<String, Object> config, String database, String table) {
        Path t = dir == null ? null : dir.resolve(database).resolve(table);
        if (t == null || !Files.isDirectory(t)) return List.of();
        try (Stream<Path> w = Files.walk(t)) {
            return w.filter(Files::isRegularFile).findFirst().map(f -> {
                List<String> keys = new ArrayList<>();
                for (Path part : t.relativize(f.getParent())) { String s = part.toString(); if (s.contains("=")) keys.add(s.substring(0, s.indexOf('='))); }
                return keys;
            }).orElse(List.of());
        } catch (IOException e) { return List.of(); }
    }
}
