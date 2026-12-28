# Módulo: Carga de datos

Edición del **script de carga** y subida de archivos. Equivale al "Editor de carga de datos" de Qlik Sense. En el menú
de la app se llama **Carga de datos** (antes «Script de datos», y antes «Editor de carga de datos»); la ruta sigue siendo
`app.html?app=…#editor`.

> **Lenguaje**: el script se escribe en **SQL** (`CREATE TABLE t AS SELECT … FROM ( consulta ) AS origen`, comentarios `--`). La sintaxis anterior (`LOAD … FROM`) sigue funcionando; la etiqueta junto al editor muestra el lenguaje y el botón **Convertir a SQL / a sintaxis anterior** traduce el script (`POST /script/convert`). Detalle en [19 · SQL, formato e IA](./19-sql-formato-ia.md).

> **Solo carga.** Esta pantalla y sus asistentes eligen *qué* traer (hojas, tablas, cantidad de filas, modo de
> extracción). No transforman: tipos, renombres, limpieza y columnas nuevas serán del item **Preparar datos** (ver
> «Transformaciones escondidas» abajo).

## A nivel de usuario
- Un editor de código (CodeMirror) con el script de la app, dividido en **secciones** (pestañas `-- #pestaña Nombre`).
- Panel "Fuentes": subir Excel/CSV (arrastrar o seleccionar), incluir script, y **Conexiones de datos** (crear/usar conexiones reales).
- Botones: **Cargar datos** (ejecuta el script y reconstruye el modelo, mostrando el progreso en un modal), **Ver vista previa**, **Guardar script**, **Historial**, **Depurar**.
- **Cada tabla cargada queda en su propia sección**, con el nombre de la hoja (libro de Excel) o de la tabla (conexión),
  añadida al final del script. Las secciones existentes no se tocan; si la tabla ya tiene un bloque de carga en alguna
  sección se pregunta: reemplazar solo ese bloque, añadir otra sección igualmente o no tocar el script. Se guarda una
  versión nueva en el historial.
- El **asistente "estrellita"** aquí es un *ingeniero de datos*: propone el modelo (estrella/copo/araña), llaves y script.

### Libro de Excel: ventana «Seleccionar datos» con todas las hojas
Al subir un `.xlsx`, `.xlsm`, `.xlsb` o `.xls` se abre una ventana con **todas las hojas del libro**:

| Columna | Qué es |
|---|---|
| Casilla | Marca la hoja para cargarla (por defecto la primera; «Todas» / «Ninguna»). |
| Hoja, Filas, Columnas | Nombre y tamaño. En `.xlsx`/`.xlsm` es la dimensión que declara Excel (`≈`, puede contar filas vacías al final y la fila de encabezados); en `.xls` se cuentan las filas con datos; en `.xlsb` sale «—». |
| Nombre de la tabla | Por defecto `libro_hoja` (o el nombre del archivo si el libro tiene una sola hoja). Si ya existe en la app o se repite, se marca en rojo y «Confirmar carga» queda deshabilitado con el motivo. |
| Fila de encabezados | Por hoja, como en Qlik. Vacía = primera fila con datos. También se elige con clic en una fila de la vista previa. |

Debajo, la **vista previa** (30 filas con su número de fila) de la hoja enfocada (clic en su fila). **Confirmar carga**
crea una tabla por hoja marcada y una sección de script por hoja. Una hoja que falla (vacía, por ejemplo) no impide las
demás: el mensaje dice cuál no se cargó y el libro queda 30 minutos en el servidor para reintentar.

### Conexiones (Athena, JDBC, S3): asistente «Seleccionar datos»
El asistente muestra solo la interfaz de carga: base de datos (Athena), lista de tablas **con casilla** (se pueden marcar
varias; «Todas las visibles» / «Ninguna»), **Extracción** (Parcial, Muestra aleatoria, Todo; en Athena también Big data y
Consulta directa) con su cantidad de filas, consulta SQL propia opcional y una **vista previa mínima** (clic en el nombre de
una tabla o «Validar extracción»: 50 filas reales, sin editar). **Confirmar carga** trae cada tabla marcada con el mismo
modo (una detrás de otra; big data en segundo plano) y deja una sección de script por tabla. Una consulta SQL propia es
una sola tabla.

## A nivel visual
- Layout: editor (centro) con pestañas de secciones encima, cajón «Fuentes», sin bandeja inferior: el registro de cada ejecución queda en «Historial» y los datos se revisan en Preparar datos. Comentarios siempre con `--` (botón `--` / Ctrl+/). En DataFiles, «Crear cápsula» abre el asistente de nueva cápsula.
- **Modal de progreso de carga**: pasos del motor, tarjetas por tabla y, si hay error, el detalle dentro del modal.
- Ventana de hojas: `q-modal` (`frontend/css/model.css`, clases `xl-pick*`, `xl-sheets*`). Asistente de conexiones:
  `frontend/css/editor.css` (`ed-ds-*`, casillas `ed-ds-pick`).

## Subida de archivos: formatos, límites y memoria

**Formatos** (los mismos en Tablas y campos → Agregar datos, Carga de datos → Seleccionar datos, «De archivo a tablero»,
cápsulas y el MCP; regla común en `frontend/js/upload-file.js`):

| Formato | Lectura | Límite |
|---|---|---|
| `.xlsx`, `.xlsm` | Apache POI en modo SAX (`XSSFReader`) sobre el archivo en disco, fila a fila | 1 GB |
| `.xlsb` (Excel binario) | POI `XSSFBReader` + `XSSFBSheetHandler`, registro a registro | 1 GB |
| `.xls` (Excel 97-2003, máx. 65.536 filas) | POI HSSF (este formato binario no se puede leer por partes) | 50 MB |
| `.csv`, `.tsv`, `.txt` | Commons CSV en streaming; separador detectado (`,` `;` tabulador `|`), UTF-8 | 1 GB |

- **Macros**: las de un `.xlsm`/`.xlsb` **nunca se ejecutan**. Solo se lee el XML (o los registros binarios) de la hoja
  elegida, los textos compartidos y los estilos; el `vbaProject.bin` no se abre. Las fórmulas entregan su último valor
  calculado (el que guardó Excel).
- El formato se detecta por el contenido, no por la extensión: un `.xls` que en realidad es `.xlsx`, uno protegido con
  contraseña o una página HTML renombrada dan un mensaje claro.
- Valores: números sin formato de visualización (moneda, %), fechas en ISO (`2024-01-31`, `2024-01-31 08:30:00`), errores
  de Excel (`#N/A`, `#DIV/0!`) vacíos, encabezados vacíos → `Campo N`, repetidos → `Nombre_2`.
- Lo que **sí** ocupa memoria: la tabla de textos compartidos del libro (`ReadOnlySharedStringsTable`), que POI carga
  entera. Un libro con millones de textos distintos puede quedarse sin memoria; el error lo dice y sugiere CSV.

**Límite de 1 GB por archivo**, en tres capas: el navegador avisa antes de subir (`checkDataFile`), Spring lo impone
(`spring.servlet.multipart.max-file-size: 1GB`, `max-request-size: 1040MB`; al pasarse responde 413 con mensaje en
español, `config/UploadLimitAdvice`) y `TableIngest.check` lo vuelve a validar. No hay nginx ni proxy delante: Docker
publica directamente el 8080 de Tomcat (`docker-compose.yml`). Si se pone un proxy delante (nginx, ALB), debe permitir
cuerpos de 1 GB (`client_max_body_size 1040m;`) y un tiempo de espera de varios minutos. Las cápsulas siguen en 50 MB
porque guardan la tabla entera en memoria.

**Sin saturar el servidor** (`engine/TableIngest.java`):
1. Tomcat escribe la subida directo a disco (`file-size-threshold: 0`, carpeta `{data-dir}/_uploads`), nunca en RAM.
2. Las filas se escriben a un CSV temporal a medida que se leen.
3. Hasta 6 millones de celdas (filas × columnas, `DATASENSE_UPLOAD_BIG_CELLS`) la tabla queda como tabla normal. Más
   grande, DuckDB convierte el CSV a Parquet y queda como **tabla grande** (`{tabla}.big/`, igual que las cargas big data
   de Athena): los gráficos, KPI y filtros se calculan sobre todas las filas en disco y en memoria solo vive una muestra de
   20.000 filas. El umbral se evalúa **por hoja**: en un libro, cada hoja elegida decide por sí sola.
4. Una sola conversión a la vez en todo el servidor (`DATASENSE_UPLOAD_CONCURRENT`, por defecto 1); las demás esperan en
   cola. Varias hojas de un libro se convierten una detrás de otra. Antes de empezar se comprueba que haya en disco al
   menos 3 veces el tamaño del archivo.
5. Los temporales se borran al terminar; un libro subido para elegir hojas vence a los 30 minutos; al arrancar se vacía
   `_uploads`.
6. Contar filas y columnas de cada hoja no lee los datos: en `.xlsx`/`.xlsm` solo se lee la etiqueta `<dimension>` del
   inicio del XML de cada hoja (`ExcelStream.sheetInfo`).

**Espacio de cada app**: `GET /apps/{appId}/storage` → `{bytes, upload_limit_bytes, tables:[{id, name, kind, bytes}]}`.
La tarjeta **Espacio en disco** de Tablas y campos lo muestra. El límite de 1 GB es por archivo, no por app.

### Endpoints
| Método y ruta | Qué hace |
|---|---|
| `POST /apps/{id}/tables/inspect` (multipart `file`) | Sube el libro sin crear tablas. Devuelve `{upload_id, filename, size, sheets, sheet_info:[{name, rows, columns, exact}], sheet, rows:[{row, cells}], max_columns}`. |
| `POST /apps/{id}/tables/inspect/{uploadId}` `{sheet}` | Vista previa de otra hoja. |
| `POST /apps/{id}/tables/inspect/{uploadId}/load` `{sheets:[{sheet, header_row?, name?}]}` | **Carga varias hojas**, una tabla por hoja. Devuelve `{tables:[{sheet, table, script}], errors:[{sheet, message}]}`; `script` es el bloque sugerido (`-- #pestaña <hoja>` + `CREATE TABLE … read_file('lib://DataFiles/<tabla>.csv')`). Descarta el libro si todas cargaron. |
| `DELETE /apps/{id}/tables/inspect/{uploadId}` | Descarta el libro subido. |
| `POST /apps/{id}/tables` (multipart `file` **o** `upload_id`, `sheet?`, `header_row?`) | Una sola tabla (CSV, o una hoja). |

## Una sentencia = una tabla; nombre repetido = error
Como en Qlik, cada `CREATE TABLE nombre AS SELECT … FROM …;` del script produce **su propia tabla**, aunque lea el mismo
archivo que otra. Duplicar un bloque con otro nombre (y, por ejemplo, un `CASE WHEN … AS riesgo`) crea una tabla nueva.

- **Motor** (`ScriptController.runAs` → `buildScriptTables`): la carga recorre las **sentencias** del script
  (`ScriptSql.statements`), no solo las filas de `tables`. Una sentencia sin tabla en el modelo se construye: se lee su origen,
  se aplica el SELECT con `DataTransform` (el mismo motor de Preparar datos y de las conexiones), se registra con
  `TableRepository.createTable` (origen «Script SQL»), `TableStore.save` y perfiles de columnas. En cada recarga las tablas
  de origen «Script SQL» se recalculan desde su sentencia, en el orden del script (una puede leer otra creada antes).
  Los campos calculados se reaplican también a ellas (`withCalculated`), al final de la cadena de sentencias de la tabla.
- **Dónde va lo insertado (sin preguntar)**: al cargar o insertar desde un archivo, una conexión (normal, big data o
  directa) o con «Insertar script», el bloque va a la **pestaña activa**: si está vacía (primera carga, o una «Hoja 2» recién
  creada) la llena; si ya tiene script, queda **debajo** automáticamente (`addSections` y `addBlock` con `planInsertion`).
  Ya no existe la ventana «¿Dónde pongo la tabla?». Solo se pregunta si la tabla ya tiene un bloque en el script
  (`askExisting`: reemplazar, añadir igualmente o no tocar). Al cargar una cápsula en una app con script guardado, su bloque
  (`CREATE TABLE t AS SELECT campos FROM read_file('capsule://c');`) se añade en una pestaña propia, para que la carga
  siguiente no la retire.
- **Campos explícitos**: al subir un archivo, cargar hojas de Excel o insertar desde una conexión, el bloque lista todos los campos reales
  (`SELECT "id", cliente, monto, … FROM read_file(…)`, con comillas dobles cuando el nombre lo pide), no `SELECT *`
  (`fileBlock` en app-editor.js, `DataController.sheetScript`). Los scripts con `SELECT *` siguen funcionando.
- **El bloque de un archivo manda**: `CREATE TABLE t AS SELECT … FROM read_file('lib://DataFiles/t.csv')` se ejecuta sobre
  el dato de origen del archivo (`{tabla}.raw`, copia intacta que se guarda la primera vez), así que editar el SELECT
  (renombrar con `AS`, `CAST`, `TRIM`, `WHERE`…) cambia la tabla al ejecutar. Preparar datos escribe en este mismo bloque
  (ver [28](./28-preparar-datos.md)).
- **Motor SQL completo** (`engine/connect/ScriptDuck.java`, DuckDB en memoria): ejecuta las sentencias con `JOIN`,
  `GROUP BY`, `ORDER BY`, `HAVING`, `PIVOT`/`UNPIVOT`, `UNION`, `QUALIFY`, funciones de ventana y las que leen su propia
  tabla (`CREATE OR REPLACE TABLE t AS SELECT *, expr AS x FROM t;`). Ve solo las tablas del modelo; `CAST` se ejecuta como
  `TRY_CAST` (un valor que no se convierte queda vacío).
- **Orígenes**: `read_file('lib://DataFiles/x.csv')` (tabla `x` del modelo), `FROM otra_tabla` (tabla del modelo o creada antes
  en el script, como RESIDENT), una cápsula (`read_file('capsule://nombre')`) y una conexión. Admite `*`, `*, expr AS campo`,
  alias, `CASE WHEN`, `WHERE` y las funciones comunes. El comentario `#calculados` no se ejecuta.
- **Sentencias contra una conexión (todos los conectores)**: `USE CONNECTION 'c'; CREATE TABLE x AS SELECT … FROM …;` se
  ejecuta en la conexión `c` (SQL Server directo o vía gateway, Postgres, MySQL/MariaDB, Oracle, Redshift, Athena), buscada por
  nombre entre las propias y las compartidas con quien ejecuta (`ScriptController.buildRemote`). Va a la conexión si el `FROM`
  es una consulta entre paréntesis (`FROM ( SELECT … ) AS origen`, el bloque que escribe el asistente) o una tabla que no es del
  modelo ni se crea antes en el script (`FROM dbo.clientes`). Con `FROM ( … ) AS origen` la consulta interna va al conector y el
  SELECT exterior (renombres, `CASE WHEN`, `WHERE`) se aplica en ZENTRA; con `FROM` una tabla remota o con `JOIN`, `GROUP BY`…
  el SELECT completo va tal cual al conector (en el dialecto de ese origen).
  La tabla nueva se crea con su origen (`table_sources`, parámetros con `from_script: true`) y en cada carga se vuelve a traer
  desde su sentencia: editar la consulta interna o el SELECT exterior cambia la tabla. Las tablas registradas desde Conexiones
  realizadas también se recargan desde su bloque (se conservan su modo y límite; la consulta guardada solo se sustituye si se
  editó en el script). Duplicar un bloque con otro nombre y un `CASE WHEN … AS riesgo` crea otra tabla.
- **`#bigdata` y `#directquery` en un bloque nuevo**: la marca (antes o después del `USE CONNECTION`) hace que la sentencia
  encole la carga big data (`BigLoadService`: UNLOAD a Parquet en Athena, cursor a CSV→Parquet en SQL Server) o registre la tabla
  en consulta directa (`DirectLoadService`, solo Athena), en ambos casos con **el SELECT completo de la sentencia** (incluido el
  `CASE WHEN`, que se ejecuta en el origen). El log lo dice: «Tabla X: carga big data en segundo plano desde «c»…; la tabla
  aparece en el modelo al terminar». Las tablas big data o directas creadas desde Conexiones realizadas siguen su recarga de
  siempre con sus parámetros. Una recarga big data que reemplaza su tabla mientras corre la carga ya no da error. El script ya no lleva pestañas documentales
  («Preparar datos» con `#preparar`, «Modelado de datos» con `#modelo`): si un script guardado las trae, `PUT /script` quita
  esos bloques y la pestaña que quede vacía (`ScriptMirror.stripDocBlocks`).
- **Nombre repetido = error**: si dos `CREATE TABLE` usan el mismo nombre (sin distinguir mayúsculas, en cualquier pestaña),
  «Ejecutar script» no ejecuta nada ni retira nada y responde 400: «La tabla «X» se crea dos veces: líneas 3 y 9 (pestaña
  «Hoja 2»). Cambia el nombre de una de ellas.» (`ScriptSql.duplicateError`). `CREATE OR REPLACE TABLE` explícito sobre una
  tabla creada antes sí se permite. Al guardar, `PUT /script` guarda el borrador y devuelve el mismo texto en `warning`.
- **Editor**: `duplicateTables()` (app-editor.js) marca en rojo las dos líneas y avisa en la barra de estado mientras se
  escribe o pega, sin bloquear la escritura.
- La retirada de tablas que ya no están en el script y la regla «si el script no se interpreta entero no se retira nada» no
  cambian; las tablas de «Unificar» (Preparar datos) no se retiran.

## Tablas que ya no están en el script (huérfanas)
Como en Qlik, **ejecutar el script reconstruye el modelo desde lo que el script define**. Una tabla del modelo cuyo bloque se
borró del script (o se vació el script) es **huérfana** y se retira del modelo al ejecutar.

- **Qué cuenta como «el script la produce»**: `OrphanTables.produced(script)` pasa el script a la sintaxis interna
  (`ScriptSql.toNative`) y toma cada cabecera `[tabla]:` y cada `LOAD … FROM [archivo]` sin etiqueta (Excel, CSV, conexión,
  big data `-- #bigdata` y consulta directa `-- #directquery` producen la misma cabecera). Si el script tiene sentencias
  pero no se reconoce ninguna tabla, no se retira nada.
- **Solo lo que el script manejaba**: una tabla es huérfana si el script guardado no la produce **y** alguna versión
  guardada del script sí la producía (`script_versions`; el primer guardado registra como v1 el script auto-generado). Una
  tabla subida desde Tablas y campos sin tocar el script nunca se retira sola. Nunca se tocan tablas de otras apps.
- **Cuándo**: `POST /script/run` no recarga las huérfanas y, al final, las retira salvo que haya una carga big data en
  curso de esas mismas tablas. Una `ADVERTENCIA` de **otra** tabla (una conexión caída, un archivo que falta, una cápsula
  sin acceso) ya no las mantiene vivas: antes bastaba un aviso cualquiera para que la tabla quitada siguiera en el modelo y
  las hojas siguieran mostrando sus datos. El resultado trae `retired:[…]` y el log la línea «Tablas retiradas porque ya
  no están en el script: X, Y (respaldo en …)».
- **Eliminar una tabla desde Tablas y campos** (`DELETE /apps/{id}/tables/{tableId}`) hace lo mismo que retirarla: respaldo
  en `backups/tablas-retiradas/`, borra sus datos en disco y todo lo que dependía de ella, y **quita su bloque del script**
  (versión nueva). Antes solo borraba la fila y dejaban huérfanos el CSV, el origen de la cápsula y el bloque del script,
  que la volvía a buscar en la siguiente carga. Si otra tabla del script la lee, responde 409.
- **Cápsulas**: una sentencia `read_file('capsule://Nombre')` cuya tabla no existe la crea la carga desde la cápsula.
- **Qué se retira**: la fila de `tables` y sus `columns`, `calculated_fields`, `field_overrides` (preparación de campos),
  `table_prepare` (pasos de Preparar datos),
  `table_sources`, `associations` de la tabla, notas de tabla y de columna, y del documento del Modelado sus relaciones,
  enlaces y posición (`DataModelService.forgetTables`).
- **Respaldo recuperable**: antes de borrar nada, `OrphanTables.backup` crea
  `{data-dir}/backups/tablas-retiradas/{appId}/{fecha}_{tabla}_{tableId}/` (en Docker: `backend-springboot/data/backups/…`)
  con `manifest.json` (todas las filas de la base anteriores) y **mueve** ahí los archivos de datos (`{id}.csv`,
  `{id}.big/`, `{id}.direct/`), comprobando que llegaron. Si el respaldo falla, la tabla no se retira y el log lo dice.
  Para restaurar a mano: devolver los archivos a `{data-dir}/tables/{appId}/`, reinsertar las filas del manifiesto y
  recuperar la sección en el historial de versiones del script. Los respaldos no se borran solos.
- **Avisos en la interfaz**: al eliminar una pestaña que carga tablas, la ventana dice cuáles se retirarán; la ventana
  **Guardar script** lista las tablas que el texto ya no produce; **Ejecutar script** pide confirmar («Se retirarán tablas
  del modelo») cuando hay huérfanas, y el modal de progreso y el historial de ejecuciones dicen cuáles se retiraron. En
  **Tablas y campos** un aviso amarillo lista las huérfanas con el botón **Retirar del modelo** (ventana `q-modal`).
- Endpoints: `GET /apps/{id}/script/orphans` → `{orphans:[{id,name}], count}`; `POST /apps/{id}/script/orphans/retire`
  `{tables?}` → `{retired, errors, backup_dir, message}`. MCP: `list_orphan_tables`, `retire_orphan_tables`.

## Volver a subir el mismo archivo (columnas nuevas, quitadas o renombradas)
Subir un Excel o CSV con el **mismo nombre de tabla** (desde DataFiles o Tablas y campos) ya no crea una segunda tabla
«ventas» ni un segundo `CREATE TABLE ventas`: **reemplaza la tabla en el sitio** (`DataController.replaceExisting`). La
tabla conserva su id, así que hojas, campos calculados, preparación de campos y relaciones siguen enganchados. El script se
pone al día como en Qlik (`engine/connect/ScriptColumns.sync`):

- `SELECT *`: la columna nueva entra sola; el script no cambia.
- Lista de campos que escribió el sistema (solo nombres, exactamente las columnas del archivo anterior y `read_file` de su
  propio archivo): se reescribe con las columnas nuevas y queda una versión del script «Se volvió a cargar …».
- SELECT personalizado (renombres, expresiones, filtros, pasos de Preparar datos): se respeta; las columnas nuevas no
  entran solas y la respuesta lo avisa. Si el SELECT, otra tabla del script o un paso de Preparar datos usa una columna que
  ya no viene, responde **409** con el nombre de la columna y no cambia nada.

Antes de reemplazar, el dato anterior (`{id}.csv` y `{id}.raw`) y el script quedan en
`{data-dir}/backups/tablas-reemplazadas/{appId}/{fecha}_{tabla}_{id}/` con `manifest.json` (columnas antes y después). Si
algo falla a mitad, se restaura el dato anterior. Una tabla grande (Parquet) se retira con respaldo y se crea de nuevo.
La respuesta de `POST /tables` y de cada hoja de `POST /tables/inspect/{id}/load` trae `replaced`, `columns_added`,
`columns_removed`, `script_updated`, `script_notes` y `backup`. La ventana «Seleccionar datos» avisa «Reemplazará la tabla …»
y el editor vuelve a leer el script del servidor para mostrar la columna nueva. Las tablas que no vienen de un archivo
(cápsula, conexión, sentencia del script) no se pisan: 409 «elige otro nombre».

## Pestañas = secciones (por qué se duplicaban)
El editor guarda el script entero en `full` y CodeMirror solo muestra el tramo de la pestaña activa (`showSection`,
`loadFull`, `getCode` recompone). Antes, el editor era un único texto y las pestañas solo movían el cursor; además, al
cargar una hoja con el script aún **auto-generado**, el editor releía `GET /script`, que el servidor genera desde las
tablas del modelo y ya incluía la tabla recién subida dentro de la primera pestaña: por eso la nueva pestaña mostraba
todo el script y la siguiente carga «ya existía» (misma sección repetida hasta pulsar F5). Ahora `syncFromServer` solo
parte del servidor cuando hay un script guardado por alguien, y cada carga añade una sección al final con
`insertAtCursor(…, {atEnd:true})`, sin tocar las demás. El MCP `load_workbook_sheets` lee el script **antes** de cargar
las hojas por la misma razón.

## Transformaciones escondidas (para «Preparar datos»)
El asistente de conexiones (`frontend/js/data-selector.js`) **conserva** todo el código de transformación, pero no se
muestra: la constante `TRANSFORM_UI = false` al inicio de `openDataSelector` esconde las pestañas *Transformar*, *Ver
script* y *Editar script*, el campo *Tabla destino*, el botón *Insertar script* y la cabecera editable de la vista previa
(incluir/renombrar/tipo por columna), y hace que la carga no envíe `params.transform`. Lo que debe moverse a
«Preparar datos»: `st.tf` y `colSpec`, `stepsList`, `drawTransform`, la rama transformable de `drawPreview` (`outMap`),
`retransform`/`changed` (`POST /connections/{id}/transform`), `drawScript`, `drawEdit`, `applyEditedScript`
(`parseLoadScript`), y las constantes `TYPES`, `TEXT_OPS`, `NULL_OPS`, `FUNCS`. El backend no cambió: `params.transform`
sigue aceptándose en `POST /connections/{id}/load` y en la recarga del script. Al moverlas, borrar la bandera y las ramas
`if (!TRANSFORM_UI)`.

## A nivel de desarrollo
- Frontend: `frontend/js/app-editor.js`.
  - `doUpload()` → `loadDataFile()` de `upload-file.js` (valida, abre `openWorkbookPicker` para libros y llama
    `POST /tables/inspect/{id}/load`) → `addSections()`.
  - `addSections(entries)`: cada tabla va debajo del código de la pestaña activa (`planInsertion`, que solo inserta),
    `askExisting()` si la tabla ya tiene bloque (`findTableBlock` en todo el script), y una versión con `PUT /script`.
  - Conexiones: `openDataSelector` → `loadMany` → `doLoadConnections(conn, paramsList)` → `loadOneTable` (normal/directa)
    o `bigLoadOne` (big data por segmentos) por tabla → `addSections`.
  - Otros: `getCode()/setCode()`, `saveScript()` (`PUT /script`), `runNow()` (`POST /script/run`), `renderConnections()`.
- Backend:
  - `ScriptController` — `GET/PUT /script`, `POST /script/run`. Genera el script por defecto desde las tablas y refleja los field-overrides (alias `AS`, omite ocultos).
  - `DataController` — `POST /tables`, `/tables/inspect`, `/tables/inspect/{id}/load` (`loadSheets`, `sheetScript`), `GET /storage`.
  - `TableIngest` — subida a disco, cola de conversión, paso a tabla grande; `ExcelStream` lee Excel en streaming
    (SAX/XSSFB/HSSF) y `sheetInfo` da filas y columnas por hoja; `TableReader` lee CSV/TXT/TSV y normaliza encabezados.
  - `TableStore` — materializa/lee los CSV; `BigTables.ingestCsv` convierte a Parquet las tablas grandes.
- MCP: `inspect_workbook` (lista las hojas con filas y columnas) y `load_workbook_sheets` (carga las hojas elegidas y
  añade una sección de script por hoja). Ver [10 · MCP](./10-mcp.md).

## Archivos
`frontend/js/app-editor.js`, `frontend/js/data-selector.js`, `frontend/js/upload-file.js`, `frontend/css/editor.css`,
`frontend/css/model.css`, `backend: web/ScriptController.java`, `web/DataController.java`,
`engine/Profiler.java`, `engine/TableReader.java`, `engine/ExcelStream.java`, `engine/TableIngest.java`, `engine/TableStore.java`,
`config/UploadLimitAdvice.java`.


## Herramientas de la barra (actualización)

- **Scroll**: el script ocupa el alto disponible y se desplaza dentro del editor (la rejilla usa `grid-template-rows: minmax(0, 1fr)`).
- **🔍 Buscar en todo el entorno** (`Ctrl+F`, `js/editor-search.js`): busca una palabra, sin distinguir mayúsculas ni tildes y también parecidas («cedla» → «CEDULA»), en el script, tablas y campos del modelo, notas para agente, hojas y conexiones. Un resultado del script salta a la línea y la resalta.
- **// Comentar** (`Ctrl+/`): comenta o descomenta las líneas seleccionadas. En las tablas cargadas por conexión, un campo comentado dentro de su `LOAD` **no se carga** al pulsar *Cargar datos*: `ScriptController.run` interpreta el bloque de cada tabla (`DataTransform.parseBlock`) y aplica columnas excluidas, renombres `AS`, `WHERE` y `DISTINCT`; las excluidas se conservan para volver a incluirlas al descomentarlas. Otros comentarios `//` son solo documentación.
- **⇥ Sangrar**: igual que antes.
- **Ver una vista previa de los datos** (`js/editor-workflow.js`): abre el **Flujo de datos**, un workflow de 5 etapas conectadas (Fuente → Extracción → Transformación → Modelo → Asociaciones) con indicadores, recorrido resaltado al pasar el cursor y, al hacer clic en una tabla, sus campos (los comentados tachados) y una muestra real de datos; «Ir al bloque en el script» salta a su `LOAD`.
- **Guardar script** (`Ctrl+S`): pide una descripción del cambio y crea una **versión** nueva (ver [13 · Versiones del script](./13-notas-agente.md)).

## Carga sin pasos técnicos y cronómetro real
- **Mensajes para la persona**: la ventana de carga y la bandeja «Resultado» pasan cada línea del motor por `friendly()`
  (`app-editor.js`): «Conectando con X y trayendo T…» → «Cargando tabla T…»; Parquet, segmentos, formato columnar, motor y
  rutas no se muestran («Trayendo los datos…», «N filas cargadas.»); líneas internas como «Script en SQL interpretado» o
  «recalculada desde su sentencia» se ocultan. Siguen las tarjetas de tabla (filas y campos), «Tus datos están listos» y los
  errores en lenguaje claro. «Ver detalle» conserva los avisos.
- **Cronómetro**: cuenta solo la carga. `confirmBox` y `askExisting` envuelven su espera en `whilePaused()`, que llama a
  `pause()` / `resume()` del progreso abierto (`progNow`): el tiempo que la persona tarda en responder no suma, ni en el
  contador ni en «duración».
