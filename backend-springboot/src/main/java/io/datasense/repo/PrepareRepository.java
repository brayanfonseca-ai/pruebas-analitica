package io.datasense.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/**
 * Acceso a {@code table_prepare}: los «pasos aplicados» de Preparar datos de cada tabla (una fila por tabla).
 * {@code state}: {@code draft} (pasos guardados sin aplicar o cambiados desde la última aplicación) o {@code applied}.
 */
@Repository
public class PrepareRepository {

    public record Row(String appId, String tableId, String stepsJson, String appliedAt, String rawPath, String state, String updatedAt) {}

    private final JdbcTemplate jdbc;

    public PrepareRepository(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    private static final String COLS = "app_id, table_id, steps_json, applied_at, raw_path, state, updated_at";

    private static Row row(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        return new Row(rs.getString("app_id"), rs.getString("table_id"), rs.getString("steps_json"), rs.getString("applied_at"),
                rs.getString("raw_path"), rs.getString("state"), rs.getString("updated_at"));
    }

    public Optional<Row> get(String tableId) {
        return jdbc.query("SELECT " + COLS + " FROM table_prepare WHERE table_id = ?", PrepareRepository::row, tableId).stream().findFirst();
    }

    public List<Row> list(String appId) {
        return jdbc.query("SELECT " + COLS + " FROM table_prepare WHERE app_id = ?", PrepareRepository::row, appId);
    }

    /** Guarda los pasos (la tabla queda en borrador: hay cambios sin aplicar). */
    public void saveSteps(String appId, String tableId, String stepsJson) {
        int n = jdbc.update("UPDATE table_prepare SET steps_json = ?, state = 'draft', updated_at = ? WHERE table_id = ?", stepsJson, Ids.now(), tableId);
        if (n == 0) jdbc.update("INSERT INTO table_prepare (app_id, table_id, steps_json, state, updated_at) VALUES (?, ?, ?, 'draft', ?)",
                appId, tableId, stepsJson, Ids.now());
    }

    /** Reescribe los pasos sin cambiar el estado (marcas de error tras recargar). */
    public void updateStepsOnly(String tableId, String stepsJson) {
        jdbc.update("UPDATE table_prepare SET steps_json = ? WHERE table_id = ?", stepsJson, tableId);
    }

    public void markApplied(String appId, String tableId, String stepsJson, String appliedAt, String rawPath) {
        int n = jdbc.update("UPDATE table_prepare SET steps_json = ?, applied_at = ?, raw_path = ?, state = 'applied', updated_at = ? WHERE table_id = ?",
                stepsJson, appliedAt, rawPath, Ids.now(), tableId);
        if (n == 0) jdbc.update("INSERT INTO table_prepare (app_id, table_id, steps_json, applied_at, raw_path, state, updated_at) VALUES (?, ?, ?, ?, ?, 'applied', ?)",
                appId, tableId, stepsJson, appliedAt, rawPath, Ids.now());
    }

    public void markReset(String tableId, String stepsJson) {
        jdbc.update("UPDATE table_prepare SET steps_json = ?, applied_at = NULL, raw_path = NULL, state = 'draft', updated_at = ? WHERE table_id = ?",
                stepsJson, Ids.now(), tableId);
    }

    public void delete(String tableId) {
        // Una tabla unificada conserva su receta aunque se borren sus pasos (se reconstruye en cada carga).
        int n = jdbc.update("UPDATE table_prepare SET steps_json = '[]', applied_at = NULL, raw_path = NULL, state = 'draft', updated_at = ? WHERE table_id = ? AND recipe_json IS NOT NULL", Ids.now(), tableId);
        if (n == 0) jdbc.update("DELETE FROM table_prepare WHERE table_id = ?", tableId);
    }

    /** Receta de una tabla unificada ({base, steps} en JSON). */
    public void saveRecipe(String appId, String tableId, String recipeJson) {
        int n = jdbc.update("UPDATE table_prepare SET recipe_json = ?, updated_at = ? WHERE table_id = ?", recipeJson, Ids.now(), tableId);
        if (n == 0) jdbc.update("INSERT INTO table_prepare (app_id, table_id, steps_json, state, updated_at, recipe_json) VALUES (?, ?, '[]', 'draft', ?, ?)",
                appId, tableId, Ids.now(), recipeJson);
    }

    /** Tablas unificadas de la app: {table_id → recipe_json}. */
    public java.util.Map<String, String> recipes(String appId) {
        java.util.Map<String, String> out = new java.util.LinkedHashMap<>();
        jdbc.query("SELECT table_id, recipe_json FROM table_prepare WHERE app_id = ? AND recipe_json IS NOT NULL",
                rs -> { out.put(rs.getString(1), rs.getString(2)); }, appId);
        return out;
    }
}
