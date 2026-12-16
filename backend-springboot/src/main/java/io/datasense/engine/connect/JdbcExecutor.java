package io.datasense.engine.connect;

import io.datasense.engine.DataFrame;
import io.datasense.gateway.GatewayService;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.Properties;

/**
 * Conector REAL a bases de datos vía JDBC, parametrizable por motor (postgres,
 * mysql, mariadb, sqlserver, oracle, redshift). {@code test()} abre la conexión
 * con un loginTimeout corto y ejecuta 'SELECT 1'; {@code load()} ejecuta la
 * query/tabla indicada y mapea el ResultSet a un {@link DataFrame} (todo a
 * texto). Un host inválido produce un error de conexión JDBC real (no una
 * validación de campos).
 *
 * <p><b>SQL Server</b>: acepta {@code SERVIDOR\INSTANCIA} y {@code servidor,puerto} en el host, cifrado configurable,
 * autenticación SQL o de Windows (NTLM) y traduce los fallos habituales a mensajes en español. Si la conexión trae
 * {@code gatewayId}, NINGUNA operación sale de PROTHEO hacia la base de datos: se delega en el gateway de datos
 * instalado en la red del cliente ({@link GatewayService}).</p>
 */
public class JdbcExecutor implements ConnectionExecutor {

    private final String connector;
    private final GatewayService gateways;

    public JdbcExecutor(String connector, GatewayService gateways) {
        this.connector = connector;
        this.gateways = gateways;
    }

    @Override
    public String type() {
        return connector;
    }

    /* ------------------------------------------------------------------ URL y conexión directa */

    /** Datos de red de SQL Server ya separados (host, puerto, instancia). */
    record SqlServerTarget(String host, String port, String instance) {}

    /** Admite {@code HOST\INSTANCIA}, {@code HOST,PUERTO}, {@code tcp:HOST} y {@code HOST:PUERTO}; lo escrito en los campos manda. */
    static SqlServerTarget sqlServerTarget(Map<String, Object> config) {
        String host = AwsSupport.str(config.get("host")).trim();
        String port = AwsSupport.str(config.get("port")).trim();
        String instance = AwsSupport.str(config.get("instance")).trim();
        if (host.regionMatches(true, 0, "tcp:", 0, 4)) host = host.substring(4).trim();
        int bs = host.indexOf('\\');
        if (bs > 0) {
            if (instance.isBlank()) instance = host.substring(bs + 1).trim();
            host = host.substring(0, bs).trim();
        }
        int comma = host.indexOf(',');
        if (comma > 0) {
            if (port.isBlank()) port = host.substring(comma + 1).trim();
            host = host.substring(0, comma).trim();
        }
        if (host.indexOf(':') > 0 && host.indexOf(':') == host.lastIndexOf(':')) { // host:puerto (no IPv6)
            if (port.isBlank()) port = host.substring(host.indexOf(':') + 1).trim();
            host = host.substring(0, host.indexOf(':')).trim();
        }
        return new SqlServerTarget(host, port, instance);
    }

    private static boolean flag(Object v, boolean fallback) {
        if (v == null || String.valueOf(v).isBlank()) return fallback;
        String s = String.valueOf(v).trim().toLowerCase();
        return s.equals("true") || s.equals("1") || s.equals("yes") || s.equals("si") || s.equals("sí");
    }

    /** Valor de propiedad JDBC seguro: entre llaves si trae ';' o '}' para que no pueda inyectar otras propiedades. */
    private static String prop(String v) {
        return v.matches("[A-Za-z0-9_.$ -]*") ? v : "{" + v.replace("}", "}}") + "}";
    }

    private String buildUrl(Map<String, Object> config) {
        String host = AwsSupport.str(config.get("host"));
        String port = AwsSupport.str(config.get("port"));
        String database = AwsSupport.str(config.get("database"));
        switch (connector) {
            case "postgres":
                return "jdbc:postgresql://" + host + ":" + def(port, "5432") + "/" + database;
            case "redshift":
                // Reutiliza el driver de PostgreSQL (jdbc:postgresql) salvo URL explícita.
                return "jdbc:postgresql://" + host + ":" + def(port, "5439") + "/" + database;
            case "mysql":
            case "mariadb":
                return "jdbc:mysql://" + host + ":" + def(port, "3306") + "/" + database;
            case "sqlserver": {
                SqlServerTarget t = sqlServerTarget(config);
                StringBuilder u = new StringBuilder("jdbc:sqlserver://").append(t.host());
                // Con instancia nombrada y sin puerto, el driver pregunta el puerto al servicio SQL Browser (UDP 1434).
                if (!t.port().isBlank() || t.instance().isBlank()) u.append(':').append(def(t.port(), "1433"));
                if (!t.instance().isBlank() && t.port().isBlank()) u.append(";instanceName=").append(prop(t.instance()));
                u.append(";databaseName=").append(prop(database));
                u.append(";encrypt=").append(flag(config.get("encrypt"), true));
                u.append(";trustServerCertificate=").append(flag(config.get("trustServerCertificate"), true));
                u.append(";loginTimeout=8;applicationName=PROTHEO");
                if ("windows".equals(AwsSupport.str(config.get("authType")))) {
                    // Autenticación de Windows sin librerías nativas (NTLM en Java): requiere dominio, usuario y contraseña.
                    u.append(";integratedSecurity=true;authenticationScheme=NTLM");
                    String domain = AwsSupport.str(config.get("domain")).trim();
                    if (!domain.isBlank()) u.append(";domain=").append(prop(domain));
                }
                return u.toString();
            }
            case "oracle":
                return "jdbc:oracle:thin:@" + host + ":" + def(port, "1521") + "/" + database;
            default:
                throw new IllegalArgumentException("Motor JDBC no soportado: " + connector);
        }
    }

    private static String def(String v, String fallback) {
        return v == null || v.isBlank() ? fallback : v;
    }

    private Connection open(Map<String, Object> config) throws SQLException {
        String url = buildUrl(config);
        String user = AwsSupport.str(config.get("username"));
        if (user.isBlank()) user = AwsSupport.str(config.get("user"));
        String password = AwsSupport.str(config.get("password"));
        Properties props = new Properties();
        if (!user.isBlank()) props.setProperty("user", user);
        if (!password.isBlank()) props.setProperty("password", password);
        DriverManager.setLoginTimeout(8);
        try {
            return DriverManager.getConnection(url, props);
        } catch (SQLException e) {
            throw new SQLException(friendly(e, config), e.getSQLState(), e.getErrorCode(), e);
        }
    }

    /* ------------------------------------------------------------------ mensajes en español */

    /** Traduce los fallos habituales de SQL Server a una causa y una acción; el resto conserva el mensaje real del motor. */
    String friendly(SQLException e, Map<String, Object> config) {
        String raw = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
        raw = raw.replaceAll("\\s*ClientConnectionId:[\\w-]+", "").replace('\n', ' ').trim();
        if (!"sqlserver".equals(connector)) return "Error de conexión JDBC (" + connector + "): " + raw;
        SqlServerTarget t = sqlServerTarget(config);
        String where = t.host() + (t.instance().isBlank() ? ":" + def(t.port(), "1433") : "\\" + t.instance());
        String low = raw.toLowerCase();
        String user = AwsSupport.str(config.get("username"));
        String why;
        // «Cannot open database … The login failed.» contiene «login failed»: se evalúa primero para no culpar a la contraseña.
        if (low.contains("cannot open database")) {
            why = "La base de datos «" + AwsSupport.str(config.get("database")) + "» no existe en el servidor o el usuario «" + user + "» no tiene permiso para abrirla.";
        } else if (low.contains("login failed")) {
            why = "SQL Server rechazó el inicio de sesión de «" + user + "»: usuario o contraseña incorrectos. "
                    + "Si el servidor solo admite autenticación de Windows, elige «Autenticación de Windows».";
        } else if (low.contains("unknownhostexception") || low.contains("no such host") || low.contains("name or service not known")
                || low.contains("could not be resolved")) {
            why = "El nombre «" + t.host() + "» no se resuelve desde el servidor de PROTHEO. Si SQL Server está en la red interna del cliente, "
                    + "PROTHEO no lo ve: instala un gateway de datos y elige «Conectar vía gateway».";
        } else if (low.contains("named instance") || low.contains("sql server browser") || (!t.instance().isBlank() && low.contains("instance"))) {
            // Va antes que los fallos de red: el driver informa la instancia no encontrada como «Receive timed out» del UDP 1434.
            why = "No se encontró la instancia «" + t.instance() + "» en " + t.host() + ". El servicio SQL Server Browser (UDP 1434) no responde: "
                    + "escribe el puerto fijo de la instancia (SERVIDOR,PUERTO o el campo Puerto) o revisa el nombre de la instancia.";
        } else if (low.contains("connection refused") || low.contains("timed out") || low.contains("connect timed out")
                || low.contains("no route to host") || low.contains("network is unreachable")) {
            why = "No se pudo abrir la conexión con " + where + " desde el servidor de PROTHEO (puerto cerrado, firewall o servidor apagado). "
                    + "Si SQL Server está en la red interna del cliente, instala un gateway de datos y elige «Conectar vía gateway».";
        } else if (low.contains("pkix") || low.contains("certificate") || low.contains("trust anchor")) {
            why = "El certificado TLS del servidor no es de confianza. Activa «Confiar en el certificado del servidor» o instala un certificado válido.";
        } else if (low.contains("tls10") || low.contains("tls11") || low.contains("protocol version") || low.contains("ssl")) {
            why = "El servidor solo ofrece una versión antigua de TLS que Java rechaza. Desactiva «Cifrar la conexión» o actualiza SQL Server.";
        } else if (low.contains("ntlm") || low.contains("integratedsecurity") || low.contains("authentication")) {
            why = "Falló la autenticación de Windows: revisa dominio, usuario y contraseña.";
        } else {
            why = "No se pudo conectar a SQL Server en " + where + ".";
        }
        return why + " (Detalle del servidor: " + (raw.length() > 300 ? raw.substring(0, 300) + "…" : raw) + ")";
    }

    private static String text(Object v) {
        if (v == null) return null;
        if (v instanceof byte[] b) return "0x" + HexFormat.of().withUpperCase().formatHex(b);
        // Timestamp.toString() añade «.0» a las horas exactas; se quita para que directo y gateway den el mismo texto.
        if (v instanceof java.sql.Timestamp ts) { String s = ts.toString(); return s.endsWith(".0") ? s.substring(0, s.length() - 2) : s; }
        return String.valueOf(v);
    }

    /* ------------------------------------------------------------------ gateway */

    private String gatewayId(Map<String, Object> config) {
        return AwsSupport.str(config.get("gatewayId")).trim();
    }

    private void requireGatewayDriver(String gid) {
        if (!"sqlserver".equals(connector))
            throw new IllegalArgumentException("El gateway de datos admite por ahora solo Microsoft SQL Server.");
        if (gateways == null) throw new IllegalStateException("El servicio de gateways no está disponible.");
    }

    /* ------------------------------------------------------------------ ConnectionExecutor */

    @Override
    public ExecResult test(Map<String, Object> config) {
        String host = AwsSupport.str(config.get("host"));
        if (host.isBlank()) return ExecResult.fail("Falta el host de la base de datos.");
        String gid = gatewayId(config);
        if (!gid.isBlank()) {
            try {
                requireGatewayDriver(gid);
                Map<String, Object> d = gateways.call(gid, "test", config, Map.of());
                String v = AwsSupport.str(d.get("serverVersion"));
                return ExecResult.ok("Conexión SQL Server correcta vía gateway" + (v.isBlank() ? "." : ": " + v), d);
            } catch (GatewayService.GatewayException | IllegalArgumentException | IllegalStateException e) {
                return ExecResult.fail(e.getMessage());
            }
        }
        boolean mssql = "sqlserver".equals(connector);
        try (Connection c = open(config);
             Statement st = c.createStatement();
             ResultSet rs = st.executeQuery(mssql ? "SELECT @@VERSION" : "SELECT 1")) {
            rs.next();
            if (mssql) {
                String v = String.valueOf(rs.getString(1)).split("\n")[0].trim();
                return ExecResult.ok("Conexión SQL Server correcta: " + v);
            }
            return ExecResult.ok("Conexión " + connector + " correcta: 'SELECT 1' respondió.");
        } catch (SQLException e) {
            return ExecResult.fail(e.getMessage());
        } catch (Exception e) {
            return ExecResult.fail(S3Executor.awsMessage(e));
        }
    }

    @Override
    public DataFrame load(Map<String, Object> config, Map<String, Object> params) throws Exception {
        Map<String, Object> p = params == null ? Map.of() : params;
        if (AwsSupport.str(p.get("query")).isBlank() && AwsSupport.str(p.get("table")).isBlank()) {
            throw new IllegalArgumentException("Indica 'query' o 'table' para cargar desde " + connector + ".");
        }
        // Mismo SQL que muestra el script: modo (todo/parcial/muestra) + poda de columnas.
        String query = LoadScripts.sqlFor(connector, config, p);
        int maxRows = 0;
        try { maxRows = Math.max(0, Integer.parseInt(AwsSupport.str(p.get("maxRows")).trim())); } catch (Exception ignored) {}
        String gid = gatewayId(config);
        if (!gid.isBlank()) {
            requireGatewayDriver(gid);
            // Tope duro: nunca se trae más de «máximo por extracción + 1» (la fila de más delata el exceso).
            long cap = maxRows > 0 ? maxRows : Extraction.maxRows() + 1;
            return gateways.query(gid, config, query, cap).toFrame();
        }
        try (Connection c = open(config);
             Statement st = c.createStatement()) {
            if (maxRows > 0) st.setMaxRows(maxRows);
            st.setFetchSize(5000);
            ResultSet rs = st.executeQuery(query);
            ResultSetMetaData md = rs.getMetaData();
            int n = md.getColumnCount();
            List<String> columns = new ArrayList<>(n);
            for (int i = 1; i <= n; i++) columns.add(md.getColumnLabel(i));
            List<List<String>> rows = new ArrayList<>();
            while (rs.next()) {
                List<String> row = new ArrayList<>(n);
                for (int i = 1; i <= n; i++) row.add(text(rs.getObject(i)));
                rows.add(row);
            }
            rs.close();
            return new DataFrame(columns, rows);
        }
    }

    /**
     * Big data: ejecuta la extracción completa (sin tope de filas) y entrega las filas por lotes a {@code sink}, sin
     * juntarlas en memoria. Directo con un cursor JDBC (fetchSize 5000) o, si la conexión trae {@code gatewayId}, por el
     * gateway. Devuelve el total de filas leídas.
     */
    public long stream(Map<String, Object> config, Map<String, Object> params, RowSink sink) throws Exception {
        Map<String, Object> p = new java.util.LinkedHashMap<>(params == null ? Map.of() : params);
        if (AwsSupport.str(p.get("query")).isBlank() && AwsSupport.str(p.get("table")).isBlank())
            throw new IllegalArgumentException("Indica 'query' o 'table' para cargar desde " + connector + ".");
        p.put("mode", "big");
        String query = LoadScripts.sqlFor(connector, config, p);
        String gid = gatewayId(config);
        if (!gid.isBlank()) {
            requireGatewayDriver(gid);
            return gateways.stream(gid, config, query, sink);
        }
        try (Connection c = open(config)) {
            // PostgreSQL/Redshift solo usan cursor (sin traer todo a memoria) dentro de una transacción.
            if (connector.equals("postgres") || connector.equals("redshift")) c.setAutoCommit(false);
            try (Statement st = c.createStatement(ResultSet.TYPE_FORWARD_ONLY, ResultSet.CONCUR_READ_ONLY)) {
                st.setFetchSize(connector.equals("mysql") || connector.equals("mariadb") ? Integer.MIN_VALUE : 5000);
                try (ResultSet rs = st.executeQuery(query)) {
                    ResultSetMetaData md = rs.getMetaData();
                    int n = md.getColumnCount();
                    List<String> columns = new ArrayList<>(n);
                    for (int i = 1; i <= n; i++) columns.add(md.getColumnLabel(i));
                    sink.columns(columns);
                    long total = 0;
                    List<List<String>> batch = new ArrayList<>(5000);
                    while (rs.next()) {
                        List<String> row = new ArrayList<>(n);
                        for (int i = 1; i <= n; i++) row.add(text(rs.getObject(i)));
                        batch.add(row);
                        total++;
                        if (batch.size() >= 5000) {
                            if (!sink.rows(batch)) { st.cancel(); return total; }
                            batch = new ArrayList<>(5000);
                        }
                    }
                    if (!batch.isEmpty()) sink.rows(batch);
                    return total;
                }
            }
        }
    }

    /** {@code SELECT COUNT(*) FROM (consulta de la extracción) t}: cuántas filas traería, sin traerlas. */
    @Override
    public long count(Map<String, Object> config, Map<String, Object> params) throws Exception {
        String sql = LoadScripts.sqlFor(connector, config, params == null ? Map.of() : params);
        if (sql.isBlank()) return -1;
        String gid = gatewayId(config);
        if (!gid.isBlank()) {
            requireGatewayDriver(gid);
            GatewayService.Rows r = gateways.query(gid, config, "SELECT COUNT(*) FROM (" + sql + ") t", 1);
            return r.rows().isEmpty() || r.rows().get(0).isEmpty() ? -1 : Long.parseLong(r.rows().get(0).get(0));
        }
        try (Connection c = open(config);
             Statement st = c.createStatement();
             ResultSet rs = st.executeQuery("SELECT COUNT(*) FROM (" + sql + ") t")) {
            return rs.next() ? rs.getLong(1) : 0;
        }
    }

    /** Lista tablas y vistas (esquema.tabla) vía DatabaseMetaData (o el gateway); máx. 1000. */
    @SuppressWarnings("unchecked")
    @Override
    public Map<String, Object> browse(Map<String, Object> config, Map<String, Object> params) throws Exception {
        String gid = gatewayId(config);
        if (!gid.isBlank()) {
            requireGatewayDriver(gid);
            Map<String, Object> d = gateways.call(gid, "browse", config, Map.of());
            Object items = d.get("items");
            return Map.of("level", "tables", "items", items instanceof List<?> ? items : List.of());
        }
        try (Connection c = open(config);
             ResultSet rs = c.getMetaData().getTables(null, null, "%", new String[]{"TABLE", "VIEW"})) {
            List<Map<String, Object>> items = new ArrayList<>();
            while (rs.next() && items.size() < 1000) {
                String schema = rs.getString("TABLE_SCHEM");
                if (schema != null && (schema.equalsIgnoreCase("information_schema") || schema.equalsIgnoreCase("pg_catalog")
                        || schema.equalsIgnoreCase("sys"))) continue;
                String name = rs.getString("TABLE_NAME");
                Map<String, Object> it = new java.util.LinkedHashMap<>();
                it.put("name", schema == null || schema.isBlank() ? name : schema + "." + name);
                it.put("type", rs.getString("TABLE_TYPE"));
                items.add(it);
            }
            return Map.of("level", "tables", "items", items);
        }
    }
}
