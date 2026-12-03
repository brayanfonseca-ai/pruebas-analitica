package io.datasense.config;

import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;

import jakarta.annotation.PostConstruct;

import javax.sql.DataSource;
import java.io.File;
import java.util.List;

/**
 * Conexión a la base de datos de PROTHEO: <b>PostgreSQL</b>, con un pool HikariCP.
 *
 * <p>El esquema NO lo crea el backend: lo define y versiona Prisma ({@code database/prisma/schema.prisma}) y lo
 * aplica {@code prisma migrate deploy} (servicio {@code db-migrate} de Docker). El backend se conecta con un usuario
 * de solo lectura/escritura de filas ({@code protheo_app}), sin permisos para crear ni alterar tablas.</p>
 *
 * <p>Los datos de cada tabla cargada siguen en CSV bajo {@code datasense.data-dir}.</p>
 */
@Configuration
public class DatabaseConfig {

    @Value("${datasense.db.url}")
    private String url;

    @Value("${datasense.db.username}")
    private String username;

    @Value("${datasense.db.password}")
    private String password;

    @Value("${datasense.db.pool-size:10}")
    private int poolSize;

    @Value("${datasense.data-dir}")
    private String dataDir;

    @Bean(destroyMethod = "close")
    public DataSource dataSource() {
        new File(dataDir).mkdirs();
        if (!url.startsWith("jdbc:postgresql:")) {
            throw new IllegalStateException("datasense.db.url debe ser una URL jdbc:postgresql:… (recibido: " + url + ")");
        }
        HikariConfig c = new HikariConfig();
        // stringtype=unspecified: los parámetros de texto llegan sin tipo y PostgreSQL los convierte al de la
        // columna (p. ej. un id numérico enviado como texto), igual que hacía la base anterior.
        c.setJdbcUrl(url + (url.contains("?") ? "&" : "?") + "stringtype=unspecified&ApplicationName=protheo-backend");
        c.setUsername(username);
        c.setPassword(password);
        c.setMaximumPoolSize(poolSize);
        c.setMinimumIdle(Math.min(2, poolSize));
        c.setPoolName("protheo-db");
        c.setConnectionTimeout(10_000);
        // Espera a PostgreSQL en el arranque en lugar de fallar al primer intento.
        c.setInitializationFailTimeout(60_000);
        return new HikariDataSource(c);
    }

    @Bean
    public JdbcTemplate jdbcTemplate(DataSource dataSource) {
        return new JdbcTemplate(dataSource);
    }

    @Bean
    public SchemaInitializer schemaInitializer(JdbcTemplate jdbc) {
        return new SchemaInitializer(jdbc);
    }

    /**
     * Comprueba al arrancar que la base tiene el esquema de PROTHEO (las migraciones de Prisma ya se aplicaron).
     * Los componentes que leen tablas al iniciar dependen de este bean para correr después de la comprobación.
     */
    public static class SchemaInitializer {

        private static final Logger log = LoggerFactory.getLogger(SchemaInitializer.class);

        /** Tablas que deben existir: si falta alguna, el esquema no está al día. */
        private static final List<String> REQUIRED = List.of("apps", "users", "sessions", "app_sheets", "master_items",
                "data_connections", "flows", "agents", "knowledge_docs", "security_audit", "custom_roles");

        private final JdbcTemplate jdbc;

        public SchemaInitializer(JdbcTemplate jdbc) {
            this.jdbc = jdbc;
        }

        @PostConstruct
        public void init() {
            List<String> present = jdbc.queryForList(
                    "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()", String.class);
            List<String> missing = REQUIRED.stream().filter(t -> !present.contains(t)).toList();
            if (!missing.isEmpty()) {
                throw new IllegalStateException("La base de datos no tiene el esquema de PROTHEO (faltan: " + String.join(", ", missing)
                        + "). Aplica las migraciones de Prisma: «cd database && npx prisma migrate deploy» "
                        + "o «docker compose up db-migrate».");
            }
            String version = jdbc.queryForObject("SHOW server_version", String.class);
            log.info("PostgreSQL {} conectado: {} tablas en el esquema.", version, present.size());
        }
    }
}
