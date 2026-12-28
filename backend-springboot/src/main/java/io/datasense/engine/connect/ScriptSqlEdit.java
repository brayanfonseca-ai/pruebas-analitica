package io.datasense.engine.connect;

import io.datasense.engine.CalculatedFields;
import io.datasense.engine.ExprLang;
import io.datasense.engine.prepare.PrepareEngine;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * «Preparar datos» como editor visual del script: traduce los pasos a SQL real dentro del bloque
 * {@code CREATE TABLE <tabla> AS SELECT … FROM …} de la tabla, y lee ese bloque para mostrarlo como pasos de solo lectura.
 *
 * <p>Cada tabla tiene UNA sola sentencia y todo ajuste visual se escribe EDITANDO ese SELECT:
 * <ul>
 *   <li>renombrar, quitar, CAST, TRIM, UPPER, REPLACE, COALESCE, ventanas: cambian el elemento del SELECT;</li>
 *   <li>campo calculado, concatenar, dividir, partes de fecha: un elemento más del SELECT, con los nombres de columna
 *       sustituidos por la expresión fuente que ya tiene el SELECT (no depende de alias);</li>
 *   <li>filtrar: {@code WHERE}; quitar duplicados: {@code DISTINCT} o {@code QUALIFY ROW_NUMBER() OVER (PARTITION BY …) = 1};
 *       ordenar: {@code ORDER BY}; combinar: {@code LEFT JOIN … ON …}; anexar: {@code UNION ALL BY NAME};</li>
 *   <li>agrupar, dinamizar y anular dinamización reescriben el SELECT del mismo bloque; el SELECT anterior pasa a
 *       subconsulta {@code FROM (SELECT …) AS origen} solo cuando es imprescindible para conservar el orden de los pasos.</li>
 * </ul>
 * Las tablas con una conexión ({@code USE CONNECTION}) mandan el SELECT entero al origen: ahí se conserva el mecanismo anterior
 * ({@code CREATE OR REPLACE TABLE t AS SELECT … FROM t}). Los bloques que ya tienen esas sentencias se pliegan dentro del
 * SELECT principal cuando se puede hacer sin cambiar el resultado. Solo se toca el bloque de la tabla.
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

    public record Applied(String text, String message, int statements, List<String> warnings) {}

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
        Item copy() { Item i = new Item(expr, name); i.comment = comment; i.star = star; return i; }
    }

    /** Un SELECT del script, descompuesto en sus cláusulas. */
    private static final class Stage {
        ScriptSql.Stmt stmt;           // null si es nuevo
        boolean replace = true, distinct, frozen, dirty = true;
        List<Item> items = new ArrayList<>();
        String from = "";
        List<String> where = new ArrayList<>();
        String groupBy = "", qualify = "", orderBy = "", union = "";
        String raw;                    // sentencia que no se puede editar por dentro (WITH, HAVING, LIMIT…)
        List<String> starCols = new ArrayList<>();

        boolean windowed() {
            for (Item i : items) if (i.expr != null && OVER.matcher(i.expr).find()) return true;
            return false;
        }

        boolean hasJoin() { return ScriptSql.topWord(from, "JOIN") >= 0; }

        Stage copy() {
            Stage g = new Stage();
            g.stmt = stmt; g.replace = replace; g.distinct = distinct; g.frozen = frozen; g.dirty = dirty;
            for (Item i : items) g.items.add(i.copy());
            g.from = from; g.where = new ArrayList<>(where);
            g.groupBy = groupBy; g.qualify = qualify; g.orderBy = orderBy; g.union = union; g.raw = raw;
            g.starCols = new ArrayList<>(starCols);
            return g;
        }
    }

    private static final Pattern OVER = Pattern.compile("(?i)\\bOVER\\s*\\(");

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

    private static final String IDENT = "(?:\"(?:[^\"]|\"\")+\"|[\\p{L}_][\\p{L}\\w]*)";

    private static String indent(String s, int n) {
        String pad = " ".repeat(n);
        StringBuilder b = new StringBuilder();
        for (String l : s.split("\n", -1)) { if (b.length() > 0) b.append('\n'); b.append(l.isEmpty() ? l : pad + l); }
        return b.toString();
    }

    /** Posición del paréntesis que cierra el de {@code open} (ignora textos entre comillas); -1 si no cierra. */
    private static int closeOf(String s, int open) {
        int depth = 0; boolean q = false, dq = false;
        for (int k = open; k < s.length(); k++) {
            char c = s.charAt(k);
            if (c == '\'' && !dq) q = !q; else if (c == '"' && !q) dq = !dq;
            else if (!q && !dq) { if (c == '(') depth++; else if (c == ')' && --depth == 0) return k; }
        }
        return -1;
    }

    /** La expresión lista para usarse dentro de otra: entre paréntesis salvo que sea un nombre, un literal o una llamada. */
    private static String atom(String e) {
        String t = e.trim();
        if (t.matches("(?s)^" + IDENT + "(?:\\." + IDENT + ")?$")) return t;
        if (t.matches("-?\\d+(?:\\.\\d+)?") || t.matches("(?s)^'(?:[^']|'')*'$")) return t;
        int o = t.indexOf('(');
        if (o > 0 && t.substring(0, o).matches("[\\p{L}_]\\w*") && closeOf(t, o) == t.length() - 1) return t;
        return "(" + t + ")";
    }

    private static final Set<String> KEYWORDS = Set.of("AS", "AND", "OR", "NOT", "IN", "IS", "NULL", "LIKE", "ILIKE", "BETWEEN", "CASE", "WHEN",
            "THEN", "ELSE", "END", "TRUE", "FALSE", "DISTINCT", "FROM", "OVER", "PARTITION", "BY", "ORDER", "ROWS", "UNBOUNDED",
            "PRECEDING", "FOLLOWING", "CURRENT", "ROW", "IGNORE", "NULLS", "INTERVAL");

    /**
     * Sustituye en el SQL los nombres de columna que son elementos del SELECT por su expresión fuente
     * ({@code prueba} → {@code Nombre}); los textos, las funciones, las palabras reservadas y los nombres calificados no se tocan.
     */
    private static String subst(String sql, Stage g) {
        Map<String, String> exact = new HashMap<>(), lower = new HashMap<>();
        for (Item i : g.items) {
            if (i.star || i.comment != null || i.name == null || i.expr == null) continue;
            String e = i.expr.trim();
            if (e.equals(id(i.name)) || e.equals(i.name)) continue;
            exact.putIfAbsent(i.name, atom(e));
            lower.putIfAbsent(i.name.toLowerCase(Locale.ROOT), atom(e));
        }
        if (exact.isEmpty()) return sql;
        StringBuilder b = new StringBuilder();
        int n = sql.length(), k = 0;
        String prevWord = "";
        char prevSig = 0;
        while (k < n) {
            char c = sql.charAt(k);
            if (c == '\'') {
                int e = k + 1;
                while (e < n) { if (sql.charAt(e) == '\'') { if (e + 1 < n && sql.charAt(e + 1) == '\'') e += 2; else break; } else e++; }
                e = Math.min(n, e + 1);
                b.append(sql, k, e); k = e; prevSig = '\''; prevWord = ""; continue;
            }
            if (c == '"') {
                int e = k + 1;
                while (e < n) { if (sql.charAt(e) == '"') { if (e + 1 < n && sql.charAt(e + 1) == '"') e += 2; else break; } else e++; }
                e = Math.min(n, e + 1);
                String tok = sql.substring(k, e);
                String name = tok.length() >= 2 ? tok.substring(1, tok.length() - 1).replace("\"\"", "\"") : tok;
                String rep = prevSig == '.' ? null : exact.getOrDefault(name, lower.get(name.toLowerCase(Locale.ROOT)));
                b.append(rep != null ? rep : tok); k = e; prevSig = '"'; prevWord = ""; continue;
            }
            if (Character.isDigit(c)) {
                int e = k;
                while (e < n && (Character.isLetterOrDigit(sql.charAt(e)) || sql.charAt(e) == '.' || sql.charAt(e) == '_')) e++;
                b.append(sql, k, e); k = e; prevSig = '0'; prevWord = ""; continue;
            }
            if (Character.isLetter(c) || c == '_') {
                int e = k;
                while (e < n && (Character.isLetterOrDigit(sql.charAt(e)) || sql.charAt(e) == '_')) e++;
                String w = sql.substring(k, e);
                int nx = e;
                while (nx < n && Character.isWhitespace(sql.charAt(nx))) nx++;
                boolean call = nx < n && sql.charAt(nx) == '(';
                boolean qualified = prevSig == '.' || nx < n && sql.charAt(nx) == '.';
                String up = w.toUpperCase(Locale.ROOT);
                boolean reserved = KEYWORDS.contains(up) || "AS".equals(prevWord);
                boolean extractUnit = prevSig == '(' && nx + 4 <= n && sql.regionMatches(true, nx, "FROM", 0, 4);
                String rep = call || qualified || reserved || extractUnit ? null : exact.getOrDefault(w, lower.get(w.toLowerCase(Locale.ROOT)));
                b.append(rep != null ? rep : w); k = e; prevSig = 'a'; prevWord = w; continue;
            }
            b.append(c);
            if (!Character.isWhitespace(c)) { prevSig = c; prevWord = ""; }
            k++;
        }
        return b.toString();
    }

    /** La expresión de la columna en términos del origen del SELECT (su elemento, o el nombre si viene de {@code *}). */
    private static String ref(Stage g, String col) {
        for (int pass = 0; pass < 2; pass++)
            for (Item i : g.items) {
                if (i.star || i.comment != null || i.name == null || i.expr == null) continue;
                if (pass == 0 ? col.equals(i.name) : col.equalsIgnoreCase(i.name)) {
                    String e = i.expr.trim();
                    return e.equals(id(i.name)) || e.equals(i.name) ? id(i.name) : atom(e);
                }
            }
        return id(col);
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
        Stage g = parseSelect(st.select());
        g.stmt = st; g.replace = st.replace(); g.dirty = false;
        return g;
    }

    private static final String[] CLAUSES = {"WHERE", "GROUP BY", "QUALIFY", "ORDER BY"};

    /** Descompone un SELECT en sus cláusulas; si lleva algo que no sabe editar, queda «congelado» con su texto original. */
    private static Stage parseSelect(String select) {
        Stage g = new Stage();
        g.dirty = false; g.raw = select; g.frozen = true;
        StringBuilder marked = new StringBuilder();
        for (String l : select.split("\n", -1)) {
            String t = l.trim();
            if (t.startsWith("--")) { marked.append('\uE000').append(t.substring(2).trim()).append('\uE001').append(",\n"); continue; }
            int c = ScriptSql.inlineComment(l);
            marked.append(c >= 0 ? l.substring(0, c) : l).append('\n');
        }
        String body = marked.toString().trim();
        Matcher sm = Pattern.compile("(?is)^SELECT\\s+(DISTINCT\\s+)?").matcher(body);
        if (!sm.find()) return g;
        String rest = body.substring(sm.end());
        int fromAt = ScriptSql.topWord(rest, "FROM");
        if (fromAt < 0) return g;
        String itemsText = rest.substring(0, fromAt).trim(), after = rest.substring(fromAt + 4).trim();
        if (after.indexOf('\uE000') >= 0) return g;
        for (String kw : new String[] {"HAVING", "LIMIT", "OFFSET", "INTERSECT", "EXCEPT", "WINDOW"})
            if (ScriptSql.topWord(after, kw) >= 0) return g;
        int un = ScriptSql.topWord(after, "UNION");
        if (un >= 0) {
            String u = after.substring(un).trim();
            if (ScriptSql.topWord(u, "ORDER BY") >= 0) return g;
            g.union = u;
            after = after.substring(0, un).trim();
        }
        int[] pos = new int[CLAUSES.length];
        int prev = -1;
        for (int c = 0; c < CLAUSES.length; c++) {
            pos[c] = ScriptSql.topWord(after, CLAUSES[c]);
            if (pos[c] >= 0) { if (pos[c] < prev) return g; prev = pos[c]; }
        }
        int firstClause = after.length();
        for (int p : pos) if (p >= 0) { firstClause = p; break; }
        g.from = after.substring(0, firstClause).trim();
        if (g.from.isEmpty()) return g;
        for (int c = 0; c < CLAUSES.length; c++) {
            if (pos[c] < 0) continue;
            int end = after.length();
            for (int d = c + 1; d < CLAUSES.length; d++) if (pos[d] >= 0) { end = pos[d]; break; }
            String text = after.substring(pos[c] + CLAUSES[c].length(), end).trim();
            switch (c) {
                case 0 -> g.where.add(text);
                case 1 -> g.groupBy = text;
                case 2 -> g.qualify = text;
                default -> g.orderBy = text;
            }
        }
        g.distinct = sm.group(1) != null;
        for (String part : ScriptSql.splitTop(itemsText)) {
            String it = part.trim();
            if (it.isEmpty()) continue;
            if (it.charAt(0) == '\uE000') { g.items.add(Item.note(it.substring(1, it.indexOf('\uE001')).trim().replaceAll(",$", ""))); continue; }
            if (it.equals("*")) { g.items.add(Item.star("*")); continue; }
            if (it.startsWith("*")) return g;   // * EXCLUDE / * REPLACE
            int as = ScriptSql.lastTopAs(it);
            String expr = as < 0 ? it : it.substring(0, as).trim();
            String name = as < 0 ? (expr.matches("(?s)^" + IDENT + "$") ? ScriptSql.unquote(expr) : expr)
                    : ScriptSql.unquote(it.substring(as + 4).trim());
            if (expr.matches("(?s)^[\\p{L}_][\\p{L}\\w]*\\.\\*$") || expr.matches("(?s)^\"[^\"]+\"\\.\\*$")) { g.items.add(Item.star(expr)); continue; }
            g.items.add(new Item(expr, name));
        }
        g.frozen = false;
        return g;
    }

    /* ================================ pasos de solo lectura ================================ */

    /** Lo que ya hace el SELECT del bloque (renombres, columnas calculadas, WHERE, QUALIFY, ORDER BY, JOIN…), para mostrarlo en Preparar datos. */
    public static List<ScriptStep> describe(String script, String table) {
        List<ScriptStep> out = new ArrayList<>();
        try {
            String s = script.replace("\r\n", "\n");
            int k = 0;
            for (ScriptSql.Stmt st : chain(s, table)) {
                describeStage(parse(st), table, st, k, st.connection() == null, 0, out);
                k++;
            }
        } catch (RuntimeException e) { /* sin pasos que mostrar */ }
        return out;
    }

    private static boolean mentions(String expr, String name) {
        return Pattern.compile("(?i)(?<![\\p{L}\\w])\"?" + Pattern.quote(name) + "\"?(?![\\p{L}\\w])").matcher(expr).find();
    }

    private static void describeStage(Stage g, String table, ScriptSql.Stmt st, int k, boolean nested, int depth, List<ScriptStep> out) {
        int line = st.line();
        String tab = st.tab();
        if (g.frozen) {
            String raw = g.raw == null ? "" : g.raw;
            out.add(new ScriptStep("sql", "Sentencia SQL", oneLine(raw, 120), line, tab));
            return;
        }
        String from = g.from;
        boolean self = from.replace("\"", "").equalsIgnoreCase(table);
        // Origen que es otro SELECT del mismo bloque (agrupar, dinamizar o un orden que lo exigió): primero lo que hace él.
        if (nested && depth < 4 && from.startsWith("(")) {
            int close = closeOf(from, 0);
            Matcher am = close > 0 ? Pattern.compile("(?is)^\\s*(?:AS\\s+)?[\\p{L}_]\\w*").matcher(from.substring(close + 1)) : null;
            if (am != null && am.find()) {
                String inner = from.substring(1, close).trim(), rest = from.substring(close + 1 + am.end());
                Matcher pv = Pattern.compile("(?is)^(UN)?PIVOT\\s*\\(").matcher(inner);
                if (pv.find()) {
                    int ic = closeOf(inner, pv.end() - 1);
                    if (ic > 0) {
                        describeStage(parseSelect(inner.substring(pv.end(), ic).trim()), table, st, k, true, depth + 1, out);
                        out.add(new ScriptStep(pv.group(1) != null ? "unpivot" : "pivot", pv.group(1) != null ? "Anular dinamización" : "Dinamizar",
                                oneLine(inner.substring(ic + 1), 120), line, tab));
                        from = rest;
                    }
                } else if (inner.regionMatches(true, 0, "SELECT", 0, 6)) {
                    describeStage(parseSelect(inner), table, st, k, true, depth + 1, out);
                    from = rest;
                }
            }
        }
        // JOIN: cada combinación con su tabla y sus claves
        List<Integer> joins = new ArrayList<>();
        for (int off = 0, j; (j = ScriptSql.topWord(from.substring(off), "JOIN")) >= 0; off += j + 4) joins.add(off + j);
        List<Integer> starts = new ArrayList<>();
        for (int j : joins) {
            Matcher tm = Pattern.compile("(?is)(?:(?:LEFT|RIGHT|FULL|INNER|CROSS)(?:\\s+OUTER)?\\s+)$").matcher(from.substring(0, j));
            starts.add(tm.find() ? tm.start() : j);
        }
        for (int a = 0; a < starts.size(); a++) {
            String seg = oneLine(from.substring(starts.get(a), a + 1 < starts.size() ? starts.get(a + 1) : from.length()), 400);
            // LEFT JOIN (SELECT k AS __clave1, x FROM otra) AS m1 ON … → «LEFT JOIN otra ON … · trae x»
            Matcher jm = Pattern.compile("(?is)^(.*?JOIN)\\s*\\(\\s*SELECT\\s+(.*?)\\s+FROM\\s+(" + IDENT + ")\\s*\\)\\s*(?:AS\\s+)?([\\p{L}_]\\w*)\\s+ON\\s+(.*)$").matcher(seg);
            if (jm.matches()) {
                List<String> brought = new ArrayList<>();
                String on = jm.group(5);
                for (String c : ScriptSql.splitTop(jm.group(2))) {
                    String t = c.trim();
                    int as = ScriptSql.lastTopAs(t);
                    String src = as < 0 ? t : t.substring(0, as).trim(), nm = as < 0 ? t : t.substring(as + 4).trim();
                    if (nm.startsWith("__clave")) on = on.replace(jm.group(4) + "." + nm, jm.group(3) + "." + src);
                    else brought.add(ScriptSql.unquote(src));
                }
                seg = jm.group(1).toUpperCase(Locale.ROOT) + " " + jm.group(3) + " ON " + on
                        + (brought.isEmpty() ? "" : " · trae " + String.join(", ", brought));
            }
            out.add(new ScriptStep("merge", "Combinar tablas", oneLine(seg, 120), line, tab));
        }
        boolean legacy = (k > 0 || self) && g.items.stream().anyMatch(i -> i.star);
        if (legacy) {
            boolean added = g.items.stream().anyMatch(i -> !i.star && i.comment == null);
            if (added) for (Item i : g.items) if (!i.star && i.comment == null)
                out.add(new ScriptStep("calc", "Columna nueva", i.name + " = " + oneLine(i.expr, 90), line, tab));
        }
        for (Item i : g.items) {
            if (i.star || i.comment != null || i.expr == null) continue;
            String e = i.expr.trim();
            if (e.equals(id(i.name)) || e.equals(i.name)) continue;
            if (legacy) continue;
            Matcher m;
            if (!g.groupBy.isEmpty() && e.matches("(?is)^(SUM|COUNT|AVG|MIN|MAX)\\s*\\(.*\\)$"))
                out.add(new ScriptStep("group", "Agregación", i.name + " = " + oneLine(e, 90), line, tab));
            else if (fieldCount(e) > 1 && !mentions(e, i.name))
                out.add(new ScriptStep("calc", "Columna calculada", i.name + " = " + oneLine(e, 90), line, tab));
            else if ((m = Pattern.compile("(?is)^TRY_CAST\\((.+)\\s+AS\\s+(\\w+)\\)$|^CAST\\((.+)\\s+AS\\s+(\\w+)\\)$").matcher(e)).matches())
                out.add(new ScriptStep("set_type", "Cambiar tipo", i.name + " → " + (m.group(2) != null ? m.group(2) : m.group(4)), line, tab));
            else if (e.matches("(?is)^TRIM\\(.*\\)$")) out.add(new ScriptStep("trim", "Recortar espacios", i.name, line, tab));
            else if (e.matches("(?is)^(UPPER|LOWER)\\(.*\\)$")) out.add(new ScriptStep("case", e.toUpperCase(Locale.ROOT).startsWith("UPPER") ? "Mayúsculas" : "Minúsculas", i.name, line, tab));
            else if (e.matches("(?s)^" + IDENT + "$"))
                out.add(new ScriptStep("rename", "Renombrar columna", ScriptSql.unquote(e) + " → " + i.name, line, tab));
            else if ((m = Pattern.compile("(?s)^[\\p{L}_]\\w*\\.(" + IDENT + ")$").matcher(e)).matches()) {
                if (!ScriptSql.unquote(m.group(1)).equals(i.name)) out.add(new ScriptStep("merge", "Columna de otra tabla", i.name + " = " + e, line, tab));
            }
            else if (!mentions(e, i.name)) out.add(new ScriptStep("calc", "Columna calculada", i.name + " = " + oneLine(e, 90), line, tab));
            else out.add(new ScriptStep("expr", "Expresión SQL", i.name + " = " + oneLine(e, 90), line, tab));
        }
        for (String w : g.where) out.add(new ScriptStep("filter", "Filtrar filas", oneLine(w, 120), line, tab));
        if (!g.groupBy.isEmpty()) out.add(new ScriptStep("group", "Agrupar", oneLine(g.groupBy, 120), line, tab));
        if (g.distinct) out.add(new ScriptStep("dedupe", "Quitar duplicados", "SELECT DISTINCT", line, tab));
        if (!g.qualify.isEmpty()) {
            Matcher q = Pattern.compile("(?is)^ROW_NUMBER\\(\\)\\s+OVER\\s*\\(\\s*PARTITION\\s+BY\\s+(.*?)(?:\\s+ORDER\\s+BY\\s+.*)?\\)\\s*=\\s*1$").matcher(g.qualify.trim());
            out.add(q.matches() ? new ScriptStep("dedupe", "Quitar duplicados", "por " + oneLine(q.group(1), 100), line, tab)
                    : new ScriptStep("filter", "Filtrar por ventana (QUALIFY)", oneLine(g.qualify, 120), line, tab));
        }
        if (!g.orderBy.isEmpty()) out.add(new ScriptStep("sort", "Ordenar", oneLine(g.orderBy, 120), line, tab));
        if (!g.union.isEmpty()) out.add(new ScriptStep("append", "Anexar tablas", oneLine(g.union.replaceFirst("(?is)^UNION\\s+(?:ALL\\s+)?(?:BY\\s+NAME\\s+)?", ""), 120), line, tab));
    }

    /** Cuántos campos distintos nombra la expresión (fuera de textos, sin funciones, palabras reservadas ni tipos tras AS). */
    private static int fieldCount(String e) {
        java.util.Set<String> f = new java.util.HashSet<>();
        Matcher m = Pattern.compile("'(?:[^']|'')*'|\"((?:[^\"]|\"\")+)\"|\\d[\\w.]*|([\\p{L}_][\\p{L}\\w]*)(\\s*[(.])?").matcher(e);
        String prev = "";
        while (m.find()) {
            if (m.group(1) != null) f.add(m.group(1).toLowerCase(Locale.ROOT));
            else if (m.group(2) != null && m.group(3) == null && !KEYWORDS.contains(m.group(2).toUpperCase(Locale.ROOT)) && !"AS".equalsIgnoreCase(prev))
                f.add(m.group(2).toLowerCase(Locale.ROOT));
            prev = m.group(2) == null ? "" : m.group(2);
        }
        return f.size();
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
        // Con conexión el SELECT entero va al origen: ahí no se puede usar subconsulta ni QUALIFY, se conserva la sentencia aparte.
        Ctx cx = new Ctx(table, stages, known, env, ch.get(0).connection() == null);
        boolean active = steps.stream().anyMatch(st -> !Boolean.FALSE.equals(st.get("enabled")));
        boolean folded = false;
        if (cx.single && stages.size() > 1 && active) {
            String why = cx.foldLegacy();
            if (why == null) folded = true;
            else cx.warnings.add("La tabla «" + table + "» conserva " + (ch.size() - 1) + " sentencia(s) CREATE OR REPLACE de versiones anteriores de Preparar datos "
                    + "que no se pudieron plegar en su CREATE TABLE (" + why + "); se dejaron como están.");
        }
        // «*» de la última sentencia: columnas que no nombra ningún otro elemento del SELECT
        Stage last = cx.cur();
        last.starCols = new ArrayList<>(known);
        for (Item i : last.items) if (!i.star && i.name != null) last.starCols.remove(i.name);
        List<String> said = new ArrayList<>();
        for (Map<String, Object> step : steps) {
            if (Boolean.FALSE.equals(step.get("enabled"))) continue;
            String type = String.valueOf(step.get("type"));
            @SuppressWarnings("unchecked") Map<String, Object> p = step.get("params") instanceof Map<?, ?> m ? (Map<String, Object>) m : Map.of();
            cx.step(type, p);
            said.add(say(type, p, env));
        }
        if (!folded && stages.stream().noneMatch(g -> g.dirty)) return new Applied(script, "", 0, cx.warnings);
        String text;
        if (folded) {
            text = s.substring(0, ch.get(0).start()) + render(stages.get(0), table) + s.substring(ch.get(ch.size() - 1).end());
        } else {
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
            text = s.substring(0, ch.get(0).start()) + out + s.substring(ch.get(ch.size() - 1).end());
        }
        long added = stages.stream().filter(g -> g.stmt == null).count();
        if (crlf) text = text.replace("\n", "\r\n");
        return new Applied(text, String.join(", ", said), (int) added, cx.warnings);
    }

    /* ---- render ---- */

    private static String renderItem(Item i) {
        if (i.comment != null) return "-- " + i.comment;
        if (i.star) return i.expr;
        String e = i.expr.trim();
        if (e.equals(id(i.name)) || e.equals(i.name) || ScriptSql.unquote(e).equals(i.name) && e.matches("(?s)^" + IDENT + "$")) return id(i.name);
        Matcher q = Pattern.compile("(?s)^[\\p{L}_]\\w*\\.(" + IDENT + ")$").matcher(e);
        if (q.matches() && ScriptSql.unquote(q.group(1)).equals(i.name)) return e;
        return e + " AS " + id(i.name);
    }

    /** El SELECT del bloque, sin CREATE ni «;». */
    private static String selectText(Stage g) {
        if (g.frozen && g.raw != null) return g.raw.strip();
        StringBuilder b = new StringBuilder("SELECT").append(g.distinct ? " DISTINCT" : "").append('\n');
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
        if (!g.groupBy.isEmpty()) b.append("\nGROUP BY ").append(g.groupBy);
        if (!g.qualify.isEmpty()) b.append("\nQUALIFY ").append(g.qualify);
        if (!g.orderBy.isEmpty()) b.append("\nORDER BY ").append(g.orderBy);
        if (!g.union.isEmpty()) b.append('\n').append(g.union);
        return b.toString();
    }

    private static String render(Stage g, String table) {
        return "CREATE " + (g.replace ? "OR REPLACE " : "") + "TABLE " + id(table) + " AS\n" + selectText(g) + ";";
    }

    /* ---- contexto de los pasos ---- */

    private static final class Ctx {
        final String table; final List<Stage> stages; List<String> known; final Env env; final boolean single;
        final List<String> warnings = new ArrayList<>();
        Ctx(String table, List<Stage> stages, List<String> known, Env env, boolean single) {
            this.table = table; this.stages = stages; this.known = known; this.env = env; this.single = single;
        }

        Stage cur() { return stages.get(stages.size() - 1); }

        List<String> cols() {
            if (known == null) throw new Unsupported("Después de dinamizar no se pueden añadir más pasos antes de aplicar: aplica primero y sigue con la tabla nueva.");
            return known;
        }

        /**
         * El SELECT actual pasa a ser la subconsulta {@code FROM (SELECT …) AS origen} de un SELECT nuevo del mismo bloque.
         * Con conexión (o sin forma de editarlo) se abre en cambio una sentencia {@code CREATE OR REPLACE} que lee la tabla.
         */
        Stage wrap() {
            if (!single) return fresh();
            Stage g = cur();
            String sel = selectText(g);
            String alias = "origen";
            for (int k = 2; Pattern.compile("(?i)\\bAS\\s+" + alias + "\\b").matcher(sel).find(); k++) alias = "origen" + k;
            Stage n = new Stage();
            n.stmt = g.stmt; n.replace = g.replace;
            n.from = "(\n" + indent(sel, 4) + "\n) AS " + alias;
            n.items.add(Item.star("*"));
            n.starCols = new ArrayList<>(cols());
            stages.set(stages.size() - 1, n);
            return n;
        }

        Stage fresh() {
            Stage g = new Stage();
            g.from = id(table);
            g.items.add(Item.star("*"));
            g.starCols = new ArrayList<>(cols());
            stages.add(g);
            return g;
        }

        /** Etapa donde caben cambios dentro del SELECT; si la actual no admite, se envuelve. */
        Stage edit() {
            Stage g = cur();
            if (g.frozen || !g.union.isEmpty() || !g.groupBy.isEmpty() || !single && (g.hasJoin() || !g.qualify.isEmpty() || !g.orderBy.isEmpty())) g = wrap();
            return g;
        }

        /** Etapa para un paso que añade elementos, cláusulas o combina: en el mismo SELECT, o en una sentencia aparte con conexión. */
        Stage adder() { return single ? edit() : fresh(); }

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

        /** Etapa para un filtro: un WHERE no ve una función de ventana de su SELECT y va antes que QUALIFY, así que en esos casos va en otro SELECT. */
        Stage forFilter() {
            Stage g = edit();
            return g.windowed() || !g.qualify.isEmpty() ? wrap() : g;
        }

        void addWhere(Stage g, String cond) {
            g.where.add(cond); dirty(g);
        }

        /* ---- plegar sentencias CREATE OR REPLACE anteriores ---- */

        /** Mete las sentencias {@code CREATE OR REPLACE} de la cadena en el SELECT del primer {@code CREATE TABLE}. null si se pudo; si no, el motivo. */
        String foldLegacy() {
            Stage base = stages.get(0).copy();
            if (base.frozen) return "el SELECT principal no se puede editar";
            for (int k = 1; k < stages.size(); k++) {
                String why = foldOne(base, stages.get(k));
                if (why != null) return why;
            }
            base.dirty = true;
            stages.clear();
            stages.add(base);
            return null;
        }

        private String foldOne(Stage base, Stage st) {
            if (st.frozen) return "una de ellas no es un SELECT editable";
            if (!st.from.replace("\"", "").trim().equalsIgnoreCase(table)) return "una de ellas lee otra tabla o un JOIN";
            if (!st.union.isEmpty() || !st.groupBy.isEmpty()) return "una de ellas agrupa o anexa filas";
            if (!base.union.isEmpty() || !base.groupBy.isEmpty()) return "el SELECT principal agrupa o anexa filas";
            if (st.items.stream().anyMatch(i -> i.comment != null)) return "una de ellas lleva comentarios";
            boolean needsPlain = !st.where.isEmpty() || !st.qualify.isEmpty() || st.distinct;
            if (needsPlain && base.windowed()) return "el SELECT principal usa funciones de ventana";
            if (!st.where.isEmpty() && !base.qualify.isEmpty()) return "el SELECT principal ya quita duplicados";
            if (!st.qualify.isEmpty() && (!base.qualify.isEmpty() || !base.orderBy.isEmpty())) return "el orden de duplicados y ordenación no se puede conservar";
            if (!st.orderBy.isEmpty() && base.distinct) return "el SELECT principal usa DISTINCT";
            if (st.distinct && !base.orderBy.isEmpty()) return "el SELECT principal ya ordena";
            if (!st.qualify.isEmpty() && base.distinct) return "el SELECT principal usa DISTINCT";
            if (st.windowed() && (!base.qualify.isEmpty() || base.distinct)) return "una de ellas usa funciones de ventana sobre filas ya filtradas";
            long stars = st.items.stream().filter(i -> i.star).count();
            if (stars > 1 || st.items.stream().anyMatch(i -> i.star && !"*".equals(i.expr))) return "una de ellas usa alias de tabla";
            if (stars == 1 && !st.items.get(0).star) return "una de ellas coloca «*» tras otros campos";
            List<String> where = new ArrayList<>();
            for (String w : st.where) where.add(subst(w, base));
            String qualify = st.qualify.isEmpty() ? "" : subst(st.qualify, base);
            String order = st.orderBy.isEmpty() ? "" : subst(st.orderBy, base);
            List<Item> items = new ArrayList<>();
            for (Item i : st.items) {
                if (i.star) continue;
                items.add(new Item(subst(i.expr, base), i.name));
            }
            if (stars == 1) base.items.addAll(items);
            else { base.items = items; base.starCols = new ArrayList<>(); }
            base.where.addAll(where);
            if (!qualify.isEmpty()) base.qualify = qualify;
            if (!order.isEmpty()) base.orderBy = order + (base.orderBy.isEmpty() ? "" : ", " + base.orderBy);
            if (st.distinct) base.distinct = true;
            return null;
        }

        void step(String type, Map<String, Object> p) {
            switch (type) {
                case "rename": {
                    String col = str(p, "column"), to = str(p, "to");
                    if (col == null || to == null || to.isBlank()) throw new IllegalArgumentException("Falta la columna o el nombre nuevo.");
                    to = to.strip();
                    if (!to.equals(col) && cols().contains(to)) throw new IllegalArgumentException("Ya existe una columna llamada «" + to + "».");
                    Stage g = edit(); Item it = find(g, col); it.name = to; dirty(g);
                    known.set(known.indexOf(col), to);
                    return;
                }
                case "drop": case "keep": {
                    List<String> names = reqList(p, "columns", "al menos una columna");
                    Stage g = edit(); expand(g);
                    for (String n : names) find(g, n);
                    boolean drop = "drop".equals(type);
                    g.items.removeIf(i -> !i.star && i.comment == null && names.contains(i.name) == drop);
                    known.removeIf(c -> names.contains(c) == drop);
                    dirty(g);
                    return;
                }
                case "reorder": {
                    List<String> first = reqList(p, "columns", "las columnas a mover");
                    Stage g = edit(); expand(g);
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
                    Stage g = edit(); Item it = find(g, col);
                    it.expr = "CAST(" + it.expr + " AS " + sqlType + ")"; dirty(g);
                    return;
                }
                case "trim": { Stage g = edit(); wrap(g, list(p, "columns"), e -> "TRIM(" + e + ")"); return; }
                case "case": {
                    String mode = str(p, "mode") == null ? "upper" : str(p, "mode");
                    if ("title".equals(mode)) throw new Unsupported("«Cada palabra en mayúscula» no está disponible en el script: el motor SQL no tiene INITCAP. Usa mayúsculas o minúsculas.");
                    String fn = "lower".equals(mode) ? "LOWER" : "UPPER";
                    Stage g = edit(); wrap(g, list(p, "columns"), e -> fn + "(" + e + ")");
                    return;
                }
                case "replace": {
                    String find = str(p, "find"), with = str(p, "with") == null ? "" : str(p, "with"), mode = str(p, "mode") == null ? "exact" : str(p, "mode");
                    if (find == null) throw new IllegalArgumentException("Falta el texto a buscar.");
                    Stage g = edit();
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
                    Stage g = edit();
                    if (!"constant".equals(mode) && (!g.qualify.isEmpty() || !g.orderBy.isEmpty() || g.distinct)) g = wrap();
                    switch (mode) {
                        case "constant": {
                            String v = str(p, "value");
                            if (v == null) throw new IllegalArgumentException("Falta el valor con el que rellenar.");
                            wrap(g, columns, e -> "COALESCE(" + e + ", " + lit(v) + ")");
                            break;
                        }
                        case "previous": wrap(g, columns, e -> "COALESCE(" + e + ", LAST_VALUE(" + e + " IGNORE NULLS) OVER (ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW))"); break;
                        case "next": wrap(g, columns, e -> "COALESCE(" + e + ", FIRST_VALUE(" + e + " IGNORE NULLS) OVER (ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING))"); break;
                        case "mean": wrap(g, columns, e -> "COALESCE(" + e + ", AVG(" + e + ") OVER ())"); break;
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
                        Stage g = edit();
                        if (g.windowed() || !g.orderBy.isEmpty()) g = wrap();
                        g.distinct = true; dirty(g);
                    } else {
                        Stage g = adder();
                        if (single && (!g.qualify.isEmpty() || g.distinct)) g = wrap();
                        List<String> q = new ArrayList<>();
                        for (String c : columns) { if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "»."); q.add(ref(g, c)); }
                        // Con un orden anterior, «el primero» de cada grupo es el primero según ese orden.
                        g.qualify = "ROW_NUMBER() OVER (PARTITION BY " + String.join(", ", q) + (g.orderBy.isEmpty() ? "" : " ORDER BY " + g.orderBy) + ") = 1";
                        dirty(g);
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
                    Stage g = adder();
                    g.items.add(new Item(subst(ExprLang.nativeToSql(nat), g), name.strip()));
                    dirty(g);
                    known.add(name.strip());
                    return;
                }
                case "concat": {
                    List<String> columns = reqList(p, "columns", "las columnas a unir");
                    String name = str(p, "name"), sep = str(p, "separator") == null ? "" : str(p, "separator");
                    if (name == null || name.isBlank()) throw new IllegalArgumentException("Falta el nombre de la columna nueva.");
                    if (cols().contains(name.strip())) throw new IllegalArgumentException("Ya existe una columna llamada «" + name.strip() + "».");
                    for (String c : columns) if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "».");
                    Stage g = adder();
                    List<String> q = new ArrayList<>();
                    for (String c : columns) q.add(ref(g, c));
                    g.items.add(new Item("CONCAT_WS(" + lit(sep) + ", " + String.join(", ", q) + ")", name.strip()));
                    dirty(g);
                    known.add(name.strip());
                    return;
                }
                case "split": {
                    String col = str(p, "column"), delim = str(p, "delimiter");
                    List<String> names = reqList(p, "names", "los nombres de las columnas nuevas");
                    if (col == null || !cols().contains(col)) throw new IllegalArgumentException("No existe la columna «" + col + "».");
                    if (delim == null || delim.isEmpty()) throw new IllegalArgumentException("Falta el delimitador.");
                    for (String n : names) if (!n.equals(col) && cols().contains(n)) throw new IllegalArgumentException("Ya existe una columna llamada «" + n + "».");
                    Stage g = adder(); expand(g);
                    String src = ref(g, col);
                    int at = -1;
                    for (int i = 0; i < g.items.size(); i++) if (col.equals(g.items.get(i).name)) at = i;
                    g.items.remove(at);
                    List<Item> add = new ArrayList<>();
                    for (int k = 0; k < names.size(); k++) add.add(new Item("NULLIF(TRIM(SPLIT_PART(" + src + ", " + lit(delim) + ", " + (k + 1) + ")), '')", names.get(k)));
                    g.items.addAll(at, add);
                    dirty(g);
                    int ki = known.indexOf(col); known.remove(ki); known.addAll(ki, names);
                    return;
                }
                case "date_parts": {
                    String col = str(p, "column");
                    List<String> parts = reqList(p, "parts", "las partes de la fecha");
                    if (col == null || !cols().contains(col)) throw new IllegalArgumentException("No existe la columna «" + col + "».");
                    String prefix = str(p, "prefix") == null ? col + "_" : str(p, "prefix");
                    Stage g = adder();
                    String d = "CAST(" + ref(g, col) + " AS DATE)";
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
                    dirty(g);
                    return;
                }
                case "sort": {
                    if (!(p.get("keys") instanceof List<?> l) || l.isEmpty()) throw new IllegalArgumentException("Elige al menos una columna para ordenar.");
                    Stage g = adder();
                    if (single && g.distinct) g = wrap();
                    List<String> ks = new ArrayList<>();
                    for (Object o : l) {
                        if (!(o instanceof Map<?, ?> m)) throw new IllegalArgumentException("Clave de orden inválida.");
                        String c = String.valueOf(m.get("column"));
                        if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "».");
                        ks.add(ref(g, c) + (Boolean.TRUE.equals(m.get("desc")) || "true".equals(String.valueOf(m.get("desc"))) ? " DESC" : " ASC"));
                    }
                    // Un orden anterior queda como desempate (la ordenación es estable).
                    g.orderBy = String.join(", ", ks) + (g.orderBy.isEmpty() ? "" : ", " + g.orderBy);
                    dirty(g);
                    return;
                }
                case "group": {
                    List<String> by = list(p, "by");
                    if (!(p.get("aggs") instanceof List<?> l) || l.isEmpty()) throw new IllegalArgumentException("Añade al menos una agregación.");
                    for (String c : by) if (!cols().contains(c)) throw new IllegalArgumentException("No existe la columna «" + c + "».");
                    Stage g = cur();
                    if (single) {
                        boolean simple = !g.frozen && g.union.isEmpty() && g.groupBy.isEmpty() && !g.distinct && g.qualify.isEmpty() && g.orderBy.isEmpty() && !g.windowed();
                        if (!simple) g = wrap();
                    } else g = fresh();
                    List<Item> items = new ArrayList<>();
                    List<String> out = new ArrayList<>(by), grp = new ArrayList<>();
                    for (String c : by) { items.add(new Item(ref(g, c), c)); grp.add(ref(g, c)); }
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
                        String e = "count_distinct".equals(fn) ? "COUNT(DISTINCT " + ref(g, col) + ")" : call + "(" + (star ? "*" : ref(g, col)) + ")";
                        String as = a.get("as") == null || String.valueOf(a.get("as")).isBlank() ? fn + (star ? "" : "_" + col) : String.valueOf(a.get("as")).strip();
                        if (out.contains(as)) throw new IllegalArgumentException("El nombre de salida «" + as + "» está repetido.");
                        out.add(as);
                        items.add(new Item(e, as));
                    }
                    g.items = items;
                    g.starCols = new ArrayList<>();
                    g.groupBy = by.isEmpty() ? "" : String.join(", ", grp);
                    dirty(g);
                    known = out;
                    return;
                }
                case "pivot": {
                    String col = str(p, "column"), vcol = str(p, "values_column"), fn = str(p, "fn") == null ? "sum" : str(p, "fn");
                    if (col == null || vcol == null || !cols().contains(col) || !cols().contains(vcol)) throw new IllegalArgumentException("Elige la columna a dinamizar y la de valores.");
                    String agg = switch (fn) { case "sum" -> "SUM"; case "avg" -> "AVG"; case "min" -> "MIN"; case "max" -> "MAX"; case "count" -> "COUNT"; case "count_distinct" -> "COUNT"; default -> throw new IllegalArgumentException("Función inválida: «" + fn + "»."); };
                    List<String> others = new ArrayList<>();
                    for (String c : cols()) if (!c.equals(col) && !c.equals(vcol)) others.add(id(c));
                    String tail = " ON " + id(col) + " USING " + agg + "(" + ("count_distinct".equals(fn) ? "DISTINCT " : "") + id(vcol) + ")"
                            + (others.isEmpty() ? "" : " GROUP BY " + String.join(", ", others));
                    reshape("PIVOT", tail, "dinamizada");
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
                    reshape("UNPIVOT", " ON " + String.join(", ", q) + " INTO NAME " + id(nameCol) + " VALUE " + id(valueCol), "anulada");
                    keep.add(nameCol); keep.add(valueCol);
                    known = keep;
                    cur().starCols = new ArrayList<>(keep);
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
                    if (!single) { mergeChained(with, lk, rk, join, kind, rc, take, newNames); return; }
                    Stage g = cur();
                    boolean fits = !g.frozen && g.union.isEmpty() && g.groupBy.isEmpty() && g.qualify.isEmpty() && !g.distinct && !g.windowed()
                            && (g.where.isEmpty() || !Set.of("right", "full").contains(kind));
                    if (!fits) g = wrap();
                    expand(g);
                    String al = "m";
                    for (int k = 1; ; k++) if (!Pattern.compile("(?i)(?<![\\p{L}\\w])m" + k + "(?![\\p{L}\\w])").matcher(g.from).find()) { al = "m" + k; break; }
                    // La otra tabla entra como subconsulta con solo lo necesario y nombres propios: ninguna columna se vuelve ambigua.
                    List<String> sel = new ArrayList<>(), on = new ArrayList<>();
                    for (int k = 0; k < rk.size(); k++) {
                        sel.add(id(rk.get(k)) + " AS " + id("__clave" + (k + 1)));
                        on.add(ref(g, lk.get(k)) + " = " + al + "." + id("__clave" + (k + 1)));
                    }
                    // Un nombre que el SELECT ya usa sin calificar (p. ej. una columna de origen renombrada) se trae con otro nombre interno.
                    String before = selectText(g);
                    for (int k = 0; k < take.size(); k++) {
                        String src = rc.get(take.get(k)), inner = newNames.get(k);
                        if (mentions(before, inner) || inner.startsWith("__clave")) inner = "__" + inner;
                        sel.add(id(src) + (src.equals(inner) ? "" : " AS " + id(inner)));
                        g.items.add(new Item(al + "." + id(inner), newNames.get(k)));
                    }
                    g.from = g.from + "\n" + join + " (\n    SELECT " + String.join(", ", sel) + "\n    FROM " + id(with) + "\n) AS " + al + " ON " + String.join(" AND ", on);
                    if ("anti".equals(kind)) g.where.add(al + "." + id("__clave1") + " IS NULL");
                    dirty(g);
                    known.addAll(newNames);
                    return;
                }
                case "map": {
                    // «Mapear valores» (ApplyMap de Qlik): LEFT JOIN a una fila por clave dentro del mismo SELECT; nunca multiplica filas.
                    String col = str(p, "column"), with = env.tableName(str(p, "with_table")), key = str(p, "key"), val = str(p, "value");
                    boolean replace = Boolean.TRUE.equals(p.get("replace")) || "true".equals(String.valueOf(p.get("replace")));
                    String as = replace ? col : str(p, "as");
                    if (col == null || !cols().contains(col)) throw new IllegalArgumentException("No existe la columna «" + col + "».");
                    List<String> rc = env.columnsOf(with);
                    if (key == null || val == null || !rc.contains(key) || !rc.contains(val))
                        throw new IllegalArgumentException("La tabla «" + with + "» no tiene la columna clave o la de valor elegidas.");
                    if (as == null || as.isBlank()) throw new IllegalArgumentException("Falta el nombre de la columna nueva.");
                    as = as.strip();
                    if (!replace && cols().contains(as)) throw new IllegalArgumentException("Ya existe una columna llamada «" + as + "».");
                    if (!single) throw new Unsupported("«Mapear valores» en una tabla de conexión no se puede escribir en el script: su SELECT va entero al origen.");
                    Stage g = cur();
                    boolean fits = !g.frozen && g.union.isEmpty() && g.groupBy.isEmpty() && g.qualify.isEmpty() && !g.distinct && !g.windowed();
                    if (!fits) g = wrap();
                    String al = "m";
                    for (int k = 1; ; k++) if (!Pattern.compile("(?i)(?<![\\p{L}\\w])m" + k + "(?![\\p{L}\\w])").matcher(g.from).find()) { al = "m" + k; break; }
                    MappingSql.Result m = MappingSql.translate(ref(g, col), with, key, val, str(p, "default"), as, al);
                    if (replace) find(g, col).expr = m.expression();
                    else { expand(g); g.items.add(new Item(m.expression(), as)); known.add(as); }
                    g.from = g.from + "\n" + m.join();
                    dirty(g);
                    return;
                }
                case "append": {
                    String with = env.tableName(str(p, "with_table"));
                    List<String> rc = env.columnsOf(with);
                    if (single) {
                        Stage g = cur();
                        if (g.frozen || !g.orderBy.isEmpty()) g = wrap();
                        g.union = (g.union.isEmpty() ? "" : g.union + "\n") + "UNION ALL BY NAME\nSELECT * FROM " + id(with);
                        dirty(g);
                    } else {
                        Stage g = new Stage();
                        g.frozen = true;
                        g.raw = "SELECT * FROM " + id(table) + "\nUNION ALL BY NAME\nSELECT * FROM " + id(with);
                        stages.add(g);
                    }
                    for (String c : rc) if (!cols().contains(c)) known.add(c);
                    return;
                }
                default: throw new Unsupported("El paso «" + type + "» no se puede escribir en el script.");
            }
        }

        /** Dinamizar / anular dinamización: el SELECT actual pasa a ser el origen de la sentencia PIVOT / UNPIVOT del mismo bloque. */
        private void reshape(String kw, String tail, String alias) {
            if (!single) {
                Stage g = new Stage();
                g.frozen = true;
                g.raw = kw + " " + id(table) + tail;
                stages.add(g);
                return;
            }
            Stage g = cur();
            String sel = selectText(g);
            Stage n = new Stage();
            n.stmt = g.stmt; n.replace = g.replace;
            n.from = "(\n    " + kw + " (\n" + indent(sel, 8) + "\n    )" + tail + "\n) AS " + alias;
            n.items.add(Item.star("*"));
            stages.set(stages.size() - 1, n);
        }

        /** Combinar con conexión: sentencia aparte {@code CREATE OR REPLACE … LEFT JOIN}, como antes. */
        private void mergeChained(String with, List<String> lk, List<String> rk, String join, String kind, List<String> rc, List<Integer> take, List<String> newNames) {
            Stage g = fresh();
            g.items.clear();
            g.items.add(Item.star("l.*"));
            for (int k = 0; k < take.size(); k++) g.items.add(new Item("r." + id(rc.get(take.get(k))), newNames.get(k)));
            List<String> on = new ArrayList<>();
            for (int k = 0; k < lk.size(); k++) on.add("l." + id(lk.get(k)) + " = r." + id(rk.get(k)));
            g.from = id(table) + " AS l " + join + " " + id(with) + " AS r ON " + String.join(" AND ", on);
            if ("anti".equals(kind)) g.where.add("r." + id(rk.get(0)) + " IS NULL");
            known.addAll(newNames);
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

    private static final Pattern TAB_LINE = Pattern.compile("(?m)^[ \\t]*--[ \\t]*#pesta[ñn]a[ \\t]*(.*?)[ \\t]*$");
    /** ¿Hay en el script una pestaña con ese nombre (sin distinguir mayúsculas)? */
    public static boolean hasTab(String script, String tab) {
        Matcher m = TAB_LINE.matcher(script.replace("\r\n", "\n"));
        while (m.find()) if (m.group(1).equalsIgnoreCase(tab)) return true;
        return false;
    }
    /** Quita la pestaña (de su línea {@code -- #pestaña} a la siguiente pestaña o al final); el resto no cambia. */
    public static String removeTab(String script, String tab) {
        boolean crlf = script.contains("\r\n");
        String s = script.replace("\r\n", "\n");
        Matcher m = TAB_LINE.matcher(s);
        int a = -1, b = s.length();
        while (m.find()) {
            if (a >= 0) { b = m.start(); break; }
            if (m.group(1).equalsIgnoreCase(tab)) a = m.start();
        }
        if (a < 0) return script;
        String out = (s.substring(0, a).stripTrailing() + "\n\n" + s.substring(b)).strip() + "\n";
        return crlf ? out.replace("\n", "\r\n") : out;
    }
    /* ---- tablas enteras: duplicar, referenciar, renombrar, eliminar (menú «⋮» de la tabla) ---- */

    /** Texto del bloque de la tabla: su {@code CREATE TABLE} y los {@code CREATE OR REPLACE} que lo siguen; null si no tiene. */
    public static String blockText(String script, String table) {
        String s = script.replace("\r\n", "\n");
        List<ScriptSql.Stmt> ch = chain(s, table);
        if (ch.isEmpty()) return null;
        return s.substring(ch.get(0).start(), ch.get(ch.size() - 1).end()).strip();
    }

    /**
     * Inserta la sentencia justo después del bloque de la tabla: misma pestaña y mismo contexto de conexión que la
     * original. El resto del script no cambia.
     */
    public static String insertAfter(String script, String table, String stmt) {
        boolean crlf = script.contains("\r\n");
        String s = script.replace("\r\n", "\n");
        List<ScriptSql.Stmt> ch = chain(s, table);
        if (ch.isEmpty()) throw new IllegalArgumentException("La tabla «" + table + "» no tiene un bloque CREATE TABLE en el script.");
        int b = ch.get(ch.size() - 1).end();
        String before = s.substring(0, b).stripTrailing(), after = s.substring(b).replaceFirst("^\\s*\\n", "");
        String out = before + "\n\n" + stmt.strip() + "\n" + (after.isBlank() ? "" : "\n" + after);
        return crlf ? out.replace("\n", "\r\n") : out;
    }

    private static final Pattern TABLE_KW = Pattern.compile("(?i)\\b(?:FROM|JOIN|TABLE)\\s+$");

    /**
     * Referencias a la tabla en el SQL, fuera de cadenas y comentarios: {@code FROM t}, {@code JOIN t},
     * {@code CREATE [OR REPLACE] TABLE t} y el calificador {@code t.columna}. Devuelve los rangos [inicio, fin).
     */
    private static List<int[]> tableRefs(String sql, String table) {
        List<int[]> out = new ArrayList<>();
        int n = sql.length(), i = 0;
        while (i < n) {
            char c = sql.charAt(i);
            if (c == '\'') {
                int j = i + 1;
                while (j < n) { if (sql.charAt(j) == '\'') { if (j + 1 < n && sql.charAt(j + 1) == '\'') { j += 2; continue; } break; } j++; }
                i = j + 1; continue;
            }
            if (c == '-' && i + 1 < n && sql.charAt(i + 1) == '-') { int e = sql.indexOf('\n', i); i = e < 0 ? n : e; continue; }
            String name; int a = i, b;
            if (c == '"') {
                StringBuilder sb = new StringBuilder();
                int j = i + 1;
                while (j < n) { char d = sql.charAt(j); if (d == '"') { if (j + 1 < n && sql.charAt(j + 1) == '"') { sb.append('"'); j += 2; continue; } break; } sb.append(d); j++; }
                name = sb.toString(); b = Math.min(n, j + 1);
            } else if (c == '[') {
                int j = sql.indexOf(']', i);
                if (j < 0) { i++; continue; }
                name = sql.substring(i + 1, j); b = j + 1;
            } else if (Character.isLetter(c) || c == '_') {
                int j = i;
                while (j < n && (Character.isLetterOrDigit(sql.charAt(j)) || sql.charAt(j) == '_')) j++;
                name = sql.substring(i, j); b = j;
            } else { i++; continue; }
            if (name.equalsIgnoreCase(table.strip())) {
                boolean prevDot = a > 0 && sql.charAt(a - 1) == '.', nextDot = b < n && sql.charAt(b) == '.';
                if (!prevDot && (nextDot || TABLE_KW.matcher(sql.substring(Math.max(0, a - 40), a)).find())) out.add(new int[] {a, b});
            }
            i = b;
        }
        return out;
    }

    private static Pattern fileRef(String table) {
        return Pattern.compile("(?i)('lib://DataFiles/)" + Pattern.quote(table.replace("'", "''")) + "(\\.csv')");
    }

    /**
     * Cambia las referencias a la tabla {@code from} por {@code to} (nombre del CREATE, FROM, JOIN, calificadores) y, con
     * {@code files}, también su archivo {@code read_file('lib://DataFiles/<from>.csv')}.
     */
    public static String renameRefs(String sql, String from, String to, boolean files) {
        StringBuilder b = new StringBuilder(sql);
        List<int[]> refs = tableRefs(sql, from);
        for (int k = refs.size() - 1; k >= 0; k--) b.replace(refs.get(k)[0], refs.get(k)[1], id(to));
        String out = b.toString();
        if (files) out = fileRef(from).matcher(out).replaceAll("$1" + Matcher.quoteReplacement(to.replace("'", "''")) + "$2");
        return out;
    }

    /** Renombra la tabla en todo el script: su bloque, las sentencias que la leen y su archivo de DataFiles. */
    public static String renameTable(String script, String from, String to) {
        boolean crlf = script.contains("\r\n");
        String out = renameRefs(script.replace("\r\n", "\n"), from, to, true);
        return crlf ? out.replace("\n", "\r\n") : out;
    }

    /** Tablas cuyas sentencias leen la tabla (FROM, JOIN, UNION o su archivo de DataFiles), sin contar las suyas. */
    public static List<String> dependents(String script, String table) {
        java.util.LinkedHashSet<String> out = new java.util.LinkedHashSet<>();
        for (ScriptSql.Stmt st : ScriptSql.statements(script)) {
            if (st.name().equalsIgnoreCase(table)) continue;
            if (!tableRefs(st.select(), table).isEmpty() || fileRef(table).matcher(st.select()).find()) out.add(st.name());
        }
        return new ArrayList<>(out);
    }

    /**
     * Copia del bloque de la tabla con otro nombre (Duplicar de Power Query): mismo origen y mismos pasos. Si el primer
     * SELECT lee el archivo directamente, va como subconsulta para que el motor SQL lea el archivo original (y no los datos
     * ya transformados de la tabla de origen).
     */
    public static String copyBlock(String script, String table, String to) {
        String b = blockText(script, table);
        if (b == null) throw new IllegalArgumentException("La tabla «" + table + "» no tiene un bloque CREATE TABLE en el script.");
        String r = renameRefs(b, table, to, false);
        List<ScriptSql.Stmt> st = ScriptSql.statements(r);
        if (!st.isEmpty() && "file".equals(st.get(0).from()) && !st.get(0).advanced()) {
            ScriptSql.Stmt f = st.get(0);
            int at = r.indexOf(f.select(), f.start());
            if (at >= 0) r = r.substring(0, at) + "SELECT *\nFROM (\n" + indent(f.select(), 4) + "\n) AS origen" + r.substring(at + f.select().length());
        }
        return r;
    }

    /** {@code CREATE TABLE <to> AS SELECT <columnas> FROM <table>;} (Referenciar de Power Query). */
    public static String referenceBlock(String table, String to, List<String> columns) {
        List<String> cols = new ArrayList<>();
        for (String c : columns) cols.add(id(c));
        return "CREATE TABLE " + id(to) + " AS\nSELECT\n    " + String.join(",\n    ", cols) + "\nFROM " + id(table) + ";";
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
