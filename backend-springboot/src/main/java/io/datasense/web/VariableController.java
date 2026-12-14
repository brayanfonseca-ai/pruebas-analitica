package io.datasense.web;

import io.datasense.repo.AppRepository;
import io.datasense.repo.Ids;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * Variables de la app: pares nombre → valor que leen y escriben los objetos del cuadro de mando
 * (Botón, Entrada variable, Deslizador, Texto) y que las expresiones usan como {@code $(nombre)}.
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}/variables")
public class VariableController {

    private static final Pattern NAME = Pattern.compile("[A-Za-z_][A-Za-z0-9_]{0,39}");

    private final JdbcTemplate jdbc;
    private final AppRepository apps;

    public VariableController(JdbcTemplate jdbc, AppRepository apps) {
        this.jdbc = jdbc;
        this.apps = apps;
    }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }

    private static Map<String, Object> row(java.sql.ResultSet rs, int i) throws java.sql.SQLException {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", rs.getString("id"));
        m.put("name", rs.getString("name"));
        m.put("value", rs.getString("value"));
        m.put("description", rs.getString("description"));
        m.put("updated_at", rs.getString("updated_at"));
        return m;
    }

    private static final String COLS = "id, name, value, description, updated_at";

    private static String str(Map<String, Object> b, String k) {
        Object o = b.get(k);
        return o == null ? null : String.valueOf(o);
    }

    private static String checkValue(String v) {
        if (v == null) return "";
        if (v.length() > 1000) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El valor de una variable admite como máximo 1000 caracteres.");
        return v;
    }

    @GetMapping
    public List<Map<String, Object>> list(@PathVariable String appId) {
        requireApp(appId);
        return jdbc.query("SELECT " + COLS + " FROM app_variables WHERE app_id = ? ORDER BY LOWER(name)", VariableController::row, appId);
    }

    /** Body {name, value?, description?}. El nombre admite letras, números y guion bajo (empieza por letra o guion bajo). */
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        String name = str(body, "name") == null ? "" : str(body, "name").strip();
        if (!NAME.matcher(name).matches())
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Nombre de variable no válido: usa letras, números y guion bajo (máx. 40), sin espacios y sin empezar por número.");
        Integer dup = jdbc.queryForObject("SELECT COUNT(*) FROM app_variables WHERE app_id = ? AND LOWER(name) = LOWER(?)", Integer.class, appId, name);
        if (dup != null && dup > 0) throw new ResponseStatusException(HttpStatus.CONFLICT, "Ya existe una variable llamada «" + name + "».");
        String id = Ids.newId();
        String now = Ids.now();
        jdbc.update("INSERT INTO app_variables (id, app_id, name, value, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                id, appId, name, checkValue(str(body, "value")), str(body, "description"), now, now);
        return jdbc.query("SELECT " + COLS + " FROM app_variables WHERE id = ?", VariableController::row, id).get(0);
    }

    /** Cambia el valor y/o la descripción: body {value?, description?}. */
    @PutMapping("/{varId}")
    public Map<String, Object> update(@PathVariable String appId, @PathVariable String varId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        List<Map<String, Object>> cur = jdbc.query("SELECT " + COLS + " FROM app_variables WHERE id = ? AND app_id = ?", VariableController::row, varId, appId);
        if (cur.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Variable no encontrada: " + varId);
        String value = body.containsKey("value") ? checkValue(str(body, "value")) : (String) cur.get(0).get("value");
        String desc = body.containsKey("description") ? str(body, "description") : (String) cur.get(0).get("description");
        jdbc.update("UPDATE app_variables SET value = ?, description = ?, updated_at = ? WHERE id = ?", value, desc, Ids.now(), varId);
        return jdbc.query("SELECT " + COLS + " FROM app_variables WHERE id = ?", VariableController::row, varId).get(0);
    }

    @DeleteMapping("/{varId}")
    public ResponseEntity<Void> delete(@PathVariable String appId, @PathVariable String varId) {
        requireApp(appId);
        if (jdbc.update("DELETE FROM app_variables WHERE id = ? AND app_id = ?", varId, appId) == 0)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Variable no encontrada: " + varId);
        return ResponseEntity.noContent().build();
    }
}
