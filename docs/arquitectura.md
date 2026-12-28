# Arquitectura

## Visión general

ZENTRA es una aplicación **cliente-servidor monolítica local**:

- **Backend**: Spring Boot (Java 21). Expone una API REST bajo `/api/v1/**`, sirve el frontend estático y es la **única fuente de verdad** de los datos (apps, tablas, hojas, modelo, conexiones, modelo lógico). Persiste los metadatos en **PostgreSQL** (base `protheo`) y materializa las tablas como **CSV** en `backend-springboot/data/tables/<appId>/<tableId>.csv`.
- **Base de datos**: PostgreSQL 16. El esquema (46 tablas) lo define y versiona **Prisma** en `database/prisma/schema.prisma`; `prisma migrate deploy` lo aplica. El backend entra con un usuario de solo filas (`protheo_app`) y no crea tablas. Ver [`base-de-datos.md`](./base-de-datos.md).
- **Frontend**: HTML + CSS + **JavaScript vanilla (ESM)** en la carpeta `frontend/` (`pages/`, `css/`, `js/`), servida por el backend (`WebConfig` apunta a `../frontend/`). La raíz `/` redirige a `/pages/index.html`. No hay framework ni paso de build. Chart.js, jsPDF y SheetJS se cargan por CDN.
- **IA**: el backend llama a **Amazon Bedrock (Nova Micro)** vía la API Converse, usando un *inference profile* en `us-east-2`. Las credenciales salen de `~/.aws` (DefaultCredentialsProvider); nunca se hardcodean ni llegan al navegador.
- **MCP**: un servidor aparte en **TypeScript/Node** que expone la plataforma como herramientas para agentes de IA, consumiendo la misma API REST.

```
Navegador (vanilla JS/ESM)
      │  fetch /api/v1/**
      ▼
Spring Boot  ───────────────►  Amazon Bedrock (Nova Micro, us-east-2)
  ├─ web/      controladores REST
  ├─ engine/   motor analítico (perfilado, consulta asociativa, conexiones)
  ├─ repo/     acceso JDBC a PostgreSQL ──────►  PostgreSQL «protheo» (esquema: Prisma)
  └─ data/     tables/<appId>/*.csv

Servidor MCP (TypeScript) ──► consume /api/v1/** del mismo backend
database/ (Prisma) ──► migrate deploy: crea y versiona el esquema de PostgreSQL
```

## Stack y herramientas

| Pieza | Tecnología |
|---|---|
| Backend | Java 21 (Temurin), Spring Boot 3.3.5, Maven |
| Persistencia | PostgreSQL 16 (driver `org.postgresql`, pool HikariCP) + CSV en disco |
| Esquema y migraciones | Prisma 6 (`database/prisma`), contenedor `db-migrate` |
| Lectura de datos | Apache POI (Excel), Commons CSV |
| IA | AWS SDK v2 `bedrockruntime` (Converse API) |
| Conexiones reales | AWS SDK v2 (S3, Athena), JDBC (Postgres/MySQL/SQL Server/…), HTTP |
| Frontend | HTML/CSS/JS ESM, Chart.js 4, jsPDF 2.5 + autotable, SheetJS |
| MCP | TypeScript, `@modelcontextprotocol/sdk`, Node 26 |

## Estructura del backend (`io.datasense`)

```
config/    DatabaseConfig (pool PostgreSQL + comprobación del esquema), WebConfig (sirve el frontend)
auth/      AuthService, AuthInterceptor, Permissions, AccessService, UserRepository, AuditRepository
agent/ knowledge/ flow/ automation/ notebook/ embed/ ask/   agentes, conocimiento, automatizaciones,
           alertas, cuadernos, embedding y «Pregúntale a tus datos»
capsule/   Cápsulas: formato .pcap (CapsuleFormat), repositorio, servicio y controladores
web/       Controladores REST:
           AppController, DataController, QueryController, ModelController,
           SheetController, MasterController, ScriptController, CollectionController,
           ConnectionController, FieldOverrideController, LogicalModelController,
           AiController, RootController
ml/        ExperimentController, MlController, MlService, MlSupervised (+AutoML),
           MlUnsupervised, MlModels, MlMath
repo/ExperimentRepository   experimentos y ejecuciones de ML
engine/    Profiler (infiere tipos), DataFrame, TableReader, TableStore (CSV),
           QueryEngine (agregación + asociativo), AssociativeJoin, Associations,
           Expressions, FieldOverrides, EffectiveFields, LogicalModelService,
           connect/ (ConnectionExecutor: S3, Athena, JDBC, HTTP, stubs),
           ai/ BedrockService
repo/      AppRepository, TableRepository, SheetRepository (+SheetObjectNormalizer),
           CollectionRepository, MasterItemRepository, AssociationRepository,
           ConnectionRepository, FieldOverrideRepository, LogicalModelRepository, Ids
model/     AppModels (DTOs)
```

## Estructura del frontend (`frontend/js/`)

```
app.js            Shell de la app in-app (?app=<id>), router de vistas
app-editor.js     Editor de carga de datos
app-datos.js      Gestor de datos (preparación visual)
app-modelo.js     Visor del modelo de datos
app-hoja.js       Hoja: vista (analizar) + edición (construir dashboard)
app-logico.js     Modelo lógico (Business Logic)
app-informes.js   Generador de informes PDF
app-lab.js        Vista de enlace a los experimentos de la app
experimentos.js   Lista y creación de experimentos de ML
experimento.js    Estudio del experimento (datos, modelado, ejecuciones)
ml-catalog.js     Catálogo de algoritmos (roles, hiperparámetros)
ml-render.js      Render de resultados de ML y exportación CSV
estrellita.js     Widget del asistente de IA (flotante, fullscreen, historial)
conn-hub.js       Apertura de conexiones desde el hub
connections.js    Catálogo + asistente de conexiones de datos
hoja-render.js    Render de gráficos (Chart.js) y tablas
hoja-templates.js Plantillas de hoja; constantes de rejilla
chart-types.js    Catálogo de tipos de objeto/gráfico + PALETTE
api.js            Cliente REST (fetch) de todos los endpoints
auth.js / auth-service.js / store.js   Sesión y estado del cliente
hub-nav.js / inicio.js / hub.js / crear.js / catalogo.js   Hub
theme.js          Apariencia (modo, acento, fondo, animaciones), botón junto a la campana, paleta de comandos Ctrl+K, brillo de tarjetas y recoloreo de Chart.js
```

### Iconos corporativos (`frontend/js/hub-nav.js`)

Set único «duotono» de 24 px: trazo de 1.7 px con esquinas redondeadas y el cuerpo principal relleno al 15 %
(`DUO`). `ICON` alimenta el menú lateral, el selector de vista de la app y el riel del editor de hoja;
`BRAIN` (cerebro con circuitos) es el símbolo de IA / Machine Learning y se reutiliza en Experimentos de ML,
las tarjetas de Crear, los estados vacíos y las notificaciones de ML. Los glifos de gráficos
(`chart-types.js`, `typeIcon`) llevan la clase `ds-ico`, que `theme.css` rellena con el mismo tono suave.
Para añadir un icono basta una entrada en `ICON` usando `${DUO}` en la forma principal.

### Barra superior: hamburguesa, ayuda y notificaciones (`frontend/js/topbar.js`)

Módulo ES cargado en todas las páginas con barra superior.

- **Menú plegable**: `data-side="collapsed"` en `<html>` (clave `ds.side`); 210 px → 68 px solo iconos, con tooltip.
- **Centro de ayuda**: panel lateral que lee `frontend/help/ayuda.json` (secciones `inicio`, `manual`, `faq`, `atajos`). Para ampliar el manual basta editar ese JSON; el MCP (`get_help`) lo lee también. Se abre con el botón «?», `F1` o `?`.
- **Notificaciones**: cada persona (administrador incluido) ve solo su actividad y lo que le concierne. Los eventos se escriben en `automation_events` con `user_id` en el momento de la acción, desde un único punto (`repo/ActivityLog.java`); `NotificationRepository.feed` filtra por `user_id`. El estado de lectura es por usuario (`notification_state`, `notification_reads`). API: `GET /api/v1/notifications`, `POST /read-all`, `POST /{id}/read`, `POST /clear`. Se refresca cada minuto y al volver a la pestaña. Detalle en [16-automatizar](./modulos/16-automatizar.md#campana).

### Identidad visual y temas (`frontend/css/theme.css` + `frontend/js/theme.js`)

`theme.css` define los componentes y `zentra.css` (se carga **al final**, después de
`theme.css` y `chrome.css`) aplica la **marca ZENTRA v1** del kit de marca: tokens `--z-*`
(paleta petróleo `#123B4A` / `#216477` / `#3E7C88` / `#A7C7CE` / `#E7EFF2`, claro y oscuro),
Inter 400/700 y DM Mono servidas desde `frontend/fonts/` (licencias OFL incluidas), barra
superior clara, menú lateral petróleo, tarjetas con borde de 1 px, radio 8 y sin sombra,
botón principal petróleo y la paleta de 8 series del kit en `chart-types.js` (`PALETTE`).
Quita los efectos del tema anterior (rejilla, aurora, neón, degradados). Los colores por
defecto antiguos guardados en los objetos de las hojas se traducen al par de la marca en
`themeColor()`. El login (`index.html`) conserva su composición con los colores de la marca.

Preferencias (por navegador, `localStorage`), aplicadas por `theme.js` en `<html>` antes de pintar:

| Clave | Atributo | Valores |
|---|---|---|
| `ds.theme` | `data-theme` (resuelto) / `data-theme-pref` | `light`, `dark`, `system` (por defecto) |
| `ds.motion` | `data-motion` | `on` / `off` (por defecto `off` si el sistema pide reducir movimiento) |

`ds.accent` y `ds.bg` se siguen leyendo por compatibilidad, pero `zentra.css` fija un solo
acento y fondo liso de marca.

- Se cambian con el botón sol/luna (junto a la campana), con la página **Temas**
  (`hub.html?page=temas`, menú lateral) o con la **paleta de comandos** (`Ctrl + K`), que
  además busca y abre apps (`GET /api/v1/apps`) y páginas.
- Tokens: `--ds-surface`, `--ds-surface-2/3`, `--ds-text`, `--ds-muted`, `--ds-border(-2)`,
  `--ds-accent(-2)`, `--ds-accent-soft`, `--ds-grad`; cada acento define `--ds-a`,
  `--ds-a-rgb`, `--ds-a-hi`, `--ds-a-lo`, `--ds-b`.
- El resto de CSS usa `var(--ds-*, <color original>)`; las variables heredadas
  (`--q-*`, `--star-*`, `--ml-*`) se remapean y se redeclaran en cada ámbito que cambia de
  tokens (barra superior y menú lateral oscuros en modo claro, contenedores de ML).
- Son preferencias visuales del navegador, no datos de la plataforma: no tienen endpoint
  REST ni tool MCP.
- Paleta de gráficos: `PALETTE` + `themeColor()` en `chart-types.js` (traduce colores de la
  paleta antigua guardados en hojas existentes) y `COLORS` en `ml-render.js`.

## Estructura del repositorio

```
frontend/             pages/ (HTML), css/, js/
backend-springboot/   API + motor + servidor de estáticos (data/ = estado, fuera de git)
mcp-server/           Servidor MCP (TypeScript)
database/             Prisma: esquema, migraciones y permisos de PostgreSQL
docs/                 Esta documentación
```

El proyecto no incluye pruebas automáticas ni scaffolds sin uso; la verificación se hace
contra el servidor en ejecución.

## Modelo de datos (PostgreSQL)

46 tablas definidas en `database/prisma/schema.prisma` (detalle por grupo en [`base-de-datos.md`](./base-de-datos.md)).
Principales: `apps`, `tables`, `columns`, `app_sheets`, `collections`,
`master_items`, `associations`, `data_connections` + `connection_shares` (conexiones por usuario), `table_sources`, `field_overrides`, `logical_model`, `scripts` + `script_versions`, `app_notes`/`table_notes`/`column_notes`, `embeds`, `users`, `sessions`, `role_permissions`, `custom_roles`, `security_audit`, `flows`, `agents`, `knowledge_*`.
Los **datos** de cada tabla cargada no viven en la base sino como **CSV** por app/tabla
(`TableStore`), para que el motor los lea y agregue.

## Flujo de datos (resumen)

1. **Cargar**: el usuario sube Excel/CSV → `DataController` lo perfila (`Profiler`
   infiere text/number/date), registra la tabla y sus columnas en PostgreSQL y materializa el CSV.
2. **Script**: `ScriptController` genera/ejecuta un script Qlik (`LOAD ... FROM
   [lib://DataFiles/...]`) y reconstruye el modelo.
3. **Modelo**: `ModelController` expone tablas y asociaciones (por nombre de campo).
4. **Consulta**: la Hoja llama `QueryController /query`; `QueryEngine` agrega sobre
   el CSV y propaga **selecciones asociativas** entre tablas.
5. **Capa de presentación**: `field_overrides` (renombrar/tipo/ocultar) y
   `logical_model` (clasificación, grupos, jerarquías) ajustan cómo se interpretan
   los campos sin tocar el dato físico.
6. **Experimentos de ML**: `ExperimentController` guarda experimentos y ejecuciones (`ml_experiments`, `ml_runs`); al entrenar lee la tabla desde `TableStore` y ejecuta el algoritmo (`MlService`, `MlSupervised`, `MlUnsupervised`, `MlModels`).
7. **IA / Informes / MCP** consumen lo anterior vía REST.

## Seguridad

- Credenciales AWS: solo en `~/.aws`, nunca en el repo ni en el navegador.
- Secretos de conexiones: enmascarados en las respuestas (`ConnectionRepository`).
- Base de datos: el backend usa `protheo_app` (solo SELECT/INSERT/UPDATE/DELETE, sin DDL); el dueño del esquema
  (`protheo`) solo lo usan las migraciones. PostgreSQL escucha únicamente en `127.0.0.1`. Contraseñas en `.env`.
- El repositorio git excluye `.env`, `data/` (CSV y respaldos), `target/`,
  `node_modules/`, credenciales y temporales (`.gitignore`).
