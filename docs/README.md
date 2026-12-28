# ZENTRA — Documentación

Plataforma de analítica de datos **estilo Qlik Sense**, local y autocontenida: cargas datos (Excel/CSV o conexiones reales), construyes un modelo, diseñas hojas/dashboards, generas informes PDF y conversas con un asistente de IA que lee tus datos reales (Amazon Bedrock · Nova Micro). Incluye un servidor **MCP** para que agentes externos operen la plataforma.

> Esta documentación describe **qué es cada módulo, cómo funciona por dentro (desarrollo), cómo se ve (visual) y cómo se usa (usuario)**.

---

## Mapa de la documentación

| Documento | Para qué |
|---|---|
| [`arquitectura.md`](./arquitectura.md) | Visión técnica global: stack, capas, cómo corre, flujo de datos. |
| [`glosario.md`](./glosario.md) | Términos del dominio (app, hoja, dimensión, medida, modelo lógico…). |
| [`diagramas.md`](./diagramas.md) | Diagramas de flujo (carga de datos, consulta asociativa, IA, informes, MCP). |
| [`api-referencia.md`](./api-referencia.md) | Catálogo de endpoints REST del backend. |
| [`guia-usuario/`](./guia-usuario/README.md) | **Guía de usuario** para personas que nunca usaron BI: entrar, espacios, cargar datos, hojas, publicar, colecciones, FAQ. |
| [`despliegue-produccion.md`](./despliegue-produccion.md) | Despliegue en AWS EC2: publicar una versión, respaldo previo, retroceder, memoria y disco para big data. |
| [`base-de-datos.md`](./base-de-datos.md) | PostgreSQL + Prisma: esquema, migraciones, usuarios, importación desde SQLite, respaldos. |
| **Módulos** | |
| [`modulos/00-login-hub.md`](./modulos/00-login-hub.md) | Login, Inicio, Catálogo, Crear. |
| [`modulos/21-cuaderno-analisis.md`](./modulos/21-cuaderno-analisis.md) | Cuaderno de análisis (SQL, perfil, Pareto/ABC, correlación, atípicos, notas) y Analizar como galería de cuadernos. |
| [`modulos/20-identidad-visual.md`](./modulos/20-identidad-visual.md) | Identidad propia: menú lateral de la app y tabla de nombres nuevos (antes → ahora). |
| [`modulos/01-editor-carga.md`](./modulos/01-editor-carga.md) | Carga de datos (antes «Script de datos» y «Editor de carga de datos»): pestañas por sección, hojas de Excel, conexiones. |
| [`modulos/02-gestor-datos.md`](./modulos/02-gestor-datos.md) | Gestor de datos: preparación visual (renombrar/tipo/ocultar). |
| [`modulos/03-modelo-datos.md`](./modulos/03-modelo-datos.md) | Visor del modelo de datos (tablas y asociaciones). |
| [`modulos/04-hoja-analizar.md`](./modulos/04-hoja-analizar.md) | Hoja: análisis, selecciones asociativas, gráficos. |
| [`modulos/05-editor-hoja.md`](./modulos/05-editor-hoja.md) | Editor de hoja: construcción de dashboards. |
| [`modulos/06-modelo-logico.md`](./modulos/06-modelo-logico.md) | Modelo lógico (Business Logic de Qlik). |
| [`modulos/07-conexiones.md`](./modulos/07-conexiones.md) | Conexiones de datos reales (S3, Athena, JDBC…). |
| [`modulos/08-informes.md`](./modulos/08-informes.md) | Generador de informes PDF: historia de datos con modo presentación, plantillas, desde una hoja y asistente. |
| [`modulos/09-asistente-ia.md`](./modulos/09-asistente-ia.md) | Asistente "estrellita" (Bedrock Nova Micro). |
| [`modulos/10-mcp.md`](./modulos/10-mcp.md) | Servidor MCP (TypeScript). |
| [`modulos/11-laboratorio-ml.md`](./modulos/11-laboratorio-ml.md) | Experimentos de ML: 24 algoritmos, historial, comparación y AutoML. |
| [`modulos/12-configuracion-seguridad.md`](./modulos/12-configuracion-seguridad.md) | Configuración: usuarios, roles, permisos, etapas (Personal/Desarrollo/Producción) y publicación de hojas. |
| [`modulos/13-notas-agente.md`](./modulos/13-notas-agente.md) | Notas para agente: diccionario de datos (qué es cada columna, con qué se cruza) que leen la IA y el MCP. |
| [`modulos/14-embedding.md`](./modulos/14-embedding.md) | Embedding: incrustar hojas publicadas en otras webs con ID + token (iframe, SDK, API). |
| [`modulos/23-capsulas.md`](./modulos/23-capsulas.md) | Cápsulas: tablas extraídas y preparadas una vez, comprimidas (.pcap) y versionadas, que cualquier app reutiliza; compartir, linaje y automatizaciones. |
| [`modulos/24-espacios-y-publicacion.md`](./modulos/24-espacios-y-publicacion.md) | Espacios (personal, compartido, gestionado), roles, grupos, publicar a producción, duplicar, colecciones y migración de las etapas. |
| [`modulos/22-agentes-conocimiento.md`](./modulos/22-agentes-conocimiento.md) | Agentes de IA (estudio por nodos, herramientas de solo lectura, traza) y base de conocimiento personal opcional (red neuronal, búsqueda). |

---

## Cómo correr (resumen)

**Todo con Docker (recomendado):** PostgreSQL, migraciones Prisma y aplicación.
```powershell
copy .env.example .env      # y pon contraseñas propias (solo la primera vez)
docker compose up -d --build
```
Sirve el frontend y la API en **http://localhost:8080**. Detalle en [`base-de-datos.md`](./base-de-datos.md).

**Backend en local (Spring Boot, Java 21)** contra el PostgreSQL de Docker (`docker compose up -d postgres db-migrate`):
```powershell
$env:DATASENSE_DB_PASSWORD="<APP_DB_PASSWORD de .env>"
mvn -f .\backend-springboot\pom.xml -q -DskipTests spring-boot:run
```

**Frontend:** vanilla JS/ESM en `frontend/` (`pages/`, `css/`, `js/`), servido por el propio backend (no requiere build). Las páginas se abren en `http://localhost:8080/pages/<pagina>.html`. Tras cambios, **Ctrl+F5** para recargar sin caché.

**MCP:** ver [`modulos/10-mcp.md`](./modulos/10-mcp.md).

---

## Estado por módulo (alto nivel)

| Módulo | Estado |
|---|---|
| Login / Hub / Catálogo / Crear | ✅ funcional |
| Editor de carga | ✅ funcional |
| Gestor de datos (preparación visual) | ✅ funcional |
| Visor del modelo de datos | ✅ funcional |
| Hoja (analizar) | ✅ funcional |
| Editor de hoja | ✅ funcional |
| Modelo lógico | ✅ funcional |
| Conexiones reales | ✅ S3 / Athena verificadas; otras implementadas. **Conexiones realizadas** (stack de todas las apps) con selector de datos, validación de la extracción y script de carga en paralelo |
| Informes PDF | ✅ **Historia de datos** (diapositivas con conclusión, gráfico y explicación; modo presentación con teclado; PDF horizontal una idea por página) + 3 modos con análisis especializado (margen, rentabilidad, Pareto, variación) |
| Experimentos de ML | ✅ 24 algoritmos verificados con datos de verdad conocida y QA en navegador. **Asociar a**: el resultado pasa a una app como tabla del modelo + hoja nueva que el analista IA explica |
| Asistente IA (Bedrock Nova Micro) | ✅ funcional |
| MCP (TypeScript) | ✅ funcional |
| Cápsulas | ✅ formato columnar comprimido con CRC y SHA-256, 10 versiones, linaje, uso en apps con recarga automática, compartir (ver/editar/organización), 4 nodos de automatización y 17 tools MCP (ver [23](./modulos/23-capsulas.md)) |
| Agentes y conocimiento | ✅ estudio por nodos, 7 herramientas de solo lectura con traza, conversaciones; base de conocimiento personal apagada por defecto, con grafo y búsqueda (ver [22](./modulos/22-agentes-conocimiento.md)) |
| Configuración: usuarios, permisos y grupos | ✅ CRUD de usuarios, roles, permisos individuales, grupos y hojas publicadas; validado por el servidor (ver [12](./modulos/12-configuracion-seguridad.md)) |
| Espacios, publicación y colecciones | ✅ Modelo de Qlik Cloud: espacios personal/compartido/gestionado con roles, miembros (usuarios, grupos, todos), publicar nueva o reemplazar conservando el id, duplicar, mover y colecciones que solo organizan; la etapa se deriva del espacio (ver [24](./modulos/24-espacios-y-publicacion.md)) |
| Big data (Athena) | ✅ Tabla completa por segmentos Parquet en disco, calculada con DuckDB sobre todas las filas, sin tope de filas (ver [07](./modulos/07-conexiones.md)) |
| Marca ZENTRA v1 + Temas | ✅ paleta petróleo, Inter / DM Mono, marco y gráficos del kit de marca (`css/zentra.css`); modo claro/oscuro/sistema (botón junto a la campana), página **Temas** (modo, animaciones) y paleta de comandos **Ctrl+K** (ver [arquitectura](./arquitectura.md)) |

Esta documentación se actualiza junto con cada cambio funcional o de estructura del repositorio.
