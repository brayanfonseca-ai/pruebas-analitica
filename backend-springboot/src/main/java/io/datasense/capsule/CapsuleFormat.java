package io.datasense.capsule;

import io.datasense.engine.DataFrame;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.zip.CRC32;
import java.util.zip.Deflater;
import java.util.zip.DeflaterOutputStream;
import java.util.zip.InflaterInputStream;

/**
 * Formato de archivo de las cápsulas ({@code .pcap}, «PROTHEO capsule»): columnar, con diccionario por columna
 * (la misma idea de un QVD) y comprimido.
 *
 * <pre>
 *   "PCAP" (4 bytes) · versión del formato (1 byte = 1) · CRC32 del cuerpo sin comprimir (4 bytes)
 *   cuerpo comprimido con Deflate:
 *     int columnas · int filas
 *     por columna: nombre (UTF-8 con longitud) · tipo (byte: 0 texto, 1 número, 2 fecha)
 *     por columna:
 *       int valores distintos (n) · n valores (UTF-8 con longitud)
 *       byte ancho del índice (1..4) · filas × ancho bytes: 0 = vacío, k = k-ésimo valor del diccionario
 * </pre>
 *
 * Cada valor distinto se guarda una sola vez y cada fila solo lleva un índice del ancho mínimo necesario, así
 * una columna con pocos valores repetidos (ciudad, estado, mes…) ocupa casi nada. Al leer se verifica el CRC: un
 * archivo dañado no se carga.
 */
public final class CapsuleFormat {

    private static final byte[] MAGIC = {'P', 'C', 'A', 'P'};
    private static final byte VERSION = 1;

    private CapsuleFormat() {}

    /** Resultado de escribir: bytes del archivo, su SHA-256 y lo que pesaría como CSV. */
    public record Written(byte[] bytes, String sha256, long rawBytes) {}

    public static Written write(DataFrame df, List<String> types) {
        List<String> cols = df.columns();
        List<List<String>> rows = df.rows();
        int nc = cols.size(), nr = rows.size();
        long raw = 0;
        ByteArrayOutputStream body = new ByteArrayOutputStream(Math.max(1024, nr * nc * 2));
        try (DataOutputStream out = new DataOutputStream(body)) {
            out.writeInt(nc);
            out.writeInt(nr);
            for (int c = 0; c < nc; c++) {
                str(out, cols.get(c));
                out.writeByte(typeCode(c < types.size() ? types.get(c) : "text"));
                raw += cols.get(c).getBytes(StandardCharsets.UTF_8).length + 1;
            }
            for (int c = 0; c < nc; c++) {
                LinkedHashMap<String, Integer> dict = new LinkedHashMap<>();
                int[] idx = new int[nr];
                for (int r = 0; r < nr; r++) {
                    List<String> row = rows.get(r);
                    String v = c < row.size() ? row.get(c) : null;
                    if (v == null || v.isEmpty()) { idx[r] = 0; raw += 1; continue; }
                    raw += v.getBytes(StandardCharsets.UTF_8).length + 1;
                    Integer k = dict.get(v);
                    if (k == null) { k = dict.size() + 1; dict.put(v, k); }
                    idx[r] = k;
                }
                out.writeInt(dict.size());
                for (String v : dict.keySet()) str(out, v);
                int width = width(dict.size());
                out.writeByte(width);
                byte[] buf = new byte[nr * width];
                for (int r = 0, p = 0; r < nr; r++) {
                    int k = idx[r];
                    for (int b = width - 1; b >= 0; b--) buf[p++] = (byte) (k >>> (8 * b));
                }
                out.write(buf);
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        byte[] plain = body.toByteArray();
        CRC32 crc = new CRC32();
        crc.update(plain);
        ByteArrayOutputStream file = new ByteArrayOutputStream(plain.length / 3 + 64);
        try {
            file.write(MAGIC);
            file.write(VERSION);
            long c = crc.getValue();
            file.write(new byte[]{(byte) (c >>> 24), (byte) (c >>> 16), (byte) (c >>> 8), (byte) c});
            Deflater deflater = new Deflater(Deflater.BEST_COMPRESSION);
            try (DeflaterOutputStream z = new DeflaterOutputStream(file, deflater, 64 * 1024)) {
                z.write(plain);
            } finally {
                deflater.end();
            }
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
        byte[] bytes = file.toByteArray();
        return new Written(bytes, sha256(bytes), raw);
    }

    /** Lee el archivo completo. {@code limit} &gt; 0 devuelve solo las primeras filas (vista previa). */
    public static DataFrame read(byte[] bytes, int limit) {
        if (bytes.length < 9 || !Arrays.equals(Arrays.copyOf(bytes, 4), MAGIC))
            throw new IllegalArgumentException("El archivo no es una cápsula de PROTHEO (.pcap).");
        if (bytes[4] != VERSION) throw new IllegalArgumentException("Versión de cápsula no soportada: " + bytes[4]);
        long expected = ((bytes[5] & 0xFFL) << 24) | ((bytes[6] & 0xFFL) << 16) | ((bytes[7] & 0xFFL) << 8) | (bytes[8] & 0xFFL);
        byte[] plain;
        try (InflaterInputStream z = new InflaterInputStream(new ByteArrayInputStream(bytes, 9, bytes.length - 9))) {
            plain = z.readAllBytes();
        } catch (IOException e) {
            throw new IllegalArgumentException("La cápsula está dañada: " + e.getMessage());
        }
        CRC32 crc = new CRC32();
        crc.update(plain);
        if (crc.getValue() != expected) throw new IllegalArgumentException("La cápsula está dañada (la suma de verificación no coincide).");
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(plain))) {
            int nc = in.readInt(), nr = in.readInt();
            int take = limit > 0 ? Math.min(limit, nr) : nr;
            List<String> cols = new ArrayList<>(nc);
            for (int c = 0; c < nc; c++) { cols.add(str(in)); in.readByte(); }
            String[][] cells = new String[take][nc];
            for (int c = 0; c < nc; c++) {
                int n = in.readInt();
                String[] dict = new String[n + 1];
                for (int i = 1; i <= n; i++) dict[i] = str(in);
                int width = in.readUnsignedByte();
                byte[] buf = new byte[nr * width];
                in.readFully(buf);
                for (int r = 0, p = 0; r < take; r++) {
                    int k = 0;
                    for (int b = 0; b < width; b++) k = (k << 8) | (buf[p++] & 0xFF);
                    cells[r][c] = k == 0 ? null : dict[k];
                }
            }
            List<List<String>> rows = new ArrayList<>(take);
            for (String[] r : cells) rows.add(new ArrayList<>(Arrays.asList(r)));
            return new DataFrame(cols, rows);
        } catch (IOException e) {
            throw new IllegalArgumentException("La cápsula está dañada: " + e.getMessage());
        }
    }

    private static int width(int n) { return n < 0xFF ? 1 : n < 0xFFFF ? 2 : n < 0xFFFFFF ? 3 : 4; }

    private static int typeCode(String t) { return "number".equals(t) ? 1 : "date".equals(t) ? 2 : 0; }

    private static void str(DataOutputStream out, String s) throws IOException {
        byte[] b = s.getBytes(StandardCharsets.UTF_8);
        out.writeInt(b.length);
        out.write(b);
    }

    private static String str(DataInputStream in) throws IOException {
        byte[] b = new byte[in.readInt()];
        in.readFully(b);
        return new String(b, StandardCharsets.UTF_8);
    }

    static String sha256(byte[] b) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(b)); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }
}
