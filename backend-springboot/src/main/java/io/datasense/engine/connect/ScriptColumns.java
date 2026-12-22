package io.datasense.engine.connect;

import io.datasense.engine.ExprLang;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pone al día el bloque de una tabla en el script cuando cambian las columnas de su fuente (se vuelve a subir el mismo
 * archivo con una columna nueva, quitada o renombrada, o cambia la cápsula de la que se alimenta). Sigue la lógica de Qlik:
 * <ul>
 *   <li>{@code SELECT *}: la columna nueva entra sola en la próxima carga; el script no se toca.</li>
 *   <li>Lista de campos que el propio sistema escribió (solo nombres de columna, la lista completa del origen anterior,
 *       leyendo directamente el archivo o la cápsula): se reescribe con las columnas nuevas.</li>
 *   <li>Lista o SELECT personalizado (renombres, expresiones, filtros, pasos de Preparar datos): se respeta tal cual. Si
 *       usa una columna que ya no existe, el resultado trae un error claro y el script no se cambia.</li>
 * </ul>
 */
public final class ScriptColumns {

    private ScriptColumns() {}

    /** @param text script resultante (igual al de entrada si no hubo cambios); @param error motivo si la fuente nueva rompe el script. */
    public record Result(String text, boolean changed, List<String> notes, String error) {}

    private static final String IDENT = "(?:\"(?:[^\"]|\"\")+\"|[\\p{L}_][\\p{L}\\w]*)";
    private static final Pattern SIMPLE_FROM = Pattern.compile("(?is)^read_file\\s*\\(\\s*'(?:[^']|'')*'\\s*\\)\\s*;?\\s*$");

    private static boolean mentions(String text, String name) {
        return Pattern.compile("(?i)(?<![\\p{L}\\w])\"?" + Pattern.quote(name) + "\"?(?![\\p{L}\\w])").matcher(text).find();
    }

    private static boolean has(List<String> l, String x) {
        for (String s : l) if (s.equals(x)) return true;
        return false;
    }

    /**
     * @param oldCols columnas que tenía la fuente (archivo o cápsula) antes del cambio
     * @param newCols columnas que trae ahora
     */
    public static Result sync(String script, String table, List<String> oldCols, List<String> newCols) {
        List<String> notes = new ArrayList<>();
        Result same = new Result(script, false, notes, null);
        if (script == null || !ScriptSql.isSql(script)) return same;
        List<String> removed = new ArrayList<>(), added = new ArrayList<>();
        for (String c : oldCols) if (!has(newCols, c)) removed.add(c);
        for (String c : newCols) if (!has(oldCols, c)) added.add(c);
        if (removed.isEmpty() && added.isEmpty()) return same;

        boolean crlf = script.contains("\r\n");
        String s = script.replace("\r\n", "\n");
        List<ScriptSql.Stmt> all;
        try { all = ScriptSql.statements(s); } catch (RuntimeException e) { return same; }
        ScriptSql.Stmt own = null;
        for (ScriptSql.Stmt st : all) if (st.name().equalsIgnoreCase(table) && !st.replace()) { own = st; break; }
        if (own == null) return same;

        // Otras tablas del script que leen esta y usan una columna que desaparece: fallarían en la próxima carga.
        for (ScriptSql.Stmt st : all) {
            if (st == own || st.name().equalsIgnoreCase(table)) continue;
            String sel = ScriptSql.stripComments(st.select());
            if (!mentions(sel, table)) continue;
            for (String r : removed)
                if (mentions(sel, r))
                    return new Result(script, false, notes, "La tabla «" + st.name() + "» del script usa la columna «" + r + "» de «" + table
                            + "», que ya no está en el archivo nuevo. Cambia o quita esa parte en Carga de datos y vuelve a subirlo.");
        }

        String stmtText = s.substring(own.start(), own.end());
        String sel = own.select();
        int at = sel == null ? -1 : stmtText.indexOf(sel);
        if (at < 0) return same;
        String clean = ScriptSql.stripComments(sel);
        Matcher sm = Pattern.compile("(?is)^\\s*SELECT\\s+(DISTINCT\\s+)?").matcher(clean);
        if (!sm.find()) return same;
        String rest = clean.substring(sm.end());
        int fromAt = ScriptSql.topWord(rest, "FROM");
        if (fromAt < 0) return same;
        String itemsText = rest.substring(0, fromAt), after = rest.substring(fromAt + 4).trim();
        List<String> items = new ArrayList<>();
        for (String part : ScriptSql.splitTop(itemsText)) if (!part.trim().isEmpty()) items.add(part.trim());

        boolean star = items.stream().anyMatch(i -> i.equals("*") || i.endsWith(".*"));
        // ¿Lista escrita por el sistema? Solo nombres de columna, y todas las del origen anterior.
        boolean bare = true;
        Set<String> names = new LinkedHashSet<>();
        for (String it : items) {
            if (!it.matches("(?s)^" + IDENT + "$")) { bare = false; break; }
            names.add(ScriptSql.unquote(it));
        }
        boolean simple = SIMPLE_FROM.matcher(after).matches() && clean.strip().equals(sel.strip()) && sm.group(1) == null;
        boolean auto = !star && bare && simple && names.equals(new LinkedHashSet<>(oldCols));
        // Una columna quitada que el SELECT usa por su nombre: error claro, sin tocar nada (salvo en una lista del sistema, que se reescribe).
        for (String r : removed) {
            for (String it : items) {
                if (it.equals("*") || it.endsWith(".*")) continue;
                boolean plain = it.matches("(?s)^" + IDENT + "$");
                if (mentions(it, r) && !(auto && plain)) return new Result(script, false, notes, errorMsg(table, r, it));
            }
            if (!simple && mentions(after, r)) return new Result(script, false, notes, errorMsg(table, r, "FROM " + oneLine(after)));
        }
        if (star) {
            if (!added.isEmpty()) notes.add("«" + table + "» usa SELECT *: " + (added.size() == 1 ? "la columna nueva " : "las columnas nuevas ")
                    + String.join(", ", added) + (added.size() == 1 ? " entra sola." : " entran solas."));
            return new Result(script, false, notes, null);
        }
        if (auto) {
            boolean multi = itemsText.contains("\n");
            List<String> ids = new ArrayList<>();
            for (String c : newCols) ids.add(ExprLang.sqlIdent(c));
            // `sm` ya consumió el espacio que sigue a SELECT (salto de línea y sangría): la lista conserva el formato de una por línea.
            String list = multi ? String.join(",\n    ", ids) + "\n" : String.join(", ", ids) + " ";
            int itemsStart = at + sm.end(), itemsEnd = itemsStart + itemsText.length();
            String rewritten = stmtText.substring(0, itemsStart) + list + stmtText.substring(itemsEnd);
            String out = s.substring(0, own.start()) + rewritten + s.substring(own.end());
            if (!added.isEmpty()) notes.add("Columnas nuevas en «" + table + "»: " + String.join(", ", added) + ".");
            if (!removed.isEmpty()) notes.add("Columnas que ya no vienen en «" + table + "»: " + String.join(", ", removed) + ".");
            return new Result(crlf ? out.replace("\n", "\r\n") : out, true, notes, null);
        }
        // SELECT personalizado: se respeta. Las columnas nuevas no entran solas.
        if (!added.isEmpty())
            notes.add("«" + table + "» tiene un SELECT personalizado con campos explícitos: " + (added.size() == 1 ? "la columna nueva " : "las columnas nuevas ")
                    + String.join(", ", added) + " no se añadió; agrégala en Carga de datos si la necesitas.");
        return new Result(script, false, notes, null);
    }

    private static String errorMsg(String table, String col, String where) {
        return "No se reemplazó «" + table + "»: el script usa la columna «" + col + "» (en «" + oneLine(where) + "»), que ya no está en el archivo nuevo. "
                + "Quita o cambia esa parte en Carga de datos (o en Preparar datos) y vuelve a subir el archivo.";
    }

    private static String oneLine(String s) {
        String t = s.replaceAll("\\s+", " ").trim();
        return t.length() > 90 ? t.substring(0, 89) + "…" : t;
    }
}
