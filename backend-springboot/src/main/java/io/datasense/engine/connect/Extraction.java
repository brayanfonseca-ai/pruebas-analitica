package io.datasense.engine.connect;

import io.datasense.engine.DataFrame;
import io.datasense.engine.transform.DataTransform;

import java.text.NumberFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Extracción desde una conexión + transformaciones previas a la carga (params.transform).
 *
 * <p><b>Máximo de filas por extracción</b> ({@code datasense.connections.max-rows}, 200.000 por defecto): una tabla
 * de millones de filas tarda horas en bajar y no cabe en memoria. Antes de traer «todas las filas» se cuentan en el
 * origen (segundos en Athena o SQL); si superan el máximo, se avisa sin descargar nada. Lo usan las cargas en una
 * app, las cápsulas y el script de carga.</p>
 */
public final class Extraction {

    private static final Set<String> SQL = Set.of("athena", "postgres", "redshift", "mysql", "mariadb", "sqlserver", "oracle");
    private static volatile long maxRows = 200_000;

    private Extraction() {}

    /** Lo fija {@link ConnectionExecutors} al arrancar con el valor de la configuración. */
    static void maxRows(long value) { maxRows = Math.max(1_000, value); }

    public static long maxRows() { return maxRows; }

    public static DataTransform.Result load(ConnectionExecutor exec, Map<String, Object> config, Map<String, Object> params) throws Exception {
        Map<String, Object> p = limited(exec, config, params);
        DataFrame raw = exec.load(config, p);
        if (raw == null) return null;
        if (raw.rowCount() > maxRows) throw new IllegalArgumentException(tooMany(-1));
        DataTransform.Spec spec = DataTransform.from(p.get("transform"));
        if (spec.isEmpty()) return new DataTransform.Result(raw, List.of(), raw.rowCount(), raw.rowCount());
        return DataTransform.apply(raw, spec);
    }

    /**
     * Valida el máximo antes de extraer: con «primeras N» o «muestra», N no puede superarlo; con «todas», cuenta en
     * el origen. Si el conector SQL no pudo contar, se pide una fila de más para detectar el exceso sin bajar millones.
     */
    static Map<String, Object> limited(ConnectionExecutor exec, Map<String, Object> config, Map<String, Object> params) {
        Map<String, Object> p = params == null ? new LinkedHashMap<>() : new LinkedHashMap<>(params);
        // Big data no se trae a memoria: lo carga BigLoadService por segmentos (sin esta guarda bajaría la tabla entera).
        if ("big".equals(LoadScripts.mode(p)))
            throw new IllegalArgumentException("El modo big data carga la tabla completa por segmentos en segundo plano (POST /big-load); no se puede traer en memoria.");
        if ("direct".equals(LoadScripts.mode(p)))
            throw new IllegalArgumentException("El modo consulta directa no descarga filas: la tabla se registra con su esquema y cada objeto consulta Athena.");
        long total = check(exec, config, p);
        if ("all".equals(LoadScripts.mode(p)) && total < 0 && SQL.contains(exec.type())) {
            p.put("mode", "partial");
            p.put("limit", maxRows + 1);
        }
        return p;
    }

    /**
     * Comprueba el máximo sin extraer. Devuelve cuántas filas traería «todas las filas» ({@code -1} si no aplica o el
     * conector no sabe contar). Lanza {@link IllegalArgumentException} con el aviso si se pasa.
     */
    public static long check(ConnectionExecutor exec, Map<String, Object> config, Map<String, Object> params) {
        Map<String, Object> p = params == null ? Map.of() : params;
        if (!"all".equals(LoadScripts.mode(p))) {
            int n = LoadScripts.limit(p);
            if (n > maxRows) throw new IllegalArgumentException("Pediste " + fmt(n) + " filas y el máximo por extracción es " + fmt(maxRows)
                    + ". Baja el número de filas o trae un periodo con una consulta SQL propia.");
            return -1;
        }
        long total;
        try { total = exec.count(config, p); } catch (Exception e) { total = -1; }
        if (total > maxRows) throw new IllegalArgumentException(tooMany(total));
        return total;
    }

    /** Aviso para la persona: cuántas filas hay, cuál es el máximo y cómo traer menos. */
    public static String tooMany(long total) {
        return (total > 0 ? "La extracción trae " + fmt(total) + " filas" : "La extracción trae más de " + fmt(maxRows) + " filas")
                + " y el máximo de una carga normal es " + fmt(maxRows) + ". Para traerla completa elige el modo «Big data: toda la tabla "
                + "por segmentos (sin límite)»; también puedes traer solo las primeras N filas o un periodo con una consulta SQL propia.";
    }

    static String fmt(long n) { return NumberFormat.getIntegerInstance(Locale.forLanguageTag("es-CO")).format(n); }
}
