package io.datasense.web;

import io.datasense.engine.BigTables;
import io.datasense.engine.CalculatedFields;
import io.datasense.engine.DataFrame;
import io.datasense.engine.ExprLang;
import io.datasense.engine.Expressions;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableStore;
import io.datasense.engine.direct.DirectTables;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.repo.AppRepository;
import io.datasense.repo.CalculatedFieldRepository;
import io.datasense.repo.CalculatedFieldRepository.Def;
import io.datasense.repo.ConnectionRepository;
import io.datasense.repo.TableRepository;

import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Campos calculados por fila de una tabla (Gestor de datos de Qlik: «Añadir campo → Campo calculado»).
 *
 * <p>La definición se guarda en {@code calculated_fields} y se <b>materializa</b> como una columna más del CSV de la
 * tabla: gráficos, filtros, asociaciones y el motor de consulta la ven como cualquier otro campo. Al recargar la tabla
 * ({@code ScriptController}) se reaplican. También se refleja en el script de carga como un bloque derivado
 * ({@code #calculados}) que solo se añade o se reemplaza a sí mismo, sin tocar el resto del script.
 * No está disponible en tablas big data ni en consulta directa (no hay un CSV que materializar).
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}/tables/{tableId}/calculated-fields")
public class CalculatedFieldController {

    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final CalculatedFieldRepository repo;
    private final BigTables big;
    private final DirectTables direct;
    private final ConnectionRepository connections;
    private final ScriptController scripts;
    private final JdbcTemplate jdbc;

    public CalculatedFieldController(AppRepository apps, TableRepository tables, TableStore store, CalculatedFieldRepository repo,
                                     BigTables big, DirectTables direct, ConnectionRepository connections,
                                     ScriptController scripts, JdbcTemplate jdbc) {
        this.apps = apps; this.tables = tables; this.store = store; this.repo = repo; this.big = big;
        this.direct = direct; this.connections = connections; this.scripts = scripts; this.jdbc = jdbc;
    }

    private Map<String, Object> table(String appId, String tableId) {
        apps.getApp(appId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        return tables.listTables(appId).stream().filter(r -> tableId.equals(r.get("id"))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Tabla no encontrada: " + tableId));
    }

    private String unsupported(String appId, String tableId) {
        if (big.isBig(appId, tableId))
            return "Esta tabla es big data (segmentos Parquet consultados con DuckDB): los campos calculados se materializan en el CSV de la tabla y todavía no se aplican a los segmentos. "
                    + "Para derivar un campo agrega una columna calculada en la consulta de carga (Carga de datos → Seleccionar datos; las transformaciones irán en «Preparar datos») o una dimensión calculada en la Capa de negocio.";
        if (direct.isDirect(appId, tableId))
            return "Esta tabla está en consulta directa: no se descargan filas, cada consulta se traduce a SQL de agregación en Athena y por ahora no se traducen las fórmulas por fila. "
                    + "Para derivar un campo usa la consulta SQL de carga (una expresión en el SELECT) o cambia la tabla a carga completa.";
        return null;
    }

    private void requireSupported(String appId, String tableId) {
        String why = unsupported(appId, tableId);
        if (why != null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, why);
    }

    private static ResponseStatusException bad(String m) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, m); }

    @SuppressWarnings("unchecked")
    private List<Map<String, Object>> loadComputed(String appId, String tableId) {
        List<Map<String, Object>> out = new ArrayList<>();
        Map<String, Object> src = connections.tableSources(appId).get(tableId);
        if (src == null || !(src.get("params") instanceof Map<?, ?> p) || !(p.get("transform") instanceof Map<?, ?> t)) return out;
        if (t.get("computed") instanceof List<?> l) for (Object o : l) {
            if (!(o instanceof Map<?, ?> c) || c.get("name") == null) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", String.valueOf(c.get("name")));
            m.put("expr", String.valueOf(c.get("expr")));
            m.put("connection", String.valueOf(src.get("conn_name")));
            out.add(m);
        }
        return out;
    }

    private Map<String, Object> out(Def d, DataFrame df) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", d.id()); m.put("name", d.name()); m.put("expr", d.expr()); m.put("description", d.description());
        m.put("position", d.position()); m.put("created_at", d.createdAt()); m.put("updated_at", d.updatedAt());
        try {
            String nat = CalculatedFields.nativeOf(d.expr(), df.columns());
            m.put("native", nat);
            m.put("fields", io.datasense.engine.transform.RowExpression.compile(nat).fields());
        } catch (RuntimeException e) { m.put("error", e.getMessage()); }
        m.put("type", df.indexOf(d.name()) >= 0 ? df.typeOf(d.name()) : null);
        m.put("materialized", df.indexOf(d.name()) >= 0);
        return m;
    }

    /** {supported, reason?, fields:[campos calculados], load_computed:[columnas calculadas de la carga (asistente/script)]}. */
    @GetMapping
    public Map<String, Object> list(@PathVariable String appId, @PathVariable String tableId) {
        Map<String, Object> row = table(appId, tableId);
        String why = unsupported(appId, tableId);
        DataFrame df = store.load(appId, tableId);
        List<Map<String, Object>> fields = new ArrayList<>();
        for (Def d : repo.list(tableId)) fields.add(out(d, df));
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("table_id", tableId); res.put("table", row.get("name"));
        res.put("supported", why == null);
        if (why != null) res.put("reason", why);
        res.put("fields", fields);
        res.put("load_computed", loadComputed(appId, tableId));
        // Columnas físicas (las que ve una fórmula), con su tipo: el editor las ofrece como campos.
        Set<String> calcNames = new LinkedHashSet<>();
        for (Def d : repo.list(tableId)) calcNames.add(d.name());
        List<Map<String, Object>> cols = new ArrayList<>();
        for (String c : df.columns()) cols.add(new LinkedHashMap<>(Map.of("name", c, "type", df.typeOf(c), "calculated", calcNames.contains(c))));
        res.put("columns", cols);
        return res;
    }

    /** Body {expr, name?, field_id?}: valida la fórmula y devuelve las primeras filas con el resultado. */
    @PostMapping("/preview")
    public Map<String, Object> preview(@PathVariable String appId, @PathVariable String tableId, @RequestBody Map<String, Object> body) {
        table(appId, tableId);
        requireSupported(appId, tableId);
        DataFrame df = store.load(appId, tableId);
        try {
            Map<String, Object> res = CalculatedFields.preview(df, str(body, "expr"), 20);
            String name = str(body, "name");
            if (name != null && !name.isBlank()) {
                String n = CalculatedFields.cleanName(name);
                checkName(df, repo.list(tableId), n, str(body, "field_id"));
                res.put("name", n);
            }
            return res;
        } catch (Expressions.ExpressionError e) { throw bad(e.getMessage()); }
    }

    /** Body {name, expr, description?}. Crea el campo, materializa la columna y añade el bloque al script. */
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> create(@PathVariable String appId, @PathVariable String tableId, @RequestBody Map<String, Object> body,
                                      HttpServletRequest request) {
        Map<String, Object> row = table(appId, tableId);
        requireSupported(appId, tableId);
        DataFrame df = store.load(appId, tableId);
        List<Def> before = repo.list(tableId);
        String name, expr = str(body, "expr");
        try {
            name = CalculatedFields.cleanName(str(body, "name"));
            checkName(df, before, name, null);
            CalculatedFields.preview(df, expr, 1);
        } catch (Expressions.ExpressionError e) { throw bad(e.getMessage()); }
        List<Def> after = new ArrayList<>(before);
        Def created = new Def("new", appId, tableId, name, expr.strip(), blankToNull(str(body, "description")), before.size(), "", "");
        after.add(created);
        rebuild(appId, tableId, df, before, after, true);
        Def saved = repo.create(appId, tableId, name, expr.strip(), blankToNull(str(body, "description")));
        return finish(appId, tableId, row, saved, "Campo calculado «" + name + "» añadido a " + row.get("name"), request);
    }

    /** Body {name?, expr?, description?}. Reescribe la columna, reaplica los campos siguientes y actualiza el script. */
    @PutMapping("/{fieldId}")
    public Map<String, Object> update(@PathVariable String appId, @PathVariable String tableId, @PathVariable String fieldId,
                                      @RequestBody Map<String, Object> body, HttpServletRequest request) {
        Map<String, Object> row = table(appId, tableId);
        requireSupported(appId, tableId);
        Def cur = repo.get(tableId, fieldId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Campo calculado no encontrado."));
        DataFrame df = store.load(appId, tableId);
        List<Def> before = repo.list(tableId);
        String expr = body.containsKey("expr") ? str(body, "expr") : cur.expr();
        String desc = body.containsKey("description") ? blankToNull(str(body, "description")) : cur.description();
        String name;
        try {
            name = body.containsKey("name") ? CalculatedFields.cleanName(str(body, "name")) : cur.name();
            checkName(df, before, name, fieldId);
            CalculatedFields.preview(CalculatedFields.without(df, Set.of(cur.name())), expr, 1);
        } catch (Expressions.ExpressionError e) { throw bad(e.getMessage()); }
        List<Def> after = new ArrayList<>();
        for (Def d : before) after.add(d.id().equals(fieldId) ? new Def(d.id(), appId, tableId, name, expr.strip(), desc, d.position(), d.createdAt(), d.updatedAt()) : d);
        rebuild(appId, tableId, df, before, after, true);
        repo.update(fieldId, name, expr.strip(), desc);
        if (!name.equals(cur.name())) dropOverride(tableId, cur.name());
        Def saved = repo.get(tableId, fieldId).orElse(cur);
        return finish(appId, tableId, row, saved, "Campo calculado «" + name + "» editado en " + row.get("name"), request);
    }

    /** Quita la columna y la definición (los demás campos calculados se reaplican y no pueden depender de este). */
    @DeleteMapping("/{fieldId}")
    public Map<String, Object> delete(@PathVariable String appId, @PathVariable String tableId, @PathVariable String fieldId,
                                      HttpServletRequest request) {
        Map<String, Object> row = table(appId, tableId);
        requireSupported(appId, tableId);
        Def cur = repo.get(tableId, fieldId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Campo calculado no encontrado."));
        DataFrame df = store.load(appId, tableId);
        List<Def> before = repo.list(tableId);
        List<Def> after = new ArrayList<>();
        for (Def d : before) if (!d.id().equals(fieldId)) after.add(d);
        rebuild(appId, tableId, df, before, after, true);
        repo.delete(fieldId);
        dropOverride(tableId, cur.name());
        return finish(appId, tableId, row, null, "Campo calculado «" + cur.name() + "» eliminado de " + row.get("name"), request);
    }

    /* ------------------------------------------------------------------------------------------------------ */

    private void checkName(DataFrame df, List<Def> defs, String name, String ownId) {
        for (Def d : defs) if (!d.id().equals(ownId) && CalculatedFields.sameName(d.name(), name))
            throw new Expressions.ExpressionError("Ya hay un campo calculado llamado «" + name + "» en esta tabla.");
        Def own = ownId == null ? null : defs.stream().filter(d -> d.id().equals(ownId)).findFirst().orElse(null);
        for (String c : df.columns()) {
            if (!CalculatedFields.sameName(c, name)) continue;
            boolean isCalc = defs.stream().anyMatch(d -> d.name().equals(c));
            if (!isCalc || (own != null && !own.name().equals(c)))
                throw new Expressions.ExpressionError("«" + name + "» ya es un campo de la tabla. Elige otro nombre.");
        }
    }

    /** Reescribe el CSV con los campos calculados de {@code after} y vuelve a perfilar las columnas. Falla (400) si alguno no se puede calcular. */
    private void rebuild(String appId, String tableId, DataFrame df, List<Def> before, List<Def> after, boolean strict) {
        Set<String> names = new LinkedHashSet<>();
        for (Def d : before) names.add(d.name());
        for (Def d : after) names.add(d.name());
        DataFrame base = CalculatedFields.without(df, names);
        List<String> warnings = new ArrayList<>();
        DataFrame next = CalculatedFields.apply(base, after, false, warnings);
        if (strict && !warnings.isEmpty()) throw bad(warnings.get(0));
        store.save(appId, tableId, next);
        List<ColumnProfile> profiles = new ArrayList<>();
        for (int c = 0; c < next.columns().size(); c++) profiles.add(Profiler.profile(next.columns().get(c), next.columnValues(c)));
        tables.replaceColumns(tableId, profiles);
    }

    private void dropOverride(String tableId, String field) {
        jdbc.update("DELETE FROM field_overrides WHERE table_id = ? AND source_field = ?", tableId, field);
    }

    private Map<String, Object> finish(String appId, String tableId, Map<String, Object> row, Def saved, String message, HttpServletRequest request) {
        String scriptNote = null;
        try { syncScript(appId, tableId, String.valueOf(row.get("name")), repo.list(tableId), message, request); }
        catch (RuntimeException e) { scriptNote = "El campo se guardó, pero no se pudo actualizar el script: " + e.getMessage(); }
        DataFrame df = store.load(appId, tableId);
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("ok", true); res.put("message", message);
        if (saved != null) res.put("field", out(saved, df));
        res.put("rows", df.rowCount()); res.put("columns", df.columns().size());
        if (scriptNote != null) res.put("script_warning", scriptNote);
        return res;
    }

    /* ----------------------------------------- Bloque derivado en el script ----------------------------------------- */

    private static Pattern blockPattern(String table) {
        String t = Pattern.quote(table);
        return Pattern.compile("(?ms)^[ \\t]*(?:--|//)[ \\t]*#calculados[ \\t]+" + t + "[ \\t]*\\r?\\n.*?^[ \\t]*(?:--|//)[ \\t]*#fin[ \\t]+calculados[ \\t]+" + t + "[ \\t]*(?:\\r?\\n|\\z)");
    }

    /** Bloque derivado (como comentarios, para que ninguna carga lo interprete) en SQL o en la sintaxis anterior. */
    static String block(String table, List<Def> defs, java.util.Collection<String> columns, boolean sql) {
        String c = sql ? "--" : "//";
        StringBuilder sb = new StringBuilder();
        sb.append(c).append(" #calculados ").append(table).append('\n');
        sb.append(c).append(" Campos calculados de «").append(table).append("»: se añaden después de cargar la tabla y se editan en Tablas y campos.\n");
        List<String> items = new ArrayList<>();
        for (Def d : defs) {
            String nat;
            try { nat = CalculatedFields.nativeOf(d.expr(), columns); } catch (RuntimeException e) { nat = d.expr(); }
            nat = nat.replaceAll("\\s*\\r?\\n\\s*", " ");
            if (sql) {
                String s;
                try { s = ExprLang.nativeToSql(nat).replaceAll("\\s*\\r?\\n\\s*", " "); } catch (RuntimeException e) { s = nat; }
                items.add(s + " AS " + ExprLang.sqlIdent(d.name()));
            } else items.add(nat + " AS [" + d.name() + "]");
        }
        if (sql) {
            sb.append(c).append(" CREATE TABLE ").append(ExprLang.sqlIdent(table)).append(" AS\n").append(c).append(" SELECT *,\n");
            for (int i = 0; i < items.size(); i++) sb.append(c).append("     ").append(items.get(i)).append(i < items.size() - 1 ? "," : "").append('\n');
            sb.append(c).append(" FROM ").append(ExprLang.sqlIdent(table)).append(";\n");
        } else {
            sb.append(c).append(" [").append(table).append("]:\n").append(c).append(" LOAD *,\n");
            for (int i = 0; i < items.size(); i++) sb.append(c).append("     ").append(items.get(i)).append(i < items.size() - 1 ? "," : "").append('\n');
            sb.append(c).append(" RESIDENT [").append(table).append("];\n");
        }
        sb.append(c).append(" #fin calculados ").append(table).append('\n');
        return sb.toString();
    }

    /**
     * Pone al día el bloque de la tabla: lo reemplaza si ya existe (solo ese bloque), lo añade al final si no, y lo quita
     * si ya no hay campos calculados. El resto del script no se toca. Crea una versión del script.
     */
    private void syncScript(String appId, String tableId, String tableName, List<Def> defs, String message, HttpServletRequest request) {
        String text = String.valueOf(scripts.get(appId).get("text"));
        boolean sql = text.isBlank() || io.datasense.engine.connect.ScriptSql.isSql(text);
        Matcher m = blockPattern(tableName).matcher(text);
        boolean had = m.find();
        int bs = had ? m.start() : -1, be = had ? m.end() : -1;
        String without = had ? text.substring(0, bs) + text.substring(be) : text;
        String next;
        if (defs.isEmpty()) {
            if (!had) return;
            next = without.replaceAll("\\n{3,}", "\n\n");
        } else {
            DataFrame df = store.load(appId, tableId);
            String blk = block(tableName, defs, df.columns(), sql);
            if (had) next = text.substring(0, bs) + blk + text.substring(be);
            else next = (without.isBlank() ? "" : without.replaceAll("\\s+$", "") + "\n\n") + blk;
        }
        if (next.equals(text)) return;
        Map<String, String> body = new LinkedHashMap<>();
        body.put("text", next);
        body.put("message", message);
        scripts.put(appId, body, request);
    }

    private static String str(Map<String, Object> b, String k) {
        Object o = b == null ? null : b.get(k);
        return o == null ? null : String.valueOf(o);
    }

    private static String blankToNull(String s) { return s == null || s.isBlank() ? null : s.strip(); }
}
