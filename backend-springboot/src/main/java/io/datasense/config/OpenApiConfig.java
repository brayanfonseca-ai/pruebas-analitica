package io.datasense.config;

import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import io.swagger.v3.oas.models.servers.Server;
import io.swagger.v3.oas.models.tags.Tag;
import org.springdoc.core.customizers.GlobalOpenApiCustomizer;
import org.springdoc.core.customizers.GlobalOperationCustomizer;
import org.springdoc.core.models.GroupedOpenApi;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.util.ClassUtils;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Documentación OpenAPI de PROTHEO (Swagger UI en {@code /swagger-ui.html}, JSON en {@code /v3/api-docs}).
 * Se configura aquí, sin anotar cada controlador: las etiquetas salen del nombre de la clase y los grupos
 * del prefijo de la ruta. La UI y el JSON son públicos (no contienen datos); cada llamada de la API sigue
 * exigiendo el Bearer en {@code AuthInterceptor}, que solo protege {@code /api/v1/**}.
 */
@Configuration
public class OpenApiConfig {

    private static final String SCHEME = "bearerAuth";

    /** Clase del controlador → [nombre legible, descripción]. */
    private static final Map<String, String[]> TAGS = new LinkedHashMap<>();
    static {
        TAGS.put("AuthController", new String[]{"Autenticación", "Inicio y cierre de sesión, perfil y contraseña."});
        TAGS.put("UserController", new String[]{"Usuarios", "Administración de usuarios y sus roles."});
        TAGS.put("RolePermissionController", new String[]{"Roles y permisos", "Permisos que concede cada rol."});
        TAGS.put("GroupController", new String[]{"Grupos de usuarios", "Grupos de usuarios y sus miembros."});
        TAGS.put("AppController", new String[]{"Aplicaciones", "Crear, listar y borrar apps."});
        TAGS.put("AppSpaceController", new String[]{"Publicación y espacios de la app",
                "Mover una app de espacio, cambiar su etapa, publicarla, ver sus publicaciones y duplicarla."});
        TAGS.put("SheetController", new String[]{"Hojas", "Hojas de análisis y sus visualizaciones."});
        TAGS.put("CommentController", new String[]{"Comentarios", "Comentarios sobre las apps."});
        TAGS.put("NotesController", new String[]{"Notas", "Notas de una app."});
        TAGS.put("NotebookController", new String[]{"Cuadernos", "Cuadernos de análisis de una app."});
        TAGS.put("DataController", new String[]{"Datos y tablas", "Tablas cargadas, vista previa y carga de archivos."});
        TAGS.put("ScriptController", new String[]{"Script de carga", "Script de carga y transformación de datos."});
        TAGS.put("QueryController", new String[]{"Consultas", "Consultas y agregaciones sobre el modelo de datos."});
        TAGS.put("ModelController", new String[]{"Modelo de datos", "Asociaciones entre tablas y campos."});
        TAGS.put("LogicalModelController", new String[]{"Modelo lógico", "Dimensiones, medidas y jerarquías."});
        TAGS.put("MasterController", new String[]{"Maestros", "Dimensiones y medidas maestras."});
        TAGS.put("FieldOverrideController", new String[]{"Ajustes de campos", "Cambios de tipo y formato por campo."});
        TAGS.put("ConnectionController", new String[]{"Conexiones de la app", "Conexiones de datos usadas por una app."});
        TAGS.put("GlobalConnectionController", new String[]{"Conexiones globales", "Catálogo de conexiones de datos (S3, Athena, JDBC, HTTP)."});
        TAGS.put("SpaceController", new String[]{"Espacios", "Espacios compartidos, sus miembros y roles."});
        TAGS.put("CollectionController", new String[]{"Colecciones", "Colecciones de apps."});
        TAGS.put("CapsuleController", new String[]{"Cápsulas", "Cápsulas de datos reutilizables."});
        TAGS.put("AppCapsuleController", new String[]{"Cápsulas de la app", "Cápsulas asociadas a una app."});
        TAGS.put("MlController", new String[]{"Machine Learning", "Modelos y gráficos de ML de una app."});
        TAGS.put("ExperimentController", new String[]{"Experimentos ML", "Experimentos de aprendizaje automático."});
        TAGS.put("AgentController", new String[]{"Agentes", "Agentes de IA."});
        TAGS.put("AiController", new String[]{"Asistente de IA", "Asistente de IA."});
        TAGS.put("AskController", new String[]{"Preguntas en lenguaje natural", "Preguntas a los datos en lenguaje natural."});
        TAGS.put("InsightController", new String[]{"Insights", "Hallazgos automáticos sobre los datos."});
        TAGS.put("KnowledgeController", new String[]{"Conocimiento", "Base de conocimiento para los agentes."});
        TAGS.put("AutomationController", new String[]{"Automatización y alertas", "Automatizaciones, flujos y alertas de una app."});
        TAGS.put("FlowController", new String[]{"Webhooks de flujos", "Disparadores públicos de flujos (autenticados por token en la URL)."});
        TAGS.put("NotificationController", new String[]{"Notificaciones", "Notificaciones del usuario."});
        TAGS.put("UsageController", new String[]{"Uso", "Métricas de uso de la plataforma."});
        TAGS.put("EmbedController", new String[]{"Embebidos", "Tableros embebidos y sus tokens (dse_…)."});
    }

    @Bean
    public OpenAPI protheoOpenApi() {
        String version = OpenApiConfig.class.getPackage().getImplementationVersion();
        return new OpenAPI()
                .info(new Info()
                        .title("PROTHEO API")
                        .version(version != null ? version : "1.0.0")
                        .description("""
                                API REST de PROTHEO (`/api/v1/**`).

                                **Cómo autenticarte**
                                1. Ejecuta `POST /api/v1/auth/login` con tu usuario y contraseña (grupo *Autenticación y usuarios*).
                                2. Copia el `token` de la respuesta.
                                3. Pulsa el botón **Authorize** (arriba a la derecha) y pega el token. Swagger enviará \
                                `Authorization: Bearer <token>` en cada *Try it out*.

                                Cada ruta exige un permiso según el rol del usuario; sin sesión válida responde 401 y sin permiso 403. \
                                Los tokens que empiezan por `dse_` son de embebidos (solo lectura de un tablero)."""))
                .servers(List.of(new Server().url("/").description("Servidor actual")))
                .components(new Components().addSecuritySchemes(SCHEME,
                        new SecurityScheme().type(SecurityScheme.Type.HTTP).scheme("bearer")
                                .description("Token devuelto por POST /api/v1/auth/login")))
                .addSecurityItem(new SecurityRequirement().addList(SCHEME));
    }

    /** Pone a cada operación (en todos los grupos) la etiqueta en español de su controlador. */
    @Bean
    public GlobalOperationCustomizer spanishTags() {
        return (operation, handlerMethod) -> {
            String[] t = TAGS.get(ClassUtils.getUserClass(handlerMethod.getBeanType()).getSimpleName());
            if (t != null) operation.setTags(List.of(t[0]));
            return operation;
        };
    }

    /**
     * Declara las etiquetas con su descripción (en el orden de {@link #TAGS}) y quita el candado de las rutas
     * públicas de {@code AuthInterceptor}: el login y los webhooks de flujos (autenticados por su token flw_…).
     */
    @Bean
    public GlobalOpenApiCustomizer tagsAndPublicRoutes() {
        return api -> {
            if (api.getPaths() == null) return;
            List<String> used = api.getPaths().values().stream()
                    .flatMap(p -> p.readOperations().stream())
                    .filter(o -> o.getTags() != null)
                    .flatMap(o -> o.getTags().stream()).distinct().toList();
            List<Tag> tags = new ArrayList<>();
            TAGS.values().stream().filter(t -> used.contains(t[0]))
                    .forEach(t -> tags.add(new Tag().name(t[0]).description(t[1])));
            used.stream().filter(u -> tags.stream().noneMatch(t -> t.getName().equals(u)))
                    .forEach(u -> tags.add(new Tag().name(u)));
            api.setTags(tags);
            api.getPaths().forEach((path, item) -> {
                if (path.equals("/api/v1/auth/login") && item.getPost() != null) item.getPost().setSecurity(List.of());
                if (path.startsWith("/api/v1/hooks/flows/")) item.readOperations().forEach(o -> o.setSecurity(List.of()));
            });
        };
    }

    // Grupos por área. Se filtran por la clase del controlador porque varios controladores comparten el
    // prefijo /api/v1/apps/{appId}; un controlador nuevo sin grupo aparece al menos en «Todas».

    @Bean
    public GroupedOpenApi grupoTodas() {
        return GroupedOpenApi.builder().group("00-todas").displayName("Todas").pathsToMatch("/api/**").build();
    }

    @Bean
    public GroupedOpenApi grupoAuth() {
        return group("01-auth", "Autenticación y usuarios", "AuthController", "UserController", "RolePermissionController",
                "GroupController");
    }

    @Bean
    public GroupedOpenApi grupoApps() {
        return group("02-apps", "Aplicaciones y hojas", "AppController", "AppSpaceController", "SheetController", "CommentController",
                "NotesController", "NotebookController", "NotificationController");
    }

    @Bean
    public GroupedOpenApi grupoDatos() {
        return group("03-datos", "Datos y script", "DataController", "ScriptController", "QueryController",
                "ModelController", "LogicalModelController", "MasterController", "FieldOverrideController");
    }

    @Bean
    public GroupedOpenApi grupoConexiones() {
        return group("04-conexiones", "Conexiones y big data", "ConnectionController", "GlobalConnectionController");
    }

    @Bean
    public GroupedOpenApi grupoEspacios() {
        return group("05-espacios", "Espacios y colecciones", "SpaceController", "CollectionController");
    }

    @Bean
    public GroupedOpenApi grupoCapsulas() {
        return group("06-capsulas", "Cápsulas", "CapsuleController", "AppCapsuleController");
    }

    @Bean
    public GroupedOpenApi grupoMl() {
        return group("07-ml", "Machine Learning", "MlController", "ExperimentController");
    }

    @Bean
    public GroupedOpenApi grupoIa() {
        return group("08-ia", "Agentes e IA", "AgentController", "AiController", "AskController",
                "InsightController", "KnowledgeController");
    }

    @Bean
    public GroupedOpenApi grupoAutomatizacion() {
        return group("09-automatizacion", "Automatización y alertas", "AutomationController", "FlowController");
    }

    @Bean
    public GroupedOpenApi grupoUso() {
        return group("10-uso", "Uso", "UsageController");
    }

    @Bean
    public GroupedOpenApi grupoEmbebidos() {
        return group("11-embebidos", "Embebidos", "EmbedController");
    }

    /** Grupo con los controladores indicados (nombre simple de la clase). */
    private static GroupedOpenApi group(String id, String name, String... controllers) {
        Set<String> classes = Set.of(controllers);
        return GroupedOpenApi.builder().group(id).displayName(name)
                .pathsToMatch("/api/**")
                .addOpenApiMethodFilter(m -> classes.contains(ClassUtils.getUserClass(m.getDeclaringClass()).getSimpleName()))
                .build();
    }
}

