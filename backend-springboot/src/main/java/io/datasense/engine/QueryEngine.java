package io.datasense.engine;

import io.datasense.model.AppModels.DistGroup;
import io.datasense.model.AppModels.DistributionResult;
import io.datasense.model.AppModels.FieldRef;
import io.datasense.model.AppModels.MeasureSpec;
import io.datasense.model.AppModels.QueryResult;
import io.datasense.model.AppModels.QuerySpec;
import io.datasense.model.AppModels.SeriesOut;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Motor de agregación. Porta el núcleo de engine/query.py: agrupa por la
 * dimensión y agrega las medidas, aplicando las selecciones como filtros de
 * fila con propagación asociativa entre tablas (campo común = clave).
 *
 * <p>Garantías: una medida sin dimensión devuelve un escalar (KPI); con
 * dimensión devuelve labels + series; con dos dimensiones, además labels2 y
 * la matriz medida×fila×columna, todo en UNA pasada. Las selecciones
 * restringen filas por valor de campo antes de agregar.</p>
 */
public final class QueryEngine {

    private QueryEngine() {}

    /** Máximo de cruces (filas × columnas) que devuelve una consulta de dos dimensiones. */
    static final int MAX_GRID_CELLS = 500_000;

    /**
     * Ejecuta la consulta sobre las tablas del app (sin capa de overrides).
     * Se conserva para compatibilidad con llamadores y tests existentes.
     * @param tables  nombre de tabla -> DataFrame cargado
     */
    public static QueryResult run(Map<String, DataFrame> tables, QuerySpec spec) {
        return run(tables, spec, Map.of(), Map.of());
    }

    /**
     * Ejecuta la consulta respetando la capa de field overrides.
     *
     * <p>La resolución de campos (dimensión y medidas) es SIEMPRE por identidad
     * física (el nombre de columna crudo del DataFrame), así que renombrar un
     * campo no rompe las hojas. {@code effectiveTypes} aporta el tipo EFECTIVO
     * (forzado) por campo físico para decidir la agregación: si se pide una
     * agregación numérica (sum/avg/min/max) sobre un campo cuyo tipo efectivo no
     * es {@code number}, se DEGRADA a {@code count} en vez de lanzar o devolver 0
     * silencioso. {@code displays} aporta el alias de presentación para rotular
     * las series cuando el frontend no envía una etiqueta explícita.
     *
     * @param tables         nombre de tabla -> DataFrame
     * @param effectiveTypes nombre de tabla -> {campo físico -> tipo efectivo}
     * @param displays       nombre de tabla -> {campo físico -> display}
     */
    public static QueryResult run(Map<String, DataFrame> tables, QuerySpec spec,
                                  Map<String, Map<String, String>> effectiveTypes,
                                  Map<String, Map<String, String>> displays) {
        List<MeasureSpec> measures = spec.measures() == null ? List.of() : spec.measures();
        if (measures.isEmpty()) return new QueryResult(List.of(), List.of(), null, List.of());

        // Modelo asociativo: una selección en un campo de otra tabla (p. ej. categoria de productos)
        // restringe también las filas de las tablas enlazadas por su campo común (producto_id).
        tables = associate(tables, spec.selections());

        // Tabla base: la de la primera medida (o la de la dimensión si existe).
        MeasureSpec m0 = measures.get(0);
        DataFrame df = tables.get(m0.table());
        if (df == null && spec.dimension() != null) df = tables.get(spec.dimension().table());
        if (df == null) return new QueryResult(List.of(), List.of(), null, List.of());

        boolean sameTable = measures.stream().allMatch(m -> java.util.Objects.equals(m.table(), m0.table()));

        // --- Dos dimensiones en una sola consulta (tabla dinámica, cuadrícula, Sankey) ---
        if (spec.dimension() != null && spec.dimension2() != null && sameTable) {
            DataFrame f = withDim(tables, df, spec.dimension(), spec.selections());
            if (f != null) f = withDim(tables, f, spec.dimension2(), spec.selections());
            if (f == null) return new QueryResult(List.of(), List.of(), null, List.of());
            return aggregateGrid(f, applySelections(f, spec.selections()), spec, measures, effectiveTypes, displays);
        }

        // ¿Multi-tabla? La dimensión vive en una tabla distinta de la medida.
        boolean multiTable = spec.dimension() != null
                && !spec.dimension().table().equals(m0.table())
                && tables.containsKey(spec.dimension().table());
        if (multiTable && sameTable) {
            // La dimensión se lleva a cada fila de la tabla de la medida por la clave compartida: la medida se agrega
            // sobre filas reales (sum/avg/count exactos, y las compuestas no aditivas como un % también).
            DataFrame mapped = withDim(tables, df, spec.dimension(), spec.selections());
            if (mapped != null) return aggregateDim(mapped, applySelections(mapped, spec.selections()), spec, measures, effectiveTypes, displays);
        }
        if (multiTable) {
            DataFrame joined = AssociativeJoin.join(tables, spec);
            if (joined != null) {
                boolean[] jkeep = applySelections(joined, spec.selections());
                return aggregateDim(joined, jkeep, spec, measures, effectiveTypes, displays);
            }
        }

        boolean[] keep = applySelections(df, spec.selections());

        // --- KPI: medida(s) sin dimensión -> escalar(es) ---
        if (spec.dimension() == null) {
            int[] all = rowsOf(keep);
            List<Double> vals = new ArrayList<>();
            for (MeasureSpec m : measures) vals.add(aggregate(df, all, m, effectiveTypes));
            // value = primera medida (contrato del KPI del frontend)
            return new QueryResult(List.of(), vals, vals.get(0), List.of());
        }

        // --- Dimensión -> agrupar y agregar ---
        return aggregateDim(df, keep, spec, measures, effectiveTypes, displays);
    }

    /* ======================================================================
       Agrupación (una sola pasada por las filas)
       ====================================================================== */

    /** Lista de enteros que crece sin boxing (índices de fila de un grupo). */
    private static final class IntBuf {
        int[] a = new int[8];
        int n;
        void add(int v) { if (n == a.length) a = Arrays.copyOf(a, n * 2); a[n++] = v; }
        int[] toArray() { return Arrays.copyOf(a, n); }
    }

    private static int[] rowsOf(boolean[] keep) {
        int n = 0;
        for (boolean k : keep) if (k) n++;
        int[] out = new int[n];
        int i = 0;
        for (int r = 0; r < keep.length; r++) if (keep[r]) out[i++] = r;
        return out;
    }

    /** Agrupa por la dimensión y agrega cada medida; devuelve labels + series. */
    private static QueryResult aggregateDim(DataFrame df, boolean[] keep, QuerySpec spec, List<MeasureSpec> measures,
                                            Map<String, Map<String, String>> effectiveTypes,
                                            Map<String, Map<String, String>> displays) {
        int dimIdx = df.indexOf(spec.dimension().field());
        if (dimIdx < 0) return new QueryResult(List.of(), List.of(), null, List.of());

        // Orden de aparición de las etiquetas (como Qlik: orden de carga).
        LinkedHashMap<String, IntBuf> groups = new LinkedHashMap<>();
        List<List<String>> rows = df.rows();
        for (int r = 0; r < rows.size(); r++) {
            if (!keep[r]) continue;
            groups.computeIfAbsent(cell(rows.get(r), dimIdx), k -> new IntBuf()).add(r);
        }
        List<Object> labels = new ArrayList<>(groups.keySet());
        List<int[]> groupRows = new ArrayList<>(groups.size());
        for (IntBuf b : groups.values()) groupRows.add(b.toArray());

        List<SeriesOut> series = new ArrayList<>();
        for (MeasureSpec m : measures) {
            List<Double> values = new ArrayList<>(groupRows.size());
            for (int[] g : groupRows) values.add(aggregate(df, g, m, effectiveTypes));
            series.add(new SeriesOut(seriesLabel(m, displays), values));
        }
        List<Double> firstValues = series.isEmpty() ? List.of() : series.get(0).values();
        return new QueryResult(labels, firstValues, null, series);
    }

    /**
     * Dos dimensiones en una pasada: {@code labels} (1.ª), {@code labels2} (2.ª) y {@code matrix[medida][i][j]}.
     * {@code series} son los totales por valor de la 1.ª dimensión (la consulta de una dimensión de siempre).
     */
    private static QueryResult aggregateGrid(DataFrame df, boolean[] keep, QuerySpec spec, List<MeasureSpec> measures,
                                             Map<String, Map<String, String>> effectiveTypes,
                                             Map<String, Map<String, String>> displays) {
        int d1 = df.indexOf(spec.dimension().field()), d2 = df.indexOf(spec.dimension2().field());
        if (d1 < 0 || d2 < 0) return new QueryResult(List.of(), List.of(), null, List.of());
        LinkedHashMap<String, Integer> idx1 = new LinkedHashMap<>(), idx2 = new LinkedHashMap<>();
        LinkedHashMap<String, IntBuf> byFirst = new LinkedHashMap<>();
        Map<Long, IntBuf> cells = new HashMap<>();
        List<List<String>> rows = df.rows();
        for (int r = 0; r < rows.size(); r++) {
            if (!keep[r]) continue;
            String a = cell(rows.get(r), d1), b = cell(rows.get(r), d2);
            int i = idx1.computeIfAbsent(a, k -> idx1.size());
            int j = idx2.computeIfAbsent(b, k -> idx2.size());
            byFirst.computeIfAbsent(a, k -> new IntBuf()).add(r);
            cells.computeIfAbsent(((long) i << 32) | j, k -> new IntBuf()).add(r);
        }
        int n1 = idx1.size(), n2 = idx2.size();
        if ((long) n1 * n2 > MAX_GRID_CELLS)
            throw new IllegalArgumentException("El cruce tiene " + n1 + " × " + n2 + " valores (máximo " + MAX_GRID_CELLS
                    + " celdas). Filtra con una selección o usa otra dimensión.");
        List<Object> labels = new ArrayList<>(idx1.keySet()), labels2 = new ArrayList<>(idx2.keySet());

        List<List<List<Double>>> matrix = new ArrayList<>();
        List<SeriesOut> series = new ArrayList<>();
        for (MeasureSpec m : measures) {
            List<List<Double>> mm = new ArrayList<>(n1);
            for (int i = 0; i < n1; i++) { List<Double> row = new ArrayList<>(n2); for (int j = 0; j < n2; j++) row.add(null); mm.add(row); }
            for (Map.Entry<Long, IntBuf> e : cells.entrySet()) {
                int i = (int) (e.getKey() >> 32), j = (int) (long) (e.getKey() & 0xFFFFFFFFL);
                mm.get(i).set(j, aggregate(df, e.getValue().toArray(), m, effectiveTypes));
            }
            matrix.add(mm);
            List<Double> totals = new ArrayList<>(n1);
            for (IntBuf g : byFirst.values()) totals.add(aggregate(df, g.toArray(), m, effectiveTypes));
            series.add(new SeriesOut(seriesLabel(m, displays), totals));
        }
        return new QueryResult(labels, series.get(0).values(), null, series, labels2, matrix);
    }

    /** Etiqueta de serie: la que envía el frontend, o el display del override, o el nombre físico. */
    private static String seriesLabel(MeasureSpec m, Map<String, Map<String, String>> displays) {
        if (m.label() != null && !m.label().isBlank()) return m.label();
        Map<String, String> byField = displays == null ? null : displays.get(m.table());
        if (byField != null) {
            String display = byField.get(m.field());
            if (display != null && !display.isBlank()) return display;
        }
        return m.field();
    }

    /** Tipo efectivo de un campo físico (respetando overrides); por defecto el inferido del DataFrame. */
    private static String effectiveType(DataFrame df, MeasureSpec m, Map<String, Map<String, String>> effectiveTypes) {
        Map<String, String> byField = effectiveTypes == null ? null : effectiveTypes.get(m.table());
        if (byField != null) {
            String t = byField.get(m.field());
            if (t != null && !t.isBlank()) return t;
        }
        return df.typeOf(m.field());
    }

    /** Agrega una medida sobre las filas indicadas (índices de fila ya filtrados y, si hay dimensión, del grupo). */
    private static double aggregate(DataFrame df, int[] rowIdx, MeasureSpec m,
                                    Map<String, Map<String, String>> effectiveTypes) {
        if (m.composite()) return aggregateComposite(df, rowIdx, m);
        int measIdx = df.indexOf(m.field());
        String agg = m.agg() == null ? "sum" : m.agg();
        // Degradación coherente: sum/avg/min/max sobre un campo cuyo tipo efectivo
        // NO es number no tiene sentido (texto = dimensión) -> contar en su lugar.
        boolean numericAgg = "sum".equals(agg) || "avg".equals(agg) || "min".equals(agg) || "max".equals(agg);
        if (numericAgg && !"number".equals(effectiveType(df, m, effectiveTypes))) {
            agg = "count";
        }
        if ("count".equals(agg)) return rowIdx.length;
        List<List<String>> rows = df.rows();
        double sum = 0, min = Double.POSITIVE_INFINITY, max = Double.NEGATIVE_INFINITY;
        long count = 0;
        for (int r : rowIdx) {
            String raw = measIdx >= 0 ? cell(rows.get(r), measIdx) : null;
            if (raw == null || raw.isBlank() || !Profiler.isNumeric(raw)) continue;
            double v = Double.parseDouble(raw.trim().replace(",", ""));
            sum += v; count++;
            if (v < min) min = v;
            if (v > max) max = v;
        }
        return switch (agg) {
            case "avg" -> count == 0 ? 0 : sum / count;
            case "min" -> count == 0 ? 0 : min;
            case "max" -> count == 0 ? 0 : max;
            default -> sum; // sum
        };
    }

    /**
     * Medida compuesta: calcula cada agregación ({@code parts}) sobre las filas del grupo y combina los resultados con
     * la fórmula externa. Dentro de una compuesta, Count cuenta valores no vacíos (Count DISTINCT, valores distintos),
     * Sum/Avg/Min/Max usan solo valores numéricos. Una división por cero o un resultado no numérico da 0.
     */
    private static double aggregateComposite(DataFrame df, int[] rowIdx, MeasureSpec m) {
        int np = m.parts().size();
        String[] aggs = new String[np];
        boolean[] distinct = new boolean[np];
        int[] fieldIdx = new int[np];
        io.datasense.engine.transform.RowExpression[] exprs = new io.datasense.engine.transform.RowExpression[np];
        for (int p = 0; p < np; p++) {
            Map<String, Object> part = m.parts().get(p);
            aggs[p] = String.valueOf(part.getOrDefault("agg", "sum")).toLowerCase();
            distinct[p] = Boolean.TRUE.equals(part.get("distinct")) || "true".equals(String.valueOf(part.get("distinct")));
            Object expr = part.get("expr");
            if (expr != null && !String.valueOf(expr).isBlank()) {
                exprs[p] = io.datasense.engine.transform.RowExpression.compile(String.valueOf(expr));
                fieldIdx[p] = -1;
            } else {
                fieldIdx[p] = df.indexOf(String.valueOf(part.get("field")));
            }
        }
        // Posición de cada columna calculada una vez (no una búsqueda lineal por fila y por campo).
        Map<String, Integer> colPos = new HashMap<>();
        for (int c = 0; c < df.columns().size(); c++) colPos.putIfAbsent(df.columns().get(c), c);
        double[] sum = new double[np], min = new double[np], max = new double[np];
        long[] count = new long[np];
        Arrays.fill(min, Double.POSITIVE_INFINITY);
        Arrays.fill(max, Double.NEGATIVE_INFINITY);
        List<Set<String>> seen = new ArrayList<>();
        for (int p = 0; p < np; p++) seen.add(distinct[p] ? new HashSet<>() : null);

        List<List<String>> rows = df.rows();
        for (int r : rowIdx) {
            List<String> row = rows.get(r);
            for (int p = 0; p < np; p++) {
                String raw;
                if (exprs[p] != null) {
                    try {
                        raw = io.datasense.engine.transform.RowExpression.format(exprs[p].eval(f -> {
                            Integer ci = colPos.get(f);
                            String s = ci == null ? null : cell(row, ci);
                            return s == null || s.isBlank() ? null : s;
                        }));
                    } catch (RuntimeException e) { raw = null; }
                } else raw = fieldIdx[p] >= 0 ? cell(row, fieldIdx[p]) : null;
                if (raw == null || raw.isBlank()) continue;
                if ("count".equals(aggs[p])) {
                    if (distinct[p]) seen.get(p).add(raw.trim()); else count[p]++;
                    continue;
                }
                if (!Profiler.isNumeric(raw)) continue;
                double v = Double.parseDouble(raw.trim().replace(",", ""));
                sum[p] += v; count[p]++;
                if (v < min[p]) min[p] = v;
                if (v > max[p]) max[p] = v;
            }
        }
        Map<String, String> values = new HashMap<>();
        for (int p = 0; p < np; p++) {
            double v = switch (aggs[p]) {
                case "count" -> distinct[p] ? seen.get(p).size() : count[p];
                case "avg" -> count[p] == 0 ? 0 : sum[p] / count[p];
                case "min" -> count[p] == 0 ? 0 : min[p];
                case "max" -> count[p] == 0 ? 0 : max[p];
                default -> sum[p];
            };
            values.put(Expressions.PART + p, io.datasense.engine.transform.RowExpression.format(v));
        }
        try {
            Object out = io.datasense.engine.transform.RowExpression.compile(m.formula()).eval(values::get);
            if (out instanceof Double d) return d.isNaN() || d.isInfinite() ? 0 : d;
            if (out instanceof Boolean b) return b ? 1 : 0;
            String s = io.datasense.engine.transform.RowExpression.format(out);
            return s != null && Profiler.isNumeric(s) ? Double.parseDouble(s.trim().replace(",", "")) : 0;
        } catch (RuntimeException e) {
            return 0;
        }
    }

    /* ======================================================================
       Distribución: diagrama de caja y de distribución (estadística por grupo)
       ====================================================================== */

    /** Máximo de puntos que se devuelven por grupo en el diagrama de distribución (muestreo uniforme sobre los ordenados). */
    static final int MAX_POINTS = 600;
    /** Máximo de atípicos que se devuelven por grupo. */
    static final int MAX_OUTLIERS = 200;

    /**
     * Para cada valor de {@code spec.dimension()} calcula, en el servidor, la distribución de la medida: min, Q1,
     * mediana, Q3, max, media, bigotes (dato más lejano dentro de 1,5×IQR) y atípicos. Como en Qlik, la medida se
     * evalúa por cada valor del campo de detalle ({@code spec.detail()}), o sobre cada fila si no hay detalle.
     * Con {@code chart_type = "distribution"} se añaden los puntos (para dibujar uno por valor).
     *
     * @throws IllegalArgumentException consulta no válida (sin dimensión/medida o medida compuesta sin detalle)
     */
    public static DistributionResult distribution(Map<String, DataFrame> tables, QuerySpec spec,
                                                  Map<String, Map<String, String>> effectiveTypes) {
        if (spec.dimension() == null) throw new IllegalArgumentException("Falta la dimensión (el grupo).");
        if (spec.measures() == null || spec.measures().isEmpty()) throw new IllegalArgumentException("Falta la medida.");
        MeasureSpec m = spec.measures().get(0);
        tables = associate(tables, spec.selections());
        DataFrame df = tables.get(m.table());
        if (df == null) throw new IllegalArgumentException("La tabla de la medida no existe: " + m.table());
        DataFrame f = withDim(tables, df, spec.dimension(), spec.selections());
        if (f == null) throw new IllegalArgumentException("No se pudo llevar la dimensión «" + spec.dimension().field()
                + "» a la tabla de la medida (sin campo en común).");
        FieldRef detail = spec.detail();
        if (detail != null && detail.field() != null && !detail.field().isBlank()) {
            f = withDim(tables, f, detail, spec.selections());
            if (f == null) throw new IllegalArgumentException("No se pudo llevar el detalle «" + detail.field() + "» a la tabla de la medida.");
        } else detail = null;
        if (detail == null && m.composite())
            throw new IllegalArgumentException("Una medida compuesta necesita un campo de detalle en el que evaluarse.");

        boolean[] keep = applySelections(f, spec.selections());
        int di = f.indexOf(spec.dimension().field());
        if (di < 0) throw new IllegalArgumentException("Campo no encontrado: " + spec.dimension().field());
        LinkedHashMap<String, IntBuf> groups = new LinkedHashMap<>();
        List<List<String>> rows = f.rows();
        for (int r = 0; r < rows.size(); r++) if (keep[r]) groups.computeIfAbsent(cell(rows.get(r), di), k -> new IntBuf()).add(r);

        boolean withPoints = "distribution".equals(spec.chart_type());
        int mi = f.indexOf(m.field());
        String agg = m.agg() == null ? "sum" : m.agg();
        List<DistGroup> out = new ArrayList<>();
        for (Map.Entry<String, IntBuf> g : groups.entrySet()) {
            int[] idx = g.getValue().toArray();
            double[] vals;
            if (detail != null) {
                int ti = f.indexOf(detail.field());
                LinkedHashMap<String, IntBuf> sub = new LinkedHashMap<>();
                for (int r : idx) sub.computeIfAbsent(cell(rows.get(r), ti), k -> new IntBuf()).add(r);
                vals = new double[sub.size()];
                int k = 0;
                for (IntBuf b : sub.values()) vals[k++] = aggregate(f, b.toArray(), m, effectiveTypes);
            } else {
                double[] tmp = new double[idx.length];
                int k = 0;
                for (int r : idx) {
                    if ("count".equals(agg)) { tmp[k++] = 1; continue; }
                    String raw = mi >= 0 ? cell(rows.get(r), mi) : null;
                    if (raw == null || raw.isBlank() || !Profiler.isNumeric(raw)) continue;
                    tmp[k++] = Double.parseDouble(raw.trim().replace(",", ""));
                }
                vals = Arrays.copyOf(tmp, k);
            }
            if (vals.length == 0) continue;
            out.add(stats(g.getKey(), vals, withPoints));
        }
        return new DistributionResult(detail != null ? "detail:" + detail.field() : "row", out);
    }

    /** Cuartiles por interpolación lineal (tipo 7 de R/NumPy), bigotes de Tukey y atípicos. */
    static DistGroup stats(Object label, double[] vals, boolean withPoints) {
        double[] s = vals.clone();
        Arrays.sort(s);
        int n = s.length;
        double q1 = quantile(s, 0.25), med = quantile(s, 0.5), q3 = quantile(s, 0.75);
        double iqr = q3 - q1, lo = q1 - 1.5 * iqr, hi = q3 + 1.5 * iqr;
        double wl = s[n - 1], wh = s[0], sum = 0;
        List<Double> outliers = new ArrayList<>();
        for (double v : s) {
            sum += v;
            if (v < lo || v > hi) { if (outliers.size() < MAX_OUTLIERS) outliers.add(v); }
            else { if (v < wl) wl = v; if (v > wh) wh = v; }
        }
        if (wl > wh) { wl = s[0]; wh = s[n - 1]; } // todos atípicos (no ocurre con IQR ≥ 0, por si acaso)
        List<Double> points = null;
        if (withPoints) {
            points = new ArrayList<>();
            if (n <= MAX_POINTS) for (double v : s) points.add(v);
            else for (int i = 0; i < MAX_POINTS; i++) points.add(s[(int) Math.round((double) i * (n - 1) / (MAX_POINTS - 1))]);
        }
        return new DistGroup(label, n, s[0], q1, med, q3, s[n - 1], sum / n, wl, wh, outliers, points);
    }

    private static double quantile(double[] sorted, double p) {
        int n = sorted.length;
        if (n == 1) return sorted[0];
        double h = (n - 1) * p;
        int lo = (int) Math.floor(h);
        int hi = Math.min(n - 1, lo + 1);
        return sorted[lo] + (h - lo) * (sorted[hi] - sorted[lo]);
    }

    /* ======================================================================
       Estados asociativos de un campo (panel de filtrado, desplegable de filtros)
       ====================================================================== */

    /**
     * Valores distintos de {@code field} con su estado asociativo, como Qlik:
     * <ul>
     *   <li>{@code selected}: el valor está seleccionado en este campo.</li>
     *   <li>{@code possible}: compatible con las selecciones de los OTROS campos (propagadas entre tablas por los
     *       campos comunes) y este campo no tiene selección.</li>
     *   <li>{@code alternative}: este campo tiene una selección, el valor no está seleccionado pero seguiría siendo
     *       compatible con las demás selecciones.</li>
     *   <li>{@code excluded}: incompatible con las selecciones de los otros campos.</li>
     * </ul>
     * Devuelve [{value, state}] en orden de aparición (orden de carga).
     */
    public static List<Map<String, Object>> fieldStates(Map<String, DataFrame> tables, String field, Map<String, List<Object>> selections) {
        Map<String, List<Object>> others = new LinkedHashMap<>();
        if (selections != null) selections.forEach((k, v) -> { if (!k.equals(field) && v != null && !v.isEmpty()) others.put(k, v); });
        Map<String, boolean[]> keep = associateKeep(tables, others);
        List<Object> own = selections == null ? null : selections.get(field);
        boolean hasOwn = own != null && !own.isEmpty();
        Set<String> chosen = new HashSet<>();
        if (hasOwn) for (Object o : own) chosen.add(String.valueOf(o));

        LinkedHashMap<String, Boolean> possible = new LinkedHashMap<>(); // valor -> ¿compatible?
        for (Map.Entry<String, DataFrame> e : tables.entrySet()) {
            DataFrame t = e.getValue();
            int ci = t.indexOf(field);
            if (ci < 0) continue;
            boolean[] k = keep.get(e.getKey());
            List<List<String>> rows = t.rows();
            for (int r = 0; r < rows.size(); r++) {
                String v = cell(rows.get(r), ci);
                if (v == null || v.isBlank()) continue;
                boolean ok = k[r];
                possible.merge(v, ok, (a, b) -> a || b);
            }
        }
        List<Map<String, Object>> out = new ArrayList<>(possible.size());
        for (Map.Entry<String, Boolean> e : possible.entrySet()) {
            String state;
            if (chosen.contains(e.getKey())) state = "selected";
            else if (e.getValue()) state = hasOwn ? "alternative" : "possible";
            else state = "excluded";
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("value", e.getKey());
            m.put("state", state);
            out.add(m);
        }
        return out;
    }

    /* ======================================================================
       Modelo asociativo
       ====================================================================== */

    /** Añade a {@code mt} la columna {@code d.field()} tomándola de la tabla de la dimensión por la clave compartida. */
    private static DataFrame withDim(Map<String, DataFrame> tables, DataFrame mt, FieldRef d, Map<String, List<Object>> selections) {
        if (mt.indexOf(d.field()) >= 0) return mt; // ya está (misma tabla o dimensión calculada)
        DataFrame dim = d.table() == null ? null : tables.get(d.table());
        if (dim == null || dim == mt) return null;
        return withDimFromKey(dim, mt, d.field(), selections);
    }

    /**
     * Tabla de la medida con la columna de la dimensión añadida: cada fila toma la etiqueta de la fila de la tabla de
     * la dimensión que comparte su clave (las selecciones sobre la tabla de la dimensión se respetan). Filas sin pareja
     * quedan fuera. Devuelve null si no hay un campo compartido.
     */
    private static DataFrame withDimFromKey(DataFrame dim, DataFrame mt, String dimField, Map<String, List<Object>> selections) {
        if (dim == null || mt == null) return null;
        String key = null;
        Set<String> mcols = new HashSet<>(mt.columns());
        for (String c : dim.columns()) if (mcols.contains(c)) { key = c; break; }
        if (key == null) return null;
        boolean[] dkeep = applySelections(dim, selections);
        int dk = dim.indexOf(key), dd = dim.indexOf(dimField);
        if (dd < 0) return null;
        Map<String, String> labelByKey = new HashMap<>();
        for (int r = 0; r < dim.rowCount(); r++) {
            if (!dkeep[r]) continue;
            List<String> row = dim.rows().get(r);
            labelByKey.putIfAbsent(cell(row, dk), cell(row, dd));
        }
        int mk = mt.indexOf(key);
        List<String> cols = new ArrayList<>(mt.columns());
        boolean hasDim = cols.contains(dimField);
        if (!hasDim) cols.add(dimField);
        int di = cols.indexOf(dimField);
        List<List<String>> rows = new ArrayList<>();
        for (List<String> row : mt.rows()) {
            String k = cell(row, mk);
            if (!labelByKey.containsKey(k)) continue;
            List<String> nr = new ArrayList<>(row);
            while (nr.size() < mt.columns().size()) nr.add(null);
            if (hasDim) nr.set(di, labelByKey.get(k)); else nr.add(labelByKey.get(k));
            rows.add(nr);
        }
        return new DataFrame(cols, rows);
    }

    /**
     * Propaga las selecciones entre tablas por sus campos comunes (mismo criterio de enlace que
     * {@link AssociativeJoin}): cada tabla conserva solo las filas compatibles con las selecciones
     * de sus propios campos y con los valores de clave que sobreviven en las tablas enlazadas,
     * hasta que ya no cambia nada. Sin selecciones, o con una sola tabla, devuelve el mismo mapa.
     */
    static Map<String, DataFrame> associate(Map<String, DataFrame> tables, Map<String, List<Object>> selections) {
        if (tables == null || tables.size() < 2 || selections == null || selections.isEmpty()) return tables;
        Map<String, boolean[]> keep = associateKeep(tables, selections);
        Map<String, DataFrame> out = new LinkedHashMap<>();
        for (Map.Entry<String, DataFrame> e : tables.entrySet()) {
            DataFrame df = e.getValue();
            boolean[] k = keep.get(e.getKey());
            List<List<String>> rows = new ArrayList<>();
            for (int r = 0; r < df.rowCount(); r++) if (k[r]) rows.add(df.rows().get(r));
            out.put(e.getKey(), rows.size() == df.rowCount() ? df : new DataFrame(df.columns(), rows));
        }
        return out;
    }

    /** Filas vivas de cada tabla tras las selecciones y su propagación por los campos comunes (punto fijo). */
    static Map<String, boolean[]> associateKeep(Map<String, DataFrame> tables, Map<String, List<Object>> selections) {
        List<String> names = new ArrayList<>(tables.keySet());
        Map<String, boolean[]> keep = new LinkedHashMap<>();
        for (String n : names) keep.put(n, applySelections(tables.get(n), selections));
        if (names.size() < 2 || selections == null || selections.isEmpty()) return keep;
        // Enlaces (tabla a, columna ia) <-> (tabla b, columna ib), calculados una vez.
        List<Object[]> links = new ArrayList<>();
        for (String a : names) for (String b : names) {
            if (a.equals(b)) continue;
            DataFrame da = tables.get(a), db = tables.get(b);
            for (String key : da.columns()) {
                int ib = db.indexOf(key);
                if (ib >= 0) links.add(new Object[]{a, da.indexOf(key), b, ib});
            }
        }
        boolean changed = true;
        for (int pass = 0; changed && pass < 2 * names.size() + 2; pass++) {
            changed = false;
            for (Object[] l : links) {
                String a = (String) l[0], b = (String) l[2];
                int ia = (int) l[1], ib = (int) l[3];
                DataFrame da = tables.get(a), db = tables.get(b);
                boolean[] ka = keep.get(a), kb = keep.get(b);
                Set<String> alive = new HashSet<>();
                for (int r = 0; r < da.rowCount(); r++) if (ka[r]) alive.add(String.valueOf(cell(da.rows().get(r), ia)));
                for (int r = 0; r < db.rowCount(); r++) {
                    if (kb[r] && !alive.contains(String.valueOf(cell(db.rows().get(r), ib)))) { kb[r] = false; changed = true; }
                }
            }
        }
        return keep;
    }

    /** Calcula qué filas sobreviven a las selecciones de los campos de la propia tabla. */
    private static boolean[] applySelections(DataFrame df, Map<String, List<Object>> selections) {
        boolean[] keep = new boolean[df.rowCount()];
        Arrays.fill(keep, true);
        if (selections == null || selections.isEmpty()) return keep;
        List<List<String>> rows = df.rows();
        for (Map.Entry<String, List<Object>> sel : selections.entrySet()) {
            int idx = df.indexOf(sel.getKey());
            if (idx < 0 || sel.getValue() == null || sel.getValue().isEmpty()) continue;
            var allowed = sel.getValue().stream().map(String::valueOf).collect(java.util.stream.Collectors.toSet());
            for (int r = 0; r < rows.size(); r++) {
                if (keep[r] && !allowed.contains(cell(rows.get(r), idx))) keep[r] = false;
            }
        }
        return keep;
    }

    private static String cell(List<String> row, int idx) {
        return idx >= 0 && idx < row.size() ? row.get(idx) : null;
    }
}
