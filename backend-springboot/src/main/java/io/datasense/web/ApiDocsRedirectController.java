package io.datasense.web;

import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.GetMapping;

/** Atajos fáciles de recordar para la documentación de la API (Swagger UI en /swagger-ui.html). */
@Controller
public class ApiDocsRedirectController {

    @GetMapping({"/swagger", "/swagger/", "/swagger-ui", "/api-docs", "/docs"})
    public String swagger() {
        return "redirect:/swagger-ui.html";
    }
}
