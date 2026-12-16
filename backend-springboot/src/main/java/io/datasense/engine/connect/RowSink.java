package io.datasense.engine.connect;

import java.util.List;

/**
 * Destino de una extracción en streaming (big data): recibe primero las columnas y después las filas por lotes, sin
 * juntar la tabla en memoria. {@link #rows} devuelve {@code false} para detener la extracción (p. ej. carga cancelada).
 */
public interface RowSink {
    void columns(List<String> columns) throws Exception;

    boolean rows(List<List<String>> batch) throws Exception;
}
