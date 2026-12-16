package io.datasense.web;

import io.datasense.engine.DataModel;
import io.datasense.engine.DataModelService;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Lazy;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Refleja en el script de carga lo que se hace en «Preparar datos» y «Modelado de datos», como bloques de comentario
 * que el motor no ejecuta (igual que el bloque {@code #calculados}):
 * <ul>
 *   <li>{@code -- #preparar <tabla> … -- #fin preparar <tabla>}: los pasos aplicados a la tabla. Se reaplican solos en
 *       cada «Ejecutar script», después de traer los datos.</li>
 *   <li>{@code -- #modelo … -- #fin modelo}: las relaciones entre tablas y las tablas de enlace.</li>
 * </ul>
 * Cada bloque vive en su pestaña («Preparar datos» / «Modelado de datos»); solo se reemplaza a sí mismo y no toca el
 * resto del script. Cada cambio crea una versión en el historial del script. Nunca lanza.
 */
@Component
public class ScriptMirror {

    private static final Logger log = LoggerFactory.getLogger(ScriptMirror.class);

    @Autowired @Lazy private ScriptController scripts;

    private static final Map<String, String> LABEL = Map.ofEntries(
            Map.entry("set_type", "Cambiar tipo"), Map.entry("rename", "Renombrar columna"), Map.entry("drop", "Quitar columnas"),
            Map.entry("keep", "Conservar columnas"), Map.entry("reorder", "Reordenar columnas"), Map.entry("trim", "Recortar espacios"),
            Map.entry("case", "Mayúsculas y minúsculas"), Map.entry("replace", "Reemplazar valores"), Map.entry("fill", "Rellenar vacíos"),
            Map.entry("drop_nulls", "Quitar filas vacías"), Map.entry("dedupe", "Quitar duplicados"), Map.entry("filter", "Filtrar filas"),
            Map.entry("split", "Dividir columna"), Map.entry("concat", "Unir columnas"), Map.entry("calc", "Columna personalizada"),
            Map.entry("date_parts", "Partes de fecha"), Map.entry("sort", "Ordenar"), Map.entry("group", "Agrupar"),
            Map.entry("unpivot", "Anular dinamización"), Map.entry("pivot", "Dinamizar"), Map.entry("merge", "Combinar consultas"),
            Map.entry("append", "Anexar consultas"));

    /* ------------------------------ Preparar datos ------------------------------ */

    /** Bloque de pasos aplicados de la tabla; con {@code steps} vacío se quita el bloque. {@code note}: línea opcional (p. ej. «Unión de …»). */
    public void syncPrepare(String appId, String table, List<Map<String, Object>> steps, String note, Map<String, String> tableNames) {
        try {
            List<String> lines = new ArrayList<>();
            if (note != null) lines.add(note);
            int i = 0;
            for (Map<String, Object> s : steps == null ? List.<Map<String, Object>>of() : steps) {
                String type = String.valueOf(s.get("type"));
                String p = params(s.get("params"), tableNames);
                lines.add((++i) + ". " + LABEL.getOrDefault(type, type) + (Boolean.FALSE.equals(s.get("enabled")) ? " (desactivado)" : "") + (p.isEmpty() ? "" : " · " + p));
            }
            String head = "Preparar datos de «" + table + "»: se reaplica solo después de cargar la tabla. Se edita en Preparar datos.";
            sync(appId, "preparar " + table, "Preparar datos", lines.isEmpty() ? null : head, lines, "Preparar datos: " + table);
        } catch (RuntimeException e) {
            log.warn("No se pudo reflejar Preparar datos de {} en el script: {}", table, e.getMessage());
        }
    }

    private static String params(Object raw, Map<String, String> tableNames) {
        if (!(raw instanceof Map<?, ?> m) || m.isEmpty()) return "";
        List<String> out = new ArrayList<>();
        for (var e : m.entrySet()) {
            Object v = e.getValue();
            if (v == null || "".equals(v)) continue;
            String k = String.valueOf(e.getKey());
            String s = "with_table".equals(k) && tableNames != null ? tableNames.getOrDefault(String.valueOf(v), String.valueOf(v)) : String.valueOf(v);
            out.add(k + "=" + s.replaceAll("\\s*\\r?\\n\\s*", " "));
        }
        String j = String.join(", ", out);
        return j.length() > 220 ? j.substring(0, 217) + "…" : j;
    }

    /* ------------------------------ Modelado de datos ------------------------------ */

    @EventListener
    public void onModelSaved(DataModelService.Saved e) { syncModel(e.appId(), e.doc()); }

    @SuppressWarnings("unchecked")
    public void syncModel(String appId, Map<String, Object> doc) {
        try {
            List<String> lines = new ArrayList<>();
            if (doc.get("relations") instanceof List<?> rels) for (Object o : rels) {
                if (!(o instanceof Map<?, ?> m)) continue;
                Map<String, Object> r = (Map<String, Object>) m;
                if ("deleted".equals(r.get("state")) || r.get("by_link") != null) continue;
                List<String> af = DataModel.strings(r.get("from_fields")), bf = DataModel.strings(r.get("to_fields"));
                lines.add(r.get("from_table") + "." + String.join(" + ", af) + "  ↔  " + r.get("to_table") + "." + String.join(" + ", bf)
                        + (Boolean.FALSE.equals(r.get("active")) ? "  (inactiva)" : ""));
            }
            if (doc.get("link_tables") instanceof List<?> lts) for (Object o : lts) {
                if (!(o instanceof Map<?, ?> m)) continue;
                lines.add("Tabla de enlace " + m.get("name") + ": " + String.join(", ", DataModel.strings(m.get("tables")))
                        + " por " + String.join(" + ", DataModel.strings(m.get("fields"))));
            }
            String head = "Modelado de datos: relaciones entre tablas (el motor las usa al consultar). Se editan en Modelado de datos.";
            sync(appId, "modelo", "Modelado de datos", lines.isEmpty() ? null : head, lines, "Modelado de datos");
        } catch (RuntimeException e) {
            log.warn("No se pudo reflejar el modelado de {} en el script: {}", appId, e.getMessage());
        }
    }

    /* ------------------------------ Escritura del bloque ------------------------------ */

    private void sync(String appId, String key, String tab, String head, List<String> lines, String message) {
        var attrs = RequestContextHolder.getRequestAttributes();
        if (!(attrs instanceof ServletRequestAttributes sra)) return; // fuera de una petición (recargas programadas): no se toca
        String text = String.valueOf(scripts.get(appId).get("text"));
        boolean sql = text.isBlank() || io.datasense.engine.connect.ScriptSql.isSql(text);
        String c = sql ? "--" : "//";
        String k = Pattern.quote(key);
        Matcher m = Pattern.compile("(?ms)^[ \\t]*(?:--|//)[ \\t]*#" + k + "[ \\t]*\\r?\\n.*?^[ \\t]*(?:--|//)[ \\t]*#fin[ \\t]+" + k + "[ \\t]*(?:\\r?\\n|\\z)").matcher(text);
        boolean had = m.find();
        String next;
        if (head == null) {
            if (!had) return;
            next = (text.substring(0, m.start()) + text.substring(m.end())).replaceAll("\\n{3,}", "\n\n");
        } else {
            StringBuilder b = new StringBuilder();
            b.append(c).append(" #").append(key).append('\n').append(c).append(' ').append(head).append('\n');
            for (String l : lines) b.append(c).append("   ").append(l).append('\n');
            b.append(c).append(" #fin ").append(key).append('\n');
            if (had) next = text.substring(0, m.start()) + b + text.substring(m.end());
            else {
                String marker = sql ? "-- #pestaña " + tab : "///$tab " + tab;
                Matcher t = Pattern.compile("(?m)^[ \\t]*(?:///\\$tab|--[ \\t]*#pesta[ñn]a)[ \\t]*" + Pattern.quote(tab) + "[ \\t]*$").matcher(text);
                if (t.find()) {
                    int at = text.indexOf('\n', t.end());
                    at = at < 0 ? text.length() : at + 1;
                    next = text.substring(0, at) + (at == text.length() && !text.endsWith("\n") ? "\n" : "") + b + "\n" + text.substring(at);
                } else next = (text.isBlank() ? "" : text.replaceAll("\\s+$", "") + "\n\n") + marker + "\n" + b;
            }
        }
        if (next.equals(text)) return;
        Map<String, String> body = new LinkedHashMap<>();
        body.put("text", next);
        body.put("message", message);
        scripts.put(appId, body, sra.getRequest());
    }
}
