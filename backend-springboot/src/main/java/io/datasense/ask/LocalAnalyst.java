package io.datasense.ask;

import io.datasense.auth.Permissions;
import io.datasense.auth.UserRecord;
import io.datasense.capsule.CapsuleService;

import org.springframework.context.annotation.Lazy;
import org.springframework.stereotype.Service;

import java.text.Normalizer;
import java.text.NumberFormat;
import java.util.*;

/**
 * Motor local de respuestas: contesta sin el modelo generativo (Bedrock) cuando este no está disponible
 * (faltan tokens, vencieron, no hay red…). Usa el intérprete de preguntas de PROTHEO ({@link AskService}) sobre los
 * datos de la app y la descripción de las cápsulas, así que las cifras son exactas aunque la redacción sea más simple.
 * Lo usan el analista de las hojas ({@code /ai/analizar}) y los agentes.
 */
@Service
public class LocalAnalyst {

    private final AskService ask;
    private final CapsuleService capsules;
    private final io.datasense.repo.TableRepository tables;

    public LocalAnalyst(AskService ask, @Lazy CapsuleService capsules, io.datasense.repo.TableRepository tables) {
        this.ask = ask;
        this.capsules = capsules;
        this.tables = tables;
    }

    /**
     * Hechos verificados de la app para anclar a un modelo generativo: las tablas con sus campos reales y, si la
     * pregunta se puede calcular, la cifra exacta. El modelo no debe usar ningún campo ni número fuera de esto.
     */
    public String facts(String appId, String question) {
        if (appId == null || appId.isBlank()) return "";
        StringBuilder s = new StringBuilder();
        try {
            for (Map<String, Object> t : tables.listTables(appId).stream().limit(12).toList()) {
                List<Map<String, Object>> cols = tables.listColumns(String.valueOf(t.get("id")));
                s.append("• Tabla ").append(t.get("name")).append(": ")
                 .append(String.join(", ", cols.stream().limit(40).map(c -> c.get("name") + " (" + c.get("logical_type") + ")").toList()))
                 .append('\n');
            }
        } catch (RuntimeException ignored) { /* sin catálogo */ }
        try {
            Map<String, Object> r = ask.ask(appId, question);
            if (Boolean.TRUE.equals(r.get("ok"))) {
                s.append("\nCifra calculada por PROTHEO para la pregunta: ").append(r.get("answer"));
                String table = table(r.get("result"));
                if (!table.isEmpty()) s.append('\n').append(table);
            }
        } catch (RuntimeException ignored) { /* la pregunta no es una cifra */ }
        return s.toString();
    }

    /** Nota corta que acompaña cada respuesta del motor local. */
    public static String note(String reason) {
        return "— Respondo con el motor local de PROTHEO (cifras exactas, redacción simple) porque "
                + shortReason(reason) + ". Cuando el administrador configure los tokens, responderá la IA completa.";
    }

    /** «faltan los tokens…», «los tokens vencieron»… a partir del mensaje largo. */
    static String shortReason(String m) {
        String s = m == null ? "" : m.toLowerCase(Locale.ROOT);
        if (s.startsWith("faltan los tokens")) return "faltan los tokens de acceso del motor de IA";
        if (s.contains("vencieron")) return "los tokens de acceso del motor de IA vencieron";
        if (s.contains("no son válidos")) return "los tokens del motor de IA no son válidos";
        if (s.contains("no tienen permiso")) return "los tokens del motor de IA no tienen permiso sobre el modelo";
        if (s.contains("saturado")) return "el motor de IA está saturado";
        if (s.contains("no hay conexión")) return "no hay conexión con el motor de IA";
        return "el motor de IA no está disponible";
    }

    /**
     * Respuesta para una pregunta. {@code appId} puede ser null (agentes sin app); {@code withCapsules} indica si se
     * puede consultar las cápsulas de la persona. Nunca lanza.
     */
    public String answer(UserRecord u, String appId, String question, boolean withCapsules) {
        String q = question == null ? "" : question.trim();
        String n = norm(q);
        if (n.isEmpty()) return "Escríbeme una pregunta sobre tus datos.";
        if (n.matches("^(hola|buenas|buenos dias|buenas tardes|buenas noches|hey|que tal|gracias|muchas gracias|ok|listo)\\b.*") && n.length() < 30)
            return n.startsWith("gracias") || n.startsWith("muchas") ? "¡Con gusto! ¿Qué más quieres saber de tus datos?"
                    : "¡Hola! Pregúntame por tus datos, por ejemplo: " + examples(appId) + ".";

        StringBuilder out = new StringBuilder();
        if (appId != null && !appId.isBlank()) {
            try {
                Map<String, Object> r = ask.ask(appId, q);
                if (Boolean.TRUE.equals(r.get("ok"))) {
                    out.append(r.get("answer"));
                    String table = table(r.get("result"));
                    if (!table.isEmpty()) out.append("\n\n").append(table);
                    return out.toString();
                }
                out.append(r.get("message"));
                if (r.get("suggestions") instanceof List<?> sug && !sug.isEmpty())
                    out.append("\n\nPrueba con: ").append(String.join(" · ", sug.stream().limit(4).map(s -> "«" + s + "»").toList()));
            } catch (RuntimeException e) {
                out.append("No pude calcular esa respuesta con los datos de la app.");
            }
        }
        if (withCapsules && u != null && u.has(Permissions.CAPSULES_VIEW)) {
            String c = capsuleAnswer(u, n);
            if (c != null) return out.length() == 0 ? c : out + "\n\n" + c;
        }
        if (out.length() == 0) out.append("Sin la IA completa solo puedo responder preguntas sobre los datos de una app o de tus cápsulas, por ejemplo: ")
                .append(examples(appId)).append('.');
        return out.toString();
    }

    /** Cápsulas: si la pregunta nombra una, la describe; si pregunta por las cápsulas, las lista. */
    private String capsuleAnswer(UserRecord u, String n) {
        try {
            List<Map<String, Object>> caps = capsules.list(u);
            for (Map<String, Object> c : caps) {
                String name = String.valueOf(c.get("name"));
                if (n.contains(norm(name))) return capsules.describeForAgent(u, String.valueOf(c.get("id")));
            }
            if (n.contains("capsul")) {
                if (caps.isEmpty()) return "No tienes cápsulas que puedas ver.";
                StringBuilder s = new StringBuilder("Tienes ").append(caps.size()).append(caps.size() == 1 ? " cápsula:" : " cápsulas:");
                for (Map<String, Object> c : caps.stream().limit(15).toList())
                    s.append("\n• ").append(c.get("name")).append(": ").append(c.get("rows")).append(" filas, ").append(c.get("columns"))
                     .append(" columnas, v").append(c.get("current_version"));
                return s.append("\n\nNombra una cápsula para ver sus campos.").toString();
            }
        } catch (RuntimeException ignored) { /* sin cápsulas visibles */ }
        return null;
    }

    private String examples(String appId) {
        return appId != null && !appId.isBlank() ? "«¿cuántos registros hay?», «total por región» o «top 5 por ventas»"
                : "«¿qué cápsulas tengo?» o «describe la cápsula Ventas»";
    }

    /** Resultado por grupos como lista legible (máx. 10). */
    private static String table(Object result) {
        if (!(result instanceof Map<?, ?> r) || !(r.get("labels") instanceof List<?> labels) || !(r.get("values") instanceof List<?> vals)) return "";
        NumberFormat nf = NumberFormat.getNumberInstance(Locale.forLanguageTag("es-CO"));
        nf.setMaximumFractionDigits(2);
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < Math.min(10, Math.min(labels.size(), vals.size())); i++)
            s.append(i == 0 ? "" : "\n").append("• ").append(labels.get(i)).append(": ")
             .append(vals.get(i) instanceof Number x ? nf.format(x.doubleValue()) : String.valueOf(vals.get(i)));
        return s.toString();
    }

    private static String norm(String s) {
        return Normalizer.normalize(s == null ? "" : s, Normalizer.Form.NFD).replaceAll("\\p{M}", "")
                .toLowerCase(Locale.ROOT).replaceAll("[¿?¡!.,;:]", " ").replaceAll("\\s+", " ").trim();
    }
}
