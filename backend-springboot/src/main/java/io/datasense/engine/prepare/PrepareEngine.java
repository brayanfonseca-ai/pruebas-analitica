package io.datasense.engine.prepare;

import io.datasense.engine.CalculatedFields;
import io.datasense.engine.transform.RowExpression;
import io.datasense.engine.transform.Values;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * Motor de «Preparar datos» (pasos aplicados estilo Power Query). Cada paso transforma un {@link Flow} (columnas +
 * iterador de filas) en otro; los pasos por fila son perezosos (memoria constante) y solo los que lo necesitan
 * (ordenar, agrupar, pivotar, rellenar con el siguiente/media, combinar) materializan datos. Los vacíos son {@code null}.
 */
public final class PrepareEngine {

    private PrepareEngine() {}

    /** Paso inválido (columna inexistente, parámetro faltante…): el mensaje va en español para la persona. */
    public static class StepError extends RuntimeException {
        public final String stepId;
        public StepError(String m) { this(m, null); }
        public StepError(String m, String stepId) { super(m); this.stepId = stepId; }
    }

    /** Tabla en curso de transformación. */
    public static final class Flow {
        public List<String> cols;
        public Iterator<String[]> it;
        /** Tipo declarado por {@code set_type}, por columna. */
        public final Map<String, String> types = new HashMap<>();
        /** Valores que no se pudieron convertir/calcular, por columna. */
        public final Map<String, long[]> errs = new HashMap<>();

        public Flow(List<String> cols, Iterator<String[]> it) { this.cols = cols; this.it = it; }

        int idx(String c) {
            int i = c == null ? -1 : cols.indexOf(c);
            if (i < 0) throw new StepError("No existe la columna «" + c + "» en este punto de los pasos.");
            return i;
        }

        Flow derive(List<String> newCols, Iterator<String[]> newIt) {
            Flow n = new Flow(newCols, newIt);
            for (var e : types.entrySet()) if (newCols.contains(e.getKey())) n.types.put(e.getKey(), e.getValue());
            for (var e : errs.entrySet()) if (newCols.contains(e.getKey())) n.errs.put(e.getKey(), e.getValue());
            return n;
        }
    }

    /** Acceso a las otras tablas del modelo (combinar / anexar): su versión preparada, en streaming. */
    public interface Ctx {
        Flow open(String table);
        /** Nombre legible de la tabla (para nombrar las columnas que trae una combinación). */
        default String label(String table) { return table; }
    }

    public record StepIssue(String stepId, String message) {}

    public static final Set<String> TYPES = Set.of("set_type", "rename", "drop", "keep", "reorder", "trim", "case", "replace", "fill",
            "drop_nulls", "dedupe", "filter", "split", "concat", "calc", "date_parts", "sort", "group", "unpivot", "pivot", "merge", "map", "append");

    /*
     * Parámetros por tipo de paso: {id, type, enabled, params}. Los de «Combinar»:
     *  - merge: {with_table, left_keys[], right_keys[], kind: left|inner|full|right|anti, columns[]?, prefix?}
     *    (puede multiplicar filas si la clave se repite en la otra tabla).
     *  - map (Mapear valores, ApplyMap de Qlik): {column, with_table, key, value, as, default?, replace?}
     *    column = clave en esta tabla; key/value = columnas del mapa; as = columna nueva (o, con replace=true,
     *    se sustituye column); default = valor sin coincidencia (vacío si no se indica). Nunca cambia el número
     *    de filas: con claves repetidas en el mapa usa la primera con valor.
     *  - append: {with_table}.
     */

    /** Pasos que necesitan DuckDB/SQL de otra forma o que no se pueden traducir (se usa para tablas big data). */
    public static boolean needsOtherTables(String type) { return "merge".equals(type) || "map".equals(type) || "append".equals(type); }

    /* ====================================================================================================== */
    /* Construcción del pipeline                                                                              */
    /* ====================================================================================================== */

    /**
     * Encadena los pasos habilitados sobre {@code in}. Con {@code lenient} un paso que falla se omite y se anota en
     * {@code issues}; sin él se lanza {@link StepError} con el id del paso.
     */
    public static Flow build(Flow in, List<Map<String, Object>> steps, Ctx ctx, boolean lenient, List<StepIssue> issues) {
        Flow f = in;
        for (Map<String, Object> s : steps) {
            if (Boolean.FALSE.equals(s.get("enabled"))) continue;
            String id = s.get("id") == null ? null : String.valueOf(s.get("id"));
            try {
                f = apply(f, s, ctx);
            } catch (StepError e) {
                if (!lenient) throw new StepError(label(s) + ": " + e.getMessage(), id);
                issues.add(new StepIssue(id, e.getMessage()));
            } catch (RuntimeException e) {
                String m = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
                if (!lenient) throw new StepError(label(s) + ": " + m, id);
                issues.add(new StepIssue(id, m));
            }
        }
        return f;
    }

    public static String label(Map<String, Object> s) { return "Paso «" + s.get("type") + "»"; }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> params(Map<String, Object> s) {
        Object p = s.get("params");
        return p instanceof Map<?, ?> m ? (Map<String, Object>) m : new LinkedHashMap<>();
    }

    private static String str(Map<String, Object> p, String k) {
        Object o = p.get(k);
        return o == null ? null : String.valueOf(o);
    }

    private static String req(Map<String, Object> p, String k, String what) {
        String v = str(p, k);
        if (v == null || v.isBlank()) throw new StepError("Falta " + what + ".");
        return v;
    }

    private static List<String> list(Map<String, Object> p, String k) {
        Object o = p.get(k);
        List<String> out = new ArrayList<>();
        if (o instanceof List<?> l) { for (Object x : l) if (x != null && !String.valueOf(x).isBlank()) out.add(String.valueOf(x)); }
        else if (o != null && !String.valueOf(o).isBlank()) for (String x : String.valueOf(o).split(",")) if (!x.isBlank()) out.add(x.strip());
        return out;
    }

    private static List<String> reqList(Map<String, Object> p, String k, String what) {
        List<String> l = list(p, k);
        if (l.isEmpty()) throw new StepError("Elige " + what + ".");
        return l;
    }

    private static int[] idxs(Flow f, List<String> names) {
        int[] out = new int[names.size()];
        for (int i = 0; i < out.length; i++) out[i] = f.idx(names.get(i));
        return out;
    }

    /** Columnas indicadas, o todas si la lista va vacía. */
    private static int[] idxsOrAll(Flow f, List<String> names) {
        if (!names.isEmpty()) return idxs(f, names);
        int[] all = new int[f.cols.size()];
        for (int i = 0; i < all.length; i++) all[i] = i;
        return all;
    }

    private static boolean blank(String s) { return s == null || s.isBlank(); }

    private static Iterator<String[]> map(Iterator<String[]> it, Function<String[], String[]> fn) {
        return new Iterator<>() {
            @Override public boolean hasNext() { return it.hasNext(); }
            @Override public String[] next() { return fn.apply(it.next()); }
        };
    }

    private static Iterator<String[]> filter(Iterator<String[]> it, Predicate<String[]> keep) {
        return new Iterator<>() {
            String[] nxt;
            @Override public boolean hasNext() {
                while (nxt == null && it.hasNext()) { String[] r = it.next(); if (keep.test(r)) nxt = r; }
                return nxt != null;
            }
            @Override public String[] next() {
                if (!hasNext()) throw new NoSuchElementException();
                String[] r = nxt; nxt = null; return r;
            }
        };
    }

    private static Iterator<String[]> flat(Iterator<String[]> it, Function<String[], List<String[]>> fn) {
        return new Iterator<>() {
            final ArrayDeque<String[]> q = new ArrayDeque<>();
            @Override public boolean hasNext() {
                while (q.isEmpty() && it.hasNext()) q.addAll(fn.apply(it.next()));
                return !q.isEmpty();
            }
            @Override public String[] next() {
                if (!hasNext()) throw new NoSuchElementException();
                return q.poll();
            }
        };
    }

    /** Agota el iterador a una lista (paso que necesita todos los datos). */
    private static List<String[]> drain(Flow f) {
        List<String[]> rows = new ArrayList<>();
        while (f.it.hasNext()) rows.add(f.it.next());
        return rows;
    }

    private static Flow project(Flow f, int[] pick) {
        List<String> cols = new ArrayList<>(pick.length);
        for (int i : pick) cols.add(f.cols.get(i));
        return f.derive(cols, map(f.it, r -> {
            String[] n = new String[pick.length];
            for (int k = 0; k < pick.length; k++) n[k] = pick[k] < r.length ? r[pick[k]] : null;
            return n;
        }));
    }

    private static String newName(Flow f, String name, String what) {
        if (blank(name)) throw new StepError("Escribe " + what + ".");
        name = name.strip();
        if (name.matches(".*[\\[\\]\\r\\n\"].*")) throw new StepError("El nombre «" + name + "» no puede llevar corchetes, comillas dobles ni saltos de línea.");
        if (f.cols.contains(name)) throw new StepError("Ya existe una columna llamada «" + name + "».");
        return name;
    }

    private static String[] grow(String[] r, int extra) {
        String[] n = new String[r.length + extra];
        System.arraycopy(r, 0, n, 0, r.length);
        return n;
    }

    /* ====================================================================================================== */
    /* Pasos                                                                                                  */
    /* ====================================================================================================== */

    private static Flow apply(Flow f, Map<String, Object> step, Ctx ctx) {
        String type = str(step, "type");
        if (type == null || !TYPES.contains(type)) throw new StepError("Tipo de paso desconocido: «" + type + "».");
        Map<String, Object> p = params(step);
        switch (type) {
            case "set_type": return setType(f, p);
            case "rename": {
                String col = req(p, "column", "la columna"), to = req(p, "to", "el nombre nuevo").strip();
                int c = f.idx(col);
                if (!to.equals(col) && f.cols.contains(to)) throw new StepError("Ya existe una columna llamada «" + to + "».");
                List<String> cols = new ArrayList<>(f.cols);
                cols.set(c, to);
                Flow n = f.derive(cols, f.it);
                if (f.types.containsKey(col)) n.types.put(to, f.types.get(col));
                if (f.errs.containsKey(col)) n.errs.put(to, f.errs.get(col));
                return n;
            }
            case "drop": {
                Set<String> gone = new HashSet<>(reqList(p, "columns", "al menos una columna"));
                for (String g : gone) f.idx(g);
                List<Integer> keep = new ArrayList<>();
                for (int i = 0; i < f.cols.size(); i++) if (!gone.contains(f.cols.get(i))) keep.add(i);
                return project(f, keep.stream().mapToInt(Integer::intValue).toArray());
            }
            case "keep": {
                Set<String> want = new HashSet<>(reqList(p, "columns", "al menos una columna"));
                for (String g : want) f.idx(g);
                List<Integer> keep = new ArrayList<>();
                for (int i = 0; i < f.cols.size(); i++) if (want.contains(f.cols.get(i))) keep.add(i);
                return project(f, keep.stream().mapToInt(Integer::intValue).toArray());
            }
            case "reorder": {
                List<String> first = reqList(p, "columns", "las columnas a mover");
                LinkedHashSet<Integer> order = new LinkedHashSet<>();
                for (String c : first) order.add(f.idx(c));
                for (int i = 0; i < f.cols.size(); i++) order.add(i);
                return project(f, order.stream().mapToInt(Integer::intValue).toArray());
            }
            case "trim": {
                int[] c = idxsOrAll(f, list(p, "columns"));
                return f.derive(f.cols, map(f.it, r -> {
                    for (int i : c) if (i < r.length && r[i] != null) { String t = r[i].replace('\u00a0', ' ').strip().replaceAll("\\s{2,}", " "); r[i] = t.isEmpty() ? null : t; }
                    return r;
                }));
            }
            case "case": {
                int[] c = idxsOrAll(f, list(p, "columns"));
                String mode = str(p, "mode") == null ? "upper" : str(p, "mode");
                if (!Set.of("upper", "lower", "title").contains(mode)) throw new StepError("Modo de mayúsculas inválido: «" + mode + "» (upper, lower o title).");
                return f.derive(f.cols, map(f.it, r -> {
                    for (int i : c) if (i < r.length && r[i] != null) r[i] = changeCase(r[i], mode);
                    return r;
                }));
            }
            case "replace": return replace(f, p);
            case "fill": return fill(f, p);
            case "drop_nulls": {
                int[] c = idxsOrAll(f, list(p, "columns"));
                return f.derive(f.cols, filter(f.it, r -> { for (int i : c) if (i >= r.length || blank(r[i])) return false; return true; }));
            }
            case "dedupe": {
                int[] c = idxsOrAll(f, list(p, "columns"));
                Set<String> seen = new HashSet<>();
                return f.derive(f.cols, filter(f.it, r -> seen.add(keyOf(r, c))));
            }
            case "filter": return filterStep(f, p);
            case "split": return split(f, p);
            case "concat": {
                int[] c = idxs(f, reqList(p, "columns", "las columnas a unir"));
                String name = newName(f, str(p, "name"), "el nombre de la columna nueva");
                String sep = str(p, "separator") == null ? "" : str(p, "separator");
                List<String> cols = new ArrayList<>(f.cols);
                cols.add(name);
                int n = f.cols.size();
                return f.derive(cols, map(f.it, r -> {
                    String[] o = grow(r, 1);
                    StringBuilder sb = new StringBuilder();
                    boolean any = false;
                    for (int i : c) {
                        if (i >= r.length || blank(r[i])) continue;
                        if (any) sb.append(sep);
                        sb.append(r[i]);
                        any = true;
                    }
                    o[n] = any ? sb.toString() : null;
                    return o;
                }));
            }
            case "calc": return calc(f, p);
            case "date_parts": return dateParts(f, p);
            case "sort": return sort(f, p);
            case "group": return group(f, p);
            case "unpivot": {
                List<String> names = reqList(p, "columns", "las columnas a convertir en filas");
                int[] sel = idxs(f, names);
                String nameCol = str(p, "name_col") == null || str(p, "name_col").isBlank() ? "Atributo" : str(p, "name_col").strip();
                String valueCol = str(p, "value_col") == null || str(p, "value_col").isBlank() ? "Valor" : str(p, "value_col").strip();
                Set<String> selNames = new HashSet<>(names);
                List<Integer> others = new ArrayList<>();
                List<String> cols = new ArrayList<>();
                for (int i = 0; i < f.cols.size(); i++) if (!selNames.contains(f.cols.get(i))) { others.add(i); cols.add(f.cols.get(i)); }
                if (cols.contains(nameCol) || cols.contains(valueCol) || nameCol.equals(valueCol)) throw new StepError("Los nombres «" + nameCol + "» y «" + valueCol + "» deben ser distintos de las demás columnas.");
                cols.add(nameCol); cols.add(valueCol);
                int w = others.size();
                return f.derive(cols, flat(f.it, r -> {
                    List<String[]> out = new ArrayList<>(sel.length);
                    for (int k = 0; k < sel.length; k++) {
                        String v = sel[k] < r.length ? r[sel[k]] : null;
                        if (blank(v)) continue;
                        String[] o = new String[w + 2];
                        for (int j = 0; j < w; j++) o[j] = others.get(j) < r.length ? r[others.get(j)] : null;
                        o[w] = names.get(k); o[w + 1] = v;
                        out.add(o);
                    }
                    return out;
                }));
            }
            case "pivot": return pivot(f, p);
            case "merge": return merge(f, p, ctx);
            case "map": return mapValues(f, p, ctx);
            case "append": return append(f, p, ctx);
            default: throw new StepError("Tipo de paso desconocido: «" + type + "».");
        }
    }

    private static String keyOf(String[] r, int[] c) {
        StringBuilder sb = new StringBuilder();
        for (int i : c) sb.append(i < r.length && r[i] != null ? r[i] : "\u0000").append('\u0001');
        return sb.toString();
    }

    /* -------------------------------------------- set_type -------------------------------------------- */

    private static final List<String> BOOL_T = List.of("true", "t", "1", "si", "sí", "s", "yes", "y", "verdadero", "v");
    private static final List<String> BOOL_F = List.of("false", "f", "0", "no", "n", "falso");
    private static final DateTimeFormatter DT_OUT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final List<DateTimeFormatter> DT_IN = List.of(
            DateTimeFormatter.ofPattern("d/M/yyyy H:mm[:ss]"), DateTimeFormatter.ofPattern("d-M-yyyy H:mm[:ss]"),
            DateTimeFormatter.ofPattern("yyyy/M/d H:mm[:ss]"));
    private static final List<DateTimeFormatter> MONTH_FIRST = List.of(
            DateTimeFormatter.ofPattern("M/d/yyyy"), DateTimeFormatter.ofPattern("M-d-yyyy"));

    private static Flow setType(Flow f, Map<String, Object> p) {
        String col = req(p, "column", "la columna");
        String type = req(p, "type", "el tipo de dato");
        if (!Set.of("text", "integer", "decimal", "date", "datetime", "boolean").contains(type))
            throw new StepError("Tipo de dato inválido: «" + type + "» (text, integer, decimal, date, datetime o boolean).");
        int c = f.idx(col);
        Function<String, String> conv = converter(type, str(p, "format"), str(p, "locale"));
        long[] err = new long[1];
        Flow n = f.derive(f.cols, map(f.it, r -> {
            if (c >= r.length) return r;
            String v = r[c];
            if (v == null || (v.isBlank() && !"text".equals(type))) { r[c] = null; return r; }
            if ("text".equals(type)) return r;
            String o = null;
            try { o = conv.apply(v); } catch (RuntimeException ignored) { /* valor no convertible */ }
            if (o == null) err[0]++;
            r[c] = o;
            return r;
        }));
        n.types.put(col, type);
        n.errs.put(col, err);
        return n;
    }

    private static Function<String, String> converter(String type, String format, String locale) {
        boolean en = locale != null && locale.toLowerCase(Locale.ROOT).startsWith("en");
        Locale loc = locale == null || locale.isBlank() ? Locale.forLanguageTag("es") : Locale.forLanguageTag(locale.replace('_', '-'));
        DateTimeFormatter fmt = null;
        if (format != null && !format.isBlank()) {
            try { fmt = DateTimeFormatter.ofPattern(format.strip(), loc); }
            catch (IllegalArgumentException e) { throw new StepError("El formato «" + format + "» no es válido."); }
        }
        final DateTimeFormatter fm = fmt;
        switch (type) {
            case "integer": return v -> Values.toInteger(en ? v.replace(",", "") : v);
            case "decimal": return v -> Values.toDecimal(en ? v.replace(",", "") : v);
            case "boolean": return v -> {
                String t = v.strip().toLowerCase(Locale.ROOT);
                return BOOL_T.contains(t) ? "true" : BOOL_F.contains(t) ? "false" : null;
            };
            case "date": return v -> {
                if (fm != null) { LocalDateTime dt = parseWith(fm, v); return dt == null ? null : dt.toLocalDate().toString(); }
                String t = v.strip();
                if (en) for (DateTimeFormatter m : MONTH_FIRST) { try { return LocalDate.parse(t, m).toString(); } catch (RuntimeException ignored) { /* siguiente */ } }
                String d = Values.toDate(t);
                if (d != null) return d;
                LocalDateTime dt = parseDateTime(t);
                return dt == null ? null : dt.toLocalDate().toString();
            };
            case "datetime": return v -> {
                LocalDateTime dt = fm != null ? parseWith(fm, v) : parseDateTime(v.strip());
                if (dt == null && fm == null) { String d = Values.toDate(v); if (d != null) dt = LocalDate.parse(d).atStartOfDay(); }
                return dt == null ? null : dt.format(DT_OUT);
            };
            default: return v -> v;
        }
    }

    private static LocalDateTime parseWith(DateTimeFormatter fm, String v) {
        try {
            var t = fm.parseBest(v.strip(), LocalDateTime::from, LocalDate::from);
            return t instanceof LocalDateTime l ? l : ((LocalDate) t).atStartOfDay();
        } catch (RuntimeException e) { return null; }
    }

    private static LocalDateTime parseDateTime(String t) {
        try { return LocalDateTime.parse(t.replace(' ', 'T')); } catch (RuntimeException ignored) { /* siguiente */ }
        try { return java.time.OffsetDateTime.parse(t.replace(' ', 'T')).toLocalDateTime(); } catch (RuntimeException ignored) { /* siguiente */ }
        for (DateTimeFormatter m : DT_IN) { try { return LocalDateTime.parse(t, m); } catch (RuntimeException ignored) { /* siguiente */ } }
        return null;
    }

    /* ------------------------------------------ texto y relleno ------------------------------------------ */

    private static String changeCase(String s, String mode) {
        switch (mode) {
            case "upper": return s.toUpperCase(Locale.ROOT);
            case "lower": return s.toLowerCase(Locale.ROOT);
            default: {
                StringBuilder sb = new StringBuilder(s.length());
                boolean start = true;
                for (char ch : s.toLowerCase(Locale.ROOT).toCharArray()) {
                    sb.append(start ? Character.toTitleCase(ch) : ch);
                    start = !Character.isLetterOrDigit(ch) && ch != '\'';
                }
                return sb.toString();
            }
        }
    }

    private static Flow replace(Flow f, Map<String, Object> p) {
        int[] c = idxsOrAll(f, list(p, "columns"));
        String find = str(p, "find");
        if (find == null) throw new StepError("Falta el texto a buscar.");
        String with = str(p, "with") == null ? "" : str(p, "with");
        String mode = str(p, "mode") == null ? "exact" : str(p, "mode");
        Function<String, String> fn;
        switch (mode) {
            case "exact": fn = v -> v.equals(find) ? with : v; break;
            case "contains": fn = v -> find.isEmpty() ? v : v.replace(find, with); break;
            case "regex": {
                Pattern pat;
                try { pat = Pattern.compile(find); } catch (RuntimeException e) { throw new StepError("La expresión regular «" + find + "» no es válida."); }
                String repl = with;
                fn = v -> pat.matcher(v).replaceAll(repl);
                break;
            }
            default: throw new StepError("Modo de reemplazo inválido: «" + mode + "» (exact, contains o regex).");
        }
        return f.derive(f.cols, map(f.it, r -> {
            for (int i : c) if (i < r.length && r[i] != null) { String o = fn.apply(r[i]); r[i] = o == null || o.isEmpty() ? null : o; }
            return r;
        }));
    }

    private static Flow fill(Flow f, Map<String, Object> p) {
        int[] c = idxs(f, reqList(p, "columns", "las columnas a rellenar"));
        String mode = str(p, "mode") == null ? "constant" : str(p, "mode");
        switch (mode) {
            case "constant": {
                String value = str(p, "value");
                if (value == null) throw new StepError("Falta el valor con el que rellenar.");
                return f.derive(f.cols, map(f.it, r -> { for (int i : c) if (i < r.length && blank(r[i])) r[i] = value; return r; }));
            }
            case "previous": {
                String[] last = new String[c.length];
                return f.derive(f.cols, map(f.it, r -> {
                    for (int k = 0; k < c.length; k++) {
                        if (c[k] >= r.length) continue;
                        if (blank(r[c[k]])) r[c[k]] = last[k]; else last[k] = r[c[k]];
                    }
                    return r;
                }));
            }
            case "next": {
                List<String[]> rows = drain(f);
                String[] nxt = new String[c.length];
                for (int j = rows.size() - 1; j >= 0; j--) {
                    String[] r = rows.get(j);
                    for (int k = 0; k < c.length; k++) {
                        if (c[k] >= r.length) continue;
                        if (blank(r[c[k]])) r[c[k]] = nxt[k]; else nxt[k] = r[c[k]];
                    }
                }
                return f.derive(f.cols, rows.iterator());
            }
            case "mean": case "median": {
                List<String[]> rows = drain(f);
                String[] val = new String[c.length];
                for (int k = 0; k < c.length; k++) {
                    List<Double> nums = new ArrayList<>();
                    for (String[] r : rows) if (c[k] < r.length) { Double d = blank(r[c[k]]) ? null : Values.toNumber(r[c[k]]); if (d != null) nums.add(d); }
                    if (nums.isEmpty()) continue;
                    double v;
                    if ("mean".equals(mode)) { double s = 0; for (double d : nums) s += d; v = s / nums.size(); }
                    else { Collections.sort(nums); int m = nums.size() / 2; v = nums.size() % 2 == 1 ? nums.get(m) : (nums.get(m - 1) + nums.get(m)) / 2; }
                    val[k] = RowExpression.format(v);
                }
                for (String[] r : rows) for (int k = 0; k < c.length; k++) if (val[k] != null && c[k] < r.length && blank(r[c[k]])) r[c[k]] = val[k];
                return f.derive(f.cols, rows.iterator());
            }
            default: throw new StepError("Modo de relleno inválido: «" + mode + "» (constant, previous, next, mean o median).");
        }
    }

    /* ---------------------------------------------- filtro ---------------------------------------------- */

    private static Flow filterStep(Flow f, Map<String, Object> p) {
        Object raw = p.get("conditions");
        if (!(raw instanceof List<?> l) || l.isEmpty()) throw new StepError("Añade al menos una condición al filtro.");
        boolean or = "or".equals(str(p, "combine"));
        List<Predicate<String[]>> preds = new ArrayList<>();
        for (Object o : l) {
            if (!(o instanceof Map<?, ?> m)) throw new StepError("Condición de filtro inválida.");
            @SuppressWarnings("unchecked") Map<String, Object> cond = (Map<String, Object>) m;
            int c = f.idx(str(cond, "column"));
            String op = str(cond, "op") == null ? "=" : str(cond, "op");
            String value = str(cond, "value");
            preds.add(condition(c, op, value, cond.get("value")));
        }
        return f.derive(f.cols, filter(f.it, r -> {
            for (Predicate<String[]> pr : preds) { boolean t = pr.test(r); if (or && t) return true; if (!or && !t) return false; }
            return !or;
        }));
    }

    private static Predicate<String[]> condition(int c, String op, String value, Object rawValue) {
        switch (op) {
            case "empty": return r -> c >= r.length || blank(r[c]);
            case "not_empty": return r -> c < r.length && !blank(r[c]);
            case "in": {
                Set<String> set = new HashSet<>();
                if (rawValue instanceof List<?> l) for (Object x : l) set.add(String.valueOf(x).strip());
                else if (value != null) for (String x : value.split(",")) set.add(x.strip());
                if (set.isEmpty()) throw new StepError("La condición «in» necesita una lista de valores.");
                return r -> c < r.length && r[c] != null && set.contains(r[c].strip());
            }
            case "contains": case "starts": case "ends": {
                if (value == null) throw new StepError("Falta el valor de la condición.");
                String v = value.toLowerCase(Locale.ROOT);
                return r -> {
                    if (c >= r.length || r[c] == null) return false;
                    String s = r[c].toLowerCase(Locale.ROOT);
                    return "contains".equals(op) ? s.contains(v) : "starts".equals(op) ? s.startsWith(v) : s.endsWith(v);
                };
            }
            case "=": case "<>": case ">": case ">=": case "<": case "<=": {
                if (value == null) throw new StepError("Falta el valor de la condición.");
                Double num = Values.toNumber(value);
                return r -> {
                    String s = c < r.length ? r[c] : null;
                    int cmp;
                    if (blank(s)) { return "<>".equals(op); }
                    Double n = num == null ? null : Values.toNumber(s);
                    if (num != null && n != null) cmp = Double.compare(n, num);
                    else cmp = s.compareTo(value);
                    switch (op) {
                        case "=": return cmp == 0;
                        case "<>": return cmp != 0;
                        case ">": return cmp > 0;
                        case ">=": return cmp >= 0;
                        case "<": return cmp < 0;
                        default: return cmp <= 0;
                    }
                };
            }
            default: throw new StepError("Operador de filtro inválido: «" + op + "».");
        }
    }

    /* --------------------------------------- columnas nuevas ---------------------------------------- */

    private static Flow split(Flow f, Map<String, Object> p) {
        String col = req(p, "column", "la columna");
        int c = f.idx(col);
        String delim = str(p, "delimiter");
        if (delim == null || delim.isEmpty()) throw new StepError("Falta el delimitador.");
        List<String> names = reqList(p, "names", "los nombres de las columnas nuevas");
        for (String n : names) if (!n.equals(col) && f.cols.contains(n)) throw new StepError("Ya existe una columna llamada «" + n + "».");
        if (new HashSet<>(names).size() != names.size()) throw new StepError("Los nombres de las columnas nuevas deben ser distintos.");
        List<String> cols = new ArrayList<>(f.cols);
        cols.remove(c);
        cols.addAll(c, names);
        int k = names.size();
        String q = Pattern.quote(delim);
        return f.derive(cols, map(f.it, r -> {
            String[] o = new String[r.length - 1 + k];
            System.arraycopy(r, 0, o, 0, c);
            String v = c < r.length ? r[c] : null;
            if (v != null) {
                String[] parts = v.split(q, k);
                for (int j = 0; j < k && j < parts.length; j++) o[c + j] = parts[j].isBlank() ? null : parts[j].strip();
            }
            if (c + 1 < r.length) System.arraycopy(r, c + 1, o, c + k, r.length - c - 1);
            return o;
        }));
    }

    private static Flow calc(Flow f, Map<String, Object> p) {
        String name = newName(f, str(p, "name"), "el nombre de la columna calculada");
        String expr = req(p, "expr", "la expresión");
        RowExpression ex;
        try {
            String nat = CalculatedFields.nativeOf(expr, f.cols);
            List<String> missing = CalculatedFields.missing(nat, f.cols);
            if (!missing.isEmpty()) throw new StepError("No existe el campo " + String.join(", ", missing) + " en este punto de los pasos.");
            ex = RowExpression.compile(nat);
        } catch (StepError e) { throw e; }
        catch (RuntimeException e) { throw new StepError(e.getMessage()); }
        Map<String, Integer> pos = new HashMap<>();
        for (int i = 0; i < f.cols.size(); i++) pos.putIfAbsent(f.cols.get(i), i);
        int n = f.cols.size();
        long[] err = new long[1];
        List<String> cols = new ArrayList<>(f.cols);
        cols.add(name);
        RowExpression fx = ex;
        Flow out = f.derive(cols, map(f.it, r -> {
            String[] o = grow(r, 1);
            try {
                o[n] = RowExpression.format(fx.eval(fld -> {
                    Integer i = pos.get(fld);
                    String s = i != null && i < r.length ? r[i] : null;
                    return s == null || s.isBlank() ? null : s;
                }));
            } catch (RuntimeException e) { err[0]++; }
            return o;
        }));
        out.errs.put(name, err);
        return out;
    }

    private static final String[] MONTHS = {"enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"};
    private static final String[] DAYS = {"lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"};

    private static Flow dateParts(Flow f, Map<String, Object> p) {
        String col = req(p, "column", "la columna de fecha");
        int c = f.idx(col);
        List<String> parts = reqList(p, "parts", "las partes de la fecha");
        for (String x : parts) if (!Set.of("year", "month", "day", "quarter", "month_name", "weekday").contains(x))
            throw new StepError("Parte de fecha inválida: «" + x + "» (year, month, day, quarter, month_name o weekday).");
        String prefix = str(p, "prefix") == null ? col + "_" : str(p, "prefix");
        List<String> cols = new ArrayList<>(f.cols);
        for (String x : parts) {
            String nm = prefix + x;
            if (cols.contains(nm)) throw new StepError("Ya existe una columna llamada «" + nm + "».");
            cols.add(nm);
        }
        int n = f.cols.size();
        return f.derive(cols, map(f.it, r -> {
            String[] o = grow(r, parts.size());
            String v = c < r.length ? r[c] : null;
            LocalDate d = null;
            if (!blank(v)) {
                try { d = LocalDate.parse(v.strip().length() >= 10 ? v.strip().substring(0, 10) : v.strip()); }
                catch (RuntimeException e) { String t = Values.toDate(v); if (t != null) d = LocalDate.parse(t); }
            }
            if (d == null) return o;
            for (int k = 0; k < parts.size(); k++) {
                switch (parts.get(k)) {
                    case "year": o[n + k] = String.valueOf(d.getYear()); break;
                    case "month": o[n + k] = String.valueOf(d.getMonthValue()); break;
                    case "day": o[n + k] = String.valueOf(d.getDayOfMonth()); break;
                    case "quarter": o[n + k] = String.valueOf((d.getMonthValue() - 1) / 3 + 1); break;
                    case "month_name": o[n + k] = MONTHS[d.getMonthValue() - 1]; break;
                    default: o[n + k] = DAYS[d.getDayOfWeek().getValue() - 1];
                }
            }
            return o;
        }));
    }

    /* ------------------------------------------ ordenar y agrupar ------------------------------------------ */

    private static Flow sort(Flow f, Map<String, Object> p) {
        Object raw = p.get("keys");
        if (!(raw instanceof List<?> l) || l.isEmpty()) throw new StepError("Elige al menos una columna para ordenar.");
        int[] c = new int[l.size()];
        boolean[] desc = new boolean[l.size()];
        for (int k = 0; k < c.length; k++) {
            if (!(l.get(k) instanceof Map<?, ?> m)) throw new StepError("Clave de orden inválida.");
            c[k] = f.idx(String.valueOf(m.get("column")));
            desc[k] = Boolean.TRUE.equals(m.get("desc")) || "true".equals(String.valueOf(m.get("desc")));
        }
        List<String[]> rows = drain(f);
        boolean[] numeric = new boolean[c.length];
        for (int k = 0; k < c.length; k++) {
            String t = f.types.get(f.cols.get(c[k]));
            if ("integer".equals(t) || "decimal".equals(t)) { numeric[k] = true; continue; }
            if (t != null) continue;
            int seen = 0; boolean all = true;
            for (int i = 0; i < rows.size() && seen < 500; i++) {
                String v = c[k] < rows.get(i).length ? rows.get(i)[c[k]] : null;
                if (blank(v)) continue;
                seen++;
                if (Values.toNumber(v) == null) { all = false; break; }
            }
            numeric[k] = all && seen > 0;
        }
        Comparator<String[]> cmp = (a, b) -> {
            for (int k = 0; k < c.length; k++) {
                String x = c[k] < a.length ? a[c[k]] : null, y = c[k] < b.length ? b[c[k]] : null;
                boolean nx = blank(x), ny = blank(y);
                if (nx || ny) { if (nx && ny) continue; return nx ? 1 : -1; }   // vacíos siempre al final
                int r;
                if (numeric[k]) {
                    Double dx = Values.toNumber(x), dy = Values.toNumber(y);
                    r = dx == null || dy == null ? x.compareToIgnoreCase(y) : Double.compare(dx, dy);
                } else r = x.compareToIgnoreCase(y);
                if (r != 0) return desc[k] ? -r : r;
            }
            return 0;
        };
        rows.sort(cmp);
        return f.derive(f.cols, rows.iterator());
    }

    /** Acumulador de una agregación. */
    private static final class Agg {
        final String fn;
        double sum, min = Double.POSITIVE_INFINITY, max = Double.NEGATIVE_INFINITY;
        long n, numeric;
        Set<String> distinct;
        Agg(String fn) { this.fn = fn; if ("count_distinct".equals(fn)) distinct = new HashSet<>(); }
        void add(String v, boolean any) {
            if (any) { n++; return; }                         // count(*)
            if (blank(v)) return;
            n++;
            if (distinct != null) { distinct.add(v); return; }
            Double d = Values.toNumber(v);
            if (d == null) return;
            numeric++; sum += d; min = Math.min(min, d); max = Math.max(max, d);
        }
        String result() {
            switch (fn) {
                case "count": return String.valueOf(n);
                case "count_distinct": return String.valueOf(distinct.size());
                case "sum": return numeric == 0 ? null : RowExpression.format(sum);
                case "avg": return numeric == 0 ? null : RowExpression.format(sum / numeric);
                case "min": return numeric == 0 ? null : RowExpression.format(min);
                default: return numeric == 0 ? null : RowExpression.format(max);
            }
        }
    }

    private static final Set<String> FNS = Set.of("sum", "avg", "min", "max", "count", "count_distinct");

    private static Flow group(Flow f, Map<String, Object> p) {
        List<String> by = list(p, "by");
        int[] b = idxs(f, by);
        Object raw = p.get("aggs");
        if (!(raw instanceof List<?> l) || l.isEmpty()) throw new StepError("Añade al menos una agregación.");
        int m = l.size();
        int[] ac = new int[m];
        String[] fns = new String[m];
        List<String> cols = new ArrayList<>(by);
        for (int k = 0; k < m; k++) {
            if (!(l.get(k) instanceof Map<?, ?> a)) throw new StepError("Agregación inválida.");
            fns[k] = a.get("fn") == null ? "count" : String.valueOf(a.get("fn"));
            if (!FNS.contains(fns[k])) throw new StepError("Función inválida: «" + fns[k] + "» (sum, avg, min, max, count o count_distinct).");
            String col = a.get("column") == null ? "" : String.valueOf(a.get("column"));
            if (col.isBlank() || col.equals("*")) {
                if (!"count".equals(fns[k])) throw new StepError("«" + fns[k] + "» necesita una columna.");
                ac[k] = -1; col = "";
            } else ac[k] = f.idx(col);
            String as = a.get("as") == null || String.valueOf(a.get("as")).isBlank() ? fns[k] + (col.isEmpty() ? "" : "_" + col) : String.valueOf(a.get("as")).strip();
            if (cols.contains(as)) throw new StepError("El nombre de salida «" + as + "» está repetido.");
            cols.add(as);
        }
        Map<String, Object[]> groups = new LinkedHashMap<>();
        Iterator<String[]> it = f.it;
        while (it.hasNext()) {
            String[] r = it.next();
            String key = keyOf(r, b);
            Object[] g = groups.get(key);
            if (g == null) {
                String[] vals = new String[b.length];
                for (int k = 0; k < b.length; k++) vals[k] = b[k] < r.length ? r[b[k]] : null;
                Agg[] aggs = new Agg[m];
                for (int k = 0; k < m; k++) aggs[k] = new Agg(fns[k]);
                g = new Object[] {vals, aggs};
                groups.put(key, g);
            }
            Agg[] aggs = (Agg[]) g[1];
            for (int k = 0; k < m; k++) aggs[k].add(ac[k] >= 0 && ac[k] < r.length ? r[ac[k]] : null, ac[k] < 0);
        }
        List<String[]> out = new ArrayList<>(groups.size());
        for (Object[] g : groups.values()) {
            String[] vals = (String[]) g[0];
            Agg[] aggs = (Agg[]) g[1];
            String[] o = new String[cols.size()];
            System.arraycopy(vals, 0, o, 0, vals.length);
            for (int k = 0; k < m; k++) o[vals.length + k] = aggs[k].result();
            out.add(o);
        }
        return f.derive(cols, out.iterator());
    }

    private static Flow pivot(Flow f, Map<String, Object> p) {
        String col = req(p, "column", "la columna cuyos valores serán columnas");
        String vcol = req(p, "values_column", "la columna de valores");
        String fn = str(p, "fn") == null ? "sum" : str(p, "fn");
        if (!FNS.contains(fn)) throw new StepError("Función inválida: «" + fn + "».");
        int pc = f.idx(col), vc = f.idx(vcol);
        if (pc == vc) throw new StepError("La columna de valores debe ser distinta de la que se pivota.");
        List<Integer> others = new ArrayList<>();
        List<String> cols = new ArrayList<>();
        for (int i = 0; i < f.cols.size(); i++) if (i != pc && i != vc) { others.add(i); cols.add(f.cols.get(i)); }
        int[] o = others.stream().mapToInt(Integer::intValue).toArray();
        Map<String, String[]> keys = new LinkedHashMap<>();
        Map<String, Map<String, Agg>> cells = new HashMap<>();
        LinkedHashSet<String> values = new LinkedHashSet<>();
        Iterator<String[]> it = f.it;
        while (it.hasNext()) {
            String[] r = it.next();
            String pv = pc < r.length ? r[pc] : null;
            if (blank(pv)) continue;
            values.add(pv);
            String key = keyOf(r, o);
            keys.computeIfAbsent(key, k -> { String[] v = new String[o.length]; for (int i = 0; i < o.length; i++) v[i] = o[i] < r.length ? r[o[i]] : null; return v; });
            cells.computeIfAbsent(key, k -> new HashMap<>()).computeIfAbsent(pv, k -> new Agg(fn)).add(vc < r.length ? r[vc] : null, false);
        }
        List<String> valueList = new ArrayList<>(values);
        for (String v : valueList) { if (cols.contains(v)) throw new StepError("El valor «" + v + "» coincide con una columna existente."); cols.add(v); }
        List<String[]> out = new ArrayList<>(keys.size());
        for (var e : keys.entrySet()) {
            String[] row = new String[cols.size()];
            System.arraycopy(e.getValue(), 0, row, 0, o.length);
            Map<String, Agg> m = cells.get(e.getKey());
            for (int k = 0; k < valueList.size(); k++) { Agg a = m.get(valueList.get(k)); row[o.length + k] = a == null ? null : a.result(); }
            out.add(row);
        }
        return f.derive(cols, out.iterator());
    }

    /* ----------------------------------------- combinar y anexar ----------------------------------------- */

    /** Clave de unión: números equivalentes (1, 1.0, "1,0") coinciden; texto sin espacios sobrantes. */
    private static String joinKey(String[] r, int[] c) {
        StringBuilder sb = new StringBuilder();
        for (int i : c) {
            String v = i < r.length ? r[i] : null;
            if (blank(v)) return null;
            v = v.strip();
            if (v.matches("-?\\d+([.,]\\d+)?")) { Double d = Values.toNumber(v); if (d != null) v = RowExpression.format(d); }
            sb.append(v).append('\u0001');
        }
        return sb.toString();
    }

    private static Flow merge(Flow f, Map<String, Object> p, Ctx ctx) {
        String with = req(p, "with_table", "la tabla a combinar");
        List<String> lk = reqList(p, "left_keys", "las columnas clave de esta tabla");
        List<String> rk = reqList(p, "right_keys", "las columnas clave de la otra tabla");
        if (lk.size() != rk.size()) throw new StepError("Las claves deben tener la misma cantidad de columnas en ambas tablas.");
        String kind = str(p, "kind") == null ? "left" : str(p, "kind");
        if (!Set.of("left", "inner", "full", "right", "anti").contains(kind)) throw new StepError("Tipo de combinación inválido: «" + kind + "» (left, inner, full, right o anti).");
        int[] li = idxs(f, lk);
        Flow right = ctx.open(with);
        int[] ri = idxs(right, rk);
        boolean anti = "anti".equals(kind);
        // Columnas de la otra tabla que se traen.
        List<Integer> take = new ArrayList<>();
        if (!anti) {
            List<String> want = list(p, "columns");
            if (want.isEmpty()) { Set<Integer> keys = new HashSet<>(); for (int i : ri) keys.add(i); for (int i = 0; i < right.cols.size(); i++) if (!keys.contains(i)) take.add(i); }
            else for (String w : want) take.add(right.idx(w));
        }
        String prefix = str(p, "prefix");
        List<String> cols = new ArrayList<>(f.cols);
        cols.addAll(mergedNames(f.cols, right.cols, take, prefix, ctx.label(with)));
        int ln = f.cols.size(), tn = take.size();
        int[] tk = take.stream().mapToInt(Integer::intValue).toArray();
        // Tabla de la derecha en un mapa por clave.
        Map<String, List<String[]>> map = new HashMap<>();
        List<String[]> nullKey = new ArrayList<>();
        while (right.it.hasNext()) {
            String[] r = right.it.next();
            String k = joinKey(r, ri);
            if (k == null) { nullKey.add(r); continue; }
            map.computeIfAbsent(k, x -> new ArrayList<>(1)).add(r);
        }
        boolean keepLeftUnmatched = "left".equals(kind) || "full".equals(kind);
        boolean emitRightUnmatched = "right".equals(kind) || "full".equals(kind);
        Set<String> matched = new HashSet<>();
        Iterator<String[]> left = f.it;
        Iterator<String[]> out = new Iterator<String[]>() {
            final ArrayDeque<String[]> q = new ArrayDeque<>();
            Iterator<String[]> tail;
            boolean leftDone;
            private String[] join(String[] l, String[] r) {
                String[] o = new String[ln + tn];
                System.arraycopy(l, 0, o, 0, Math.min(l.length, ln));
                if (r != null) for (int k = 0; k < tn; k++) o[ln + k] = tk[k] < r.length ? r[tk[k]] : null;
                return o;
            }
            @Override public boolean hasNext() {
                while (q.isEmpty()) {
                    if (!leftDone) {
                        if (!left.hasNext()) { leftDone = true; continue; }
                        String[] l = left.next();
                        String k = joinKey(l, li);
                        List<String[]> ms = k == null ? null : map.get(k);
                        if (anti) { if (ms == null) q.add(l); }
                        else if (ms == null) { if (keepLeftUnmatched) q.add(join(l, null)); }
                        else { matched.add(k); for (String[] r : ms) q.add(join(l, r)); }
                    } else {
                        if (!emitRightUnmatched) return false;
                        if (tail == null) {
                            List<String[]> rest = new ArrayList<>(nullKey);
                            for (var e : map.entrySet()) if (!matched.contains(e.getKey())) rest.addAll(e.getValue());
                            tail = rest.iterator();
                        }
                        if (!tail.hasNext()) return false;
                        String[] r = tail.next();
                        String[] o = new String[ln + tn];
                        for (int k = 0; k < li.length; k++) o[li[k]] = ri[k] < r.length ? r[ri[k]] : null;   // la clave de la izquierda toma la de la derecha
                        for (int k = 0; k < tn; k++) o[ln + k] = tk[k] < r.length ? r[tk[k]] : null;
                        q.add(o);
                    }
                }
                return true;
            }
            @Override public String[] next() {
                if (!hasNext()) throw new NoSuchElementException();
                return q.poll();
            }
        };
        return f.derive(cols, out);
    }

    /** Nombres de las columnas que trae una combinación: con {@code prefix} todas lo llevan; sin él, solo las repetidas llevan «tabla_». */
    public static List<String> mergedNames(List<String> left, List<String> rightCols, List<Integer> take, String prefix, String with) {
        Set<String> used = new HashSet<>(left);
        List<String> out = new ArrayList<>();
        for (int i : take) {
            String base = rightCols.get(i), nm;
            if (prefix != null && !prefix.isEmpty()) nm = prefix + base;
            else nm = used.contains(base) ? with + "_" + base : base;
            String cand = nm;
            for (int k = 2; used.contains(cand); k++) cand = nm + "_" + k;
            used.add(cand);
            out.add(cand);
        }
        return out;
    }

    /**
     * Mapear valores (equivale a {@code MAPPING LOAD} + {@code ApplyMap} de Qlik): busca el valor de {@code column} en la
     * columna {@code key} de la tabla {@code with_table} y trae su columna {@code value}. Nunca multiplica filas: si la clave
     * se repite en el mapa se usa la primera con valor; sin coincidencia queda {@code default} (vacío si no se indica).
     * Con {@code replace} el resultado sustituye a {@code column}; si no, se agrega la columna {@code as}.
     */
    private static Flow mapValues(Flow f, Map<String, Object> p, Ctx ctx) {
        String col = req(p, "column", "la columna clave de esta tabla");
        String with = req(p, "with_table", "la tabla de mapeo");
        String key = req(p, "key", "la columna clave de la tabla de mapeo");
        String value = req(p, "value", "la columna de valor de la tabla de mapeo");
        boolean replace = Boolean.TRUE.equals(p.get("replace")) || "true".equalsIgnoreCase(str(p, "replace"));
        String dflt = str(p, "default");
        if (dflt != null && dflt.isEmpty()) dflt = null;
        int ci = f.idx(col);
        String as = replace ? col : newName(f, str(p, "as"), "el nombre de la columna nueva");
        Flow right = ctx.open(with);
        int[] ki = { right.idx(key) };
        int vi = right.idx(value);
        Map<String, String> lookup = new HashMap<>();
        while (right.it.hasNext()) {
            String[] r = right.it.next();
            String k = joinKey(r, ki);
            String v = vi < r.length ? r[vi] : null;
            if (k != null && !blank(v)) lookup.putIfAbsent(k, v);
        }
        int[] one = { ci };
        final String def = dflt;
        int n = f.cols.size();
        List<String> cols = new ArrayList<>(f.cols);
        if (!replace) cols.add(as);
        Flow out = f.derive(cols, map(f.it, r -> {
            String k = joinKey(r, one);
            String v = k == null ? null : lookup.get(k);
            if (v == null) v = def;
            String[] base = r.length >= n ? r : grow(r, n - r.length);
            String[] o = replace ? base : grow(base, 1);
            if (replace) o[ci] = v; else o[n] = v;
            return o;
        }));
        if (replace) { out.types.remove(col); out.errs.remove(col); }
        return out;
    }

    private static Flow append(Flow f, Map<String, Object> p, Ctx ctx) {
        String with = req(p, "with_table", "la tabla a anexar");
        Flow right = ctx.open(with);
        List<String> cols = new ArrayList<>(f.cols);
        for (String c : right.cols) if (!cols.contains(c)) cols.add(c);
        int w = cols.size();
        int[] lmap = new int[f.cols.size()];
        for (int i = 0; i < lmap.length; i++) lmap[i] = i;
        int[] rmap = new int[right.cols.size()];
        for (int i = 0; i < rmap.length; i++) rmap[i] = cols.indexOf(right.cols.get(i));
        Iterator<String[]> a = f.it, b = right.it;
        Iterator<String[]> out = new Iterator<>() {
            @Override public boolean hasNext() { return a.hasNext() || b.hasNext(); }
            @Override public String[] next() {
                String[] o = new String[w];
                if (a.hasNext()) { String[] r = a.next(); System.arraycopy(r, 0, o, 0, Math.min(r.length, lmap.length)); }
                else { String[] r = b.next(); for (int i = 0; i < rmap.length && i < r.length; i++) o[rmap[i]] = r[i]; }
                return o;
            }
        };
        return f.derive(cols, out);
    }

    /* ====================================================================================================== */
    /* Utilidades para el servicio                                                                            */
    /* ====================================================================================================== */

    /** Tipo lógico de una columna a partir de sus valores (muestra): boolean, integer, decimal, date, datetime o text. */
    public static String inferType(List<String> values) {
        int seen = 0;
        boolean bool = true, integer = true, decimal = true, date = true, datetime = true;
        for (String v : values) {
            if (blank(v)) continue;
            if (++seen > 2000) break;
            String t = v.strip();
            if (bool && !(t.equals("true") || t.equals("false"))) bool = false;
            if (integer && !t.matches("-?\\d{1,18}")) integer = false;
            if (decimal && !t.matches("-?\\d+(\\.\\d+)?([eE][-+]?\\d+)?")) decimal = false;
            if (date && !t.matches("\\d{4}-\\d{2}-\\d{2}")) date = false;
            if (datetime && !t.matches("\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}(:\\d{2})?.*")) datetime = false;
            if (!bool && !integer && !decimal && !date && !datetime) return "text";
        }
        if (seen == 0) return "text";
        return bool ? "boolean" : integer ? "integer" : decimal ? "decimal" : date ? "date" : datetime ? "datetime" : "text";
    }
}
