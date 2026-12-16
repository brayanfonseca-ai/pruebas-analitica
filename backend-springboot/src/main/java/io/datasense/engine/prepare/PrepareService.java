package io.datasense.engine.prepare;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import io.datasense.engine.DataFrame;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableStore;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.repo.Ids;
import io.datasense.repo.PrepareRepository;
import io.datasense.repo.TableRepository;

import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVParser;
import org.apache.commons.csv.CSVPrinter;
import org.apache.commons.csv.CSVRecord;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.Reader;
import java.io.UncheckedIOException;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Servicio de «Preparar datos»: guarda los pasos de cada tabla, calcula la vista previa, aplica los pasos sobre el dato
 * crudo ({@code {tableId}.raw}) y los reaplica tras cada recarga del script. El dato crudo nunca se pierde: restablecer
 * lo vuelve a poner como versión vigente.
 */
@Service
public class PrepareService {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int PREVIEW_SOURCE_ROWS = 20_000;

    private final PrepareRepository repo;
    private final TableRepository tables;
    private final TableStore store;

    public PrepareService(PrepareRepository repo, TableRepository tables, TableStore store) {
        this.repo = repo;
        this.tables = tables;
        this.store = store;
    }

    /* ------------------------------ Pasos ------------------------------ */

    public List<Map<String, Object>> steps(String tableId) {
        return repo.get(tableId).map(r -> parse(r.stepsJson())).orElseGet(ArrayList::new);
    }

    public Optional<PrepareRepository.Row> row(String tableId) { return repo.get(tableId); }

    public List<PrepareRepository.Row> rows(String appId) { return repo.list(appId); }

    /** Valida tipos e ids de los pasos y los guarda en borrador. */
    public List<Map<String, Object>> saveSteps(String appId, String tableId, List<Map<String, Object>> steps) {
        List<Map<String, Object>> clean = normalize(steps);
        repo.saveSteps(appId, tableId, write(clean));
        return clean;
    }

    public static List<Map<String, Object>> normalize(List<Map<String, Object>> steps) {
        List<Map<String, Object>> out = new ArrayList<>();
        if (steps == null) return out;
        for (Map<String, Object> s : steps) {
            if (s == null) continue;
            String type = s.get("type") == null ? null : String.valueOf(s.get("type"));
            if (type == null || !PrepareEngine.TYPES.contains(type))
                throw new PrepareEngine.StepError("Tipo de paso desconocido: «" + type + "». Válidos: " + String.join(", ", new java.util.TreeSet<>(PrepareEngine.TYPES)) + ".");
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", s.get("id") == null || String.valueOf(s.get("id")).isBlank() ? "st_" + Ids.newId().substring(0, 8) : String.valueOf(s.get("id")));
            m.put("type", type);
            m.put("enabled", !Boolean.FALSE.equals(s.get("enabled")));
            m.put("params", s.get("params") instanceof Map<?, ?> p ? p : new LinkedHashMap<>());
            out.add(m);
        }
        return out;
    }

    /* ------------------------------ Lectura de datos ------------------------------ */

    /** Archivo de origen de la tabla: el crudo si ya se preparó, si no el CSV vigente. */
    public Path sourcePath(String appId, String tableId) {
        Path raw = store.rawPath(appId, tableId);
        // El .raw de una tabla cuyo bloque del script manda es el origen del script, no de Preparar datos: la vista parte de la tabla vigente.
        return Files.exists(raw) && isApplied(tableId) ? raw : store.csvPath(appId, tableId);
    }

    /** ¿La tabla tiene pasos aplicados con el mecanismo anterior (receta aparte + .raw)? Las tablas con bloque en el script no. */
    public boolean isApplied(String tableId) {
        return repo.get(tableId).map(r -> "applied".equals(r.state()) || r.appliedAt() != null).orElse(false);
    }

    /** Deja la fila de pasos tal como estaba (si una aplicación al script falla). */
    public void restore(String appId, String tableId, PrepareRepository.Row r) {
        if (r == null) { repo.delete(tableId); return; }
        if (r.appliedAt() != null) repo.markApplied(appId, tableId, r.stepsJson(), r.appliedAt(), r.rawPath());
        if (!"applied".equals(r.state())) repo.saveSteps(appId, tableId, r.stepsJson());
    }

    /** Borra los pasos guardados de la tabla (ya están en el script). No toca datos. */
    public void clearSteps(String appId, String tableId) {
        repo.delete(tableId);
        forgetView(appId, tableId);
    }

    public boolean hasData(String appId, String tableId) { return Files.exists(sourcePath(appId, tableId)); }

    /** Abre un CSV en streaming como {@link PrepareEngine.Flow}; los vacíos pasan a {@code null}. */
    public static PrepareEngine.Flow open(Path p, int maxRows, List<AutoCloseable> closers) {
        try {
            Reader r = Files.newBufferedReader(p, StandardCharsets.UTF_8);
            CSVParser parser = CSVParser.parse(r, CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build());
            closers.add(parser);
            List<String> cols = new ArrayList<>(parser.getHeaderNames());
            int n = cols.size();
            Iterator<CSVRecord> it = parser.iterator();
            Iterator<String[]> rows = new Iterator<>() {
                int read;
                @Override public boolean hasNext() { return (maxRows <= 0 || read < maxRows) && it.hasNext(); }
                @Override public String[] next() {
                    CSVRecord rec = it.next();
                    read++;
                    String[] o = new String[n];
                    for (int i = 0; i < n && i < rec.size(); i++) { String v = rec.get(i); o[i] = v == null || v.isEmpty() ? null : v; }
                    return o;
                }
            };
            return new PrepareEngine.Flow(cols, rows);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    public static PrepareEngine.Flow fromFrame(DataFrame df) {
        Iterator<List<String>> it = df.rows().iterator();
        int n = df.columns().size();
        return new PrepareEngine.Flow(new ArrayList<>(df.columns()), new Iterator<>() {
            @Override public boolean hasNext() { return it.hasNext(); }
            @Override public String[] next() {
                List<String> r = it.next();
                String[] o = new String[n];
                for (int i = 0; i < n && i < r.size(); i++) { String v = r.get(i); o[i] = v == null || v.isEmpty() ? null : v; }
                return o;
            }
        });
    }

    /** Las otras tablas (combinar / anexar) se leen en su versión vigente (ya preparada). */
    public PrepareEngine.Ctx ctx(String appId, List<AutoCloseable> closers) {
        Map<String, String> names = new HashMap<>();
        for (Map<String, Object> t : tables.listTables(appId)) names.put(String.valueOf(t.get("id")), String.valueOf(t.get("name")));
        return new PrepareEngine.Ctx() {
            @Override public PrepareEngine.Flow open(String table) {
                String id = names.containsKey(table) ? table
                        : names.entrySet().stream().filter(e -> e.getValue().equals(table)).map(Map.Entry::getKey).findFirst().orElse(null);
                if (id == null) throw new PrepareEngine.StepError("No existe la tabla «" + table + "» en esta app.");
                Path p = store.csvPath(appId, id);
                if (!Files.exists(p)) throw new PrepareEngine.StepError("La tabla «" + names.get(id) + "» no tiene datos locales.");
                return PrepareService.open(p, 0, closers);
            }
            @Override public String label(String table) { return names.getOrDefault(table, table); }
        };
    }

    /* ------------------------------ Vista previa ------------------------------ */

    public Map<String, Object> preview(String appId, String tableId, List<Map<String, Object>> steps, int limit) {
        long t0 = System.currentTimeMillis();
        int lim = Math.max(1, Math.min(limit <= 0 ? 200 : limit, 1000));
        List<AutoCloseable> closers = new ArrayList<>();
        try {
            PrepareEngine.Flow src = open(sourcePath(appId, tableId), PREVIEW_SOURCE_ROWS, closers);
            List<PrepareEngine.StepIssue> issues = new ArrayList<>();
            PrepareEngine.Flow out = PrepareEngine.build(src, normalize(steps), ctx(appId, closers), true, issues);
            List<String[]> rows = new ArrayList<>();
            while (rows.size() < lim && out.it.hasNext()) rows.add(out.it.next());
            Map<String, Object> res = new LinkedHashMap<>();
            res.put("columns", stats(out, rows));
            List<List<String>> asLists = new ArrayList<>();
            for (String[] r : rows) asLists.add(Arrays.asList(r));
            res.put("rows", asLists);
            res.put("sample_rows", rows.size());
            List<Map<String, Object>> errs = new ArrayList<>();
            for (var i : issues) { Map<String, Object> e = new LinkedHashMap<>(); e.put("step_id", i.stepId()); e.put("message", i.message()); errs.add(e); }
            res.put("errors", errs);
            res.put("duration_ms", System.currentTimeMillis() - t0);
            return res;
        } finally {
            closeAll(closers);
        }
    }

    /* ------------------------------ Vista completa paginada ------------------------------ */

    /** Resultado completo de los pasos, escrito a disco ({@code {tableId}.view}) para paginarlo sin recalcular. */
    private record View(String key, Path file, int total, List<Map<String, Object>> columns, List<Map<String, Object>> errors) {}

    private final Map<String, View> views = new java.util.concurrent.ConcurrentHashMap<>();
    private static final int DISTINCT_CAP = 50_000;

    /**
     * Página {@code offset..offset+limit} del resultado de los pasos sobre TODAS las filas del origen (sin muestra).
     * La primera petición ejecuta los pasos una vez y guarda el resultado; las siguientes páginas solo lo leen.
     */
    public Map<String, Object> page(String appId, String tableId, List<Map<String, Object>> steps, int offset, int limit) {
        long t0 = System.currentTimeMillis();
        List<Map<String, Object>> clean = normalize(steps);
        Path src = sourcePath(appId, tableId);
        String key;
        try { key = write(clean) + "|" + src + "|" + Files.getLastModifiedTime(src).toMillis() + "|" + Files.size(src); }
        catch (IOException e) { throw new UncheckedIOException(e); }
        View v;
        synchronized (views) {
            v = views.get(tableId);
            if (v == null || !v.key().equals(key) || !Files.exists(v.file())) {
                v = materialize(appId, tableId, clean, src, key);
                views.put(tableId, v);
            }
        }
        int off = Math.max(0, offset), lim = Math.max(1, Math.min(limit <= 0 ? 500 : limit, 2000));
        List<List<String>> rows = new ArrayList<>();
        try (Reader r = Files.newBufferedReader(v.file(), StandardCharsets.UTF_8);
             CSVParser parser = CSVParser.parse(r, CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build())) {
            int i = 0;
            for (CSVRecord rec : parser) {
                if (i++ < off) continue;
                List<String> row = new ArrayList<>(rec.size());
                for (String s : rec) row.add(s == null || s.isEmpty() ? null : s);
                rows.add(row);
                if (rows.size() >= lim) break;
            }
        } catch (IOException e) { throw new UncheckedIOException(e); }
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("columns", v.columns());
        res.put("rows", rows);
        res.put("offset", off);
        res.put("total", v.total());
        res.put("sample_rows", v.total());
        res.put("full", true);
        res.put("errors", v.errors());
        res.put("duration_ms", System.currentTimeMillis() - t0);
        return res;
    }

    private View materialize(String appId, String tableId, List<Map<String, Object>> steps, Path src, String key) {
        Path file = store.appDir(appId).resolve(tableId + ".view");
        List<AutoCloseable> closers = new ArrayList<>();
        List<PrepareEngine.StepIssue> issues = new ArrayList<>();
        try {
            PrepareEngine.Flow out = PrepareEngine.build(open(src, 0, closers), steps, ctx(appId, closers), true, issues);
            int n = out.cols.size();
            long[] empty = new long[n];
            List<Map<String, Integer>> counts = new ArrayList<>();
            List<List<String>> samples = new ArrayList<>();
            for (int c = 0; c < n; c++) { counts.add(new HashMap<>()); samples.add(new ArrayList<>()); }
            boolean[] capped = new boolean[n];
            int total = 0;
            Files.createDirectories(file.getParent());
            try (Writer w = Files.newBufferedWriter(file, StandardCharsets.UTF_8);
                 CSVPrinter pr = new CSVPrinter(w, CSVFormat.DEFAULT.builder().setHeader(out.cols.toArray(new String[0])).build())) {
                while (out.it.hasNext()) {
                    String[] r = out.it.next();
                    String[] o = new String[n];
                    for (int c = 0; c < n; c++) {
                        String s = c < r.length ? r[c] : null;
                        o[c] = s == null ? "" : s;
                        if (s == null || s.isBlank()) empty[c]++;
                        else if (samples.get(c).size() < 2000) samples.get(c).add(s);
                        Map<String, Integer> m = counts.get(c);
                        String k = s == null ? "" : s;
                        Integer prev = m.get(k);
                        if (prev != null) m.put(k, prev + 1);
                        else if (m.size() < DISTINCT_CAP) m.put(k, 1);
                        else capped[c] = true;
                    }
                    pr.printRecord((Object[]) o);
                    total++;
                }
            }
            List<Map<String, Object>> cols = new ArrayList<>();
            double base = Math.max(1, total);
            for (int c = 0; c < n; c++) {
                String name = out.cols.get(c);
                long[] er = out.errs.get(name);
                long errors = er == null ? 0 : Math.min(er[0], total);
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("name", name);
                m.put("type", out.types.getOrDefault(name, PrepareEngine.inferType(samples.get(c))));
                m.put("empty_pct", round(empty[c] * 100.0 / base));
                m.put("error_pct", round(errors * 100.0 / base));
                m.put("valid_pct", total == 0 ? 0 : round(Math.max(0, total - empty[c] - errors) * 100.0 / base));
                m.put("distinct", counts.get(c).size());
                if (capped[c]) m.put("distinct_capped", true);
                List<Map<String, Object>> top = new ArrayList<>();
                counts.get(c).entrySet().stream().sorted((a, b) -> b.getValue() - a.getValue()).limit(3).forEach(e -> {
                    Map<String, Object> t = new LinkedHashMap<>(); t.put("value", e.getKey()); t.put("count", e.getValue()); top.add(t);
                });
                m.put("top", top);
                cols.add(m);
            }
            List<Map<String, Object>> errs = new ArrayList<>();
            for (var i : issues) { Map<String, Object> e = new LinkedHashMap<>(); e.put("step_id", i.stepId()); e.put("message", i.message()); errs.add(e); }
            return new View(key, file, total, cols, errs);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        } finally {
            closeAll(closers);
        }
    }

    /** Descarta la vista paginada de la tabla (tras aplicar, restablecer o borrar). */
    public void forgetView(String appId, String tableId) {
        synchronized (views) { views.remove(tableId); }
        try { Files.deleteIfExists(store.appDir(appId).resolve(tableId + ".view")); } catch (IOException ignored) {}
    }

    private static List<Map<String, Object>> stats(PrepareEngine.Flow f, List<String[]> rows) {
        List<Map<String, Object>> out = new ArrayList<>();
        int n = rows.size();
        for (int c = 0; c < f.cols.size(); c++) {
            String name = f.cols.get(c);
            List<String> vals = new ArrayList<>(n);
            Map<String, Integer> counts = new HashMap<>();
            int empty = 0;
            for (String[] r : rows) {
                String v = c < r.length ? r[c] : null;
                vals.add(v);
                if (v == null || v.isBlank()) empty++;
                counts.merge(v == null ? "" : v, 1, Integer::sum);
            }
            long[] er = f.errs.get(name);
            long errors = er == null ? 0 : Math.min(er[0], n);
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("name", name);
            m.put("type", f.types.getOrDefault(name, PrepareEngine.inferType(vals)));
            double base = Math.max(1, n);
            m.put("empty_pct", round(empty * 100.0 / base));
            m.put("error_pct", round(errors * 100.0 / base));
            m.put("valid_pct", n == 0 ? 0 : round(Math.max(0, n - empty - errors) * 100.0 / base));
            m.put("distinct", counts.size());
            List<Map<String, Object>> top = new ArrayList<>();
            counts.entrySet().stream().sorted((a, b) -> b.getValue() - a.getValue()).limit(3).forEach(e -> {
                Map<String, Object> t = new LinkedHashMap<>(); t.put("value", e.getKey()); t.put("count", e.getValue()); top.add(t);
            });
            m.put("top", top);
            out.add(m);
        }
        return out;
    }

    private static double round(double v) { return Math.round(v * 10) / 10.0; }

    /* ------------------------------ Aplicar · Restablecer ------------------------------ */

    /** Ejecuta los pasos guardados sobre TODO el dato crudo y deja el resultado como versión vigente de la tabla. */
    public synchronized Map<String, Object> apply(String appId, String tableId) {
        long t0 = System.currentTimeMillis();
        List<Map<String, Object>> steps = steps(tableId);
        Path csv = store.csvPath(appId, tableId), raw = store.rawPath(appId, tableId);
        if (!Files.exists(raw) && !Files.exists(csv)) throw new PrepareEngine.StepError("La tabla no tiene datos locales para preparar.");
        try {
            if (!Files.exists(raw)) Files.copy(csv, raw, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException e) { throw new UncheckedIOException(e); }
        List<AutoCloseable> closers = new ArrayList<>();
        DataFrame df;
        try {
            PrepareEngine.Flow out = PrepareEngine.build(open(raw, 0, closers), steps, ctx(appId, closers), false, new ArrayList<>());
            df = drain(out);
        } finally {
            closeAll(closers);
        }
        saveAndProfile(appId, tableId, df);
        forgetView(appId, tableId);
        repo.markApplied(appId, tableId, write(steps), Ids.now(), raw.getFileName().toString());
        Map<String, Object> res = new LinkedHashMap<>();
        res.put("rows", df.rowCount());
        res.put("columns", df.columns().size());
        res.put("duration_ms", System.currentTimeMillis() - t0);
        return res;
    }

    /** Vuelve al dato crudo; con {@code keepSteps} los pasos quedan en borrador, si no se borran. */
    public synchronized void reset(String appId, String tableId, boolean keepSteps) {
        Path raw = store.rawPath(appId, tableId);
        if (Files.exists(raw)) {
            try { Files.move(raw, store.csvPath(appId, tableId), StandardCopyOption.REPLACE_EXISTING); }
            catch (IOException e) { throw new UncheckedIOException(e); }
            store.invalidate(appId, tableId);
            saveAndProfile(appId, tableId, store.load(appId, tableId));
        }
        forgetView(appId, tableId);
        if (keepSteps) repo.markReset(tableId, write(steps(tableId)));
        else repo.delete(tableId);
    }

    /**
     * Tras recargar una tabla desde su origen: si tiene pasos aplicados, el dato nuevo se guarda como crudo y se le
     * aplican los pasos (los que fallan se omiten y quedan en el registro). Sin pasos aplicados devuelve {@code fresh}.
     */
    public DataFrame reapply(String appId, String tableId, String name, DataFrame fresh, List<String> log) {
        if (fresh == null) return null;
        Optional<PrepareRepository.Row> r = repo.get(tableId);
        if (r.isEmpty() || !"applied".equals(r.get().state()) && r.get().appliedAt() == null) return fresh;
        List<Map<String, Object>> steps = parse(r.get().stepsJson());
        if (steps.isEmpty()) return fresh;
        try {
            writeCsv(store.rawPath(appId, tableId), fresh);
            List<AutoCloseable> closers = new ArrayList<>();
            List<PrepareEngine.StepIssue> issues = new ArrayList<>();
            DataFrame out;
            try {
                out = drain(PrepareEngine.build(fromFrame(fresh), steps, ctx(appId, closers), true, issues));
            } finally {
                closeAll(closers);
            }
            for (var i : issues) log.add("ADVERTENCIA: " + name + ": paso de Preparar datos omitido (" + i.message() + ").");
            log.add("  · " + name + ": " + (steps.size() - issues.size()) + " paso(s) de Preparar datos reaplicado(s).");
            return out;
        } catch (RuntimeException e) {
            log.add("ADVERTENCIA: " + name + ": no se pudieron reaplicar los pasos de Preparar datos (" + e.getMessage() + ").");
            return fresh;
        }
    }

    /* ------------------------------ Tablas unificadas ------------------------------ */

    /** Guarda cómo se construyó una tabla unificada: tabla base (por nombre) y las combinaciones (por nombre de tabla). */
    public void saveRecipe(String appId, String tableId, String baseTable, List<Map<String, Object>> steps) {
        Map<String, Object> r = new LinkedHashMap<>();
        r.put("base", baseTable);
        r.put("steps", steps);
        try { repo.saveRecipe(appId, tableId, JSON.writeValueAsString(r)); }
        catch (IOException e) { throw new UncheckedIOException(e); }
    }

    /**
     * Tras «Ejecutar script»: reconstruye cada tabla unificada con los datos recién cargados de sus tablas (y le aplica
     * sus propios pasos de Preparar datos), para que las hojas vean los datos nuevos. Una que falla conserva la anterior.
     */
    @SuppressWarnings("unchecked")
    public void rebuildUnified(String appId, Map<String, String> idToName, List<String> log) {
        for (var e : repo.recipes(appId).entrySet()) {
            String tableId = e.getKey(), name = idToName.get(tableId);
            if (name == null) continue;
            List<AutoCloseable> closers = new ArrayList<>();
            try {
                Map<String, Object> r = JSON.readValue(e.getValue(), new TypeReference<Map<String, Object>>() {});
                String base = String.valueOf(r.get("base"));
                String baseId = idToName.entrySet().stream().filter(x -> x.getValue().equals(base)).map(Map.Entry::getKey).findFirst().orElse(null);
                if (baseId == null || !Files.exists(store.csvPath(appId, baseId))) {
                    log.add("ADVERTENCIA: la tabla unificada " + name + " no se reconstruyó: ya no existe su tabla base «" + base + "» (conserva los datos anteriores).");
                    continue;
                }
                List<Map<String, Object>> steps = (List<Map<String, Object>>) r.getOrDefault("steps", List.of());
                DataFrame fresh = drain(PrepareEngine.build(open(store.csvPath(appId, baseId), 0, closers), steps, ctx(appId, closers), false, new ArrayList<>()));
                closeAll(closers);
                closers.clear();
                DataFrame out = reapply(appId, tableId, name, fresh, log);
                saveAndProfile(appId, tableId, out);
                forgetView(appId, tableId);
                log.add(String.format("Tabla unificada %s reconstruida: %,d filas y %d campos.", name, out.rowCount(), out.columns().size()).replace(',', '.'));
            } catch (Exception ex) {
                log.add("ADVERTENCIA: la tabla unificada " + name + " no se reconstruyó (" + ex.getMessage() + "); conserva los datos anteriores.");
            } finally {
                closeAll(closers);
            }
        }
    }

    /* ------------------------------ Utilidades ------------------------------ */

    public void saveAndProfile(String appId, String tableId, DataFrame df) {
        store.save(appId, tableId, df);
        tables.replaceColumns(tableId, profiles(df));
    }

    public static List<ColumnProfile> profiles(DataFrame df) {
        List<ColumnProfile> profiles = new ArrayList<>();
        for (int c = 0; c < df.columns().size(); c++) profiles.add(Profiler.profile(df.columns().get(c), df.columnValues(c)));
        return profiles;
    }

    public static DataFrame drain(PrepareEngine.Flow f) {
        List<List<String>> rows = new ArrayList<>();
        int n = f.cols.size();
        while (f.it.hasNext()) {
            String[] r = f.it.next();
            List<String> l = new ArrayList<>(n);
            for (int i = 0; i < n; i++) l.add(i < r.length && r[i] != null ? r[i] : "");
            rows.add(l);
        }
        return new DataFrame(new ArrayList<>(f.cols), rows);
    }

    private static void writeCsv(Path p, DataFrame df) {
        try {
            Files.createDirectories(p.getParent());
            try (Writer w = Files.newBufferedWriter(p, StandardCharsets.UTF_8);
                 CSVPrinter pr = new CSVPrinter(w, CSVFormat.DEFAULT.builder().setHeader(df.columns().toArray(new String[0])).build())) {
                for (List<String> row : df.rows()) pr.printRecord(row);
            }
        } catch (IOException e) { throw new UncheckedIOException(e); }
    }

    private static void closeAll(List<AutoCloseable> closers) {
        for (AutoCloseable c : closers) try { c.close(); } catch (Exception ignored) {}
    }

    public static List<Map<String, Object>> parse(String json) {
        if (json == null || json.isBlank()) return new ArrayList<>();
        try { return JSON.readValue(json, new TypeReference<List<Map<String, Object>>>() {}); }
        catch (IOException e) { return new ArrayList<>(); }
    }

    public static String write(List<Map<String, Object>> steps) {
        try { return JSON.writeValueAsString(steps == null ? List.of() : steps); }
        catch (IOException e) { throw new UncheckedIOException(e); }
    }
}
