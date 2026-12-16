package io.datasense.engine;

import org.apache.poi.hssf.usermodel.HSSFWorkbook;
import org.apache.poi.openxml4j.opc.OPCPackage;
import org.apache.poi.openxml4j.opc.PackageAccess;
import org.apache.poi.poifs.filesystem.POIFSFileSystem;
import org.apache.poi.ss.usermodel.Cell;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.ss.usermodel.DateUtil;
import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.util.XMLHelper;
import org.apache.poi.openxml4j.util.ZipSecureFile;
import org.apache.poi.xssf.binary.XSSFBSharedStringsTable;
import org.apache.poi.xssf.binary.XSSFBSheetHandler;
import org.apache.poi.xssf.binary.XSSFBStylesTable;
import org.apache.poi.xssf.eventusermodel.XSSFBReader;
import org.apache.poi.xssf.eventusermodel.ReadOnlySharedStringsTable;
import org.apache.poi.xssf.eventusermodel.XSSFReader;
import org.apache.poi.xssf.eventusermodel.XSSFSheetXMLHandler;
import org.apache.poi.xssf.model.StylesTable;
import org.apache.poi.xssf.usermodel.XSSFComment;
import org.xml.sax.InputSource;
import org.xml.sax.XMLReader;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.ZipFile;

/**
 * Lectura de libros de Excel en streaming: nunca se carga el libro entero en memoria.
 *
 * <ul>
 *   <li><b>.xlsx y .xlsm</b>: Apache POI en modo SAX ({@link XSSFReader}) directamente sobre el archivo en disco. Se lee
 *       solo el XML de la hoja pedida; las macros de un .xlsm ({@code vbaProject.bin}) NUNCA se ejecutan ni se abren:
 *       solo se leen los valores de las celdas.</li>
 *   <li><b>.xls</b> (formato binario antiguo, máximo 65.536 filas): HSSF. Se limita el tamaño del archivo (ver
 *       {@link TableIngest#MAX_XLS_BYTES}) porque este formato no se puede leer fila a fila.</li>
 *   <li><b>.xlsb</b> (Excel binario): {@link XSSFBReader} de POI, también registro a registro y sin cargar el libro.
 *       Las macros tampoco se ejecutan. Las celdas con error quedan vacías.</li>
 * </ul>
 *
 * Los valores salen «en crudo» (como Qlik): números sin formato de visualización, fechas en ISO
 * ({@code yyyy-MM-dd}, {@code yyyy-MM-dd HH:mm:ss} u {@code HH:mm:ss}), texto tal cual y fórmulas con su último valor
 * calculado.
 */
public final class ExcelStream {

    private ExcelStream() {}

    static {
        // Un libro de 1 GB puede traer una hoja de varios GB de XML descomprimido; solo se lee en streaming.
        ZipSecureFile.setMaxEntrySize(64L * 1024 * 1024 * 1024);
    }

    /** Receptor de filas. Devuelve {@code false} para dejar de leer. {@code rowNumber} es el número de fila de Excel (1…). */
    @FunctionalInterface
    public interface RowSink {
        boolean row(int rowNumber, List<String> cells) throws IOException;
    }

    public enum Kind { XLSX, XLS, XLSB, ENCRYPTED, UNKNOWN }

    /** Para la lectura sin error: se corta el análisis cuando el receptor ya no quiere más filas. */
    private static final class Stop extends RuntimeException {
        Stop() { super(null, null, false, false); }
    }

    /** Detecta el formato real por el contenido (no por la extensión): un .xls puede ser en realidad un .xlsx renombrado. */
    public static Kind sniff(Path file) throws IOException {
        byte[] head = new byte[8];
        int n;
        try (InputStream in = Files.newInputStream(file)) { n = in.readNBytes(head, 0, 8); }
        if (n >= 4 && head[0] == 'P' && head[1] == 'K') {
            try (ZipFile z = new ZipFile(file.toFile())) {
                if (z.getEntry("xl/workbook.bin") != null) return Kind.XLSB;
                if (z.getEntry("xl/workbook.xml") != null) return Kind.XLSX;
            } catch (IOException e) { return Kind.UNKNOWN; }
            return Kind.UNKNOWN;
        }
        if (n >= 8 && (head[0] & 0xFF) == 0xD0 && (head[1] & 0xFF) == 0xCF && (head[2] & 0xFF) == 0x11 && (head[3] & 0xFF) == 0xE0) {
            try (POIFSFileSystem fs = new POIFSFileSystem(file.toFile(), true)) {
                var root = fs.getRoot();
                if (root.hasEntry("EncryptedPackage")) return Kind.ENCRYPTED;
                if (root.hasEntry("Workbook") || root.hasEntry("Book")) return Kind.XLS;
            } catch (Exception e) { return Kind.UNKNOWN; }
        }
        return Kind.UNKNOWN;
    }

    /** Falla con un mensaje en español si el archivo no es un libro legible; devuelve su formato. */
    public static Kind requireReadable(Path file, String filename) throws IOException {
        Kind k = sniff(file);
        switch (k) {
            case ENCRYPTED -> throw new IllegalArgumentException("«" + filename + "» está protegido con contraseña. "
                    + "Quita la contraseña en Excel y vuelve a subirlo.");
            case UNKNOWN -> throw new IllegalArgumentException("«" + filename + "» no es un libro de Excel válido "
                    + "(.xlsx, .xlsm o .xls). Si lo descargaste de un sistema, puede ser una página web o un CSV con extensión de Excel: "
                    + "ábrelo en Excel y guárdalo como .xlsx.");
            default -> { }
        }
        return k;
    }

    /** Nombres de las hojas del libro, en orden. */
    public static List<String> sheetNames(Path file, Kind kind) throws IOException {
        try {
            if (kind == Kind.XLS) {
                try (HSSFWorkbook wb = new HSSFWorkbook(new POIFSFileSystem(file.toFile(), true))) {
                    List<String> names = new ArrayList<>();
                    for (int i = 0; i < wb.getNumberOfSheets(); i++) names.add(wb.getSheetName(i));
                    return names;
                }
            }
            try (OPCPackage pkg = OPCPackage.open(file.toFile(), PackageAccess.READ)) {
                XSSFReader reader = kind == Kind.XLSB ? new XSSFBReader(pkg) : new XSSFReader(pkg);
                XSSFReader.SheetIterator it = (XSSFReader.SheetIterator) reader.getSheetsData();
                List<String> names = new ArrayList<>();
                while (it.hasNext()) {
                    try (InputStream ignored = it.next()) { names.add(it.getSheetName()); }
                }
                return names;
            }
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("No se pudo abrir el libro: " + e.getMessage(), e);
        }
    }

    /** Resumen de una hoja: filas y columnas según la dimensión que declara el libro (−1 si no la declara). */
    public record SheetInfo(String name, long rows, int columns, boolean exact) {}

    /**
     * Nombre, filas y columnas de cada hoja SIN leer sus datos: en .xlsx/.xlsm se lee solo la etiqueta
     * {@code <dimension ref="A1:H500"/>} que Excel escribe al inicio del XML de la hoja (cuesta milisegundos aunque la
     * hoja pese cientos de MB). Es la dimensión declarada: puede incluir filas vacías al final, por eso {@code exact}
     * es falso. En .xls (máximo 50 MB) se cuentan las filas con datos.
     */
    public static List<SheetInfo> sheetInfo(Path file, Kind kind) throws IOException {
        try {
            List<SheetInfo> out = new ArrayList<>();
            if (kind == Kind.XLS) {
                try (HSSFWorkbook wb = new HSSFWorkbook(new POIFSFileSystem(file.toFile(), true))) {
                    for (int i = 0; i < wb.getNumberOfSheets(); i++) {
                        Sheet s = wb.getSheetAt(i);
                        int cols = 0;
                        long rows = 0;
                        for (Row r : s) {
                            boolean any = false;
                            for (int c = 0; c < r.getLastCellNum(); c++) {
                                Cell cell = r.getCell(c);
                                if (cell != null && !cellText(cell, cell.getCellType()).isEmpty()) { any = true; cols = Math.max(cols, c + 1); }
                            }
                            if (any) rows++;
                        }
                        out.add(new SheetInfo(wb.getSheetName(i), rows, cols, true));
                    }
                }
                return out;
            }
            try (OPCPackage pkg = OPCPackage.open(file.toFile(), PackageAccess.READ)) {
                XSSFReader reader = kind == Kind.XLSB ? new XSSFBReader(pkg) : new XSSFReader(pkg);
                XSSFReader.SheetIterator it = (XSSFReader.SheetIterator) reader.getSheetsData();
                while (it.hasNext()) {
                    try (InputStream is = it.next()) {
                        // .xlsb: la dimensión va en un registro binario que POI no expone; se muestra sin contar.
                        out.add(kind == Kind.XLSB ? new SheetInfo(it.getSheetName(), -1, -1, false) : dimensionOf(it.getSheetName(), is));
                    }
                }
            }
            return out;
        } catch (IOException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("No se pudo abrir el libro: " + e.getMessage(), e);
        }
    }

    private static SheetInfo dimensionOf(String name, InputStream is) {
        long[] rows = {-1};
        int[] cols = {-1};
        try {
            XMLReader xml = XMLHelper.newXMLReader();
            xml.setContentHandler(new org.xml.sax.helpers.DefaultHandler() {
                @Override public void startElement(String uri, String local, String q, org.xml.sax.Attributes a) {
                    if ("dimension".equals(local)) {
                        String ref = a.getValue("ref");
                        if (ref != null) {
                            String[] p = ref.split(":");
                            CellReference from = new CellReference(p[0]);
                            CellReference to = new CellReference(p[p.length - 1]);
                            rows[0] = ref.contains(":") ? to.getRow() - from.getRow() + 1 : 1;
                            cols[0] = ref.contains(":") ? to.getCol() - from.getCol() + 1 : 1;
                        }
                        throw new Stop();
                    }
                    if ("sheetData".equals(local)) throw new Stop();   // sin dimensión declarada
                }
            });
            xml.parse(new InputSource(is));
        } catch (Stop ignored) {
            // ya tiene lo que buscaba
        } catch (Exception ignored) {
            // dimensión ilegible: se muestra sin filas
        }
        return new SheetInfo(name, rows[0], cols[0], false);
    }

    /**
     * Lee las filas de una hoja en orden, una a una. {@code sheet} nulo o vacío = primera hoja. Devuelve el nombre de la
     * hoja leída. Las filas completamente vacías no se entregan.
     */
    public static String read(Path file, Kind kind, String sheet, RowSink sink) throws IOException {
        try {
            return kind == Kind.XLS ? readXls(file, sheet, sink) : kind == Kind.XLSB ? readXlsb(file, sheet, sink) : readXlsx(file, sheet, sink);
        } catch (Stop stop) {
            return null;
        } catch (UncheckedIOException e) {
            throw e.getCause();
        } catch (IOException | IllegalArgumentException e) {
            throw e;
        } catch (Exception e) {
            throw new IOException("No se pudo leer el libro: " + e.getMessage(), e);
        }
    }

    /* ----------------------------- .xlsx / .xlsm (SAX) ----------------------------- */

    private static String readXlsx(Path file, String sheet, RowSink sink) throws Exception {
        try (OPCPackage pkg = OPCPackage.open(file.toFile(), PackageAccess.READ)) {
            XSSFReader reader = new XSSFReader(pkg);
            ReadOnlySharedStringsTable strings = new ReadOnlySharedStringsTable(pkg);
            StylesTable styles = reader.getStylesTable();
            XSSFReader.SheetIterator it = (XSSFReader.SheetIterator) reader.getSheetsData();
            List<String> seen = new ArrayList<>();
            boolean first = sheet == null || sheet.isBlank();
            while (it.hasNext()) {
                try (InputStream is = it.next()) {
                    String name = it.getSheetName();
                    seen.add(name);
                    if (!first && !name.equalsIgnoreCase(sheet.strip())) continue;
                    XMLReader xml = XMLHelper.newXMLReader();
                    xml.setContentHandler(new XSSFSheetXMLHandler(styles, null, strings, new Collector(sink), new RawFormatter(), false));
                    try { xml.parse(new InputSource(is)); } catch (Stop ignored) { /* el receptor ya tiene lo que pidió */ }
                    return name;
                }
            }
            throw noSheet(sheet, seen);
        }
    }

    /* ----------------------------- .xlsb (registros binarios, en streaming) ----------------------------- */

    private static String readXlsb(Path file, String sheet, RowSink sink) throws Exception {
        try (OPCPackage pkg = OPCPackage.open(file.toFile(), PackageAccess.READ)) {
            XSSFBReader reader = new XSSFBReader(pkg);
            XSSFBSharedStringsTable strings = new XSSFBSharedStringsTable(pkg);
            XSSFBStylesTable styles = reader.getXSSFBStylesTable();
            XSSFReader.SheetIterator it = (XSSFReader.SheetIterator) reader.getSheetsData();
            List<String> seen = new ArrayList<>();
            boolean first = sheet == null || sheet.isBlank();
            while (it.hasNext()) {
                try (InputStream is = it.next()) {
                    String name = it.getSheetName();
                    seen.add(name);
                    if (!first && !name.equalsIgnoreCase(sheet.strip())) continue;
                    // POI entrega las celdas con error como «ERROR»: no son datos, igual que #N/A en .xlsx.
                    XSSFBSheetHandler h = new XSSFBSheetHandler(is, styles, null, strings, new Collector(sink, true), new RawFormatter(), false);
                    try { h.parse(); } catch (Stop ignored) { /* el receptor ya tiene lo que pidió */ }
                    return name;
                }
            }
            throw noSheet(sheet, seen);
        }
    }

    private static IllegalArgumentException noSheet(String sheet, List<String> names) {
        return new IllegalArgumentException("El libro no tiene la hoja «" + sheet + "». Hojas disponibles: " + String.join(", ", names) + ".");
    }

    /** Convierte los eventos de celda de POI en filas completas (con huecos rellenos de vacío). */
    private static final class Collector implements XSSFSheetXMLHandler.SheetContentsHandler {
        private final RowSink sink;
        private final boolean binary;
        private List<String> cur = new ArrayList<>();
        private int nextCol;

        Collector(RowSink sink) { this(sink, false); }
        Collector(RowSink sink, boolean binary) { this.sink = sink; this.binary = binary; }

        @Override public void startRow(int rowNum) { cur = new ArrayList<>(); nextCol = 0; }

        @Override public void endRow(int rowNum) {
            boolean any = false;
            for (String v : cur) if (!v.isEmpty()) { any = true; break; }
            if (!any) return;
            try {
                if (!sink.row(rowNum + 1, cur)) throw new Stop();
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }

        @Override public void cell(String ref, String value, XSSFComment comment) {
            int col = ref == null ? nextCol : new CellReference(ref).getCol();
            while (cur.size() < col) cur.add("");
            String v = value == null ? "" : value;
            if (v.startsWith("ERROR:#") || (binary && v.equals("ERROR"))) v = "";   // #DIV/0!, #N/A… no son datos
            if (cur.size() == col) cur.add(v); else cur.set(col, v);
            nextCol = col + 1;
        }
    }

    /** Números en crudo y fechas ISO en lugar del formato de visualización de Excel (moneda, %, dd/mm/aa…). */
    private static final class RawFormatter extends DataFormatter {
        @Override
        public String formatRawCellContents(double value, int formatIndex, String formatString) {
            return number(value, DateUtil.isADateFormat(formatIndex, formatString));
        }
    }

    private static final DateTimeFormatter D = DateTimeFormatter.ofPattern("yyyy-MM-dd");
    private static final DateTimeFormatter DT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final DateTimeFormatter T = DateTimeFormatter.ofPattern("HH:mm:ss");

    static String number(double v, boolean date) {
        if (Double.isNaN(v) || Double.isInfinite(v)) return "";
        if (date && DateUtil.isValidExcelDate(v)) {
            LocalDateTime t = DateUtil.getLocalDateTime(v, false, true);
            if (v < 1) return t.format(T);
            return v == Math.floor(v) ? t.format(D) : t.format(DT);
        }
        if (v == Math.rint(v) && Math.abs(v) < 1e15) return Long.toString((long) v);
        return new BigDecimal(Double.toString(v)).stripTrailingZeros().toPlainString();
    }

    /* ----------------------------- .xls (HSSF) ----------------------------- */

    private static String readXls(Path file, String sheetName, RowSink sink) throws Exception {
        try (HSSFWorkbook wb = new HSSFWorkbook(new POIFSFileSystem(file.toFile(), true))) {
            List<String> names = new ArrayList<>();
            for (int i = 0; i < wb.getNumberOfSheets(); i++) names.add(wb.getSheetName(i));
            Sheet sheet;
            if (sheetName == null || sheetName.isBlank()) sheet = wb.getSheetAt(0);
            else {
                sheet = null;
                for (int i = 0; i < names.size(); i++) if (names.get(i).equalsIgnoreCase(sheetName.strip())) sheet = wb.getSheetAt(i);
                if (sheet == null) throw noSheet(sheetName, names);
            }
            for (Row row : sheet) {
                int last = row.getLastCellNum();
                List<String> cells = new ArrayList<>(Math.max(0, last));
                boolean any = false;
                for (int c = 0; c < last; c++) {
                    Cell cell = row.getCell(c);
                    String v = cell == null ? "" : cellText(cell, cell.getCellType());
                    if (!v.isEmpty()) any = true;
                    cells.add(v);
                }
                if (!any) continue;
                if (!sink.row(row.getRowNum() + 1, cells)) break;
            }
            return sheet.getSheetName();
        }
    }

    private static String cellText(Cell cell, CellType type) {
        return switch (type) {
            case NUMERIC -> number(cell.getNumericCellValue(), DateUtil.isCellDateFormatted(cell));
            case STRING -> cell.getStringCellValue();
            case BOOLEAN -> cell.getBooleanCellValue() ? "TRUE" : "FALSE";
            case FORMULA -> cellText(cell, cell.getCachedFormulaResultType());
            default -> "";   // BLANK, ERROR
        };
    }
}
