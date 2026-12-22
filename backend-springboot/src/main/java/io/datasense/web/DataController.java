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
    public Map<String, Object> upload(@PathVariable String appId,
                           @RequestParam(value = "file", required = false) MultipartFile file,
                           @RequestParam(value = "upload_id", required = false) String uploadId,
                           @RequestParam(value = "sheet", required = false) String sheet,
                           @RequestParam(value = "header_row", required = false) Integer headerRow,
                           jakarta.servlet.http.HttpServletRequest request) {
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
            Saved saved = persist(appId, filename, defaultName(filename, sheet != null && !sheet.isBlank() && c.sheetCount() > 1 ? c.sheet() : null), c, request);
            if (staged != null) { ingest.discard(staged); staged = null; }
            return saved.asMap(json);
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
                                          @RequestBody Map<String, Object> body, jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        Object raw = body == null ? null : body.get("sheets");
        if (!(raw instanceof List<?> req) || req.isEmpty()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Elige al menos una hoja.");
        if (req.size() > 100) throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Máximo 100 hojas por carga.");
        TableIngest.Staged staged;
        try { staged = ingest.staged(uploadId, appId); }
        catch (IllegalArgumentException e) { throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage()); }
        // Una hoja que ya existe como tabla de archivo la reemplaza (se respalda); solo se vigilan nombres repetidos dentro de esta carga.
        java.util.Set<String> taken = new java.util.HashSet<>();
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
                    throw new IllegalArgumentException("Dos hojas se llamarían «" + name + "». Cambia el nombre de una de las tablas.");
                TableIngest.Converted c = ingest.convert(staged.path(), staged.filename(), sheet, header);
                Saved saved = persist(appId, staged.filename(), name, c, request);
                TableOut out = saved.out();
                taken.add(name.toLowerCase(java.util.Locale.ROOT));
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("sheet", sheet);
                item.put("table", saved.asMap(json));
                // Una tabla reemplazada ya tiene su bloque en el script (el servidor lo puso al día): no se vuelve a ofrecer.
                item.put("script", saved.info().isEmpty() ? sheetScript(staged.filename(), sheet, out.name(), out.columns().stream().map(cp -> cp.name()).toList()) : "");
                item.put("replaced", !saved.info().isEmpty());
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

    /** Nombre de la tabla: el del archivo sin extensión, más «_hoja» cuando viene de una hoja de un libro con varias. */
    private static String defaultName(String filename, String sheet) {
        String base = filename.contains(".") ? filename.substring(0, filename.lastIndexOf('.')) : filename;
        return sheet != null && !sheet.isBlank() ? base + "_" + sheet : base;
    }

    /** Tabla guardada. {@code info} va vacío para una tabla nueva; si reemplazó otra, trae lo que cambió. */
    private record Saved(TableOut out, Map<String, Object> info) {
        Map<String, Object> asMap(com.fasterxml.jackson.databind.ObjectMapper json) {
            Map<String, Object> m = json.convertValue(out, new com.fasterxml.jackson.core.type.TypeReference<LinkedHashMap<String, Object>>() {});
            m.putAll(info);
            return m;
        }
    }

    @org.springframework.beans.factory.annotation.Autowired private com.fasterxml.jackson.databind.ObjectMapper json;
    @org.springframework.beans.factory.annotation.Autowired private io.datasense.repo.ConnectionRepository connections;
    @org.springframework.beans.factory.annotation.Autowired private OrphanTables orphanTables;
    @org.springframework.beans.factory.annotation.Autowired private ScriptController scripts;
    @org.springframework.beans.factory.annotation.Autowired private io.datasense.engine.prepare.PrepareService prepareSvc;
    @org.springframework.beans.factory.annotation.Autowired private io.datasense.repo.CalculatedFieldRepository calcFields;
    @org.springframework.beans.factory.annotation.Autowired private io.datasense.ask.AskService ask;

    /**
     * La tabla de la app que ya se llama así (sin distinguir mayúsculas), o null. Si existe pero no viene de un archivo (la
     * produce una cápsula, una conexión o una sentencia del script) no se pisa: 409 con el motivo.
     */
    private Map<String, Object> sameNameFileTable(String appId, String name) {
        for (Map<String, Object> t : tables.listTables(appId)) {
            if (!String.valueOf(t.get("name")).strip().equalsIgnoreCase(name.strip())) continue;
            String src = String.valueOf(t.get("source_name"));
            boolean derived = connections.tableSources(appId).containsKey(String.valueOf(t.get("id")))
                    || src.startsWith("Script SQL") || src.startsWith("capsule:") || src.startsWith("conn:") || src.startsWith("Preparar datos");
            if (derived) throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Ya existe una tabla «" + t.get("name") + "» en esta app que no viene de un archivo (origen: " + src + "). Elige otro nombre.");
            return t;
        }
        return null;
    }

    /** Guarda la tabla ya convertida: tabla normal (CSV) o tabla grande (Parquet + muestra). Si ya hay una tabla de archivo con ese nombre, la reemplaza. */
    private Saved persist(String appId, String filename, String name, TableIngest.Converted c, jakarta.servlet.http.HttpServletRequest request) {
        Map<String, Object> existing = sameNameFileTable(appId, name.isBlank() ? "tabla" : name);
        if (existing == null) return new Saved(persistNew(appId, filename, name, c), Map.of());
        String exId = String.valueOf(existing.get("id"));
        if (!big.isBig(appId, exId) && c.bigDir() == null) return replaceExisting(appId, existing, filename, c, request);
        // Tabla grande (la anterior o la nueva): no hay reemplazo en el sitio; la anterior se respalda y se retira, y se crea la nueva.
        List<String> oldCols = new ArrayList<>();
        for (Map<String, Object> col : tables.listColumns(exId)) oldCols.add(String.valueOf(col.get("name")));
        String exName = String.valueOf(existing.get("name"));
        List<String> done = orphanTables.retireNow(appId, List.of(exName));
        if (done.isEmpty()) throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                "No se pudo reemplazar «" + exName + "»: " + String.join(" ", orphanTables.lastErrors(appId)));
        TableOut out = persistNew(appId, filename, name, c);
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("replaced", true);
        info.put("replaced_in_place", false);
        info.put("backup", orphanTables.backupDir(appId));
        List<String> newCols = out.columns().stream().map(ColumnProfile::name).toList();
        syncScript(appId, name, oldCols, newCols, filename, info, request, false);
        return new Saved(out, info);
    }

    /** Columnas del origen de una tabla de archivo: el dato crudo si Preparar datos lo conserva, si no el CSV sin campos calculados. */
    private List<String> originColumns(String appId, String tableId) {
        java.util.Set<String> calc = new java.util.HashSet<>();
        calcFields.list(tableId).forEach(d -> calc.add(d.name()));
        Path raw = store.rawPath(appId, tableId);
        Path src = Files.exists(raw) ? raw : store.csvPath(appId, tableId);
        List<String> cols = new ArrayList<>();
        try (java.io.Reader r = Files.newBufferedReader(src, java.nio.charset.StandardCharsets.UTF_8);
             org.apache.commons.csv.CSVParser p = org.apache.commons.csv.CSVParser.parse(r, org.apache.commons.csv.CSVFormat.DEFAULT.builder().setHeader().setSkipHeaderRecord(true).build())) {
            cols.addAll(p.getHeaderNames());
        } catch (IOException e) { throw new IllegalStateException("No se pudo leer la tabla actual: " + e.getMessage(), e); }
        if (src.equals(store.csvPath(appId, tableId))) cols.removeAll(calc);
        return cols;
    }

    /** Pone al día el bloque de la tabla en el script guardado tras un cambio de columnas, con una versión nueva. Añade lo hecho a {@code info}. */
    private void syncScript(String appId, String table, List<String> oldCols, List<String> newCols, String filename, Map<String, Object> info,
                            jakarta.servlet.http.HttpServletRequest request, boolean failOnError) {
        String saved = orphanTables.savedScript(appId);
        var r = io.datasense.engine.connect.ScriptColumns.sync(saved, table, oldCols, newCols);
        if (r.error() != null) {
            if (failOnError) throw new ResponseStatusException(HttpStatus.CONFLICT, r.error());
            info.put("script_notes", List.of(r.error()));
            return;
        }
        if (r.changed()) {
            Map<String, String> put = new LinkedHashMap<>();
            put.put("text", r.text());
            put.put("message", "Se volvió a cargar " + filename + ": " + String.join(" ", r.notes()));
            Map<String, Object> v = scripts.put(appId, put, request);
            info.put("script_version", v.get("version"));
        }
        info.put("script_updated", r.changed());
        if (!r.notes().isEmpty()) info.put("script_notes", r.notes());
    }

    private DataFrame withCalculated(DataFrame df, String appId, String tableId, String name, List<String> log) {
        df = prepareSvc.reapply(appId, tableId, name, df, log);
        var defs = calcFields.list(tableId);
        if (df == null || defs.isEmpty()) return df;
        List<String> warnings = new ArrayList<>();
        DataFrame out = io.datasense.engine.CalculatedFields.apply(df, defs, false, warnings);
        warnings.forEach(w -> log.add("ADVERTENCIA: " + name + ": " + w));
        return out;
    }

    /**
     * Vuelve a subir el MISMO archivo (mismo nombre): la tabla conserva su identidad (hojas, campos calculados, ajustes de
     * campos), el dato anterior queda respaldado en {@code backups/tablas-reemplazadas/} y el script se pone al día como en
     * Qlik: {@code SELECT *} recoge la columna nueva solo, la lista de campos que escribió el sistema se reescribe y un
     * SELECT personalizado se respeta; si usa una columna que ya no existe, 409 con el motivo y no se cambia nada.
     */
    private Saved replaceExisting(String appId, Map<String, Object> ex, String filename, TableIngest.Converted c, jakarta.servlet.http.HttpServletRequest request) {
        String tableId = String.valueOf(ex.get("id")), name = String.valueOf(ex.get("name"));
        DataFrame df = c.frame();
        List<String> oldCols = originColumns(appId, tableId), newCols = df.columns();
        List<String> added = new ArrayList<>(), removed = new ArrayList<>();
        for (String col : newCols) if (!oldCols.contains(col)) added.add(col);
        for (String col : oldCols) if (!newCols.contains(col)) removed.add(col);
        // Validar antes de tocar nada: un script que usa una columna que desaparece se avisa con claridad.
        String savedScript = orphanTables.savedScript(appId);
        var plan = io.datasense.engine.connect.ScriptColumns.sync(savedScript, name, oldCols, newCols);
        if (plan.error() != null) throw new ResponseStatusException(HttpStatus.CONFLICT, plan.error());
        Path backup;
        try { backup = backupBeforeReplace(appId, tableId, name, filename, oldCols, newCols, savedScript); }
        catch (IOException | RuntimeException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR, "No se reemplazó «" + name + "»: no se pudo dejar el respaldo del dato anterior (" + e.getMessage() + ").");
        }
        boolean hadRaw = Files.exists(store.rawPath(appId, tableId));
        List<String> log = new ArrayList<>();
        try {
            store.save(appId, tableId, df);
            if (hadRaw) store.saveRaw(appId, tableId, df);
            String text = plan.changed() ? plan.text() : savedScript;
            boolean built = false;
            if (text != null && io.datasense.engine.connect.ScriptSqlEdit.hasBlock(text, name)) {
                var user = io.datasense.auth.AccessService.current(request);
                built = scripts.buildScriptTables(appId, user, text, log, java.util.Set.of(name.strip().toLowerCase(java.util.Locale.ROOT)))
                        .contains(tableId);
            }
            if (!built) store.save(appId, tableId, withCalculated(df, appId, tableId, name, log));
            List<String> warns = log.stream().filter(l -> l.startsWith("ADVERTENCIA")).toList();
            if (!warns.isEmpty()) throw new IllegalStateException(String.join(" ", warns).replace("ADVERTENCIA: ", ""));
            DataFrame fin = store.load(appId, tableId);
            tables.replaceColumns(tableId, profiles(fin));
        } catch (RuntimeException e) {
            // Vuelve al dato anterior: nada queda a medias.
            try {
                java.nio.file.Files.copy(backup.resolve(tableId + ".csv"), store.csvPath(appId, tableId), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
                if (hadRaw) java.nio.file.Files.copy(backup.resolve(tableId + ".raw"), store.rawPath(appId, tableId), java.nio.file.StandardCopyOption.REPLACE_EXISTING);
            } catch (IOException io) { /* el respaldo sigue en disco */ }
            store.invalidate(appId, tableId);
            try { tables.replaceColumns(tableId, profiles(store.load(appId, tableId))); } catch (RuntimeException ignored) { /* conserva el perfil */ }
            throw new ResponseStatusException(HttpStatus.CONFLICT, "No se reemplazó «" + name + "»: " + e.getMessage() + " El dato anterior se conserva (respaldo en " + backup + ").");
        }
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("replaced", true);
        info.put("replaced_in_place", true);
        info.put("columns_added", added);
        info.put("columns_removed", removed);
        info.put("backup", backup.toString());
        if (plan.changed() || !plan.notes().isEmpty()) syncScript(appId, name, oldCols, newCols, filename, info, request, false);
        ask.invalidate(appId);
        Map<String, Object> row = tables.listTables(appId).stream().filter(t -> tableId.equals(t.get("id"))).findFirst().orElse(ex);
        return new Saved(toTableOut(appId, row, store.load(appId, tableId)), info);
    }

    private Path backupBeforeReplace(String appId, String tableId, String name, String filename, List<String> oldCols, List<String> newCols, String script) throws IOException {
        String stamp = java.time.LocalDateTime.now().format(java.time.format.DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss"));
        Path dir = store.backupRoot().resolve("tablas-reemplazadas").resolve(appId).resolve(stamp + "_" + name.replaceAll("[^\\p{L}\\p{N}_.-]", "_") + "_" + tableId);
        Files.createDirectories(dir);
        for (String suffix : new String[] {".csv", ".raw"}) {
            Path src = store.appDir(appId).resolve(tableId + suffix);
            if (!Files.exists(src)) continue;
            Files.copy(src, dir.resolve(tableId + suffix));
            if (Files.size(dir.resolve(tableId + suffix)) != Files.size(src)) throw new IOException("la copia de " + src.getFileName() + " quedó incompleta");
        }
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("app_id", appId); m.put("table_id", tableId); m.put("table_name", name); m.put("new_file", filename);
        m.put("replaced_at", java.time.Instant.now().toString());
        m.put("old_columns", oldCols); m.put("new_columns", newCols);
        m.put("script_before", script);
        json.writerWithDefaultPrettyPrinter().writeValue(dir.resolve("manifest.json").toFile(), m);
        return dir;
    }

    private TableOut persistNew(String appId, String filename, String name, TableIngest.Converted c) {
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
    public void deleteTable(@PathVariable String appId, @PathVariable String tableId, jakarta.servlet.http.HttpServletRequest request) {
        requireApp(appId);
        String name = tables.listTables(appId).stream().filter(r -> tableId.equals(r.get("id")))
                .map(r -> String.valueOf(r.get("name"))).findFirst().orElse(null);
        if (name == null) return;
        // El modelo es lo que produce el script: si otra tabla del script lee esta, borrarla rompería la próxima carga.
        String script = orphanTables.savedScript(appId);
        boolean inScript = script != null && io.datasense.engine.connect.ScriptSqlEdit.hasBlock(script, name);
        if (inScript) {
            List<String> deps = io.datasense.engine.connect.ScriptSqlEdit.dependents(script, name);
            if (!deps.isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "No se puede eliminar «" + name + "»: la usan " + String.join(", ", deps) + ". Elimina o cambia primero esas tablas.");
        }
        // Respaldo, datos en disco (CSV, .raw, .big, .direct), origen, campos calculados, preparación, asociaciones, notas y el
        // documento del Modelado: todo lo que dejaba huérfano el borrado de solo la fila.
        List<String> done = orphanTables.retireNow(appId, List.of(name));
        if (done.isEmpty()) throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                "No se eliminó «" + name + "»: " + String.join(" ", orphanTables.lastErrors(appId)));
        // Y su bloque sale del script guardado (si no, la próxima carga la volvería a buscar o avisaría de un archivo que ya no está).
        if (inScript) {
            Map<String, String> put = new LinkedHashMap<>();
            put.put("text", io.datasense.engine.connect.ScriptSqlEdit.removeBlock(script, name));
            put.put("message", "Se eliminó la tabla " + name);
            scripts.put(appId, put, request);
        }
        ask.invalidate(appId);
    }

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
