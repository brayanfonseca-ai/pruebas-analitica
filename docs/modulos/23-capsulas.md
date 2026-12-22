# 23 · Cápsulas

Una **cápsula** es una tabla ya extraída y preparada que se guarda una sola vez, comprimida y versionada, para que
cualquier app la cargue sin volver a la fuente. Es el equivalente de PROTHEO a un QVD: una extracción alimenta a
muchas apps, y quien la crea decide quién puede verla.

## A nivel de usuario

**Dónde está:** menú lateral → **Cápsulas** (`pages/capsulas.html`). Requiere el permiso «Ver y usar cápsulas».

### Crear una cápsula

**+ Nueva cápsula** ofrece tres orígenes:

- **Desde una app:** se elige la app y la tabla. La cápsula guarda la tabla **tal como se ve en la app**: con los
  renombres, las columnas ocultas y los tipos de la preparación de datos (Gestor de datos).
- **Desde un archivo:** CSV/TXT/TSV o Excel (.xlsx, .xlsm, .xls; primera hoja) de hasta 50 MB (se puede arrastrar). El tope es menor que el de las apps (1 GB) porque la cápsula guarda la tabla entera en memoria.
- **Desde una conexión:** una tabla de Athena, de una base SQL (PostgreSQL, MySQL, MariaDB, SQL Server, Oracle,
  Redshift), un archivo CSV/Excel de S3, un archivo web o una API REST, sin pasar por ninguna app. Solo aparece si
  tienes el permiso «Crear y usar conexiones». Se elige la conexión (propia o compartida contigo), se explora **base ›
  tabla** (u objeto de S3) o se escribe una **consulta SQL propia**, y se decide si extraer **todas las filas** o solo
  **las primeras N** (máximo 200.000 filas por extracción, ver 07-conexiones). **Validar extracción** cuenta las filas
  y trae una muestra de hasta 50 para comprobar que se lee bien; si la tabla supera el máximo, lo dice y **Encapsular**
  queda deshabilitado hasta cambiar la extracción. **Encapsular** se habilita en cuanto hay una tabla, un archivo o una
  consulta elegidos. Si la fuente falla (por
  ejemplo, credenciales AWS sin configurar), el modal muestra el mensaje de la fuente. Si no tienes conexiones, el modal
  enlaza a **Conexiones** para crear una.

Además se indican nombre (único), descripción, etiquetas, color de la tarjeta y **quién la ve** (Privada u
Organización). Al crearla se publica la **v1**.

### La galería

La página sigue la misma estructura que Conexiones: título, pestañas de filtro con su conteo (Todas · Mías ·
Compartidas conmigo · Organización · Certificadas), una barra con buscador, orden (recientes, nombre, filas, peso,
uso), etiqueta, totales y el botón **+ Nueva cápsula**, y debajo las tarjetas. Cada tarjeta muestra:

| Elemento | Qué indica |
|---|---|
| **Origen** | App y tabla de donde sale, el archivo, o «Conexión · nombre › tabla o consulta» (con el conector en el detalle). |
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

- **Recargar antes la app de origen** desde sus conexiones (requiere poder recargarla; solo en cápsulas de una app).
- **Llevar los datos nuevos a las apps que la usan** (activado por defecto): actualiza al instante sus tablas.

Si la cápsula viene de una **conexión**, «Actualizar» vuelve a extraer de ella con los mismos parámetros guardados
(tabla o consulta, base, modo y límite; nunca las credenciales). La conexión se usa con el acceso del **dueño** de la
cápsula, así quien tiene permiso de editarla la actualiza sin ver las credenciales. Si el dueño ya no tiene acceso a la
conexión o ésta se eliminó, la actualización falla con un aviso claro y las versiones existentes se conservan. Lo mismo
vale para el nodo «Actualizar cápsula» de las automatizaciones y para `refresh_capsule` en el MCP.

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

**Desde la propia app, sin pasar por esta página**: en **Carga de datos → Fuentes**, la tarjeta **Cápsulas** abre
«Cargar cápsulas» (`frontend/js/capsule-picker.js`): la lista de tus cápsulas con buscador, filtro (todas, mías,
compartidas, organización, certificadas) y **Vista previa** de cada una. Marca una o varias y pulsa **Cargar N cápsulas**:
cada una queda como tabla alimentada por su cápsula y el script recibe un bloque por tabla en su propia pestaña
(`CREATE TABLE … AS SELECT … FROM read_file('capsule://Nombre');`), con una sola versión nueva del script. Las tarjetas
avisan si la cápsula ya está en la app o si su nombre reemplazará una tabla. Endpoint:
`POST /apps/{id}/capsules/load {capsules:[{id (o nombre), table_name?}]}` → `{loaded, errors, script_note, message}`.

**El script manda**: si se borra la pestaña de la cápsula y se ejecuta el script, la tabla se retira del modelo (con
respaldo); si el script tiene una sentencia `read_file('capsule://…')` y la tabla no existe, la carga la crea desde la
cápsula. Cuando una versión nueva de la cápsula trae columnas distintas, el bloque de cada app se pone al día si es la
lista que escribió el sistema; un `SELECT *` las recoge solo y un SELECT personalizado se respeta.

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

Plantillas **«Cápsula → reentrenar modelo de ML»** (al publicar una versión vuelve a entrenar el experimento y avisa
la métrica nueva frente a la anterior) y **«Cápsula → resumen de un agente de IA»** (un agente la analiza y deja el
resumen en la campana). Desde la pestaña **Usar en… → Automatizar** se abren con la cápsula ya elegida.

| Nodo | Qué hace |
|---|---|
| **Analizar cápsula** | Filtra, agrupa (hasta 3 campos) y calcula `count`, `sum`, `avg`, `min`, `max` o `distinct`. Devuelve un registro por grupo, con su % del total. |
| **Reentrenar modelo de ML** | Repite la última ejecución de un experimento (mismo algoritmo y parámetros) con los datos actuales de su app o cápsula. Devuelve `metric_name`, `metric_value`, `previous_metric` y `metric_change`. |
| **Agente de IA** con «Cápsula que puede analizar» | El agente recibe los campos y estadísticas de la cápsula y puede pedir agrupaciones con la herramienta `capsula`. |

### Analizar

La pestaña **Analizar** del detalle agrupa y calcula sobre la versión actual sin cargarla en ninguna app: agrupar
por uno o dos campos, una medida (conteo, suma, promedio, mínimo, máximo o valores distintos), un filtro de igualdad
y cuántos grupos mostrar. Cada fila trae una barra proporcional y su % del total. Usa el mismo motor
(`CapsuleQuery`) que los agentes, las automatizaciones y el MCP, así todos obtienen las mismas cifras.

### Una cápsula en toda la plataforma

La pestaña **Usar en…** reúne los accesos directos:

| Acceso | Qué hace | Requiere |
|---|---|---|
| **Cargar en una app** | Tabla alimentada por la cápsula (ver arriba). | `data:upload` |
| **Entrenar un modelo de ML** | Crea un experimento cuya fuente es la cápsula y abre el estudio. | `ml:train` |
| **Preguntar a un agente** | Abre (o crea) tu «Analista de cápsulas» con la primera pregunta escrita. | `agents:build` |
| **Automatizar** | Abre una de las plantillas de arriba con la cápsula elegida. | `flows:edit` |

Debajo lista las apps que la usan y los **experimentos de ML que entrenan sobre ella**.

**Machine Learning.** Un experimento puede tener como fuente la tabla de una app o una cápsula (**Experimentos de
ML → Nuevo experimento → Fuente de los datos**). Con una cápsula entrena siempre sobre su versión más reciente y
respeta los tipos que fijó la cápsula. Solo quien puede ver la cápsula ve, abre o entrena el experimento.

**Sin aplicación por defecto.** Con fuente «Cápsula», el modal muestra el campo fijo **Aplicación: Ninguna (el análisis
queda en la cápsula)** y, opcionalmente, **Publicar resultados en una app** (primera opción «Ninguna»). El estudio
también muestra «Aplicación: Ninguna» junto a la cápsula, y las métricas, gráficos y ejecuciones se ven completos sin
ninguna app. Llevar el análisis a una app es **opcional**: el botón **Llevar el análisis a una app** (en lugar de
«Asociar a…») abre un modal con el selector de app, sin preselección y con «Elige una aplicación» como primera opción,
y crea la tabla `ML_…` (con las columnas de la cápsula) y una hoja nueva. La app elegida al crear el experimento es solo
una preferencia del navegador (`localStorage`, clave `protheo.exp.app.<id del experimento>`) que se preselecciona en
ese modal; no se guarda en la base de datos. Si la cápsula se elimina, el experimento conserva sus ejecuciones y avisa
que perdió su fuente.

**Agentes.** La herramienta **Analizar cápsulas** (`capsulas`) lista las cápsulas que puede ver quien conversa,
describe una (campos, tipos, distintos, mínimos, máximos y valores frecuentes) y la filtra, agrupa y calcula. No
necesita aplicación, así que la plantilla **Analista de cápsulas** funciona sin app. Respeta el acceso de cada
cápsula y oculta datos personales si el agente tiene activa esa protección.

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
- `ml_experiments.capsule_id` (migración `20261205000000_capsulas_ml`): fuente del experimento. `app_id` pasa a ser
  opcional; si se borra la cápsula, `capsule_id` queda vacío (`ON DELETE SET NULL`).
- `capsules.source_conn_id` y `capsules.source_params` (migración `20261206000000_capsulas_conexion`): cápsulas con
  `source_kind = 'connection'`. `source_conn_id` apunta a `data_connections` (`ON DELETE SET NULL`: si se borra la
  conexión la cápsula conserva sus versiones y su origen aparece como «eliminada»); `source_params` guarda en JSON los
  parámetros de la extracción (`table`/`query`/`key`, `database`, `mode`, `limit`, `transform`), nunca credenciales.
- Archivos en `<data-dir>/capsules/<id>/v<n>.pcap`, escritos de forma atómica (archivo temporal y renombre).
- Se conservan 10 versiones; las anteriores se borran con su archivo.
- El vínculo con las apps reutiliza `table_sources` con `connector = 'capsule'` y `conn_id = <id de la cápsula>`.

### Clases

| Clase | Rol |
|---|---|
| `CapsuleFormat` | Escritura y lectura del `.pcap`. |
| `CapsuleRepository` | Metadatos, archivos, versiones, accesos y nivel de acceso (`level`: ninguno, ver, editar, gestionar). |
| `CapsuleService` | Crear (desde tabla con su preparación, desde archivo, o desde una conexión con `Extraction.load`), actualizar, propagar, restaurar, cargar en una app, compartir, certificar, borrar y calcular el público. Perfila cada columna. |
| `CapsuleQuery` | Motor de análisis: filtros, condiciones, agrupación (hasta 3 campos), medidas y % del total. Lo comparten la API, los agentes, las automatizaciones y el MCP. |
| `CapsuleController` | `/api/v1/capsules/**`, incluido `POST /{id}/query` (requiere solo `capsules:view`). |
| `ExperimentController` | Experimentos de ML con fuente cápsula (`capsuleId`), `train`, `retrain` y `POST /ml/experiments/{id}/retrain`. |
| `AgentService` | Herramienta `capsulas` y plantilla `capsules` («Analista de cápsulas»). |
| `AppCapsuleController` | `/api/v1/apps/{appId}/capsules` (cargar y listar dentro de una app). |
| `ScriptController` | Recarga las tablas alimentadas por una cápsula y las muestra como `LOAD * FROM [capsule://…]`. |
| `FlowCatalog` / `FlowEngine` / `FlowService` | Nodos de automatización y disparador por evento `AutomationEvents.CapsuleRefreshed`. |

### Permisos

| Permiso | Uso | Roles de fábrica |
|---|---|---|
| `capsules:view` | Ver las cápsulas a las que tiene acceso y cargarlas en sus apps. | Administrador, Desarrollador, Visualizador |
| `capsules:create` | Crear, actualizar, restaurar y borrar (según su nivel en cada cápsula). | Administrador, Desarrollador |
| `connections:use` | Además, necesario para crear una cápsula desde una conexión (y verla como origen en el modal). | Según el rol (ver Configuración › Roles) |
| `capsules:share` | Compartir y cambiar la visibilidad (si es su dueño). | Administrador, Desarrollador |

Cargar una cápsula en una app exige además `data:upload` y poder modificar la app según su espacio y su rol (una copia publicada es de solo lectura; ver [24](./24-espacios-y-publicacion.md)). Al eliminar a un
usuario, sus cápsulas pasan a quien lo elimina.

### API

Ver [`../api-referencia.md`](../api-referencia.md#cápsulas). MCP: `list_capsules`, `get_capsule`, `create_capsule`,
`create_capsule_from_file`, `create_capsule_from_connection`, `refresh_capsule`, `upload_capsule_version`, `preview_capsule`, `list_capsule_versions`,
`restore_capsule_version`, `load_capsule_into_app`, `load_capsules_into_app` (varias a la vez), `list_app_capsules`, `update_capsule`, `capsule_share_targets`,
`share_capsule`, `capsule_audience`, `certify_capsule`, `delete_capsule` y `query_capsule` (analizar). Integración:
`create_experiment` acepta `capsuleId`, `retrain_experiment` reentrena, `agent_chat` usa la herramienta `capsulas` y
`list_flow_nodes` incluye «Analizar cápsula» y «Reentrenar modelo de ML».

## Archivos

`frontend/pages/capsulas.html`, `frontend/js/capsulas.js`, `frontend/css/capsulas.css`,
`backend: capsule/*.java`, `database/prisma/migrations/20261204000000_capsulas/`, `20261205000000_capsulas_ml/`, `20261206000000_capsulas_conexion/`.
Integración: `ml/ExperimentController.java`, `agent/AgentService.java`, `flow/FlowCatalog.java`, `flow/FlowEngine.java`,
`flow/FlowService.java`, `frontend/js/experimentos.js`, `experimento.js`, `agentes.js`, `flows.js`.
