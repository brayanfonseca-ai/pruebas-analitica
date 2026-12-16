package io.datasense.web;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Limpieza de los bloques de comentario que versiones anteriores escribían en el script para documentar «Preparar datos»
 * ({@code -- #preparar <tabla> … -- #fin preparar <tabla>}) y «Modelado de datos» ({@code -- #modelo … -- #fin modelo}).
 * Ya no se escriben: el script solo lleva código. Los pasos de Preparar datos son el SELECT de la tabla y las relaciones
 * viven en el Modelado. Si un script guardado todavía los trae, al guardarlo se quitan; si la pestaña queda vacía, se
 * quita también. Lo demás no cambia ni un byte.
 */
public final class ScriptMirror {

    private ScriptMirror() {}

    private static final Pattern BLOCK = Pattern.compile(
            "(?ms)^[ \\t]*(?:--|//)[ \\t]*#(?:preparar[ \\t]+[^\\r\\n]*|modelo)[ \\t]*\\r?\\n.*?^[ \\t]*(?:--|//)[ \\t]*#fin[ \\t]+(?:preparar[^\\r\\n]*|modelo)[ \\t]*(?:\\r?\\n|\\z)");
    private static final Pattern TAB = Pattern.compile("(?m)^[ \\t]*(?:///\\$tab|--[ \\t]*#pesta[ñn]a)[^\\r\\n]*(?:\\r?\\n|\\z)");

    /** Texto sin los bloques {@code #preparar} / {@code #modelo} (y sin las pestañas que solo contenían eso). */
    public static String stripDocBlocks(String text) {
        if (text == null || !text.contains("#")) return text;
        Matcher any = BLOCK.matcher(text);
        if (!any.find()) return text;
        List<int[]> marks = new ArrayList<>();
        Matcher t = TAB.matcher(text);
        while (t.find()) marks.add(new int[] {t.start(), t.end()});
        StringBuilder out = new StringBuilder();
        int firstStart = marks.isEmpty() ? text.length() : marks.get(0)[0];
        out.append(cleaned(text.substring(0, firstStart), false));
        for (int k = 0; k < marks.size(); k++) {
            int[] m = marks.get(k);
            int end = k + 1 < marks.size() ? marks.get(k + 1)[0] : text.length();
            String head = text.substring(m[0], m[1]), body = text.substring(m[1], end);
            String nb = cleaned(body, true);
            if (!nb.equals(body) && nb.isBlank()) continue;   // la pestaña solo tenía el bloque: se quita entera
            out.append(head).append(nb);
        }
        return out.toString();
    }

    private static String cleaned(String s, boolean tidy) {
        Matcher m = BLOCK.matcher(s);
        if (!m.find()) return s;
        String r = m.replaceAll("");
        return tidy ? r.replaceAll("\\n{3,}", "\n\n") : r;
    }
}
