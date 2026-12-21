package io.datasense.engine.connect;

import io.datasense.engine.ExprLang;
import io.datasense.engine.Expressions;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Script de carga en <b>SQL</b>. Convierte entre el script SQL que ve y edita la persona y el formato interno que ya
 * entiende la extracción ({@code DataTransform.parseBlock}); así la carga se comporta igual que antes.
 *
 * <pre>
 *   -- #pestaña Principal
 *   USE CONNECTION 'Postgres ventas';
 *
 *   CREATE TABLE ventas AS
 *   SELECT DISTINCT
 *       cliente,
 *       CAST(valor AS DOUBLE) AS valor,
 *       -- comentario,                      ← columna que NO se carga
 *       CASE WHEN valor > 100 THEN 'Alta' ELSE 'Baja' END AS rango
 *   FROM (
 *       SELECT * FROM public.ventas         ← consulta que se envía a la conexión, en su propio SQL
 *   ) AS origen
 *   WHERE cliente IS NOT NULL;
 *
 *   CREATE TABLE archivo AS
 *   SELECT * FROM read_file('lib://S3 datos/carpeta/archivo.csv');
 * </pre>
 */
public final class ScriptSql {

    private ScriptSql() {}

    // Un script es SQL si tiene un CREATE TABLE o una pestaña marcada «-- #pestaña X» (la marca de pestañas del SQL).
    private static final Pattern IS_SQL = Pattern.compile("(?im)^\\s*(?:CREATE\\s+(?:OR\\s+REPLACE\\s+)?TABLE\\b|--\\s*#pesta[ñn]a\\b)");

    /** ¿El script está en SQL? */
    public static boolean isSql(String script) { return script != null && IS_SQL.matcher(script).find(); }

    /**
     * Una pestaña de un script SQL está escrita en la sintaxis Qlik (LOAD, RESIDENT, LET, DROP TABLE, etiquetas…). El script
     * se puede guardar (es un borrador), pero no se puede ejecutar ni interpretar: hay que convertir esa pestaña a SQL.
     */
    public static final class QlikSyntaxException extends IllegalArgumentException {
        public QlikSyntaxException(String message) { super(message); }
    }

    /** Sentencia en la sintaxis Qlik: palabra clave propia de Qlik, SELECT suelto (sin CREATE TABLE) o etiqueta «Nombre:». */
    private static final Pattern QLIK_STMT = Pattern.compile(
            "(?is)^(?:(?:LOAD|SQL|LIB\\s+CONNECT|LET|DROP|NoConcatenate|Concatenate|STORE|RENAME|QUALIFY|UNQUALIFY|SELECT)\\b.*"
            + "|(?:\\[[^\\]]+\\]|[\\p{L}_][\\p{L}\\w.]*)\\s*:(?!:).*)$");

    // comentario dentro de la lista de columnas (uso privado de Unicode: trim() no los quita, a diferencia de \u0001)
    private static final char C1 = '\uE000', C2 = '\uE001';

    /* ================================ formato interno → SQL ================================ */

    public static String toSql(String script) { return toSql(script, null); }

    private static final Pattern LET_LINE = Pattern.compile("(?i)^(LET|SET)\\s+([\\p{L}_]\\w*)\\s*=\\s*(.*?);?\\s*$");
    private static final Pattern PEEK = Pattern.compile("(?i)^Peek\\(\\s*'([^']+)'\\s*(?:,\\s*(-?\\d+)\\s*)?(?:,\\s*'([^']+)'\\s*)?\\)$");
    private static final Pattern VAR = Pattern.compile("\\$\\(\\s*([\\p{L}_]\\w*)\\s*\\)");
    private static final Pattern DROP_LINE = Pattern.compile("(?i)^DROP\\s+TABLES?\\s+(.+?);?\\s*$");

    /**
     * Qlik → SQL. {@code connExists}: dice si una conexión con ese nombre existe en PROTHEO (null = no se comprueba); si no
     * existe, el {@code USE CONNECTION} queda con un comentario {@code -- REVISAR:}. Lo que no tiene equivalente (variables
     * LET, DROP TABLE, RESIDENT, tablas derivadas) se convierte lo más fiel posible y se marca con {@code -- REVISAR:}.
     */
    public static String toSql(String script, Predicate<String> connExists) {
        if (script == null || script.isBlank() || isSql(script)) return script;
        String[] lines = script.split("\\r?\\n", -1);
        // Variables que el script define con LET / SET: nombre → equivalente en SQL (si se conoce).
        Map<String, String> defs = new LinkedHashMap<>();
        for (String l : lines) {
            Matcher lm = LET_LINE.matcher(l.trim());
            if (lm.matches()) defs.put(lm.group(2), varSuggestion(lm.group(3)));
        }
        Map<String, MapDef> maps = new LinkedHashMap<>();
        StringBuilder out = new StringBuilder();
        Pattern head = Pattern.compile("^\\s*(?:\\[([^\\]]+)\\]|([\\p{L}_][\\p{L}\\w.]*))\\s*:\\s*$");
        Pattern select = Pattern.compile("(?i)^SELECT\\b.*");
        for (int i = 0; i < lines.length; i++) {
            String line = lines[i], t = line.trim();
            Matcher hm = head.matcher(line);
            if (hm.matches()) {
                String name = hm.group(1) != null ? hm.group(1) : hm.group(2);
                List<String> block = new ArrayList<>();
                int j = i + 1;
                boolean loadDone = false;
                for (; j < lines.length; j++) {
                    String l = lines[j], lt = l.trim();
                    if (!loadDone) {
                        if (lt.equalsIgnoreCase("NoConcatenate")) continue;   // CREATE TABLE nunca concatena
                        block.add(l);
                        if (!lt.startsWith("//") && endsStatement(lt)) loadDone = true;
                        continue;
                    }
                    if (lt.isEmpty()) continue;
                    // carga previa («preceding LOAD»): el SELECT que sigue al LOAD, con o sin la palabra SQL
                    if (lt.toUpperCase(Locale.ROOT).startsWith("SQL ") || select.matcher(lt).matches()) {
                        block.add(l);
                        while (!endsStatement(lines[j].trim()) && j + 1 < lines.length) { j++; block.add(lines[j]); }
                        j++;
                    }
                    break;
                }
                out.append(blockToSql(name, block, defs, maps)).append('\n');
                i = j - 1;
                continue;
            }
            if (t.startsWith("///$tab")) { out.append("-- #pestaña ").append(t.substring(7).trim()).append('\n'); continue; }
            Matcher lc = Pattern.compile("(?i)^LIB\\s+CONNECT\\s+TO\\s+('(?:[^']|'')*')\\s*;?$").matcher(t);
            if (lc.matches()) {
                String q = lc.group(1), nm = q.substring(1, q.length() - 1).replace("''", "'");
                if (connExists != null && !connExists.test(nm))
                    out.append("-- REVISAR: la conexión «").append(nm).append("» no existe en PROTHEO con ese nombre; créala en Conexiones o cambia el nombre aquí.\n");
                out.append("USE CONNECTION ").append(q).append(";\n");
                continue;
            }
            Matcher let = LET_LINE.matcher(t);
            if (let.matches() && let.group(1).equalsIgnoreCase("LET")) {
                String sug = defs.get(let.group(2));
                out.append("-- REVISAR: ").append(t.endsWith(";") ? t : t + ";")
                   .append("  (variable de Qlik: el SQL no tiene variables")
                   .append(sug != null ? "; equivale a " + sug : "; usa una subconsulta o un valor fijo").append(")\n");
                continue;
            }
            Matcher drop = DROP_LINE.matcher(t);
            if (drop.matches()) {
                out.append("-- REVISAR: DROP TABLE ").append(drop.group(1))
                   .append(";  (Qlik quita la tabla temporal de la memoria; en SQL no hace falta. Si no debe quedar en el modelo, quita su CREATE TABLE)\n");
                continue;
            }
            if (t.startsWith("//")) { out.append(line.replaceFirst("//", "--")).append('\n'); continue; }
            out.append(line).append('\n');
        }
        return out.toString().replaceAll("\\n{3,}", "\n\n").replaceAll("\\n+$", "\n");
    }

    /** Equivalente en SQL del valor de una variable Qlik: Peek('campo', fila, 'tabla') → subconsulta; un texto o número → el literal. */
    private static String varSuggestion(String value) {
        String v = value.trim();
        Matcher pm = PEEK.matcher(v);
        if (pm.matches() && pm.group(3) != null) {
            int row = pm.group(2) == null ? 0 : Integer.parseInt(pm.group(2));
            return "(SELECT " + pm.group(1) + " FROM " + pm.group(3) + " LIMIT 1" + (row > 0 ? " OFFSET " + row : "") + ")";
        }
        if (v.matches("'[^']*'|-?[\\d.]+")) return v;
        return null;
    }

    /** Sustituye {@code $(variable)} por el nombre de la variable (SQL no tiene variables) y anota las usadas. */
    private static String vars(String expr, Set<String> used) {
        Matcher m = VAR.matcher(expr);
        StringBuilder sb = new StringBuilder();
        while (m.find()) { used.add(m.group(1)); m.appendReplacement(sb, Matcher.quoteReplacement(m.group(1))); }
        m.appendTail(sb);
        return sb.toString();
    }

    private static boolean endsStatement(String t) {
        boolean q = false;
        for (int k = 0; k < t.length(); k++) {
            char c = t.charAt(k);
            if (c == '\'') q = !q;
            // «//» es comentario solo al inicio o tras un espacio: el de «[lib://…]» es parte de la ruta.
            if (!q && c == '/' && k + 1 < t.length() && t.charAt(k + 1) == '/' && (k == 0 || Character.isWhitespace(t.charAt(k - 1)))) return t.substring(0, k).trim().endsWith(";");
        }
        return t.endsWith(";");
    }

    /** Un bloque [Tabla]: LOAD … (FROM [lib://…] | ; SQL …;) → CREATE TABLE … AS SELECT …. */
    private static String blockToSql(String name, List<String> block, Map<String, String> defs, Map<String, MapDef> maps) {
        List<String> notes = new ArrayList<>();
        Set<String> used = new LinkedHashSet<>();
        String body;
        try { body = blockToSql(name, block, notes, used, maps); }
        catch (RuntimeException e) {
            return "-- REVISAR: no se pudo convertir el bloque «" + name + "» (" + e.getMessage() + "). Queda comentado tal como estaba:\n"
                    + commentAll("[" + name + "]:\n" + String.join("\n", block));
        }
        StringBuilder pre = new StringBuilder();
        for (String v : used) {
            String sug = defs.get(v);
            pre.append("-- REVISAR: la variable de Qlik $(").append(v).append(") quedó como el nombre «").append(v).append("»; ")
               .append(defs.containsKey(v)
                       ? "se define en el script" + (sug != null ? " y equivale a " + sug : "") + ": sustitúyela por su valor."
                       : "no está definida en este script: define su valor o sustitúyela por un literal.")
               .append('\n');
        }
        for (String n : notes) pre.append("-- REVISAR: ").append(n).append('\n');
        return pre + body;
    }

    private static String blockToSql(String name, List<String> block, List<String> notes, Set<String> used, Map<String, MapDef> maps) {
        StringBuilder text = new StringBuilder();
        String sql = null;
        for (String l : block) {
            String t = l.trim();
            boolean afterLoad = sql == null && text.toString().trim().endsWith(";");
            if (sql == null && afterLoad && (t.toUpperCase(Locale.ROOT).startsWith("SQL ") || t.matches("(?is)^SELECT\\b.*"))) {
                sql = t.toUpperCase(Locale.ROOT).startsWith("SQL ") ? t.substring(4).trim() : t;
                continue;
            }
            if (t.toUpperCase(Locale.ROOT).startsWith("SQL ")) { sql = (sql == null ? "" : sql + "\n") + t.substring(4).trim(); continue; }
            if (sql != null) { sql += "\n" + t; continue; }
            if (t.startsWith("//") && !t.startsWith("///")) {
                String c = t.substring(2).trim();
                if (c.endsWith(";")) c = c.substring(0, c.length() - 1) + ",";     // «// [x];» era el último campo
                text.append(C1).append(c).append(C2).append(",\n");
                continue;
            }
            text.append(l).append('\n');
        }
        String body = text.toString().trim();
        if (body.endsWith(";")) body = body.substring(0, body.length() - 1).trim();
        if (sql != null) sql = sql.trim().replaceAll(";\\s*$", "");
        Matcher lm = Pattern.compile("(?is)^(MAPPING\\s+)?LOAD\\s+(DISTINCT\\s+)?").matcher(body);
        if (!lm.find()) throw new IllegalArgumentException("no empieza con LOAD");
        boolean mapping = lm.group(1) != null;
        boolean distinct = lm.group(2) != null;
        String rest = body.substring(lm.end());
        if (topWord(rest, "GROUP BY") >= 0 || topWord(rest, "ORDER BY") >= 0)
            throw new IllegalArgumentException("GROUP BY y ORDER BY no tienen conversión automática");
        int fromAt = topWord(rest, "FROM"), whereAt = topWord(rest, "WHERE"), resAt = topWord(rest, "RESIDENT");
        int itemsEnd = minPos(minPos(fromAt, resAt, rest.length()), whereAt, rest.length());
        String items = vars(rest.substring(0, itemsEnd).trim(), used);
        String from = null, where = null, resident = null;
        if (fromAt >= 0) {
            String f = rest.substring(fromAt + 4, whereAt > fromAt ? whereAt : rest.length()).trim();
            // lib://… (archivos, S3) y capsule://… (tabla alimentada por una cápsula) se leen con read_file.
            Matcher fm = Pattern.compile("(?s)^\\[((?:lib|capsule)://[^\\]]+)\\].*").matcher(f);
            from = fm.matches() ? "read_file('" + fm.group(1).replace("'", "''") + "')" : f;
        } else if (resAt >= 0) {
            resident = unquote(rest.substring(resAt + 8, whereAt > resAt ? whereAt : rest.length()).trim());
            notes.add("«" + name + "» lee la tabla «" + resident + "» que ya está en memoria (RESIDENT en Qlik). Queda como FROM "
                    + ExprLang.sqlIdent(resident) + ": el motor todavía no recalcula tablas derivadas de otras tablas del script.");
        }
        if (whereAt >= 0) where = vars(rest.substring(whereAt + 5).trim(), used);
        if (mapping) return mappingToSql(name, items, from, sql, resident, where, maps);
        ApplyCtx ax = new ApplyCtx(maps);
        String whereSql = where == null || where.isBlank() ? null : exprToSql(where, ax);
        StringBuilder sb = new StringBuilder("CREATE TABLE ").append(ExprLang.sqlIdent(name)).append(" AS\nSELECT").append(distinct ? " DISTINCT" : "");
        if (items.equals("*")) sb.append(" *\n");
        else {
            sb.append('\n');
            List<String> parts = splitTop(items);
            for (int k = 0; k < parts.size(); k++) {
                String it = parts.get(k).trim();
                if (it.isEmpty()) continue;
                boolean last = k == parts.size() - 1 || allComments(parts.subList(k + 1, parts.size()));
                if (it.charAt(0) == C1) {
                    String c = it.substring(1, it.indexOf(C2)).trim();
                    String cc = c.endsWith(",") ? c.substring(0, c.length() - 1).trim() : c;
                    String conv;
                    try { conv = itemToSql(cc); } catch (RuntimeException e) { conv = cc; }
                    sb.append("    -- ").append(conv).append(",\n");
                    continue;
                }
                sb.append("    ").append(itemToSql(it, ax)).append(last ? "\n" : ",\n");
            }
        }
        if (sql != null) sb.append("FROM (\n    ").append(sql.replace("\n", "\n    ")).append("\n) AS origen\n");
        else if (from != null) sb.append("FROM ").append(from).append('\n');
        else if (resident != null) sb.append("FROM ").append(ExprLang.sqlIdent(resident)).append('\n');
        else sb.append("FROM connection_source()   -- los datos los entrega la conexión\n");
        for (String j : ax.joins) sb.append(j).append('\n');
        if (whereSql != null) sb.append("WHERE ").append(whereSql).append('\n');
        return sb.toString().replaceAll("\\n$", "") + ";\n";
    }

    private static boolean allComments(List<String> parts) {
        for (String p : parts) { String t = p.trim(); if (!t.isEmpty() && t.charAt(0) != C1) return false; }
        return true;
    }

    private static String commentAll(String s) { return "-- " + s.replace("\n", "\n-- ") + "\n"; }

    private static String itemToSql(String it) { return itemToSql(it, null); }

    private static String itemToSql(String it, ApplyCtx ax) {
        int as = lastTopAs(it);
        if (as < 0) return exprToSql(it, ax);
        String expr = it.substring(0, as).trim(), alias = it.substring(as + 4).trim();
        if (alias.startsWith("[") && alias.endsWith("]")) alias = alias.substring(1, alias.length() - 1);
        if (alias.startsWith("\"") && alias.endsWith("\"")) alias = alias.substring(1, alias.length() - 1).replace("\"\"", "\"");
        return exprToSql(expr, ax) + " AS " + ExprLang.sqlIdent(alias);
    }

    /* ---- Mapping de Qlik: MAPPING LOAD + ApplyMap ---- */

    /** Un {@code MAPPING LOAD} ya leído: la subconsulta que lo reduce a una fila por clave ({@code _mk}, {@code _mv}). */
    private record MapDef(String name, String derived) {}

    /** Estado de una sentencia al convertir sus {@code ApplyMap}: mapas conocidos, JOIN acumulados y alias usados. */
    private static final class ApplyCtx {
        final Map<String, MapDef> maps;
        final List<String> joins = new ArrayList<>();
        int n;
        ApplyCtx(Map<String, MapDef> maps) { this.maps = maps; }
    }

    private static final Pattern APPLYMAP = Pattern.compile("(?i)(?<![\\p{L}\\w])ApplyMap\\s*\\(");
    private static final Pattern APPLY_PH = Pattern.compile("\"?__applymap_(\\d+)__\"?");

    /**
     * {@code Nombre: MAPPING LOAD clave, valor FROM … ;} no crea tabla: se guarda como subconsulta y cada {@code ApplyMap}
     * la incluye en un {@code LEFT JOIN} (una fila por clave: {@code ANY_VALUE … GROUP BY}, así nunca duplica filas). El
     * resultado deja una línea {@code -- #mapa} para que se vea qué se hizo con el bloque.
     */
    private static String mappingToSql(String name, String items, String from, String sql, String resident, String where, Map<String, MapDef> maps) {
        List<String> parts = new ArrayList<>();
        for (String p : splitTop(items)) { String t = p.trim(); if (!t.isEmpty() && t.charAt(0) != C1) parts.add(t); }
        if (parts.size() != 2) throw new IllegalArgumentException("un MAPPING LOAD lleva exactamente dos campos (clave y valor)");
        String[] e = new String[2];
        for (int k = 0; k < 2; k++) {
            int as = lastTopAs(parts.get(k));
            e[k] = ExprLang.nativeToSql(as < 0 ? parts.get(k) : parts.get(k).substring(0, as).trim());
        }
        String src;
        if (sql != null) src = "(\n" + sql + "\n) AS s";
        else if (from != null) src = from;
        else if (resident != null) src = ExprLang.sqlIdent(resident);
        else throw new IllegalArgumentException("el MAPPING LOAD necesita FROM, RESIDENT o SQL");
        String cond = "(" + e[0] + ") IS NOT NULL" + (where == null || where.isBlank() ? "" : " AND (" + ExprLang.nativeToSql(where) + ")");
        String derived = "(SELECT CAST(" + e[0] + " AS VARCHAR) AS \"_mk\", ANY_VALUE(" + e[1] + ") AS \"_mv\" FROM " + src
                + " WHERE " + cond + " GROUP BY 1)";
        maps.put(name.toLowerCase(Locale.ROOT), new MapDef(name, derived));
        return "-- #mapa " + name + ": mapa de ApplyMap, no crea tabla; cada ApplyMap('" + name + "', …) lo incluye en un LEFT JOIN\n";
    }

    /** Expresión Qlik → SQL; cada {@code ApplyMap('Mapa', campo [, defecto])} pasa a un LEFT JOIN al mapa y a un COALESCE. */
    private static String exprToSql(String expr, ApplyCtx ax) {
        if (ax == null || !APPLYMAP.matcher(expr).find()) return ExprLang.nativeToSql(expr);
        Map<Integer, String> ph = new LinkedHashMap<>();
        return unmask(ExprLang.nativeToSql(maskApplyMap(expr, ax, ph)), ph);
    }

    private static String unmask(String sql, Map<Integer, String> ph) {
        Matcher m = APPLY_PH.matcher(sql);
        StringBuilder sb = new StringBuilder();
        while (m.find()) m.appendReplacement(sb, Matcher.quoteReplacement(ph.get(Integer.parseInt(m.group(1)))));
        m.appendTail(sb);
        return sb.toString();
    }

    private static String maskApplyMap(String expr, ApplyCtx ax, Map<Integer, String> ph) {
        Matcher m = APPLYMAP.matcher(expr);
        while (m.find()) {
            int open = m.end() - 1, close = matchParen(expr, open);
            List<String> args = splitTop(expr.substring(open + 1, close));
            if (args.size() < 2 || args.size() > 3) throw new IllegalArgumentException("ApplyMap lleva el mapa, el campo y, opcional, el valor por defecto");
            Matcher nm = Pattern.compile("^\\s*'((?:[^']|'')*)'\\s*$").matcher(args.get(0));
            if (!nm.matches()) throw new IllegalArgumentException("ApplyMap necesita el nombre del mapa entre comillas simples");
            String mapName = nm.group(1).replace("''", "'");
            MapDef def = ax.maps.get(mapName.toLowerCase(Locale.ROOT));
            if (def == null) throw new IllegalArgumentException("ApplyMap usa el mapa «" + mapName + "», que no se define antes con MAPPING LOAD en este script");
            String key = unmask(ExprLang.nativeToSql(maskApplyMap(args.get(1).trim(), ax, ph)), ph);
            String alias = "m" + (++ax.n);
            ax.joins.add("LEFT JOIN " + def.derived() + " AS " + alias + " ON " + alias + ".\"_mk\" = CAST(" + key + " AS VARCHAR)");
            String dflt = args.size() == 3 ? unmask(ExprLang.nativeToSql(maskApplyMap(args.get(2).trim(), ax, ph)), ph) : "CAST(" + key + " AS VARCHAR)";
            int id = ph.size() + 1;
            ph.put(id, "COALESCE(" + alias + ".\"_mv\", " + dflt + ")");
            expr = expr.substring(0, m.start()) + "__applymap_" + id + "__" + expr.substring(close + 1);
            m = APPLYMAP.matcher(expr);
        }
        return expr;
    }

    /* ================================ SQL → formato interno ================================ */

    public static String toNative(String script) {
        if (script == null || !isSql(script)) return script;
        StringBuilder out = new StringBuilder();
        String s = script.replace("\r\n", "\n");
        int i = 0, n = s.length();
        String tab = "Main";
        while (i < n) {
            // espacios y líneas en blanco
            int ls = i;
            while (i < n && (s.charAt(i) == ' ' || s.charAt(i) == '\t')) i++;
            if (i < n && s.charAt(i) == '\n') { out.append('\n'); i++; continue; }
            if (i >= n) break;
            // comentarios de la sintaxis anterior (y su marca de pestaña): se copian tal cual
            if (s.startsWith("//", i)) {
                int e = s.indexOf('\n', i); if (e < 0) e = n;
                if (s.startsWith("///$tab", i)) tab = s.substring(i + 7, e).trim().isEmpty() ? "Main" : s.substring(i + 7, e).trim();
                out.append(s, i, e).append('\n');
                i = e + 1; continue;
            }
            // comentario de línea fuera de una sentencia
            if (s.startsWith("--", i)) {
                int e = s.indexOf('\n', i); if (e < 0) e = n;
                String c = s.substring(i + 2, e).trim();
                if (c.toLowerCase(Locale.ROOT).startsWith("#pestaña") || c.toLowerCase(Locale.ROOT).startsWith("#pestana")) {
                    tab = c.substring(8).trim().isEmpty() ? "Main" : c.substring(8).trim();
                    out.append("///$tab ").append(c.substring(8).trim()).append('\n');
                } else out.append("// ").append(c).append('\n');
                i = e + 1; continue;
            }
            int end = statementEnd(s, i);
            String stmt = s.substring(i, end).trim();
            int line = 1 + (int) s.substring(0, ls).chars().filter(ch -> ch == '\n').count();
            i = Math.min(n, end + 1);
            if (stmt.isEmpty()) continue;
            out.append(statementToNative(stmt, line, tab)).append('\n');
        }
        return out.toString();
    }

    /**
     * Mensaje claro cuando el script no se puede interpretar: la primera sentencia que no es SQL de PROTHEO, con su pestaña y
     * su línea; null si el script se interpreta entero. Un script que no está en SQL no se valida aquí.
     */
    public static String interpretError(String script) {
        if (!isSql(script)) return null;
        try { toNative(script); return null; }
        catch (IllegalArgumentException | Expressions.ExpressionError e) { return e.getMessage(); }
    }

    /**
     * Una sentencia {@code CREATE [OR REPLACE] TABLE nombre AS SELECT …} del script SQL: una sentencia = una tabla.
     *
     * @param line        línea del script donde empieza el CREATE (desde 1)
     * @param tab         pestaña donde está
     * @param connection  conexión activa ({@code USE CONNECTION}) o null
     * @param from        origen del SELECT: file (read_file), table (tabla del modelo o de la conexión), query (subconsulta
     *                    entre paréntesis para la conexión), source (connection_source()) o other
     * @param nativeBlock la sentencia en el formato interno ({@code [Tabla]: LOAD … ;}), null si no se pudo interpretar
     * @param big         lleva la marca {@code #bigdata} justo antes
     * @param direct      lleva la marca {@code #directquery} justo antes
     */
    public record Stmt(String name, boolean replace, int line, String tab, String connection, String from,
                       String nativeBlock, boolean big, boolean direct,
                       int start, int end, String select, boolean advanced) {}

    /**
     * ¿El SELECT necesita el motor SQL completo? Sí si no empieza con SELECT (PIVOT, WITH…), si lleva JOIN, GROUP BY,
     * ORDER BY, HAVING, LIMIT, UNION, QUALIFY o funciones de ventana, o si lee la propia tabla que crea
     * ({@code CREATE OR REPLACE TABLE t AS SELECT … FROM t}). Las demás sentencias siguen el camino de siempre.
     */
    public static boolean isAdvanced(String name, String sel) {
        String b = stripComments(sel);
        Matcher sm = Pattern.compile("(?is)^\\s*SELECT\\s+(DISTINCT\\s+)?").matcher(b);
        if (!sm.find()) return true;
        String rest = b.substring(sm.end());
        int fromAt = topWord(rest, "FROM");
        if (fromAt < 0) return false;
        if (topWord(rest.substring(0, fromAt), "OVER") >= 0) return true;
        // Un elemento del SELECT con una función que el formato interno no conoce (CONCAT_WS, SPLIT_PART…) lo ejecuta el motor SQL.
        for (String part : splitTop(rest.substring(0, fromAt))) {
            String it = part.trim();
            if (it.isEmpty() || it.equals("*")) continue;
            try { itemToNative(it); } catch (RuntimeException e) { return true; }
        }
        String after = rest.substring(fromAt + 4).trim();
        for (String kw : new String[] {"JOIN", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "QUALIFY", "WINDOW"})
            if (topWord(after, kw) >= 0) return true;
        Matcher self = Pattern.compile("(?is)^(\"(?:[^\"]|\"\")+\"|[\\p{L}_][\\p{L}\\w.]*)\\s*(?:WHERE\\b.*)?$").matcher(after);
        return self.matches() && unquote(self.group(1)).equalsIgnoreCase(name);
    }

    /** El SELECT sin comentarios de línea ({@code -- …}), enteros o al final de una línea. */
    public static String stripComments(String sel) {
        StringBuilder b = new StringBuilder();
        for (String l : sel.split("\n", -1)) {
            if (l.trim().startsWith("--")) continue;
            int c = inlineComment(l);
            b.append(c >= 0 ? l.substring(0, c) : l).append('\n');
        }
        return b.toString();
    }

    private static final Pattern CREATE_STMT = Pattern.compile(
            "(?is)^CREATE\\s+(OR\\s+REPLACE\\s+)?TABLE\\s+(\"(?:[^\"]|\"\")+\"|\\[[^\\]]+\\]|[\\p{L}_][\\p{L}\\w.]*)\\s+AS\\s+(.*)$");

    /** Sentencias CREATE TABLE del script SQL, en orden. Vacío si el script no está en SQL. */
    public static List<Stmt> statements(String script) {
        List<Stmt> out = new ArrayList<>();
        if (script == null || !isSql(script)) return out;
        String s = script.replace("\r\n", "\n");
        int i = 0, n = s.length();
        String tab = "Main", conn = null, lastComment = "";
        while (i < n) {
            int ls = i;
            while (i < n && (s.charAt(i) == ' ' || s.charAt(i) == '\t')) i++;
            if (i < n && s.charAt(i) == '\n') { i++; continue; }
            if (i >= n) break;
            if (s.startsWith("//", i) || s.startsWith("--", i)) {
                int e = s.indexOf('\n', i); if (e < 0) e = n;
                String c = s.substring(i + 2, e).trim();
                if (s.startsWith("///$tab", i)) tab = s.substring(i + 7, e).trim().isEmpty() ? "Main" : s.substring(i + 7, e).trim();
                else if (c.toLowerCase(Locale.ROOT).startsWith("#pestaña") || c.toLowerCase(Locale.ROOT).startsWith("#pestana")) {
                    tab = c.substring(8).trim().isEmpty() ? "Main" : c.substring(8).trim();
                } else lastComment = c;
                i = e + 1; continue;
            }
            int sStart = i;
            int end = statementEnd(s, i);
            String stmt = s.substring(i, end).trim();
            int line = 1 + (int) s.substring(0, ls).chars().filter(ch -> ch == '\n').count();
            i = Math.min(n, end + 1);
            if (stmt.isEmpty()) continue;
            String marks = lastComment;
            lastComment = "";
            Matcher use = Pattern.compile("(?is)^USE\\s+CONNECTION\\s+'((?:[^']|'')*)'$").matcher(stmt);
            // La marca (#bigdata, #directquery) puede ir antes o después del USE CONNECTION: no se consume aquí.
            if (use.matches()) { conn = use.group(1).replace("''", "'"); lastComment = marks; continue; }
            Matcher ct = CREATE_STMT.matcher(stmt);
            if (!ct.matches()) continue;
            String name = unquote(ct.group(2));
            String nat;
            try { nat = statementToNative(stmt, line, tab); } catch (RuntimeException e) { nat = null; }
            String selText = ct.group(3).trim();
            // Sin conexión, un FROM (SELECT …) es una subconsulta de tablas del modelo: la ejecuta el motor SQL completo.
            boolean adv = isAdvanced(name, selText) || conn == null && "query".equals(fromKind(ct.group(3)));
            if (adv && nat == null) nat = "[" + name + "]:\n// sentencia SQL completa (la ejecuta el motor SQL)";
            out.add(new Stmt(name, ct.group(1) != null, line, tab, conn, adv ? "sql" : fromKind(ct.group(3)), nat,
                    marks.contains(LoadScripts.BIG_MARK), marks.contains(LoadScripts.DIRECT_MARK),
                    sStart, Math.min(n, end + 1), selText, adv));
        }
        return out;
    }

    /** Tipo de origen del SELECT (ver {@link Stmt#from()}). */
    private static String fromKind(String sel) {
        StringBuilder b = new StringBuilder();
        for (String l : sel.split("\n")) {
            if (l.trim().startsWith("--")) continue;
            int c = inlineComment(l);
            b.append(c >= 0 ? l.substring(0, c) : l).append('\n');
        }
        Matcher sm = Pattern.compile("(?is)^\\s*SELECT\\s+(DISTINCT\\s+)?").matcher(b);
        if (!sm.find()) return "other";
        String rest = b.substring(sm.end());
        int at = topWord(rest, "FROM");
        if (at < 0) return "other";
        String after = rest.substring(at + 4).trim();
        if (after.startsWith("(")) return "query";
        if (after.matches("(?is)^connection_source\\s*\\(\\s*\\).*")) return "source";
        if (after.matches("(?is)^read_(?:file|csv|csv_auto|xlsx|parquet|json)\\s*\\(.*")) return "file";
        return "table";
    }

    /**
     * Error si dos {@code CREATE TABLE} usan el mismo nombre (sin distinguir mayúsculas, en cualquier pestaña): una
     * sentencia = una tabla. {@code CREATE OR REPLACE TABLE} sobre una tabla creada antes es un reemplazo intencional y se
     * permite. null si no hay nombres repetidos.
     */
    public static String duplicateError(String script) {
        Map<String, Stmt> first = new LinkedHashMap<>();
        for (Stmt st : statements(script)) {
            Stmt prev = first.putIfAbsent(st.name().strip().toLowerCase(Locale.ROOT), st);
            if (prev != null && !st.replace()) {
                return "La tabla «" + prev.name() + "» se crea dos veces: líneas " + prev.line() + " y " + st.line()
                        + (prev.tab().equals(st.tab()) ? " (pestaña «" + st.tab() + "»)" : " (pestañas «" + prev.tab() + "» y «" + st.tab() + "»)")
                        + ". Cambia el nombre de una de ellas.";
            }
        }
        return null;
    }

    /** Posición del «;» que cierra la sentencia (fuera de textos, paréntesis y comentarios). */
    static int statementEnd(String s, int i) {
        int depth = 0; boolean q = false, dq = false;
        for (int k = i; k < s.length(); k++) {
            char c = s.charAt(k);
            if (!q && !dq && c == '-' && k + 1 < s.length() && s.charAt(k + 1) == '-') { int e = s.indexOf('\n', k); if (e < 0) return s.length(); k = e; continue; }
            if (c == '\'' && !dq) q = !q;
            else if (c == '"' && !q) dq = !dq;
            else if (!q && !dq) {
                if (c == '(') depth++;
                else if (c == ')') depth--;
                else if (c == ';' && depth <= 0) return k;
            }
        }
        return s.length();
    }

    private static String statementToNative(String stmt, int line, String tab) {
        Matcher use = Pattern.compile("(?is)^USE\\s+CONNECTION\\s+('(?:[^']|'')*')$").matcher(stmt);
        if (use.matches()) return "LIB CONNECT TO " + use.group(1) + ";";
        if (stmt.toUpperCase(Locale.ROOT).startsWith("SET ")) return stmt + ";";
        Matcher ct = Pattern.compile("(?is)^CREATE\\s+(?:OR\\s+REPLACE\\s+)?TABLE\\s+(\"(?:[^\"]|\"\")+\"|\\[[^\\]]+\\]|[\\p{L}_][\\p{L}\\w.]*)\\s+AS\\s+(.*)$").matcher(stmt);
        if (!ct.matches()) {
            // Sintaxis Qlik dentro de un script SQL (LOAD, RESIDENT, LET, DROP TABLE, etiquetas…): no se interpreta a medias.
            if (QLIK_STMT.matcher(stmt).matches()) {
                String first = stmt.lines().findFirst().orElse(stmt).trim();
                throw new QlikSyntaxException("La pestaña «" + tab + "» está en sintaxis Qlik (línea " + line + ": «"
                        + (first.length() > 60 ? first.substring(0, 60) + "…" : first) + "»): conviértela a SQL con el botón «Convertir a SQL» "
                        + "del editor, o escríbela con CREATE TABLE nombre AS SELECT … FROM …;");
            }
            throw new IllegalArgumentException("Pestaña «" + tab + "», línea " + line
                    + ": sentencia no reconocida. Usa CREATE TABLE nombre AS SELECT … FROM …; o USE CONNECTION 'conexión';");
        }
        String name = unquote(ct.group(1));
        String sel = ct.group(2).trim();
        // JOIN, GROUP BY, ORDER BY… los ejecuta el motor SQL completo: no tienen formato interno de extracción.
        // Queda solo la cabecera de la tabla (para saber qué tablas produce el script).
        if (isAdvanced(name, sel)) return "[" + name + "]:\n// sentencia SQL completa (la ejecuta el motor SQL)";
        try { return selectToNative(name, sel); }
        catch (Expressions.ExpressionError | IllegalArgumentException e) { throw new IllegalArgumentException("Pestaña «" + tab + "», tabla «" + name + "» (línea " + line + "): " + e.getMessage()); }
    }

    private static String selectToNative(String name, String sel) {
        // los comentarios dentro de la lista de columnas («-- campo,») son columnas que no se cargan
        StringBuilder marked = new StringBuilder();
        for (String l : sel.split("\n")) {
            String t = l.trim();
            if (t.startsWith("--")) { marked.append(C1).append(t.substring(2).trim()).append(C2).append(",\n"); continue; }
            int c = inlineComment(l);
            marked.append(c >= 0 ? l.substring(0, c) : l).append('\n');
        }
        String body = marked.toString().trim();
        Matcher sm = Pattern.compile("(?is)^SELECT\\s+(DISTINCT\\s+)?").matcher(body);
        if (!sm.find()) throw new IllegalArgumentException("Después de AS va un SELECT.");
        boolean distinct = sm.group(1) != null;
        String rest = body.substring(sm.end());
        int fromAt = topWord(rest, "FROM");
        if (fromAt < 0) throw new IllegalArgumentException("Falta el FROM (la consulta de la conexión entre paréntesis o read_file('lib://…')).");
        String items = rest.substring(0, fromAt).trim();
        String after = rest.substring(fromAt + 4).trim();
        String sql = null, file = null, where = null;
        if (after.startsWith("(")) {
            int close = matchParen(after, 0);
            sql = after.substring(1, close).trim();
            // alias opcional del origen: «) AS origen» / «) origen» (sin comerse un WHERE)
            after = after.substring(close + 1).trim().replaceFirst("(?i)^(?:AS\\s+)?(?!WHERE\\b)[\\p{L}_]\\w*\\s*", "");
        } else if (after.matches("(?is)^connection_source\\s*\\(\\s*\\).*")) {
            after = after.replaceFirst("(?is)^connection_source\\s*\\(\\s*\\)\\s*(?:AS\\s+\\w+\\s*)?", "").trim();
        } else {
            Matcher rf = Pattern.compile("(?is)^read_(?:file|csv|csv_auto|xlsx|parquet|json)\\s*\\(\\s*'((?:[^']|'')*)'[^)]*\\)\\s*(?:AS\\s+\\w+\\s*)?").matcher(after);
            if (rf.find()) { file = rf.group(1).replace("''", "'"); after = after.substring(rf.end()).trim(); }
            else {
                Matcher tb = Pattern.compile("(?is)^([\\p{L}_\"][\\p{L}\\w.\"]*)\\s*").matcher(after);
                if (!tb.find()) throw new IllegalArgumentException("FROM no válido.");
                sql = "SELECT * FROM " + tb.group(1);
                after = after.substring(tb.end()).trim();
            }
        }
        if (!after.isEmpty()) {
            Matcher wm = Pattern.compile("(?is)^WHERE\\s+(.+)$").matcher(after);
            if (!wm.matches()) throw new IllegalArgumentException("No se entiende «" + after.split("\\s+")[0] + "»: después del FROM solo va WHERE.");
            where = ExprLang.sqlToNative(wm.group(1).trim(), (java.util.Collection<String>) null);
        }
        StringBuilder sb = new StringBuilder("[").append(name).append("]:\nLOAD ").append(distinct ? "DISTINCT" : "");
        List<String> parts = splitTop(items);
        if (items.equals("*")) sb.append(distinct ? " *" : "*");
        else {
            List<String> real = new ArrayList<>();
            for (String p : parts) if (!p.trim().isEmpty() && p.trim().charAt(0) != C1) real.add(p);
            int done = 0;
            for (String p : parts) {
                String it = p.trim();
                if (it.isEmpty()) continue;
                if (it.charAt(0) == C1) {
                    String c = it.substring(1, it.indexOf(C2)).trim();
                    if (c.endsWith(",")) c = c.substring(0, c.length() - 1).trim();
                    String conv;
                    try { conv = itemToNative(c); } catch (RuntimeException e) { conv = c; }
                    sb.append("\n    // ").append(conv).append(',');
                    continue;
                }
                done++;
                sb.append("\n    ").append(itemToNative(it)).append(done < real.size() ? "," : "");
            }
        }
        if (file != null) {
            sb.append("\nFROM [").append(file).append("]\n").append(file.toLowerCase(Locale.ROOT).endsWith(".xlsx") ? "(ooxml, embedded labels)" : "(txt, utf8, embedded labels, delimiter is ',', msq)");
        }
        if (where != null) sb.append("\nWHERE ").append(where);
        sb.append(";");
        if (sql != null) sb.append("\nSQL ").append(sql).append(";");
        return sb.toString();
    }

    private static String itemToNative(String it) {
        if (it.trim().equals("*")) return "*";   // «SELECT *, expr AS campo»: todas las columnas y además campos nuevos
        int as = lastTopAs(it);
        String expr = as < 0 ? it : it.substring(0, as).trim();
        String nat = ExprLang.sqlToNative(expr, (java.util.Collection<String>) null);
        if (as < 0) return nat;
        return nat + " AS [" + unquote(it.substring(as + 4).trim()) + "]";
    }

    /* ================================ utilidades ================================ */

    static String unquote(String s) {
        String t = s.trim();
        if (t.startsWith("\"") && t.endsWith("\"") && t.length() >= 2) return t.substring(1, t.length() - 1).replace("\"\"", "\"");
        if (t.startsWith("[") && t.endsWith("]")) return t.substring(1, t.length() - 1);
        return t;
    }

    static int inlineComment(String l) {
        boolean q = false, dq = false;
        for (int k = 0; k + 1 < l.length(); k++) {
            char c = l.charAt(k);
            if (c == '\'' && !dq) q = !q; else if (c == '"' && !q) dq = !dq;
            else if (!q && !dq && c == '-' && l.charAt(k + 1) == '-') return k;
        }
        return -1;
    }

    private static int minPos(int a, int b, int def) {
        int m = def;
        if (a >= 0) m = Math.min(m, a);
        if (b >= 0) m = Math.min(m, b);
        return m;
    }

    /** Posición de una palabra clave a nivel superior (fuera de textos, corchetes, paréntesis y comentarios). */
    static int topWord(String s, String w) {
        int depth = 0; boolean q = false, dq = false, cm = false;
        for (int k = 0; k < s.length(); k++) {
            char c = s.charAt(k);
            if (c == C1) { cm = true; continue; }
            if (c == C2) { cm = false; continue; }
            if (cm) continue;
            if (c == '\'' && !dq) { q = !q; continue; }
            if (c == '"' && !q) { dq = !dq; continue; }
            if (q || dq) continue;
            if (c == '[') { int e = s.indexOf(']', k); if (e > 0) { k = e; continue; } }
            if (c == '(') depth++;
            else if (c == ')') depth--;
            else if (depth == 0 && s.regionMatches(true, k, w, 0, w.length())
                    && (k == 0 || !Character.isLetterOrDigit(s.charAt(k - 1)) && s.charAt(k - 1) != '_')
                    && (k + w.length() >= s.length() || !Character.isLetterOrDigit(s.charAt(k + w.length())) && s.charAt(k + w.length()) != '_'))
                return k;
        }
        return -1;
    }

    static List<String> splitTop(String s) {
        List<String> out = new ArrayList<>();
        int depth = 0, start = 0; boolean q = false, dq = false, cm = false;
        for (int k = 0; k < s.length(); k++) {
            char c = s.charAt(k);
            if (c == C1) { cm = true; continue; }
            if (c == C2) { cm = false; continue; }
            if (cm) continue;
            if (c == '\'' && !dq) { q = !q; continue; }
            if (c == '"' && !q) { dq = !dq; continue; }
            if (q || dq) continue;
            if (c == '[') { int e = s.indexOf(']', k); if (e > 0) { k = e; continue; } }
            if (c == '(') depth++;
            else if (c == ')') depth--;
            else if (c == ',' && depth == 0) { out.add(s.substring(start, k)); start = k + 1; }
        }
        out.add(s.substring(start));
        return out;
    }

    static int lastTopAs(String s) {
        int found = -1, depth = 0; boolean q = false, dq = false;
        for (int k = 0; k < s.length(); k++) {
            char c = s.charAt(k);
            if (c == '\'' && !dq) { q = !q; continue; }
            if (c == '"' && !q) { dq = !dq; continue; }
            if (q || dq) continue;
            if (c == '[') { int e = s.indexOf(']', k); if (e > 0) { k = e; continue; } }
            if (c == '(') depth++;
            else if (c == ')') depth--;
            else if (depth == 0 && Character.isWhitespace(c) && s.regionMatches(true, k + 1, "AS", 0, 2)
                    && k + 3 < s.length() && Character.isWhitespace(s.charAt(k + 3))) found = k;
        }
        return found;
    }

    private static int matchParen(String s, int open) {
        int depth = 0; boolean q = false, dq = false;
        for (int k = open; k < s.length(); k++) {
            char c = s.charAt(k);
            if (c == '\'' && !dq) q = !q; else if (c == '"' && !q) dq = !dq;
            else if (!q && !dq) { if (c == '(') depth++; else if (c == ')' && --depth == 0) return k; }
        }
        throw new IllegalArgumentException("Falta cerrar el paréntesis del FROM.");
    }
}
