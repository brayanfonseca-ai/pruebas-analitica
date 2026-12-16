package io.datasense.engine.connect;

import io.datasense.engine.DataFrame;

import org.springframework.stereotype.Component;

import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.athena.AthenaClient;
import software.amazon.awssdk.services.athena.model.Column;
import software.amazon.awssdk.services.athena.model.ColumnInfo;
import software.amazon.awssdk.services.athena.model.Database;
import software.amazon.awssdk.services.athena.model.ListDatabasesRequest;
import software.amazon.awssdk.services.athena.model.ListDatabasesResponse;
import software.amazon.awssdk.services.athena.model.ListTableMetadataRequest;
import software.amazon.awssdk.services.athena.model.ListTableMetadataResponse;
import software.amazon.awssdk.services.athena.model.TableMetadata;
import software.amazon.awssdk.services.athena.model.Datum;
import software.amazon.awssdk.services.athena.model.GetQueryExecutionRequest;
import software.amazon.awssdk.services.athena.model.GetQueryExecutionResponse;
import software.amazon.awssdk.services.athena.model.GetQueryResultsRequest;
import software.amazon.awssdk.services.athena.model.GetQueryResultsResponse;
import software.amazon.awssdk.services.athena.model.QueryExecutionContext;
import software.amazon.awssdk.services.athena.model.QueryExecutionState;
import software.amazon.awssdk.services.athena.model.ResultConfiguration;
import software.amazon.awssdk.services.athena.model.Row;
import software.amazon.awssdk.services.athena.model.StartQueryExecutionRequest;

import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.S3Exception;

import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVParser;
import org.apache.commons.csv.CSVRecord;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Conector REAL a Amazon Athena (AWS SDK v2). {@code test()} ejecuta
 * 'SELECT 1' (StartQueryExecution + polling de GetQueryExecution) para validar
 * región/workgroup/outputLocation/credenciales; {@code load()} ejecuta la query
 * indicada y mapea el ResultSet a un {@link DataFrame}. Cliente perezoso por
 * invocación.
 */
@Component
public class AthenaExecutor implements ConnectionExecutor {

    @Override
    public String type() {
        return "athena";
    }

    private AthenaClient client(Map<String, Object> config) {
        return AthenaClient.builder()
                .region(Region.of(AwsSupport.region(config)))
                .credentialsProvider(AwsSupport.credentials(config))
                .build();
    }

    private long timeoutMs(Map<String, Object> config) {
        String t = AwsSupport.str(config.get("queryTimeout"));
        try {
            long v = Long.parseLong(t.trim());
            if (v > 0) return v * 1000L;
        } catch (Exception ignored) {}
        return 30_000L;
    }

    /** Sustituto de Athena para desarrollo y pruebas (solo con DATASENSE_DIRECT_SIMULATOR); en producción es null o inactivo. */
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private io.datasense.engine.direct.LocalDirectRunner simulator;

    private boolean simulated() { return simulator != null && simulator.active(); }

    @Override
    public ExecResult test(Map<String, Object> config) {
        if (simulated()) return ExecResult.ok("Conexión Athena SIMULADA (DuckDB local): no se consulta Athena.");
        try (AthenaClient athena = client(config)) {
            String execId = startQuery(athena, config, "SELECT 1");
            QueryExecutionState state = waitFor(athena, execId, timeoutMs(config));
            if (state == QueryExecutionState.SUCCEEDED) {
                return ExecResult.ok("Conexión Athena correcta: 'SELECT 1' ejecutado (workgroup '"
                        + AwsSupport.str(config.get("workgroup")) + "').");
            }
            GetQueryExecutionResponse r = athena.getQueryExecution(
                    GetQueryExecutionRequest.builder().queryExecutionId(execId).build());
            String reason = r.queryExecution().status().stateChangeReason();
            return ExecResult.fail("Athena " + state + (reason == null ? "" : ": " + reason));
        } catch (Exception e) {
            return ExecResult.fail(S3Executor.awsMessage(e));
        }
    }

    @Override
    public DataFrame load(Map<String, Object> config, Map<String, Object> params) throws Exception {
        Map<String, Object> p = params == null ? Map.of() : params;
        if (AwsSupport.str(p.get("query")).isBlank() && AwsSupport.str(p.get("table")).isBlank()) {
            throw new IllegalArgumentException("Indica 'query' o 'table' para cargar desde Athena.");
        }
        // Mismo SQL que muestra el script: modo (todo/parcial/muestra) + poda de columnas.
        String query = LoadScripts.sqlFor("athena", config, p);
        if (simulated()) return simulator.load(query, maxRows(p));
        try (AthenaClient athena = client(config)) {
            String execId = startQuery(athena, config, query);
            QueryExecutionState state = waitFor(athena, execId, timeoutMs(config));
            if (state != QueryExecutionState.SUCCEEDED) {
                GetQueryExecutionResponse r = athena.getQueryExecution(
                        GetQueryExecutionRequest.builder().queryExecutionId(execId).build());
                String reason = r.queryExecution().status().stateChangeReason();
                throw new IllegalStateException("Athena " + state + (reason == null ? "" : ": " + reason));
            }
            int max = maxRows(p);
            // Carga completa: el CSV que Athena deja en S3 baja ~7 veces más rápido que paginar de a 1000 filas.
            // La vista previa (max > 0) trae pocas filas: una sola página basta.
            if (max == 0) {
                DataFrame df = fromS3(config, athena, execId);
                if (df != null) return df;
            }
            return readResults(athena, execId, max);
        }
    }

    /**
     * Lee el resultado desde el CSV que Athena escribió en el bucket de resultados del workgroup. {@code null} si la
     * credencial no puede leerlo (403/404): entonces se pagina con GetQueryResults.
     */
    private DataFrame fromS3(Map<String, Object> config, AthenaClient athena, String execId) throws IOException {
        GetQueryExecutionResponse q = athena.getQueryExecution(GetQueryExecutionRequest.builder().queryExecutionId(execId).build());
        String loc = q.queryExecution().resultConfiguration() == null ? "" : AwsSupport.str(q.queryExecution().resultConfiguration().outputLocation());
        if (!loc.startsWith("s3://")) return null;
        URI u = URI.create(loc);
        try (S3Client s3 = S3Client.builder().region(Region.of(AwsSupport.region(config))).credentialsProvider(AwsSupport.credentials(config)).build();
             ResponseInputStream<GetObjectResponse> in = s3.getObject(GetObjectRequest.builder().bucket(u.getHost()).key(u.getPath().replaceFirst("^/", "")).build());
             CSVParser parser = CSVFormat.DEFAULT.parse(new InputStreamReader(new BufferedInputStream(in, 1 << 16), StandardCharsets.UTF_8))) {
            List<String> columns = null;
            List<List<String>> rows = new ArrayList<>();
            for (CSVRecord rec : parser) {
                List<String> values = new ArrayList<>(rec.size());
                // Athena escribe los nulos como campo vacío: igual que GetQueryResults, quedan en null.
                for (int i = 0; i < rec.size(); i++) { String v = rec.get(i); values.add(v.isEmpty() ? null : v); }
                if (columns == null) columns = values;
                else rows.add(values);
            }
            return columns == null ? null : new DataFrame(columns, rows);
        } catch (S3Exception e) {
            if (e.statusCode() == 403 || e.statusCode() == 404) return null;
            throw e;
        }
    }

    /** Avance de una exportación por segmentos (big data). */
    public interface UnloadProgress {
        void step(String message);
        void segments(int done, int total, long bytes);
        boolean cancelled();
    }

    /**
     * Big data: exporta la consulta completa con {@code UNLOAD … WITH (format='PARQUET')}. Athena la escribe en varios
     * archivos Parquet (segmentos) en el bucket de resultados; se descargan uno a uno a {@code destDir} sin pasar por
     * memoria y se borran de S3. No hay tope de filas: el límite es el disco del servidor.
     *
     * @return archivos descargados
     */
    public List<java.nio.file.Path> unload(Map<String, Object> config, Map<String, Object> params, String jobId,
                                           java.nio.file.Path destDir, UnloadProgress progress) throws Exception {
        Map<String, Object> p = new LinkedHashMap<>(params == null ? Map.of() : params);
        p.put("mode", "all");
        p.remove("limit");
        String sql = LoadScripts.sqlFor("athena", config, p);
        if (sql.isBlank()) throw new IllegalArgumentException("Indica 'query' o 'table' para cargar desde Athena.");
        java.nio.file.Files.createDirectories(destDir);
        if (simulated()) {
            // Simulador: el mismo SQL en DuckDB exportado a un segmento Parquet (no hay S3 ni UNLOAD).
            progress.step("Simulador: exportando la consulta a Parquet…");
            java.nio.file.Path f = destDir.resolve("segmento-00000.parquet");
            simulator.exportParquet(sql, f);
            progress.segments(1, 1, java.nio.file.Files.size(f));
            return List.of(f);
        }
        try (AthenaClient athena = client(config);
             S3Client s3 = S3Client.builder().region(Region.of(AwsSupport.region(config))).credentialsProvider(AwsSupport.credentials(config)).build()) {
            // Carpeta de trabajo junto a los resultados del workgroup (la credencial ya puede escribir ahí).
            String base = AwsSupport.str(config.get("s3Output"));
            if (base.isBlank()) base = AwsSupport.str(config.get("outputLocation"));
            if (base.isBlank()) {
                String probe = startQuery(athena, config, "SELECT 1");
                waitFor(athena, probe, timeoutMs(config));
                String loc = AwsSupport.str(athena.getQueryExecution(GetQueryExecutionRequest.builder().queryExecutionId(probe).build())
                        .queryExecution().resultConfiguration().outputLocation());
                base = loc.substring(0, loc.lastIndexOf('/') + 1);
            }
            if (!base.startsWith("s3://")) throw new IllegalStateException("La conexión Athena no tiene bucket de resultados (s3Output).");
            if (!base.endsWith("/")) base += "/";

            // Segmentación por particiones: el workgroup puede limitar los bytes escaneados por consulta, así que una
            // tabla particionada se exporta partición a partición (cada consulta lee solo la suya).
            List<String> filters = partitionFilters(athena, config, p, progress);
            if (filters.isEmpty()) filters = List.of("");
            List<java.nio.file.Path> files = new ArrayList<>();
            long[] bytes = {0};
            int seg = 0;
            for (int i = 0; i < filters.size(); i++) {
                if (progress.cancelled()) throw new java.util.concurrent.CancellationException("Carga cancelada.");
                String where = filters.get(i);
                String part = filters.size() > 1 ? " (bloque " + (i + 1) + " de " + filters.size() + ")" : "";
                String q = where.isEmpty() ? sql : "SELECT * FROM (" + sql + ") t WHERE " + where;
                String target = base + "protheo-unload/" + jobId + "/b" + (i + 1) + "/";
                progress.step("Athena está exportando la tabla en segmentos Parquet" + part + "…");
                String execId = startQuery(athena, config, "UNLOAD (" + q + ") TO '" + target + "' WITH (format = 'PARQUET', compression = 'SNAPPY')");
                waitUnload(athena, execId, progress, where);
                URI tu = URI.create(target);
                String bucket = tu.getHost(), prefix = tu.getPath().replaceFirst("^/", "");
                List<String> keys = new ArrayList<>();
                String token = null;
                do {
                    var resp = s3.listObjectsV2(software.amazon.awssdk.services.s3.model.ListObjectsV2Request.builder()
                            .bucket(bucket).prefix(prefix).continuationToken(token).build());
                    for (var o : resp.contents()) if (o.size() > 0) keys.add(o.key());
                    token = resp.isTruncated() ? resp.nextContinuationToken() : null;
                } while (token != null);
                for (String key : keys) {
                    if (progress.cancelled()) throw new java.util.concurrent.CancellationException("Carga cancelada.");
                    java.nio.file.Path f = destDir.resolve(String.format("segmento-%05d.parquet", ++seg));
                    java.nio.file.Files.deleteIfExists(f);
                    s3.getObject(GetObjectRequest.builder().bucket(bucket).key(key).build(), f);
                    bytes[0] += java.nio.file.Files.size(f);
                    files.add(f);
                    progress.segments(seg, Math.max(seg, keys.size()), bytes[0]);
                    progress.step("Descargando segmentos: " + seg + part);
                    try { s3.deleteObject(b -> b.bucket(bucket).key(key)); } catch (Exception ignored) {}
                }
            }
            if (files.isEmpty()) throw new IllegalStateException("La consulta no devolvió filas.");
            progress.segments(files.size(), files.size(), bytes[0]);
            return files;
        }
    }

    /** Espera un UNLOAD; traduce el límite de bytes del workgroup a un mensaje que diga qué hacer. */
    private void waitUnload(AthenaClient athena, String execId, UnloadProgress progress, String where) throws InterruptedException {
        long deadline = System.currentTimeMillis() + 3 * 3600_000L;
        while (true) {
            var st = athena.getQueryExecution(GetQueryExecutionRequest.builder().queryExecutionId(execId).build()).queryExecution().status();
            QueryExecutionState state = st.state();
            if (state == QueryExecutionState.SUCCEEDED) return;
            if (state == QueryExecutionState.FAILED || state == QueryExecutionState.CANCELLED) {
                String reason = AwsSupport.str(st.stateChangeReason());
                if (reason.toLowerCase().contains("bytes scanned limit"))
                    throw new IllegalStateException("El workgroup de Athena limita los datos que puede leer una consulta y "
                            + (where.isEmpty() ? "la tabla no está particionada (o se usó una consulta propia), así que no se puede dividir sola. "
                                    + "Usa una consulta SQL propia que traiga un periodo, o pide al administrador de AWS que suba el límite «Bytes scanned per query» del workgroup."
                                    : "un solo bloque (" + where + ") ya supera ese límite. Pide al administrador de AWS que suba el límite «Bytes scanned per query» del workgroup."));
                throw new IllegalStateException("Athena " + state + (reason.isEmpty() ? "" : ": " + reason));
            }
            if (progress.cancelled()) {
                athena.stopQueryExecution(b -> b.queryExecutionId(execId));
                throw new java.util.concurrent.CancellationException("Carga cancelada.");
            }
            if (System.currentTimeMillis() > deadline) throw new IllegalStateException("Athena tardó más de 3 horas exportando un bloque.");
            Thread.sleep(2000L);
        }
    }

    /**
     * Filtros WHERE para exportar una tabla particionada por bloques (p. ej. {@code "year" = '2024' AND "month" = '05'}).
     * Agrupa por las dos primeras claves de partición. Vacío si es una consulta propia o la tabla no está particionada.
     */
    private List<String> partitionFilters(AthenaClient athena, Map<String, Object> config, Map<String, Object> p, UnloadProgress progress) {
        String table = AwsSupport.str(p.get("table"));
        if (!AwsSupport.str(p.get("query")).isBlank() || table.isBlank()) return List.of();
        String db = AwsSupport.str(p.get("database"));
        if (db.isBlank()) db = AwsSupport.str(config.get("database"));
        String catalog = AwsSupport.str(config.get("dataSource"));
        if (catalog.isBlank()) catalog = "AwsDataCatalog";
        List<software.amazon.awssdk.services.athena.model.Column> keys;
        try {
            String tb = table.replace("\"", "");
            if (tb.contains(".")) { db = tb.substring(0, tb.indexOf('.')); tb = tb.substring(tb.indexOf('.') + 1); }
            final String fdb = db, ftb = tb, fcat = catalog;
            keys = athena.getTableMetadata(b -> b.catalogName(fcat).databaseName(fdb).tableName(ftb)).tableMetadata().partitionKeys();
        } catch (Exception e) { return List.of(); }
        if (keys == null || keys.isEmpty()) return List.of();
        int use = Math.min(2, keys.size());
        progress.step("La tabla está particionada por " + keys.stream().map(software.amazon.awssdk.services.athena.model.Column::name).toList()
                + ": se exporta por bloques…");
        java.util.LinkedHashSet<String> out = new java.util.LinkedHashSet<>();
        try {
            String execId = startQuery(athena, config, "SHOW PARTITIONS " + quote(db) + "." + quote(table.replace("\"", "").replaceFirst("^[^.]+\\.", "")));
            if (waitFor(athena, execId, timeoutMs(config)) != QueryExecutionState.SUCCEEDED) return List.of();
            String token = null;
            do {
                var r = athena.getQueryResults(GetQueryResultsRequest.builder().queryExecutionId(execId).nextToken(token).maxResults(1000).build());
                for (Row row : r.resultSet().rows()) {
                    String spec = row.data().isEmpty() ? "" : AwsSupport.str(row.data().get(0).varCharValue());
                    String[] parts = spec.split("/");
                    if (parts.length < use) continue;
                    List<String> conds = new ArrayList<>();
                    for (int k = 0; k < use; k++) {
                        String[] kv = parts[k].split("=", 2);
                        if (kv.length < 2) { conds.clear(); break; }
                        String type = AwsSupport.str(keys.get(k).type()).toLowerCase();
                        String val = kv[1];
                        boolean numeric = type.matches("(tinyint|smallint|int|integer|bigint|double|float|decimal.*)") && val.matches("-?\\d+(\\.\\d+)?");
                        conds.add("\"" + kv[0].replace("\"", "") + "\" = " + (numeric ? val : "'" + val.replace("'", "''") + "'"));
                    }
                    if (!conds.isEmpty()) out.add(String.join(" AND ", conds));
                }
                token = r.nextToken();
            } while (token != null);
        } catch (Exception e) { return List.of(); }
        return new ArrayList<>(out);
    }

    /** {@code SELECT count(*) FROM (consulta de la extracción) t} en Athena: tarda segundos y no descarga filas. */
    @Override
    public long count(Map<String, Object> config, Map<String, Object> params) {
        String sql = LoadScripts.sqlFor("athena", config, params == null ? Map.of() : params);
        if (sql.isBlank()) return -1;
        if (simulated()) return simulator.count(sql);
        try (AthenaClient athena = client(config)) {
            String execId = startQuery(athena, config, "SELECT count(*) FROM (" + sql + ") t");
            if (waitFor(athena, execId, timeoutMs(config)) != QueryExecutionState.SUCCEEDED) return -1;
            List<Row> rows = athena.getQueryResults(GetQueryResultsRequest.builder().queryExecutionId(execId).maxResults(2).build())
                    .resultSet().rows();
            return rows.size() > 1 ? Long.parseLong(rows.get(1).data().get(0).varCharValue()) : 0;
        }
    }

    /** Tope de filas a leer del resultado (vista previa); 0 = todas. */
    private static int maxRows(Map<String, Object> p) {
        try {
            int v = Integer.parseInt(AwsSupport.str(p.get("maxRows")).trim());
            return Math.max(0, v);
        } catch (Exception ignored) {
            return 0;
        }
    }

    /**
     * Sin {@code database}: lista las bases del catálogo. Con {@code database}:
     * lista sus tablas (con columnas y tipos) vía ListTableMetadata.
     */
    @Override
    public Map<String, Object> browse(Map<String, Object> config, Map<String, Object> params) {
        Map<String, Object> p = params == null ? Map.of() : params;
        String catalog = AwsSupport.str(config.get("dataSource"));
        if (catalog.isBlank()) catalog = "AwsDataCatalog";
        String database = AwsSupport.str(p.get("database"));
        if (simulated()) return simulator.browse(database);
        try (AthenaClient athena = client(config)) {
            List<Map<String, Object>> items = new ArrayList<>();
            if (database.isBlank()) {
                String token = null;
                do {
                    ListDatabasesRequest.Builder b = ListDatabasesRequest.builder().catalogName(catalog).maxResults(50);
                    if (token != null) b.nextToken(token);
                    ListDatabasesResponse r = athena.listDatabases(b.build());
                    for (Database d : r.databaseList()) items.add(new LinkedHashMap<>(Map.of("name", d.name(), "type", "database")));
                    token = r.nextToken();
                } while (token != null && items.size() < 1000);
                return Map.of("level", "databases", "catalog", catalog,
                        "defaultDatabase", AwsSupport.str(config.get("database")), "items", items);
            }
            String token = null;
            do {
                ListTableMetadataRequest.Builder b = ListTableMetadataRequest.builder()
                        .catalogName(catalog).databaseName(database).maxResults(50);
                if (token != null) b.nextToken(token);
                ListTableMetadataResponse r = athena.listTableMetadata(b.build());
                for (TableMetadata t : r.tableMetadataList()) {
                    List<Map<String, Object>> cols = new ArrayList<>();
                    for (Column c : t.columns()) cols.add(Map.of("name", c.name(), "type", c.type() == null ? "" : c.type()));
                    for (Column c : t.partitionKeys()) cols.add(Map.of("name", c.name(), "type", (c.type() == null ? "" : c.type()) + " (partición)"));
                    Map<String, Object> it = new LinkedHashMap<>();
                    it.put("name", t.name());
                    it.put("type", t.tableType() == null ? "TABLE" : t.tableType());
                    it.put("columns", cols);
                    items.add(it);
                }
                token = r.nextToken();
            } while (token != null && items.size() < 1000);
            return Map.of("level", "tables", "catalog", catalog, "database", database, "items", items);
        }
    }

    /**
     * SELECT que se ejecuta cuando se elige una tabla (sin consulta propia):
     * {@code SELECT * FROM "db"."tabla" LIMIT n}. La base sale de los params
     * (selector) o de la config de la conexión. Identificadores entre comillas
     * dobles (Athena admite guiones en nombres de base, p. ej. analitica-landing).
     */
    public static String selectFor(Map<String, Object> config, Map<String, Object> p) {
        String table = AwsSupport.str(p.get("table"));
        String db = AwsSupport.str(p.get("database"));
        if (db.isBlank()) db = AwsSupport.str(config.get("database"));
        String qualified = db.isBlank() ? quote(table) : quote(db) + "." + quote(table);
        return "SELECT * FROM " + qualified + " LIMIT " + rowLimitOf(p);
    }

    private static String quote(String id) {
        String t = id.trim();
        if (t.startsWith("\"") && t.endsWith("\"")) return t;
        return "\"" + t.replace("\"", "\"\"") + "\"";
    }

    static int rowLimitOf(Map<String, Object> params) {
        String l = AwsSupport.str(params.get("limit"));
        try {
            int v = Integer.parseInt(l.trim());
            if (v > 0) return v;
        } catch (Exception ignored) {}
        return 1000;
    }

    private String startQuery(AthenaClient athena, Map<String, Object> config, String sql) {
        QueryExecutionContext.Builder ctx = QueryExecutionContext.builder();
        String database = AwsSupport.str(config.get("database"));
        String catalog = AwsSupport.str(config.get("dataSource"));
        if (!database.isBlank()) ctx.database(database);
        if (!catalog.isBlank()) ctx.catalog(catalog);

        StartQueryExecutionRequest.Builder req = StartQueryExecutionRequest.builder()
                .queryString(sql)
                .queryExecutionContext(ctx.build());

        String workgroup = AwsSupport.str(config.get("workgroup"));
        if (!workgroup.isBlank()) req.workGroup(workgroup);

        String s3Output = AwsSupport.str(config.get("s3Output"));
        if (s3Output.isBlank()) s3Output = AwsSupport.str(config.get("outputLocation"));
        if (!s3Output.isBlank()) {
            req.resultConfiguration(ResultConfiguration.builder().outputLocation(s3Output).build());
        }
        return athena.startQueryExecution(req.build()).queryExecutionId();
    }

    private QueryExecutionState waitFor(AthenaClient athena, String execId, long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (true) {
            GetQueryExecutionResponse r = athena.getQueryExecution(
                    GetQueryExecutionRequest.builder().queryExecutionId(execId).build());
            QueryExecutionState state = r.queryExecution().status().state();
            if (state == QueryExecutionState.SUCCEEDED
                    || state == QueryExecutionState.FAILED
                    || state == QueryExecutionState.CANCELLED) {
                return state;
            }
            if (System.currentTimeMillis() > deadline) {
                throw new IllegalStateException("Athena: timeout esperando el resultado de la consulta.");
            }
            try {
                Thread.sleep(800L);
            } catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrumpido esperando a Athena.");
            }
        }
    }

    private DataFrame readResults(AthenaClient athena, String execId, int maxRows) {
        List<String> columns = new ArrayList<>();
        List<List<String>> rows = new ArrayList<>();
        String token = null;
        boolean first = true;
        do {
            if (maxRows > 0 && rows.size() >= maxRows) break;
            GetQueryResultsRequest.Builder rb = GetQueryResultsRequest.builder()
                    .queryExecutionId(execId).maxResults(1000);
            if (token != null) rb.nextToken(token);
            GetQueryResultsResponse res = athena.getQueryResults(rb.build());

            if (columns.isEmpty()) {
                for (ColumnInfo ci : res.resultSet().resultSetMetadata().columnInfo()) {
                    columns.add(ci.name());
                }
            }
            List<Row> page = res.resultSet().rows();
            for (int i = 0; i < page.size(); i++) {
                // La primera fila del primer page son las cabeceras: se omite.
                if (first && i == 0) continue;
                List<String> values = new ArrayList<>(columns.size());
                for (Datum d : page.get(i).data()) values.add(d.varCharValue());
                rows.add(values);
            }
            first = false;
            token = res.nextToken();
        } while (token != null);
        if (maxRows > 0 && rows.size() > maxRows) rows = new ArrayList<>(rows.subList(0, maxRows));
        return new DataFrame(columns, rows);
    }
}
