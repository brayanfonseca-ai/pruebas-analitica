package io.datasense.web;

import io.datasense.engine.Associations;
import io.datasense.engine.DataFrame;
import io.datasense.engine.TableStore;
import io.datasense.repo.AppRepository;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Modelo de datos: asociaciones recomendadas y grafo del modelo. */
@RestController
@RequestMapping("/api/v1/apps/{appId}")
public class ModelController {

    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final io.datasense.repo.AssociationRepository assocRepo;
    private final io.datasense.repo.FieldOverrideRepository fieldOverrides;

    public ModelController(AppRepository apps, TableRepository tables, TableStore store,
                           io.datasense.repo.AssociationRepository assocRepo,
                           io.datasense.repo.FieldOverrideRepository fieldOverrides) {
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.assocRepo = assocRepo;
        this.fieldOverrides = fieldOverrides;
    }

    private Map<String, DataFrame> load(String appId) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
        Map<String, DataFrame> loaded = new HashMap<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            loaded.put((String) row.get("name"), store.load(appId, (String) row.get("id")));
        }
        return loaded;
    }

    @GetMapping("/associations/recommend")
    public List<Associations.Edge> recommend(@PathVariable String appId) {
        return Associations.recommend(load(appId));
    }

    @GetMapping("/model")
    public Map<String, Object> model(@PathVariable String appId) {
        appsExist(appId);
        Map<String, DataFrame> loaded = new HashMap<>();
        // Catálogo efectivo por tabla: displays (rename) y campos ocultos omitidos
        // en los nodos, sin cambiar el criterio de asociación (columnas físicas).
        Map<String, List<io.datasense.engine.EffectiveFields.Field>> tableFields = new HashMap<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            String name = (String) row.get("name");
            String tableId = (String) row.get("id");
            DataFrame df = store.load(appId, tableId);
            loaded.put(name, df);
            tableFields.put(name, io.datasense.engine.EffectiveFields.resolve(
                    name, df, fieldOverrides.list(appId, tableId)));
        }
        return Associations.buildModelGraph(loaded, tableFields);
    }

    // --- Asociaciones persistidas (personalizadas o aceptadas) ---
    @GetMapping("/associations")
    public List<Map<String, Object>> listAssociations(@PathVariable String appId) {
        appsExist(appId);
        return assocRepo.list(appId);
    }

    @PostMapping("/associations")
    @ResponseStatus(HttpStatus.CREATED)
    public Map<String, Object> createAssociation(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        appsExist(appId);
        Map<String, Object> a = assocRepo.save(appId, body, true);
        linkInModel(appId, a);
        return a;
    }

    @PutMapping("/associations")
    public Map<String, Object> acceptAssociation(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        appsExist(appId);
        Map<String, Object> a = assocRepo.save(appId, body, false);
        linkInModel(appId, a);
        return a;
    }

    @DeleteMapping("/associations/{assocId}")
    public org.springframework.http.ResponseEntity<Void> deleteAssociation(
            @PathVariable String appId, @PathVariable String assocId) {
        appsExist(appId);
        unlinkInModel(appId, assocId);
        assocRepo.delete(assocId);
        return org.springframework.http.ResponseEntity.noContent().build();
    }

    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.engine.DataModelService dataModels;

    /**
     * Una asociación aceptada o creada aquí une de verdad las tablas en el análisis: se añade como relación del Modelado de
     * datos (lo que usa el motor de consultas), marcada con {@code assoc_id}. Si esa relación ya existe (mismas tablas y
     * campos, en cualquier sentido), solo se reactiva. Antes se guardaba aparte y los gráficos seguían sin relacionarlas.
     */
    @SuppressWarnings("unchecked")
    private void linkInModel(String appId, Map<String, Object> a) {
        String l = String.valueOf(a.get("left_table")), r = String.valueOf(a.get("right_table"));
        List<String> fields = a.get("fields") instanceof List<?> fl ? fl.stream().map(String::valueOf).toList() : List.of();
        if (fields.isEmpty()) return;
        Map<String, Object> doc = dataModels.doc(appId);
        List<Object> rels = doc.get("relations") instanceof List<?> x ? (List<Object>) x : new java.util.ArrayList<>();
        for (Object o : rels) {
            if (!(o instanceof Map<?, ?> m)) continue;
            String ft = String.valueOf(m.get("from_table")), tt = String.valueOf(m.get("to_table"));
            boolean same = ((ft.equals(l) && tt.equals(r)) || (ft.equals(r) && tt.equals(l)))
                    && fields.equals(m.get("from_fields")) && fields.equals(m.get("to_fields"));
            if (same) { ((Map<String, Object>) m).put("active", true); ((Map<String, Object>) m).put("assoc_id", a.get("id")); doc.put("relations", rels); dataModels.save(appId, doc); return; }
        }
        Map<String, Object> rel = new java.util.LinkedHashMap<>();
        rel.put("id", "rel_" + io.datasense.repo.Ids.newId());
        rel.put("from_table", l);
        rel.put("from_fields", fields);
        rel.put("to_table", r);
        rel.put("to_fields", fields);
        rel.put("active", true);
        rel.put("origin", "manual");
        rel.put("assoc_id", a.get("id"));
        rel.put("created_at", io.datasense.repo.Ids.now());
        rels.add(rel);
        doc.put("relations", rels);
        dataModels.save(appId, doc);
    }

    /** Al quitar la asociación se quita también la relación del modelo que creó. */
    @SuppressWarnings("unchecked")
    private void unlinkInModel(String appId, String assocId) {
        Map<String, Object> doc = dataModels.doc(appId);
        if (doc.get("relations") instanceof List<?> x && ((List<Object>) x).removeIf(o -> o instanceof Map<?, ?> m && assocId.equals(String.valueOf(m.get("assoc_id")))))
            dataModels.save(appId, doc);
    }

    private void appsExist(String appId) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }
}
