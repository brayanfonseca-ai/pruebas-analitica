# ZENTRA — plataforma de analítica local estilo Qlik

Plataforma analítica autocontenida inspirada en **Qlik Sense**: cargas datos (Excel, CSV o
conexiones reales), construyes un modelo asociativo, diseñas hojas y dashboards, generas
informes PDF, experimentas con **machine learning** y conversas con un asistente de IA que
lee tus datos reales.

- **Backend** — Spring Boot 3 (Java 21). Única fuente de verdad de datos y cálculo:
  perfilado, asociaciones, consultas agregadas con filtro asociativo, modelo lógico,
  conexiones reales y **experimentos de ML** (24 algoritmos). Persiste los metadatos en **PostgreSQL** y los
  datos de las tablas como CSV en disco. Sirve también el frontend, así que todo vive en el mismo origen (sin CORS).
- **Base de datos** — PostgreSQL 16 (base `protheo`). El esquema y las migraciones los gestiona **Prisma**
  (`database/`); el backend entra con un usuario de solo filas. Ver [`docs/base-de-datos.md`](./docs/base-de-datos.md).
- **Frontend** — HTML + CSS + JavaScript ESM, sin framework ni build. Chart.js, jsPDF,
  CodeMirror y SheetJS llegan por CDN.
- **IA** — Amazon Bedrock (Nova Micro) mediante la API Converse.
- **MCP** — servidor TypeScript que expone la plataforma a agentes de IA.

La documentación completa (arquitectura, glosario, diagramas, API y un documento por
módulo) está en [`docs/`](./docs/README.md). Si nunca usaste una herramienta de BI, empieza por la
**[Guía de usuario](./docs/guia-usuario/README.md)**.

## Estructura del repositorio

```
Preuba/
  frontend/
    pages/            Páginas HTML: index (login), inicio, crear, catalogo, hub, app,
                      experimentos (lista) y experimento (estudio)
    css/              Estilos por módulo (hub, editor, hoja, datos, logico, informes, lab…)
    js/               Módulos ES: app.js (shell) y un módulo por vista (app-*.js)
  backend-springboot/ API REST + motor analítico + servidor del frontend
    src/main/java/io/datasense/
      config/         Pool de PostgreSQL y comprobación del esquema, servidor de estáticos (WebConfig)
      web/            Controladores REST /api/v1
      engine/         Perfilado, consulta asociativa, overrides, modelo lógico, conexiones
      ml/             Experimentos de ML (controladores, algoritmos, AutoML)
      ai/             Cliente de Amazon Bedrock
      repo/           Repositorios JDBC (PostgreSQL)
      model/          DTOs
    data/             CSV de las tablas cargadas. Fuera de git
  database/           Prisma: schema.prisma, migraciones y permisos de PostgreSQL
  mcp-server/         Servidor MCP (TypeScript)
  docs/               Documentación técnica y de usuario
```

Las páginas viven en `frontend/pages/` y referencian sus recursos con `../css/` y `../js/`.
El backend sirve `frontend/` en la raíz web, por lo que las URLs son
`http://localhost:8080/pages/<pagina>.html`; la raíz `/` redirige al login.

## Requisitos

- **Docker Desktop** (PostgreSQL, migraciones y la aplicación).
- **JDK 21** (Eclipse Temurin) y **Maven** solo para correr el backend fuera de Docker.
- **Node.js 22+** solo para compilar el servidor MCP (`mcp-server/`) o crear migraciones nuevas (`database/`).
- Internet en la primera carga del navegador (CDNs de Chart.js, jsPDF, CodeMirror, SheetJS).
- Para el asistente de IA: credenciales AWS en `~/.aws` con acceso a Bedrock (us-east-2).

## Arrancar con Docker (recomendado, accesible en la red local)

Requiere Docker Desktop. Desde la raíz del repositorio:

```powershell
copy .env.example .env           # solo la primera vez: pon contraseñas propias (letras y números)
docker compose up -d --build     # PostgreSQL + migraciones Prisma + aplicación
docker compose logs -f protheo   # ver el registro
docker compose down              # detener (los datos se conservan)
```

Se levantan tres servicios: `postgres` (base `protheo`), `db-migrate` (aplica las migraciones de Prisma y termina)
y `protheo` (la aplicación, que espera a que las migraciones acaben bien).

- Desde cualquier equipo de la misma red: **http://\<IP-de-este-equipo\>:8080/pages/index.html** (la IP sale con `ipconfig`).
- **Base de datos**: PostgreSQL en el volumen `protheo-pgdata`, solo accesible desde este equipo (`127.0.0.1:5432`).
  Para verla con interfaz gráfica: pgAdmin 4 Desktop (`winget install -e --id PostgreSQL.pgAdmin`).
  Usuarios, conexión, respaldos y cambios de esquema en [`docs/base-de-datos.md`](./docs/base-de-datos.md).
- **CSV de las tablas**: `backend-springboot/data/tables/`.
- **AWS** (IA, S3, Athena): se monta `%USERPROFILE%\.aws` en solo lectura. Ver [Credenciales de AWS](#credenciales-de-aws-ia-athena-y-s3).
- **Otro puerto**: `$env:ZENTRA_PORT=8090; docker compose up -d`.
- **Firewall de Windows**: si otros equipos no entran, permite el puerto una vez (PowerShell como administrador),
  con el perfil de tu red (`Domain` en una red corporativa):
  `New-NetFirewallRule -DisplayName "ZENTRA 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Domain,Private`.
- El frontend va dentro de la imagen: tras cambiarlo, `docker compose up -d --build`.

## Credenciales de AWS (IA, Athena y S3)

El asistente y los agentes de IA (Bedrock) y las conexiones Athena/S3 necesitan credenciales de AWS dentro del contenedor.
Sin ellas verás «El motor de IA no tiene credenciales de AWS…» o «La conexión no encontró credenciales de AWS…».
Elige UNO de estos caminos:

**a) Perfil SSO (recomendado)**

1. Instala la AWS CLI v2 y ejecuta `aws configure sso` (crea `%USERPROFILE%\.aws\config`). Anota el nombre del perfil.
2. En `.env` pon `DATASENSE_AI_PROFILE=<perfil>` (y `DATASENSE_AI_REGION` si no es `us-east-2`).
3. `aws sso login --profile <perfil>` y reinicia el contenedor: `docker compose up -d protheo`.
4. Cuando la sesión expire, repite `aws sso login --profile <perfil>`.

Las conexiones Athena/S3 usan el campo «perfil» de la propia conexión, o el perfil por defecto si va vacío.

**b) Claves en `.env`**

Descomenta y rellena `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` (y `AWS_SESSION_TOKEN` si son temporales) en `.env`
y reinicia con `docker compose up -d protheo`. `.env` no se sube a git. Si usas claves, deja `DATASENSE_AI_PROFILE=default`.
Las conexiones también aceptan claves propias con el tipo de autenticación «IAM».

**Verificar** (sin llamar al modelo): `GET /api/v1/ai/status` (con sesión iniciada) o la herramienta MCP `ai_status`.
Devuelve `{ok, region, model, profile, credentials: "ok"|"missing"|"error", message}`.

## Arrancar el backend fuera de Docker (desarrollo)

Necesita PostgreSQL con el esquema aplicado; lo más simple es usar el de Docker:

```powershell
docker compose up -d postgres db-migrate
$env:DATASENSE_DB_PASSWORD="<APP_DB_PASSWORD de .env>"
cd backend-springboot
mvn -q -DskipTests spring-boot:run
```

Abre **http://localhost:8080/**. No lo corras a la vez que el contenedor `protheo` (mismo puerto). Variables:
`DATASENSE_DB_URL` (por defecto `jdbc:postgresql://localhost:5432/protheo`), `DATASENSE_DB_USER` (`protheo_app`),
`DATASENSE_DB_PASSWORD`, `DATASENSE_DATA_DIR`, `DATASENSE_FRONTEND_DIR`.

## Apariencia: modo claro / oscuro

Marca ZENTRA v1 (kit de marca): paleta petróleo, Inter y DM Mono locales, barra superior
clara, menú lateral petróleo, tarjetas sobrias y la paleta de gráficos del kit
(`frontend/css/zentra.css`).

- Botón **sol/luna** junto a la campana: modo claro / oscuro (se recuerda en el navegador).
- Menú lateral **Temas**: modo (claro, oscuro, sistema) y animaciones. El color lo fija la marca.
- **Ctrl + K** en cualquier página: paleta de comandos para abrir apps, ir a páginas y
  cambiar la apariencia.

Detalle en [`docs/arquitectura.md`](./docs/arquitectura.md).

## Barra superior: secciones, ayuda y notificaciones

- **Logo de ZENTRA**: centrado en la barra; lleva a Inicio.
- **⋮⋮⋮ (9 puntos, junto al avatar)**: lanzador de secciones al estilo de Google (Inicio, Crear, Colecciones,
  Aplicaciones, Espacios, Analizar, Experimentos de ML, Automatizaciones, Agentes, Cápsulas, Conexiones, Notas para agente,
  Embedding, Temas y Configuración, según tus permisos). Reemplaza el menú lateral del hub: el contenido usa todo
  el ancho. Se navega con las flechas; `Esc` lo cierra. Dentro de una app se conserva su menú propio.
- **☰ (hamburguesa, solo dentro de una app)**: pliega el menú de la app a una columna de iconos; se recuerda.
- **? (Ayuda, también F1)**: centro de ayuda con guía de primeros pasos, manual técnico, preguntas
  frecuentes y atajos, con buscador. Contenido editable en [`frontend/help/ayuda.json`](./frontend/help/ayuda.json).
- **Campana (Notificaciones)**: solo de cada persona, administrador incluido: lo que ella hizo (apps,
  datos cargados, hojas, colecciones, elementos maestros, conexiones, ML) y lo que le concierne (sus
  alertas, recargas, flujos, agentes y cápsulas; espacios, conexiones o cápsulas compartidos con ella;
  comentarios en sus apps). Contador real, filtros, agrupado por día, avisos emergentes y «Marcar todo
  como leído» / «Vaciar», por usuario.

## Cuentas de demostración

| Rol    | Correo               | Contraseña |
|--------|----------------------|------------|
| admin  | admin@datasense.io   | admin123   |
| editor | editor@datasense.io  | editor123  |
| viewer | viewer@datasense.io  | viewer123  |

Cámbialas en **Configuración → Usuarios** (menú lateral, al pie).

## Configuración: usuarios, permisos, grupos y espacios

La autenticación es real: contraseñas con PBKDF2, sesiones por token y permisos validados por el servidor en
cada petición. **Configuración** (solo administradores) permite crear, editar, activar/desactivar y eliminar
usuarios, asignarles un rol (Administrador · Desarrollador · Visualizador) y conceder o quitar permisos sueltos, y
crear **Grupos** de usuarios (pestaña **Grupos**) para dar acceso a un espacio de una vez.

El acceso a cada aplicación sigue el modelo de **Qlik Cloud**, con **espacios**: una app nace en *Personal* (solo su
dueño), se mueve a un **espacio compartido** (*Desarrollo*, el equipo la construye según su rol: Gestionar, Editar, Ver) y
se **publica** como una copia de solo lectura en un **espacio gestionado** (*Producción*; roles Gestionar, Publicar,
Contribuir, Ver, Operar). La etapa de la app se deriva de su espacio. Un visualizador solo ve **las hojas publicadas**. Las
**colecciones** organizan apps pero no dan acceso. Las apps que ya existían se migraron a los espacios «Desarrollo» y
«Producción». Detalle en [`docs/modulos/24-espacios-y-publicacion.md`](./docs/modulos/24-espacios-y-publicacion.md) y
[`docs/modulos/12-configuracion-seguridad.md`](./docs/modulos/12-configuracion-seguridad.md).

## Conexiones, Notas para agente y Embedding

- **Conexiones** (`conexiones.html`): son del usuario, privadas y se pueden compartir; catálogo por proveedor (AWS, Microsoft, Google, bases de datos, APIs, IA/MCP). Ver [`docs/modulos/07-conexiones.md`](./docs/modulos/07-conexiones.md).
- **Notas para agente** (`notas.html`): diccionario de datos que leen la IA y el MCP. Ver [`docs/modulos/13-notas-agente.md`](./docs/modulos/13-notas-agente.md).
- **Embedding** (`embedding.html`): incrusta hojas publicadas en otras webs con ID + token. Ver [`docs/modulos/14-embedding.md`](./docs/modulos/14-embedding.md).

> Si usas el servidor MCP y cambias la contraseña del administrador, actualiza `DATASENSE_PASSWORD` en `mcp.json`.

La autenticación del cliente solo proyecta permisos en la interfaz; no es seguridad real.

## Módulos dentro de una aplicación

Se navega con el **selector de vista** de la barra superior (atajos `Alt + Shift + letra`).

| Grupo | Vista | Qué hace |
|---|---|---|
| Analizar | **Hoja** | Dashboards con selecciones asociativas; modo vista y modo edición. |
| Narrar | **Informes** | PDF con métricas de negocio, Pareto, variación y recomendaciones. |
| Ciencia de datos | **Experimentos de ML** | Experimentos de esta app; abre el módulo de Experimentos. |
| Preparar | **Gestor de datos** | Perfilado, vista previa, preparación de campos y asociaciones. |
| Preparar | **Editor de carga** | Script Qlik, ejecución por capas y carga de archivos. |
| Preparar | **Visor del modelo** | Tablas, campos clave y asociaciones. |
| Lógica de negocio | **Modelo lógico** | Clasificación de campos, jerarquías y períodos de calendario. |

Además: asistente de IA flotante, conexiones reales (S3, Athena, JDBC, HTTP) y servidor MCP.
En el Editor de carga, **Conexiones realizadas** lista todas las conexiones creadas; cada una
abre un selector que valida la extracción con una muestra real y genera el script
`LIB CONNECT TO … SQL SELECT …` en paralelo. En Experimentos de ML, **Asociar a…** lleva
el resultado (segmentos, predicciones, atípicos, pronóstico) a una app como tabla del modelo
y hoja nueva que el analista IA puede explicar.
Cada módulo tiene su documento en [`docs/modulos/`](./docs/modulos).

## Experimentos de ML

Módulo propio (**Crear → Experimento de ML** o menú lateral **Experimentos de ML**). Un
experimento apunta a una tabla de cualquier aplicación y tiene tres pestañas: **Datos**
(perfil de variables), **Modelado** (24 algoritmos con variables, hiperparámetros,
resultados y prueba de casos) y **Ejecuciones** (historial guardado, abrir, comparar y
eliminar). Todo en Java puro, sin librerías externas.

| Familia | Algoritmos |
|---|---|
| Segmentación | K-Means · Jerárquico · DBSCAN |
| Exploración | PCA · Correlaciones · Anomalías · Reglas de asociación |
| Regresión | Lineal · Ridge · Lasso · Polinómica · Árbol · Bosque aleatorio · Gradient Boosting · KNN |
| Clasificación | Logística · Naive Bayes · Árbol · Bosque aleatorio · Gradient Boosting · KNN |
| Series y AutoML | Pronóstico · AutoML de regresión y de clasificación |

Detalle en [`docs/modulos/11-laboratorio-ml.md`](./docs/modulos/11-laboratorio-ml.md).

## Datos en ejecución

- **Metadatos** (apps, hojas, usuarios, conexiones, overrides, modelo lógico, ML, automatizaciones, agentes):
  PostgreSQL, volumen Docker `protheo-pgdata`. Esquema en `database/prisma/schema.prisma`.
- **Datos de las tablas**: `backend-springboot/data/tables/<appId>/<tableId>.csv`, excluido de git. Las tablas cargadas
  con **Big data** (Athena, sin límite de filas) viven como segmentos Parquet en
  `backend-springboot/data/tables/<appId>/<tableId>.big/segmento-NNNNN.parquet`, junto a una muestra de 20.000 filas.
  Ocupan disco: revisa el espacio libre antes de cargas grandes (ver [`docs/despliegue-produccion.md`](./docs/despliegue-produccion.md)).
  Las tablas en **Consulta directa** (Athena sin descargar datos) solo guardan `<tableId>.direct/meta.json` (esquema); sus
  consultas, caché y límites se describen en [`docs/modulos/26-consulta-directa.md`](./docs/modulos/26-consulta-directa.md)
  (variables `DATASENSE_DIRECT_CACHE_TTL`, `_CACHE_MB`, `_CONCURRENCY`, `_TIMEOUT`, `_MAX_ROWS`, `_REUSE_MIN`).
- Respaldos de la base: `backups/` (fuera de git). Cómo hacerlos y restaurarlos en [`docs/base-de-datos.md`](./docs/base-de-datos.md#respaldos).
- Empezar de cero: `docker compose down -v` (borra la base) y mover `data/tables/`.

## Documentación de la API

El backend publica su API REST con **OpenAPI 3** (springdoc), sin pasos extra:

- **Swagger UI**: `http://localhost:8080/swagger-ui.html` (en producción, la dirección del servidor). Los endpoints están
  agrupados por área; el selector de arriba a la derecha elige el grupo: **Todas**, **Autenticación y usuarios**,
  **Aplicaciones y hojas**, **Datos y script**, **Conexiones y big data**, **Espacios y colecciones**, **Cápsulas**,
  **Machine Learning**, **Agentes e IA**, **Automatización y alertas**, **Uso** y **Embebidos**. Hay buscador (filtro) y cada
  endpoint se puede probar con **Try it out**.
- **JSON OpenAPI**: `http://localhost:8080/v3/api-docs` (también por grupo, p. ej. `/v3/api-docs/05-espacios`), para generar
  clientes o importarlo en Postman.
- La interfaz y el JSON son públicos y no contienen datos; **cada llamada exige sesión**.

**Cómo autorizarte en Swagger** (Bearer token):

1. Abre el grupo **Autenticación y usuarios** y ejecuta `POST /api/v1/auth/login` con **Try it out**, con el cuerpo
   `{"email": "admin@datasense.io", "password": "admin123"}` (tu usuario; las cuentas de demostración están arriba).
2. Copia el valor de `token` de la respuesta.
3. Pulsa **Authorize** (candado, arriba a la derecha), pega el token (sin escribir «Bearer») y pulsa **Authorize** y **Close**.
4. Ya puedes probar cualquier endpoint: Swagger envía `Authorization: Bearer <token>`. La autorización se recuerda al
   recargar la página. Sin token válido la API responde 401, y sin el permiso de la ruta 403.

## Servidor MCP

```powershell
cd mcp-server
& "C:\Program Files\nodejs\npm.cmd" run build
```

El punto de entrada compilado es `mcp-server/dist/src/index.js`. Ver
[`mcp-server/README.md`](./mcp-server/README.md) y [`docs/modulos/10-mcp.md`](./docs/modulos/10-mcp.md).

## Concepto de asociación (Qlik)

Las tablas se asocian automáticamente cuando comparten nombres de campo; compartir más de
un campo entre dos tablas genera una clave sintética que conviene resolver. El motor detecta
ambos casos y los expone como advertencias del modelo. Referencia: <https://help.qlik.com/>.
