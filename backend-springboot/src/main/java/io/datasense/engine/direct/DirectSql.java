package io.datasense.engine.direct;

import io.datasense.engine.ExprLang;
import io.datasense.engine.direct.DirectException.Kind;
import io.datasense.engine.direct.DirectTables.Meta;
import io.datasense.model.AppModels.MeasureSpec;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Traductor de la consulta de un objeto de la hoja a SQL de agregación. Usa solo construcciones comunes a Trino
 * (Athena) y DuckDB: {@code GROUP BY}, {@code GROUPING SETS}, {@code TRY_CAST}, {@code COUNT(DISTINCT)}.
 */
final class DirectSql {

    private DirectSql() {}

    private static final Pattern INT = Pattern.compile("-?\\d+(\\.\\d+)?");
    private static final Pattern ISO_DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final Pattern MARK = Pattern.compile("\\[__a(\\d+)]");
    private static final Pattern COLREF = Pattern.compile("\\[([^\\]]+)]");
    private static final Pattern ARITH = Pattern.compile("[\\s\\d.+\\-*/()]*");

    static String ident(String name) { return "\"" + name.replace("\"", "\"\"") + "\""; }

    static String lit(String s) { return "'" + s.replace("'", "''") + "'"; }

    /** Normaliza el SQL para la clave de caché: espacios colapsados, sin punto y coma final. */
    static String normalize(String sql) { return sql.trim().replaceAll("\\s+", " ").replaceAll(";$", ""); }

    /** Tipo lógico (number/date/text) a partir del tipo del motor remoto. */
    static String logical(String raw) {
        String t = raw == null ? "" : raw.toLowerCase().trim();
        if (t.matches("(tinyint|smallint|int|integer|bigint|hugeint|utinyint|usmallint|uinteger|ubigint|float|double|real|decimal.*|numeric.*)")) return "number";
        if (t.startsWith("date") || t.startsWith("timestamp")) return "date";
        return "text";
    }

    private static boolean isNumeric(String raw) { return "number".equals(logical(raw)); }

    private static boolean isString(String raw) {
        String t = raw == null ? "" : raw.toLowerCase();
        return t.startsWith("varchar") || t.startsWith("string") || t.startsWith("char") || t.isEmpty();
    }

    /** Resultado de armar el WHERE: la cláusula, si toca una clave de partición y qué selecciones no aplican. */
    record Filter(String clause, boolean partitionPruned, List<String> foreign) {}

    static Filter where(Meta m, Map<String, List<Object>> selections, String skipField) {
        List<String> parts = new ArrayList<>();
        List<String> foreign = new ArrayList<>();
        boolean pruned = false;
        if (selections != null) {
            for (var e : new java.util.TreeMap<>(selections).entrySet()) {
                String col = e.getKey();
                if (e.getValue() == null || e.getValue().isEmpty()) continue;
                if (col.equals(skipField)) continue;
                if (!m.columns().contains(col)) { foreign.add(col); continue; }
                parts.add(predicate(m, col, e.getValue()));
                if (m.partitions().contains(col)) pruned = true;
            }
        }
        return new Filter(parts.isEmpty() ? "" : " WHERE " + String.join(" AND ", parts), pruned, foreign);
    }

    private static String predicate(Meta m, String col, List<Object> values) {
        String raw = m.rawType(col);
        boolean wantsNull = false;
        TreeSet<String> vals = new TreeSet<>();
        for (Object v : values) {
            if (v == null) { wantsNull = true; continue; }
            String s = String.valueOf(v);
            if (s.isEmpty()) wantsNull = true;
            if (!s.isEmpty() || isString(raw)) vals.add(s);
        }
        String c = ident(col);
        String cond;
        if (vals.isEmpty()) cond = "FALSE";
        else if (isNumeric(raw) && vals.stream().allMatch(v -> INT.matcher(v).matches())) cond = c + " IN (" + String.join(",", vals) + ")";
        else if (raw.toLowerCase().equals("date") && vals.stream().allMatch(v -> ISO_DATE.matcher(v).matches()))
            cond = c + " IN (" + String.join(",", vals.stream().map(v -> "DATE " + lit(v)).toList()) + ")";
        else if (isString(raw)) cond = c + " IN (" + String.join(",", vals.stream().map(DirectSql::lit).toList()) + ")";
        else cond = "CAST(" + c + " AS VARCHAR) IN (" + String.join(",", vals.stream().map(DirectSql::lit).toList()) + ")";
        return wantsNull ? "(" + cond + " OR " + c + " IS NULL)" : cond;
    }

    // ---------------------------------------------------------------- medidas

    private static String num(Meta m, String col) {
        return isNumeric(m.rawType(col)) ? "CAST(" + ident(col) + " AS DOUBLE)" : "TRY_CAST(" + ident(col) + " AS DOUBLE)";
    }

    /** Expresión de fila de una parte compuesta ({@code [precio]*[cantidad]}) a SQL; solo aritmética. */
    private static String rowExpr(Meta m, String expr, String measure) {
        String rest = COLREF.matcher(expr).replaceAll("");
        if (!ARITH.matcher(rest).matches()) return "(" + nativeSql(m, expr, measure) + ")";
        Matcher mt = COLREF.matcher(expr);
        StringBuilder sb = new StringBuilder();
        while (mt.find()) {
            if (!m.columns().contains(mt.group(1)))
                throw new DirectException(Kind.UNSUPPORTED, "La medida «" + measure + "» usa el campo «" + mt.group(1) + "», que no está en la tabla en consulta directa.");
            mt.appendReplacement(sb, Matcher.quoteReplacement(num(m, mt.group(1))));
        }
        mt.appendTail(sb);
        return "(" + sb + ")";
    }

    /**
     * Expresión de fila en la sintaxis interna ({@code If([estado]='A', [valor], 0)}, FILTER (WHERE …), CASE, IN, LIKE…) a SQL.
     * Se analiza y se vuelve a emitir desde el árbol (no se copia texto del usuario), y cada campo debe existir en la tabla.
     */
    private static String nativeSql(Meta m, String expr, String measure) {
        try {
            for (String f : ExprLang.fieldsOf(expr, null))
                if (!f.startsWith("__a") && !m.columns().contains(f))
                    throw new DirectException(Kind.UNSUPPORTED, "La medida «" + measure + "» usa el campo «" + f + "», que no está en la tabla en consulta directa.");
            return ExprLang.nativeToSql(expr);
        } catch (DirectException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new DirectException(Kind.UNSUPPORTED, "La medida «" + measure + "» usa una expresión que la consulta directa no puede traducir a SQL: " + e.getMessage());
        }
    }

    private static String simple(Meta m, MeasureSpec ms, Map<String, String> effectiveTypes) {
        String agg = ms.agg() == null || ms.agg().isBlank() ? "sum" : ms.agg().toLowerCase();
        String field = ms.field();
        boolean known = field != null && m.columns().contains(field);
        String type = effectiveTypes == null ? null : effectiveTypes.get(field);
        if (type == null || type.isBlank()) type = known ? m.type(field) : "text";
        if (!known) return "CAST(COUNT(*) AS DOUBLE)";
        // Recuento de valores no vacíos del campo (como en Qlik y en el motor en memoria).
        String nonBlank = "CAST(COUNT(NULLIF(TRIM(CAST(" + ident(field) + " AS VARCHAR)), '')) AS DOUBLE)";
        if (agg.equals("count")) return nonBlank;
        String col = num(m, field);
        String sql = switch (agg) {
            case "avg" -> "COALESCE(AVG(" + col + "), 0)";
            case "min" -> "COALESCE(MIN(" + col + "), 0)";
            case "max" -> "COALESCE(MAX(" + col + "), 0)";
            default -> "COALESCE(SUM(" + col + "), 0)";
        };
        // Campo de texto (p. ej. una columna string de Athena con números): se agregan sus valores numéricos, como en
        // Qlik; solo si no tiene ningún número en todo el resultado (texto puro) se cuenta.
        return "number".equals(type) ? sql : numericOrCount(col, sql, nonBlank);
    }

    /** {@code sql} si el campo tiene algún valor numérico en la consulta; si es texto puro, su recuento de valores. */
    static String numericOrCount(String col, String sql, String count) {
        return "CASE WHEN SUM(COUNT(" + col + ")) OVER () = 0 THEN " + count + " ELSE " + sql + " END";
    }

    private static String composite(Meta m, MeasureSpec ms) {
        String label = ms.label() == null || ms.label().isBlank() ? String.valueOf(ms.field()) : ms.label();
        List<String> parts = new ArrayList<>();
        for (Map<String, Object> p : ms.parts()) {
            String agg = String.valueOf(p.getOrDefault("agg", "sum")).toLowerCase();
            boolean distinct = Boolean.TRUE.equals(p.get("distinct")) || "true".equals(String.valueOf(p.get("distinct")));
            Object expr = p.get("expr"), field = p.get("field");
            boolean hasExpr = expr != null && !String.valueOf(expr).isBlank();
            boolean hasField = field != null && !String.valueOf(field).isBlank();
            if (hasField && !hasExpr && !m.columns().contains(String.valueOf(field)))
                throw new DirectException(Kind.UNSUPPORTED, "La medida «" + label + "» usa el campo «" + field + "», que no está en la tabla en consulta directa.");
            String target = hasExpr ? rowExpr(m, String.valueOf(expr), label) : hasField ? ident(String.valueOf(field)) : null;
            String sql;
            if (agg.equals("count")) {
                sql = target == null ? "CAST(COUNT(*) AS DOUBLE)" : "CAST(COUNT(" + (distinct ? "DISTINCT " : "") + target + ") AS DOUBLE)";
            } else {
                if (target == null) throw new DirectException(Kind.UNSUPPORTED, "La medida «" + label + "» no indica sobre qué campo agregar.");
                String col = hasExpr ? "TRY_CAST(" + target + " AS DOUBLE)" : num(m, String.valueOf(field));
                sql = switch (agg) {
                    case "avg" -> "AVG(" + col + ")";
                    case "min" -> "MIN(" + col + ")";
                    case "max" -> "MAX(" + col + ")";
                    default -> "SUM(" + col + ")";
                };
            }
            parts.add(sql);
        }
        String formula = ms.formula();
        if (!ARITH.matcher(MARK.matcher(formula).replaceAll("")).matches()) {
            // Con funciones (Round, If…): se traduce y los marcadores __aN vuelven a ser las agregaciones.
            formula = nativeSql(m, formula, label).replaceAll("\\b__a(\\d+)\\b", "[__a$1]");
        }
        Matcher mt = MARK.matcher(formula);
        StringBuilder sb = new StringBuilder();
        while (mt.find()) {
            int i = Integer.parseInt(mt.group(1));
            if (i >= parts.size()) throw new DirectException(Kind.UNSUPPORTED, "La fórmula de la medida «" + label + "» hace referencia a una agregación que no existe.");
            mt.appendReplacement(sb, Matcher.quoteReplacement("(" + parts.get(i) + ")"));
        }
        mt.appendTail(sb);
        return "(" + sb + ")";
    }

    static List<String> measures(Meta m, List<MeasureSpec> specs, Map<String, String> effectiveTypes) {
        List<String> out = new ArrayList<>();
        for (MeasureSpec ms : specs) out.add(ms.composite() ? composite(m, ms) : simple(m, ms, effectiveTypes));
        return out;
    }

    // ---------------------------------------------------------------- consultas

    private static String select(List<String> measures, String ignored) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < measures.size(); i++) sb.append(i == 0 ? "" : ", ").append(measures.get(i)).append(" AS ").append(ident("__m" + i));
        return sb.toString();
    }

    static String total(Meta m, List<String> measures, Filter f) {
        return "SELECT " + select(measures, "") + " FROM " + m.from() + f.clause();
    }

    static String oneDimension(Meta m, String dim, boolean dateDim, List<String> measures, Filter f, int limit) {
        return "SELECT CAST(" + ident(dim) + " AS VARCHAR) AS \"__l\"" + (measures.isEmpty() ? "" : ", " + select(measures, "x"))
                + " FROM " + m.from() + f.clause() + " GROUP BY 1 ORDER BY " + (dateDim ? "1" : "\"__m0\" DESC, 1") + " LIMIT " + limit;
    }

    /** Celdas (dim1 × dim2) y totales por dim1 en UNA consulta, con GROUPING SETS. Columnas: l, l2, g, medidas. */
    static String twoDimensions(Meta m, String d1, String d2, List<String> measures, Filter f, int limit) {
        return "SELECT CAST(" + ident(d1) + " AS VARCHAR) AS \"__l\", CAST(" + ident(d2) + " AS VARCHAR) AS \"__l2\", GROUPING(" + ident(d2)
                + ") AS \"__g\"" + (measures.isEmpty() ? "" : ", " + select(measures, "x")) + " FROM " + m.from() + f.clause()
                + " GROUP BY GROUPING SETS ((" + ident(d1) + ", " + ident(d2) + "), (" + ident(d1) + ")) ORDER BY 1, 2 LIMIT " + limit;
    }

    /**
     * Tabla simple con N dimensiones: una fila por combinación (GROUP BY de todas). Sin medidas equivale a
     * {@code SELECT DISTINCT}. Columnas: {@code __d0…__dN-1} y luego las medidas {@code __m0…}.
     */
    static String chain(Meta m, List<String> dims, List<String> measures, Filter f, int limit) {
        StringBuilder sb = new StringBuilder("SELECT ");
        List<String> pos = new ArrayList<>();
        for (int k = 0; k < dims.size(); k++) {
            sb.append(k == 0 ? "" : ", ").append("CAST(").append(ident(dims.get(k))).append(" AS VARCHAR) AS ").append(ident("__d" + k));
            pos.add(String.valueOf(k + 1));
        }
        if (!measures.isEmpty()) sb.append(", ").append(select(measures, "x"));
        return sb.append(" FROM ").append(m.from()).append(f.clause()).append(" GROUP BY ").append(String.join(", ", pos))
                .append(" ORDER BY ").append(String.join(", ", pos)).append(" LIMIT ").append(limit).toString();
    }

    static String values(Meta m, String field, Filter f, String search, int limit) {
        String where = f.clause();
        if (search != null && !search.isBlank()) {
            String esc = search.toLowerCase().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
            String like = "LOWER(CAST(" + ident(field) + " AS VARCHAR)) LIKE " + lit("%" + esc + "%") + " ESCAPE '\\'";
            where = where.isEmpty() ? " WHERE " + like : where + " AND " + like;
        }
        return "SELECT DISTINCT CAST(" + ident(field) + " AS VARCHAR) AS \"__v\" FROM " + m.from() + where + " ORDER BY 1 LIMIT " + limit;
    }

    /** Claves de partición sobre las que la consulta NO filtra (vacío si la tabla no es particionada o ya filtra por una). */
    static Set<String> unprunedPartitions(Meta m, Filter f) {
        if (m.partitions().isEmpty() || f.partitionPruned()) return Set.of();
        return new LinkedHashSet<>(m.partitions());
    }
}
