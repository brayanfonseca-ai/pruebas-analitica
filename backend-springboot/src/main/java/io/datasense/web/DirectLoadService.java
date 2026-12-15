package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.LoadScripts;
import io.datasense.engine.direct.DirectException;
import io.datasense.engine.direct.DirectQueryService;
import io.datasense.engine.direct.DirectTables;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.repo.ConnectionRepository;
import io.datasense.repo.TableRepository;

import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Registro de una tabla en modo «Consulta directa»: lee el esquema de Athena (campos, tipos, particiones y una muestra
 * mínima para la vista previa) y lo guarda. No descarga filas: cada objeto de la hoja consulta Athena al dibujarse.
 * Volver a registrar la misma tabla actualiza su esquema conservando su identidad (hojas y ajustes de campos siguen válidos).
 */
@Service
public class DirectLoadService {

    private final ConnectionRepository repo;
    private final TableRepository tables;
    private final TableStore store;
    private final DirectTables direct;
    private final DirectQueryService queries;

    public DirectLoadService(ConnectionRepository repo, TableRepository tables, TableStore store, DirectTables direct, DirectQueryService queries) {
        this.repo = repo;
        this.tables = tables;
        this.store = store;
        this.direct = direct;
        this.queries = queries;
    }

    private static String str(Object o) { return o == null ? "" : String.valueOf(o); }

    private static String quote(String id) {
        String t = id.trim();
        return t.startsWith("\"") ? t : "\"" + t.replace("\"", "\"\"") + "\"";
    }

    /** {@code conn} con la config sin enmascarar y su {@code id}. Devuelve {ok, message, table, script, direct}. */
    @SuppressWarnings("unchecked")
    public Map<String, Object> register(String appId, Map<String, Object> conn, Map<String, Object> params) {
        String connector = str(conn.get("connector"));
        if (!"athena".equals(connector))
            throw new IllegalArgumentException("La consulta directa está disponible para Amazon Athena.");
        Map<String, Object> config = (Map<String, Object>) conn.getOrDefault("config", Map.of());
        Map<String, Object> p = new LinkedHashMap<>(params == null ? Map.of() : params);
        p.remove("maxRows");
        p.remove("transform"); // los pasos de Transformar no aplican: cada consulta va al origen
        p.remove("limit");
        p.put("mode", "direct");
        String query = str(p.get("query")).trim().replaceAll(";\\s*$", "");
        String table = str(p.get("table")).trim();
        if (query.isEmpty() && table.isEmpty()) throw new IllegalArgumentException("Indica 'table' o 'query'.");
        String db = str(p.get("database"));
        if (db.isBlank()) db = str(config.get("database"));
        String from;
        String tableOnly = "";
        if (!query.isEmpty()) from = "(" + query + ") AS \"t\"";
        else {
            String tb = table.replace("\"", "");
            if (tb.contains(".")) { db = tb.substring(0, tb.indexOf('.')); tb = tb.substring(tb.indexOf('.') + 1); }
            tableOnly = tb;
            from = db.isBlank() ? quote(tb) : quote(db) + "." + quote(tb);
        }
        String connId = str(conn.get("id"));
        String connName = str(conn.get("name"));
        DirectQueryService.Schema sc;
        try { sc = queries.describe(connId, config, from, db, tableOnly); }
        catch (DirectException e) { throw new IllegalArgumentException(e.getMessage()); }
        if (sc.columns().isEmpty()) throw new IllegalArgumentException("La consulta no devolvió columnas.");

        String tableName = ConnectionController.targetName(p, conn);
        DataFrame sample = new DataFrame(sc.columns(), sc.sample());
        List<ColumnProfile> profiles = new ArrayList<>();
        for (int c = 0; c < sample.columns().size(); c++) profiles.add(Profiler.profile(sample.columns().get(c), sample.columnValues(c)));

        String tableId = null;
        boolean replaced = false;
        Long rows = null;
        String rowsDate = "";
        for (Map<String, Object> t : tables.listTables(appId)) {
            if (!tableName.equals(t.get("name"))) continue;
            String id = (String) t.get("id");
            if (direct.isDirect(appId, id) && tableId == null) { tableId = id; replaced = true; continue; }
            tables.deleteTable(id);
            store.delete(appId, id);
            repo.deleteTableSource(id);
            replaced = true;
        }
        try {
            if (tableId == null) {
                Map<String, Object> row = tables.createTable(appId, tableName, "conn:athena", profiles);
                tableId = (String) row.get("id");
            } else tables.replaceColumns(tableId, profiles);
            store.save(appId, tableId, sample);
            // Filas reales de la tabla remota. Si ahora no se pudo contar, se conserva el último recuento conocido.
            Long remoteRows = queries.countRows(connId, config, from);
            String rowsAt = remoteRows == null ? "" : java.time.Instant.now().toString();
            if (remoteRows == null && replaced) {
                DirectTables.Meta prev = direct.meta(appId, tableId);
                if (prev != null && prev.rows() != null) { remoteRows = prev.rows(); rowsAt = prev.rowsAt(); }
            }
            rows = remoteRows;
            rowsDate = rowsAt;
            direct.write(appId, tableId, new DirectTables.Meta(connId, connName, from, sc.columns(), sc.types(), sc.rawTypes(),
                    sc.partitions(), db, tableOnly, remoteRows, rowsAt));
        } catch (IOException | RuntimeException e) {
            if (!replaced && tableId != null) { tables.deleteTable(tableId); store.delete(appId, tableId); }
            throw new IllegalArgumentException("No se pudo registrar la tabla: " + e.getMessage());
        }
        repo.saveTableSource(tableId, appId, connId, connName, "athena", p);

        Map<String, Object> t = new LinkedHashMap<>();
        t.put("id", tableId);
        t.put("name", tableName);
        t.put("rows", rows == null ? 0 : rows);
        t.put("rows_known", rows != null);
        t.put("rows_at", rowsDate);
        t.put("fields", sc.columns().size());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("message", "Tabla " + tableName + (replaced ? " actualizada" : " registrada") + " en consulta directa (" + sc.columns().size()
                + " campos" + (rows == null ? "" : ", " + String.format("%,d", rows).replace(',', '.') + " filas en origen")
                + (sc.partitions().isEmpty() ? "" : ", particionada por " + String.join(", ", sc.partitions())) + "). No se descargaron filas.");
        out.put("table", t);
        out.put("replaced", replaced);
        out.put("partitions", sc.partitions());
        out.put("direct", true);
        out.put("script", LoadScripts.blockSql(connName, "athena", config, p, tableName, sc.columns()));
        return out;
    }
}
