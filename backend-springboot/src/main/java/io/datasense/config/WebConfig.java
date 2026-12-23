package io.datasense.config;

import io.datasense.auth.AuthInterceptor;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * Sirve el frontend estático ({@code frontend/}: pages, css, js) desde el mismo
 * origen que la API. Así no se necesita CORS. Además protege {@code /api/v1/**} con
 * {@link AuthInterceptor} (sesión + permisos + etapas).
 *
 * <p>Estructura: {@code frontend/pages/*.html} (páginas), {@code frontend/css},
 * {@code frontend/js}. Las páginas referencian assets con {@code ../css/} y
 * {@code ../js/}.</p>
 */
@Configuration
public class WebConfig implements WebMvcConfigurer {

    private final AuthInterceptor authInterceptor;
    /** Carpeta del frontend (local: ../frontend; en Docker: /app/frontend). */
    private final String frontendDir;

    public WebConfig(AuthInterceptor authInterceptor,
                     @org.springframework.beans.factory.annotation.Value("${datasense.frontend-dir:../frontend}") String frontendDir) {
        this.authInterceptor = authInterceptor;
        this.frontendDir = frontendDir;
    }

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        // La documentación OpenAPI (UI y JSON) es pública: no contiene datos y cada "Try it out" lleva su Bearer.
        registry.addInterceptor(authInterceptor).addPathPatterns("/api/v1/**")
                .excludePathPatterns("/swagger-ui.html", "/swagger-ui/**", "/v3/api-docs", "/v3/api-docs/**");
    }

    @Override
    public void addResourceHandlers(ResourceHandlerRegistry registry) {
        // Cache-Control: no-cache (no «no-store»): el navegador guarda el archivo pero pregunta en cada uso si cambió y,
        // si no, recibe un 304 sin cuerpo (Last-Modified). Sigue viendo siempre la última versión del frontend, sin
        // volver a bajar ~1 MB en cada página.
        registry.addResourceHandler("/**")
                .addResourceLocations("file:" + (frontendDir.endsWith("/") ? frontendDir : frontendDir + "/"))
                .setCacheControl(org.springframework.http.CacheControl.noCache())
                .resourceChain(false);
    }
}
