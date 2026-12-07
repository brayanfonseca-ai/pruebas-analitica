package io.datasense.ai;

/**
 * Detecta el error de "no hay credenciales de AWS" del SDK y lo traduce a un mensaje corto en español,
 * en lugar de volcar la cadena completa de proveedores ({@code AwsCredentialsProviderChain(...)}).
 */
public final class AwsCredentialErrors {

    /** Mensaje para el motor de IA (Bedrock). */
    public static final String IA_SIN_CREDENCIALES =
            "El motor de IA no tiene credenciales de AWS. Configura un perfil (aws configure sso o aws configure) "
                    + "en este equipo o define AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY en .env y reinicia el contenedor.";

    /** Mensaje para conexiones Athena/S3. */
    public static final String CONEXION_SIN_CREDENCIALES =
            "La conexión no encontró credenciales de AWS. Configura un perfil de AWS en este equipo "
                    + "(aws configure sso o aws configure), define AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY en .env y reinicia el contenedor, "
                    + "o usa el tipo de autenticación IAM con las claves en la propia conexión.";

    private AwsCredentialErrors() {}

    /** true si la excepción (o alguna causa) indica que el SDK no pudo cargar credenciales. */
    public static boolean isMissing(Throwable t) {
        int depth = 0;
        while (t != null && depth++ < 10) {
            String m = t.getMessage();
            if (m != null && (m.contains("Unable to load credentials")
                    || m.contains("Unable to load AWS credentials")
                    || m.contains("AwsCredentialsProviderChain")
                    || m.contains("contained no credentials for profile"))) {
                return true;
            }
            t = t.getCause();
        }
        return false;
    }
}
