package io.datasense.capsule;

import io.datasense.engine.DataFrame;

import java.util.*;

/**
 * Análisis directo sobre los datos de una cápsula, sin cargarla en una app: filtra, agrupa y calcula.
 * Lo usan la API ({@code POST /capsules/{id}/query}), la herramienta «Analizar cápsulas» de los agentes, el nodo
 * «Analizar cápsula» de las automatizaciones y el MCP, así todos obtienen exactamente las mismas cifras.
 *
 * <p>Pedido (todo opcional):</p>
 * <ul>
 *   <li>{@code filters}: {@code {"Campo": ["valor", ...]}} — igualdad, sin distinguir mayúsculas.</li>
 *   <li>{@code conditions}: {@code [{"field", "op": "= != > >= < <= contains", "value"}]}.</li>
 *   <li>{@code group_by}: hasta 3 campos.</li>
 *   <li>{@code measures}: {@code [{"op": "count|sum|avg|min|max|distinct", "field", "as"?}]} o el texto
 *       {@code "sum:Ventas, count"}. Sin medidas ni agrupación se devuelven filas.</li>
 *   <li>{@code fields} (solo en modo filas), {@code sort} (nombre de la columna de salida), {@code order}
 *       ({@code desc} por defecto), {@code limit} (50 por defecto, máximo 500).</li>
 * </ul>
 */
public final class CapsuleQuery {

    private CapsuleQuery() {}

    public static final int MAX_LIMIT = 500;
    private static final Set<String> OPS = Set.of("count", "sum", "avg", "min", "max", "distinct");
    private static final Map<String, String> OP_LABEL = Map.of("count", "Conteo", "sum", "Suma", "avg", "Promedio",
            "min", "Mínimo", "max", "Máximo", "distinct", "Distintos");

    private record Measure(String op, int col, String label) {}
    private record Cond(int col, String op, String value, Double num) {}

    @SuppressWarnings("unchecked")
    public static Map<String, Object> run(DataFrame df, Map<String, Object> q) {
        Map<String, Object> body = q == null ? Map.of() : q;
        List<String> cols = df.columns();

        // ------------------------------ filtros ------------------------------
        List<Cond> conds = new ArrayList<>();
        if (body.get("filters") instanceof Map<?, ?> f) {
            for (Map.Entry<?, ?> e : f.entrySet()) {
                int c = col(cols, String.valueOf(e.getKey()));
                List<?> vals = e.getValue() instanceof List<?> l ? l : List.of(e.getValue());
                Set<String> set = new HashSet<>();
                for (Object v : vals) set.add(norm(String.valueOf(v)));
                conds.add(new Cond(c, "in", String.join("\u0001", set), null));
            }
        }
        if (body.get("conditions") instanceof List<?> cl) {
            for (Object o : cl) {
                if (!(o instanceof Map<?, ?> m)) continue;
                int c = col(cols, String.valueOf(m.get("field")));
                String op = m.get("op") == null ? "=" : String.valueOf(m.get("op")).trim().toLowerCase(Locale.ROOT);
                if (!Set.of("=", "!=", ">", ">=", "<", "<=", "contains").contains(op))
                    throw new IllegalArgumentException("Operador no válido: «" + op + "». Usa = != > >= < <= contains.");
                String v = m.get("value") == null ? "" : String.valueOf(m.get("value"));
                conds.add(new Cond(c, op, v, num(v)));
            }
        }
        List<List<String>> rows = new ArrayList<>();
        for (List<String> r : df.rows()) if (matches(r, conds)) rows.add(r);

        // ------------------------------ forma del pedido ------------------------------
        List<Integer> groups = new ArrayList<>();
        for (String g : strList(body.get("group_by"))) groups.add(col(cols, g));
        if (groups.size() > 3) throw new IllegalArgumentException("Agrupa por máximo 3 campos.");
        List<Measure> measures = measures(cols, body.get("measures"));
        int limit = Math.max(1, Math.min(MAX_LIMIT, intOf(body.get("limit"), 50)));
        boolean asc = "asc".equalsIgnoreCase(String.valueOf(body.get("order")));

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("rows_total", df.rowCount());
        out.put("rows_matched", rows.size());

        if (groups.isEmpty() && measures.isEmpty()) {
            // Modo filas
            List<Integer> pick = new ArrayList<>();
            for (String f : strList(body.get("fields"))) pick.add(col(cols, f));
            if (pick.isEmpty()) for (int i = 0; i < cols.size(); i++) pick.add(i);
            Integer sortCol = body.get("sort") == null ? null : col(cols, String.valueOf(body.get("sort")));
            if (sortCol != null) rows.sort(comparator(sortCol, asc));
            List<String> outCols = new ArrayList<>();
            for (int p : pick) outCols.add(cols.get(p));
            List<List<Object>> outRows = new ArrayList<>();
            for (int i = 0; i < Math.min(limit, rows.size()); i++) {
                List<Object> row = new ArrayList<>();
                for (int p : pick) row.add(rows.get(i).get(p));
                outRows.add(row);
            }
            out.put("mode", "rows");
            out.put("columns", outCols);
            out.put("rows", outRows);
            out.put("truncated", rows.size() > limit);
            return out;
        }

        if (measures.isEmpty()) measures = List.of(new Measure("count", -1, "Conteo"));
        return aggregate(out, rows, cols, groups, measures, body, limit, asc);
    }

    private static Map<String, Object> aggregate(Map<String, Object> out, List<List<String>> rows, List<String> cols, List<Integer> groups,
                                                 List<Measure> measures, Map<String, Object> body, int limit, boolean asc) {
        // Agregar por grupo (LinkedHashMap: conserva el orden de aparición para empates).
        Map<List<String>, Acc[]> acc = new LinkedHashMap<>();
        for (List<String> r : rows) {
            List<String> key = new ArrayList<>(groups.size());
            for (int g : groups) key.add(blank(r.get(g)) ? "(vacío)" : r.get(g).trim());
            Acc[] a = acc.computeIfAbsent(key, k -> newAcc(measures.size()));
            for (int i = 0; i < measures.size(); i++) a[i].add(measures.get(i).col < 0 ? null : r.get(measures.get(i).col));
        }
        if (acc.isEmpty() && groups.isEmpty()) acc.put(List.of(), newAcc(measures.size()));

        List<String> outCols = new ArrayList<>();
        for (int g : groups) outCols.add(cols.get(g));
        for (Measure m : measures) outCols.add(m.label);
        List<List<Object>> outRows = new ArrayList<>();
        for (Map.Entry<List<String>, Acc[]> e : acc.entrySet()) {
            List<Object> row = new ArrayList<>(e.getKey());
            for (int i = 0; i < measures.size(); i++) row.add(e.getValue()[i].value(measures.get(i).op));
            outRows.add(row);
        }
        // Orden: por la columna pedida o, por defecto, por la primera medida (de mayor a menor).
        int sortIdx = groups.size();
        if (body.get("sort") != null) {
            int si = outCols.stream().map(CapsuleQuery::norm).toList().indexOf(norm(String.valueOf(body.get("sort"))));
            if (si >= 0) sortIdx = si;
        }
        final int sIdx = sortIdx;
        Comparator<List<Object>> cmp = (a, b) -> compareValues(a.get(sIdx), b.get(sIdx));
        outRows.sort(asc ? cmp : cmp.reversed());

        // Participación sobre el total cuando hay grupos y la primera medida es aditiva.
        Measure first = measures.get(0);
        if (!groups.isEmpty() && Set.of("count", "sum").contains(first.op)) {
            double total = 0;
            for (List<Object> r : outRows) if (r.get(groups.size()) instanceof Number n) total += n.doubleValue();
            if (total != 0) {
                outCols.add("% del total");
                for (List<Object> r : outRows) r.add(r.get(groups.size()) instanceof Number n ? round(n.doubleValue() * 100 / total, 2) : null);
                out.put("total", round(total, 4));
            }
        }
        out.put("mode", groups.isEmpty() ? "totals" : "groups");
        out.put("groups", outRows.size());
        out.put("columns", outCols);
        out.put("rows", outRows.size() > limit ? new ArrayList<>(outRows.subList(0, limit)) : outRows);
        out.put("truncated", outRows.size() > limit);
        return out;
    }

    /** Texto corto para un agente o un nodo: columnas, filas y totales, sin perder cifras. */
    @SuppressWarnings("unchecked")
    public static String describe(String capsule, Map<String, Object> r, int maxRows) {
        StringBuilder sb = new StringBuilder();
        sb.append("Cápsula «").append(capsule).append("»: ").append(r.get("rows_matched")).append(" de ").append(r.get("rows_total"))
          .append(" filas cumplen el filtro.");
        if (r.get("total") != null) sb.append(" Total de la medida: ").append(r.get("total")).append('.');
        sb.append("\nColumnas: ").append(r.get("columns"));
        List<List<Object>> rows = (List<List<Object>>) r.get("rows");
        sb.append("\nFilas:");
        for (int i = 0; i < Math.min(maxRows, rows.size()); i++) sb.append("\n").append(rows.get(i));
        if (rows.size() > maxRows || Boolean.TRUE.equals(r.get("truncated"))) sb.append("\n(hay más filas; se muestran las primeras)");
        return sb.toString();
    }

    /* ------------------------------ piezas ------------------------------ */

    private static List<Measure> measures(List<String> cols, Object spec) {
        List<Measure> out = new ArrayList<>();
        List<Object> items = new ArrayList<>();
        if (spec instanceof List<?> l) items.addAll(l);
        else if (spec instanceof String s && !s.isBlank()) items.addAll(Arrays.asList(s.split(",")));
        for (Object o : items) {
            String op, field, as = null;
            if (o instanceof Map<?, ?> m) {
                op = m.get("op") == null ? "count" : String.valueOf(m.get("op"));
                field = m.get("field") == null ? null : String.valueOf(m.get("field"));
                as = m.get("as") == null ? null : String.valueOf(m.get("as"));
            } else {
                String t = String.valueOf(o).trim();
                if (t.isEmpty()) continue;
                int i = t.indexOf(':');
                op = i < 0 ? t : t.substring(0, i);
                field = i < 0 ? null : t.substring(i + 1);
            }
            op = op.trim().toLowerCase(Locale.ROOT);
            if (!OPS.contains(op)) throw new IllegalArgumentException("Medida no válida: «" + op + "». Usa count, sum, avg, min, max o distinct.");
            int c = field == null || field.isBlank() ? -1 : col(cols, field.trim());
            if (c < 0 && !"count".equals(op)) throw new IllegalArgumentException("La medida «" + op + "» necesita un campo.");
            String label = as != null && !as.isBlank() ? as : c < 0 ? "Conteo" : OP_LABEL.get(op) + " de " + cols.get(c);
            out.add(new Measure(op, c, label));
        }
        return out;
    }

    private static final class Acc {
        long count; long numCount; double sum; Double min, max; String minS, maxS; final Set<String> distinct = new HashSet<>();
        void add(String v) {
            if (v == null) { count++; return; }
            if (blank(v)) return;
            count++;
            if (distinct.size() < 100_000) distinct.add(v.trim());
            Double d = num(v);
            if (d != null) {
                numCount++; sum += d;
                min = min == null ? d : Math.min(min, d);
                max = max == null ? d : Math.max(max, d);
            } else {
                if (minS == null || v.compareTo(minS) < 0) minS = v;
                if (maxS == null || v.compareTo(maxS) > 0) maxS = v;
            }
        }
        Object value(String op) {
            return switch (op) {
                case "count" -> count;
                case "sum" -> round(sum, 4);
                case "avg" -> numCount == 0 ? null : round(sum / numCount, 4);
                case "min" -> min != null ? (Object) round(min, 4) : minS;
                case "max" -> max != null ? (Object) round(max, 4) : maxS;
                case "distinct" -> (long) distinct.size();
                default -> null;
            };
        }
    }

    private static Acc[] newAcc(int n) { Acc[] a = new Acc[n]; for (int i = 0; i < n; i++) a[i] = new Acc(); return a; }

    private static boolean matches(List<String> r, List<Cond> conds) {
        for (Cond c : conds) {
            String v = r.get(c.col);
            String nv = norm(v);
            boolean ok = switch (c.op) {
                case "in" -> Arrays.asList(c.value.split("\u0001", -1)).contains(nv);
                case "=" -> c.num != null && num(v) != null ? num(v).doubleValue() == c.num : nv.equals(norm(c.value));
                case "!=" -> c.num != null && num(v) != null ? num(v).doubleValue() != c.num : !nv.equals(norm(c.value));
                case "contains" -> nv.contains(norm(c.value));
                default -> {
                    Double d = num(v);
                    if (d == null || c.num == null) {
                        int cmp = nv.compareTo(norm(c.value));
                        yield switch (c.op) { case ">" -> cmp > 0; case ">=" -> cmp >= 0; case "<" -> cmp < 0; default -> cmp <= 0; };
                    }
                    yield switch (c.op) { case ">" -> d > c.num; case ">=" -> d >= c.num; case "<" -> d < c.num; default -> d <= c.num; };
                }
            };
            if (!ok) return false;
        }
        return true;
    }

    private static Comparator<List<String>> comparator(int c, boolean asc) {
        Comparator<List<String>> cmp = (a, b) -> compareValues(a.get(c), b.get(c));
        return asc ? cmp : cmp.reversed();
    }

    private static int compareValues(Object a, Object b) {
        if (a == null || (a instanceof String s && blank(s))) return b == null ? 0 : -1;
        if (b == null || (b instanceof String s && blank(s))) return 1;
        Double x = a instanceof Number n ? n.doubleValue() : num(String.valueOf(a));
        Double y = b instanceof Number n ? n.doubleValue() : num(String.valueOf(b));
        if (x != null && y != null) return Double.compare(x, y);
        return String.valueOf(a).compareToIgnoreCase(String.valueOf(b));
    }

    /** Índice de la columna sin distinguir mayúsculas ni tildes; si no existe, error con las disponibles. */
    static int col(List<String> cols, String name) {
        String n = norm(name);
        for (int i = 0; i < cols.size(); i++) if (norm(cols.get(i)).equals(n)) return i;
        throw new IllegalArgumentException("La cápsula no tiene el campo «" + name + "». Campos: " + String.join(", ", cols));
    }

    static Double num(String s) {
        if (s == null) return null;
        String t = s.trim().replace(" ", "");
        if (t.isEmpty()) return null;
        if (t.indexOf(',') >= 0 && t.indexOf('.') < 0) t = t.replace(',', '.');
        else if (t.indexOf(',') >= 0) t = t.replace(",", "");
        try { double d = Double.parseDouble(t); return Double.isFinite(d) ? d : null; } catch (NumberFormatException e) { return null; }
    }

    private static String norm(String s) {
        if (s == null) return "";
        String d = java.text.Normalizer.normalize(s.trim(), java.text.Normalizer.Form.NFD).replaceAll("\\p{M}", "");
        return d.toLowerCase(Locale.ROOT);
    }

    private static boolean blank(String s) { return s == null || s.isBlank(); }

    private static List<String> strList(Object o) {
        if (o == null) return List.of();
        if (o instanceof List<?> l) return l.stream().map(String::valueOf).map(String::trim).filter(s -> !s.isEmpty()).toList();
        return Arrays.stream(String.valueOf(o).split(",")).map(String::trim).filter(s -> !s.isEmpty()).toList();
    }

    private static int intOf(Object o, int def) {
        if (o instanceof Number n) return n.intValue();
        try { return o == null ? def : (int) Double.parseDouble(String.valueOf(o)); } catch (Exception e) { return def; }
    }

    private static double round(double d, int places) {
        double f = Math.pow(10, places);
        return Math.round(d * f) / f;
    }
}
