package io.datasense.engine;

import io.datasense.engine.transform.RowExpression;
import io.datasense.repo.CalculatedFieldRepository.Def;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Campos calculados por fila de una tabla: se evalúan con {@link RowExpression} (la misma gramática de las columnas
 * calculadas del asistente) y se materializan como una columna más del CSV de la tabla. Se reaplican al recargarla.
 */
public final class CalculatedFields {

    private CalculatedFields() {}

    /** Forma interna ([campo], If, &amp;) de una expresión escrita en SQL o en la sintaxis anterior. */
    public static String nativeOf(String expr, Collection<String> columns) {
        if (expr == null || expr.isBlank()) throw new Expressions.ExpressionError("La fórmula está vacía.");
        return ExprLang.toNative(expr, columns);
    }

    /** Copia del DataFrame sin las columnas indicadas. */
    public static DataFrame without(DataFrame df, Set<String> names) {
        if (names.isEmpty()) return df;
        List<Integer> keep = new ArrayList<>();
        List<String> cols = new ArrayList<>();
        for (int i = 0; i < df.columns().size(); i++) if (!names.contains(df.columns().get(i))) { keep.add(i); cols.add(df.columns().get(i)); }
        if (keep.size() == df.columns().size()) return df;
        List<List<String>> rows = new ArrayList<>(df.rowCount());
        for (List<String> r : df.rows()) {
            List<String> nr = new ArrayList<>(keep.size());
            for (int i : keep) nr.add(i < r.size() ? r.get(i) : null);
            rows.add(nr);
        }
        return new DataFrame(cols, rows);
    }

    /**
     * Añade al DataFrame, en orden, cada campo calculado (un campo puede usar los anteriores). Un campo que no se puede
     * calcular (fórmula inválida, campo inexistente o nombre ya ocupado por una columna de origen) se omite y deja un
     * aviso en {@code warnings}. {@code strip} quita antes las columnas con esos nombres (la tabla viene del CSV ya
     * materializado); con {@code false} una columna de origen con el mismo nombre se respeta.
     */
    public static DataFrame apply(DataFrame df, List<Def> defs, boolean strip, List<String> warnings) {
        if (df == null || defs == null || defs.isEmpty()) return df;
        if (strip) { Set<String> names = new java.util.HashSet<>(); for (Def d : defs) names.add(d.name()); df = without(df, names); }
        for (Def d : defs) {
            if (df.indexOf(d.name()) >= 0) {
                warnings.add("El campo calculado «" + d.name() + "» no se añadió: la tabla ya tiene una columna con ese nombre.");
                continue;
            }
            try {
                String nat = nativeOf(d.expr(), df.columns());
                List<String> missing = missing(nat, df.columns());
                if (!missing.isEmpty()) {
                    warnings.add("El campo calculado «" + d.name() + "» no se añadió: no existe el campo " + String.join(", ", missing) + ".");
                    continue;
                }
                df = Expressions.withCalculated(df, d.name(), nat);
            } catch (RuntimeException e) {
                warnings.add("El campo calculado «" + d.name() + "» no se añadió: " + e.getMessage());
            }
        }
        return df;
    }

    /** Campos que usa la fórmula y no están en la tabla. */
    public static List<String> missing(String nativeExpr, Collection<String> columns) {
        List<String> out = new ArrayList<>();
        for (String f : RowExpression.compile(nativeExpr).fields()) if (!columns.contains(f)) out.add("«" + f + "»");
        return out;
    }

    /** Valida y prueba la fórmula sobre las primeras filas. Lanza {@link Expressions.ExpressionError} con un mensaje legible. */
    public static Map<String, Object> preview(DataFrame df, String expr, int limit) {
        String nat;
        RowExpression ex;
        try {
            nat = nativeOf(expr, df.columns());
            ex = RowExpression.compile(nat);
        } catch (RowExpression.ExprError e) { throw new Expressions.ExpressionError(e.getMessage()); }
        List<String> used = ex.fields();
        if (used.isEmpty()) throw new Expressions.ExpressionError("La fórmula debe usar al menos un campo de la tabla, por ejemplo precio - costo.");
        List<String> missing = missing(nat, df.columns());
        if (!missing.isEmpty()) throw new Expressions.ExpressionError("No existe el campo " + String.join(", ", missing) + " en esta tabla.");
        List<Map<String, Object>> rows = new ArrayList<>();
        List<String> values = new ArrayList<>();
        int errors = 0, evaluated = 0;
        String firstError = null;
        int scan = Math.min(df.rowCount(), 500);
        for (int r = 0; r < scan; r++) {
            List<String> row = df.rows().get(r);
            String v = null;
            try {
                v = RowExpression.format(ex.eval(f -> {
                    int i = df.indexOf(f);
                    String s = i >= 0 && i < row.size() ? row.get(i) : null;
                    return s == null || s.isBlank() ? null : s;
                }));
            } catch (RuntimeException e) { errors++; if (firstError == null) firstError = e.getMessage(); }
            evaluated++;
            values.add(v == null ? "" : v);
            if (rows.size() < limit) {
                Map<String, Object> m = new LinkedHashMap<>();
                for (String f : used) { int i = df.indexOf(f); m.put(f, i >= 0 && i < row.size() ? row.get(i) : null); }
                m.put("__result", v);
                rows.add(m);
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("native", nat);
        out.put("fields", used);
        out.put("type", Profiler.inferType(values));
        out.put("rows", rows);
        out.put("evaluated", evaluated);
        out.put("empty", values.stream().filter(String::isEmpty).count());
        out.put("errors", errors);
        if (firstError != null) out.put("first_error", firstError);
        return out;
    }

    /** Nombre válido para una columna (sin corchetes ni saltos de línea). */
    public static String cleanName(String name) {
        String n = name == null ? "" : name.strip();
        if (n.isEmpty()) throw new Expressions.ExpressionError("Escribe un nombre para el campo calculado.");
        if (n.length() > 100) throw new Expressions.ExpressionError("El nombre admite como máximo 100 caracteres.");
        if (n.matches(".*[\\[\\]\\r\\n\"].*")) throw new Expressions.ExpressionError("El nombre no puede llevar corchetes, comillas dobles ni saltos de línea.");
        return n;
    }

    public static boolean sameName(String a, String b) { return a.toLowerCase(Locale.ROOT).equals(b.toLowerCase(Locale.ROOT)); }
}
