package io.datasense.engine.connect;

import io.datasense.engine.DataFrame;

import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVParser;
import org.apache.commons.csv.CSVRecord;

import java.io.IOException;
import java.io.Reader;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Ejecuta el SELECT de una sentencia {@code CREATE TABLE … AS SELECT …} del script con un motor SQL completo (DuckDB en
 * memoria): JOIN, GROUP BY, ORDER BY, funciones de ventana, PIVOT, y una tabla que se lee a sí misma
 * ({@code CREATE OR REPLACE TABLE t AS SELECT *, … FROM t}). Las tablas que el SELECT nombra se cargan desde su CSV con
 * tipos inferidos con cuidado (un código con ceros a la izquierda sigue siendo texto). Una vez cargadas, se bloquea el
 * acceso a archivos: el SELECT del script solo ve las tablas del modelo.
 */
public final class ScriptDuck {

    private ScriptDuck() {}

    private static final Pattern READ_FILE = Pattern.compile("(?is)read_file\\s*\\(\\s*'lib://DataFiles/((?:[^']|'')+?)\\.csv'\\s*\\)");
    private static final Pattern START = Pattern.compile("(?is)^\\s*\\(*\\s*(SELECT|WITH|PIVOT|UNPIVOT|FROM)\\b.*");

    /**
     * @param select    el SELECT (sin el CREATE ni el «;»)
     * @param tablePath CSV vigente de una tabla del modelo por nombre (null si no existe)
     * @param filePath  CSV al que apunta {@code read_file('lib://DataFiles/<nombre>.csv')} (el dato de origen), null si no existe
     * @param names     nombres de las tablas del modelo que el SELECT puede nombrar
     */
    public static DataFrame run(String select, Function<String, Path> tablePath, Function<String, Path> filePath, Collection<String> names) {
        String sel = ScriptSql.stripComments(select).trim();
        if (!START.matcher(sel).matches()) throw new IllegalArgumentException("la sentencia debe empezar con SELECT.");
        Map<String, Path> load = new LinkedHashMap<>();
        // read_file('lib://DataFiles/x.csv') → la tabla x (su dato de origen)
        Matcher rf = READ_FILE.matcher(sel);
        StringBuilder sb = new StringBuilder();
        while (rf.find()) {
            String n = rf.group(1).replace("''", "'");
            Path p = filePath.apply(n);
            if (p == null) throw new IllegalArgumentException("no encuentro el archivo «" + n + ".csv» de DataFiles entre los datos de la app");
            load.put("\u0001" + n, p);
            rf.appendReplacement(sb, Matcher.quoteReplacement(ident("\u0001" + n)));
        }
        rf.appendTail(sb);
        sel = sb.toString();
        for (String n : names) {
            if (load.containsKey(n)) continue;
            Pattern occ = Pattern.compile("(?i)(?<![\\p{L}\\w])\"?" + Pattern.quote(n) + "\"?(?![\\p{L}\\w])");
            if (!occ.matcher(sel).find()) continue;
            Path p = tablePath.apply(n);
            if (p != null && Files.exists(p)) load.put(n, p);
        }
        // «\u0001x» es la tabla de origen de read_file; se llama «__src_x» dentro del motor para no chocar con la tabla del modelo
        sel = sel.replace("\"\u0001", "\"__src_");
        try (Connection c = DriverManager.getConnection("jdbc:duckdb:"); Statement st = c.createStatement()) {
            for (var e : load.entrySet()) {
                String key = e.getKey();
                String name = key.startsWith("\u0001") ? "__src_" + key.substring(1) : key;
                st.execute("CREATE TABLE " + ident(name) + " AS SELECT * FROM " + readCsv(e.getValue()));
            }
            st.execute("SET enable_external_access=false");
            st.execute("SET lock_configuration=true");
            try (ResultSet rs = st.executeQuery(tryCast(sel))) {
                return toFrame(rs);
            }
        } catch (SQLException ex) {
            throw new IllegalArgumentException(clean(ex.getMessage()));
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }

    private static String clean(String m) {
        if (m == null) return "error al ejecutar la sentencia";
        String s = m.replaceFirst("^(?:Binder|Parser|Catalog|Conversion|Invalid Input|Not implemented|Out of Range|Constraint|IO) Error:\\s*", "");
        int nl = s.indexOf('\n');
        return (nl > 0 ? s.substring(0, nl) : s).trim();
    }

    static String ident(String n) { return "\"" + n.replace("\"", "\"\"") + "\""; }

    private static String lit(String s) { return "'" + s.replace("'", "''") + "'"; }

    /** {@code CAST(x AS T)} → {@code TRY_CAST}: un valor que no se convierte queda vacío en vez de frenar toda la carga. */
    static String tryCast(String sql) {
        StringBuilder b = new StringBuilder();
        boolean q = false, dq = false;
        for (int i = 0; i < sql.length(); i++) {
            char ch = sql.charAt(i);
            if (ch == '\'' && !dq) q = !q;
            else if (ch == '"' && !q) dq = !dq;
            else if (!q && !dq && (ch == 'c' || ch == 'C') && sql.regionMatches(true, i, "CAST", 0, 4)
                    && (i == 0 || !(Character.isLetterOrDigit(sql.charAt(i - 1)) || sql.charAt(i - 1) == '_'))) {
                int j = i + 4;
                while (j < sql.length() && Character.isWhitespace(sql.charAt(j))) j++;
                if (j < sql.length() && sql.charAt(j) == '(') b.append("TRY_");
            }
            b.append(ch);
        }
        return b.toString();
    }

    /* ------------------------------ lectura del CSV con tipos ------------------------------ */

    private static final Pattern INT = Pattern.compile("-?(?:0|[1-9]\\d{0,17})");
    private static final Pattern DEC = Pattern.compile("-?(?:0|[1-9]\\d{0,17})?\\.\\d+(?:[eE][-+]?\\d+)?");
    private static final Pattern DATE = Pattern.compile("\\d{4}-\\d{2}-\\d{2}");
    private static final Pattern TS = Pattern.compile("\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}:\\d{2}");
    private static final DateTimeFormatter TSF = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

    private static String readCsv(Path p) throws IOException {
        List<String> headers;
        int n;
        boolean[] anyInt, anyDec, anyDate, anyTs, bad;
        int[] seen;
        try (Reader r = Files.newBufferedReader(p, StandardCharsets.UTF_8);
             CSVParser parser = CSVParser.parse(r, CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build())) {
            headers = new ArrayList<>(parser.getHeaderNames());
            n = headers.size();
            // por columna: ¿todos sus valores caben en el tipo?  [0]=BIGINT [1]=DOUBLE [2]=DATE [3]=TIMESTAMP
            boolean[][] ok = new boolean[4][n];
            for (boolean[] a : ok) java.util.Arrays.fill(a, true);
            seen = new int[n];
            boolean[] anyDecimalPoint = new boolean[n];
            for (CSVRecord rec : parser) {
                for (int i = 0; i < n && i < rec.size(); i++) {
                    String v = rec.get(i);
                    if (v == null || v.isEmpty()) continue;
                    seen[i]++;
                    boolean isInt = INT.matcher(v).matches(), isDec = !isInt && DEC.matcher(v).matches();
                    if (ok[0][i] && !isInt) ok[0][i] = false;
                    if (ok[1][i] && !(isInt || isDec)) ok[1][i] = false;
                    if (ok[1][i] && isDec) anyDecimalPoint[i] = true;
                    if (ok[2][i]) { if (!DATE.matcher(v).matches() || !validDate(v)) ok[2][i] = false; }
                    if (ok[3][i]) { if (!TS.matcher(v).matches() || !validTs(v)) ok[3][i] = false; }
                }
            }
            anyInt = ok[0]; anyDec = ok[1]; anyDate = ok[2]; anyTs = ok[3]; bad = anyDecimalPoint;
        }
        StringBuilder cols = new StringBuilder("{");
        for (int i = 0; i < n; i++) {
            String t = seen[i] == 0 ? "VARCHAR" : anyInt[i] ? "BIGINT" : anyDec[i] ? "DOUBLE" : anyDate[i] ? "DATE" : anyTs[i] ? "TIMESTAMP" : "VARCHAR";
            if (i > 0) cols.append(", ");
            cols.append(lit(headers.get(i))).append(": ").append(lit(t));
        }
        cols.append('}');
        return "read_csv(" + lit(p.toAbsolutePath().toString().replace('\\', '/')) + ", header=true, delim=',', quote='\"', escape='\"', nullstr='', columns="
                + cols + ", auto_detect=false)";
    }

    private static boolean validDate(String v) { try { LocalDate.parse(v); return true; } catch (RuntimeException e) { return false; } }

    private static boolean validTs(String v) { try { LocalDateTime.parse(v.replace('T', ' '), TSF); return true; } catch (RuntimeException e) { return false; } }

    /* ------------------------------ resultado ------------------------------ */

    private static DataFrame toFrame(ResultSet rs) throws SQLException {
        ResultSetMetaData md = rs.getMetaData();
        int n = md.getColumnCount();
        List<String> cols = new ArrayList<>(n);
        boolean[] real = new boolean[n];
        for (int i = 1; i <= n; i++) {
            cols.add(md.getColumnLabel(i));
            String t = md.getColumnTypeName(i).toUpperCase(Locale.ROOT);
            real[i - 1] = t.startsWith("DOUBLE") || t.startsWith("FLOAT") || t.startsWith("DECIMAL");
        }
        List<List<String>> rows = new ArrayList<>();
        while (rs.next()) {
            List<String> row = new ArrayList<>(n);
            for (int i = 1; i <= n; i++) {
                String v;
                if (real[i - 1]) {
                    // números reales sin notación científica ni «.0» sobrante (igual que el resto del motor)
                    Object o = rs.getObject(i);
                    v = o == null ? null : o instanceof java.math.BigDecimal bd ? bd.stripTrailingZeros().toPlainString()
                            : io.datasense.engine.transform.RowExpression.format(((Number) o).doubleValue());
                } else v = rs.getString(i);
                row.add(v == null ? "" : v);
            }
            rows.add(row);
        }
        return new DataFrame(cols, rows);
    }
}
