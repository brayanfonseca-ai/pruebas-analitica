package io.datasense.engine;

import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVPrinter;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import java.util.stream.Stream;

/**
 * Carga de archivos (Excel, CSV, TXT, TSV) sin saturar el servidor.
 *
 * <ol>
 *   <li>La subida llega a disco (Tomcat la guarda en {@code {data-dir}/_uploads}, nunca en memoria) y de ahí se lee en
 *       streaming con {@link TableReader}/{@link ExcelStream}.</li>
 *   <li>Las filas se escriben directo a un CSV temporal; nunca se arma el libro ni la tabla entera en memoria.</li>
 *   <li>Si la tabla no pasa de {@code datasense.upload.big-cells} celdas (filas × columnas) se carga como una tabla
 *       normal. Si pasa, DuckDB la convierte a Parquet ({@link BigTables#ingestCsv}) y queda como tabla grande: todas las
 *       filas se consultan en disco y la memoria solo guarda una muestra de {@link BigTables#SAMPLE_ROWS} filas.</li>
 *   <li>Solo se convierte un archivo a la vez en todo el servidor (cola FIFO): dos Excel grandes a la vez saturarían la
 *       memoria y el disco.</li>
 *   <li>Los temporales se borran siempre; los de subidas abandonadas, a los 30 minutos y al arrancar.</li>
 * </ol>
 */
@Component
public class TableIngest {

    private static final Logger log = LoggerFactory.getLogger(TableIngest.class);

    /** Tamaño máximo de un archivo subido: 1 GB (el mismo valor está en {@code application.yml} y en el navegador). */
    public static final long MAX_UPLOAD_BYTES = 1024L * 1024 * 1024;
    /** .xls es un formato binario que no se puede leer fila a fila: se limita para proteger la memoria. */
    public static final long MAX_XLS_BYTES = 50L * 1024 * 1024;
    private static final long STAGE_TTL_MS = 30L * 60 * 1000;
    /** Filas de la vista previa al elegir hoja y fila de encabezados. */
    public static final int PREVIEW_ROWS = 30;
    private static final int PREVIEW_COLS = 30;

    private final Path dir;
    private final long bigCells;
    private final Semaphore gate;
    private final BigTables big;
    private final Map<String, Staged> staged = new ConcurrentHashMap<>();

    public TableIngest(@Value("${datasense.data-dir}") String dataDir,
                       @Value("${datasense.upload.big-cells:6000000}") long bigCells,
                       @Value("${datasense.upload.max-concurrent:1}") int maxConcurrent,
                       BigTables big) {
        this.dir = Path.of(dataDir, "_uploads");
        this.bigCells = Math.max(1, bigCells);
        this.gate = new Semaphore(Math.max(1, maxConcurrent), true);
        this.big = big;
        try {
            Files.createDirectories(dir);
            // Restos de una ejecución anterior (el servidor se reinició a mitad de una carga).
            try (Stream<Path> s = Files.list(dir)) { s.forEach(TableIngest::deleteQuietly); }
        } catch (IOException e) {
            log.warn("No se pudo preparar la carpeta temporal de cargas {}: {}", dir, e.toString());
        }
    }

    /** Archivo subido y a la espera de que la persona elija hoja y fila de encabezados. */
    public record Staged(String id, String appId, Path path, String filename, long size, long created) {}

    /** Vista previa de un libro: hojas y primeras filas de la hoja elegida (con su número de fila de Excel). */
    public record Inspection(String uploadId, String filename, long size, List<String> sheets, String sheet,
                             List<Map<String, Object>> rows, int maxColumns, List<ExcelStream.SheetInfo> sheetInfo) {}

    /** Resultado de la conversión. {@code frame} es la tabla entera, o la muestra si {@code bigDir} no es nulo. */
    public record Converted(DataFrame frame, BigTables.Summary summary, Path bigDir, String sheet, int sheetCount, long rows) {}

    /* ----------------------------- Validación y subida ----------------------------- */

    /** Valida nombre y tamaño antes de procesar. Lanza {@link IllegalArgumentException} con un mensaje para la persona. */
    public static void check(String filename, long size) {
        if (filename == null || filename.isBlank()) throw new IllegalArgumentException("El archivo no tiene nombre.");
        TableReader.requireSupported(filename);
        if (size <= 0) throw new IllegalArgumentException("El archivo está vacío.");
        if (size > MAX_UPLOAD_BYTES) throw new TooLarge("«" + filename + "» pesa " + mb(size) + " y el límite es 1 GB por archivo. "
                + "Divide el archivo o quita columnas que no necesites.");
        if (TableReader.extension(filename).equals(".xls") && size > MAX_XLS_BYTES)
            throw new TooLarge("«" + filename + "» pesa " + mb(size) + ". Los .xls se limitan a 50 MB porque este formato antiguo no se puede leer "
                    + "por partes: guárdalo como .xlsx (hasta 1 GB).");
    }

    /** El archivo supera el tamaño permitido (HTTP 413). */
    public static final class TooLarge extends IllegalArgumentException {
        public TooLarge(String message) { super(message); }
    }

    private static String mb(long bytes) {
        return bytes >= 1024L * 1024 * 1024 ? String.format("%.2f GB", bytes / 1073741824.0) : String.format("%.1f MB", bytes / 1048576.0);
    }

    /** Pasa la subida (que Tomcat ya dejó en disco) a un archivo propio; no se lee en memoria. */
    public Path save(MultipartFile file) throws IOException {
        Path p = dir.resolve("up-" + UUID.randomUUID().toString().replace("-", "") + TableReader.extension(file.getOriginalFilename()));
        file.transferTo(p);
        return p;
    }

    /** Sube el archivo y lo deja pendiente de elegir hoja y encabezados. */
    public Staged stage(MultipartFile file, String appId) throws IOException {
        sweep();
        check(file.getOriginalFilename(), file.getSize());
        String id = UUID.randomUUID().toString().replace("-", "");
        Path p = dir.resolve("up-" + id + TableReader.extension(file.getOriginalFilename()));
        file.transferTo(p);
        Staged s = new Staged(id, appId, p, file.getOriginalFilename(), Files.size(p), System.currentTimeMillis());
        staged.put(id, s);
        return s;
    }

    public Staged staged(String id, String appId) {
        sweep();
        Staged s = id == null ? null : staged.get(id);
        if (s == null || !s.appId().equals(appId) || !Files.exists(s.path()))
            throw new IllegalArgumentException("La subida venció (pasaron más de 30 minutos) o no existe. Vuelve a elegir el archivo.");
        return s;
    }

    public void discard(Staged s) {
        if (s == null) return;
        staged.remove(s.id());
        deleteQuietly(s.path());
    }

    private void sweep() {
        long now = System.currentTimeMillis();
        staged.values().removeIf(s -> {
            boolean old = now - s.created() > STAGE_TTL_MS;
            if (old) deleteQuietly(s.path());
            return old;
        });
    }

    /* ----------------------------- Vista previa ----------------------------- */

    public Inspection inspect(Staged s, String sheet) throws IOException {
        if (!TableReader.isExcel(s.filename())) throw new IllegalArgumentException("Solo los libros de Excel tienen hojas que elegir.");
        ExcelStream.Kind kind = ExcelStream.requireReadable(s.path(), s.filename());
        List<String> sheets = ExcelStream.sheetNames(s.path(), kind);
        String wanted = sheet == null || sheet.isBlank() ? (sheets.isEmpty() ? null : sheets.get(0)) : sheet;
        List<Map<String, Object>> rows = new ArrayList<>();
        int[] widest = {0};
        ExcelStream.read(s.path(), kind, wanted, (n, cells) -> {
            List<String> cut = new ArrayList<>(Math.min(cells.size(), PREVIEW_COLS));
            for (int i = 0; i < cells.size() && i < PREVIEW_COLS; i++) {
                String v = cells.get(i);
                cut.add(v.length() > 80 ? v.substring(0, 80) + "…" : v);
            }
            widest[0] = Math.max(widest[0], cut.size());
            Map<String, Object> r = new LinkedHashMap<>();
            r.put("row", n);
            r.put("cells", cut);
            rows.add(r);
            return rows.size() < PREVIEW_ROWS;
        });
        return new Inspection(s.id(), s.filename(), s.size(), sheets, wanted, rows, widest[0], ExcelStream.sheetInfo(s.path(), kind));
    }

    /* ----------------------------- Conversión ----------------------------- */

    /**
     * Lee {@code src} en streaming y devuelve la tabla lista para guardar. Espera su turno si hay otra conversión en
     * curso. {@code sheet} nulo = primera hoja; {@code headerRow} nulo = primera fila con datos.
     */
    public Converted convert(Path src, String filename, String sheet, Integer headerRow) throws IOException {
        if (TableReader.extension(filename).equals(".xls") && Files.size(src) > MAX_XLS_BYTES) check(filename, Files.size(src));
        long free = Files.getFileStore(dir).getUsableSpace();
        long need = Math.max(512L * 1024 * 1024, Files.size(src) * 3);
        if (free < need)
            throw new IllegalStateException("El servidor tiene " + mb(free) + " libres y la conversión necesita unos " + mb(need) + ". Libera espacio e inténtalo de nuevo.");
        try {
            gate.acquire();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("La carga se canceló.");
        }
        Path csv = dir.resolve("conv-" + UUID.randomUUID().toString().replace("-", "") + ".csv");
        Path bigDir = null;
        try {
            CsvSink sink = new CsvSink(csv);
            String sheetRead;
            try (sink) {
                sheetRead = TableReader.stream(src, filename, sheet, headerRow, sink);
            }
            if (sink.columns == 0) throw new IllegalArgumentException(TableReader.isExcel(filename)
                    ? "La hoja" + (sheetRead == null ? "" : " «" + sheetRead + "»") + " no tiene datos desde la fila indicada."
                    : "El archivo no tiene columnas.");
            int sheets = 1;
            if (TableReader.isExcel(filename)) {
                sheets = ExcelStream.sheetNames(src, ExcelStream.sniff(src)).size();
            }
            if (sink.rows * sink.columns <= bigCells) {
                return new Converted(TableReader.readOwnCsv(csv), null, null, sheetRead, sheets, sink.rows);
            }
            bigDir = dir.resolve("big-" + UUID.randomUUID().toString().replace("-", "") + ".big");
            BigTables.Summary summary;
            try {
                summary = big.ingestCsv(csv, bigDir);
            } catch (SQLException e) {
                throw new IllegalArgumentException("No se pudo convertir la tabla grande: " + e.getMessage());
            }
            Converted done = new Converted(summary.sample(), summary, bigDir, sheetRead, sheets, summary.rows());
            bigDir = null;       // ahora es del llamador
            return done;
        } catch (OutOfMemoryError oom) {
            throw new IllegalStateException("El servidor se quedó sin memoria al leer «" + filename + "» (demasiados textos distintos). "
                    + "Guárdalo como CSV o divídelo en archivos más pequeños.");
        } finally {
            gate.release();
            deleteQuietly(csv);
            if (bigDir != null) BigTables.deleteDir(bigDir);
        }
    }

    /** Escribe cada fila al CSV temporal apenas la lee. */
    private static final class CsvSink implements TableReader.TableSink, AutoCloseable {
        private final Writer writer;
        private final CSVPrinter printer;
        int columns;
        long rows;

        CsvSink(Path file) throws IOException {
            writer = Files.newBufferedWriter(file, StandardCharsets.UTF_8);
            printer = new CSVPrinter(writer, CSVFormat.DEFAULT);
        }

        @Override public void header(List<String> cols) throws IOException { columns = cols.size(); if (columns > 0) printer.printRecord(cols); }
        @Override public void row(List<String> values) throws IOException { printer.printRecord(values); rows++; }
        @Override public void close() throws IOException { printer.close(true); }
    }

    private static void deleteQuietly(Path p) {
        try {
            if (Files.isDirectory(p)) BigTables.deleteDir(p); else Files.deleteIfExists(p);
        } catch (IOException ignored) { /* ya no existe */ }
    }
}
