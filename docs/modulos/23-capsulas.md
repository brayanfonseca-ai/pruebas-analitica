# 23 · Cápsulas

Una **cápsula** es una tabla ya extraída y preparada que se guarda una sola vez, comprimida y versionada, para que
cualquier app la cargue sin volver a la fuente. Es el equivalente de PROTHEO a un QVD: una extracción alimenta a
muchas apps, y quien la crea decide quién puede verla.

## A nivel de usuario

**Dónde está:** menú lateral → **Cápsulas** (`pages/capsulas.html`). Requiere el permiso «Ver y usar cápsulas».

### Crear una cápsula

**+ Nueva cápsula** ofrece dos orígenes:

- **Desde una app:** se elige la app y la tabla. La cápsula guarda la tabla **tal como se ve en la app**: con los
  renombres, las columnas ocultas y los tipos de la preparación de datos (Gestor de datos).
- **Desde un archivo:** CSV o Excel de hasta 50 MB (se puede arrastrar).

Además se indican nombre (único), descripción, etiquetas, color de la tarjeta y **quién la ve** (Privada u
Organización). Al crearla se publica la **v1**.

### La galería

La página sigue la misma estructura que Conexiones: título, pestañas de filtro con su conteo (Todas · Mías ·
Compartidas conmigo · Organización · Certificadas), una barra con buscador, orden (recientes, nombre, filas, peso,
uso), etiqueta, totales y el botón **+ Nueva cápsula**, y debajo las tarjetas. Cada tarjeta muestra:

| Elemento | Qué indica |
|---|---|
| **Origen** | App y tabla de donde sale, o el archivo. |
| **vN** y **Certificada** | Versión actual y si es fuente oficial. |
| **Filas · columnas · tamaño** | Tamaño de la versión actual y cuánto menos pesa frente al mismo contenido en CSV. |
| **Barra de columnas** | Un segmento por columna: cian = texto, violeta = número, ámbar = fecha. Al pasar el mouse muestra los nombres. |
| **Visibilidad** | Privada, compartida con N personas, toda la organización, o de quién la recibiste. |
| **En uso** | Cuántas tablas de apps se cargan desde la cápsula. |
| **Actualizada hace…** | Punto verde (menos de 24 h), ámbar (menos de 3 días) o rojo (más, o si falló). |

Al pie están las acciones: ver detalle, usar en una app, actualizar y compartir (según el acceso que tengas).

### Detalle

Al abrir una cápsula se despliega un panel con seis pestañas:

- **Resumen:** indicadores, barra de columnas completa, **linaje** (origen → cápsula → apps que la usan) y metadatos.
- **Esquema:** cada columna con su tipo, valores distintos, porcentaje de vacíos, mínimo/máximo/promedio y sus valores
  más frecuentes.
- **Datos:** vista previa de 100 filas y descarga en CSV o en `.pcap`.
- **Versiones:** línea de tiempo (se conservan las 10 más recientes) con filas, variación, tamaño, autor, nota y la suma
  de verificación SHA-256. **Restaurar** publica una versión nueva con esos datos, así que no se pierde nada.
- **Acceso:** cuántas personas pueden verla y por qué vía (dueño, compartida o la organización), con su nivel de acceso.
- **Uso:** la línea para el script de carga, las apps que la usan y los nodos de automatización disponibles.

### Actualizar

**Actualizar** publica la versión siguiente con los datos actuales de la tabla de origen. Opciones:

- **Recargar antes la app de origen** desde sus conexiones (requiere poder recargarla).
- **Llevar los datos nuevos a las apps que la usan** (activado por defecto): actualiza al instante sus tablas.

Si la cápsula viene de un archivo, se actualiza **subiendo un archivo nuevo**. Si falla, la tarjeta se marca en rojo y
el dueño recibe un aviso en la campana.

### Usar en una app

**Usar en app** crea (o reemplaza) en la app elegida una tabla **alimentada por la cápsula**. En el script de carga
aparece como:

```sql
LOAD * FROM [capsule://Ventas 2026];
```

Cada recarga de esa app trae la versión más reciente de la cápsula, **si quien recarga tiene acceso a ella**. Si no lo
tiene, la tabla conserva sus datos y el registro de carga lo advierte.

### Compartir y saber quién la ve

Solo el **dueño** (o un administrador) comparte, cambia la visibilidad, renombra o elimina.

| Acceso | Qué permite |
|---|---|
| **Puede ver y usar** | Verla, ver sus datos y versiones, descargarla y cargarla en sus apps. |
| **Puede editar** | Además, publicar versiones, restaurar, subir archivos y editar descripción, etiquetas y color. Solo se ofrece a quien tiene el permiso «Crear y actualizar cápsulas». |
| **Organización** | Visibilidad que la abre en modo «ver y usar» a toda persona con el permiso «Ver y usar cápsulas». |

Cada persona nueva recibe un aviso en la campana. Los administradores ven y gestionan todas las cápsulas; la pestaña
Acceso lo indica.

### Automatizaciones

| Nodo | Qué hace |
|---|---|
| **Al actualizarse una cápsula** (disparador) | Arranca cuando la cápsula publica una versión (o falla, o cualquiera de los dos). |
| **Actualizar cápsula** | Publica una versión nueva; opcionalmente recarga antes la app de origen y lleva los datos a las apps que la usan. |
| **Leer cápsula** | Entrega sus registros (columnas y máximo configurables) a los nodos siguientes: correo, WhatsApp, agente de IA, webhook… |
| **Cargar cápsula en una app** | Crea o reemplaza la tabla alimentada en la app elegida. |

Plantilla **«Cápsula diaria: actualizar y repartir»**: cada día a las 5:30 recarga el origen, publica la versión, la
reparte y avisa en la campana si sale bien o si falla.

## A nivel visual

La página reutiliza los componentes comunes del hub definidos en `theme.css`: `q-greeting` y `cfg-sub` (título),
`cfg-tabs` (filtros y pestañas del detalle), `cfg-bar` y `cfg-search` (barra), `cn-card` y `cn-tile` (tarjetas, con el
color de cada cápsula en `--cn-c`), `cn-empty` (estado vacío), `cfg-icon` (acciones) y `cfg-modal` (asistentes).
`frontend/css/capsulas.css` (prefijo `cap-`) solo añade lo propio del módulo: cifras de la tarjeta, barra de
columnas, panel de detalle, linaje, esquema, versiones y formularios, todo con los tokens `--ds-*`, así funciona en
modo claro y oscuro. Las animaciones del panel y del linaje se apagan con «Animaciones: no» o con la preferencia del
sistema de reducir movimiento.

## A nivel de desarrollo

### Formato `.pcap`

`io.datasense.capsule.CapsuleFormat` define un formato columnar con diccionario por columna:

```
"PCAP" · versión (1 byte) · CRC32 del cuerpo (4 bytes)
cuerpo comprimido con Deflate (máxima compresión):
  int columnas · int filas
  por columna: nombre · tipo (0 texto, 1 número, 2 fecha)
  por columna: diccionario de valores distintos · ancho del índice (1–4 bytes) · un índice por fila (0 = vacío)
```

Cada valor distinto se guarda una sola vez, así las columnas repetitivas (ciudad, estado, mes) ocupan casi nada. Al
leer se verifica el CRC32: un archivo dañado no se carga. Cada versión guarda además su SHA-256.

### Persistencia

- Tablas `capsules`, `capsule_versions` y `capsule_shares` (migración Prisma `20261204000000_capsulas`; ver
  [`../base-de-datos.md`](../base-de-datos.md)).
- Archivos en `<data-dir>/capsules/<id>/v<n>.pcap`, escritos de forma atómica (archivo temporal y renombre).
- Se conservan 10 versiones; las anteriores se borran con su archivo.
- El vínculo con las apps reutiliza `table_sources` con `connector = 'capsule'` y `conn_id = <id de la cápsula>`.

### Clases

| Clase | Rol |
|---|---|
| `CapsuleFormat` | Escritura y lectura del `.pcap`. |
| `CapsuleRepository` | Metadatos, archivos, versiones, accesos y nivel de acceso (`level`: ninguno, ver, editar, gestionar). |
| `CapsuleService` | Crear (desde tabla con su preparación, o desde archivo), actualizar, propagar, restaurar, cargar en una app, compartir, certificar, borrar y calcular el público. Perfila cada columna. |
| `CapsuleController` | `/api/v1/capsules/**`. |
| `AppCapsuleController` | `/api/v1/apps/{appId}/capsules` (cargar y listar dentro de una app). |
| `ScriptController` | Recarga las tablas alimentadas por una cápsula y las muestra como `LOAD * FROM [capsule://…]`. |
| `FlowCatalog` / `FlowEngine` / `FlowService` | Nodos de automatización y disparador por evento `AutomationEvents.CapsuleRefreshed`. |

### Permisos

| Permiso | Uso | Roles de fábrica |
|---|---|---|
| `capsules:view` | Ver las cápsulas a las que tiene acceso y cargarlas en sus apps. | Administrador, Desarrollador, Visualizador |
| `capsules:create` | Crear, actualizar, restaurar y borrar (según su nivel en cada cápsula). | Administrador, Desarrollador |
| `capsules:share` | Compartir y cambiar la visibilidad (si es su dueño). | Administrador, Desarrollador |

Cargar una cápsula en una app exige además `data:upload` y poder modificar la app según su etapa. Al eliminar a un
usuario, sus cápsulas pasan a quien lo elimina.

### API

Ver [`../api-referencia.md`](../api-referencia.md#cápsulas). MCP: `list_capsules`, `get_capsule`, `create_capsule`,
`create_capsule_from_file`, `refresh_capsule`, `upload_capsule_version`, `preview_capsule`, `list_capsule_versions`,
`restore_capsule_version`, `load_capsule_into_app`, `list_app_capsules`, `update_capsule`, `capsule_share_targets`,
`share_capsule`, `capsule_audience`, `certify_capsule` y `delete_capsule`.

## Archivos

`frontend/pages/capsulas.html`, `frontend/js/capsulas.js`, `frontend/css/capsulas.css`,
`backend: capsule/*.java`, `database/prisma/migrations/20261204000000_capsulas/`.
