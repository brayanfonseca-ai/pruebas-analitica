package io.datasense.engine.connect;

import com.fasterxml.jackson.databind.JsonNode;

import io.datasense.engine.DataFrame;
import io.datasense.engine.TableReader;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Conector REAL a OneDrive / SharePoint (Microsoft 365) vía Microsoft Graph, con credenciales de aplicación
 * (Microsoft Entra ID, «client credentials»). Un mismo ejecutor atiende los conectores {@code onedrive} y
 * {@code sharepoint}: cambia solo qué datos de la unidad son obligatorios.
 *
 * <ul>
 *   <li>{@code test}: pide el token, resuelve la unidad y lista la carpeta configurada.</li>
 *   <li>{@code browse}: {@code {path?}} → carpetas y archivos (CSV/TSV/TXT/Excel) de esa carpeta.</li>
 *   <li>{@code load}: {@code {key}} = ruta del archivo desde la raíz de la unidad; se descarga y se lee con
 *       {@link TableReader}, igual que un archivo subido o un objeto de S3.</li>
 * </ul>
 * Si la conexión define {@code folder}, solo se puede explorar y cargar lo que cuelga de esa carpeta.
 */
public class MsGraphExecutor implements ConnectionExecutor {

    private final String connector;
    private final MsGraphClient client;

    public MsGraphExecutor(String connector) {
        this(connector, new MsGraphClient());
    }

    MsGraphExecutor(String connector, MsGraphClient client) {
        this.connector = connector;
        this.client = client;
    }

    @Override
    public String type() {
        return connector;
    }

    @Override
    public ExecResult test(Map<String, Object> config) {
        try {
            MsGraphClient.Conn c = MsGraphClient.Conn.from(config, connector);
            MsGraphClient.Drive d = client.drive(c);
            List<JsonNode> items = client.children(c, d, c.folder());
            long files = items.stream().filter(n -> !n.has("folder") && supported(n.path("name").asText())).count();
            Map<String, Object> details = new LinkedHashMap<>();
            details.put("unidad", d.name());
            if (!d.type().isBlank()) details.put("tipo", d.type());
            details.put("archivosCompatibles", files);
            return ExecResult.ok("Conexión Microsoft 365 correcta: unidad «" + d.name() + "»"
                    + (c.folder().isBlank() ? "" : ", carpeta «" + c.folder() + "»") + ". Elementos: " + items.size()
                    + " (archivos CSV/Excel: " + files + ").", details);
        } catch (Exception e) {
            return ExecResult.fail(message(e));
        }
    }

    @Override
    public Map<String, Object> browse(Map<String, Object> config, Map<String, Object> params) {
        MsGraphClient.Conn c = MsGraphClient.Conn.from(config, connector);
        Map<String, Object> p = params == null ? Map.of() : params;
        String path = p.get("path") == null || String.valueOf(p.get("path")).isBlank() ? c.folder() : MsGraphClient.normalizePath(String.valueOf(p.get("path")));
        if (!MsGraphClient.within(c.folder(), path))
            throw new IllegalArgumentException("Esa carpeta queda fuera de la carpeta configurada en la conexión («" + c.folder() + "»).");
        MsGraphClient.Drive d = client.drive(c);
        List<Map<String, Object>> items = new ArrayList<>();
        for (JsonNode n : client.children(c, d, path)) {
            String name = n.path("name").asText("");
            boolean folder = n.has("folder");
            if (name.isEmpty() || (!folder && !supported(name))) continue;
            Map<String, Object> it = new LinkedHashMap<>();
            it.put("name", path.isEmpty() ? name : path + "/" + name);   // ruta completa = lo que se manda como key
            it.put("label", name);
            it.put("folder", folder);
            it.put("type", folder ? "Carpeta" : kind(name));
            if (folder) it.put("children", n.path("folder").path("childCount").asInt(0));
            else it.put("size", n.path("size").asLong(0));
            it.put("modified", n.path("lastModifiedDateTime").asText(""));
            items.add(it);
        }
        items.sort(Comparator.comparing((Map<String, Object> m) -> !Boolean.TRUE.equals(m.get("folder")))
                .thenComparing(m -> String.valueOf(m.get("label")).toLowerCase(Locale.ROOT)));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("level", "folder");
        out.put("drive", d.name());
        out.put("path", path);
        boolean atTop = path.equalsIgnoreCase(c.folder());
        out.put("parent", atTop ? null : (path.contains("/") ? path.substring(0, path.lastIndexOf('/')) : ""));
        out.put("root", c.folder());
        out.put("items", items);
        return out;
    }

    @Override
    public DataFrame load(Map<String, Object> config, Map<String, Object> params) throws Exception {
        MsGraphClient.Conn c = MsGraphClient.Conn.from(config, connector);
        Map<String, Object> p = params == null ? Map.of() : params;
        String raw = AwsSupport.str(p.get("key"));
        if (raw.isBlank()) raw = AwsSupport.str(p.get("path"));
        if (raw.isBlank()) raw = AwsSupport.str(p.get("object"));
        String key = MsGraphClient.normalizePath(raw);
        if (key.isEmpty()) throw new IllegalArgumentException("Indica el archivo en 'key' (ruta desde la raíz de la unidad, por ejemplo Documentos/ventas.xlsx).");
        if (!MsGraphClient.within(c.folder(), key))
            throw new IllegalArgumentException("El archivo queda fuera de la carpeta configurada en la conexión («" + c.folder() + "»).");
        TableReader.requireSupported(key);
        MsGraphClient.Drive d = client.drive(c);
        byte[] bytes = client.download(c, d, key);
        return TableReader.read(bytes, key.substring(key.lastIndexOf('/') + 1));
    }

    /** Valida la configuración al crear la conexión (sin llamar a Microsoft). Devuelve el motivo, o {@code null} si es válida. */
    public static String validate(String connector, Map<String, Object> config) {
        try {
            MsGraphClient.Conn.from(config, connector);
            return null;
        } catch (IllegalArgumentException e) {
            return e.getMessage();
        }
    }

    private static boolean supported(String name) {
        return TableReader.EXTENSIONS.contains(TableReader.extension(name));
    }

    private static String kind(String name) {
        return TableReader.isExcel(name) ? "Excel" : "CSV";
    }

    /** Mensaje para la persona: el de Graph/validación tal cual (ya en español y sin secretos). */
    static String message(Exception e) {
        String m = e.getMessage();
        return m == null || m.isBlank() ? "Error al hablar con Microsoft 365 (" + e.getClass().getSimpleName() + ")." : m;
    }
}
