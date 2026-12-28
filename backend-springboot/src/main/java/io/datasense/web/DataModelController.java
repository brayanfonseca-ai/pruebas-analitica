package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.DataModel;
import io.datasense.engine.DataModelService;
import io.datasense.engine.EffectiveFields;
import io.datasense.engine.TableStore;
import io.datasense.engine.connect.ScriptSqlEdit;
import io.datasense.repo.AppRepository;
import io.datasense.repo.FieldOverrideRepository;
import io.datasense.repo.Ids;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Modelado de datos (entidad-relación, estilo Power BI sobre el motor asociativo de Qlik).
 *
 * <p>{@code GET /data-model} devuelve las tablas (con el perfil de cada campo: tipo, % de unicidad, clave candidata),
 * las relaciones (automáticas por nombre y explícitas campo A ↔ campo B, con cardinalidad y % de coincidencia), las
 * tablas de enlace, los avisos de clave sintética y de bucle, y relaciones sugeridas entre campos de nombre distinto.
 * El resto de rutas modifican el documento ({@code data_model.doc_json}) que el motor usa en cada consulta.</p>
 */
@RestController
@RequestMapping("/api/v1/apps/{appId}/data-model")
public class DataModelController {

    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final FieldOverrideRepository fieldOverrides;
    private final DataModelService models;

    public DataModelController(AppRepository apps, TableRepository tables, TableStore store,
                               FieldOverrideRepository fieldOverrides, DataModelService models) {
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.fieldOverrides = fieldOverrides;
        this.models = models;
    }

    @org.springframework.beans.factory.annotation.Autowired
    private OrphanTables orphanTables;

    /**
     * Retira del modelo (con respaldo en {@code backups/tablas-retiradas}) tablas que el script ya no produce.
     * Body {@code {tables:[nombres]}}; sin nombres retira todas las marcadas {@code not_in_script}.
     */
    @PostMapping("/retire")
    public Map<String, Object> retire(@PathVariable String appId, @RequestBody(required = false) Map<String, Object> body) {
        requireApp(appId);
        Set<String> stale = orphanTables.notInScript(appId);
        List<String> wanted = body == null ? List.of() : DataModel.strings(body.get("tables"));
        List<String> names = new ArrayList<>();
        for (Map<String, Object> t : tables.listTables(appId)) {
            String n = String.valueOf(t.get("name")), k = n.strip().toLowerCase(java.util.Locale.ROOT);
            if (stale.contains(k) && (wanted.isEmpty() || wanted.stream().anyMatch(w -> w.strip().equalsIgnoreCase(n.strip())))) names.add(n);
        }
        List<String> done = names.isEmpty() ? List.of() : orphanTables.retireNow(appId, names);
        return Map.of("retired", done, "errors", orphanTables.lastErrors(appId), "backup_dir", orphanTables.backupDir(appId));
    }

    /* ============================== Lectura ============================== */

    @GetMapping
    public Map<String, Object> get(@PathVariable String appId) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        List<DataModel.Link> links = DataModel.links(l.frames, doc);
        Set<String> notInScript = orphanTables.notInScript(appId);

        List<Map<String, Object>> tableOut = new ArrayList<>();
        Map<String, Object> positions = positions(doc);
        for (var e : l.frames.entrySet()) {
            String name = e.getKey();
            DataFrame df = e.getValue();
            Map<String, Object> t = new LinkedHashMap<>();
            t.put("name", name);
            t.put("id", l.ids.get(name));
            t.put("kind", l.linkNames.contains(name) ? "link" : name.startsWith("ML_") ? "ml" : "table");
            t.put("rows", df.rowCount());
            List<Map<String, Object>> fields = DataModel.fieldProfiles(df);
            Map<String, EffectiveFields.Field> eff = l.effective.getOrDefault(name, Map.of());
            for (Map<String, Object> f : fields) {
                EffectiveFields.Field ef = eff.get(String.valueOf(f.get("name")));
                if (ef != null) {
                    f.put("display", ef.display());
                    f.put("type", ef.type());
                    if (ef.hidden()) f.put("hidden", true);
                }
            }
            t.put("fields", fields);
            if (positions.get(name) != null) t.put("position", positions.get(name));
            if (!l.linkNames.contains(name) && notInScript.contains(name.strip().toLowerCase(java.util.Locale.ROOT))) t.put("not_in_script", true);
            tableOut.add(t);
        }

        List<Map<String, Object>> rels = relations(l.frames, doc);
        Map<String, Object> warnings = new LinkedHashMap<>();
        warnings.put("synthetic_keys", DataModel.syntheticKeys(links));
        warnings.put("loops", DataModel.loops(links));
        List<Map<String, Object>> broken = new ArrayList<>();
        for (Map<String, Object> r : rels) if (Boolean.FALSE.equals(r.get("valid"))) broken.add(Map.of("id", r.get("id"), "reason", r.getOrDefault("reason", "")));
        warnings.put("broken_relations", broken);
        List<String> stale = new ArrayList<>();
        for (Map<String, Object> t : tableOut) if (Boolean.TRUE.equals(t.get("not_in_script"))) stale.add(String.valueOf(t.get("name")));
        warnings.put("not_in_script", stale);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("app_id", appId);
        out.put("tables", tableOut);
        out.put("relations", rels);
        out.put("link_tables", listOf(doc, "link_tables"));
        out.put("warnings", warnings);
        out.put("auto_associate", DataModel.autoAssociate(doc));
        out.put("zoom", doc.get("zoom"));
        return out;
    }

    /**
     * Sugerencias de relaciones (opt-in: el modelo no las calcula ni las aplica solo). Mezcla campos de nombre distinto
     * cuyos valores coinciden con la clave de otra tabla ({@code kind: value_match}) y campos con el MISMO nombre y tipo
     * ({@code kind: same_name}), solo entre tablas que aún no están relacionadas por ese campo. Para aceptar una, crea la
     * relación con {@code POST /relations}.
     */
    @GetMapping("/suggestions")
    public Map<String, Object> suggestions(@PathVariable String appId) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        List<DataModel.Link> links = DataModel.links(l.frames, doc);
        List<Map<String, Object>> out = new ArrayList<>();
        for (Map<String, Object> s : DataModel.suggestSameName(l.frames, links, l.linkNames)) out.add(s);
        for (Map<String, Object> s : DataModel.suggest(l.frames, links, l.linkNames)) {
            s.put("kind", "value_match");
            out.add(s);
        }
        return Map.of("suggestions", out);
    }

    /** Cardinalidad y % de coincidencia de una relación sin guardarla (diálogo «Nueva relación»). */
    @PostMapping("/relations/preview")
    public Map<String, Object> preview(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        Map<String, Object> r = normalize(body);
        Map<String, Object> out = new LinkedHashMap<>(r);
        out.putAll(DataModel.profile(l.frames.get(str(r.get("from_table"))), DataModel.strings(r.get("from_fields")),
                l.frames.get(str(r.get("to_table"))), DataModel.strings(r.get("to_fields"))));
        return out;
    }

    /* ============================== Relaciones ============================== */

    @PostMapping("/relations")
    @ResponseStatus(HttpStatus.CREATED)
    public synchronized Map<String, Object> create(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        Map<String, Object> r = normalize(body);
        validate(l, r);
        String a = str(r.get("from_table")), b = str(r.get("to_table"));
        List<String> af = DataModel.strings(r.get("from_fields")), bf = DataModel.strings(r.get("to_fields"));
        // Mismo nombre en un solo campo = la asociación automática: se reactiva en vez de duplicarla.
        if (DataModel.autoAssociate(doc) && af.size() == 1 && af.equals(bf)) {
            String state = DataModel.autoState(doc, a, b, af.get(0));
            if (state == null) throw conflict("Ya existe: «" + a + "» y «" + b + "» se asocian automáticamente por «" + af.get(0) + "».");
            removeOverride(doc, a, b, af.get(0));
            models.save(appId, doc);
            return find(load(appId, doc).frames, doc, DataModel.autoId(a, b, af.get(0)));
        }
        for (Map<String, Object> ex : rels(doc)) {
            DataModel.Link x = DataModel.toLink(ex);
            if (x == null) continue;
            boolean same = x.a().equals(a) && x.b().equals(b) && x.af().equals(af) && x.bf().equals(bf);
            boolean rev = x.a().equals(b) && x.b().equals(a) && x.af().equals(bf) && x.bf().equals(af);
            if (same || rev) throw conflict("Esa relación ya existe.");
        }
        Map<String, Object> rel = new LinkedHashMap<>();
        rel.put("id", "rel_" + Ids.newId());
        rel.put("from_table", a);
        rel.put("from_fields", af);
        rel.put("to_table", b);
        rel.put("to_fields", bf);
        rel.put("active", !Boolean.FALSE.equals(body.get("active")));
        rel.put("origin", body.get("origin") == null ? "manual" : str(body.get("origin")));
        rel.put("created_at", Ids.now());
        rels(doc).add(rel);
        models.save(appId, doc);
        return find(l.frames, doc, str(rel.get("id")));
    }

    /**
     * Edita una relación: {@code active} (activar/desactivar) y/o tablas y campos. Editar los campos de una asociación
     * automática la convierte en una relación explícita (la automática queda quitada).
     */
    @PutMapping("/relations/{relId}")
    public synchronized Map<String, Object> update(@PathVariable String appId, @PathVariable String relId,
                                                   @RequestBody Map<String, Object> body) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        boolean changesFields = body.containsKey("from_fields") || body.containsKey("to_fields")
                || body.containsKey("from_field") || body.containsKey("to_field")
                || body.containsKey("from_table") || body.containsKey("to_table");
        if (relId.startsWith("auto~")) {
            String[] p = autoParts(relId);
            if (changesFields) {
                Map<String, Object> base = new LinkedHashMap<>();
                base.put("from_table", p[0]); base.put("from_fields", List.of(p[2]));
                base.put("to_table", p[1]); base.put("to_fields", List.of(p[2]));
                base.putAll(body);
                Map<String, Object> r = normalize(base);
                validate(l, r);
                setOverride(doc, p[0], p[1], p[2], "deleted", null);
                Map<String, Object> rel = new LinkedHashMap<>(r);
                rel.put("id", "rel_" + Ids.newId());
                rel.put("active", !Boolean.FALSE.equals(body.get("active")));
                rel.put("origin", "manual");
                rel.put("created_at", Ids.now());
                rels(doc).add(rel);
                models.save(appId, doc);
                return find(l.frames, doc, str(rel.get("id")));
            }
            if (body.containsKey("active")) {
                if (Boolean.TRUE.equals(body.get("active"))) removeOverride(doc, p[0], p[1], p[2]);
                else setOverride(doc, p[0], p[1], p[2], "inactive", null);
            }
            models.save(appId, doc);
            return find(l.frames, doc, relId);
        }
        Map<String, Object> rel = rels(doc).stream().filter(x -> relId.equals(x.get("id"))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Relación no encontrada: " + relId));
        if (changesFields) {
            Map<String, Object> merged = new LinkedHashMap<>(rel);
            merged.putAll(body);
            Map<String, Object> r = normalize(merged);
            if (!"link".equals(rel.get("origin"))) validate(l, r);
            rel.put("from_table", r.get("from_table"));
            rel.put("from_fields", r.get("from_fields"));
            rel.put("to_table", r.get("to_table"));
            rel.put("to_fields", r.get("to_fields"));
        }
        if (body.containsKey("active")) rel.put("active", !Boolean.FALSE.equals(body.get("active")));
        rel.put("updated_at", Ids.now());
        models.save(appId, doc);
        return find(l.frames, doc, relId);
    }

    /** Borra una relación explícita; en una automática la quita (equivale a renombrar el campo en una de las tablas). */
    @DeleteMapping("/relations/{relId}")
    public synchronized ResponseEntity<Void> delete(@PathVariable String appId, @PathVariable String relId,
                                                    jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        if (relId.startsWith("auto~")) {
            String[] p = autoParts(relId);
            setOverride(doc, p[0], p[1], p[2], "deleted", null);
        } else {
            Map<String, Object> gone = rels(doc).stream().filter(x -> relId.equals(x.get("id"))).findFirst()
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Relación no encontrada: " + relId));
            if (gone.get("script_tab") != null) { dropCompositeKey(appId, doc, gone, request); return ResponseEntity.noContent().build(); }
            rels(doc).remove(gone);
            // Una clave compuesta sustituyó las asociaciones automáticas de sus campos: al borrarla, vuelven.
            DataModel.Link lk = DataModel.toLink(gone);
            if ("composite".equals(gone.get("origin")) && lk != null)
                for (String f : lk.af()) listOf(doc, "auto_overrides").removeIf(o -> pairIs(o, lk.a(), lk.b(), f) && o.get("by_link") == null);
        }
        models.save(appId, doc);
        return ResponseEntity.noContent().build();
    }

    /** Borra la llave compuesta {@code DELETE /composite-key/{relId}}: lo mismo que borrar su relación. */
    @DeleteMapping("/composite-key/{relId}")
    public synchronized ResponseEntity<Void> deleteCompositeKey(@PathVariable String appId, @PathVariable String relId,
                                                                jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Map<String, Object> gone = rels(doc).stream().filter(x -> relId.equals(x.get("id")) && "composite".equals(x.get("origin"))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Llave compuesta no encontrada: " + relId));
        if (gone.get("script_tab") != null) dropCompositeKey(appId, doc, gone, request);
        else { rels(doc).remove(gone); models.save(appId, doc); }
        return ResponseEntity.noContent().build();
    }

    /** Quita la pestaña de la llave del script, reconstruye las dos tablas (sin el campo %Key) y devuelve las relaciones que unió. */
    @SuppressWarnings("unchecked")
    private void dropCompositeKey(String appId, Map<String, Object> doc, Map<String, Object> gone, jakarta.servlet.http.HttpServletRequest request) {
        String a = str(gone.get("from_table")), b = str(gone.get("to_table")), tab = str(gone.get("script_tab"));
        String text = ScriptSqlEdit.removeTab(scriptText(appId), tab);
        rebuild(appId, request, text, List.of(a, b));
        saveScript(appId, text, "Modelo de datos: quitar la llave compuesta " + a + " ↔ " + b, request);
        rels(doc).remove(gone);
        if (gone.get("replaced") instanceof List<?> old) for (Object o : old) if (o instanceof Map<?, ?> m) rels(doc).add((Map<String, Object>) m);
        for (String f : DataModel.strings(gone.get("source_fields_from")))
            listOf(doc, "auto_overrides").removeIf(o -> pairIs(o, a, b, f) && o.get("by_link") == null);
        models.save(appId, doc);
    }

    /**
     * Llave compuesta entre dos tablas (resuelve una clave sintética, como en Qlik): se escribe en el script una pestaña
     * {@code Llave_<A>_<B>} que añade a las dos tablas el campo {@code %Key_<A>_<B>} = campos unidos con «|», y las
     * relaciones que ya unen ese par se sustituyen por UNA relación {@code A.%Key ↔ B.%Key}. Los campos originales se
     * conservan. Body {@code {left, right, fields?}}; sin {@code fields} se unen todas las relaciones explícitas activas
     * del par; con {@code fields} (mismo nombre en las dos tablas) se crea con ellos.
     */
    @PostMapping("/composite-key")
    @ResponseStatus(HttpStatus.CREATED)
    public synchronized Map<String, Object> compositeKey(@PathVariable String appId, @RequestBody Map<String, Object> body,
                                                         jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        String a = str(body.get("left")), b = str(body.get("right"));
        DataFrame da = l.frames.get(a), db = l.frames.get(b);
        if (da == null || db == null) throw bad("Indica dos tablas existentes en «left» y «right».");
        if (l.linkNames.contains(a) || l.linkNames.contains(b)) throw bad("Una tabla de enlace no lleva llave compuesta.");
        List<String> fields = DataModel.strings(body.get("fields"));
        List<String> af = new ArrayList<>(), bf = new ArrayList<>();
        List<Map<String, Object>> merged = new ArrayList<>();
        if (fields.isEmpty()) {
            // Sin «fields»: se unen en una sola las relaciones explícitas activas que ya hay entre las dos tablas.
            for (Map<String, Object> r : rels(doc)) {
                DataModel.Link x = DataModel.toLink(r);
                if (x == null || Boolean.FALSE.equals(r.get("active")) || "link".equals(r.get("origin")) || x.af().size() != x.bf().size()) continue;
                boolean fwd = x.a().equals(a) && x.b().equals(b), rev = x.a().equals(b) && x.b().equals(a);
                if (!fwd && !rev) continue;
                af.addAll(fwd ? x.af() : x.bf());
                bf.addAll(fwd ? x.bf() : x.af());
                merged.add(r);
            }
            // Y las asociaciones automáticas por nombre vigentes del par (como la clave sintética de Qlik).
            if (DataModel.autoAssociate(doc)) {
                Set<String> covered = DataModel.explicitPairs(doc);
                for (String f : da.columns())
                    if (db.indexOf(f) >= 0 && !af.contains(f) && DataModel.autoState(doc, a, b, f) == null
                            && !covered.contains(DataModel.pairKey(a, f, b, f))) { af.add(f); bf.add(f); }
            }
        } else {
            for (String f : fields) if (da.indexOf(f) < 0 || db.indexOf(f) < 0) throw bad("El campo «" + f + "» no está en las dos tablas.");
            af.addAll(fields);
            bf.addAll(fields);
            for (Map<String, Object> r : rels(doc)) {
                DataModel.Link x = DataModel.toLink(r);
                if (x == null || "link".equals(r.get("origin")) || x.af().size() != 1 || x.bf().size() != 1) continue;
                boolean fwd = x.a().equals(a) && x.b().equals(b), rev = x.a().equals(b) && x.b().equals(a);
                if ((fwd && fields.contains(x.af().get(0)) && x.af().equals(x.bf())) || (rev && fields.contains(x.bf().get(0)) && x.af().equals(x.bf()))) merged.add(r);
            }
        }
        if (af.size() < 2) throw bad("Una clave compuesta necesita al menos dos campos: relaciónalos antes o indica «fields».");
        String key = "%Key_" + a + "_" + b, tab = "Llave_" + a + "_" + b;
        if (da.indexOf(key) >= 0 || db.indexOf(key) >= 0) throw conflict("Ya existe el campo «" + key + "»: esa llave compuesta ya está creada.");
        String text0 = scriptText(appId);
        requireBlocks(text0, List.of(a, b));
        if (ScriptSqlEdit.hasTab(text0, tab)) throw conflict("El script ya tiene una pestaña «" + tab + "».");
        String stmt = addKey(a, af, key) + "\n\n" + addKey(b, bf, key);
        String text = ScriptSqlEdit.appendTab(text0, tab, stmt);
        rebuildOrRestore(appId, request, text, text0, List.of(a, b), null);
        for (String t : List.of(a, b))
            if (load(appId, doc).frames.get(t).indexOf(key) < 0) {
                rebuild(appId, request, text0, List.of(a, b));
                throw bad("No se creó la llave (el script no se modificó): «" + t + "» no recibió el campo «" + key + "».");
            }
        saveScript(appId, text, "Modelo de datos: llave compuesta " + a + " ↔ " + b + " (" + String.join(" + ", af) + ")", request);

        rels(doc).removeAll(merged);
        if (DataModel.autoAssociate(doc)) for (String f : af) if (af.equals(bf)) setOverride(doc, a, b, f, "deleted", null);
        Map<String, Object> rel = new LinkedHashMap<>();
        rel.put("id", "rel_" + Ids.newId());
        rel.put("from_table", a);
        rel.put("from_fields", List.of(key));
        rel.put("to_table", b);
        rel.put("to_fields", List.of(key));
        rel.put("active", true);
        rel.put("origin", "composite");
        rel.put("script_tab", tab);
        rel.put("source_fields_from", af);
        rel.put("source_fields_to", bf);
        rel.put("replaced", merged);
        rel.put("created_at", Ids.now());
        rels(doc).add(rel);
        models.save(appId, doc);
        Map<String, Object> out = new LinkedHashMap<>(find(load(appId, doc).frames, doc, str(rel.get("id"))));
        out.put("key_field", key);
        out.put("script_tab", tab);
        out.put("script", stmt);
        return out;
    }

    /* ============================== Tablas de enlace ============================== */

    /**
     * Crea una tabla de enlace (link table, como en Qlik) como tabla real del script: una pestaña {@code Link_Table} con
     * {@code CREATE TABLE <nombre> AS SELECT DISTINCT <campos comunes unidos> AS "Pk_Link_<Ti>", <comunes> FROM Ti UNION ALL BY NAME …}
     * y, para cada hecho, {@code CREATE OR REPLACE TABLE Ti AS SELECT * [EXCLUDE (<comunes>)], <misma unión> AS "Pk_Link_<Ti>" FROM Ti}.
     * Cada hecho se relaciona solo con la tabla de enlace por su {@code Pk_Link}; las relaciones directas entre hechos por
     * esos campos se suspenden y las de las dimensiones (p. ej. el calendario por fecha) pasan a la tabla de enlace.
     * Body {@code {tables:[A,B,…], fields?:[…], name?, drop_common_fields?=true}}.
     */
    @PostMapping("/link-tables")
    @ResponseStatus(HttpStatus.CREATED)
    public synchronized Map<String, Object> createLinkTable(@PathVariable String appId, @RequestBody Map<String, Object> body,
                                                            jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        List<String> srcs = DataModel.strings(body.get("tables"));
        if (srcs.size() < 2) throw bad("Una tabla de enlace necesita al menos dos tablas.");
        for (String t : srcs) {
            if (!l.frames.containsKey(t)) throw bad("No existe la tabla «" + t + "».");
            if (l.linkNames.contains(t)) throw bad("«" + t + "» ya es una tabla de enlace.");
        }
        List<String> fields = DataModel.strings(body.get("fields"));
        if (fields.isEmpty()) {
            for (String c : l.frames.get(srcs.get(0)).columns()) {
                boolean all = true;
                for (String t : srcs) if (l.frames.get(t).indexOf(c) < 0) { all = false; break; }
                if (all) fields.add(c);
            }
        }
        if (fields.isEmpty()) throw bad("Las tablas no tienen campos en común: indica «fields».");
        for (String f : fields) for (String t : srcs)
            if (l.frames.get(t).indexOf(f) < 0) throw bad("El campo «" + f + "» no está en «" + t + "».");
        boolean drop = !Boolean.FALSE.equals(body.get("drop_common_fields"));
        String text0 = scriptText(appId);
        String name = body.get("name") == null || str(body.get("name")).isBlank() ? null : str(body.get("name")).trim();
        if (name == null) { name = "LINK_TABLE"; for (int k = 2; taken(l, text0, name); k++) name = "LINK_TABLE_" + k; }
        else if (taken(l, text0, name)) throw conflict("Ya existe una tabla llamada «" + name + "».");
        Map<String, String> pk = new LinkedHashMap<>();
        for (String t : srcs) {
            String k = "Pk_Link_" + t;
            if (l.frames.get(t).indexOf(k) >= 0) throw conflict("«" + t + "» ya tiene el campo «" + k + "».");
            pk.put(t, k);
        }
        requireBlocks(text0, srcs);
        String tab = ScriptSqlEdit.hasTab(text0, "Link_Table") ? "Link_Table_" + name : "Link_Table";
        if (ScriptSqlEdit.hasTab(text0, tab)) throw conflict("El script ya tiene una pestaña «" + tab + "».");
        String commons = String.join(", ", fields.stream().map(ScriptSqlEdit::ident).toList());
        List<String> parts = new ArrayList<>();
        for (String t : srcs)
            parts.add("SELECT DISTINCT " + concat(fields) + " AS " + ScriptSqlEdit.ident(pk.get(t)) + ", " + commons + " FROM " + ScriptSqlEdit.ident(t));
        StringBuilder stmt = new StringBuilder("CREATE TABLE " + ScriptSqlEdit.ident(name) + " AS\n" + String.join("\nUNION ALL BY NAME\n", parts) + ";");
        for (String t : srcs)
            stmt.append("\n\nCREATE OR REPLACE TABLE ").append(ScriptSqlEdit.ident(t)).append(" AS\nSELECT *").append(drop ? " EXCLUDE (" + commons + ")" : "")
                .append(", ").append(concat(fields)).append(" AS ").append(ScriptSqlEdit.ident(pk.get(t))).append("\nFROM ").append(ScriptSqlEdit.ident(t)).append(';');
        String text = ScriptSqlEdit.appendTab(text0, tab, stmt.toString());
        List<String> touched = new ArrayList<>(srcs);
        touched.add(name);
        rebuildOrRestore(appId, request, text, text0, touched, name);
        Loaded built = load(appId, doc);
        String failed = !built.frames.containsKey(name) ? name
                : srcs.stream().filter(t -> built.frames.get(t).indexOf(pk.get(t)) < 0).findFirst().orElse(null);
        if (failed != null) {
            rebuild(appId, request, text0, srcs);
            dropTable(appId, name);
            throw bad("No se creó la tabla de enlace (el script no se modificó): «" + failed + "» no se pudo construir.");
        }
        saveScript(appId, text, "Modelo de datos: tabla de enlace " + name + " (" + String.join(", ", srcs) + ")", request);

        Map<String, Object> lt = new LinkedHashMap<>();
        lt.put("name", name);
        lt.put("tables", srcs);
        lt.put("fields", fields);
        lt.put("keys", pk);
        lt.put("materialized", true);
        lt.put("script_tab", tab);
        lt.put("drop_common_fields", drop);
        lt.put("created_at", Ids.now());
        listOf(doc, "link_tables").add(lt);
        for (String s : srcs) {
            Map<String, Object> rel = new LinkedHashMap<>();
            rel.put("id", "rel_" + Ids.newId());
            rel.put("from_table", s);
            rel.put("from_fields", List.of(pk.get(s)));
            rel.put("to_table", name);
            rel.put("to_fields", List.of(pk.get(s)));
            rel.put("active", true);
            rel.put("origin", "link");
            rel.put("link_table", name);
            rel.put("created_at", Ids.now());
            rels(doc).add(rel);
        }
        // Las relaciones explícitas de otras tablas (dimensiones) hacia un origen por esos campos pasan a la tabla de
        // enlace (que tiene esos campos con el mismo nombre); si dos quedan iguales, la repetida se suspende.
        Set<String> seenRedirect = new HashSet<>();
        for (Map<String, Object> r : rels(doc)) {
            if ("link".equals(r.get("origin")) || Boolean.FALSE.equals(r.get("active"))) continue;
            for (String side : List.of("from", "to")) {
                String other = "from".equals(side) ? "to" : "from";
                String s = str(r.get(side + "_table")), t = str(r.get(other + "_table"));
                List<String> sf = DataModel.strings(r.get(side + "_fields"));
                if (!srcs.contains(s) || srcs.contains(t) || l.linkNames.contains(t) || !fields.containsAll(sf)) continue;
                String sig = t + "\u0000" + DataModel.strings(r.get(other + "_fields")) + "\u0000" + sf;
                Map<String, Object> red = new LinkedHashMap<>();
                red.put("link", name);
                red.put("side", side);
                red.put("table", s);
                r.put("link_redirect", red);
                if (seenRedirect.add(sig)) r.put(side + "_table", name);
                else r.put("active", false);
                break;
            }
        }
        // Como en Qlik, los hechos ya no se relacionan entre sí (por ningún campo): solo con la tabla de enlace. Las relaciones
        // directas entre ellos se suspenden y vuelven al quitarla.
        for (Map<String, Object> r : rels(doc)) {
            DataModel.Link x = DataModel.toLink(r);
            if (x == null || "link".equals(r.get("origin")) || Boolean.FALSE.equals(r.get("active")) || r.get("link_redirect") != null) continue;
            if (srcs.contains(x.a()) && srcs.contains(x.b())) {
                r.put("active", false);
                r.put("suspended_by", name);
            }
        }
        // Asociación automática por nombre: se quitan los enlaces directos por esos campos y, como en Qlik, cualquier otro
        // campo con el mismo nombre entre dos hechos (vuelven al quitar la tabla de enlace).
        if (DataModel.autoAssociate(doc)) {
            for (int i = 0; i < srcs.size(); i++) for (int j = i + 1; j < srcs.size(); j++) {
                DataFrame fi = built.frames.get(srcs.get(i)), fj = built.frames.get(srcs.get(j));
                if (fi == null || fj == null) continue;
                for (String f : fi.columns())
                    if (fj.indexOf(f) >= 0 && DataModel.autoState(doc, srcs.get(i), srcs.get(j), f) == null)
                        setOverride(doc, srcs.get(i), srcs.get(j), f, "deleted", name);
            }
            Set<String> srcSet = new HashSet<>(srcs);
            for (String f : fields) {
                for (int i = 0; i < srcs.size(); i++) {
                    for (int j = i + 1; j < srcs.size(); j++) setOverride(doc, srcs.get(i), srcs.get(j), f, "deleted", name);
                    setOverride(doc, srcs.get(i), name, f, "deleted", name);
                }
                for (var e : built.frames.entrySet()) {
                    String t = e.getKey();
                    if (srcSet.contains(t) || t.equals(name) || built.linkNames.contains(t) || e.getValue().indexOf(f) < 0) continue;
                    for (String s : srcs) setOverride(doc, t, s, f, "deleted", name);
                }
            }
        }
        models.save(appId, doc);
        Map<String, Object> out = new LinkedHashMap<>(lt);
        out.put("rows", load(appId, doc).frames.get(name).rowCount());
        out.put("script", stmt.toString());
        List<String> warnings = new ArrayList<>();
        String linkName = name;
        int moved = drop ? repoint(appId, new HashSet<>(srcs), new HashSet<>(fields), t -> linkName, warnings) : 0;
        out.put("repointed_objects", moved);
        if (moved > 0) warnings.add(0, moved + " campo(s) de objetos de las hojas que usaban los campos comunes de los hechos ahora usan «" + name + "».");
        out.put("warnings", warnings);
        return out;
    }

    /** Borra una tabla de enlace y deshace lo que hizo (su pestaña del script, sus relaciones y las que reemplazaba vuelven). */
    @DeleteMapping("/link-tables/{name}")
    public synchronized ResponseEntity<Void> deleteLinkTable(@PathVariable String appId, @PathVariable String name,
                                                             jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Map<String, Object> lt = listOf(doc, "link_tables").stream().filter(x -> name.equals(x.get("name"))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Tabla de enlace no encontrada: " + name));
        if (Boolean.TRUE.equals(lt.get("materialized"))) {
            List<String> srcs = DataModel.strings(lt.get("tables"));
            String text = ScriptSqlEdit.removeTab(scriptText(appId), str(lt.get("script_tab")));
            rebuild(appId, request, text, srcs);
            dropTable(appId, name);
            saveScript(appId, text, "Modelo de datos: quitar la tabla de enlace " + name, request);
            // Los objetos que usaban la tabla de enlace vuelven al primer hecho que tiene el campo.
            Map<String, DataFrame> frames = load(appId, doc).frames;
            repoint(appId, Set.of(name), null, f -> srcs.stream().filter(t -> frames.containsKey(t) && frames.get(t).indexOf(f) >= 0).findFirst().orElse(null), new ArrayList<>());
        }
        listOf(doc, "link_tables").remove(lt);
        rels(doc).removeIf(x -> name.equals(x.get("link_table")));
        listOf(doc, "auto_overrides").removeIf(x -> name.equals(x.get("by_link")));
        for (Map<String, Object> r : rels(doc)) {
            if (name.equals(r.get("suspended_by"))) { r.put("active", true); r.remove("suspended_by"); }
        }
        // Las relaciones que se llevaron a la tabla de enlace vuelven a su tabla de origen (y las suspendidas, activas).
        for (Map<String, Object> r : rels(doc)) {
            if (!(r.get("link_redirect") instanceof Map<?, ?> red) || !name.equals(red.get("link"))) continue;
            String side = String.valueOf(red.get("side"));
            if (name.equals(r.get(side + "_table"))) r.put(side + "_table", red.get("table"));
            else r.put("active", true);
            r.remove("link_redirect");
        }
        positions(doc).remove(name);
        models.save(appId, doc);
        return ResponseEntity.noContent().build();
    }

    /* ---------------- Script de carga (llaves y tablas de enlace materializadas) ---------------- */

    @org.springframework.beans.factory.annotation.Autowired @org.springframework.context.annotation.Lazy
    private ScriptController scripts;
    @org.springframework.beans.factory.annotation.Autowired
    private io.datasense.repo.SheetRepository sheets;

    private String scriptText(String appId) { return String.valueOf(scripts.get(appId).get("text")); }

    private void saveScript(String appId, String text, String message, jakarta.servlet.http.HttpServletRequest request) {
        Map<String, String> put = new LinkedHashMap<>();
        put.put("text", text);
        put.put("message", message.length() > 240 ? message.substring(0, 237) + "…" : message);
        scripts.put(appId, put, request);
    }

    /** Las tablas deben tener su sentencia CREATE TABLE en el script (si no, la llave no tendría dónde vivir). */
    private static void requireBlocks(String text, List<String> names) {
        if (!io.datasense.engine.connect.ScriptSql.isSql(text)) throw bad("El script de carga no está en SQL: ábrelo una vez en el editor de script y guárdalo.");
        for (String t : names)
            if (!ScriptSqlEdit.hasBlock(text, t)) throw bad("«" + t + "» no tiene su sentencia CREATE TABLE en el script de carga.");
    }

    /** ¿Nombre de tabla ya usado (en el modelo o en el script)? */
    private static boolean taken(Loaded l, String text, String name) {
        if (l.frames.keySet().stream().anyMatch(n -> n.equalsIgnoreCase(name))) return true;
        try { return io.datasense.engine.connect.ScriptSql.statements(text).stream().anyMatch(s -> s.name().strip().equalsIgnoreCase(name)); }
        catch (RuntimeException e) { return false; }
    }

    /** {@code CREATE OR REPLACE TABLE t AS SELECT *, <campos unidos> AS "<clave>" FROM t;} */
    private static String addKey(String table, List<String> fields, String key) {
        return "CREATE OR REPLACE TABLE " + ScriptSqlEdit.ident(table) + " AS\nSELECT *, " + concat(fields) + " AS " + ScriptSqlEdit.ident(key)
                + "\nFROM " + ScriptSqlEdit.ident(table) + ";";
    }

    /** Campos unidos con «|» como el {@code &'|'&} de Qlik (un nulo cuenta como texto vacío). */
    private static String concat(List<String> fields) {
        return String.join(" || '|' || ", fields.stream().map(f -> "COALESCE(CAST(" + ScriptSqlEdit.ident(f) + " AS VARCHAR), '')").toList());
    }

    /** Reconstruye las tablas con el texto dado; devuelve el motivo del primer fallo o null. */
    private String rebuild(String appId, jakarta.servlet.http.HttpServletRequest request, String text, List<String> names) {
        List<String> log = new ArrayList<>();
        Set<String> only = new HashSet<>();
        for (String n : names) only.add(n.strip().toLowerCase(java.util.Locale.ROOT));
        scripts.buildScriptTables(appId, io.datasense.auth.AccessService.current(request), text, log, only);
        return log.stream().filter(x -> x.startsWith("ADVERTENCIA")).findFirst()
                .map(x -> x.replaceFirst("^ADVERTENCIA: ", "")).orElse(null);
    }

    /** Como {@link #rebuild}; si falla, vuelve a construir con el script anterior y responde 400 (el script no se guarda). */
    private void rebuildOrRestore(String appId, jakarta.servlet.http.HttpServletRequest request, String text, String previous,
                                  List<String> names, String created) {
        String why = rebuild(appId, request, text, names);
        if (why == null) return;
        List<String> back = new ArrayList<>(names);
        if (created != null) { back.remove(created); dropTable(appId, created); }
        rebuild(appId, request, previous, back);
        throw bad("No se aplicó (el script no se modificó): " + why);
    }

    private void dropTable(String appId, String name) {
        for (Map<String, Object> t : tables.listTables(appId))
            if (String.valueOf(t.get("name")).equalsIgnoreCase(name)) {
                String id = String.valueOf(t.get("id"));
                tables.deleteTable(id);
                store.delete(appId, id);
            }
    }

    /**
     * Reapunta en las hojas los campos {@code {table, field}} de las tablas {@code from} (y, si se indica, solo de los
     * campos {@code only}) a la tabla que devuelve {@code to(campo)}. Las expresiones que nombran esos campos no se
     * reescriben: se avisa en {@code warnings}. Devuelve cuántos campos se reapuntaron.
     */
    private int repoint(String appId, Set<String> from, Set<String> only, java.util.function.Function<String, String> to, List<String> warnings) {
        int total = 0;
        for (Map<String, Object> sh : sheets.list(appId)) {
            int[] n = {0};
            Object objects = walkRepoint(sh.get("objects"), from, only, to, n, warnings, String.valueOf(sh.get("title")));
            if (n[0] == 0) continue;
            Map<String, Object> upd = new LinkedHashMap<>();
            upd.put("title", sh.get("title"));
            upd.put("description", sh.get("description"));
            upd.put("objects", objects);
            upd.put("props", sh.get("props"));
            sheets.update(String.valueOf(sh.get("id")), upd);
            total += n[0];
        }
        return total;
    }

    @SuppressWarnings("unchecked")
    private static Object walkRepoint(Object o, Set<String> from, Set<String> only, java.util.function.Function<String, String> to,
                                      int[] n, List<String> warnings, String sheet) {
        if (o instanceof List<?> l) {
            List<Object> out = new ArrayList<>();
            for (Object x : l) out.add(walkRepoint(x, from, only, to, n, warnings, sheet));
            return out;
        }
        if (!(o instanceof Map<?, ?> m)) return o;
        Map<String, Object> out = new LinkedHashMap<>();
        for (var e : m.entrySet()) out.put(String.valueOf(e.getKey()), walkRepoint(e.getValue(), from, only, to, n, warnings, sheet));
        String t = str(out.get("table")), f = str(out.get("field"));
        if (t != null && f != null && from.contains(t) && (only == null || only.contains(f))) {
            String dest = to.apply(f);
            if (dest != null && !dest.equals(t)) { out.put("table", dest); n[0]++; }
        } else if (t != null && from.contains(t) && out.get("expression") instanceof String ex && only != null
                && only.stream().anyMatch(ex::contains)) {
            warnings.add("Hoja «" + sheet + "»: una expresión usa campos comunes de «" + t + "» que ahora están en la tabla de enlace; revísala.");
        }
        return out;
    }

    /* ============================== Preferencias ============================== */

    /**
     * Asociación automática por nombre de campo, como Qlik ({@code PUT /settings}, body {@code {auto_associate: bool}}).
     * Encendida: dos tablas con un campo del mismo nombre se asocian solas por él (se puede quitar o desactivar cada
     * una). Al apagarla, las asociaciones automáticas vigentes se convierten en relaciones explícitas, así el modelo no
     * cambia; solo las tablas que se carguen después dejan de unirse solas. Devuelve {@code {auto_associate, converted}}.
     */
    @PutMapping("/settings")
    public synchronized Map<String, Object> saveSettings(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        if (!(body.get("auto_associate") instanceof Boolean on)) throw bad("Indica «auto_associate» (true o false).");
        Map<String, Object> doc = models.doc(appId);
        int converted = 0;
        if (on != DataModel.autoAssociate(doc)) {
            if (!on) converted = models.convertAutoLinks(doc, load(appId, doc).frames);
            models.setAutoAssociate(appId, doc, on);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("auto_associate", on);
        out.put("converted", converted);
        return out;
    }

    /* ============================== Lienzo ============================== */

    /** Guarda las posiciones de las tarjetas ({@code positions: {tabla: {x, y}}}, se fusionan) y el zoom. */
    @PutMapping("/positions")
    public synchronized Map<String, Object> savePositions(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Map<String, Object> pos = positions(doc);
        if (body.get("positions") instanceof Map<?, ?> m) {
            for (var e : m.entrySet()) {
                if (!(e.getValue() instanceof Map<?, ?> xy)) continue;
                Map<String, Object> p = new LinkedHashMap<>();
                p.put("x", num(xy.get("x")));
                p.put("y", num(xy.get("y")));
                pos.put(String.valueOf(e.getKey()), p);
            }
        }
        if (body.get("zoom") instanceof Number z) doc.put("zoom", Math.max(0.2, Math.min(3, z.doubleValue())));
        doc.put("positions", pos);
        models.save(appId, doc);
        return Map.of("positions", pos, "zoom", doc.getOrDefault("zoom", 1));
    }

    /* ============================== Internos ============================== */

    private record Loaded(Map<String, DataFrame> frames, Map<String, String> ids, Set<String> linkNames,
                          Map<String, Map<String, EffectiveFields.Field>> effective) {}

    private Loaded load(String appId, Map<String, Object> doc) {
        Map<String, DataFrame> frames = new LinkedHashMap<>();
        Map<String, String> ids = new LinkedHashMap<>();
        Map<String, Map<String, EffectiveFields.Field>> eff = new LinkedHashMap<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            String name = (String) row.get("name"), id = (String) row.get("id");
            DataFrame df = store.loadShared(appId, id);
            frames.put(name, df);
            ids.put(name, id);
            Map<String, EffectiveFields.Field> m = new LinkedHashMap<>();
            for (EffectiveFields.Field f : EffectiveFields.resolve(name, df, fieldOverrides.list(appId, id))) m.put(f.sourceField(), f);
            eff.put(name, m);
        }
        Map<String, DataFrame> all = DataModel.withLinkTables(frames, doc);
        models.migrate(appId, doc, all); // una sola vez: asociaciones por nombre antiguas -> relaciones explícitas
        Set<String> linkNames = new LinkedHashSet<>(all.keySet());
        linkNames.removeAll(frames.keySet());
        // Las tablas de enlace materializadas son tablas reales del script, pero se siguen mostrando como tablas de enlace.
        for (Map<String, Object> lt : listOf(doc, "link_tables"))
            if (Boolean.TRUE.equals(lt.get("materialized")) && frames.containsKey(str(lt.get("name")))) linkNames.add(str(lt.get("name")));
        return new Loaded(all, ids, linkNames, eff);
    }

    /** Todas las relaciones para la vista: automáticas (activas, inactivas y quitadas) y explícitas, con su perfil. */
    private List<Map<String, Object>> relations(Map<String, DataFrame> frames, Map<String, Object> doc) {
        List<Map<String, Object>> out = new ArrayList<>();
        List<String> names = new ArrayList<>(frames.keySet());
        java.util.Collections.sort(names);
        boolean auto = DataModel.autoAssociate(doc);
        Set<String> covered = auto ? DataModel.explicitPairs(doc) : Set.of();
        for (int i = 0; auto && i < names.size(); i++) for (int j = i + 1; j < names.size(); j++) {
            String a = names.get(i), b = names.get(j);
            DataFrame da = frames.get(a), db = frames.get(b);
            for (String f : da.columns()) {
                if (db.indexOf(f) < 0) continue;
                if (covered.contains(DataModel.pairKey(a, f, b, f))) continue; // ya la representa una relación explícita
                String state = DataModel.autoState(doc, a, b, f);
                // Lo que quitó una tabla de enlace o una clave compuesta no se lista: lo sustituye su relación.
                if ("deleted".equals(state) && overrideBy(doc, a, b, f) != null) continue;
                Map<String, Object> r = new LinkedHashMap<>();
                r.put("id", DataModel.autoId(a, b, f));
                r.put("from_table", a);
                r.put("from_fields", List.of(f));
                r.put("to_table", b);
                r.put("to_fields", List.of(f));
                r.put("origin", "auto");
                r.put("active", state == null);
                r.put("state", state == null ? "active" : state);
                r.put("valid", true);
                if (!"deleted".equals(state)) r.putAll(DataModel.profile(da, List.of(f), db, List.of(f)));
                out.add(r);
            }
        }
        for (Map<String, Object> rel : rels(doc)) {
            if (rel.get("suspended_by") != null) continue; // sustituida por una tabla de enlace
            // Repetida que una tabla de enlace suspendió (vuelve al quitar la tabla de enlace): no se lista.
            if (rel.get("link_redirect") instanceof Map<?, ?> red
                    && !String.valueOf(red.get("link")).equals(String.valueOf(rel.get(red.get("side") + "_table")))) continue;
            Map<String, Object> r = new LinkedHashMap<>(rel);
            boolean active = !Boolean.FALSE.equals(rel.get("active"));
            r.put("active", active);
            r.put("state", active ? "active" : "inactive");
            DataModel.Link lk = DataModel.toLink(rel);
            DataFrame da = lk == null ? null : frames.get(lk.a()), db = lk == null ? null : frames.get(lk.b());
            if (lk == null || da == null || db == null) {
                r.put("valid", false);
                r.put("reason", "La tabla ya no existe en el modelo.");
            } else if (DataModel.indexes(da, lk.af()) == null || DataModel.indexes(db, lk.bf()) == null) {
                r.put("valid", false);
                r.put("reason", "Algún campo ya no existe en su tabla.");
            } else {
                r.putAll(DataModel.profile(da, lk.af(), db, lk.bf()));
            }
            out.add(r);
        }
        return out;
    }

    private Map<String, Object> find(Map<String, DataFrame> frames, Map<String, Object> doc, String id) {
        Map<String, DataFrame> all = DataModel.withLinkTables(frames, doc);
        return relations(all, doc).stream().filter(r -> id.equals(r.get("id"))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Relación no encontrada: " + id));
    }

    /** Acepta {@code from_field} o {@code from_fields} (y lo mismo en {@code to_*}). */
    private static Map<String, Object> normalize(Map<String, Object> body) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("from_table", body.get("from_table") == null ? null : str(body.get("from_table")));
        r.put("from_fields", DataModel.strings(body.get("from_fields") != null ? body.get("from_fields") : body.get("from_field")));
        r.put("to_table", body.get("to_table") == null ? null : str(body.get("to_table")));
        r.put("to_fields", DataModel.strings(body.get("to_fields") != null ? body.get("to_fields") : body.get("to_field")));
        return r;
    }

    private static void validate(Loaded l, Map<String, Object> r) {
        String a = str(r.get("from_table")), b = str(r.get("to_table"));
        List<String> af = DataModel.strings(r.get("from_fields")), bf = DataModel.strings(r.get("to_fields"));
        if (a == null || b == null || af.isEmpty() || bf.isEmpty()) throw bad("Indica tabla y campo de cada lado (from_table, from_field, to_table, to_field).");
        if (a.equals(b)) throw bad("Una relación une dos tablas distintas.");
        DataFrame da = l.frames.get(a), db = l.frames.get(b);
        if (da == null) throw bad("No existe la tabla «" + a + "».");
        if (db == null) throw bad("No existe la tabla «" + b + "».");
        for (String f : af) if (da.indexOf(f) < 0) throw bad("«" + a + "» no tiene el campo «" + f + "».");
        for (String f : bf) if (db.indexOf(f) < 0) throw bad("«" + b + "» no tiene el campo «" + f + "».");
        if (af.size() != bf.size()) throw bad("Los dos lados deben tener el mismo número de campos.");
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> listOf(Map<String, Object> doc, String key) {
        Object v = doc.get(key);
        if (v instanceof List<?> l) {
            List<Map<String, Object>> typed = new ArrayList<>();
            for (Object o : l) if (o instanceof Map<?, ?> m) typed.add((Map<String, Object>) m);
            doc.put(key, typed);
            return typed;
        }
        List<Map<String, Object>> n = new ArrayList<>();
        doc.put(key, n);
        return n;
    }

    private static List<Map<String, Object>> rels(Map<String, Object> doc) { return listOf(doc, "relations"); }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> positions(Map<String, Object> doc) {
        if (doc.get("positions") instanceof Map<?, ?> m) return (Map<String, Object>) m;
        Map<String, Object> p = new LinkedHashMap<>();
        doc.put("positions", p);
        return p;
    }

    private static boolean pairIs(Map<String, Object> o, String a, String b, String f) {
        String l = String.valueOf(o.get("left")), r = String.valueOf(o.get("right"));
        return f.equals(String.valueOf(o.get("field"))) && ((l.equals(a) && r.equals(b)) || (l.equals(b) && r.equals(a)));
    }

    private static String overrideBy(Map<String, Object> doc, String a, String b, String f) {
        for (Map<String, Object> o : listOf(doc, "auto_overrides")) {
            if (!pairIs(o, a, b, f)) continue;
            if (o.get("by_link") != null) return str(o.get("by_link"));
        }
        // Una clave compuesta entre el mismo par que incluye el campo también lo sustituye.
        for (Map<String, Object> r : rels(doc)) {
            if (!"composite".equals(r.get("origin"))) continue;
            DataModel.Link lk = DataModel.toLink(r);
            boolean has = lk != null && (lk.af().contains(f) || DataModel.strings(r.get("source_fields_from")).contains(f));
            if (has && ((lk.a().equals(a) && lk.b().equals(b)) || (lk.a().equals(b) && lk.b().equals(a)))) return lk.id();
        }
        return null;
    }

    private static void setOverride(Map<String, Object> doc, String a, String b, String f, String state, String byLink) {
        List<Map<String, Object>> ov = listOf(doc, "auto_overrides");
        for (Map<String, Object> o : ov) {
            if (!pairIs(o, a, b, f)) continue;
            o.put("state", state);
            if (byLink != null) o.put("by_link", byLink);
            return;
        }
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("left", a.compareTo(b) <= 0 ? a : b);
        o.put("right", a.compareTo(b) <= 0 ? b : a);
        o.put("field", f);
        o.put("state", state);
        if (byLink != null) o.put("by_link", byLink);
        ov.add(o);
    }

    private static void removeOverride(Map<String, Object> doc, String a, String b, String f) {
        listOf(doc, "auto_overrides").removeIf(o -> pairIs(o, a, b, f));
    }

    /** {@code auto~A~B~campo} → {A, B, campo}. */
    private static String[] autoParts(String id) {
        String[] p = id.split("~", 4);
        if (p.length != 4) throw bad("Id de asociación automática no válido: " + id);
        return new String[]{p[1], p[2], p[3]};
    }

    private static double num(Object o) {
        if (o instanceof Number n) return Math.round(n.doubleValue() * 10) / 10.0;
        try { return Double.parseDouble(String.valueOf(o)); } catch (RuntimeException e) { return 0; }
    }

    private static String str(Object o) { return o == null ? null : String.valueOf(o); }

    private static ResponseStatusException bad(String msg) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, msg); }

    private static ResponseStatusException conflict(String msg) { return new ResponseStatusException(HttpStatus.CONFLICT, msg); }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }
}
