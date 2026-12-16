package io.datasense.repo;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;

/**
 * Acceso a {@code calculated_fields}: campos calculados por fila de una tabla (como «Añadir campo → Campo calculado»
 * del Gestor de datos de Qlik). {@code expr} se guarda tal como lo escribió la persona (SQL o sintaxis anterior);
 * {@code position} es el orden de evaluación.
 */
@Repository
public class CalculatedFieldRepository {

    public record Def(String id, String appId, String tableId, String name, String expr, String description,
                      int position, String createdAt, String updatedAt) {}

    private final JdbcTemplate jdbc;

    public CalculatedFieldRepository(JdbcTemplate jdbc) { this.jdbc = jdbc; }

    private static final String COLS = "id, app_id, table_id, name, expr, description, position, created_at, updated_at";

    private static Def row(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        return new Def(rs.getString("id"), rs.getString("app_id"), rs.getString("table_id"), rs.getString("name"),
                rs.getString("expr"), rs.getString("description"), rs.getInt("position"),
                rs.getString("created_at"), rs.getString("updated_at"));
    }

    public List<Def> list(String tableId) {
        return jdbc.query("SELECT " + COLS + " FROM calculated_fields WHERE table_id = ? ORDER BY position, created_at",
                CalculatedFieldRepository::row, tableId);
    }

    public Optional<Def> get(String tableId, String id) {
        return jdbc.query("SELECT " + COLS + " FROM calculated_fields WHERE table_id = ? AND id = ?",
                CalculatedFieldRepository::row, tableId, id).stream().findFirst();
    }

    public Def create(String appId, String tableId, String name, String expr, String description) {
        Integer max = jdbc.queryForObject("SELECT COALESCE(MAX(position), -1) FROM calculated_fields WHERE table_id = ?", Integer.class, tableId);
        String now = Ids.now();
        Def d = new Def(Ids.newId(), appId, tableId, name, expr, description, (max == null ? -1 : max) + 1, now, now);
        jdbc.update("INSERT INTO calculated_fields (id, app_id, table_id, name, expr, description, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
                d.id(), appId, tableId, name, expr, description, d.position(), now, now);
        return d;
    }

    public void update(String id, String name, String expr, String description) {
        jdbc.update("UPDATE calculated_fields SET name = ?, expr = ?, description = ?, updated_at = ? WHERE id = ?",
                name, expr, description, Ids.now(), id);
    }

    public void delete(String id) { jdbc.update("DELETE FROM calculated_fields WHERE id = ?", id); }
}
