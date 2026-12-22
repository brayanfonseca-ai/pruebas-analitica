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
        return run(tables, spec, effectiveTypes, displays, null);
    }

    /**
     * Igual que {@link #run(Map, QuerySpec, Map, Map)} con los enlaces del modelado de datos ({@link DataModel#links}):
     * relaciones explícitas campo A ↔ campo B, asociaciones por nombre activas y tablas de enlace. {@code links = null}
     * = solo por nombre de campo (comportamiento clásico).
     */
    public static QueryResult run(Map<String, DataFrame> tables, QuerySpec spec,
                                  Map<String, Map<String, String>> effectiveTypes,
                                  Map<String, Map<String, String>> displays, List<DataModel.Link> links) {
        List<MeasureSpec> measures = spec.measures() == null ? List.of() : spec.measures();
        if (measures.isEmpty() && !spec.distinctOnly()) return new QueryResult(List.of(), List.of(), null, List.of());
        // Sin relaciones del Modelado de datos las tablas son independientes (ya no se unen solas por el nombre del campo).
        List<DataModel.PairLink> pairs = DataModel.pairs(links != null ? links : List.of());
        if (measures.isEmpty()) return distinct(tables, spec, effectiveTypes, displays, pairs);

        // Una dimensión de otra tabla sin camino de relaciones hasta la medida no se puede cruzar: aviso claro.
        QueryResult unrelated = unrelated(tables, spec, measures, pairs);
        if (unrelated != null) return unrelated;

        // Modelo asociativo: una selección en un campo de otra tabla (p. ej. categoria de productos)
        // restringe también las filas de las tablas enlazadas (por la relación del modelo).
        tables = associate(tables, spec.selections(), pairs);

        // Tabla base: la de la primera medida (o la de la dimensión si existe).
        MeasureSpec m0 = measures.get(0);
        DataFrame df = tables.get(m0.table());
        if (df == null && spec.dimension() != null) df = tables.get(spec.dimension().table());
        if (df == null) return new QueryResult(List.of(), List.of(), null, List.of());

        boolean sameTable = measures.stream().allMatch(m -> java.util.Objects.equals(m.table(), m0.table()));

        String base = tables.containsKey(m0.table()) ? m0.table() : spec.dimension() == null ? null : spec.dimension().table();

        // --- Tabla con dimensiones encadenadas: una fila por combinación y una columna por dimensión ---
        if (spec.chained() && sameTable) {
            DataFrame f = df;
            for (FieldRef d : spec.dimensions()) {
                if (d == null) continue;
                f = withDim(tables, f, base, d, spec.selections(), pairs);
                if (f == null) return new QueryResult(List.of(), List.of(), null, List.of());
            }
            return aggregateChain(f, applySelections(f, spec.selections()), spec, measures, effectiveTypes, displays);
        }

        // --- Dos dimensiones en una sola consulta (tabla dinámica, cuadrícula, Sankey) ---
        if (spec.dimension() != null && spec.dimension2() != null && sameTable) {
            DataFrame f = withDim(tables, df, base, spec.dimension(), spec.selections(), pairs);
            if (f != null) f = withDim(tables, f, base, spec.dimension2(), spec.selections(), pairs);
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
            DataFrame mapped = withDim(tables, df, base, spec.dimension(), spec.selections(), pairs);
            if (mapped != null) return aggregateDim(mapped, applySelections(mapped, spec.selections()), spec, measures, effectiveTypes, displays);
        }
        if (spec.dimension() != null && !sameTable && spec.dimension2() == null) {
            // Medidas de varias tablas: cada una se agrega sobre sus propias filas con la dimensión llevada por el
            // camino de relaciones; luego se alinean por etiqueta (sin duplicar filas por el fan-out).
            QueryResult per = perMeasure(tables, spec, measures, pairs, effectiveTypes, displays);
            if (per != null) return per;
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
            for (MeasureSpec m : measures) {
                // Cada medida sobre las filas (ya asociadas) de SU tabla.
                DataFrame mt = tables.get(m.table());
                if (mt == null || mt == df) vals.add(aggregate(df, all, m, effectiveTypes));
                else vals.add(aggregate(mt, rowsOf(applySelections(mt, spec.selections())), m, effectiveTypes));
            }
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
     * Tabla simple sin medidas: combinaciones distintas de las dimensiones (columnas), con las selecciones aplicadas.
     * Una dimensión de otra tabla se lleva por el camino de relaciones; sin camino se avisa en vez de quitar columnas.
     */
    private static QueryResult distinct(Map<String, DataFrame> tables, QuerySpec spec,
                                        Map<String, Map<String, String>> effectiveTypes,
                                        Map<String, Map<String, String>> displays, List<DataModel.PairLink> pairs) {
        List<FieldRef> dims = spec.chainDims();
        String base = dims.get(0).table();
        if (base == null || !tables.containsKey(base)) return new QueryResult(List.of(), List.of(), null, List.of());
        Set<String> bad = new java.util.LinkedHashSet<>();
        for (FieldRef d : dims)
            if (d.table() != null && !d.table().equals(base) && tables.containsKey(d.table()) && !connected(pairs, base, d.table())) {
                bad.add(base);
                bad.add(d.table());
            }
        if (!bad.isEmpty())
            return new QueryResult(List.of(), List.of(), null, List.of(), null, null, null,
                    Map.of("code", "unrelated_tables", "message", UNRELATED_MSG, "tables", new ArrayList<>(bad)));
        tables = associate(tables, spec.selections(), pairs);
        DataFrame f = tables.get(base);
        for (FieldRef d : dims) {
            f = withDim(tables, f, base, d, spec.selections(), pairs);
            if (f == null) return new QueryResult(List.of(), List.of(), null, List.of());
        }
        return aggregateChain(f, applySelections(f, spec.selections()), spec, List.of(), effectiveTypes, displays);
    }

    /** Máximo de filas (combinaciones de dimensiones) que devuelve una tabla encadenada. */
    static final int MAX_CHAIN_ROWS = 50_000;

    /**
     * Tabla con N dimensiones encadenadas: agrupa por la combinación de todas y agrega cada medida.
     * {@code dimension_labels[k][fila]} trae el valor de la dimensión k; {@code labels} repite el de la primera;
     * {@code series[m].values[fila]} es la medida m. Pasado {@link #MAX_CHAIN_ROWS} se trunca y se avisa.
     */
    private static QueryResult aggregateChain(DataFrame df, boolean[] keep, QuerySpec spec, List<MeasureSpec> measures,
                                              Map<String, Map<String, String>> effectiveTypes,
                                              Map<String, Map<String, String>> displays) {
        List<FieldRef> dims = spec.chainDims();
        int[] di = new int[dims.size()];
        for (int k = 0; k < di.length; k++) {
            di[k] = df.indexOf(dims.get(k).field());
            if (di[k] < 0) return new QueryResult(List.of(), List.of(), null, List.of());
        }
        LinkedHashMap<String, IntBuf> groups = new LinkedHashMap<>();
        List<String[]> keys = new ArrayList<>();
        Map<String, Integer> order = new HashMap<>();
        boolean truncated = false;
        List<List<String>> rows = df.rows();
        StringBuilder sb = new StringBuilder();
        for (int r = 0; r < rows.size(); r++) {
            if (!keep[r]) continue;
            sb.setLength(0);
            for (int k = 0; k < di.length; k++) sb.append(cell(rows.get(r), di[k])).append('\u0001');
            String key = sb.toString();
            IntBuf b = groups.get(key);
            if (b == null) {
                if (groups.size() >= MAX_CHAIN_ROWS) { truncated = true; continue; }
                b = new IntBuf();
                groups.put(key, b);
                String[] vals = new String[di.length];
                for (int k = 0; k < di.length; k++) vals[k] = cell(rows.get(r), di[k]);
                keys.add(vals);
            }
            b.add(r);
        }
        List<int[]> groupRows = new ArrayList<>(groups.size());
        for (IntBuf b : groups.values()) groupRows.add(b.toArray());
        List<List<Object>> dimLabels = new ArrayList<>();
        for (int k = 0; k < di.length; k++) {
            List<Object> col = new ArrayList<>(keys.size());
            for (String[] v : keys) col.add(v[k]);
            dimLabels.add(col);
        }
        List<SeriesOut> series = new ArrayList<>();
        for (MeasureSpec m : measures) {
            List<Double> values = new ArrayList<>(groupRows.size());
            for (int[] g : groupRows) values.add(aggregate(df, g, m, effectiveTypes));
            series.add(new SeriesOut(seriesLabel(m, displays), values));
        }
        Map<String, Object> warning = truncated
                ? Map.of("code", "truncated", "message", "La tabla tiene más de " + MAX_CHAIN_ROWS + " combinaciones; se muestran las primeras. Filtra con una selección.")
                : null;
        return new QueryResult(new ArrayList<>(dimLabels.get(0)), series.isEmpty() ? List.of() : series.get(0).values(), null, series, null, null, null, warning, dimLabels);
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
        // Suma, Promedio, Mínimo y Máximo usan los valores numéricos del campo aunque su tipo sea texto (campo mixto:
        // números con algunos «N/A» o «-»), como en Qlik. Solo un campo sin ningún número (texto puro) se cuenta.
        boolean numericAgg = "sum".equals(agg) || "avg".equals(agg) || "min".equals(agg) || "max".equals(agg);
        if (numericAgg && !"number".equals(effectiveType(df, m, effectiveTypes)) && !Profiler.hasNumeric(df.rows(), measIdx)) {
            agg = "count";
        }
        List<List<String>> rows = df.rows();
        if ("count".equals(agg)) {
            // Recuento de VALORES del campo (como Count(campo) en Qlik): las celdas vacías no cuentan, igual que en
            // Promedio. Sin campo conocido, el número de filas.
            if (measIdx < 0) return rowIdx.length;
            long n = 0;
            for (int r : rowIdx) { String raw = cell(rows.get(r), measIdx); if (raw != null && !raw.isBlank()) n++; }
            return n;
        }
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
        return distribution(tables, spec, effectiveTypes, null);
    }

    /** {@link #distribution(Map, QuerySpec, Map)} con los enlaces del modelado de datos (null = por nombre). */
    public static DistributionResult distribution(Map<String, DataFrame> tables, QuerySpec spec,
                                                  Map<String, Map<String, String>> effectiveTypes, List<DataModel.Link> links) {
        if (spec.dimension() == null) throw new IllegalArgumentException("Falta la dimensión (el grupo).");
        if (spec.measures() == null || spec.measures().isEmpty()) throw new IllegalArgumentException("Falta la medida.");
        MeasureSpec m = spec.measures().get(0);
        List<DataModel.PairLink> pairs = DataModel.pairs(links != null ? links : List.of());
        if (tables.containsKey(spec.dimension().table()) && !connected(pairs, m.table(), spec.dimension().table()))
            throw new IllegalArgumentException(UNRELATED_MSG);
        tables = associate(tables, spec.selections(), pairs);
        DataFrame df = tables.get(m.table());
        if (df == null) throw new IllegalArgumentException("La tabla de la medida no existe: " + m.table());
        DataFrame f = withDim(tables, df, m.table(), spec.dimension(), spec.selections(), pairs);
        if (f == null) throw new IllegalArgumentException("No se pudo llevar la dimensión «" + spec.dimension().field()
                + "» a la tabla de la medida (sin campo en común).");
        FieldRef detail = spec.detail();
        if (detail != null && detail.field() != null && !detail.field().isBlank()) {
            f = withDim(tables, f, m.table(), detail, spec.selections(), pairs);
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
        return fieldStates(tables, field, selections, null);
    }

    /** {@link #fieldStates(Map, String, Map)} con los enlaces del modelado de datos (null = por nombre). */
    public static List<Map<String, Object>> fieldStates(Map<String, DataFrame> tables, String field, Map<String, List<Object>> selections,
                                                        List<DataModel.Link> links) {
        Map<String, List<Object>> others = new LinkedHashMap<>();
        if (selections != null) selections.forEach((k, v) -> { if (!k.equals(field) && v != null && !v.isEmpty()) others.put(k, v); });
        Map<String, boolean[]> keep = associateKeep(tables, others, DataModel.pairs(links != null ? links : List.of()));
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

    /**
     * Medidas de tablas distintas con una dimensión: cada medida se agrega sobre las filas de su tabla con la dimensión
     * llevada por el camino de relaciones del modelo, y los resultados se alinean por etiqueta (orden de aparición).
     * Una medida sin valor para una etiqueta vale 0. {@code null} si alguna medida no llega a la dimensión.
     */
    private static QueryResult perMeasure(Map<String, DataFrame> tables, QuerySpec spec, List<MeasureSpec> measures,
                                          List<DataModel.PairLink> pairs,
                                          Map<String, Map<String, String>> effectiveTypes,
                                          Map<String, Map<String, String>> displays) {
        LinkedHashMap<Object, Double[]> byLabel = new LinkedHashMap<>();
        List<String> names = new ArrayList<>();
        for (int mi = 0; mi < measures.size(); mi++) {
            MeasureSpec m = measures.get(mi);
            DataFrame mt = tables.get(m.table());
            if (mt == null) return null;
            DataFrame mapped = withDim(tables, mt, m.table(), spec.dimension(), spec.selections(), pairs);
            if (mapped == null) return null;
            QueryResult r = aggregateDim(mapped, applySelections(mapped, spec.selections()), spec, List.of(m), effectiveTypes, displays);
            if (r.series().isEmpty()) return null;
            names.add(r.series().get(0).label());
            for (int i = 0; i < r.labels().size(); i++) {
                Double[] row = byLabel.computeIfAbsent(r.labels().get(i), k -> new Double[measures.size()]);
                row[mi] = r.series().get(0).values().get(i);
            }
        }
        List<Object> labels = new ArrayList<>(byLabel.keySet());
        List<SeriesOut> series = new ArrayList<>();
        for (int mi = 0; mi < measures.size(); mi++) {
            List<Double> vals = new ArrayList<>(labels.size());
            for (Double[] row : byLabel.values()) vals.add(row[mi] == null ? 0.0 : row[mi]);
            series.add(new SeriesOut(names.get(mi), vals));
        }
        return new QueryResult(labels, series.get(0).values(), null, series);
    }

    /**
     * Añade a {@code mt} (filas de la tabla {@code mtName}) la columna {@code d.field()} tomándola de la tabla de la
     * dimensión por el camino de relaciones del modelo (clave compartida, relación explícita o tabla de enlace).
     */
    private static DataFrame withDim(Map<String, DataFrame> tables, DataFrame mt, String mtName, FieldRef d,
                                     Map<String, List<Object>> selections, List<DataModel.PairLink> pairs) {
        if (mt.indexOf(d.field()) >= 0) return mt; // ya está (misma tabla o dimensión calculada)
        DataFrame dim = d.table() == null ? null : tables.get(d.table());
        if (dim == null || dim == mt) return null;
        if (pairs == null || mtName == null) return withDimFromKey(dim, mt, d.field(), selections);
        List<DataModel.Step> path = DataModel.path(pairs, mtName, d.table());
        if (path == null || path.isEmpty()) return null;
        return withDimByPath(tables, mt, path, d.field(), selections);
    }

    /**
     * Lleva la etiqueta {@code dimField} desde la última tabla del camino hasta {@code mt}: en cada salto se construye
     * clave → etiqueta con los campos de la relación (la primera pareja gana, como con la clave compartida). Las filas
     * de {@code mt} sin pareja quedan fuera.
     */
    private static DataFrame withDimByPath(Map<String, DataFrame> tables, DataFrame mt, List<DataModel.Step> path,
                                           String dimField, Map<String, List<Object>> selections) {
        DataModel.Step last = path.get(path.size() - 1);
        DataFrame dim = tables.get(last.to());
        int dd = dim.indexOf(dimField);
        int[] dk = DataModel.indexes(dim, last.toFields());
        if (dd < 0 || dk == null) return null;
        boolean[] dkeep = applySelections(dim, selections);
        Map<String, String> label = new HashMap<>();
        for (int r = 0; r < dim.rowCount(); r++) {
            if (!dkeep[r]) continue;
            List<String> row = dim.rows().get(r);
            label.putIfAbsent(DataModel.key(row, dk), cell(row, dd));
        }
        for (int s = path.size() - 2; s >= 0; s--) {
            DataModel.Step step = path.get(s), next = path.get(s + 1);
            DataFrame t = tables.get(step.to());
            int[] in = DataModel.indexes(t, next.fromFields()), outIdx = DataModel.indexes(t, step.toFields());
            if (in == null || outIdx == null) return null;
            boolean[] tkeep = applySelections(t, selections);
            Map<String, String> nl = new HashMap<>();
            for (int r = 0; r < t.rowCount(); r++) {
                if (!tkeep[r]) continue;
                List<String> row = t.rows().get(r);
                String k = DataModel.key(row, in);
                if (label.containsKey(k)) nl.putIfAbsent(DataModel.key(row, outIdx), label.get(k));
            }
            label = nl;
        }
        int[] mk = DataModel.indexes(mt, path.get(0).fromFields());
        if (mk == null) return null;
        List<String> cols = new ArrayList<>(mt.columns());
        cols.add(dimField);
        List<List<String>> rows = new ArrayList<>();
        for (List<String> row : mt.rows()) {
            String k = DataModel.key(row, mk);
            if (!label.containsKey(k)) continue;
            List<String> nr = new ArrayList<>(row);
            while (nr.size() < mt.columns().size()) nr.add(null);
            nr.add(label.get(k));
            rows.add(nr);
        }
        return new DataFrame(cols, rows);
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
    /** Aviso de un gráfico que cruza tablas sin relación en el modelo. */
    public static final String UNRELATED_MSG = "Estas tablas no están relacionadas: relaciónalas en Modelado de datos.";

    /** ¿Hay un camino de relaciones entre las dos tablas? (la misma tabla siempre). */
    static boolean connected(List<DataModel.PairLink> pairs, String a, String b) {
        return java.util.Objects.equals(a, b) || DataModel.path(pairs, a, b) != null;
    }

    /**
     * Resultado vacío con aviso si la dimensión (o la segunda) vive en una tabla sin camino de relaciones hasta la tabla
     * de alguna medida; null si todo está relacionado.
     */
    static QueryResult unrelated(Map<String, DataFrame> tables, QuerySpec spec, List<MeasureSpec> measures, List<DataModel.PairLink> pairs) {
        if (tables == null) return null;
        List<String> dims = new ArrayList<>();
        if (spec.dimension() != null && tables.containsKey(spec.dimension().table())) dims.add(spec.dimension().table());
        if (spec.dimension2() != null && tables.containsKey(spec.dimension2().table())) dims.add(spec.dimension2().table());
        if (spec.chained()) for (FieldRef d : spec.dimensions())
            if (d != null && tables.containsKey(d.table())) dims.add(d.table());
        Set<String> bad = new java.util.LinkedHashSet<>();
        for (String d : dims) for (MeasureSpec m : measures)
            if (tables.containsKey(m.table()) && !connected(pairs, m.table(), d)) { bad.add(m.table()); bad.add(d); }
        if (bad.isEmpty()) return null;
        return new QueryResult(List.of(), List.of(), null, List.of(), null, null, null,
                Map.of("code", "unrelated_tables", "message", UNRELATED_MSG, "tables", new ArrayList<>(bad)));
    }

    static Map<String, DataFrame> associate(Map<String, DataFrame> tables, Map<String, List<Object>> selections) {
        return associate(tables, selections, tables == null ? List.of() : DataModel.pairs(DataModel.byName(tables)));
    }

    static Map<String, DataFrame> associate(Map<String, DataFrame> tables, Map<String, List<Object>> selections,
                                            List<DataModel.PairLink> pairs) {
        if (tables == null || tables.size() < 2 || selections == null || selections.isEmpty()) return tables;
        Map<String, boolean[]> keep = associateKeep(tables, selections, pairs);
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
        return associateKeep(tables, selections, DataModel.pairs(DataModel.byName(tables)));
    }

    /**
     * Filas vivas de cada tabla tras las selecciones y su propagación por los enlaces del modelo (punto fijo). Cada par
     * de tablas se enlaza por la combinación de TODOS sus campos de enlace (clave compuesta / sintética), aunque los
     * campos se llamen distinto en cada lado.
     */
    static Map<String, boolean[]> associateKeep(Map<String, DataFrame> tables, Map<String, List<Object>> selections,
                                                List<DataModel.PairLink> pairs) {
        List<String> names = new ArrayList<>(tables.keySet());
        Map<String, boolean[]> keep = new LinkedHashMap<>();
        for (String n : names) keep.put(n, applySelections(tables.get(n), selections));
        if (names.size() < 2 || selections == null || selections.isEmpty()) return keep;
        // Enlaces dirigidos (tabla a, columnas ia) -> (tabla b, columnas ib), en los dos sentidos.
        List<Object[]> links = new ArrayList<>();
        for (DataModel.PairLink p : pairs) {
            DataFrame da = tables.get(p.a()), db = tables.get(p.b());
            if (da == null || db == null) continue;
            int[] ia = DataModel.indexes(da, p.af()), ib = DataModel.indexes(db, p.bf());
            if (ia == null || ib == null) continue;
            links.add(new Object[]{p.a(), ia, p.b(), ib});
            links.add(new Object[]{p.b(), ib, p.a(), ia});
        }
        // Propagación como en Qlik: cada tabla con selecciones propias empuja su restricción hacia fuera, por el grafo de
        // enlaces y sin volver atrás (recorrido en anchura, cada tabla se alcanza una sola vez), y la restricción final de
        // una tabla es la intersección de lo que le llega de cada origen. Así una tabla que queda vacía (p. ej. un producto
        // sin ventas) no vacía a las demás: un presupuesto de ese producto sigue visible.
        Map<String, boolean[]> own = new LinkedHashMap<>();
        for (String n : names) own.put(n, keep.get(n).clone());
        for (String origin : names) {
            boolean restricted = false;
            for (boolean k : own.get(origin)) if (!k) { restricted = true; break; }
            if (!restricted) continue;
            Map<String, boolean[]> mask = new HashMap<>();
            mask.put(origin, own.get(origin));
            java.util.ArrayDeque<String> queue = new java.util.ArrayDeque<>(List.of(origin));
            while (!queue.isEmpty()) {
                String a = queue.poll();
                DataFrame da = tables.get(a);
                boolean[] ka = mask.get(a);
                for (Object[] l : links) {
                    if (!a.equals(l[0])) continue;
                    String b = (String) l[2];
                    if (mask.containsKey(b)) continue;
                    int[] ia = (int[]) l[1], ib = (int[]) l[3];
                    DataFrame db = tables.get(b);
                    Set<String> alive = new HashSet<>();
                    for (int r = 0; r < da.rowCount(); r++) if (ka[r]) alive.add(DataModel.key(da.rows().get(r), ia));
                    boolean[] kb = new boolean[db.rowCount()];
                    for (int r = 0; r < kb.length; r++) kb[r] = alive.contains(DataModel.key(db.rows().get(r), ib));
                    mask.put(b, kb);
                    queue.add(b);
                }
            }
            for (var e : mask.entrySet()) {
                if (e.getKey().equals(origin)) continue;
                boolean[] k = keep.get(e.getKey()), m = e.getValue();
                for (int r = 0; r < k.length; r++) if (!m[r]) k[r] = false;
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
