package io.datasense.engine.connect;

import io.datasense.engine.direct.DirectException;
import io.datasense.engine.direct.DirectException.Kind;
import io.datasense.engine.direct.DirectRunner;

import jakarta.annotation.PreDestroy;

import org.springframework.stereotype.Component;

import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.athena.AthenaClient;
import software.amazon.awssdk.services.athena.model.AthenaException;
import software.amazon.awssdk.services.athena.model.ColumnInfo;
import software.amazon.awssdk.services.athena.model.Datum;
import software.amazon.awssdk.services.athena.model.GetQueryExecutionRequest;
import software.amazon.awssdk.services.athena.model.GetQueryResultsRequest;
import software.amazon.awssdk.services.athena.model.GetQueryResultsResponse;
import software.amazon.awssdk.services.athena.model.InvalidRequestException;
import software.amazon.awssdk.services.athena.model.QueryExecution;
import software.amazon.awssdk.services.athena.model.QueryExecutionContext;
import software.amazon.awssdk.services.athena.model.QueryExecutionState;
import software.amazon.awssdk.services.athena.model.ResultConfiguration;
import software.amazon.awssdk.services.athena.model.ResultReuseByAgeConfiguration;
import software.amazon.awssdk.services.athena.model.ResultReuseConfiguration;
import software.amazon.awssdk.services.athena.model.Row;
import software.amazon.awssdk.services.athena.model.StartQueryExecutionRequest;
import software.amazon.awssdk.services.athena.model.StopQueryExecutionRequest;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * Cliente de Athena de la consulta directa: una consulta de agregación por llamada, con espera creciente, tiempo
 * máximo (se cancela en Athena), reutilización de resultados del workgroup y traducción de los errores típicos
 * (límite de bytes del workgroup, límite de consultas simultáneas) a mensajes en español.
 *
 * <p>Los clientes del SDK se reutilizan por conexión (crearlos es caro) y se reemplazan si la configuración cambia.
 */
@Component
public class AthenaDirectRunner implements DirectRunner {

    private record Held(int hash, AthenaClient client) {}

    private final Map<String, Held> clients = new ConcurrentHashMap<>();
    /** Conexiones cuyo workgroup no define ubicación de salida: ahí hay que enviarla y la reutilización no aplica. */
    private final java.util.Set<String> needsOutput = ConcurrentHashMap.newKeySet();

    private static final Pattern BYTES_LIMIT = Pattern.compile(
            "(?i)(bytes?[ _-]?scanned.*(limit|exceed)|(limit|exceed|more than).*bytes?[ _-]?scanned|scanned more than|data usage (control|limit)|per[- ]query.*limit)");

    @Override public String name() { return "Athena"; }

    private synchronized AthenaClient client(String connId, Map<String, Object> config) {
        int h = config.hashCode();
        Held cur = clients.get(connId);
        if (cur != null && cur.hash == h) return cur.client;
        if (cur != null) cur.client.close();
        AthenaClient c = AthenaClient.builder().region(Region.of(AwsSupport.region(config)))
                .credentialsProvider(AwsSupport.credentials(config)).build();
        clients.put(connId, new Held(h, c));
        return c;
    }

    @PreDestroy
    void close() { clients.values().forEach(h -> { try { h.client.close(); } catch (RuntimeException ignored) {} }); clients.clear(); }

    @Override
    public Result run(String connId, Map<String, Object> config, String sql, Options o) {
        AthenaClient athena = client(connId, config);
        String execId = null;
        try {
            execId = start(athena, connId, config, sql, o.reuseMinutes());
            QueryExecution q = waitFor(athena, execId, o.timeoutMs());
            QueryExecutionState state = q.status().state();
            if (state != QueryExecutionState.SUCCEEDED) throw failure(config, state, q.status().stateChangeReason());
            long bytes = q.statistics() == null || q.statistics().dataScannedInBytes() == null ? 0 : q.statistics().dataScannedInBytes();
            long ms = q.statistics() == null || q.statistics().totalExecutionTimeInMillis() == null ? 0 : q.statistics().totalExecutionTimeInMillis();
            boolean reused = q.statistics() != null && q.statistics().resultReuseInformation() != null
                    && Boolean.TRUE.equals(q.statistics().resultReuseInformation().reusedPreviousResult());
            return read(athena, execId, o.maxRows(), bytes, ms, reused);
        } catch (AthenaException e) {
            throw translate(config, e);
        }
    }

    private String start(AthenaClient athena, String connId, Map<String, Object> config, String sql, int reuseMinutes) {
        QueryExecutionContext.Builder ctx = QueryExecutionContext.builder();
        String database = AwsSupport.str(config.get("database"));
        String catalog = AwsSupport.str(config.get("dataSource"));
        if (!database.isBlank()) ctx.database(database);
        if (!catalog.isBlank()) ctx.catalog(catalog);
        String output = AwsSupport.str(config.get("s3Output"));
        if (output.isBlank()) output = AwsSupport.str(config.get("outputLocation"));
        boolean reuse = reuseMinutes > 0;
        // Con ubicación de salida propia Athena desactiva la reutilización. Primero se intenta sin ella (el workgroup
        // suele imponer la suya); si el workgroup no la define, se envía y se recuerda.
        boolean sendOutput = !output.isBlank() && (!reuse || needsOutput.contains(connId));
        StartQueryExecutionRequest.Builder req = StartQueryExecutionRequest.builder().queryString(sql).queryExecutionContext(ctx.build());
        String workgroup = AwsSupport.str(config.get("workgroup"));
        if (!workgroup.isBlank()) req.workGroup(workgroup);
        if (sendOutput) req.resultConfiguration(ResultConfiguration.builder().outputLocation(output).build());
        else if (reuse) req.resultReuseConfiguration(ResultReuseConfiguration.builder().resultReuseByAgeConfiguration(
                ResultReuseByAgeConfiguration.builder().enabled(true).maxAgeInMinutes(Math.min(reuseMinutes, 10080)).build()).build());
        try {
            return athena.startQueryExecution(req.build()).queryExecutionId();
        } catch (InvalidRequestException e) {
            String m = String.valueOf(e.getMessage()).toLowerCase();
            if (!sendOutput && !output.isBlank() && m.contains("output location")) {
                needsOutput.add(connId);
                req.resultReuseConfiguration((ResultReuseConfiguration) null)
                   .resultConfiguration(ResultConfiguration.builder().outputLocation(output).build());
                return athena.startQueryExecution(req.build()).queryExecutionId();
            }
            throw e;
        }
    }

    private QueryExecution waitFor(AthenaClient athena, String execId, long timeoutMs) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        long pause = 250;
        while (true) {
            QueryExecution q = athena.getQueryExecution(GetQueryExecutionRequest.builder().queryExecutionId(execId).build()).queryExecution();
            QueryExecutionState s = q.status().state();
            if (s == QueryExecutionState.SUCCEEDED || s == QueryExecutionState.FAILED || s == QueryExecutionState.CANCELLED) return q;
            if (System.currentTimeMillis() > deadline) {
                try { athena.stopQueryExecution(StopQueryExecutionRequest.builder().queryExecutionId(execId).build()); } catch (RuntimeException ignored) {}
                throw new DirectException(Kind.TIMEOUT, "Athena tardó más de " + (timeoutMs / 1000) + " s y la consulta se canceló. "
                        + "Filtra por una partición (año, mes) o reduce las dimensiones del objeto.");
            }
            try { Thread.sleep(pause); }
            catch (InterruptedException ie) {
                Thread.currentThread().interrupt();
                try { athena.stopQueryExecution(StopQueryExecutionRequest.builder().queryExecutionId(execId).build()); } catch (RuntimeException ignored) {}
                throw new DirectException(Kind.FAILED, "Consulta interrumpida.");
            }
            pause = Math.min(2000, (long) (pause * 1.5));
        }
    }

    private Result read(AthenaClient athena, String execId, int maxRows, long bytes, long ms, boolean reused) {
        List<String> cols = new ArrayList<>(), types = new ArrayList<>();
        List<List<String>> rows = new ArrayList<>();
        String token = null;
        boolean first = true, truncated = false;
        do {
            GetQueryResultsResponse r = athena.getQueryResults(GetQueryResultsRequest.builder().queryExecutionId(execId)
                    .nextToken(token).maxResults(1000).build());
            if (first) {
                for (ColumnInfo c : r.resultSet().resultSetMetadata().columnInfo()) { cols.add(c.name()); types.add(c.type() == null ? "varchar" : c.type()); }
            }
            List<Row> page = r.resultSet().rows();
            for (int i = 0; i < page.size(); i++) {
                if (first && i == 0) continue; // la primera fila de la primera página es la cabecera
                if (maxRows > 0 && rows.size() >= maxRows) { truncated = true; break; }
                List<String> row = new ArrayList<>(cols.size());
                for (Datum d : page.get(i).data()) row.add(d.varCharValue());
                rows.add(row);
            }
            first = false;
            token = truncated ? null : r.nextToken();
        } while (token != null);
        return new Result(cols, types, rows, bytes, ms, reused, truncated);
    }

    private DirectException failure(Map<String, Object> config, QueryExecutionState state, String reason) {
        String why = reason == null ? "" : reason;
        if (BYTES_LIMIT.matcher(why).find()) return bytesLimit(config, why);
        return new DirectException(Kind.FAILED, "Athena " + (state == QueryExecutionState.CANCELLED ? "canceló la consulta" : "rechazó la consulta")
                + (why.isBlank() ? "." : ": " + why));
    }

    private DirectException bytesLimit(Map<String, Object> config, String detail) {
        String wg = AwsSupport.str(config.get("workgroup"));
        return new DirectException(Kind.BYTES_LIMIT, "Athena canceló la consulta porque supera el límite de bytes escaneados por consulta"
                + (wg.isBlank() ? "" : " del workgroup «" + wg + "»") + ". Filtra por una partición (año, mes, día) antes de consultar "
                + "o carga la tabla en modo Big data. Detalle de Athena: " + detail);
    }

    private DirectException translate(Map<String, Object> config, AthenaException e) {
        String code = e.awsErrorDetails() == null ? "" : AwsSupport.str(e.awsErrorDetails().errorCode());
        String msg = e.awsErrorDetails() == null || e.awsErrorDetails().errorMessage() == null ? String.valueOf(e.getMessage()) : e.awsErrorDetails().errorMessage();
        if (e.statusCode() == 429 || code.contains("Throttl") || code.contains("TooManyRequests"))
            return new DirectException(Kind.BUSY, "Athena está limitando las consultas simultáneas (cuota de la cuenta). Espera unos segundos y reintenta.", e);
        if (BYTES_LIMIT.matcher(msg).find()) return bytesLimit(config, msg);
        return new DirectException(Kind.FAILED, "Athena: " + S3Executor.awsMessage(e), e);
    }

    @Override
    public List<String> partitionKeys(Map<String, Object> config, String database, String table) {
        try {
            AthenaClient athena = client("meta-" + config.hashCode(), config);
            String catalog = AwsSupport.str(config.get("dataSource"));
            if (catalog.isBlank()) catalog = "AwsDataCatalog";
            final String cat = catalog;
            var keys = athena.getTableMetadata(b -> b.catalogName(cat).databaseName(database).tableName(table)).tableMetadata().partitionKeys();
            List<String> out = new ArrayList<>();
            if (keys != null) keys.forEach(k -> out.add(k.name()));
            return out;
        } catch (RuntimeException e) {
            return List.of();
        }
    }
}
