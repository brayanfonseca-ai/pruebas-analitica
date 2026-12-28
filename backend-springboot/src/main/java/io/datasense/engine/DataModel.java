package io.datasense.engine;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Modelado de datos (entidad-relación) para el motor asociativo.
 *
 * <p>Las tablas se enlazan SOLO por lo que el usuario relaciona; sin relaciones son independientes:</p>
 * <ul>
 *   <li><b>Automática</b> (como Qlik), solo si el documento tiene {@code auto_associate: true}: dos tablas con un campo
 *       del MISMO nombre se asocian por ese campo, salvo lo marcado en {@code auto_overrides} o lo que ya cubre una
 *       relación explícita. Las apps nuevas la traen encendida; se apaga en Modelado de datos ({@code PUT /settings}).
 *       Los documentos sin la preferencia (apps antiguas) se convierten una vez a relaciones explícitas
 *       ({@link DataModelService#migrate}).</li>
 *   <li><b>Explícita</b> (como Power BI): relaciones {@code tabla.campos A ↔ tabla.campos B} aunque se llamen distinto
 *       ({@code relations}); con varios campos por lado forman una clave compuesta.</li>
 * </ul>
 * <p>Las <b>tablas de enlace</b> ({@code link_tables}) se generan al vuelo desde los datos actuales: las combinaciones
 * distintas de los campos comunes de sus tablas de origen, con una clave {@code campo1|campo2|…}.</p>
 *
 * <p>Todos los enlaces entre un mismo par de tablas se combinan en una sola clave compuesta (lo que Qlik llama clave
 * sintética): la propagación usa la combinación de valores, no cada campo por separado.</p>
 */
public final class DataModel {

    private DataModel() {}

    /** Separador de las partes de una clave compuesta (el mismo que usa la tabla de enlace). */
    public static final String SEP = "|";

    /** Un enlace entre campos de dos tablas. {@code origin}: auto | manual | link. */
    public record Link(String id, String a, List<String> af, String b, List<String> bf, String origin) {}

    /** Todos los enlaces de un par de tablas combinados en una clave (campos en el mismo orden en ambos lados). */
    public record PairLink(String a, List<String> af, String b, List<String> bf, List<String> ids) {}

    /** Un paso de un camino entre tablas, orientado: de {@code from} (campos {@code fromFields}) a {@code to}. */
    public record Step(String from, List<String> fromFields, String to, List<String> toFields) {}

    /* ============================== Documento ============================== */

    @SuppressWarnings("unchecked")
    static List<Map<String, Object>> list(Map<String, Object> doc, String key) {
        if (doc == null) return List.of();
        Object v = doc.get(key);
        if (!(v instanceof List<?> l)) return List.of();
        List<Map<String, Object>> out = new ArrayList<>();
        for (Object o : l) if (o instanceof Map<?, ?> m) out.add((Map<String, Object>) m);
        return out;
    }

    public static List<String> strings(Object v) {
        List<String> out = new ArrayList<>();
        if (v instanceof Collection<?> c) { for (Object o : c) if (o != null && !String.valueOf(o).isBlank()) out.add(String.valueOf(o)); }
        else if (v != null && !String.valueOf(v).isBlank()) out.add(String.valueOf(v));
        return out;
    }

    /** Id estable de una asociación automática: {@code auto~tablaMenor~tablaMayor~campo}. */
    public static String autoId(String a, String b, String field) {
        return a.compareTo(b) <= 0 ? "auto~" + a + "~" + b + "~" + field : "auto~" + b + "~" + a + "~" + field;
    }

    /** Estado guardado de una asociación automática: null (activa), inactive o deleted. */
    public static String autoState(Map<String, Object> doc, String a, String b, String field) {
        for (Map<String, Object> o : list(doc, "auto_overrides")) {
            String l = String.valueOf(o.get("left")), r = String.valueOf(o.get("right"));
            if (!field.equals(String.valueOf(o.get("field")))) continue;
            if ((l.equals(a) && r.equals(b)) || (l.equals(b) && r.equals(a))) return String.valueOf(o.getOrDefault("state", "inactive"));
        }
        return null;
    }

    /* ============================== Tablas de enlace ============================== */

    /**
     * Devuelve las tablas con las tablas de enlace del documento añadidas (generadas desde los datos actuales).
     * Si una tabla de enlace se llama igual que una tabla real, se respeta la real.
     */
    public static Map<String, DataFrame> withLinkTables(Map<String, DataFrame> tables, Map<String, Object> doc) {
        List<Map<String, Object>> lts = list(doc, "link_tables");
        if (lts.isEmpty() || tables == null) return tables;
        Map<String, DataFrame> out = new LinkedHashMap<>(tables);
        for (Map<String, Object> lt : lts) {
            String name = String.valueOf(lt.get("name"));
            // Una tabla de enlace materializada es una tabla real del script: nunca se genera al vuelo.
            if (out.containsKey(name) || Boolean.TRUE.equals(lt.get("materialized"))) continue;
            DataFrame df = buildLinkTable(tables, lt);
            if (df != null) out.put(name, df);
        }
        return out;
    }

    /** Combinaciones distintas de {@code fields} en las tablas de origen; primera columna = clave compuesta. */
    public static DataFrame buildLinkTable(Map<String, DataFrame> tables, Map<String, Object> lt) {
        List<String> fields = strings(lt.get("fields"));
        String key = String.valueOf(lt.getOrDefault("key", "%Key"));
        if (fields.isEmpty()) return null;
        List<String> cols = new ArrayList<>();
        cols.add(key);
        cols.addAll(fields);
        Set<String> seen = new HashSet<>();
        List<List<String>> rows = new ArrayList<>();
        for (String t : strings(lt.get("tables"))) {
            DataFrame df = tables.get(t);
            if (df == null) continue;
            int[] idx = indexes(df, fields);
            if (idx == null) continue;
            for (List<String> row : df.rows()) {
                String k = key(row, idx);
                if (!seen.add(k)) continue;
                List<String> nr = new ArrayList<>(cols.size());
                nr.add(k);
                for (int i : idx) nr.add(cell(row, i));
                rows.add(nr);
            }
        }
        return new DataFrame(cols, rows);
    }

    /* ============================== Enlaces efectivos ============================== */

    /** Enlaces solo por nombre de campo (comportamiento clásico, sin documento de modelo). */
    public static List<Link> byName(Map<String, DataFrame> tables) {
        return links(tables, null);
    }

    /**
     * Enlaces efectivos: automáticos por nombre (menos los desactivados o borrados) + relaciones explícitas activas
     * cuyas tablas y campos existen. {@code tables} debe incluir ya las tablas de enlace.
     */
    public static List<Link> links(Map<String, DataFrame> tables, Map<String, Object> doc) {
        List<Link> out = new ArrayList<>();
        if (autoAssociate(doc)) {
            Set<String> covered = explicitPairs(doc);
            for (Link a : autoLinks(tables, doc)) if (!covered.contains(pairKey(a.a(), a.af().get(0), a.b(), a.bf().get(0)))) out.add(a);
        }
        if (tables == null) return out;
        for (Map<String, Object> r : list(doc, "relations")) {
            if (Boolean.FALSE.equals(r.get("active"))) continue;
            Link l = toLink(r);
            if (l == null || l.a().equals(l.b())) continue;
            DataFrame da = tables.get(l.a()), db = tables.get(l.b());
            if (da == null || db == null || indexes(da, l.af()) == null || indexes(db, l.bf()) == null) continue;
            if (l.af().size() != l.bf().size() && !"link".equals(l.origin())) continue;
            out.add(l);
        }
        return out;
    }

    /**
     * ¿El modelo une solas las tablas por el nombre de sus campos? Solo si el documento lo pide expresamente
     * ({@code auto_associate: true}, lo normal en las apps nuevas); si no, las tablas son independientes hasta que se relacionan.
     */
    public static boolean autoAssociate(Map<String, Object> doc) {
        return doc != null && Boolean.TRUE.equals(doc.get("auto_associate"));
    }

    /** Clave de un par de campos sin orden de lado: {@code tablaA·campoA·tablaB·campoB} con el lado menor primero. */
    public static String pairKey(String a, String af, String b, String bf) {
        String x = a + "\u0000" + af, y = b + "\u0000" + bf;
        return x.compareTo(y) <= 0 ? x + "\u0001" + y : y + "\u0001" + x;
    }

    /**
     * Pares de campos que ya cubre una relación explícita (activa o no, también las suspendidas por una tabla de enlace):
     * la asociación automática por el mismo campo no se duplica ni revive lo que el usuario desactivó.
     */
    public static Set<String> explicitPairs(Map<String, Object> doc) {
        Set<String> out = new HashSet<>();
        for (Map<String, Object> r : list(doc, "relations")) {
            Link l = toLink(r);
            if (l == null) continue;
            for (int i = 0; i < Math.min(l.af().size(), l.bf().size()); i++) out.add(pairKey(l.a(), l.af().get(i), l.b(), l.bf().get(i)));
            // La tabla de enlace redirigió esta relación desde un hecho: el par original también queda cubierto.
            if (r.get("link_redirect") instanceof Map<?, ?> red) {
                String side = String.valueOf(red.get("side")), orig = String.valueOf(red.get("table"));
                for (int i = 0; i < Math.min(l.af().size(), l.bf().size()); i++)
                    out.add("from".equals(side) ? pairKey(orig, l.af().get(i), l.b(), l.bf().get(i)) : pairKey(l.a(), l.af().get(i), orig, l.bf().get(i)));
            }
        }
        return out;
    }

    /** Asociaciones por nombre de campo (menos las desactivadas o borradas en {@code auto_overrides}). */
    public static List<Link> autoLinks(Map<String, DataFrame> tables, Map<String, Object> doc) {
        List<Link> out = new ArrayList<>();
        if (tables == null) return out;
        List<String> names = new ArrayList<>(tables.keySet());
        java.util.Collections.sort(names);
        for (int i = 0; i < names.size(); i++) {
            for (int j = i + 1; j < names.size(); j++) {
                String a = names.get(i), b = names.get(j);
                DataFrame da = tables.get(a), db = tables.get(b);
                if (da == null || db == null) continue;
                Set<String> bc = new HashSet<>(db.columns());
                for (String f : da.columns()) {
                    if (!bc.contains(f)) continue;
                    if (autoState(doc, a, b, f) != null) continue;
                    out.add(new Link(autoId(a, b, f), a, List.of(f), b, List.of(f), "auto"));
                }
            }
        }
        return out;
    }

    /**
     * Sugerencias por nombre (panel «Sugerir relaciones»): pares de campos con el MISMO nombre y tipo compatible en
     * tablas distintas que aún no tienen una relación por ese campo, con cardinalidad y % de coincidencia. Nunca se
     * aplican solas.
     */
    public static List<Map<String, Object>> suggestSameName(Map<String, DataFrame> tables, List<Link> links, Set<String> skipTables) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (tables == null) return out;
        Set<String> have = new HashSet<>();
        for (Link l : links) for (int i = 0; i < Math.min(l.af().size(), l.bf().size()); i++) {
            have.add(l.a() + "\u0000" + l.af().get(i) + "\u0000" + l.b() + "\u0000" + l.bf().get(i));
            have.add(l.b() + "\u0000" + l.bf().get(i) + "\u0000" + l.a() + "\u0000" + l.af().get(i));
        }
        List<String> names = new ArrayList<>(tables.keySet());
        java.util.Collections.sort(names);
        for (int i = 0; i < names.size(); i++) for (int j = i + 1; j < names.size(); j++) {
            String a = names.get(i), b = names.get(j);
            if (skipTables.contains(a) || skipTables.contains(b)) continue;
            DataFrame da = tables.get(a), db = tables.get(b);
            for (String f : da.columns()) {
                if (db.indexOf(f) < 0 || have.contains(a + "\u0000" + f + "\u0000" + b + "\u0000" + f)) continue;
                if (!Objects.equals(da.typeOf(f), db.typeOf(f))) continue;
                Map<String, Object> p = profile(da, List.of(f), db, List.of(f));
                // Lado «to» = el de valores únicos (dimensión), como en las demás sugerencias.
                boolean flip = Boolean.TRUE.equals(p.get("from_unique")) && !Boolean.TRUE.equals(p.get("to_unique"));
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("kind", "same_name");
                m.put("from_table", flip ? b : a);
                m.put("from_field", f);
                m.put("to_table", flip ? a : b);
                m.put("to_field", f);
                m.put("type", da.typeOf(f));
                m.put("match_from_pct", flip ? p.get("match_to_pct") : p.get("match_from_pct"));
                m.put("match_to_pct", flip ? p.get("match_from_pct") : p.get("match_to_pct"));
                String c = String.valueOf(p.get("cardinality"));
                m.put("cardinality", flip && c.length() == 3 ? c.charAt(2) + ":" + c.charAt(0) : c);
                out.add(m);
            }
        }
        out.sort((x, y) -> Double.compare(((Number) y.get("match_from_pct")).doubleValue(), ((Number) x.get("match_from_pct")).doubleValue()));
        return out.size() > 50 ? new ArrayList<>(out.subList(0, 50)) : out;
    }

    /** Relación del documento como enlace (sin validar contra los datos). */
    public static Link toLink(Map<String, Object> r) {
        String a = r.get("from_table") == null ? null : String.valueOf(r.get("from_table"));
        String b = r.get("to_table") == null ? null : String.valueOf(r.get("to_table"));
        List<String> af = strings(r.get("from_fields")), bf = strings(r.get("to_fields"));
        if (a == null || b == null || af.isEmpty() || bf.isEmpty()) return null;
        String origin = r.get("origin") == null ? "manual" : String.valueOf(r.get("origin"));
        return new Link(String.valueOf(r.get("id")), a, af, b, bf, origin);
    }

    /** Agrupa los enlaces por par de tablas (no ordenado) en una clave compuesta por par. */
    public static List<PairLink> pairs(List<Link> links) {
        Map<String, List<Link>> byPair = new LinkedHashMap<>();
        for (Link l : links) {
            if (l.a().equals(l.b())) continue;
            String k = l.a().compareTo(l.b()) <= 0 ? l.a() + "\u0000" + l.b() : l.b() + "\u0000" + l.a();
            byPair.computeIfAbsent(k, x -> new ArrayList<>()).add(l);
        }
        List<PairLink> out = new ArrayList<>();
        for (List<Link> group : byPair.values()) {
            String a = group.get(0).a(), b = group.get(0).b();
            List<String> af = new ArrayList<>(), bf = new ArrayList<>(), ids = new ArrayList<>();
            for (Link l : group) {
                boolean same = l.a().equals(a);
                af.addAll(same ? l.af() : l.bf());
                bf.addAll(same ? l.bf() : l.af());
                ids.add(l.id());
            }
            out.add(new PairLink(a, af, b, bf, ids));
        }
        return out;
    }

    /** Camino más corto (en pares de tablas) de {@code from} a {@code to}; null si no están conectadas. */
    public static List<Step> path(List<PairLink> pairs, String from, String to) {
        if (Objects.equals(from, to)) return List.of();
        Map<String, List<Step>> adj = new HashMap<>();
        for (PairLink p : pairs) {
            adj.computeIfAbsent(p.a(), x -> new ArrayList<>()).add(new Step(p.a(), p.af(), p.b(), p.bf()));
            adj.computeIfAbsent(p.b(), x -> new ArrayList<>()).add(new Step(p.b(), p.bf(), p.a(), p.af()));
        }
        Map<String, Step> prev = new HashMap<>();
        Set<String> seen = new HashSet<>(List.of(from));
        ArrayDeque<String> q = new ArrayDeque<>(List.of(from));
        while (!q.isEmpty()) {
            String cur = q.poll();
            if (cur.equals(to)) break;
            for (Step s : adj.getOrDefault(cur, List.of())) {
                if (seen.add(s.to())) { prev.put(s.to(), s); q.add(s.to()); }
            }
        }
        if (!prev.containsKey(to)) return null;
        List<Step> out = new ArrayList<>();
        for (String cur = to; !cur.equals(from); cur = prev.get(cur).from()) out.add(0, prev.get(cur));
        return out;
    }

    /* ============================== Perfiles ============================== */

    /** Perfil de los campos de una tabla: tipo, valores distintos, filas con valor y % de unicidad. */
    public static List<Map<String, Object>> fieldProfiles(DataFrame df) {
        String sig = df.sig();
        if (sig == null) return computeFieldProfiles(df);
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> hit = (List<Map<String, Object>>) cacheGet("fp|" + sig);
        if (hit == null) { hit = computeFieldProfiles(df); cachePut("fp|" + sig, hit); }
        List<Map<String, Object>> copy = new ArrayList<>(hit.size());
        for (Map<String, Object> m : hit) copy.add(new LinkedHashMap<>(m));   // el llamador añade claves
        return copy;
    }

    /* Caché del Modelado: perfiles de campo, cardinalidad/% por par y sugerencias, con la huella del CSV en la clave
       (ruta|tamaño|fecha). TableStore invalida por ruta al guardar/borrar/mover una tabla. Solo guarda resultados pequeños. */
    private static final Map<String, Object> PROFILE_CACHE = new LinkedHashMap<>(64, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, Object> e) { return size() > 400; }
    };

    private static Object cacheGet(String k) { synchronized (PROFILE_CACHE) { return PROFILE_CACHE.get(k); } }
    private static void cachePut(String k, Object v) { synchronized (PROFILE_CACHE) { PROFILE_CACHE.put(k, v); } }

    /** Descarta lo cacheado de las tablas cuya ruta contenga {@code pathFragment} (escritura/borrado de tabla). */
    public static void invalidate(String pathFragment) {
        synchronized (PROFILE_CACHE) { PROFILE_CACHE.keySet().removeIf(k -> k.contains(pathFragment)); }
    }

    private static List<Map<String, Object>> computeFieldProfiles(DataFrame df) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (int c = 0; c < df.columns().size(); c++) {
            Set<String> d = new HashSet<>();
            int filled = 0;
            for (List<String> row : df.rows()) {
                String v = cell(row, c);
                if (v == null || v.isBlank()) continue;
                filled++;
                d.add(v);
            }
            Map<String, Object> f = new LinkedHashMap<>();
            f.put("name", df.columns().get(c));
            f.put("type", df.typeOf(df.columns().get(c)));
            f.put("distinct", d.size());
            f.put("filled", filled);
            double u = filled == 0 ? 0 : 100.0 * d.size() / filled;
            f.put("unique_pct", Math.round(u * 10) / 10.0);
            f.put("key_candidate", filled > 0 && d.size() == filled && filled == df.rowCount());
            out.add(f);
        }
        return out;
    }

    /**
     * Cardinalidad y coincidencia de una relación A → B: {@code cardinality} (1:1, 1:*, *:1, *:*; lado A primero),
     * {@code match_from_pct} (% de valores distintos de A presentes en B), {@code match_to_pct} y los conteos.
     */
    public static Map<String, Object> profile(DataFrame a, List<String> af, DataFrame b, List<String> bf) {
        if (a == null || b == null || a.sig() == null || b.sig() == null) return computeProfile(a, af, b, bf);
        String k = "pr|" + a.sig() + "|" + af + "|" + b.sig() + "|" + bf;
        @SuppressWarnings("unchecked")
        Map<String, Object> hit = (Map<String, Object>) cacheGet(k);
        if (hit == null) { hit = computeProfile(a, af, b, bf); cachePut(k, hit); }
        return new LinkedHashMap<>(hit);
    }

    private static Map<String, Object> computeProfile(DataFrame a, List<String> af, DataFrame b, List<String> bf) {
        Map<String, Object> out = new LinkedHashMap<>();
        int[] ia = a == null ? null : indexes(a, af), ib = b == null ? null : indexes(b, bf);
        if (ia == null || ib == null) { out.put("valid", false); return out; }
        Set<String> ka = new HashSet<>(), kb = new HashSet<>();
        int ra = keys(a, ia, ka), rb = keys(b, ib, kb);
        boolean ua = ra > 0 && ka.size() == ra, ub = rb > 0 && kb.size() == rb;
        Set<String> inter = new HashSet<>(ka);
        inter.retainAll(kb);
        out.put("valid", true);
        out.put("cardinality", (ua ? "1" : "*") + ":" + (ub ? "1" : "*"));
        out.put("from_unique", ua);
        out.put("to_unique", ub);
        out.put("from_distinct", ka.size());
        out.put("to_distinct", kb.size());
        out.put("common", inter.size());
        out.put("match_from_pct", ka.isEmpty() ? 0.0 : Math.round(1000.0 * inter.size() / ka.size()) / 10.0);
        out.put("match_to_pct", kb.isEmpty() ? 0.0 : Math.round(1000.0 * inter.size() / kb.size()) / 10.0);
        return out;
    }

    private static int keys(DataFrame df, int[] idx, Set<String> into) {
        int n = 0;
        for (List<String> row : df.rows()) {
            boolean blank = true;
            for (int i : idx) { String v = cell(row, i); if (v != null && !v.isBlank()) { blank = false; break; } }
            if (blank) continue;
            n++;
            into.add(key(row, idx));
        }
        return n;
    }

    /* ============================== Avisos ============================== */

    /** Pares de tablas enlazados por más de un campo (clave sintética, como Qlik). */
    public static List<Map<String, Object>> syntheticKeys(List<Link> links) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (PairLink p : pairs(links)) {
            if (p.ids().size() < 2) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("left", p.a());
            m.put("right", p.b());
            Set<String> fields = new LinkedHashSet<>();
            for (int i = 0; i < p.af().size(); i++)
                fields.add(p.af().get(i).equals(p.bf().get(i)) ? p.af().get(i) : p.af().get(i) + " = " + p.bf().get(i));
            m.put("fields", new ArrayList<>(fields));
            m.put("relation_ids", p.ids());
            out.add(m);
        }
        return out;
    }

    /**
     * Bucles (referencias circulares): cada par de tablas que cierra un ciclo en el grafo de tablas. Devuelve las
     * tablas del ciclo y los ids de las relaciones que lo forman.
     */
    public static List<Map<String, Object>> loops(List<Link> links) {
        List<Map<String, Object>> out = new ArrayList<>();
        Map<String, List<PairLink>> tree = new HashMap<>();
        for (PairLink p : pairs(links)) {
            List<PairLink> chain = treePath(tree, p.a(), p.b());
            if (chain != null) {
                List<String> tablesInLoop = new ArrayList<>();
                List<String> ids = new ArrayList<>(p.ids());
                String cur = p.a();
                tablesInLoop.add(cur);
                for (PairLink c : chain) {
                    cur = c.a().equals(cur) ? c.b() : c.a();
                    tablesInLoop.add(cur);
                    ids.addAll(c.ids());
                }
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("tables", tablesInLoop);
                m.put("relation_ids", ids);
                out.add(m);
            } else {
                tree.computeIfAbsent(p.a(), x -> new ArrayList<>()).add(p);
                tree.computeIfAbsent(p.b(), x -> new ArrayList<>()).add(p);
            }
        }
        return out;
    }

    /** Camino entre dos tablas dentro del bosque ya construido (null si no están conectadas). */
    private static List<PairLink> treePath(Map<String, List<PairLink>> tree, String from, String to) {
        Map<String, PairLink> prev = new HashMap<>();
        Set<String> seen = new HashSet<>(List.of(from));
        ArrayDeque<String> q = new ArrayDeque<>(List.of(from));
        while (!q.isEmpty()) {
            String cur = q.poll();
            if (cur.equals(to)) break;
            for (PairLink p : tree.getOrDefault(cur, List.of())) {
                String nb = p.a().equals(cur) ? p.b() : p.a();
                if (seen.add(nb)) { prev.put(nb, p); q.add(nb); }
            }
        }
        if (!prev.containsKey(to)) return null;
        List<PairLink> out = new ArrayList<>();
        for (String cur = to; !cur.equals(from); ) {
            PairLink p = prev.get(cur);
            out.add(0, p);
            cur = p.a().equals(cur) ? p.b() : p.a();
        }
        return out;
    }

    /* ============================== Sugerencias ============================== */

    /**
     * Relaciones candidatas entre campos de NOMBRE DISTINTO (autodetección tipo Power BI): un lado es clave única y al
     * menos el 90 % de los valores distintos del otro lado están en él. Solo entre tablas aún no enlazadas.
     */
    public static List<Map<String, Object>> suggest(Map<String, DataFrame> tables, List<Link> links, Set<String> skipTables) {
        StringBuilder kb = new StringBuilder("sg|");
        for (var e : tables.entrySet()) {
            if (skipTables.contains(e.getKey())) continue;
            if (e.getValue().sig() == null) { kb = null; break; }
            kb.append(e.getKey()).append('=').append(e.getValue().sig()).append(';');
        }
        if (kb == null) return computeSuggest(tables, links, skipTables);
        String k = kb.append("#").append(links).toString();
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> hit = (List<Map<String, Object>>) cacheGet(k);
        if (hit == null) { hit = computeSuggest(tables, links, skipTables); cachePut(k, hit); }
        List<Map<String, Object>> copy = new ArrayList<>(hit.size());
        for (Map<String, Object> m : hit) copy.add(new LinkedHashMap<>(m));
        return copy;
    }

    private static List<Map<String, Object>> computeSuggest(Map<String, DataFrame> tables, List<Link> links, Set<String> skipTables) {
        // Tablas ya conectadas por cualquier camino (directo, por una dimensión o por una tabla de enlace): otra relación
        // entre ellas crearía una referencia circular, así que no se sugiere.
        Map<String, String> comp = new HashMap<>();
        java.util.function.UnaryOperator<String> root = new java.util.function.UnaryOperator<>() {
            public String apply(String t) {
                String r = t;
                while (comp.containsKey(r) && !comp.get(r).equals(r)) r = comp.get(r);
                return r;
            }
        };
        for (PairLink p : pairs(links)) {
            comp.putIfAbsent(p.a(), p.a());
            comp.putIfAbsent(p.b(), p.b());
            String ra = root.apply(p.a()), rb = root.apply(p.b());
            if (!ra.equals(rb)) comp.put(ra, rb);
        }
        Set<String> linked = new HashSet<>();
        for (String x : comp.keySet()) for (String y : comp.keySet())
            if (!x.equals(y) && root.apply(x).equals(root.apply(y))) linked.add(x + "\u0000" + y);
        Map<String, Map<String, Set<String>>> distinct = new HashMap<>();
        Map<String, Map<String, Boolean>> unique = new HashMap<>();
        for (var e : tables.entrySet()) {
            if (skipTables.contains(e.getKey())) continue;
            DataFrame df = e.getValue();
            if (df.columns().size() > 60) continue;
            Map<String, Set<String>> dm = new HashMap<>();
            Map<String, Boolean> um = new HashMap<>();
            for (int c = 0; c < df.columns().size(); c++) {
                Set<String> s = new HashSet<>();
                int filled = 0;
                for (List<String> row : df.rows()) { String v = cell(row, c); if (v == null || v.isBlank()) continue; filled++; s.add(v.trim()); }
                if (s.size() < 2 || s.size() > 200_000) continue;
                dm.put(df.columns().get(c), s);
                um.put(df.columns().get(c), s.size() == filled);
            }
            distinct.put(e.getKey(), dm);
            unique.put(e.getKey(), um);
        }
        List<Map<String, Object>> out = new ArrayList<>();
        List<String> names = new ArrayList<>(distinct.keySet());
        java.util.Collections.sort(names);
        for (String a : names) for (String b : names) {
            if (a.equals(b) || linked.contains(a + "\u0000" + b)) continue;
            // Lado B = el que tiene la clave única (dimensión); A = el que la referencia (hechos).
            for (var fa : distinct.get(a).entrySet()) for (var fb : distinct.get(b).entrySet()) {
                if (fa.getKey().equals(fb.getKey()) || !unique.get(b).get(fb.getKey())) continue;
                if (unique.get(a).get(fa.getKey()) && a.compareTo(b) > 0) continue; // 1:1: una sola vez
                if (!Objects.equals(tables.get(a).typeOf(fa.getKey()), tables.get(b).typeOf(fb.getKey()))) continue;
                Set<String> sa = fa.getValue();
                int hit = 0;
                for (String v : sa) if (fb.getValue().contains(v)) hit++;
                double cov = (double) hit / sa.size();
                if (cov < 0.9 || hit < 2) continue;
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("from_table", a);
                m.put("from_field", fa.getKey());
                m.put("to_table", b);
                m.put("to_field", fb.getKey());
                m.put("match_from_pct", Math.round(cov * 1000) / 10.0);
                m.put("cardinality", (unique.get(a).get(fa.getKey()) ? "1" : "*") + ":1");
                out.add(m);
            }
        }
        out.sort((x, y) -> Double.compare((Double) y.get("match_from_pct"), (Double) x.get("match_from_pct")));
        return out.size() > 20 ? new ArrayList<>(out.subList(0, 20)) : out;
    }

    /* ============================== Utilidades ============================== */

    /** Índices de las columnas (null si falta alguna). */
    public static int[] indexes(DataFrame df, List<String> fields) {
        int[] idx = new int[fields.size()];
        for (int i = 0; i < idx.length; i++) {
            idx[i] = df.indexOf(fields.get(i));
            if (idx[i] < 0) return null;
        }
        return idx;
    }

    /** Clave de una fila: el valor (un campo) o los valores unidos con {@link #SEP} (clave compuesta). */
    public static String key(List<String> row, int[] idx) {
        if (idx.length == 1) return String.valueOf(cell(row, idx[0]));
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < idx.length; i++) {
            if (i > 0) sb.append(SEP);
            String v = cell(row, idx[i]);
            sb.append(v == null ? "" : v);
        }
        return sb.toString();
    }

    static String cell(List<String> row, int idx) {
        return idx >= 0 && idx < row.size() ? row.get(idx) : null;
    }
}
