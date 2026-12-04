package io.datasense.ml;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.datasense.auth.AccessService;
import io.datasense.auth.UserRecord;
import io.datasense.capsule.CapsuleRepository;
import io.datasense.capsule.CapsuleService;
import io.datasense.engine.DataFrame;
import io.datasense.engine.EffectiveFields;
import io.datasense.engine.TableStore;
import io.datasense.repo.AppRepository;
import io.datasense.repo.ExperimentRepository;
import io.datasense.repo.FieldOverrideRepository;
import io.datasense.repo.TableRepository;

import jakarta.servlet.http.HttpServletRequest;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

/**
 * Experimentos de ML como recurso propio (independiente de las vistas de una app). La fuente de datos es la tabla
 * de una app o una <b>cápsula</b>: en ese caso se entrena directamente sobre su versión actual, sin cargarla en
 * ninguna app, y solo quien puede ver la cápsula abre o entrena el experimento.
 *
 * <ul>
 *   <li>{@code GET/POST /api/v1/ml/experiments} — listar / crear {@code {appId, table?}} o {@code {capsuleId}}, más
 *       {@code name, description?}.</li>
 *   <li>{@code GET/PUT/DELETE /api/v1/ml/experiments/{id}} — detalle (incluye ejecuciones y dataset), editar, eliminar.</li>
 *   <li>{@code POST /api/v1/ml/experiments/{id}/runs} — entrena {@code {algorithm, params, label?, save?}} y guarda el resultado.</li>
 *   <li>{@code GET/DELETE /api/v1/ml/experiments/{id}/runs/{runId}} — resultado completo / eliminar.</li>
 *   <li>{@code POST /api/v1/ml/experiments/{id}/runs/{runId}/associate} — lleva el resultado a una app (obligatorio
 *       {@code appId} si la fuente es una cápsula).</li>
 * </ul>
 */
@RestController
@RequestMapping("/api/v1/ml/experiments")
public class ExperimentController {

    private final ExperimentRepository repo;
    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final FieldOverrideRepository overrides;
    private final MlService ml;
    private final MlAssociation association;
    private final CapsuleService capsules;
    private final ObjectMapper json = new ObjectMapper();

    public ExperimentController(ExperimentRepository repo, AppRepository apps, TableRepository tables, TableStore store,
                                FieldOverrideRepository overrides, MlService ml, MlAssociation association, CapsuleService capsules) {
        this.repo = repo;
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.overrides = overrides;
        this.ml = ml;
        this.association = association;
        this.capsules = capsules;
    }

    private static UserRecord me(HttpServletRequest req) { return AccessService.current(req); }

    private Map<String, Object> requireExp(String id) {
        return repo.get(id).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Experimento no encontrado: " + id));
    }

    private static boolean onCapsule(Map<String, Object> e) { return "capsule".equals(e.get("source")); }

    /** Experimento sobre cápsula: exige poder verla (si no, 404 como si no existiera). */
    private Map<String, Object> requireVisible(UserRecord u, String id) {
        Map<String, Object> e = requireExp(id);
        if (onCapsule(e) && e.get("capsule_id") != null) {
            try { capsules.require(u, String.valueOf(e.get("capsule_id")), CapsuleRepository.VIEW); }
            catch (ResponseStatusException ex) { throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Experimento no encontrado: " + id); }
        }
        return e;
    }

    private static String s(Map<String, Object> b, String k) {
        Object o = b.get(k);
        return o == null || String.valueOf(o).isBlank() ? null : String.valueOf(o).trim();
    }

    private Map<String, Object> findTable(String appId, String table) {
        if (table == null || appId == null) return null;
        for (Map<String, Object> row : tables.listTables(appId))
            if (table.equals(row.get("id")) || table.equals(row.get("name"))) return row;
        return null;
    }

    /* ------------------------------ Fuente de datos ------------------------------ */

    /** Datos sobre los que entrena: los de la tabla de la app o los de la versión actual de la cápsula. */
    private record Source(DataFrame df, String id, String name, String appId, List<Map<String, Object>> overrides) {}

    private Source source(UserRecord u, Map<String, Object> e) {
        if (onCapsule(e)) {
            Object cid = e.get("capsule_id");
            if (cid == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "La cápsula de este experimento fue eliminada. Sus ejecuciones se conservan, pero no se puede volver a entrenar.");
            Map<String, Object> c = capsules.require(u, String.valueOf(cid), CapsuleRepository.VIEW);
            // Los tipos que fijó la cápsula (número, fecha, texto) se respetan como si fueran tipos forzados.
            List<Map<String, Object>> types = new ArrayList<>();
            if (c.get("schema") instanceof List<?> schema)
                for (Object o : schema) if (o instanceof Map<?, ?> m && m.get("name") != null && m.get("type") != null)
                    types.add(Map.of("source_field", String.valueOf(m.get("name")), "forced_type", String.valueOf(m.get("type"))));
            try {
                return new Source(capsules.data(u, String.valueOf(cid), 0), String.valueOf(cid), String.valueOf(c.get("name")), null, types);
            } catch (IllegalStateException ex) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, ex.getMessage());
            }
        }
        String appId = (String) e.get("app_id");
        Map<String, Object> row = findTable(appId, (String) e.get("table"));
        if (row == null) {
            List<Map<String, Object>> all = tables.listTables(appId);
            if (all.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La aplicación no tiene tablas. Carga datos primero.");
            row = all.get(0);
        }
        String tid = (String) row.get("id");
        return new Source(store.load(appId, tid), tid, (String) row.get("name"), appId, overrides.list(appId, tid));
    }

    private Map<String, Object> dataset(Source src) {
        DataFrame df = src.df();
        List<Map<String, Object>> numeric = new ArrayList<>(), categorical = new ArrayList<>(), dates = new ArrayList<>();
        for (EffectiveFields.Field f : EffectiveFields.resolve(src.name(), df, src.overrides())) {
            if (f.hidden()) continue;
            Map<String, Object> fld = new LinkedHashMap<>();
            fld.put("field", f.sourceField());
            fld.put("display", f.display());
            int ci = df.indexOf(f.sourceField());
            Set<String> distinct = new HashSet<>();
            int nulls = 0;
            for (List<String> r : df.rows()) {
                String v = ci < 0 ? null : r.get(ci);
                if (v == null || v.isBlank()) nulls++; else if (distinct.size() < 10000) distinct.add(v);
            }
            fld.put("distinct", distinct.size());
            fld.put("nulls", nulls);
            if ("number".equals(f.type())) numeric.add(fld);
            else if ("date".equals(f.type())) dates.add(fld);
            else categorical.add(fld);
        }
        List<Map<String, Object>> preview = new ArrayList<>();
        for (int i = 0; i < Math.min(8, df.rowCount()); i++) {
            Map<String, Object> pr = new LinkedHashMap<>();
            for (int c = 0; c < df.columns().size(); c++) pr.put(df.columns().get(c), df.rows().get(i).get(c));
            preview.add(pr);
        }
        Map<String, Object> ds = new LinkedHashMap<>();
        ds.put("id", src.id());
        ds.put("name", src.name());
        ds.put("kind", src.appId() == null ? "capsule" : "table");
        ds.put("rows", df.rowCount());
        ds.put("numeric", numeric);
        ds.put("categorical", categorical);
        ds.put("dates", dates);
        ds.put("preview", preview);
        return ds;
    }

    /* ------------------------------ Experimentos ------------------------------ */

    /** Los experimentos sobre cápsulas solo aparecen a quien puede ver la cápsula. */
    @GetMapping
    public List<Map<String, Object>> list(HttpServletRequest req) {
        UserRecord u = me(req);
        Set<String> visible = new HashSet<>();
        if (u != null) for (Map<String, Object> c : capsules.list(u)) visible.add(String.valueOf(c.get("id")));
        return repo.list().stream()
                .filter(e -> !onCapsule(e) || e.get("capsule_id") == null || visible.contains(String.valueOf(e.get("capsule_id"))))
                .toList();
    }

    @PostMapping
    public Map<String, Object> create(HttpServletRequest req, @RequestBody Map<String, Object> body) {
        UserRecord u = me(req);
        String name = s(body, "name"), capsuleRef = s(body, "capsuleId");
        if (capsuleRef == null) capsuleRef = s(body, "capsule");
        if (name == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El experimento necesita un nombre.");
        if (capsuleRef != null) {
            Map<String, Object> c = capsules.requireRef(u, capsuleRef, CapsuleRepository.VIEW);
            if (((Number) c.get("current_version")).intValue() <= 0)
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La cápsula todavía no tiene datos.");
            return get(req, repo.createForCapsule(String.valueOf(c.get("id")), name, s(body, "description")));
        }
        String appId = s(body, "appId");
        if (appId == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Elige la aplicación o la cápsula que contiene los datos.");
        apps.getApp(appId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        String table = s(body, "table");
        if (table != null && findTable(appId, table) == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La tabla no existe en esa aplicación.");
        String id = repo.create(appId, name, s(body, "description"), table);
        return get(req, id);
    }

    @GetMapping("/{id}")
    public Map<String, Object> get(HttpServletRequest req, @PathVariable String id) {
        UserRecord u = me(req);
        Map<String, Object> e = new LinkedHashMap<>(requireVisible(u, id));
        List<Map<String, Object>> appTables = new ArrayList<>();
        if (!onCapsule(e)) for (Map<String, Object> row : tables.listTables((String) e.get("app_id"))) appTables.add(Map.of("id", row.get("id"), "name", row.get("name")));
        e.put("tables", appTables);
        Map<String, Object> ds = null;
        String dsError = null;
        try {
            if (onCapsule(e) || !appTables.isEmpty()) ds = dataset(source(u, e));
        } catch (ResponseStatusException ex) {
            dsError = ex.getReason();
        }
        e.put("dataset", ds);
        if (dsError != null) e.put("dataset_error", dsError);
        e.put("runList", repo.listRuns(id));
        return e;
    }

    @PutMapping("/{id}")
    public Map<String, Object> update(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        Map<String, Object> e = requireVisible(me(req), id);
        String table = s(body, "table");
        if (table != null && onCapsule(e)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Este experimento usa una cápsula: no tiene tablas que elegir.");
        if (table != null && findTable((String) e.get("app_id"), table) == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La tabla no existe en esa aplicación.");
        repo.update(id, s(body, "name"), body.containsKey("description") ? String.valueOf(body.getOrDefault("description", "")) : null, table);
        return get(req, id);
    }

    @DeleteMapping("/{id}")
    public Map<String, Object> delete(HttpServletRequest req, @PathVariable String id) {
        requireVisible(me(req), id);
        repo.delete(id);
        return Map.of("ok", true);
    }

    /* ------------------------------ Ejecuciones ------------------------------ */

    @PostMapping("/{id}/runs")
    public Map<String, Object> run(HttpServletRequest req, @PathVariable String id, @RequestBody Map<String, Object> body) {
        UserRecord u = me(req);
        return train(u, requireVisible(u, id), body);
    }

    /**
     * Entrena y (si {@code save} no es false) guarda la ejecución. Lo usan la API y el nodo «Entrenar modelo» de las
     * automatizaciones.
     */
    @SuppressWarnings("unchecked")
    public Map<String, Object> train(UserRecord u, Map<String, Object> e, Map<String, Object> body) {
        String id = String.valueOf(e.get("id"));
        String algorithm = s(body, "algorithm");
        if (algorithm == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Falta el algoritmo.");
        Map<String, Object> params = body.get("params") instanceof Map<?, ?> m ? new HashMap<>((Map<String, Object>) m) : new HashMap<>();
        params.remove(MlService.SCORE); // interno: solo lo usa /associate
        Source src = source(u, e);
        Map<String, Object> result;
        long t0 = System.nanoTime();
        try {
            result = ml.run(src.df(), algorithm, params);
        } catch (IllegalArgumentException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, ex.getMessage());
        }
        result.put("elapsedMs", (System.nanoTime() - t0) / 1_000_000);
        result.put("table", src.name());
        result.put("rows", src.df().rowCount());
        if (src.appId() == null) result.put("capsule", src.name());

        boolean save = !Boolean.FALSE.equals(body.get("save")) && !params.containsKey("input");
        if (save) {
            Object[] metric = primaryMetric(result);
            try {
                Map<String, Object> storedParams = new LinkedHashMap<>(params);
                String runId = repo.addRun(id, algorithm, s(body, "label"), json.writeValueAsString(storedParams),
                        json.writeValueAsString(result), (String) metric[0], (Double) metric[1]);
                result.put("runId", runId);
                result.put("metric_name", metric[0]);
                result.put("metric_value", metric[1]);
            } catch (Exception ex) {
                throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "No se pudo guardar la ejecución.");
            }
        }
        return result;
    }

    /**
     * Vuelve a entrenar con los datos actuales lo mismo que la última ejecución guardada (o la indicada): mismo
     * algoritmo y parámetros. Es lo que hace una automatización después de actualizar la cápsula.
     */
    public Map<String, Object> retrain(UserRecord u, String experimentId, String runId, String label) {
        Map<String, Object> e = requireVisible(u, experimentId);
        List<Map<String, Object>> runs = repo.listRuns(experimentId);
        if (runs.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "El experimento «" + e.get("name") + "» todavía no tiene ejecuciones que repetir.");
        Map<String, Object> base = runId == null || runId.isBlank() ? runs.get(0)
                : runs.stream().filter(r -> runId.equals(r.get("id"))).findFirst()
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Ejecución no encontrada."));
        Map<String, Object> params;
        try { params = json.readValue(String.valueOf(base.get("params_json")), new TypeReference<>() {}); }
        catch (Exception ex) { throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Los parámetros guardados son ilegibles."); }
        Map<String, Object> body = new HashMap<>();
        body.put("algorithm", base.get("algorithm"));
        body.put("params", params);
        body.put("label", label != null && !label.isBlank() ? label : base.get("label"));
        Map<String, Object> r = train(u, e, body);
        r.put("experiment", e.get("name"));
        r.put("experiment_id", experimentId);
        r.put("previous_metric", base.get("metric_value"));
        return r;
    }

    /** {@code POST /{id}/retrain {runId?, label?}}: repite la última ejecución (o la indicada) con los datos actuales. */
    @PostMapping("/{id}/retrain")
    public Map<String, Object> retrainEndpoint(HttpServletRequest req, @PathVariable String id, @RequestBody(required = false) Map<String, Object> body) {
        Map<String, Object> b = body == null ? Map.of() : body;
        return retrain(me(req), id, s(b, "runId"), s(b, "label"));
    }

    @GetMapping("/{id}/runs/{runId}")
    public Map<String, Object> runDetail(@PathVariable String id, @PathVariable String runId) {
        // Sin exigir acceso a la cápsula: los tableros donde se publicó el resultado deben poder dibujarlo.
        requireExp(id);
        String js = repo.runResult(id, runId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Ejecución no encontrada."));
        try {
            Map<String, Object> r = json.readValue(js, new TypeReference<>() {});
            r.put("runId", runId);
            return r;
        } catch (Exception ex) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "Resultado ilegible.");
        }
    }

    /**
     * "Asociar a": lleva el resultado de una ejecución a una app como tabla del modelo + hoja nueva. Body opcional
     * {@code {appId?, sheetTitle?}}; por defecto la app del experimento (obligatoria si la fuente es una cápsula: la
     * tabla resultado incluye entonces las columnas de la cápsula). Re-entrena de forma determinista con
     * {@code __score=true} para obtener la salida por fila.
     */
    @PostMapping("/{id}/runs/{runId}/associate")
    @SuppressWarnings("unchecked")
    public Map<String, Object> associate(HttpServletRequest req, @PathVariable String id, @PathVariable String runId,
                                         @RequestBody(required = false) Map<String, Object> body) {
        UserRecord u = me(req);
        Map<String, Object> e = requireVisible(u, id);
        Map<String, Object> b = body == null ? Map.of() : body;
        Map<String, Object> run = repo.getRun(id, runId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Ejecución no encontrada."));
        String srcApp = (String) e.get("app_id");
        String targetApp = s(b, "appId") == null ? srcApp : s(b, "appId");
        if (targetApp == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Elige la aplicación donde publicar el resultado.");
        apps.getApp(targetApp).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + targetApp));

        Map<String, Object> params;
        Map<String, Object> stored;
        try {
            params = json.readValue(String.valueOf(run.get("params_json")), new TypeReference<>() {});
            stored = json.readValue(String.valueOf(run.get("result_json")), new TypeReference<>() {});
        } catch (Exception ex) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "La ejecución guardada es ilegible.");
        }
        DataFrame df;
        String srcName;
        if (onCapsule(e)) {
            Source src = source(u, e);
            df = src.df();
            srcName = src.name();
        } else {
            Map<String, Object> row = findTable(srcApp, stored.get("table") == null ? null : String.valueOf(stored.get("table")));
            if (row == null) row = findTable(srcApp, (String) e.get("table"));
            if (row == null) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La tabla de origen de esta ejecución ya no existe en la aplicación.");
            df = store.load(srcApp, (String) row.get("id"));
            srcName = (String) row.get("name");
        }

        Map<String, Object> p = new HashMap<>(params);
        p.remove("input");
        p.put(MlService.SCORE, true);
        Map<String, Object> scored;
        try {
            scored = ml.run(df, String.valueOf(run.get("algorithm")), p);
        } catch (IllegalArgumentException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, ex.getMessage());
        }
        try {
            return association.associate(e, run, scored, df, srcName, targetApp, s(b, "sheetTitle"));
        } catch (IllegalArgumentException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, ex.getMessage());
        }
    }

    @DeleteMapping("/{id}/runs/{runId}")
    public Map<String, Object> deleteRun(HttpServletRequest req, @PathVariable String id, @PathVariable String runId) {
        requireVisible(me(req), id);
        repo.deleteRun(id, runId);
        return Map.of("ok", true);
    }

    /** Métrica principal por algoritmo (nombre, valor) para la lista de ejecuciones. */
    @SuppressWarnings("unchecked")
    static Object[] primaryMetric(Map<String, Object> r) {
        Object algo = r.get("algorithm");
        try {
            switch (String.valueOf(algo)) {
                case "kmeans", "hierarchical": return new Object[]{"Silueta", num(r.get("silhouette"))};
                case "dbscan": return new Object[]{"Grupos", num(r.get("clustersFound"))};
                case "pca": return new Object[]{"Componentes al 80%", num(r.get("components80"))};
                case "correlation": {
                    List<Map<String, Object>> pairs = (List<Map<String, Object>>) r.get("pairs");
                    return new Object[]{"|r| máximo", pairs == null || pairs.isEmpty() ? null : Math.abs(num(pairs.get(0).get("r")))};
                }
                case "anomaly": return new Object[]{"Atípicos", num(r.get("total"))};
                case "rules": return new Object[]{"Reglas", num(r.get("total"))};
                case "forecast": {
                    List<Map<String, Object>> fc = (List<Map<String, Object>>) r.get("forecast");
                    return new Object[]{"Próximo periodo", fc == null || fc.isEmpty() ? null : num(fc.get(0).get("value"))};
                }
                case "linear": {
                    Map<String, Object> t = (Map<String, Object>) (r.get("test") != null ? r.get("test") : r.get("train"));
                    return new Object[]{"R²", num(t.get("r2"))};
                }
                case "logistic": return new Object[]{"AUC", num(((Map<String, Object>) r.get("metrics")).get("auc"))};
                case "automl": {
                    Map<String, Object> best = (Map<String, Object>) r.get("best");
                    return withPrimary(best, "");
                }
                default: return withPrimary(r, "");
            }
        } catch (Exception ex) {
            return new Object[]{null, null};
        }
    }

    @SuppressWarnings("unchecked")
    private static Object[] withPrimary(Map<String, Object> r, String prefix) {
        Map<String, Object> ev = (Map<String, Object>) (r.get("test") != null ? r.get("test") : r.get("train"));
        if (ev == null) return new Object[]{null, null};
        if ("classification".equals(r.get("task"))) {
            Object auc = ev.get("auc");
            return auc != null ? new Object[]{prefix + "AUC", num(auc)} : new Object[]{prefix + "Exactitud", num(ev.get("accuracy"))};
        }
        return new Object[]{prefix + "R²", num(ev.get("r2"))};
    }

    private static Double num(Object o) {
        return o instanceof Number n ? n.doubleValue() : null;
    }
}
