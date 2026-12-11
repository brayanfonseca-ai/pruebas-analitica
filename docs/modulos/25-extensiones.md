# 25 · Extensiones (Gráficas personalizadas)

PROTHEO admite **extensiones de visualización de Qlik Sense**: un `.zip` con un manifiesto `.qext` y un módulo
JavaScript AMD del mismo nombre (más css, imágenes o fuentes). Un administrador las instala y cualquier diseñador
de hojas las usa como un gráfico más.

## Dónde se ven

| Pantalla | Qué hace |
|---|---|
| **Configuración → Extensiones** | Subir un `.zip`, ver las instaladas (nombre, versión, autor), activarlas o desactivarlas y eliminarlas. Subir otra vez una extensión con el mismo nombre la reemplaza. |
| **Diseño de una hoja → Gráficas personalizadas** (icono de pieza en la barra izquierda) | Lista las extensiones activas. Clic o arrastrar para añadirla; en Propiedades se eligen dimensiones y medidas como en cualquier gráfico. |

## Cómo funciona (runtime compatible con Qlik)

`frontend/js/extension-runtime.js`:

- **Cargador AMD** propio por extensión: `define`/`require`, rutas relativas a los archivos de la extensión,
  plugins `text!` y `css!`. Los archivos se piden a `GET /api/v1/extensions/{id}/files/{ruta}` con la sesión.
- **Módulos simulados**: `qlik` (`Promise`, `navigation.getMode/gotoSheet`, `currApp()` con `field().selectValues`,
  variables y `getObject` básicos), `jquery` (se descarga de su CDN solo si la extensión lo pide) y `angular` (vacío).
- **Datos → hipercubo**: las dimensiones y medidas elegidas se calculan con `POST /api/v1/apps/{id}/query` y se
  entregan como `layout.qHyperCube` (`qDimensionInfo`, `qMeasureInfo`, `qDataPages[].qMatrix` con
  `qText/qNum/qElemNumber`, `qGrandTotalRow`, `qSize`). Hasta 2 dimensiones y 2.000 filas.
- **Propiedades**: se aplican los `defaultValue` de `definition` (generales y por medida/dimensión `qDef.*`) y
  `initialProperties`. Los límites de dimensiones y medidas salen de `definition.items.*.uses` (`min`/`max`).
- **Interacción**: `backendApi.getData`, `backendApi.selectValues` y `qlik.currApp().field().selectValues` usan las
  mismas selecciones que los gráficos nativos. `paint` se vuelve a llamar al cambiar datos o selecciones y `resize`
  al cambiar el tamaño del objeto. Un error de la extensión se muestra en el objeto sin romper la hoja.

Probado con *Custom KPI Card Pro v5* (Pharitech Services).

## API

| Método | Ruta | Permiso |
|---|---|---|
| GET | `/api/v1/extensions` | ver apps (los no administradores solo ven las activas) |
| POST | `/api/v1/extensions` (multipart `file`, `.zip` ≤ 10 MB) | administrador |
| PUT | `/api/v1/extensions/{id}` `{enabled}` | administrador |
| DELETE | `/api/v1/extensions/{id}` | administrador |
| GET | `/api/v1/extensions/{id}/files/{ruta}` | ver apps |

Validación del `.zip`: un solo `.qext` de tipo `visualization`, el `.js` del mismo nombre, sin rutas con `..` y solo
tipos de archivo permitidos (js, css, json, qext, html, txt, md, imágenes, fuentes, map). Los archivos se guardan
en `{data-dir}/extensions/{id}/`; la tabla es `extensions` (migración `20261220000000_extensiones`).

**MCP**: `list_extensions`, `upload_extension`, `set_extension_enabled`, `delete_extension` (ACCION DESTRUCTIVA).

## Seguridad

El código de una extensión se ejecuta en el navegador de quien abre la hoja, igual que en Qlik Sense. Por eso solo
un administrador puede instalarlas: instala únicamente extensiones de confianza.

## Limitaciones

- Sin editor visual de las propiedades propias de la extensión: se usan sus valores por defecto (el título, las
  dimensiones y las medidas sí se editan en Propiedades).
- Máximo 2 dimensiones; hipercubos de tipo pivote o apilado no se generan.
- APIs de Qlik no simuladas (por ejemplo `enigma`, `createCube`) devuelven promesas vacías.
