package io.datasense.engine.direct;

import java.util.List;
import java.util.Map;

/**
 * Motor SQL remoto de la consulta directa. La implementación real es Amazon Athena
 * ({@code AthenaDirectRunner}); {@code LocalDirectRunner} es un sustituto con DuckDB para desarrollo y pruebas.
 */
public interface DirectRunner {

    /** {@code maxRows} tope de filas leídas (0 = sin tope); {@code reuseMinutes} edad máxima de un resultado reutilizable (0 = no). */
    record Options(int maxRows, long timeoutMs, int reuseMinutes) {}

    /** Filas como texto (null = NULL). {@code types} son los tipos del motor (varchar, bigint, double, date…). */
    record Result(List<String> columns, List<String> types, List<List<String>> rows,
                  long bytesScanned, long engineMs, boolean reused, boolean truncated) {}

    String name();

    Result run(String connId, Map<String, Object> config, String sql, Options options);

    /** Claves de partición de la tabla (vacío si no tiene o no se pueden leer). */
    List<String> partitionKeys(Map<String, Object> config, String database, String table);
}
