package io.datasense.engine;

import java.util.ArrayList;
import java.util.List;

/**
 * Tabla en memoria: cabeceras + filas de valores en texto, más el tipo lógico
 * inferido por columna. Es el equivalente mínimo de un DataFrame de pandas para
 * el motor de consulta.
 */
public class DataFrame {

    private final List<String> columns;
    private final String[] types;           // tipo lógico por columna (paralelo a columns); se infiere al pedirlo
    private final List<List<String>> rows;  // cada fila: valores en texto

    public DataFrame(List<String> columns, List<List<String>> rows) {
        this.columns = columns;
        this.rows = rows;
        this.types = new String[columns.size()];
    }

    /** Huella del CSV de origen (ruta|tamaño|fecha) si viene de {@code TableStore.loadShared}; null si no. Clave de cachés derivadas. */
    private volatile String sig;
    public String sig() { return sig; }
    public void sig(String s) { this.sig = s; }

    public List<String> columns() { return columns; }
    public List<List<String>> rows() { return rows; }
    public int rowCount() { return rows.size(); }

    public int indexOf(String column) { return columns.indexOf(column); }

    public String typeOf(String column) {
        int i = indexOf(column);
        if (i < 0) return "text";
        String t = types[i];
        if (t == null) {
            // Con huella de CSV, el tipo inferido se comparte entre cargas del mismo archivo (tablas que no caben en la caché).
            String key = sig == null ? null : sig + "|t" + i;
            if (key != null) synchronized (TYPES) { t = TYPES.get(key); }
            if (t == null) {
                t = Profiler.inferType(rows, i);
                if (key != null) synchronized (TYPES) { TYPES.put(key, t); }
            }
            types[i] = t;
        }
        return t;
    }

    /** Olvida los tipos compartidos de las tablas cuya ruta contenga el fragmento (guardado/borrado de tabla). */
    public static void invalidateTypes(String pathFragment) {
        synchronized (TYPES) { TYPES.keySet().removeIf(k -> k.contains(pathFragment)); }
    }

    private static final java.util.Map<String, String> TYPES = new java.util.LinkedHashMap<>(256, 0.75f, true) {
        @Override protected boolean removeEldestEntry(java.util.Map.Entry<String, String> e) { return size() > 5000; }
    };

    public List<String> columnValues(int c) {
        List<String> out = new ArrayList<>(rows.size());
        for (List<String> row : rows) out.add(c < row.size() ? row.get(c) : null);
        return out;
    }

    public List<String> columnValues(String column) {
        int i = indexOf(column);
        if (i < 0) return List.of();
        return columnValues(i);
    }
}
