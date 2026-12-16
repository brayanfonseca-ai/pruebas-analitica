package io.datasense.web;

import io.datasense.engine.BigTables;
import io.datasense.engine.DataFrame;
import io.datasense.engine.FieldOverrides;
import io.datasense.engine.Profiler;
import io.datasense.engine.TableIngest;
import io.datasense.engine.TableStore;
import io.datasense.model.AppModels.ColumnProfile;
import io.datasense.model.AppModels.TableOut;
import io.datasense.repo.AppRepository;
import io.datasense.repo.FieldOverrideRepository;
import io.datasense.repo.TableRepository;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Carga y listado de tablas. Equivale a routers/data.py (parte de tablas). */
@RestController
@RequestMapping("/api/v1/apps/{appId}")
public class DataController {

    private final AppRepository apps;
    private final TableRepository tables;
    private final TableStore store;
    private final FieldOverrideRepository fieldOverrides;
    private final io.datasense.engine.direct.DirectTables direct;
    private final TableIngest ingest;
    private final BigTables big;

    public DataController(AppRepository apps, TableRepository tables, TableStore store,
                          FieldOverrideRepository fieldOverrides, io.datasense.engine.direct.DirectTables direct,
                          TableIngest ingest, BigTables big) {
        this.direct = direct;
        this.ingest = ingest;
        this.big = big;
        this.apps = apps;
        this.tables = tables;
        this.store = store;
        this.fieldOverrides = fieldOverrides;
    }

    private void requireApp(String appId) {
        apps.getApp(appId).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "App no encontrada: " + appId));
    }

    /**
     * Sube un archivo y lo guarda como tabla. Formatos: Excel (.xlsx, .xlsm, .xls) y texto (.csv, .tsv, .txt), hasta 1 GB.
     * Va en streaming (disco, no memoria). Dos formas: {@code file} (multipart) o {@code upload_id} (un archivo ya
     * subido con {@code POST /tables/inspect}). Para Excel: {@code sheet} (nombre; por defecto la primera) y
     * {@code header_row} (fila de Excel con los encabezados; por defecto la primera con datos). Las macros de un
     * .xlsm nunca se ejecutan: solo se leen los valores.
     */
    @PostMapping("/tables")
    @ResponseStatus(HttpStatus.CREATED)
    public TableOut upload(@PathVariable String appId,
                           @RequestParam(value = "file", required = false) MultipartFile file,
                           @RequestParam(value = "upload_id", required = false) String uploadId,
                           @RequestParam(value = "sheet", required = false) String sheet,
                           @RequestParam(value = "header_row", required = false) Integer headerRow) {
        requireApp(appId);
        if (headerRow != null && headerRow < 1) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "La fila de encabezados empieza en 1.");
        TableIngest.Staged staged = null;
        Path source = null;
        boolean direct = false;
        String filename;
        try {
            if (uploadId != null && !uploadId.isBlank()) {
                staged = ingest.staged(uploadId, appId);
                source = staged.path();
                filename = staged.filename();
            } else if (file != null && !file.isEmpty()) {
                filename = file.getOriginalFilename() == null ? "upload.csv" : file.getOriginalFilename();
                TableIngest.check(filename, file.getSize());
                direct = true;
                source = ingest.save(file);
            } else {
                throw new IllegalArgumentException("Adjunta un archivo Excel (.xlsx, .xlsm, .xls) o de texto (.csv, .tsv, .txt).");
            }
            TableIngest.Converted c = ingest.convert(source, filename, sheet, headerRow);
            TableOut out = persist(appId, filename, sheet != null && !sheet.isBlank(), c);
            if (staged != null) { ingest.discard(staged); staged = null; }
            return out;
        } catch (TableIngest.TooLarge e) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, e.getMessage());
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        } catch (IllegalStateException e) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, e.getMessage());
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo leer el archivo: " + e.getMessage());
        } finally {
            // Una subida directa se borra siempre; una pendiente se conserva si falló, para reintentar con otra hoja.
            if (direct && source != null) try { Files.deleteIfExists(source); } catch (IOException ignored) { /* ya no está */ }
        }
    }

    /**
     * Sube un libro de Excel sin crear la tabla todavía: devuelve {@code upload_id}, las hojas y las primeras filas de la
     * primera hoja (cada una con su número de fila) para elegir hoja y fila de encabezados, como en Qlik.
     */
    @PostMapping("/tables/inspect")
    public Map<String, Object> inspect(@PathVariable String appId, @RequestParam("file") MultipartFile file) {
        requireApp(appId);
        try {
            TableIngest.Staged s = ingest.stage(file, appId);
            try {
                return inspectView(ingest.inspect(s, null));
            } catch (RuntimeException | IOException e) {
                ingest.discard(s);
                throw e;
            }
        } catch (TableIngest.TooLarge e) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, e.getMessage());
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo leer el archivo: " + e.getMessage());
        }
    }

    /** Vista previa de otra hoja de un libro ya subido con {@code POST /tables/inspect}: body {@code {sheet}}. */
    @PostMapping("/tables/inspect/{uploadId}")
    public Map<String, Object> inspectSheet(@PathVariable String appId, @PathVariable String uploadId,
                                            @RequestBody(required = false) Map<String, Object> body) {
        requireApp(appId);
        try {
            Object sheet = body == null ? null : body.get("sheet");
            return inspectView(ingest.inspect(ingest.staged(uploadId, appId), sheet == null ? null : String.valueOf(sheet)));
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage());
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "No se pudo leer el archivo: " + e.getMessage());
        }
    }

    /**
     * Carga varias hojas de un libro ya subido con {@code POST /tables/inspect}, cada una como una tabla separada. Body:
     * {@code {sheets: [{sheet, header_row?, name?}]}}. Sin {@code name} la tabla se llama «libro_hoja». Una hoja que falla
     * (sin datos, nombre repetido…) no impide cargar las demás: va en {@code errors}. El libro se descarta del servidor
     * solo si todas las hojas se cargaron; si no, sigue disponible (30 min) para reintentar las que fallaron.
     * Devuelve {@code {tables: [TableOut + script], errors: [{sheet, message}]}}; {@code script} es el bloque de carga
     * sugerido para la Carga de datos (una sección por hoja).
     */
    @PostMapping("/tables/inspect/{uploadId}/load")
    @ResponseStatus(HttpStatus.CREATED)
    @SuppressWarnings("unchecked")
    public Map<String, Object> loadSheets(@PathVariable String appId, @PathVariable String uploadId,
                                          @RequestBody Map<String, Object> body) {
        requireApp(appId);
        Object raw = body == null ? null : body.get("sheets");
        if (!(raw instanceof List<?> req) || req.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Elige al menos una hoja.");
        if (req.size() > 100) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Máximo 100 hojas por carga.");
        TableIngest.Staged staged;
        try { staged = ingest.staged(uploadId, appId); }
        catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); }
        java.util.Set<String> taken = new java.util.HashSet<>();
        for (Map<String, Object> t : tables.listTables(appId)) taken.add(String.valueOf(t.get("name")).toLowerCase(java.util.Locale.ROOT));
        List<Map<String, Object>> done = new ArrayList<>();
        List<Map<String, Object>> errors = new ArrayList<>();
        for (Object o : req) {
            if (!(o instanceof Map<?, ?> m)) continue;
            Map<String, Object> e = (Map<String, Object>) m;
            String sheet = e.get("sheet") == null ? "" : String.valueOf(e.get("sheet")).strip();
            try {
                if (sheet.isEmpty()) throw new IllegalArgumentException("Falta el nombre de la hoja.");
                Integer header = null;
                if (e.get("header_row") instanceof Number n) header = n.intValue();
                else if (e.get("header_row") != null && !String.valueOf(e.get("header_row")).isBlank()) header = Integer.valueOf(String.valueOf(e.get("header_row")).strip());
                if (header != null && header < 1) throw new IllegalArgumentException("La fila de encabezados empieza en 1.");
                String name = e.get("name") == null || String.valueOf(e.get("name")).isBlank() ? defaultName(staged.filename(), sheet) : String.valueOf(e.get("name")).strip();
                if (taken.contains(name.toLowerCase(java.util.Locale.ROOT)))
                    throw new IllegalArgumentException("Ya existe una tabla llamada «" + name + "» en esta app. Elige otro nombre.");
                TableIngest.Converted c = ingest.convert(staged.path(), staged.filename(), sheet, header);
                TableOut out = persist(appId, staged.filename(), name, c);
                taken.add(name.toLowerCase(java.util.Locale.ROOT));
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("sheet", sheet);
                item.put("table", out);
                item.put("script", sheetScript(staged.filename(), sheet, out.name(), out.columns().stream().map(cp -> cp.name()).toList()));
                done.add(item);
            } catch (IllegalArgumentException | IllegalStateException | IOException | ResponseStatusException ex) {
                Map<String, Object> err = new LinkedHashMap<>();
                err.put("sheet", sheet);
                err.put("message", ex instanceof ResponseStatusException r ? r.getReason() : ex.getMessage());
                errors.add(err);
            }
        }
        if (errors.isEmpty()) ingest.discard(staged);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("tables", done);
        out.put("errors", errors);
        return out;
    }

    /** Bloque de carga de una hoja para la Carga de datos: una pestaña con el origen y la tabla. */
    private static String sheetScript(String filename, String sheet, String table, List<String> columns) {
        String ident = io.datasense.engine.ExprLang.sqlIdent(table);
        // Todos los campos explícitos (no «SELECT *»): la tabla es exactamente lo que dice el script.
        String items = columns.isEmpty() ? "*\n" : "\n    " + String.join(",\n    ", columns.stream().map(io.datasense.engine.ExprLang::sqlIdent).toList()) + "\n";
        return "-- #pestaña " + sheet.replace('\n', ' ') + "\n-- Origen: " + filename + " · hoja «" + sheet.replace('\n', ' ') + "»\n"
                + "CREATE TABLE " + ident + " AS\nSELECT" + (columns.isEmpty() ? " " : "") + items
                + "FROM read_file('lib://DataFiles/" + table.replace("'", "''") + ".csv');\n";
    }

    /** Descarta un libro subido que ya no se va a usar. */
    @DeleteMapping("/tables/inspect/{uploadId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void discardUpload(@PathVariable String appId, @PathVariable String uploadId) {
        requireApp(appId);
        try { ingest.discard(ingest.staged(uploadId, appId)); } catch (IllegalArgumentException ignored) { /* ya venció */ }
    }

    private static Map<String, Object> inspectView(TableIngest.Inspection i) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("upload_id", i.uploadId());
        m.put("filename", i.filename());
        m.put("size", i.size());
        m.put("sheets", i.sheets());
        m.put("sheet", i.sheet());
        m.put("rows", i.rows());
        m.put("max_columns", i.maxColumns());
        List<Map<String, Object>> info = new ArrayList<>();
        for (io.datasense.engine.ExcelStream.SheetInfo s : i.sheetInfo()) {
            Map<String, Object> e = new LinkedHashMap<>();
            e.put("name", s.name());
            e.put("rows", s.rows());
            e.put("columns", s.columns());
            e.put("exact", s.exact());
            info.add(e);
        }
        m.put("sheet_info", info);
        return m;
    }

    /** Guarda la tabla ya convertida: tabla normal (CSV) o tabla grande (Parquet + muestra). */
    private TableOut persist(String appId, String filename, boolean sheetChosen, TableIngest.Converted c) {
        // Varias hojas del mismo libro: cada tabla lleva el nombre de su hoja para no chocar.
        return persist(appId, filename, defaultName(filename, sheetChosen && c.sheetCount() > 1 ? c.sheet() : null), c);
    }

    /** Nombre de la tabla: el del archivo sin extensión, más «_hoja» cuando viene de una hoja de un libro con varias. */
    private static String defaultName(String filename, String sheet) {
        String base = filename.contains(".") ? filename.substring(0, filename.lastIndexOf('.')) : filename;
        return sheet != null && !sheet.isBlank() ? base + "_" + sheet : base;
    }

    private TableOut persist(String appId, String filename, String name, TableIngest.Converted c) {
        DataFrame df = c.frame();
        // El perfilado persistido en 'columns' usa el DataFrame crudo (sin overrides,
        // que aún no existen en el momento de la creación).
        List<ColumnProfile> rawProfiles = profiles(df);
        Map<String, Object> row = tables.createTable(appId, name.isBlank() ? "tabla" : name, filename, rawProfiles);
        String tableId = (String) row.get("id");
        try {
            if (c.bigDir() != null) {
                Path dest = big.dir(appId, tableId);
                Files.createDirectories(dest.getParent());
                Files.move(c.bigDir(), dest);
                BigTables.Summary s = c.summary();
                Map<String, Object> meta = new LinkedHashMap<>();
                meta.put("rows", s.rows());
                meta.put("columns", s.columns());
                meta.put("types", s.types());
                meta.put("segments", 1);
                meta.put("bytes", Files.size(dest.resolve("segmento-00000.parquet")));
                meta.put("sample_rows", df.rowCount());
                meta.put("loaded_at", java.time.Instant.now().toString());
                meta.put("connection", "archivo: " + filename);
                big.writeMeta(appId, tableId, meta);
            }
            store.save(appId, tableId, df);
        } catch (IOException | RuntimeException e) {
            tables.deleteTable(tableId);
            store.delete(appId, tableId);
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "No se pudo guardar la tabla: " + e.getMessage());
        } finally {
            if (c.bigDir() != null) BigTables.deleteDir(c.bigDir());
        }
        return toTableOut(appId, row, df);
    }

    /**
     * Espacio en disco que ocupa la app: total y por tabla (CSV, segmentos Parquet de las tablas grandes y consulta
     * directa). Es lo que cuenta contra el disco del servidor; el límite de 1 GB es por archivo subido, no por app.
     */
    @GetMapping("/storage")
    public Map<String, Object> storage(@PathVariable String appId) throws IOException {
        requireApp(appId);
        Path appDir = store.appDir(appId);
        List<Map<String, Object>> list = new ArrayList<>();
        long total = 0;
        for (Map<String, Object> row : tables.listTables(appId)) {
            String id = (String) row.get("id");
            long csv = sizeOf(appDir.resolve(id + ".csv"));
            long bigBytes = sizeOf(appDir.resolve(id + ".big"));
            long directBytes = sizeOf(appDir.resolve(id + ".direct"));
            Map<String, Object> t = new LinkedHashMap<>();
            t.put("id", id);
            t.put("name", row.get("name"));
            t.put("kind", bigBytes > 0 ? "big" : directBytes > 0 ? "direct" : "csv");
            t.put("bytes", csv + bigBytes + directBytes);
            list.add(t);
            total += csv + bigBytes + directBytes;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("app_id", appId);
        out.put("bytes", total);
        out.put("upload_limit_bytes", TableIngest.MAX_UPLOAD_BYTES);
        out.put("tables", list);
        return out;
    }

    private static long sizeOf(Path p) throws IOException {
        if (!Files.exists(p)) return 0;
        if (Files.isRegularFile(p)) return Files.size(p);
        try (var walk = Files.walk(p)) {
            return walk.filter(Files::isRegularFile).mapToLong(f -> { try { return Files.size(f); } catch (IOException e) { return 0; } }).sum();
        }
    }

    @GetMapping("/tables")
    public List<TableOut> list(@PathVariable String appId) {
        requireApp(appId);
        List<TableOut> out = new ArrayList<>();
        for (Map<String, Object> row : tables.listTables(appId)) {
            DataFrame df = store.loadShared(appId, (String) row.get("id"));   // solo lectura: comparte caché y huella
            out.add(toTableOut(appId, row, df));
        }
        return out;
    }

    @GetMapping("/tables/{tableId}")
    public TableOut getTable(@PathVariable String appId, @PathVariable String tableId) {
        requireApp(appId);
        Map<String, Object> row = tables.listTables(appId).stream()
                .filter(r -> tableId.equals(r.get("id"))).findFirst()
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Tabla no encontrada: " + tableId));
        DataFrame df = store.loadShared(appId, tableId);
        return toTableOut(appId, row, df);
    }

    @DeleteMapping("/tables/{tableId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteTable(@PathVariable String appId, @PathVariable String tableId) {
        requireApp(appId);
        String name = tables.listTables(appId).stream().filter(r -> tableId.equals(r.get("id")))
                .map(r -> String.valueOf(r.get("name"))).findFirst().orElse(null);
        tables.deleteTable(tableId);
        // Modelado de datos: sus relaciones, posición y tablas de enlace se van con ella.
        if (name != null && dataModels != null) dataModels.forgetTables(appId, List.of(name));
    }

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private io.datasense.engine.DataModelService dataModels;

    private List<ColumnProfile> profiles(DataFrame df) {
        List<ColumnProfile> out = new ArrayList<>();
        for (int c = 0; c < df.columns().size(); c++) {
            out.add(Profiler.profile(df.columns().get(c), df.columnValues(c)));
        }
        return out;
    }

    /**
     * Construye el {@link TableOut} aplicando la capa de field overrides
     * (renombre, tipo forzado, ocultar) de la tabla. Sin overrides, el resultado
     * es idéntico al comportamiento previo. La capa es de VISTA: no reescribe el
     * CSV materializado (la fuente conserva todas sus columnas).
     */
    private TableOut toTableOut(String appId, Map<String, Object> row, DataFrame df) {
        String tableId = (String) row.get("id");
        List<Map<String, Object>> overrides = fieldOverrides.list(appId, tableId);
        FieldOverrides.Effective eff = FieldOverrides.apply(df, overrides);

        // Perfiles sobre la vista efectiva: nombre renombrado, tipo forzado manda,
        // columnas ocultas ausentes.
        List<ColumnProfile> profiles = new ArrayList<>();
        for (int i = 0; i < eff.size(); i++) {
            ColumnProfile raw = Profiler.profileCached(df, eff.sourceIndexAt(i), eff.names().get(i));
            String effType = eff.typeAt(i);
            profiles.add(new ColumnProfile(raw.name(), effType, raw.null_count(),
                    raw.distinct_count(), raw.total_count(), raw.sample()));
        }

        List<Map<String, Object>> preview = new ArrayList<>();
        int limit = Math.min(50, df.rowCount());
        for (int r = 0; r < limit; r++) {
            Map<String, Object> rec = new LinkedHashMap<>();
            List<String> values = df.rows().get(r);
            for (int i = 0; i < eff.size(); i++) {
                int src = eff.sourceIndexAt(i);
                String raw = src < values.size() ? values.get(src) : null;
                rec.put(eff.names().get(i), Profiler.coerce(raw, eff.typeAt(i)));
            }
            preview.add(rec);
        }

        // Consulta directa: las filas son las de la tabla remota (la muestra local es solo la vista previa).
        boolean isDirect = direct.isDirect(appId, tableId);
        int rows = df.rowCount();
        // Tabla grande: el CSV es solo una muestra; las filas reales están en los segmentos Parquet.
        if (big.isBig(appId, tableId) && big.meta(appId, tableId).get("rows") instanceof Number n)
            rows = (int) Math.min(Integer.MAX_VALUE, n.longValue());
        String rowsAt = "";
        if (isDirect) {
            var dm = direct.meta(appId, tableId);
            if (dm != null && dm.rows() != null) { rows = (int) Math.min(Integer.MAX_VALUE, dm.rows()); rowsAt = dm.rowsAt(); }
        }
        return new TableOut(
                tableId, appId, (String) row.get("name"),
                (String) row.get("source_name"), (String) row.get("created_at"),
                rows, profiles, preview, isDirect, rowsAt);
    }
}
