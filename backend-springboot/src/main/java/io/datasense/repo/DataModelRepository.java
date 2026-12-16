package io.datasense.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.Optional;

/**
 * Acceso a {@code data_model}: una fila por app con el documento del Modelado de datos ({@code doc_json}): posiciones
 * de las tarjetas, relaciones explícitas, estado de las asociaciones automáticas y tablas de enlace.
 */
@Repository
public class DataModelRepository {

    private final JdbcTemplate jdbc;

    public DataModelRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<String> getDocJson(String appId) {
        return jdbc.query("SELECT doc_json FROM data_model WHERE app_id = ?", (rs, i) -> rs.getString("doc_json"), appId)
                .stream().findFirst();
    }

    public void upsert(String appId, String docJson) {
        int n = jdbc.update("UPDATE data_model SET doc_json = ?, updated_at = ? WHERE app_id = ?", docJson, Ids.now(), appId);
        if (n == 0) jdbc.update("INSERT INTO data_model (app_id, doc_json, updated_at) VALUES (?, ?, ?)", appId, docJson, Ids.now());
    }
}
