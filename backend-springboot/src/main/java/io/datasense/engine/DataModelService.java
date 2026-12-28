package io.datasense.engine;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import io.datasense.repo.DataModelRepository;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Lee y guarda el documento del Modelado de datos y prepara las tablas y los enlaces que usa el motor asociativo
 * ({@link QueryEngine}): añade las tablas de enlace y calcula los enlaces efectivos.
 */
@Component
public class DataModelService {

    private static final Logger log = LoggerFactory.getLogger(DataModelService.class);

    private final DataModelRepository repo;
    private final ObjectMapper mapper = new ObjectMapper();

    public DataModelService(DataModelRepository repo) {
        this.repo = repo;
    }

    /** Tablas (con las de enlace) y enlaces efectivos para una consulta. */
    public record Prepared(Map<String, DataFrame> tables, List<DataModel.Link> links) {}

    /** Documento guardado (o uno vacío). Nunca lanza: si la tabla no existe aún, el modelo queda solo por nombre. */
    public Map<String, Object> doc(String appId) {
        try {
            String json = repo.getDocJson(appId).orElse(null);
            if (json == null || json.isBlank()) return new LinkedHashMap<>();
            return mapper.readValue(json, new TypeReference<LinkedHashMap<String, Object>>() {});
        } catch (Exception e) {
            log.warn("No se pudo leer el modelado de datos de {}: {}", appId, e.getMessage());
            return new LinkedHashMap<>();
        }
    }

    /** Evento: el Modelado de datos se guardó. */
    public record Saved(String appId, Map<String, Object> doc) {}

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private org.springframework.context.ApplicationEventPublisher events;

    public void save(String appId, Map<String, Object> doc) {
        try {
            doc.put("version", 1);
            repo.upsert(appId, mapper.writeValueAsString(doc));
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("No se pudo guardar el modelado de datos", e);
        }
        if (events != null) {
            try { events.publishEvent(new Saved(appId, doc)); }
            catch (RuntimeException e) { log.warn("No se pudo reflejar el modelado en el script de {}: {}", appId, e.getMessage()); }
        }
    }

    /**
     * Quita del documento todo lo que menciona tablas que salieron del modelo (borradas o retiradas por el script):
     * sus relaciones, el estado de sus asociaciones automáticas, sus posiciones y las tablas de enlace que las usaban
     * (con las relaciones y asociaciones quitadas por esas tablas de enlace). Nunca lanza.
     */
    @SuppressWarnings("unchecked")
    public void forgetTables(String appId, java.util.Collection<String> names) {
        try {
            Map<String, Object> doc = doc(appId);
            if (doc.isEmpty() || names == null || names.isEmpty()) return;
            java.util.Set<String> gone = new java.util.LinkedHashSet<>(names);
            boolean changed = false;
            if (doc.get("link_tables") instanceof List<?> l) {
                for (Object o : l)
                    if (o instanceof Map<?, ?> m && m.get("tables") instanceof List<?> ts && ts.stream().anyMatch(t -> gone.contains(String.valueOf(t))))
                        gone.add(String.valueOf(m.get("name")));
                changed |= ((List<Object>) l).removeIf(o -> o instanceof Map<?, ?> m && gone.contains(String.valueOf(m.get("name"))));
            }
            if (doc.get("relations") instanceof List<?> l) {
                // Primero, las relaciones que una tabla de enlace retirada se había llevado vuelven a su tabla de origen.
                for (Object o : l) {
                    if (!(o instanceof Map<?, ?> mm) || !(mm.get("link_redirect") instanceof Map<?, ?> red) || !gone.contains(String.valueOf(red.get("link")))) continue;
                    Map<String, Object> r = (Map<String, Object>) mm;
                    String side = String.valueOf(red.get("side"));
                    if (String.valueOf(red.get("link")).equals(String.valueOf(r.get(side + "_table")))) r.put(side + "_table", red.get("table"));
                    else r.put("active", true);
                    r.remove("link_redirect");
                    changed = true;
                }
                changed |= ((List<Object>) l).removeIf(o -> o instanceof Map<?, ?> m && (gone.contains(String.valueOf(m.get("from_table")))
                        || gone.contains(String.valueOf(m.get("to_table"))) || gone.contains(String.valueOf(m.get("link_table")))));
            }
            if (doc.get("auto_overrides") instanceof List<?> l)
                changed |= ((List<Object>) l).removeIf(o -> o instanceof Map<?, ?> m && (gone.contains(String.valueOf(m.get("left")))
                        || gone.contains(String.valueOf(m.get("right"))) || gone.contains(String.valueOf(m.get("by_link")))));
            if (doc.get("positions") instanceof Map<?, ?> p) for (String g : gone) changed |= ((Map<String, Object>) p).remove(g) != null;
            if (changed) save(appId, doc);
        } catch (RuntimeException e) {
            log.warn("No se pudo limpiar el modelado de datos de {}: {}", appId, e.getMessage());
        }
    }

    /** Añade las tablas de enlace y calcula los enlaces del modelo sobre las tablas cargadas. */
    public Prepared prepare(String appId, Map<String, DataFrame> loaded) {
        Map<String, Object> doc = doc(appId);
        Map<String, DataFrame> t = DataModel.withLinkTables(loaded, doc);
        migrate(appId, doc, t);
        return new Prepared(t, DataModel.links(t, doc));
    }

    /**
     * Conversión única de las apps que dependían de la asociación automática por nombre: si el documento aún no tiene
     * {@code auto_associate}, cada asociación por nombre activa (o inactiva) pasa a ser una relación explícita visible y
     * borrable ({@code origin: manual}, {@code converted: true}) y el documento queda con {@code auto_associate: false},
     * de modo que las tablas que se carguen después ya no se unen solas. Las asociaciones quitadas no se convierten.
     * Modifica {@code doc} en sitio. {@code tables} debe incluir las tablas de enlace. Nunca lanza.
     */
    @SuppressWarnings("unchecked")
    public synchronized void migrate(String appId, Map<String, Object> doc, Map<String, DataFrame> tables) {
        if (doc == null || doc.containsKey("auto_associate")) return;
        try {
            Map<String, Object> fresh = doc(appId); // otra petición pudo convertirla mientras tanto
            if (fresh.containsKey("auto_associate")) { doc.clear(); doc.putAll(fresh); return; }
            int n = convertAutoLinks(doc, tables);
            doc.put("auto_associate", false);
            save(appId, doc);
            if (n > 0) log.info("Modelado de datos de {}: {} asociaciones por nombre convertidas en relaciones explícitas", appId, n);
        } catch (RuntimeException e) {
            log.warn("No se pudo convertir las asociaciones automáticas de {}: {}", appId, e.getMessage());
        }
    }

    /**
     * Convierte cada asociación por nombre activa o inactiva (no quitada y no cubierta ya por una relación explícita) en
     * una relación explícita {@code origin: manual, converted: true}. Modifica {@code doc}; devuelve cuántas creó.
     */
    @SuppressWarnings("unchecked")
    public int convertAutoLinks(Map<String, Object> doc, Map<String, DataFrame> tables) {
        List<Object> rels = doc.get("relations") instanceof List<?> l ? (List<Object>) l : new java.util.ArrayList<>();
        java.util.Set<String> covered = DataModel.explicitPairs(doc);
        int n = 0;
        if (tables != null) {
            List<String> names = new java.util.ArrayList<>(tables.keySet());
            java.util.Collections.sort(names);
            for (int i = 0; i < names.size(); i++) for (int j = i + 1; j < names.size(); j++) {
                String a = names.get(i), b = names.get(j);
                DataFrame da = tables.get(a), db = tables.get(b);
                if (da == null || db == null) continue;
                for (String f : da.columns()) {
                    if (db.indexOf(f) < 0 || covered.contains(DataModel.pairKey(a, f, b, f))) continue;
                    String state = DataModel.autoState(doc, a, b, f);
                    if ("deleted".equals(state)) continue;
                    Map<String, Object> rel = new LinkedHashMap<>();
                    rel.put("id", "rel_" + io.datasense.repo.Ids.newId());
                    rel.put("from_table", a);
                    rel.put("from_fields", List.of(f));
                    rel.put("to_table", b);
                    rel.put("to_fields", List.of(f));
                    rel.put("active", state == null);
                    rel.put("origin", "manual");
                    rel.put("converted", true);
                    rel.put("created_at", io.datasense.repo.Ids.now());
                    rels.add(rel);
                    n++;
                }
            }
        }
        doc.put("relations", rels);
        return n;
    }

    /** Guarda la preferencia de asociación automática por nombre ({@code auto_associate}). */
    public void setAutoAssociate(String appId, Map<String, Object> doc, boolean on) {
        doc.put("auto_associate", on);
        save(appId, doc);
    }
}
