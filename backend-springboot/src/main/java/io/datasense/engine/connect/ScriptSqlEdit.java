package io.datasense.engine.connect;

import io.datasense.engine.CalculatedFields;
import io.datasense.engine.ExprLang;
import io.datasense.engine.prepare.PrepareEngine;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * «Preparar datos» como editor visual del script: traduce los pasos a SQL real dentro del bloque
 * {@code CREATE TABLE <tabla> AS SELECT … FROM …} de la tabla, y lee ese bloque para mostrarlo como pasos de solo lectura.
 *
 * <p>Lo que cabe en el mismo SELECT (renombrar, quitar, CAST, TRIM, UPPER, REPLACE, COALESCE, WHERE, DISTINCT) se reescribe
 * dentro del SELECT. Lo demás (columnas nuevas, ordenar, agrupar, dinamizar, combinar, anexar) va como una sentencia SQL real
 * a continuación del bloque: {@code CREATE OR REPLACE TABLE t AS SELECT *, expr AS x FROM t;}. No se escribe ningún comentario.
 * Solo se toca el bloque de esa tabla; el resto del script no cambia ni un byte.
 */
public final class ScriptSqlEdit {

    private ScriptSqlEdit() {}

    /** Un paso que el script no puede expresar: el mensaje dice cuál y por qué. */
    public static final class Unsupported extends RuntimeException {
        public Unsupported(String m) { super(m); }
    }

    /** Otras tablas del modelo (columnas y nombre por id o nombre). */
    public interface Env {
        List<String> columnsOf(String tableName);
        String tableName(String idOrName);
    }

    public record Applied(String text, String message, int statements) {}

    /** Paso de solo lectura que ya hace el SELECT del script. */
    public record ScriptStep(String type, String label, String detail, int line, String tab) {
        public Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("type", type); m.put("label", label); m.put("detail", detail); m.put("line", line); m.put("tab", tab);
            return m;
        }
    }

    /* ================================ modelo ================================ */

    private static final class Item {
        String expr, name, comment;
        boolean star;
        Item(String expr, String name) { this.expr = expr; this.name = name; }
        static Item star(String expr) { Item i = new Item(expr, null); i.star = true; return i; }
        static Item note(String c) { Item i = new Item(null, null); i.comment = c; return i; }
    }

    private static final class Stage {
        ScriptSql.Stmt stmt;           // null si es nuevo
        boolean replace = true, distinct, frozen, hasWindow, hasJoin, dirty = true;
        List<Item> items = new ArrayList<>();
        String from = "";
        List<String> where = new ArrayList<>();
        String tail = "";
        String raw;                    // sentencia que no se puede editar por dentro (PIVOT, UNION…)
        List<String> starCols = new ArrayList<>();
    }

    /* ================================ utilidades de texto ================================ */

    private static String id(String n) { return ExprLang.sqlIdent(n); }

    private static String lit(String s) { return "'" + (s == null ? "" : s.replace("'", "''")) + "'"; }

    private static final Pattern NUM = Pattern.compile("-?\\d+(?:\\.\\d+)?");

    private static String val(String v) { return v != null && NUM.matcher(v.strip()).matches() ? v.strip() : lit(v); }

    private static String str(Map<String, Object> p, String k) {
        Object o = p.get(k);
        return o == null ? null : String.valueOf(o);
    }

    private static List<String> list(Map<String, Object> p, String k) {
        List<String> out = new ArrayList<>();
        Object o = p.get(k);
        if (o instanceof List<?> l) for (Object x : l) out.add(String.valueOf(x));
        else if (o != null && !String.valueOf(o).isBlank()) out.add(String.valueOf(o));
        return out;
    }

    private static List<String> reqList(Map<String, Object> p, String k, String what) {
        List<String> l = list(p, k);
        if (l.isEmpty()) throw new IllegalArgumentException("Falta " + what + ".");
        return l;
    }

    /* ================================ localizar y leer el bloque ================================ */

    /** Sentencias de la tabla: la primera {@code CREATE TABLE} y las {@code CREATE OR REPLACE} que la siguen. */
    private static List<ScriptSql.Stmt> chain(String s, String table) {
        List<ScriptSql.Stmt> all = ScriptSql.statements(s), out = new ArrayList<>();
        for (int i = 0; i < all.size(); i++) {
            if (!all.get(i).name().equalsIgnoreCase(table)) continue;
            out.add(all.get(i));
            for (int j = i + 1; j < all.size() && all.get(j).name().equalsIgnoreCase(table) && all.get(j).replace(); j++) out.add(all.get(j));
            break;
        }
        return out;
    }

    /** ¿Tiene la tabla su bloque en el script? */
    public static boolean hasBlock(String script, String table) {
        try { return ScriptSql.isSql(script) && !chain(script.replace("\r\n", "\n"), table).isEmpty(); }
        catch (RuntimeException e) { return false; }
    }

    private static Stage parse(ScriptSql.Stmt st) {
        Stage g = new Stage();
        g.stmt = st; g.replace = st.replace(); g.dirty = false;
        g.raw = st.select();
        StringBuilder marked = new StringBuilder();
        for (String l : st.select().split("\n", -1)) {
            String t = l.trim();
            if (t.startsWith("--")) { marked.append('\uE000').append(t.substring(2).trim()).append('\uE001').append(",\n"); continue; }
            int c = ScriptSql.inlineComment(l);
            marked.append(c >= 0 ? l.substring(0, c) : l).append('\n');
        }
        String body = marked.toString().trim();
        Matcher sm = Pattern.compile("(?is)^SELECT\\s+(DISTINCT\\s+)?").matcher(body);
        g.frozen = true;
        if (!sm.find()) return g;
        String rest = body.substring(sm.end());
        int fromAt = ScriptSql.topWord(rest, "FROM");
        if (fromAt < 0) return g;
        String itemsText = rest.substring(0, fromAt).trim(), after = rest.substring(fromAt + 4).trim();
        if (after.indexOf('\uE000') >= 0) return g;
        for (String kw : new String[] {"JOIN", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "QUALIFY", "WINDOW"})
            if (ScriptSql.topWord(after, kw) >= 0) return g;
        g.hasWindow = ScriptSql.topWord(itemsText, "OVER") >= 0;
        int whereAt = ScriptSql.topWord(after, "WHERE");
        g.from = (whereAt < 0 ? after : after.substring(0, whereAt)).trim();
        if (whereAt >= 0) g.where.add(after.substring(whereAt + 5).trim());
        g.distinct = sm.group(1) != null;
        for (String part : ScriptSql.splitTop(itemsText)) {
            String it = part.trim();
            if (it.isEmpty()) continue;
            if (it.charAt(0) == '\uE000') { g.items.add(Item.note(it.substring(1, it.indexOf('\uE001')).trim().replaceAll(",$", ""))); continue; }
            if (it.equals("*")) { g.items.add(Item.star("*")); continue; }
            int as = ScriptSql.lastTopAs(it);
            String expr = as < 0 ? it : it.substring(0, as).trim();
            String name = as < 0 ? (expr.matches("(?s)^(?:\"(?:[^\"]|\"\")+\"|[\\p{L}_][\\p{L}\\w]*)$") ? ScriptSql.unquote(expr) : expr)
                    : ScriptSql.unquote(it.substring(as + 4).trim());
            if (expr.matches("(?s)^[\\p{L}_][\\p{L}\\w]*\\.\\*$") || expr.matches("(?s)^\"[^\"]+\"\\.\\*$")) { g.items.add(Item.star(expr)); continue; }
            g.items.add(new Item(expr, name));
        }
        g.frozen = false;
        return g;
    }

    /* ================================ pasos de solo lectura ================================ */

    /** Lo que ya hace el SELECT del bloque (renombres, CAST, TRIM, WHERE…), para mostrarlo en Preparar datos. */
    public static List<ScriptStep> describe(String script, String table) {
        List<ScriptStep> out = new ArrayList<>();
        try {
            String s = script.replace("\r\n", "\n");
            int k = 0;
            for (ScriptSql.Stmt st : chain(s, table)) {
                Stage g = parse(st);
                if (g.frozen) { out.add(new ScriptStep("sql", "Sentencia SQL", oneLine(st.select(), 120), st.line(), st.tab())); k++; continue; }
                boolean self = g.from.replace("\"", "").equalsIgnoreCase(table);
                if (k > 0 || self) {
                    boolean added = g.items.stream().anyMatch(i -> i.star) && g.items.stream().anyMatch(i -> !i.star && i.comment == null);
                    if (added) for (Item i : g.items) if (!i.star && i.comment == null)
                        out.add(new ScriptStep("calc", "Columna nueva", i.name + " = " + oneLine(i.expr, 90), st.line(), st.tab()));
                }
                for (Item i : g.items) {
                    if (i.star || i.comment != null || i.expr == null) continue;
                    String e = i.expr.trim();
                    if (e.equals(id(i.name)) || e.equals(i.name)) continue;
                    if ((k > 0 || self) && g.items.stream().anyMatch(x -> x.star)) continue;
                    Matcher m;
                    if ((m = Pattern.compile("(?is)^TRY_CAST\\((.+)\\s+AS\\s+(\\w+)\\)$|^CAST\\((.+)\\s+AS\\s+(\\w+)\\)$").matcher(e)).matches())
                        out.add(new ScriptStep("set_type", "Cambiar tipo", i.name + " → " + (m.group(2) != null ? m.group(2) : m.group(4)), st.line(), st.tab()));
                    else if (e.matches("(?is)^TRIM\\(.*\\)$")) out.add(new ScriptStep("trim", "Recortar espacios", i.name, st.line(), st.tab()));
                    else if (e.matches("(?is)^(UPPER|LOWER)\\(.*\\)$")) out.add(new ScriptStep("case", e.toUpperCase(Locale.ROOT).startsWith("UPPER") ? "Mayúsculas" : "Minúsculas", i.name, st.line(), st.tab()));
                    else if (e.matches("(?is)^(?:\"(?:[^\"]|\"\")+\"|[\\p{L}_][\\p{L}\\w]*)$"))
                        out.add(new ScriptStep("rename", "Renombrar columna", ScriptSql.unquote(e) + " → " + i.name, st.line(), st.tab()));
                    else out.add(new ScriptStep("expr", "Expresión SQL", i.name + " = " + oneLine(e, 90), st.line(), st.tab()));
                }
                if (g.distinct) out.add(new ScriptStep("dedupe", "Quitar duplicados", "SELECT DISTINCT", st.line(), st.tab()));
                for (String w : g.where) out.add(new ScriptStep("filter", "Filtrar filas", oneLine(w, 120), st.line(), st.tab()));
                k++;
            }
        } catch (RuntimeException e) { /* sin pasos que mostrar */ }
        return out;
    }

    private static String oneLine(String s, int max) {
        String t = s == null ? "" : s.replaceAll("\\s+", " ").trim();
        return t.length() > max ? t.substring(0, max - 1) + "…" : t;
    }

    /* ================================ aplicar pasos ================================ */

    /**
     * Traduce los pasos a SQL y los escribe en el bloque de la tabla.
     * @param currentColumns columnas de la tabla tal como la produce hoy el script (sin campos calculados)
     */
    public static Applied apply(String script, String table, List<Map<String, Object>> steps, List<String> currentColumns, Env env) {
        boolean crlf = script.contains("\r\n");
        String s = script.replace("\r\n", "\n");
        if (!ScriptSql.isSql(s)) throw new IllegalArgumentException("El script está en la sintaxis anterior: conviértelo a SQL con «Convertir a SQL» en Carga de datos para editarlo desde Preparar datos.");
        List<ScriptSql.Stmt> ch = chain(s, table);
        if (ch.isEmpty()) throw new IllegalArgumentException("La tabla «" + table + "» no tiene un bloque CREATE TABLE en el script.");
        List<Stage> stages = new ArrayList<>();
        for (ScriptSql.Stmt st : ch) stages.add(parse(st));
        List<String> known = new ArrayList<>(currentColumns);
        // «*» de la última sentencia: columnas que no nombra ningún otro elemento del SELECT
        Stage last = stages.get(stages.size() - 1);
        last.starCols = new ArrayList<>(known);
        for (Item i : last.items) if (!i.star && i.name != null) last.starCols.remove(i.name);
        Ctx cx = new Ctx(table, stages, known, env);
        List<String> said = new ArrayList<>();
        for (Map<String, Object> step : steps) {
            if (Boolean.FALSE.equals(step.get("enabled"))) continue;
            String type = String.valueOf(step.get("type"));
            @SuppressWarnings("unchecked") Map<String, Object> p = step.get("params") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
            cx.step(type, p);
            said.add(say(type, p, env));
        }
        if (stages.stream().noneMatch(g -> g.dirty)) return new Applied(script, "", 0);
        // Se vuelve a escribir solo el rango del bloque: sentencias sin cambios tal cual, las editadas y las nuevas renderizadas.
        StringBuilder out = new StringBuilder();
        int prevEnd = -1;
        for (Stage g : stages) {
            if (g.stmt != null) {
                if (prevEnd >= 0) out.append(s, prevEnd, g.stmt.start());
                out.append(g.dirty ? render(g, table) : s.substring(g.stmt.start(), g.stmt.end()));
                prevEnd = g.stmt.end();
            } else out.append("\n\n").append(render(g, table));
        }
        String text = s.substring(0, ch.get(0).start()) + out + s.substring(ch.get(ch.size() - 1).end());
        long added = stages.stream().filter(g -> g.stmt == null).count();
        if (crlf) text = text.replace("\n", "\r\n");
        return new Applied(text, String.join(", ", said), (int) added);
    }

    /* ---- render ---- */

    private static String renderItem(Item i) {
        if (i.comment != null) return "-- " + i.comment;
        if (i.star) return i.expr;
        String e = i.expr.trim();
        if (e.equals(id(i.name)) || e.equals(i.name) || ScriptSql.unquote(e).equals(i.name) && e.matches("(?s)^(?:\"(?:[^\"]|\"\")+\"|[\\p{L}_][\\p{L}\\w]*)$")) return id(i.name);
        return e + " AS " + id(i.name);
    }

    private static String render(Stage g, String table) {
        StringBuilder b = new StringBuilder("CREATE ").append(g.replace ? "OR REPLACE " : "").append("TABLE ").append(id(table)).append(" AS\n");
        if (g.frozen && g.raw != null) return b.append(g.raw.strip()).append(';').toString();
        b.append("SELECT").append(g.distinct ? " DISTINCT" : "").append('\n');
        List<Item> its = g.items;
        for (int k = 0; k < its.size(); k++) {
            boolean lastReal = true;
            for (int j = k + 1; j < its.size(); j++) if (its.get(j).comment == null) { lastReal = false; break; }
            Item i = its.get(k);
            b.append("    ").append(renderItem(i)).append(i.comment != null || lastReal ? "" : ",").append('\n');
        }
        b.append("FROM ").append(g.from);
        if (!g.where.isEmpty()) {
            b.append("\nWHERE ");
            List<String> w = new ArrayList<>();
            for (String x : g.where) w.add(g.where.size() > 1 ? "(" + x + ")" : x);
            b.append(String.join(" AND ", w));
        }
        if (!g.tail.isEmpty()) b.append('\n').append(g.tail);
        return b.append(';').toString();
    }

    /* ---- contexto de los pasos ---- */

    private static final class Ctx {
        final String table; final List<Stage> stages; List<String> known; final Env env;
        Ctx(String table, List<Stage> stages, List<String> known, Env env) { this.table = table; this.stages = stages; this.known = known; this.env = env; }

        Stage cur() { return stages.get(stages.size() - 1); }

        List<String> cols() {
            if (known == null) throw new Unsupported("Después de dinamizar no se pueden añadir más pasos antes de aplicar: aplica primero y sigue con la tabla nueva.");
            return known;
        }

        /** Etapa donde caben cambios dentro del SELECT; si la actual no admite, se abre una nueva que lee la tabla. */
        Stage inline() {
            Stage g = cur();
            if (g.frozen || g.hasJoin || !g.tail.isEmpty()) g = fresh();
            return g;
        }

        Stage fresh() {
            Stage g = new Stage();
            g.from = id(table);
            g.items.add(Item.star("*"));
            g.starCols = new ArrayList<>(cols());
            stages.add(g);
            return g;
        }

        void dirty(Stage g) { g.dirty = true; }

        /** Cambia «*» por las columnas explícitas. */
        void expand(Stage g) {
            int at = -1;
            for (int i = 0; i < g.items.size(); i++) if (g.items.get(i).star && "*".equals(g.items.get(i).expr)) { at = i; break; }
            if (at < 0) return;
            g.items.remove(at);
            List<Item> add = new ArrayList<>();
            for (String c : g.starCols) add.add(new Item(id(c), c));
            g.items.addAll(at, add);
            dirty(g);
        }

        Item find(Stage g, String col) {
            for (int pass = 0; pass < 2; pass++) {
                for (Item i : g.items) if (!i.star && i.comment == null && col.equals(i.name)) return i;
                for (Item i : g.items) if (!i.star && i.comment == null && col.equalsIgnoreCase(i.name)) return i;
                if (pass == 0) expand(g);
            }
            throw new IllegalArgumentException("No existe la columna «" + col + "» en este punto de los pasos.");
        }

        List<Item> targets(Stage g, List<String> columns) {
            List<Item> out = new ArrayList<>();
            if (columns.isEmpty()) { expand(g); for (Item i : g.items) if (!i.star && i.comment == null) out.add(i); }
            else for (String c : columns) out.add(find(g, c));
            return out;
        }

        void wrap(Stage g, List<String> columns, java.util.function.UnaryOperator<String> f) {
            for (Item i : targets(g, columns)) i.expr = f.apply(i.expr);
            dirty(g);
        }

        /** Etapa para un filtro: un WHERE no puede ver una función de ventana de su propio SELECT, así que va en otra etapa. */
        Stage forFilter() {
            Stage g = inline();
            return g.hasWindow ? fresh() : g;
        }

        void addWhere(Stage g, String cond) {
            g.where.add(cond); dirty(g);
        }

        void step(String type, Map<String, Object> p) {
            switch (type) {
                case "rename": {
                    String col = str(p, "column"), to = str(p, "to");
                    if (col == null || to == null || to.isBlank()) throw new IllegalArgumentException("Falta la columna o el nombre nuevo.");
                    to = to.strip();
                    if (!to.equals(col) && cols().contains(to)) throw new IllegalArgumentException("Ya existe una columna llamada «" + to + "».");
                    Stage g = inline(); Item it = find(g, col); it.name = to; dirty(g);
                    known.set(known.indexOf(col), to);
                    return;
                }
                case "drop": case "keep": {
                    List<String> names = reqList(p, "columns", "al menos una columna");
                    Stage g = inline(); expand(g);
                    for (String n : names) find(g, n);
                    boolean drop = "drop".equals(type);
                    g.items.removeIf(i -> !i.star && i.comment == null && names.contains(i.name) == drop);
                    known.removeIf(c -> names.contains(c) == drop);
                    dirty(g);
                    return;
                }
                case "reorder": {
                    List<String> first = reqList(p, "columns", "las columnas a mover");
                    Stage g = inline(); expand(g);
                    List<Item> ordered = new ArrayList<>();
                    for (String n : first) ordered.add(find(g, n));
                    for (Item i : g.items) if (!ordered.contains(i)) ordered.add(i);
                    g.items = ordered;
                    List<String> k2 = new ArrayList<>(first);
                    for (String c : known) if (!k2.contains(c)) k2.add(c);
                    known = k2; dirty(g);
                    return;
                }
                case "set_type": {
                    String col = str(p, "column"), t = str(p, "type");
                    if (col == null || t == null) throw new IllegalArgumentException("Falta la columna o el tipo de dato.");
                    if (str(p, "format") != null && !str(p, "format").isBlank())
                        throw new Unsupported("El formato de fecha «" + str(p, "format") + "» no se puede escribir como CAST en el script: quita el formato o usa una columna personalizada.");
                    String sqlType = switch (t) {
                        case "text" -> "VARCHAR"; case "integer" -> "BIGINT"; case "decimal" -> "DOUBLE"; case "date" -> "DATE";
                        case "datetime" -> "TIMESTAMP"; case "boolean" -> "BOOLEAN";
                        default -> throw new IllegalArgumentException("Tipo de dato inválido: «" + t + "».");
                    };
                    Stage g = inline(); Item it = find(g, col);
                    it.expr = "CAST(" + it.expr + " AS " + sqlType + ")"; dirty(g);
                    return;
                }
                case "trim": { Stage g = inline(); wrap(g, list(p, "columns"), e -> "TRIM(" + e + ")"); return; }
                case "case": {
                    String mode = str(p, "mode") == null ? "upper" : str(p, "mode");
                    if ("title".equals(mode)) throw new Unsupported("«Cada palabra en mayúscula» no está disponible en el script: el motor SQL no tiene INITCAP. Usa mayúsculas o minúsculas.");
                    String fn = "lower".equals(mode) ? "LOWER" : "UPPER";
                    Stage g = inline(); wrap(g, list(p, "columns"), e -> fn + "(" + e + ")");
                    return;
                }
                case "replace": {
                    String find = str(p, "find"), with = str(p, "with") == null ? "" : str(p, "with"), mode = str(p, "mode") == null ? "exact" : str(p, "mode");
                    if (find == null) throw new IllegalArgumentException("Falta el texto a buscar.");
                    Stage g = inline();
                    wrap(g, list(p, "columns"), e -> switch (mode) {
                        case "exact" -> "CASE WHEN " + e + " = " + lit(find) + " THEN " + lit(with) + " ELSE " + e + " END";
                        case "contains" -> "REPLACE(" + e + ", " + lit(find) + ", " + lit(with) + ")";
                        case "regex" -> "REGEXP_REPLACE(" + e + ", " + lit(find) + ", " + lit(with) + ", 'g')";
                        default -> throw new IllegalArgumentException("Modo de reemplazo inválido: «" + mode + "».");
                    });
                    return;
                }
                case "fill": {
                    String mode = str(p, "mode") == null ? "constant" : str(p, "mode");
                    List<String> columns = reqList(p, "columns", "las columnas a rellenar");
                    Stage g = inline();
                    switch (mode) {
                        case "constant": {
                            String v = str(p, "value");
                            if (v == null) throw new IllegalArgumentException("Falta el valor con el que rellenar.");
                            wrap(g, columns, e -> "COALESCE(" + e + ", " + lit(v) + ")");
                            break;
                        }
                        case "previous": wrap(g, columns, e -> "COALESCE(" + e + ", LAST_VALUE(" + e + " IGNORE NULLS) OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW))"); g.hasWindow = true; break;
                        case "next": wrap(g, columns, e -> "COALESCE(" + e + ", FIRST_VALUE(" + e + " IGNORE NULLS) OVER (ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING))"); g.hasWindow = true; break;
                        case "mean": wrap(g, columns, e -> "COALESCE(" + e + ", AVG(" + e + ") OVER ())"); g.hasWindow = true; break;
                        default: throw new Unsupported("Rellenar con la «" + mode + "» no se puede escribir en el script; usa un valor fijo, el anterior, el siguiente o el promedio.");
                    }
                    return;
                }
                case "drop_nulls": {
                    Stage g = forFilter();
                    List<String> conds = new ArrayList<>();
                    for (Item i : targets(g, list(p, "columns"))) conds.add(i.expr + " IS NOT NULL");
                    addWhere(g, String.join(" AND ", conds));
                    return;
                }
                case "dedupe": {
                    List<String> columns = list(p, "columns");
                    if (columns.isEmpty()) {
                        Stage g = inline();
                        if (g.hasWindow) g = fresh();
                        g.distinct = true; dirty(g);
                    } else {
                        Stage g = fresh();
                        List<String> q = new ArrayList<>();
                        for (String c : columns) { if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "»."); q.add(id(c)); }
                        g.tail = "QUALIFY ROW_NUMBER() OVER (PARTITION BY " + String.join(", ", q) + ") = 1";
                    }
                    return;
                }
                case "filter": {
                    Object raw = p.get("conditions");
                    if (!(raw instanceof List<?> l) || l.isEmpty()) throw new IllegalArgumentException("Añade al menos una condición al filtro.");
                    Stage g = forFilter();
                    List<String> conds = new ArrayList<>();
                    for (Object o : l) {
                        if (!(o instanceof Map<?, ?> m)) throw new IllegalArgumentException("Condición de filtro inválida.");
                        String col = String.valueOf(m.get("column")), op = m.get("op") == null ? "=" : String.valueOf(m.get("op"));
                        String v = m.get("value") == null ? null : String.valueOf(m.get("value"));
                        String e = find(g, col).expr;
                        conds.add(condition(e, op, v, m.get("value")));
                    }
                    addWhere(g, String.join("or".equals(str(p, "combine")) ? " OR " : " AND ", conds));
                    return;
                }
                case "calc": {
                    String name = str(p, "name"), expr = str(p, "expr");
                    if (name == null || name.isBlank()) throw new IllegalArgumentException("Falta el nombre de la columna calculada.");
                    if (expr == null || expr.isBlank()) throw new IllegalArgumentException("Falta la expresión.");
                    if (cols().contains(name.strip())) throw new IllegalArgumentException("Ya existe una columna llamada «" + name.strip() + "».");
                    String nat = CalculatedFields.nativeOf(expr, cols());
                    List<String> missing = CalculatedFields.missing(nat, cols());
                    if (!missing.isEmpty()) throw new IllegalArgumentException("No existe el campo " + String.join(", ", missing) + " en este punto de los pasos.");
                    Stage g = fresh();
                    g.items.add(new Item(ExprLang.nativeToSql(nat), name.strip()));
                    known.add(name.strip());
                    return;
                }
                case "concat": {
                    List<String> columns = reqList(p, "columns", "las columnas a unir");
                    String name = str(p, "name"), sep = str(p, "separator") == null ? "" : str(p, "separator");
                    if (name == null || name.isBlank()) throw new IllegalArgumentException("Falta el nombre de la columna nueva.");
                    if (cols().contains(name.strip())) throw new IllegalArgumentException("Ya existe una columna llamada «" + name.strip() + "».");
                    List<String> q = new ArrayList<>();
                    for (String c : columns) { if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "»."); q.add(id(c)); }
                    Stage g = fresh();
                    g.items.add(new Item("CONCAT_WS(" + lit(sep) + ", " + String.join(", ", q) + ")", name.strip()));
                    known.add(name.strip());
                    return;
                }
                case "split": {
                    String col = str(p, "column"), delim = str(p, "delimiter");
                    List<String> names = reqList(p, "names", "los nombres de las columnas nuevas");
                    if (col == null || !cols().contains(col)) throw new IllegalArgumentException("No existe la columna «" + col + "».");
                    if (delim == null || delim.isEmpty()) throw new IllegalArgumentException("Falta el delimitador.");
                    for (String n : names) if (!n.equals(col) && cols().contains(n)) throw new IllegalArgumentException("Ya existe una columna llamada «" + n + "».");
                    Stage g = fresh(); expand(g);
                    int at = -1;
                    for (int i = 0; i < g.items.size(); i++) if (col.equals(g.items.get(i).name)) at = i;
                    g.items.remove(at);
                    List<Item> add = new ArrayList<>();
                    for (int k = 0; k < names.size(); k++) add.add(new Item("NULLIF(TRIM(SPLIT_PART(" + id(col) + ", " + lit(delim) + ", " + (k + 1) + ")), '')", names.get(k)));
                    g.items.addAll(at, add);
                    int ki = known.indexOf(col); known.remove(ki); known.addAll(ki, names);
                    return;
                }
                case "date_parts": {
                    String col = str(p, "column");
                    List<String> parts = reqList(p, "parts", "las partes de la fecha");
                    if (col == null || !cols().contains(col)) throw new IllegalArgumentException("No existe la columna «" + col + "».");
                    String prefix = str(p, "prefix") == null ? col + "_" : str(p, "prefix");
                    String d = "CAST(" + id(col) + " AS DATE)";
                    Stage g = fresh();
                    for (String x : parts) {
                        String e = switch (x) {
                            case "year" -> "YEAR(" + d + ")"; case "month" -> "MONTH(" + d + ")"; case "day" -> "DAY(" + d + ")";
                            case "quarter" -> "QUARTER(" + d + ")";
                            case "month_name" -> "CASE MONTH(" + d + ") WHEN 1 THEN 'enero' WHEN 2 THEN 'febrero' WHEN 3 THEN 'marzo' WHEN 4 THEN 'abril' WHEN 5 THEN 'mayo' WHEN 6 THEN 'junio' WHEN 7 THEN 'julio' WHEN 8 THEN 'agosto' WHEN 9 THEN 'septiembre' WHEN 10 THEN 'octubre' WHEN 11 THEN 'noviembre' WHEN 12 THEN 'diciembre' END";
                            case "weekday" -> "CASE ISODOW(" + d + ") WHEN 1 THEN 'lunes' WHEN 2 THEN 'martes' WHEN 3 THEN 'miércoles' WHEN 4 THEN 'jueves' WHEN 5 THEN 'viernes' WHEN 6 THEN 'sábado' WHEN 7 THEN 'domingo' END";
                            default -> throw new IllegalArgumentException("Parte de fecha inválida: «" + x + "».");
                        };
                        String nm = prefix + x;
                        if (cols().contains(nm)) throw new IllegalArgumentException("Ya existe una columna llamada «" + nm + "».");
                        g.items.add(new Item(e, nm));
                        known.add(nm);
                    }
                    return;
                }
                case "sort": {
                    if (!(p.get("keys") instanceof List<?> l) || l.isEmpty()) throw new IllegalArgumentException("Elige al menos una columna para ordenar.");
                    List<String> ks = new ArrayList<>();
                    for (Object o : l) {
                        if (!(o instanceof Map<?, ?> m)) throw new IllegalArgumentException("Clave de orden inválida.");
                        String c = String.valueOf(m.get("column"));
                        if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "».");
                        ks.add(id(c) + (Boolean.TRUE.equals(m.get("desc")) || "true".equals(String.valueOf(m.get("desc"))) ? " DESC" : " ASC"));
                    }
                    Stage g = fresh();
                    g.tail = "ORDER BY " + String.join(", ", ks);
                    return;
                }
                case "group": {
                    List<String> by = list(p, "by");
                    if (!(p.get("aggs") instanceof List<?> l) || l.isEmpty()) throw new IllegalArgumentException("Añade al menos una agregación.");
                    for (String c : by) if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "».");
                    Stage g = fresh();
                    g.items.clear();
                    List<String> out = new ArrayList<>(by);
                    for (String c : by) g.items.add(new Item(id(c), c));
                    for (Object o : l) {
                        if (!(o instanceof Map<?, ?> a)) throw new IllegalArgumentException("Agregación inválida.");
                        String fn = a.get("fn") == null ? "count" : String.valueOf(a.get("fn"));
                        String col = a.get("column") == null ? "" : String.valueOf(a.get("column"));
                        boolean star = col.isBlank() || col.equals("*");
                        if (!star && !cols().contains(col)) throw new IllegalArgumentException("No existe la columna «" + col + "».");
                        String call = switch (fn) {
                            case "sum" -> "SUM"; case "avg" -> "AVG"; case "min" -> "MIN"; case "max" -> "MAX";
                            case "count" -> "COUNT"; case "count_distinct" -> "COUNT(DISTINCT";
                            default -> throw new IllegalArgumentException("Función inválida: «" + fn + "».");
                        };
                        if (star && !"count".equals(fn)) throw new IllegalArgumentException("«" + fn + "» necesita una columna.");
                        String e = "count_distinct".equals(fn) ? "COUNT(DISTINCT " + id(col) + ")" : call + "(" + (star ? "*" : id(col)) + ")";
                        String as = a.get("as") == null || String.valueOf(a.get("as")).isBlank() ? fn + (star ? "" : "_" + col) : String.valueOf(a.get("as")).strip();
                        if (out.contains(as)) throw new IllegalArgumentException("El nombre de salida «" + as + "» está repetido.");
                        out.add(as);
                        g.items.add(new Item(e, as));
                    }
                    if (!by.isEmpty()) { List<String> q = new ArrayList<>(); for (String c : by) q.add(id(c)); g.tail = "GROUP BY " + String.join(", ", q); }
                    known = out;
                    return;
                }
                case "pivot": {
                    String col = str(p, "column"), vcol = str(p, "values_column"), fn = str(p, "fn") == null ? "sum" : str(p, "fn");
                    if (col == null || vcol == null || !cols().contains(col) || !cols().contains(vcol)) throw new IllegalArgumentException("Elige la columna a dinamizar y la de valores.");
                    String agg = switch (fn) { case "sum" -> "SUM"; case "avg" -> "AVG"; case "min" -> "MIN"; case "max" -> "MAX"; case "count" -> "COUNT"; case "count_distinct" -> "COUNT"; default -> throw new IllegalArgumentException("Función inválida: «" + fn + "»."); };
                    List<String> others = new ArrayList<>();
                    for (String c : cols()) if (!c.equals(col) && !c.equals(vcol)) others.add(id(c));
                    Stage g = new Stage();
                    g.frozen = true;
                    g.raw = "PIVOT " + id(table) + " ON " + id(col) + " USING " + agg + "(" + ("count_distinct".equals(fn) ? "DISTINCT " : "") + id(vcol) + ")"
                            + (others.isEmpty() ? "" : " GROUP BY " + String.join(", ", others));
                    stages.add(g);
                    known = null;
                    return;
                }
                case "unpivot": {
                    List<String> columns = reqList(p, "columns", "las columnas a convertir en filas");
                    String nameCol = str(p, "name_col") == null || str(p, "name_col").isBlank() ? "Atributo" : str(p, "name_col").strip();
                    String valueCol = str(p, "value_col") == null || str(p, "value_col").isBlank() ? "Valor" : str(p, "value_col").strip();
                    List<String> q = new ArrayList<>(), keep = new ArrayList<>();
                    for (String c : columns) { if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "»."); q.add(id(c)); }
                    for (String c : cols()) if (!columns.contains(c)) keep.add(c);
                    if (keep.contains(nameCol) || keep.contains(valueCol) || nameCol.equals(valueCol)) throw new IllegalArgumentException("Los nombres «" + nameCol + "» y «" + valueCol + "» deben ser distintos de las demás columnas.");
                    Stage g = new Stage();
                    g.frozen = true;
                    g.raw = "UNPIVOT " + id(table) + " ON " + String.join(", ", q) + " INTO NAME " + id(nameCol) + " VALUE " + id(valueCol);
                    stages.add(g);
                    keep.add(nameCol); keep.add(valueCol);
                    known = keep;
                    return;
                }
                case "merge": {
                    String with = env.tableName(str(p, "with_table"));
                    List<String> lk = reqList(p, "left_keys", "las columnas clave de esta tabla"), rk = reqList(p, "right_keys", "las columnas clave de la otra tabla");
                    if (lk.size() != rk.size()) throw new IllegalArgumentException("Las claves deben tener la misma cantidad de columnas en ambas tablas.");
                    String kind = str(p, "kind") == null ? "left" : str(p, "kind");
                    String join = switch (kind) { case "left", "anti" -> "LEFT JOIN"; case "inner" -> "INNER JOIN"; case "full" -> "FULL JOIN"; case "right" -> "RIGHT JOIN";
                        default -> throw new IllegalArgumentException("Tipo de combinación inválido: «" + kind + "»."); };
                    List<String> rc = env.columnsOf(with);
                    for (String c : lk) if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "».");
                    for (String c : rk) if (!rc.contains(c)) throw new IllegalArgumentException("La tabla «" + with + "» no tiene la columna «" + c + "».");
                    List<Integer> take = new ArrayList<>();
                    if (!"anti".equals(kind)) {
                        List<String> want = list(p, "columns");
                        if (want.isEmpty()) { for (int i = 0; i < rc.size(); i++) if (!rk.contains(rc.get(i))) take.add(i); }
                        else for (String w : want) { int i = rc.indexOf(w); if (i < 0) throw new IllegalArgumentException("La tabla «" + with + "» no tiene la columna «" + w + "»."); take.add(i); }
                    }
                    List<String> newNames = PrepareEngine.mergedNames(cols(), rc, take, str(p, "prefix"), with);
                    Stage g = fresh();
                    g.items.clear();
                    g.items.add(Item.star("l.*"));
                    for (int k = 0; k < take.size(); k++) g.items.add(new Item("r." + id(rc.get(take.get(k))), newNames.get(k)));
                    List<String> on = new ArrayList<>();
                    for (int k = 0; k < lk.size(); k++) on.add("l." + id(lk.get(k)) + " = r." + id(rk.get(k)));
                    g.from = id(table) + " AS l " + join + " " + id(with) + " AS r ON " + String.join(" AND ", on);
                    if ("anti".equals(kind)) g.where.add("r." + id(rk.get(0)) + " IS NULL");
                    g.hasJoin = true;
                    known.addAll(newNames);
                    return;
                }
                case "append": {
                    String with = env.tableName(str(p, "with_table"));
                    List<String> rc = env.columnsOf(with);
                    Stage g = new Stage();
                    g.frozen = true;
                    g.raw = "SELECT * FROM " + id(table) + "\nUNION ALL BY NAME\nSELECT * FROM " + id(with);
                    stages.add(g);
                    for (String c : rc) if (!cols().contains(c)) known.add(c);
                    return;
                }
                default: throw new Unsupported("El paso «" + type + "» no se puede escribir en el script.");
            }
        }
    }

    private static String condition(String e, String op, String v, Object raw) {
        switch (op) {
            case "empty": return e + " IS NULL";
            case "not_empty": return e + " IS NOT NULL";
            case "in": {
                List<String> vs = new ArrayList<>();
                if (raw instanceof List<?> l) for (Object x : l) vs.add(val(String.valueOf(x).strip()));
                else if (v != null) for (String x : v.split(",")) vs.add(val(x.strip()));
                if (vs.isEmpty()) throw new IllegalArgumentException("La condición «in» necesita una lista de valores.");
                return e + " IN (" + String.join(", ", vs) + ")";
            }
            case "contains": case "starts": case "ends": {
                if (v == null) throw new IllegalArgumentException("Falta el valor de la condición.");
                String low = v.toLowerCase(Locale.ROOT).replace("'", "''");
                String pat = "contains".equals(op) ? "%" + low + "%" : "starts".equals(op) ? low + "%" : "%" + low;
                return "LOWER(CAST(" + e + " AS VARCHAR)) LIKE '" + pat + "'";
            }
            case "=": case ">": case ">=": case "<": case "<=": {
                if (v == null) throw new IllegalArgumentException("Falta el valor de la condición.");
                return e + " " + op + " " + val(v);
            }
            case "<>": {
                if (v == null) throw new IllegalArgumentException("Falta el valor de la condición.");
                return "(" + e + " <> " + val(v) + " OR " + e + " IS NULL)";
            }
            default: throw new IllegalArgumentException("Operador de filtro inválido: «" + op + "».");
        }
    }

    /* ---- edición de bloques enteros (Unificar tablas) ---- */

    public static String ident(String n) { return id(n); }

    /** Quita del script todas las sentencias de la tabla. */
    public static String removeBlock(String script, String table) {
        boolean crlf = script.contains("\r\n");
        String s = script.replace("\r\n", "\n");
        List<ScriptSql.Stmt> ch = chain(s, table);
        if (ch.isEmpty()) return script;
        int a = ch.get(0).start(), b = ch.get(ch.size() - 1).end(), n = 0;
        while (b < s.length() && s.charAt(b) == '\n' && n++ < 2) b++;
        String out = s.substring(0, a) + s.substring(b);
        return crlf ? out.replace("\n", "\r\n") : out;
    }

    /** Añade la sentencia en una pestaña nueva al final del script (las demás pestañas no cambian). */
    public static String appendTab(String script, String tab, String stmt) {
        boolean crlf = script.contains("\r\n");
        String s = script.replace("\r\n", "\n");
        java.util.Set<String> used = new java.util.HashSet<>();
        Matcher m = Pattern.compile("(?m)^[ \\t]*--[ \\t]*#pesta[ñn]a[ \\t]*(.*?)[ \\t]*$").matcher(s);
        while (m.find()) used.add(m.group(1).toLowerCase(Locale.ROOT));
        String name = tab;
        for (int k = 2; used.contains(name.toLowerCase(Locale.ROOT)); k++) name = tab + " (" + k + ")";
        String out = (s.isBlank() ? "" : s.stripTrailing() + "\n\n") + "-- #pestaña " + name + "\n" + stmt + "\n";
        return crlf ? out.replace("\n", "\r\n") : out;
    }

    /* ---- mensaje de la versión ---- */

    private static String say(String type, Map<String, Object> p, Env env) {
        String c = str(p, "column");
        List<String> cs = list(p, "columns");
        String cl = cs.isEmpty() ? "todas las columnas" : String.join(", ", cs);
        return switch (type) {
            case "rename" -> "renombrar " + c + "→" + str(p, "to");
            case "drop" -> "quitar " + cl; case "keep" -> "conservar " + cl; case "reorder" -> "reordenar columnas";
            case "set_type" -> "tipo de " + c + " a " + str(p, "type");
            case "trim" -> "recortar " + cl; case "case" -> ("lower".equals(str(p, "mode")) ? "minúsculas " : "mayúsculas ") + cl;
            case "replace" -> "reemplazar en " + cl; case "fill" -> "rellenar vacíos de " + cl;
            case "drop_nulls" -> "quitar filas vacías"; case "dedupe" -> "quitar duplicados";
            case "filter" -> "filtrar filas"; case "split" -> "dividir " + c; case "concat" -> "unir " + cl + " en " + str(p, "name");
            case "calc" -> "columna " + str(p, "name"); case "date_parts" -> "partes de fecha de " + c;
            case "sort" -> "ordenar"; case "group" -> "agrupar"; case "pivot" -> "dinamizar " + c; case "unpivot" -> "anular dinamización";
            case "merge" -> "combinar con " + env.tableName(str(p, "with_table")); case "append" -> "anexar " + env.tableName(str(p, "with_table"));
            default -> type;
        };
    }
}
