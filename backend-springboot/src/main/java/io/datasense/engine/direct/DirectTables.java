package io.datasense.engine.direct;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Tablas en consulta directa. No guardan filas: en {@code {data-dir}/tables/{appId}/{tableId}.direct/meta.json} queda
 * el esquema (campos, tipos lógicos y del motor, claves de partición) y de qué conexión/tabla/consulta sale. La
 * existencia de ese archivo es lo que marca la tabla como directa.
 */
@Component
public class DirectTables {

    private final Path tablesDir;
    private final ObjectMapper json = new ObjectMapper();

    public DirectTables(@Value("${datasense.data-dir}") String dataDir) {
        this.tablesDir = Path.of(dataDir, "tables");
    }

    /** Esquema de una tabla directa, ya tipado. */
    public record Meta(String connectionId, String connection, String from, List<String> columns, List<String> types,
                       List<String> rawTypes, List<String> partitions, String database, String table,
                       Long rows, String rowsAt) {
        /** Sin recuento de filas conocido. */
        public Meta(String connectionId, String connection, String from, List<String> columns, List<String> types,
                    List<String> rawTypes, List<String> partitions, String database, String table) {
            this(connectionId, connection, from, columns, types, rawTypes, partitions, database, table, null, "");
        }
        public Meta withRows(Long rows, String rowsAt) {
            return new Meta(connectionId, connection, from, columns, types, rawTypes, partitions, database, table, rows, rowsAt);
        }
        public int indexOf(String column) { return columns.indexOf(column); }
        public String rawType(String column) { int i = indexOf(column); return i >= 0 && i < rawTypes.size() ? rawTypes.get(i) : ""; }
        public String type(String column) { int i = indexOf(column); return i >= 0 && i < types.size() ? types.get(i) : "text"; }
    }

    public Path dir(String appId, String tableId) { return tablesDir.resolve(appId).resolve(tableId + ".direct"); }

    public boolean isDirect(String appId, String tableId) { return Files.exists(dir(appId, tableId).resolve("meta.json")); }

    @SuppressWarnings("unchecked")
    public Meta meta(String appId, String tableId) {
        try {
            Map<String, Object> m = json.readValue(dir(appId, tableId).resolve("meta.json").toFile(), Map.class);
            return new Meta(str(m.get("connection_id")), str(m.get("connection")), str(m.get("from")),
                    list(m.get("columns")), list(m.get("types")), list(m.get("raw_types")), list(m.get("partitions")),
                    str(m.get("database")), str(m.get("table")),
                    m.get("rows") instanceof Number n ? n.longValue() : null, str(m.get("rows_at")));
        } catch (IOException e) {
            return null;
        }
    }

    public void write(String appId, String tableId, Meta m) throws IOException {
        Files.createDirectories(dir(appId, tableId));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("mode", "direct");
        out.put("connection_id", m.connectionId());
        out.put("connection", m.connection());
        out.put("database", m.database());
        out.put("table", m.table());
        out.put("from", m.from());
        out.put("columns", m.columns());
        out.put("types", m.types());
        out.put("raw_types", m.rawTypes());
        out.put("partitions", m.partitions());
        out.put("rows", m.rows());
        out.put("rows_at", m.rowsAt());
        out.put("loaded_at", java.time.Instant.now().toString());
        json.writerWithDefaultPrettyPrinter().writeValue(dir(appId, tableId).resolve("meta.json").toFile(), out);
    }

    public void delete(String appId, String tableId) { deleteDir(dir(appId, tableId)); }

    public static void deleteDir(Path dir) {
        if (!Files.exists(dir)) return;
        try (var walk = Files.walk(dir)) {
            walk.sorted((a, b) -> b.getNameCount() - a.getNameCount())
                .forEach(p -> { try { Files.deleteIfExists(p); } catch (IOException ignored) {} });
        } catch (IOException ignored) {}
    }

    private static String str(Object o) { return o == null ? "" : String.valueOf(o); }

    private static List<String> list(Object o) {
        List<String> out = new java.util.ArrayList<>();
        if (o instanceof List<?> l) for (Object x : l) out.add(str(x));
        return out;
    }
}
