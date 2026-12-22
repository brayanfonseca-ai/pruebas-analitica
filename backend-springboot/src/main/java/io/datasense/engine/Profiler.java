package io.datasense.engine;

import io.datasense.model.AppModels.ColumnProfile;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;

/**
 * Perfilado de columnas: infiere el tipo lógico {text, number, date} y cuenta
 * nulos/distintos. Porta la lógica de engine/profiling.py a Java.
 *
 * <p>Una columna es "number" si la mayoría de sus valores no nulos parsean como
 * número; "date" si parsean como fecha ISO; si no, "text". El umbral de éxito
 * es 0.8, igual que en el backend Python.</p>
 */
public final class Profiler {

    private static final double THRESHOLD = 0.8;
    /** Máximo de valores no vacíos que se miran para inferir el tipo de una columna. */
    private static final int SAMPLE = 1000;

    private Profiler() {}

    /** Infiere el tipo lógico de una columna a partir de sus valores (como texto). */
    public static String inferType(List<String> values) {
        List<String> nonNull = new ArrayList<>(Math.min(values.size(), SAMPLE));
        for (String v : values) {
            if (v == null || v.isBlank()) continue;
            nonNull.add(v);
            if (nonNull.size() >= SAMPLE) break;
        }
        return inferFromSample(nonNull);
    }

    /** Infiere el tipo de la columna {@code c} de unas filas sin copiar la columna: solo mira las primeras SAMPLE no vacías. */
    public static String inferType(List<List<String>> rows, int c) {
        List<String> nonNull = new ArrayList<>(Math.min(rows.size(), SAMPLE));
        for (List<String> row : rows) {
            String v = c < row.size() ? row.get(c) : null;
            if (v == null || v.isBlank()) continue;
            nonNull.add(v);
            if (nonNull.size() >= SAMPLE) break;
        }
        return inferFromSample(nonNull);
    }

    /**
     * ¿La columna {@code c} trae algún valor numérico entre sus primeras SAMPLE no vacías? Sirve para que Suma, Promedio,
     * Mínimo y Máximo funcionen (como en Qlik) sobre un campo mixto, por ejemplo números con algunos «N/A», que la
     * inferencia marca como texto: se agregan solo los valores numéricos.
     */
    public static boolean hasNumeric(List<List<String>> rows, int c) {
        if (c < 0) return false;
        int seen = 0;
        for (List<String> row : rows) {
            String v = c < row.size() ? row.get(c) : null;
            if (v == null || v.isBlank()) continue;
            if (isNumeric(v)) return true;
            if (++seen >= SAMPLE) break;
        }
        return false;
    }

    private static String inferFromSample(List<String> nonNull) {
        if (nonNull.isEmpty()) return "text";
        int numeric = 0;
        for (String s : nonNull) if (isNumeric(s)) numeric++;
        if ((double) numeric / nonNull.size() >= THRESHOLD) return "number";
        int dates = 0;
        for (String s : nonNull) if (isDate(s)) dates++;
        if ((double) dates / nonNull.size() >= THRESHOLD) return "date";
        return "text";
    }

    public static boolean isNumeric(String s) {
        if (s == null) return false;
        String t = s.trim().replace(",", "");
        if (t.isEmpty()) return false;
        try { Double.parseDouble(t); return true; } catch (NumberFormatException e) { return false; }
    }

    private static boolean isDate(String s) {
        if (s == null) return false;
        String t = s.trim();
        // Acepta ISO (yyyy-mm-dd[ T...]) y dd/mm/yyyy — sin regex (mismo criterio que antes).
        int n = t.length(), i = 0;
        if (n >= 8 && isDigits(t, 0, 4) && t.charAt(4) == '-') {
            int a = digitRun(t, 5);
            if (a < 1 || a > 2) return false;
            int p = 5 + a;
            if (p >= n || t.charAt(p) != '-') return false;
            int b = digitRun(t, p + 1);
            if (b < 1 || b > 2) return false;
            int e = p + 1 + b;
            return e == n || t.charAt(e) == ' ' || t.charAt(e) == 'T';
        }
        int a = digitRun(t, 0);
        if (a < 1 || a > 2 || a >= n || t.charAt(a) != '/') return false;
        int b = digitRun(t, a + 1);
        if (b < 1 || b > 2) return false;
        int p = a + 1 + b;
        if (p >= n || t.charAt(p) != '/') return false;
        int y = digitRun(t, p + 1);
        return y >= 2 && y <= 4 && p + 1 + y == n;
    }

    private static boolean isDigits(String s, int from, int len) {
        if (from + len > s.length()) return false;
        for (int k = from; k < from + len; k++) { char ch = s.charAt(k); if (ch < '0' || ch > '9') return false; }
        return true;
    }

    /** Longitud de la racha de dígitos ASCII que empieza en {@code from}. */
    private static int digitRun(String s, int from) {
        int k = from;
        while (k < s.length() && s.charAt(k) >= '0' && s.charAt(k) <= '9') k++;
        return k - from;
    }

    /* Perfiles por columna de tablas leídas con TableStore.loadShared: clave = huella del CSV (ruta|tamaño|fecha) + índice.
       Un archivo nuevo cambia la huella; TableStore además los olvida al guardar/borrar. */
    private static final java.util.Map<String, ColumnProfile> PROFILES = new java.util.LinkedHashMap<>(256, 0.75f, true) {
        @Override protected boolean removeEldestEntry(java.util.Map.Entry<String, ColumnProfile> e) { return size() > 3000; }
    };

    public static void invalidate(String pathFragment) {
        synchronized (PROFILES) { PROFILES.keySet().removeIf(k -> k.contains(pathFragment)); }
    }

    /** Perfil de la columna física {@code c} con el nombre {@code name}; cacheado si el DataFrame tiene huella. */
    public static ColumnProfile profileCached(io.datasense.engine.DataFrame df, int c, String name) {
        String key = df.sig() == null ? null : df.sig() + "|p" + c;
        ColumnProfile p = null;
        if (key != null) synchronized (PROFILES) { p = PROFILES.get(key); }
        if (p == null) {
            p = profile(name, df.columnValues(c));
            if (key != null) synchronized (PROFILES) { PROFILES.put(key, p); }
        }
        return name.equals(p.name()) ? p : new ColumnProfile(name, p.type(), p.null_count(), p.distinct_count(), p.total_count(), p.sample());
    }

    /** Construye el perfil de una columna dado su nombre y sus valores en texto. */
    public static ColumnProfile profile(String name, List<String> values) {
        String type = inferType(values);
        int total = values.size();
        int nulls = (int) values.stream().filter(v -> v == null || v.isBlank()).count();
        LinkedHashSet<String> distinct = new LinkedHashSet<>();
        List<Object> sample = new ArrayList<>();
        for (String v : values) {
            if (v == null || v.isBlank()) continue;
            if (distinct.add(v) && sample.size() < 10) sample.add(coerce(v, type));
        }
        return new ColumnProfile(name, type, nulls, distinct.size(), total, sample);
    }

    /** Convierte un valor de texto a su tipo lógico (Double para number, String si no). */
    public static Object coerce(String v, String type) {
        if (v == null || v.isBlank()) return null;
        if ("number".equals(type) && isNumeric(v)) {
            double d = Double.parseDouble(v.trim().replace(",", ""));
            return (d == Math.floor(d) && !Double.isInfinite(d)) ? (Object) (long) d : (Object) d;
        }
        return v;
    }
}
