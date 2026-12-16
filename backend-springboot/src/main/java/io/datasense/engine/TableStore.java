package io.datasense.engine;

import org.apache.commons.csv.CSVFormat;
import org.apache.commons.csv.CSVParser;
import org.apache.commons.csv.CSVPrinter;
import org.apache.commons.csv.CSVRecord;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.Reader;
import java.io.UncheckedIOException;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/**
 * Almacén de datos de tablas en disco (CSV por tabla), equivalente a
 * persistence/tablestore.py. Ruta: {dataDir}/{appId}/{tableId}.csv
 */
@Component
public class TableStore {

    private final Path dataDir;

    public TableStore(@Value("${datasense.data-dir}") String dataDir) {
        this.dataDir = Path.of(dataDir, "tables");
    }

    /** Carpeta de datos de una app. */
    public Path appDir(String appId) { return dataDir.resolve(appId); }

    /** CSV de la tabla (la versión que leen consultas, hojas y Modelado; si está preparada, es la preparada). */
    public Path csvPath(String appId, String tableId) { return pathFor(appId, tableId); }

    /** Dato crudo conservado por Preparar datos ({@code {tableId}.raw}, un CSV): permite deshacer y reaplicar los pasos. */
    public Path rawPath(String appId, String tableId) { return dataDir.resolve(appId).resolve(tableId + ".raw"); }

    /** Descarta la copia en caché de la tabla (tras reescribir su CSV por fuera de {@link #save}). */
    public void invalidate(String appId, String tableId) { forget(pathFor(appId, tableId)); }

    private Path pathFor(String appId, String tableId) {
        return dataDir.resolve(appId).resolve(tableId + ".csv");
    }

    /** Guarda el dato de origen de la tabla ({@code .raw}), del que parte su bloque del script. */
    public void saveRaw(String appId, String tableId, DataFrame df) { write(rawPath(appId, tableId), df); }

    public void save(String appId, String tableId, DataFrame df) {
        Path p = pathFor(appId, tableId);
        forget(p);
        write(p, df);
    }

    private static void write(Path p, DataFrame df) {
        try {
            Files.createDirectories(p.getParent());
            try (Writer w = Files.newBufferedWriter(p, StandardCharsets.UTF_8);
                 CSVPrinter printer = new CSVPrinter(w, CSVFormat.DEFAULT.builder()
                         .setHeader(df.columns().toArray(new String[0])).build())) {
                for (List<String> row : df.rows()) printer.printRecord(row);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** Tabla en caché: el DataFrame y la huella (fecha de modificación y tamaño) del CSV de la que salió. */
    private record Cached(DataFrame df, long modified, long size, long cells) {}

    /** Tope de celdas (filas × columnas) que la caché de lectura retiene; las tablas más grandes no se cachean. */
    private static final long CACHE_MAX_CELLS = 6_000_000L;

    private final java.util.LinkedHashMap<Path, Cached> cache = new java.util.LinkedHashMap<>(16, 0.75f, true);
    private long cachedCells;

    /**
     * Lectura de SOLO LECTURA con caché: consultas, valores de campo y validación de expresiones llaman muchas veces
     * seguidas y releer + volver a analizar el CSV en cada petición era el coste dominante. La caché se invalida sola si
     * el archivo cambia (fecha/tamaño) o se guarda/borra la tabla. El DataFrame devuelto NO debe modificarse.
     */
    public DataFrame loadShared(String appId, String tableId) {
        Path p = pathFor(appId, tableId);
        long modified, size;
        try { modified = Files.getLastModifiedTime(p).toMillis(); size = Files.size(p); }
        catch (IOException e) { throw new UncheckedIOException(e); }
        synchronized (cache) {
            Cached c = cache.get(p);
            if (c != null && c.modified() == modified && c.size() == size) return c.df();
        }
        DataFrame df = load(appId, tableId);
        df.sig(p + "|" + size + "|" + modified);
        long cells = (long) df.rowCount() * Math.max(1, df.columns().size());
        if (cells <= CACHE_MAX_CELLS) synchronized (cache) {
            Cached old = cache.put(p, new Cached(df, modified, size, cells));
            if (old != null) cachedCells -= old.cells();
            cachedCells += cells;
            var it = cache.entrySet().iterator();
            while (cachedCells > CACHE_MAX_CELLS && it.hasNext()) {
                var e = it.next();
                if (e.getKey().equals(p)) continue;
                cachedCells -= e.getValue().cells();
                it.remove();
            }
        }
        return df;
    }

    private void forget(Path p) {
        DataModel.invalidate(p.toString());
        DataFrame.invalidateTypes(p.toString());
        Profiler.invalidate(p.toString());
        synchronized (cache) {
            Cached old = cache.remove(p);
            if (old != null) cachedCells -= old.cells();
        }
    }

    public DataFrame load(String appId, String tableId) {
        Path p = pathFor(appId, tableId);
        try (Reader r = Files.newBufferedReader(p, StandardCharsets.UTF_8);
             CSVParser parser = CSVParser.parse(r, CSVFormat.DEFAULT.builder()
                     .setHeader().setSkipHeaderRecord(true).build())) {
            List<String> headers = new ArrayList<>(parser.getHeaderNames());
            List<List<String>> rows = new ArrayList<>();
            for (CSVRecord rec : parser) {
                List<String> row = new ArrayList<>(headers.size());
                for (int i = 0; i < headers.size(); i++) row.add(i < rec.size() ? rec.get(i) : null);
                rows.add(row);
            }
            return new DataFrame(headers, rows);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** Borra el CSV de una tabla (si existe) y, si es una tabla grande, sus segmentos Parquet. */
    public void delete(String appId, String tableId) {
        forget(pathFor(appId, tableId));
        try { Files.deleteIfExists(pathFor(appId, tableId)); } catch (IOException ignored) {}
        try { Files.deleteIfExists(rawPath(appId, tableId)); } catch (IOException ignored) {}
        try { Files.deleteIfExists(dataDir.resolve(appId).resolve(tableId + ".view")); } catch (IOException ignored) {}
        BigTables.deleteDir(dataDir.resolve(appId).resolve(tableId + ".big"));
        BigTables.deleteDir(dataDir.resolve(appId).resolve(tableId + ".direct"));
    }

    /** Carpeta de respaldos de datos retirados: {@code {data-dir}/backups}. */
    public Path backupRoot() { return dataDir.getParent().resolve("backups"); }

    /**
     * Mueve (no copia) a {@code dest} los archivos de datos de una tabla: CSV, segmentos Parquet ({@code .big}) y consulta
     * directa ({@code .direct}). Comprueba que cada uno quedó en el destino. Devuelve los nombres movidos. Si algo falla
     * lanza IOException y lo ya movido sigue en {@code dest} (recuperable a mano).
     */
    public List<String> moveToBackup(String appId, String tableId, Path dest) throws IOException {
        Files.createDirectories(dest);
        List<String> moved = new ArrayList<>();
        Path dir = dataDir.resolve(appId);
        forget(pathFor(appId, tableId));
        for (String suffix : new String[] {".csv", ".raw", ".big", ".direct"}) {
            Path src = dir.resolve(tableId + suffix);
            if (!Files.exists(src)) continue;
            Path to = dest.resolve(tableId + suffix);
            try { Files.move(src, to, java.nio.file.StandardCopyOption.ATOMIC_MOVE); }
            catch (java.nio.file.AtomicMoveNotSupportedException e) { Files.move(src, to); }
            if (!Files.exists(to) || Files.exists(src)) throw new IOException("No se pudo mover " + src.getFileName() + " al respaldo.");
            moved.add(to.getFileName().toString());
        }
        return moved;
    }

    public void deleteApp(String appId) {
        Path dir = dataDir.resolve(appId);
        if (!Files.exists(dir)) return;
        DataModel.invalidate(dir.toString());
        DataFrame.invalidateTypes(dir.toString());
        Profiler.invalidate(dir.toString());
        synchronized (cache) { cache.keySet().removeIf(k -> k.startsWith(dir)); cachedCells = cache.values().stream().mapToLong(Cached::cells).sum(); }
        try (var walk = Files.walk(dir)) {
            walk.sorted((a, b) -> b.getNameCount() - a.getNameCount())
                .forEach(path -> { try { Files.deleteIfExists(path); } catch (IOException ignored) {} });
        } catch (IOException ignored) {}
    }
}
