package io.datasense.engine;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.datasense.model.AppModels.MeasureSpec;
import io.datasense.model.AppModels.QueryResult;
import io.datasense.model.AppModels.QuerySpec;
import io.datasense.model.AppModels.SeriesOut;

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
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Tablas grandes (big data). Los datos viven en disco como segmentos Parquet en
 * {@code {data-dir}/tables/{appId}/{tableId}.big/segmento-NNNNN.parquet} y se consultan con DuckDB, un motor
 * columnar embebido que agrega sobre el disco sin cargar la tabla en memoria: no hay tope de filas.
 *
 * <p>Junto a los segmentos se guarda una muestra representativa (CSV normal de la tabla) para todo lo que trabaja
 * fila a fila (vista previa, perfilado, modelo, ML); los gráficos, KPI y filtros de la tabla grande se calculan
 * siempre sobre todas las filas.</p>
 */
@Component
public class BigTables {

    private static final Logger log = LoggerFactory.getLogger(BigTables.class);
    /** Filas de la muestra que usan las vistas fila a fila. */
    public static final int SAMPLE_ROWS = 20_000;
    /** Máximo de grupos que devuelve un gráfico (barras, tablas…) sobre una tabla grande. */
    private static final int MAX_GROUPS = 5_000;
    /** Máximo de cruces (fila × columna) de una consulta de dos dimensiones sobre una tabla grande. */
    private static final int MAX_CELLS = 50_000;

    private final Path tablesDir;
    private final String memoryLimit;
    private final int threads;
    private final ObjectMapper json = new ObjectMapper();
    private Connection base;

    public BigTables(@Value("${datasense.data-dir}") String dataDir,
                     @Value("${datasense.big.memory-limit:1GB}") String memoryLimit,
                     @Value("${datasense.big.threads:2}") int threads) {
        this.tablesDir = Path.of(dataDir, "tables");
        this.memoryLimit = memoryLimit.replaceAll("[^0-9A-Za-z]", "");
        this.threads = Math.max(1, threads);
    }

    public Path dir(String appId, String tableId) { return tablesDir.resolve(appId).resolve(tableId + ".big"); }

    public boolean isBig(String appId, String tableId) { return Files.exists(dir(appId, tableId).resolve("meta.json")); }

    @SuppressWarnings("unchecked")
    public Map<String, Object> meta(String appId, String tableId) {
        try { return json.readValue(dir(appId, tableId).resolve("meta.json").toFile(), Map.class); }
        catch (IOException e) { return Map.of(); }
    }

    public void writeMeta(String appId, String tableId, Map<String, Object> meta) throws IOException {
        json.writerWithDefaultPrettyPrinter().writeValue(dir(appId, tableId).resolve("meta.json").toFile(), meta);
    }

    /** Borra los segmentos de una tabla (si es grande). */
    public void delete(String appId, String tableId) { deleteDir(dir(appId, tableId)); }

    public static void deleteDir(Path dir) {
        if (!Files.exists(dir)) return;
        try (var walk = Files.walk(dir)) {
            walk.sorted((a, b) -> b.getNameCount() - a.getNameCount())
                .forEach(p -> { try { Files.deleteIfExists(p); } catch (IOException ignored) {} });
        } catch (IOException ignored) {}
    }

    /** Conexión propia por llamada (DuckDB las comparte sobre la misma base en memoria). */
    private synchronized Connection connection() throws SQLException {
        if (base == null || base.isClosed()) {
            base = DriverManager.getConnection("jdbc:duckdb:");
            Path tmp = tablesDir.resolve("_duckdb_tmp");
            try { Files.createDirectories(tmp); } catch (IOException ignored) {}
            try (Statement st = base.createStatement()) {
                st.execute("SET memory_limit='" + memoryLimit + "'");
                st.execute("SET threads=" + threads);
                st.execute("SET temp_directory='" + sqlStr(tmp.toString()) + "'");
                st.execute("SET preserve_insertion_order=false");
            }
            log.info("Motor big data (DuckDB) listo: memoria {} · {} hilos.", memoryLimit, threads);
        }
        return ((org.duckdb.DuckDBConnection) base).duplicate();
    }

    private String source(String appId, String tableId) { return source(dir(appId, tableId)); }

    private static String source(Path dir) {
        return "read_parquet('" + sqlStr(dir.resolve("segmento-*.parquet").toString()) + "')";
    }

    /** Resumen de los segmentos descargados: filas, columnas con tipo y la muestra fila a fila. */
    public record Summary(long rows, List<String> columns, List<String> types, DataFrame sample) {}

    public Summary summarize(Path dir) throws SQLException {
        String src = source(dir);
        try (Connection c = connection(); Statement st = c.createStatement()) {
            long rows;
            try (ResultSet rs = st.executeQuery("SELECT count(*) FROM " + src)) { rs.next(); rows = rs.getLong(1); }
            List<String> cols = new ArrayList<>(), types = new ArrayList<>();
            try (ResultSet rs = st.executeQuery("DESCRIBE SELECT * FROM " + src)) {
                while (rs.next()) { cols.add(rs.getString(1)); types.add(logicalType(rs.getString(2))); }
            }
            List<List<String>> sample = new ArrayList<>();
            try (ResultSet rs = st.executeQuery("SELECT * FROM " + src + " USING SAMPLE reservoir(" + SAMPLE_ROWS + " ROWS) REPEATABLE (42)")) {
                int n = rs.getMetaData().getColumnCount();
                while (rs.next()) {
                    List<String> row = new ArrayList<>(n);
                    for (int i = 1; i <= n; i++) row.add(rs.getString(i));
                    sample.add(row);
                }
            }
            return new Summary(rows, cols, types, new DataFrame(cols, sample));
        }
    }

    /**
     * Convierte un CSV grande (el que escribe {@link TableIngest} al leer un Excel) en un segmento Parquet dentro de
     * {@code dir} y devuelve su resumen. DuckDB lee el CSV y escribe el Parquet en streaming (sin cargarlo en memoria)
     * y detecta el tipo de cada columna revisando todas las filas.
     */
    public Summary ingestCsv(Path csv, Path dir) throws SQLException, IOException {
        Files.createDirectories(dir);
        String out = dir.resolve("segmento-00000.parquet").toString();
        try (Connection c = connection(); Statement st = c.createStatement()) {
            st.execute("COPY (SELECT * FROM read_csv('" + sqlStr(csv.toString()) + "', header=true, sample_size=-1)) TO '"
                    + sqlStr(out) + "' (FORMAT PARQUET, COMPRESSION ZSTD)");
        }
        return summarize(dir);
    }

    /** Tipo lógico del motor (number/date/text) a partir del tipo de DuckDB. */
    static String logicalType(String duck) {
        String t = duck == null ? "" : duck.toUpperCase();
        if (t.matches("(U?TINYINT|U?SMALLINT|U?INTEGER|U?BIGINT|U?HUGEINT|FLOAT|DOUBLE|REAL|DECIMAL.*)")) return "number";
        if (t.startsWith("DATE") || t.startsWith("TIMESTAMP")) return "date";
        return "text";
    }

    /**
     * Consulta de un gráfico sobre todas las filas. {@code null} si la consulta usa algo que el motor big data aún no
     * traduce (medidas compuestas): entonces se calcula sobre la muestra.
     */
    public QueryResult query(String appId, String tableId, QuerySpec spec, Map<String, String> effectiveTypes,
                             Map<String, String> displays) throws SQLException {
        List<MeasureSpec> measures = spec.measures() == null ? List.of() : spec.measures();
        if (measures.isEmpty() || measures.stream().anyMatch(MeasureSpec::composite)) return null;
        if (spec.dimension() != null && spec.dimension().expr() != null && !spec.dimension().expr().isBlank()) return null;
        Map<String, Object> meta = meta(appId, tableId);
        @SuppressWarnings("unchecked") List<String> cols = (List<String>) meta.getOrDefault("columns", List.of());
        @SuppressWarnings("unchecked") List<String> types = (List<String>) meta.getOrDefault("types", List.of());

        List<String> aggs = new ArrayList<>();
        for (MeasureSpec m : measures) {
            String agg = m.agg() == null ? "sum" : m.agg().toLowerCase();
            String type = effectiveTypes == null ? null : effectiveTypes.get(m.field());
            if (type == null || type.isBlank()) { int i = cols.indexOf(m.field()); type = i >= 0 && i < types.size() ? types.get(i) : "text"; }
            boolean numeric = agg.equals("sum") || agg.equals("avg") || agg.equals("min") || agg.equals("max");
            if (numeric && !"number".equals(type)) agg = "count";
            String col = "TRY_CAST(" + ident(m.field()) + " AS DOUBLE)";
            aggs.add(switch (agg) {
                case "count" -> "count(*)";
                case "avg" -> "coalesce(avg(" + col + "),0)";
                case "min" -> "coalesce(min(" + col + "),0)";
                case "max" -> "coalesce(max(" + col + "),0)";
                default -> "coalesce(sum(" + col + "),0)";
            });
        }
        String where = where(spec.selections(), cols);
        String src = source(appId, tableId);
        try (Connection c = connection(); Statement st = c.createStatement()) {
            if (spec.dimension() == null) {
                List<Double> vals = new ArrayList<>();
                try (ResultSet rs = st.executeQuery("SELECT " + String.join(", ", aggs) + " FROM " + src + where)) {
                    rs.next();
                    for (int i = 1; i <= aggs.size(); i++) vals.add(rs.getDouble(i));
                }
                return new QueryResult(List.of(), vals, vals.get(0), List.of());
            }
            String dim = ident(spec.dimension().field());
            int di = cols.indexOf(spec.dimension().field());
            if (di < 0) return new QueryResult(List.of(), List.of(), null, List.of());
            if (spec.dimension2() != null) {
                // Cruce de dos dimensiones en una sola consulta (tabla dinámica, cuadrícula, Sankey).
                if (spec.dimension2().expr() != null && !spec.dimension2().expr().isBlank()) return null;
                int d2i = cols.indexOf(spec.dimension2().field());
                if (d2i < 0) return new QueryResult(List.of(), List.of(), null, List.of());
                StringBuilder s2 = new StringBuilder("SELECT CAST(").append(dim).append(" AS VARCHAR) AS __l, CAST(")
                        .append(ident(spec.dimension2().field())).append(" AS VARCHAR) AS __l2");
                for (int i = 0; i < aggs.size(); i++) s2.append(", ").append(aggs.get(i)).append(" AS __m").append(i);
                s2.append(" FROM ").append(src).append(where).append(" GROUP BY 1, 2 ORDER BY 1, 2 LIMIT ").append(MAX_CELLS);
                java.util.LinkedHashMap<String, Integer> i1 = new java.util.LinkedHashMap<>(), i2 = new java.util.LinkedHashMap<>();
                List<Object[]> cells = new ArrayList<>();
                try (ResultSet rs = st.executeQuery(s2.toString())) {
                    while (rs.next()) {
                        String a = rs.getString(1), b = rs.getString(2);
                        i1.putIfAbsent(a, i1.size()); i2.putIfAbsent(b, i2.size());
                        double[] vs = new double[aggs.size()];
                        for (int i = 0; i < vs.length; i++) vs[i] = rs.getDouble(i + 3);
                        cells.add(new Object[]{i1.get(a), i2.get(b), vs});
                    }
                }
                List<List<List<Double>>> matrix = new ArrayList<>();
                for (int mi = 0; mi < aggs.size(); mi++) {
                    List<List<Double>> mm = new ArrayList<>();
                    for (int i = 0; i < i1.size(); i++) { List<Double> row = new ArrayList<>(); for (int j = 0; j < i2.size(); j++) row.add(null); mm.add(row); }
                    for (Object[] c2 : cells) mm.get((Integer) c2[0]).set((Integer) c2[1], ((double[]) c2[2])[mi]);
                    matrix.add(mm);
                }
                // Totales por valor de la 1.ª dimensión (los agregados no son aditivos: se calculan aparte).
                StringBuilder s1 = new StringBuilder("SELECT CAST(").append(dim).append(" AS VARCHAR) AS __l");
                for (int i = 0; i < aggs.size(); i++) s1.append(", ").append(aggs.get(i)).append(" AS __m").append(i);
                s1.append(" FROM ").append(src).append(where).append(" GROUP BY 1");
                List<List<Double>> totals = new ArrayList<>();
                for (int i = 0; i < aggs.size(); i++) { List<Double> t = new ArrayList<>(); for (int k = 0; k < i1.size(); k++) t.add(0.0); totals.add(t); }
                try (ResultSet rs = st.executeQuery(s1.toString())) {
                    while (rs.next()) {
                        Integer k = i1.get(rs.getString(1));
                        if (k != null) for (int i = 0; i < aggs.size(); i++) totals.get(i).set(k, rs.getDouble(i + 2));
                    }
                }
                List<SeriesOut> ser = new ArrayList<>();
                for (int i = 0; i < measures.size(); i++) {
                    MeasureSpec m = measures.get(i);
                    String label = m.label() != null && !m.label().isBlank() ? m.label()
                            : displays != null && displays.get(m.field()) != null && !displays.get(m.field()).isBlank() ? displays.get(m.field()) : m.field();
                    ser.add(new SeriesOut(label, totals.get(i)));
                }
                return new QueryResult(new ArrayList<Object>(i1.keySet()), totals.get(0), null, ser, new ArrayList<Object>(i2.keySet()), matrix);
            }
            boolean dateDim = di < types.size() && "date".equals(types.get(di));
            StringBuilder sql = new StringBuilder("SELECT CAST(").append(dim).append(" AS VARCHAR) AS __l");
            for (int i = 0; i < aggs.size(); i++) sql.append(", ").append(aggs.get(i)).append(" AS __m").append(i);
            sql.append(" FROM ").append(src).append(where).append(" GROUP BY 1 ORDER BY ")
               .append(dateDim ? "1" : "__m0 DESC").append(" LIMIT ").append(MAX_GROUPS);
            List<Object> labels = new ArrayList<>();
            List<List<Double>> values = new ArrayList<>();
            for (int i = 0; i < aggs.size(); i++) values.add(new ArrayList<>());
            try (ResultSet rs = st.executeQuery(sql.toString())) {
                while (rs.next()) {
                    labels.add(rs.getString(1));
                    for (int i = 0; i < aggs.size(); i++) values.get(i).add(rs.getDouble(i + 2));
                }
            }
            List<SeriesOut> series = new ArrayList<>();
            for (int i = 0; i < measures.size(); i++) {
                MeasureSpec m = measures.get(i);
                String label = m.label() != null && !m.label().isBlank() ? m.label()
                        : displays != null && displays.get(m.field()) != null && !displays.get(m.field()).isBlank() ? displays.get(m.field()) : m.field();
                series.add(new SeriesOut(label, values.get(i)));
            }
            return new QueryResult(labels, values.get(0), null, series);
        }
    }

    /** Valores distintos de un campo (panel de filtros) sobre todas las filas, con su frecuencia. */
    public List<Map<String, Object>> values(String appId, String tableId, String field, Map<String, List<Object>> selections, int limit) throws SQLException {
        Map<String, Object> meta = meta(appId, tableId);
        @SuppressWarnings("unchecked") List<String> cols = (List<String>) meta.getOrDefault("columns", List.of());
        if (!cols.contains(field)) return List.of();
        String sql = "SELECT CAST(" + ident(field) + " AS VARCHAR) AS v, count(*) AS n FROM " + source(appId, tableId)
                + where(selections, cols) + " GROUP BY 1 ORDER BY 1 LIMIT " + Math.max(1, limit);
        List<Map<String, Object>> out = new ArrayList<>();
        try (Connection c = connection(); Statement st = c.createStatement(); ResultSet rs = st.executeQuery(sql)) {
            while (rs.next()) {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("value", rs.getString(1));
                m.put("count", rs.getLong(2));
                out.add(m);
            }
        }
        return out;
    }

    private static String where(Map<String, List<Object>> selections, List<String> cols) {
        if (selections == null || selections.isEmpty()) return "";
        List<String> parts = new ArrayList<>();
        for (var e : selections.entrySet()) {
            if (!cols.contains(e.getKey()) || e.getValue() == null || e.getValue().isEmpty()) continue;
            List<String> vals = new ArrayList<>();
            boolean hasNull = false;
            for (Object v : e.getValue()) { if (v == null) hasNull = true; else vals.add("'" + sqlStr(String.valueOf(v)) + "'"); }
            String col = "CAST(" + ident(e.getKey()) + " AS VARCHAR)";
            String cond = vals.isEmpty() ? "FALSE" : col + " IN (" + String.join(",", vals) + ")";
            parts.add(hasNull ? "(" + cond + " OR " + ident(e.getKey()) + " IS NULL)" : cond);
        }
        return parts.isEmpty() ? "" : " WHERE " + String.join(" AND ", parts);
    }

    private static String ident(String name) { return "\"" + name.replace("\"", "\"\"") + "\""; }

    private static String sqlStr(String s) { return s.replace("'", "''"); }
}
