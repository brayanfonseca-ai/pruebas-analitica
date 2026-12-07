package io.datasense.ai;

import java.util.Locale;

/**
 * Traduce los errores del SDK de AWS (motor de IA en Bedrock, conexiones Athena y S3) a un mensaje corto en español
 * para la persona, en lugar de volcar la excepción ({@code AwsCredentialsProviderChain(...)}, trazas del SDK…).
 * El detalle técnico va al registro del servidor, nunca a la pantalla.
 */
public final class AwsCredentialErrors {

    /** Tipo de fallo, del más específico al más general. */
    public enum Kind { MISSING, EXPIRED, INVALID, DENIED, THROTTLED, NETWORK, MODEL, OTHER }

    /** Mensaje para el motor de IA cuando no hay credenciales (lo usan también /ai/status y la documentación). */
    public static final String IA_SIN_CREDENCIALES =
            "Faltan los tokens de acceso del motor de IA (credenciales de AWS). Pide al administrador que los configure "
                    + "en el archivo .env o con «aws sso login», y reinicia PROTHEO.";

    /** Mensaje para conexiones Athena/S3 sin credenciales. */
    public static final String CONEXION_SIN_CREDENCIALES =
            "Faltan los tokens de acceso de AWS para esta conexión. Configúralos en el archivo .env (o con «aws sso login») "
                    + "o edita la conexión y usa la autenticación IAM con sus propias claves.";

    private AwsCredentialErrors() {}

    /** true si la excepción (o alguna causa) indica que el SDK no pudo cargar credenciales. */
    public static boolean isMissing(Throwable t) { return classify(t) == Kind.MISSING; }

    /** Clasifica la excepción mirando su mensaje y el de sus causas (hasta 10 niveles). */
    public static Kind classify(Throwable t) {
        StringBuilder all = new StringBuilder();
        int depth = 0;
        for (Throwable c = t; c != null && depth++ < 10; c = c.getCause()) {
            all.append(' ').append(c.getClass().getSimpleName()).append(' ').append(c.getMessage() == null ? "" : c.getMessage());
        }
        String m = all.toString().toLowerCase(Locale.ROOT);
        if (m.contains("unable to load credentials") || m.contains("unable to load aws credentials")
                || m.contains("awscredentialsproviderchain") || m.contains("contained no credentials for profile")
                || m.contains("profile file contained no credentials")) return Kind.MISSING;
        if (m.contains("expiredtoken") || m.contains("token has expired") || m.contains("token is expired")
                || m.contains("security token included in the request is expired") || m.contains("sso session")
                || m.contains("refresh the token") || m.contains("expired")) return Kind.EXPIRED;
        if (m.contains("unrecognizedclient") || m.contains("invalidclienttokenid") || m.contains("signaturedoesnotmatch")
                || m.contains("security token included in the request is invalid") || m.contains("invalidaccesskeyid")) return Kind.INVALID;
        if (m.contains("accessdenied") || m.contains("not authorized") || m.contains("don't have access")
                || m.contains("do not have access") || m.contains("forbidden")) return Kind.DENIED;
        if (m.contains("throttl") || m.contains("too many requests") || m.contains("rate exceeded")
                || m.contains("servicequotaexceeded")) return Kind.THROTTLED;
        if (m.contains("unknownhost") || m.contains("unable to execute http request") || m.contains("connect timed out")
                || m.contains("connection refused") || m.contains("read timed out") || m.contains("network")) return Kind.NETWORK;
        if (m.contains("model") && (m.contains("validationexception") || m.contains("resourcenotfound") || m.contains("not supported")))
            return Kind.MODEL;
        return Kind.OTHER;
    }

    /** Mensaje para la persona cuando falla el motor de IA. */
    public static String forAi(Throwable t) {
        return switch (classify(t)) {
            case MISSING -> IA_SIN_CREDENCIALES;
            case EXPIRED -> "Los tokens de acceso del motor de IA vencieron. Renueva la sesión («aws sso login») o actualiza las claves en .env.";
            case INVALID -> "Los tokens de acceso del motor de IA no son válidos. Revisa las claves de AWS configuradas en .env.";
            case DENIED -> "Los tokens del motor de IA no tienen permiso para usar el modelo. Revisa que el usuario de AWS tenga acceso a Amazon Bedrock.";
            case THROTTLED -> "El motor de IA está saturado en este momento. Intenta de nuevo en unos segundos.";
            case NETWORK -> "No hay conexión con el motor de IA. Revisa la red de este equipo e intenta de nuevo.";
            case MODEL -> "El modelo de IA configurado no está disponible en esta región de AWS.";
            case OTHER -> "El motor de IA no está disponible en este momento. Intenta de nuevo más tarde.";
        };
    }

    /** Mensaje para la persona cuando falla una conexión Athena/S3; null si no es un problema de acceso a AWS. */
    public static String forConnection(Throwable t) {
        return switch (classify(t)) {
            case MISSING -> CONEXION_SIN_CREDENCIALES;
            case EXPIRED -> "Los tokens de acceso de AWS de esta conexión vencieron. Renueva la sesión («aws sso login») o actualiza las claves.";
            case INVALID -> "Los tokens de acceso de AWS de esta conexión no son válidos. Revisa las claves configuradas.";
            case DENIED -> {
                String action = deniedAction(t);
                yield "El usuario de AWS de esta conexión no tiene permiso" + (action == null ? " sobre ese recurso (base, tabla o bucket)" : " «" + action + "»")
                        + ". Pide al administrador de AWS que le agregue los permisos de Athena, Glue y S3.";
            }
            default -> null;
        };
    }

    /** «athena:ListDatabases» a partir de «…not authorized to perform: athena:ListDatabases on…». */
    static String deniedAction(Throwable t) {
        for (Throwable c = t; c != null; c = c.getCause()) {
            java.util.regex.Matcher m = java.util.regex.Pattern.compile("perform:\\s*([a-z0-9-]+:[A-Za-z0-9*]+)").matcher(String.valueOf(c.getMessage()));
            if (m.find()) return m.group(1);
        }
        return null;
    }
}
