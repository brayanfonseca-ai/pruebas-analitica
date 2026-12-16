package io.datasense.engine;

import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVParser;
import org.apache.commons.csv.CSVRecord;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Lee archivos de tabla a un {@link DataFrame}: CSV/TXT/TSV (Commons CSV) y Excel (.xlsx, .xlsm, .xls) con
 * {@link ExcelStream}. La lectura es en streaming fila a fila; {@link #read(byte[], String)} acumula el resultado en
 * memoria (cápsulas y orígenes remotos pequeños) y {@link TableIngest} escribe a disco para la carga de archivos grandes.
 */
public final class TableReader {

    private TableReader() {}

    /** Formatos de archivo que acepta la carga de tablas. */
    public static final List<String> EXTENSIONS = List.of(".csv", ".tsv", ".txt", ".xlsx", ".xlsm", ".xlsb", ".xls");

    public static String extension(String filename) {
        String lower = filename == null ? "" : filename.toLowerCase(Locale.ROOT).strip();
        int dot = lower.lastIndexOf('.');
        return dot < 0 ? "" : lower.substring(dot);
    }

    public static boolean isExcel(String filename) {
        String e = extension(filename);
        return e.equals(".xlsx") || e.equals(".xlsm") || e.equals(".xls") || e.equals(".xlsb");
    }

    /** Falla con un mensaje claro si la extensión no es una de las que se aceptan. */
    public static void requireSupported(String filename) {
        String e = extension(filename);
        if (!EXTENSIONS.contains(e)) {
            throw new IllegalArgumentException("Formato de archivo no soportado: «" + filename + "». Usa Excel (.xlsx, .xlsm, .xlsb, .xls) o texto (.csv, .tsv, .txt).");
        }
    }

    /** Lectura en memoria de un archivo ya descargado o pequeño: primera hoja, primera fila como encabezado. */
    public static DataFrame read(byte[] bytes, String filename) throws IOException {
        requireSupported(filename);
        FrameBuilder fb = new FrameBuilder();
        if (isExcel(filename)) {
            Path tmp = Files.createTempFile("protheo-", extension(filename));
            try {
                Files.write(tmp, bytes);
                stream(tmp, filename, null, null, fb);
            } finally {
                Files.deleteIfExists(tmp);
            }
        } else {
            try (Reader r = new InputStreamReader(new ByteArrayInputStream(bytes), StandardCharsets.UTF_8)) {
                streamCsv(r, sniffDelimiter(bytes, filename), new Shaper(null, fb));
            }
        }
        return fb.frame();
    }

    /** Lee un CSV propio (coma, UTF-8, encabezado en la primera fila) como el que escribe {@link TableIngest}. */
    public static DataFrame readOwnCsv(Path file) throws IOException {
        FrameBuilder fb = new FrameBuilder();
        try (Reader r = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            streamCsv(r, ',', new Shaper(null, fb));
        }
        return fb.frame();
    }

    /**
     * Recorre un archivo (CSV/TXT/TSV o Excel) entregando encabezado y filas ya normalizados a {@code out}. Devuelve el
     * nombre de la hoja leída (nulo si no es Excel). {@code headerRow}: número de fila de Excel/línea con los
     * encabezados (nulo = la primera fila con datos).
     */
    public static String stream(Path file, String filename, String sheet, Integer headerRow, TableSink out) throws IOException {
        requireSupported(filename);
        Shaper shaper = new Shaper(headerRow, out);
        if (isExcel(filename)) {
            ExcelStream.Kind kind = ExcelStream.requireReadable(file, filename);
            String name = ExcelStream.read(file, kind, sheet, shaper);
            shaper.finish();
            return name;
        }
        try (Reader r = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            streamCsv(r, sniffDelimiter(file, filename), shaper);
        }
        return null;
    }

    /* ----------------------------- CSV ----------------------------- */

    private static void streamCsv(Reader reader, char delimiter, Shaper shaper) throws IOException {
        try (CSVParser parser = CSVParser.parse(reader, CSVFormat.DEFAULT.builder().setDelimiter(delimiter).build())) {
            for (CSVRecord rec : parser) {
                List<String> cells = new ArrayList<>(rec.size());
                for (String v : rec) cells.add(v == null ? "" : v);
                if (!shaper.row((int) Math.min(Integer.MAX_VALUE, rec.getRecordNumber()), cells)) break;
            }
        }
        shaper.finish();
    }

    /** Delimitador más probable según la primera línea: coma, punto y coma, tabulador o barra vertical. */
    static char sniffDelimiter(Path file, String filename) throws IOException {
        if (extension(filename).equals(".tsv")) return '\t';
        try (BufferedReader r = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
            return pick(r.readLine());
        }
    }

    static char sniffDelimiter(byte[] bytes, String filename) {
        if (extension(filename).equals(".tsv")) return '\t';
        int end = 0;
        while (end < bytes.length && end < 65536 && bytes[end] != '\n') end++;
        return pick(new String(bytes, 0, end, StandardCharsets.UTF_8));
    }

    private static char pick(String line) {
        if (line == null) return ',';
        char best = ',';
        int bestN = 0;
        for (char d : new char[]{',', ';', '\t', '|'}) {
            int n = 0;
            boolean quoted = false;
            for (int i = 0; i < line.length(); i++) {
                char c = line.charAt(i);
                if (c == '"') quoted = !quoted;
                else if (c == d && !quoted) n++;
            }
            if (n > bestN) { bestN = n; best = d; }
        }
        return best;
    }

    /* ----------------------------- Encabezado y forma ----------------------------- */

    /** Destino de una tabla leída: primero el encabezado, luego cada fila (siempre del mismo ancho). */
    public interface TableSink {
        void header(List<String> columns) throws IOException;
        void row(List<String> values) throws IOException;
    }

    /** Receptor de filas crudas que fija el encabezado y rellena o recorta cada fila al ancho del encabezado. */
    static final class Shaper implements ExcelStream.RowSink {
        private final Integer headerRow;
        private final TableSink out;
        private List<String> header;

        Shaper(Integer headerRow, TableSink out) { this.headerRow = headerRow; this.out = out; }

        @Override
        public boolean row(int rowNumber, List<String> cells) throws IOException {
            if (header == null) {
                if (headerRow != null && rowNumber < headerRow) return true;   // filas previas al encabezado
                header = normalize(cells);
                out.header(header);
                return true;
            }
            List<String> values = new ArrayList<>(header.size());
            for (int i = 0; i < header.size(); i++) values.add(i < cells.size() ? cells.get(i) : "");
            out.row(values);
            return true;
        }

        /** Un archivo sin ninguna fila aún entrega su encabezado vacío (tabla sin columnas). */
        void finish() throws IOException {
            if (header == null) { header = List.of(); out.header(header); }
        }
    }

    /** Nombres de columna limpios: sin BOM ni espacios, sin celdas vacías al final, únicos y nunca en blanco. */
    static List<String> normalize(List<String> raw) {
        int n = raw.size();
        while (n > 0 && raw.get(n - 1).replace("\uFEFF", "").isBlank()) n--;
        List<String> out = new ArrayList<>(n);
        Set<String> used = new HashSet<>();
        for (int i = 0; i < n; i++) {
            String name = raw.get(i).replace("\uFEFF", "").trim();
            if (name.isEmpty()) name = "Campo " + (i + 1);
            String candidate = name;
            for (int k = 2; !used.add(candidate.toLowerCase(Locale.ROOT)); k++) candidate = name + "_" + k;
            out.add(candidate);
        }
        return out;
    }

    /** Acumula una tabla en memoria. */
    private static final class FrameBuilder implements TableSink {
        private List<String> columns = List.of();
        private final List<List<String>> rows = new ArrayList<>();

        @Override public void header(List<String> c) { columns = c; }
        @Override public void row(List<String> v) { rows.add(v); }
        DataFrame frame() { return new DataFrame(columns, rows); }
    }
}
