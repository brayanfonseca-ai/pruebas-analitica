package io.datasense.web;

import io.datasense.engine.DataFrame;
import io.datasense.engine.DataModel;
import io.datasense.engine.DataModelService;
import io.datasense.engine.EffectiveFields;
import io.datasense.engine.TableStore;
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
    public synchronized ResponseEntity<Void> delete(@PathVariable String appId, @PathVariable String relId) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        if (relId.startsWith("auto~")) {
            String[] p = autoParts(relId);
            setOverride(doc, p[0], p[1], p[2], "deleted", null);
        } else {
            Map<String, Object> gone = rels(doc).stream().filter(x -> relId.equals(x.get("id"))).findFirst()
                    .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Relación no encontrada: " + relId));
            rels(doc).remove(gone);
            // Una clave compuesta sustituyó las asociaciones automáticas de sus campos: al borrarla, vuelven.
            DataModel.Link lk = DataModel.toLink(gone);
            if ("composite".equals(gone.get("origin")) && lk != null)
                for (String f : lk.af()) listOf(doc, "auto_overrides").removeIf(o -> pairIs(o, lk.a(), lk.b(), f) && o.get("by_link") == null);
        }
        models.save(appId, doc);
        return ResponseEntity.noContent().build();
    }

    /**
     * Clave compuesta entre dos tablas (resuelve una clave sintética): las relaciones que ya unen ese par se sustituyen
     * por UNA relación con todos los campos. Body {@code {left, right, fields?}}; sin {@code fields} se unen todas las
     * relaciones explícitas activas del par; con {@code fields} (mismo nombre en las dos tablas) se crea con ellos.
     */
    @PostMapping("/composite-key")
    @ResponseStatus(HttpStatus.CREATED)
    public synchronized Map<String, Object> compositeKey(@PathVariable String appId, @RequestBody Map<String, Object> body) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        Loaded l = load(appId, doc);
        String a = str(body.get("left")), b = str(body.get("right"));
        DataFrame da = l.frames.get(a), db = l.frames.get(b);
        if (da == null || db == null) throw bad("Indica dos tablas existentes en «left» y «right».");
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
        rels(doc).removeAll(merged);
        if (DataModel.autoAssociate(doc)) for (String f : af) if (af.equals(bf)) setOverride(doc, a, b, f, "deleted", null);
        Map<String, Object> rel = new LinkedHashMap<>();
        rel.put("id", "rel_" + Ids.newId());
        rel.put("from_table", a);
        rel.put("from_fields", af);
        rel.put("to_table", b);
        rel.put("to_fields", bf);
        rel.put("active", true);
        rel.put("origin", "composite");
        rel.put("created_at", Ids.now());
        rels(doc).add(rel);
        models.save(appId, doc);
        return find(l.frames, doc, str(rel.get("id")));
    }

    /* ============================== Tablas de enlace ============================== */

    /**
     * Crea una tabla de enlace (link table, como en Qlik): combinaciones distintas de los campos comunes de las tablas
     * indicadas, con una clave {@code %Key_…}. Cada tabla de origen se relaciona con ella por la clave compuesta, las
     * asociaciones directas entre ellas por esos campos se quitan y las demás tablas que tenían esos campos se asocian
     * con la tabla de enlace (ya no con las de origen), lo que elimina la clave sintética y el bucle.
     * Body {@code {tables:[A,B,…], fields?:[…], name?}}.
     */
    @PostMapping("/link-tables")
    @ResponseStatus(HttpStatus.CREATED)
    public synchronized Map<String, Object> createLinkTable(@PathVariable String appId, @RequestBody Map<String, Object> body) {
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
        String name = body.get("name") == null || str(body.get("name")).isBlank() ? "Link_" + String.join("_", srcs) : str(body.get("name")).trim();
        if (l.frames.containsKey(name)) throw conflict("Ya existe una tabla llamada «" + name + "».");
        String key = "%Key_" + name;

        Map<String, Object> lt = new LinkedHashMap<>();
        lt.put("name", name);
        lt.put("key", key);
        lt.put("tables", srcs);
        lt.put("fields", fields);
        lt.put("created_at", Ids.now());
        listOf(doc, "link_tables").add(lt);

        for (String s : srcs) {
            Map<String, Object> rel = new LinkedHashMap<>();
            rel.put("id", "rel_" + Ids.newId());
            rel.put("from_table", s);
            rel.put("from_fields", fields);
            rel.put("to_table", name);
            rel.put("to_fields", List.of(key));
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
        // Las relaciones explícitas directas entre dos tablas de origen por esos campos las sustituye la tabla de enlace:
        // se suspenden (y vuelven al quitarla).
        for (Map<String, Object> r : rels(doc)) {
            DataModel.Link x = DataModel.toLink(r);
            if (x == null || "link".equals(r.get("origin")) || Boolean.FALSE.equals(r.get("active")) || r.get("link_redirect") != null) continue;
            if (srcs.contains(x.a()) && srcs.contains(x.b()) && fields.containsAll(x.af()) && fields.containsAll(x.bf())) {
                r.put("active", false);
                r.put("suspended_by", name);
            }
        }
        // Quita los enlaces directos por esos campos: entre las tablas de origen, de cada origen con la tabla de enlace
        // (la sustituye la clave) y de las demás tablas con los orígenes (pasan a asociarse con la tabla de enlace).
        Set<String> srcSet = new HashSet<>(srcs);
        for (String f : fields) {
            for (int i = 0; i < srcs.size(); i++) {
                for (int j = i + 1; j < srcs.size(); j++) setOverride(doc, srcs.get(i), srcs.get(j), f, "deleted", name);
                setOverride(doc, srcs.get(i), name, f, "deleted", name);
            }
            for (var e : l.frames.entrySet()) {
                String t = e.getKey();
                if (srcSet.contains(t) || l.linkNames.contains(t) || e.getValue().indexOf(f) < 0) continue;
                for (String s : srcs) setOverride(doc, t, s, f, "deleted", name);
            }
        }
        models.save(appId, doc);
        Map<String, Object> out = new LinkedHashMap<>(lt);
        DataFrame built = DataModel.buildLinkTable(l.frames, lt);
        out.put("rows", built == null ? 0 : built.rowCount());
        return out;
    }

    /** Borra una tabla de enlace y deshace lo que hizo (sus relaciones y las asociaciones que quitó vuelven). */
    @DeleteMapping("/link-tables/{name}")
    public synchronized ResponseEntity<Void> deleteLinkTable(@PathVariable String appId, @PathVariable String name) {
        requireApp(appId);
        Map<String, Object> doc = models.doc(appId);
        if (!listOf(doc, "link_tables").removeIf(x -> name.equals(x.get("name"))))
            throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Tabla de enlace no encontrada: " + name);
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
        models.save(appId, doc);
        return ResponseEntity.noContent().build();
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
        return new Loaded(all, ids, linkNames, eff);
    }

    /** Todas las relaciones para la vista: automáticas (activas, inactivas y quitadas) y explícitas, con su perfil. */
    private List<Map<String, Object>> relations(Map<String, DataFrame> frames, Map<String, Object> doc) {
        List<Map<String, Object>> out = new ArrayList<>();
        List<String> names = new ArrayList<>(frames.keySet());
        java.util.Collections.sort(names);
        boolean auto = DataModel.autoAssociate(doc);
        for (int i = 0; auto && i < names.size(); i++) for (int j = i + 1; j < names.size(); j++) {
            String a = names.get(i), b = names.get(j);
            DataFrame da = frames.get(a), db = frames.get(b);
            for (String f : da.columns()) {
                if (db.indexOf(f) < 0) continue;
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
            if (lk != null && lk.af().contains(f) && ((lk.a().equals(a) && lk.b().equals(b)) || (lk.a().equals(b) && lk.b().equals(a)))) return lk.id();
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
