package io.datasense.model;

import jakarta.validation.constraints.NotBlank;

import java.util.List;
import java.util.Map;

/**
 * Modelos de datos (records) de la API. Equivalen a los Pydantic del backend
 * Python (schemas/models.py) y mantienen los mismos nombres de campo JSON.
 */
public final class AppModels {

    private AppModels() {}

    // ---- apps ----
    public record AppCreate(@NotBlank String name) {}

    /**
     * Aplicación. {@code stage}: personal | desarrollo | produccion. {@code sheets}/{@code published}:
     * total de hojas y cuántas están publicadas (visibles para un visualizador en Producción).
     */
    public record AppOut(String id, String name, String created_at, String stage, String owner_id,
                         String owner_name, int sheets, int published,
                         String space_id, String space_name, String space_type, String source_app_id,
                         int publish_version, String published_at, String published_by) {}

    // ---- collections ----
    public record CollectionCreate(@NotBlank String name, String description, String visibility) {}

    /** Colección: solo organiza apps. {@code items} son las apps de la colección que el usuario puede ver. */
    public record CollectionOut(String id, String name, String description, String visibility,
                                String owner_id, String owner_name, String created_at, String updated_at,
                                int items_count, List<AppOut> items) {}

    // ---- tables / columns ----
    public record ColumnProfile(String name, String type, int null_count,
                                int distinct_count, int total_count, List<Object> sample) {}

    public record TableOut(String id, String app_id, String name, String source_name,
                           String created_at, int rows, List<ColumnProfile> columns,
                           List<Map<String, Object>> preview, boolean direct, String rows_at) {}

    // ---- sheets ----
    public record SheetDoc(String title, String description,
                           List<Map<String, Object>> objects, Map<String, Object> props) {}

    public record SheetOut(String id, String app_id, String title, String description,
                           int position, List<Map<String, Object>> objects,
                           Map<String, Object> props, String visibility,
                           String created_at, String updated_at) {}

    public record VisibilityUpdate(String visibility) {}

    // ---- query ----
    /** Dimensión: campo físico, o dimensión calculada si trae {@code expr} (se evalúa por fila y se agrupa como {@code field}). */
    public record FieldRef(String table, String field, String expr) {}

    /**
     * Medida de una consulta. Simple: {table, field, agg}. Compuesta (fx con aritmética entre agregaciones,
     * agregación sobre una expresión o Count DISTINCT): además {@code formula} (expresión de fila sobre los
     * marcadores [__a0], [__a1]…) y {@code parts} ([{agg, field|expr, distinct}]), tal como los devuelve
     * {@code Expressions.compile}.
     */
    public record MeasureSpec(String table, String field, String agg, String label,
                              String formula, List<Map<String, Object>> parts) {
        public boolean composite() { return formula != null && !formula.isBlank() && parts != null && !parts.isEmpty(); }
    }

    /**
     * Consulta de agregación. {@code dimension2} (opcional) pide un cruce de dos dimensiones en UNA consulta
     * (tabla dinámica, cuadrícula, Sankey): la respuesta trae {@code labels2} y {@code matrix}. {@code detail}
     * (opcional) solo lo usa {@code /query/distribution}: campo de detalle en el que se evalúa la medida.
     */
    public record QuerySpec(FieldRef dimension, List<MeasureSpec> measures,
                            String chart_type, Map<String, List<Object>> selections,
                            FieldRef dimension2, FieldRef detail, List<FieldRef> dimensions) {
        public QuerySpec(FieldRef dimension, List<MeasureSpec> measures, String chart_type, Map<String, List<Object>> selections) {
            this(dimension, measures, chart_type, selections, null, null, null);
        }
        public QuerySpec(FieldRef dimension, List<MeasureSpec> measures, String chart_type, Map<String, List<Object>> selections,
                         FieldRef dimension2, FieldRef detail) {
            this(dimension, measures, chart_type, selections, dimension2, detail, null);
        }
        /** Consulta de tabla con varias dimensiones encadenadas (columnas): dos o más {@code dimensions} activan ese modo. */
        public boolean chained() { return dimensions != null && dimensions.size() >= 2; }
        /** Dimensiones de una tabla: {@code dimensions} si vienen, o la {@code dimension} de siempre. */
        public List<FieldRef> chainDims() {
            if (dimensions != null && dimensions.stream().anyMatch(java.util.Objects::nonNull))
                return dimensions.stream().filter(java.util.Objects::nonNull).toList();
            return dimension == null ? List.of() : List.of(dimension);
        }
        /**
         * Tabla simple solo con dimensiones (sin medidas): una fila por combinación distinta de valores, como
         * {@code SELECT DISTINCT}. Solo para {@code chart_type = "table"} o cuando llega {@code dimensions}.
         */
        public boolean distinctOnly() {
            return (measures == null || measures.isEmpty()) && !chainDims().isEmpty()
                    && (dimensions != null || "table".equals(chart_type));
        }
    }

    /**
     * Resultado. Con {@code dimension2}: {@code labels2} son los valores de la 2.ª dimensión y
     * {@code matrix[medida][i][j]} el valor de la medida para {@code labels[i]} × {@code labels2[j]}
     * (null = no hay filas para ese cruce).
     */
    public record QueryResult(List<Object> labels, List<Double> values,
                              Double value, List<SeriesOut> series,
                              List<Object> labels2, List<List<List<Double>>> matrix,
                              Map<String, Object> direct, Map<String, Object> warning,
                              List<List<Object>> dimension_labels) {
        public QueryResult(List<Object> labels, List<Double> values, Double value, List<SeriesOut> series) {
            this(labels, values, value, series, null, null, null, null, null);
        }
        public QueryResult(List<Object> labels, List<Double> values, Double value, List<SeriesOut> series,
                           List<Object> labels2, List<List<List<Double>>> matrix,
                           Map<String, Object> direct, Map<String, Object> warning) {
            this(labels, values, value, series, labels2, matrix, direct, warning, null);
        }
        public QueryResult(List<Object> labels, List<Double> values, Double value, List<SeriesOut> series,
                           List<Object> labels2, List<List<List<Double>>> matrix) {
            this(labels, values, value, series, labels2, matrix, null, null);
        }
        public QueryResult(List<Object> labels, List<Double> values, Double value, List<SeriesOut> series,
                           List<Object> labels2, List<List<List<Double>>> matrix, Map<String, Object> direct) {
            this(labels, values, value, series, labels2, matrix, direct, null);
        }
        /** Detalle de una consulta directa (motor, caché, tiempo, bytes, avisos); null en el resto de motores. */
        public QueryResult withDirect(Map<String, Object> info) {
            return new QueryResult(labels, values, value, series, labels2, matrix, info, warning, dimension_labels);
        }
    }

    /** Resumen estadístico de un grupo: cuartiles tipo 7 (interpolación lineal), bigotes Tukey 1,5×IQR y atípicos. */
    public record DistGroup(Object label, long count, double min, double q1, double median, double q3, double max,
                            double mean, double whiskerLow, double whiskerHigh,
                            List<Double> outliers, List<Double> points) {}

    /** {@code basis}: «detail:campo» (medida evaluada por cada valor del detalle) o «row» (valor de cada fila). */
    public record DistributionResult(String basis, List<DistGroup> groups) {}

    public record SeriesOut(String label, List<Double> values) {}
}
