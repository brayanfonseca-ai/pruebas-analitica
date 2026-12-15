package io.datasense.engine.direct;

/** Error de una consulta directa, con un tipo para elegir el código HTTP y un mensaje listo para la persona. */
public class DirectException extends RuntimeException {

    public enum Kind {
        /** El workgroup canceló la consulta por superar el límite de bytes escaneados. */
        BYTES_LIMIT(422),
        /** Se agotó el tiempo máximo (la consulta se canceló en Athena). */
        TIMEOUT(504),
        /** La cola de la conexión está llena o Athena limita las consultas simultáneas. */
        BUSY(429),
        /** La consulta no se puede expresar como consulta directa. */
        UNSUPPORTED(400),
        /** Cualquier otro fallo del motor remoto. */
        FAILED(502);

        public final int status;
        Kind(int status) { this.status = status; }
    }

    private final Kind kind;

    public DirectException(Kind kind, String message) { super(message); this.kind = kind; }

    public DirectException(Kind kind, String message, Throwable cause) { super(message, cause); this.kind = kind; }

    public Kind kind() { return kind; }
}
