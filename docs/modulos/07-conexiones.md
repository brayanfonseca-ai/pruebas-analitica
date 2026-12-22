# Módulo: Conexiones de datos (reales)

Conectar a fuentes externas y traer datos de verdad. Catálogo amplio de conectores; S3 y Athena verificados en vivo.

## A nivel de usuario
- Asistente de conexión (desde el Editor de carga o desde el hub "Crear → Conexión de datos"): eliges un conector del catálogo, llenas sus campos, pulsas **Probar conexión** (prueba REAL) y **Crear**.
- Catálogo (~30 conectores agrupados): Almacenamiento en la nube (S3, OneDrive, SharePoint, GDrive, GCS, Azure Blob, Dropbox), Bases de datos (Athena, Redshift, RDS, DynamoDB, Postgres, MySQL, SQL Server, Oracle, Snowflake, BigQuery, Databricks, MongoDB, ODBC), APIs y web (REST, GraphQL, OData, archivo web), IA/analítica AWS (Bedrock, SageMaker, Comprehend, OpenAI, Azure OpenAI) y **MCP** (stdio / HTTP).
- **Conexiones realizadas** (panel *Añadir datos* del Editor de carga): es el stack de TODAS las conexiones creadas, en cualquier aplicación o desde el hub. Cada tarjeta muestra el conector, un resumen (base · workgroup · región, bucket, host…) y la app donde se creó. Al crear una conexión nueva aparece aquí y se abre su selector de datos.
- **Selector de datos** (ventana emergente casi a pantalla completa al pulsar una conexión, estilo Power Query):
  1. **Explorador**: bases de datos y tablas con su número de campos (Athena), tablas/vistas (JDBC) o archivos CSV/Excel (S3), con buscador.
  2. **Extracción**: desplegable **Todo** (no en Athena: allí lo cubre **Big data**) · **Parcial** (primeras N filas) · **Muestra aleatoria** (N filas al azar), con la **cantidad** libre (se oculta con Big data y con Todo, que traen todas las filas). Consulta SQL propia opcional (sección plegable).
     **Máximo por extracción: 200.000 filas** (`DATASENSE_CONN_MAX_ROWS` en `.env`). Con **Todo**, Athena y las bases SQL
     cuentan antes las filas (`SELECT count(*) FROM (…)`, segundos); si se pasan, se avisa sin descargar nada y hay que
     elegir **Parcial** o una consulta que traiga un periodo (p. ej. un año o un mes) o los datos agrupados. Motivo:
     una tabla de millones de filas tarda horas en bajar (≈ 180 MB por millón de filas con 18 columnas) y no cabe en
     la memoria del servidor. Aplica igual a las cargas en una app, a las cápsulas y al script de carga (`Extraction`).
     Si la tabla es de verdad más grande, en Athena existe la cuarta opción **Big data: toda la tabla por segmentos
     (sin límite)** (ver «Big data» más abajo): el tope de 200.000 filas **no cambia** para las demás cargas.
  3. **Validar extracción**: cuenta las filas de la extracción completa y trae una muestra REAL de 50 filas sin cargarla; los errores de la fuente se muestran tal cual (p. ej. `TABLE_NOT_FOUND`).
  4. Cuatro entornos sobre la misma extracción:
     - **Vista previa**: la muestra ya transformada. En el encabezado de cada columna: **check para incluirla o quitarla**, **nombre editable** y **tipo** (Automático, Texto, Entero, Decimal, Fecha). Las columnas quitadas quedan como chips para volver a incluirlas; se marca cuántos vacíos tiene cada columna.
     - **Transformar**: tabla de columnas con incluir, nombre, tipo, texto (recortar, MAYÚSCULAS, minúsculas), vacíos (conservar, quitar filas, reemplazar por un valor); **columnas calculadas** con expresión (`[A] + [B]`, `[Nombre] & ' ' & [Apellido]`, `If(…)`, `Round(…)`, `Year(…)`…, con botones para insertar campos y funciones); **filtro de filas**; **quitar duplicados**; y **Pasos aplicados** (cada paso se deshace con ✕).
     - **Ver script**: el bloque que se añadirá al editor, generado de lo anterior (renombres como `[CEDULA] AS [CODIGO]`, tipos con `Round(Num(…))`/`Num()`/`Text()`/`Date()`, vacíos con `Alt(…,'valor')` y `WHERE NOT IsNull(…)`, calculadas `expr AS [Nombre]`, `LOAD DISTINCT`, `SQL SELECT` solo con las columnas necesarias y con `LIMIT`/`ORDER BY rand()` según el modo).
     - **Editar script**: el desarrollador modifica el bloque a mano y **Aplicar script** lo interpreta de vuelta: el asistente, la vista previa y el SQL quedan sincronizados (también se puede cambiar el `SQL SELECT` por una consulta libre).
  5. **Cargar datos** extrae con el modo elegido, aplica las transformaciones en el motor y deja el código en el editor para empezar a modelar. **Insertar script** solo añade el bloque. La recarga del script vuelve a aplicar las mismas transformaciones.
  - Las columnas calculadas y el filtro leen los valores de origen (antes del cambio de tipo o la limpieza), como un `LOAD` de Qlik; se pueden escribir con el nombre nuevo o el de origen.
- Volver a cargar la misma tabla la **reemplaza** (no duplica). **Cargar datos** del editor (ejecutar script) **re-extrae** de la fuente las tablas que vienen de una conexión, con los mismos parámetros.

## A nivel visual
- Rejilla de conectores agrupada y buscable; iconos por tipo con color. Formulario dinámico por conector. Estados de prueba ok/err. Estilos en `frontend/css/editor.css` y `frontend/css/connections-hub.css`.

## A nivel de desarrollo
- Backend:
  - `ConnectionController` — `GET/POST /apps/{appId}/connections`, `POST …/connections/test` (prueba REAL), `POST …/connections/{id}/load` (materializa tabla; acepta conexiones de cualquier app; reemplaza la tabla si ya existe; devuelve `script`), `DELETE`.
  - `GlobalConnectionController` — `GET /api/v1/connections` (stack completo con `app_name`), `POST /connections/{id}/browse` (`{database?}` / `{prefix?}` → `{level, items}`), `POST /connections/{id}/preview` (muestra de 50 filas sin materializar + `sql` + `script`).
  - `ConnectionExecutor.browse()` (Athena: `ListDatabases` / `ListTableMetadata`; JDBC: `DatabaseMetaData.getTables`; S3: `ListObjectsV2`) y parámetro `maxRows` en `load()` para la vista previa.
  - `LoadScripts` — SQL de extracción por dialecto (modos `all`/`partial`/`sample`: `LIMIT`, `TOP`, `FETCH FIRST`, `ORDER BY rand()/random()/RAND()/NEWID()`, poda de columnas) y bloque `LIB CONNECT TO` + `LOAD` + `SQL SELECT` (o `FROM [lib://…]` para S3). Athena cita identificadores.
  - `engine/transform/DataTransform` — spec de transformaciones (`columns[{source, include, name, type, text, nulls, fill}]`, `computed[{name, expr}]`, `filter`, `distinct`): `apply()` sobre el DataFrame, `loadItems()`/`where()` para el script y `parseBlock()` para reconstruir el spec desde un script editado. `RowExpression` (expresiones por fila sin eval) y `Values` (números, enteros y fechas tolerantes a formatos). `Extraction.load()` = extraer + transformar (carga, recarga del script).
  - `POST /connections/{id}/transform` (re-aplica a la muestra sin ir a la fuente) y `POST /connections/{id}/parse-script` (script → params + transform).
  - Frontend: `frontend/js/data-selector.js` (selector) y estilos `.ed-ds-*` en `frontend/css/editor.css`.
  - Tabla `table_sources` (tabla → conexión + parámetros): `ScriptController` la usa para el script auto-generado y para re-extraer al ejecutar la carga.
  - `engine/connect/` — `ConnectionExecutor` por tipo: `S3Executor` (AWS SDK v2: HeadBucket/ListObjects/lee objeto), `AthenaExecutor` (StartQueryExecution/SELECT), `JdbcExecutor` (Postgres/MySQL/MariaDB/SQL Server/Oracle/Redshift: SELECT real), `HttpExecutor` (REST/webfile GET), y `StubExecutor` (conectores sin credenciales disponibles: error honesto, no fingido).
  - `ConnectionRepository` — enmascara secretos (claves, tokens, contraseñas) en las respuestas.
- Frontend: `frontend/js/connections.js` (catálogo + `openConnectionWizard`), `frontend/js/conn-hub.js` (desde el hub), métodos en `frontend/js/api.js`.

## Cómo se escribe la Carga de datos (como en Qlik Sense)

Insertar script y todas las cargas desde el asistente (parcial, muestra, todo, big data, consulta directa) **solo añaden**, nunca reemplazan ni borran texto:

- El bloque va a la **pestaña activa**: al final de la pestaña, o justo después de la sentencia (hasta `;` o línea en blanco) donde el usuario dejó el cursor al hacer clic o teclear. Si el cursor lo dejó el programa (al abrir, al saltar a una pestaña, tras una inserción), va al final de la pestaña. Nunca se crea una pestaña nueva ni se parte la pestaña activa.
- Las demás pestañas y los bloques de otras tablas quedan idénticos byte a byte.
- Si ya hay en **esa pestaña** un bloque de la misma tabla (`CREATE TABLE <tabla> AS …;`, con su `USE CONNECTION` y marca `#bigdata`/`#directquery`), se pregunta: **Reemplazar el bloque** (solo ese), **Añadir debajo igualmente** o **No tocar el script**. Un bloque de otra pestaña no cuenta ni se toca.
- Cada cambio se guarda como versión (Historial) con un mensaje («Insertar script de X», «Carga en consulta directa de X»…). Si había cambios sin guardar, entran en esa versión.
- El script **auto-generado** solo se refresca si el editor lo conserva intacto (no hay cambios ni script propio guardado); si no, se trata como script propio y se aplica lo anterior. El refresco del auto-generado no crea versión.
- Limitación: `USE CONNECTION` vale hasta el siguiente `USE`; un bloque insertado en medio cambia la conexión de las sentencias siguientes que no declaren la suya.
- Código: `planInsertion`, `findTableBlock`, `addBlock`, `refreshAutoIfPristine` en `frontend/js/app-editor.js`. Las plantillas de pestaña nueva (Incluir script) van al final del script.
- El asistente «Seleccionar datos» recuerda por conexión la última selección (tabla, base, extracción, destino, consulta; `localStorage ds.sel.<connId>`) y la valida al reabrir. Insertar/Cargar se deshabilitan mientras el script se recalcula tras cambiar el modo.

## Filas de una tabla en consulta directa

Al registrar la tabla se ejecuta `SELECT COUNT(*)` en Athena (`DirectQueryService.countRows`; barato en Parquet) y el resultado se guarda con fecha en `meta.json` (`rows`, `rows_at`). Si el conteo falla se conserva el último conocido y el modal dice «filas sin contar». `GET /tables` devuelve `rows` (de origen), `rows_at` y `direct`; `GET /direct/stats` y el resumen de `POST /script/run` también. «Tablas y campos» muestra «N filas en origen»; la completitud se calcula sobre la muestra local. No se usan estadísticas de Glue (requieren permisos extra). Cada «Ejecutar script» vuelve a describir y contar la tabla (con la caché de 5 min).

## Consulta directa (solo Amazon Athena)

Cuarta opción del desplegable **Extracción** en Athena: **«Consulta directa: sin descargar datos»**. Al cargar no se baja ninguna fila: se guarda el esquema (campos, tipos, claves de partición) y una muestra de 100 filas para la vista previa; cada objeto de la hoja ejecuta SQL de agregación en Athena. En el selector aparece una explicación corta de ventajas y contras, el campo *Cantidad de filas* se oculta y la pestaña Transformar avisa de que no aplica. En el script la sentencia lleva la marca `-- #directquery`; **Ejecutar script** solo actualiza el esquema. En la hoja, los objetos sobre esa tabla muestran el indicador **«Consulta directa · Athena»** (ámbar si la consulta no filtra por partición; el detalle y el coste aproximado salen al pasar el cursor y en Propiedades › Datos). Diseño, comparación con Qlik, Power BI y Tableau, costes y límites: [26-consulta-directa.md](./26-consulta-directa.md).

Backend: `engine/direct/` (`DirectSql` traduce el objeto a SQL, `DirectQueryService` aplica caché LRU, deduplicación, cola por conexión, tiempo máximo y tope de filas; `DirectTables` guarda `meta.json` en `<tableId>.direct/`), `AthenaDirectRunner` (cliente de Athena con `ResultReuseConfiguration`), `DirectLoadService` (registro de la tabla), `DirectController` (`GET /direct/stats`, `DELETE /direct/cache`) y la rama `directQuery` de `QueryController`.

## Big data: toda la tabla por segmentos (solo Amazon Athena)

Para tablas de millones de filas que no caben en una carga normal (tope de 200.000 filas por extracción).

### A nivel de usuario
- En el **selector de datos**, el desplegable **Extracción** de una conexión Athena tiene la opción
  **«Big data: toda la tabla por segmentos (sin límite)»**. En Athena **no existe la opción «Todo (sin límite)»**:
  Big data ya trae todo. Con Big data el campo *Cantidad de filas* se **oculta** (en Parcial y Muestra sigue visible).
  Al pie se lee «Se cargará: toda la tabla, por segmentos y en segundo plano».
- **Carga de datos**: la sentencia de una carga big data no lleva `LIMIT`. Va precedida de la marca
  `-- #bigdata Carga completa por segmentos (sin LIMIT)…`, que es lo que distingue una sentencia big data de un `SELECT`
  normal. Se inserta/actualiza **antes** de mostrar «Tus datos están listos» (sin esperar a reabrir el editor):
  si el script es el auto-generado se refresca entero; si es propio, el bloque de la tabla se añade (o sustituye al
  anterior de esa tabla) y, si no había cambios sin guardar, se guarda como versión nueva «Carga big data de …».
  Si cerraste la ventana de carga, el script se actualiza igual al terminar la descarga.
- **Ejecutar script** con una sentencia `#bigdata` (o sobre una tabla ya cargada como big data) **relanza la carga
  completa por segmentos** en segundo plano; nunca ejecuta un `SELECT` con límite en memoria.
- **Validar extracción** trae solo una página de 1.000 filas para revisar las columnas; la tabla completa llega al pulsar
  **Cargar datos**.
- **Los pasos de Transformar no se aplican** en big data (columnas calculadas, filtro, tipos…). Para acotar o preparar los
  datos se usa una **consulta SQL propia**, que Athena ejecuta antes de exportar.
- Al pulsar **Cargar datos** se abre la ventana **«Cargando tus datos»**. Muestra, cada 3 segundos, el paso actual de la carga:
  «En cola…», «Athena está exportando la tabla en segmentos Parquet…», «Descargando segmentos: 12 de 40 · 850 MB»,
  «Contando filas y preparando la muestra…». Al terminar: «Tabla X cargada completa: N filas en M segmentos» con una tarjeta
  de la tabla (filas y campos). Si la ventana se cierra, **la carga sigue en segundo plano** y la tabla aparece al terminar.
  Si falla, la ventana muestra «La carga no se completó» con el motivo y la tabla anterior (si existía) se conserva.
- **Todo lo que se dibuja se calcula sobre todas las filas**: gráficos, KPI y valores de los filtros. Las vistas que trabajan
  fila a fila (vista previa de la tabla, perfilado, modelo, ML) usan una **muestra de 20.000 filas**.
- Las **medidas compuestas** (`a / b * 100`…), las dimensiones con expresión y las consultas de **varias tablas** usan la
  muestra, no todas las filas. Un gráfico devuelve como máximo 5.000 grupos.
- **Recargar el script** (Ejecutar script) vuelve a lanzar la carga big data de esas tablas en segundo plano; el registro dice
  «Tabla grande X: la recarga completa por segmentos sigue en segundo plano».
- Volver a cargar la misma tabla la **reemplaza**. Solo corre **una carga big data a la vez** (las demás esperan en cola) y no
  se admiten dos cargas de la misma tabla a la vez.
- Antes de empezar se comprueba el disco: hacen falta **al menos 2 GB libres**; si no, la carga falla con un aviso.

### A nivel de desarrollo
- `AthenaExecutor.unload()` ejecuta `UNLOAD (<sql>) TO 's3://…/protheo-unload/{jobId}/' WITH (format = 'PARQUET', compression = 'SNAPPY')`
  en el bucket de resultados del workgroup, lista los archivos escritos y los descarga uno a uno.
- `web/BigLoadService`: cola de un solo hilo (`big-load`); estados `queued → running → done | error | cancelled`. Descarga a
  `{data-dir}/tables/{appId}/_carga-{jobId}.big/` y, al terminar, mueve la carpeta a
  `{data-dir}/tables/{appId}/{tableId}.big/segmento-NNNNN.parquet` junto a `meta.json` (filas, columnas, tipos, segmentos,
  bytes, `sample_rows`, `loaded_at`, conexión). Guarda la muestra de 20.000 filas como el CSV normal de la tabla
  (`{tableId}.csv`) y el origen en `table_sources` con `mode: big`.
- `engine/BigTables` (DuckDB embebido, JDBC `jdbc:duckdb:`): lee `read_parquet('…/segmento-*.parquet')` sobre el disco sin
  cargarlo en memoria. `query()` traduce medidas simples de una sola tabla; devuelve `null` si hay medidas compuestas o
  dimensión con expresión, y entonces la consulta se calcula sobre la muestra. También calcula los valores de los filtros sobre todas las filas.
- `ScriptController`: al ejecutar el script, una tabla grande (`bigTables.isBig`) o cuyo bloque lleva la marca `#bigdata`
  (`isBigMarked`) relanza `bigLoads.start(…)` con los parámetros guardados en `table_sources`.
- Causas raíz corregidas (script big data): (1) `LoadScripts.mode()` no conocía `big` y lo trataba como `partial` con
  `limit` 1000 (el asistente lo manda siempre), por eso el script auto-generado y «Ver script/Insertar script» traían
  `LIMIT 1000`; ahora `big` es un modo sin límite y `BigLoadService.start` guarda `mode: big` sin `limit`. (2)
  `doBigLoad` (`app-editor.js`) nunca tocaba la Carga de datos (la carga normal sí lo hace con `getScript`), así que
  solo aparecía al reabrir el editor; ahora `syncBigScript` lo actualiza al terminar, con o sin la ventana abierta, y
  el trabajo devuelve `script` (la sentencia real). (3) `Extraction.limited` y `POST …/load` rechazan `mode: big` (no
  se puede bajar a memoria por error).
- `AppCopier` copia también las carpetas `*.big` al publicar o duplicar una app; al borrar la tabla o la app se borran sus
  segmentos.

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/api/v1/apps/{appId}/connections/{connId}/big-load` | Encola la carga (`{table\|query, database, tableName}`; ignora `maxRows` y `transform`). Responde al momento con el trabajo `{id, state, step, table_name, segments_done, segments_total, bytes, rows, columns, table_id, script, message, created_at, finished_at}` (`script` = sentencia SQL de la carga, sin `LIMIT` y con la marca `#bigdata`; solo viene al terminar). Solo Athena; 400 si no |
| GET | `/api/v1/apps/{appId}/connections/big-loads` | Cargas de la app, la más reciente primero |
| GET | `/api/v1/apps/{appId}/connections/big-loads/{jobId}` | Avance de una carga |
| DELETE | `/api/v1/apps/{appId}/connections/big-loads/{jobId}` | Cancela una carga en cola o en curso (la tabla anterior se conserva) |

Configuración (en `.env`, leída por `docker-compose.yml` y `application.yml`):

| Variable | Por defecto | Qué controla |
|---|---|---|
| `DATASENSE_BIG_MEMORY` | `1GB` | Memoria máxima de DuckDB; lo que no cabe se desborda a disco (`tables/_duckdb_tmp`) |
| `DATASENSE_BIG_THREADS` | `2` | Hilos de DuckDB |
| `JAVA_OPTS` (`-XX:MaxRAMPercentage=55`) | 55 % | La JVM usa el 55 % de la RAM del contenedor para dejar sitio a DuckDB |
| `DATASENSE_CONN_MAX_ROWS` | `200000` | Tope de las cargas **normales** (no afecta a big data) |

**MCP**: `start_big_load`, `get_big_load`, `list_big_loads`, `cancel_big_load` (ver [10](./10-mcp.md)).
Uso del disco y de la memoria en producción: [despliegue-produccion.md](../despliegue-produccion.md).

## Estado honesto de los conectores
- **Verificados en vivo** (con credenciales del usuario, `us-east-2`): **S3** (carga real de tablas) y **Athena** (consulta real). Conexión de trabajo: **Athena Vigia Analytics PRD** (app *Athena (AWS)*) — catálogo `AwsDataCatalog`, base `vigia_datalake_database_analytics_prd`, workgroup `vigia-data-lake-dl-datalake-workgroup-prd` (su ubicación de resultados en S3 la impone el workgroup; el workgroup `primary` no tiene ubicación configurada). Probado: exploración de 13 bases y 79 tablas, vista previa, carga de `analytics_vehiculos`, recarga desde el script y uso de la conexión desde otra app.
- **SQL Server**: verificado contra un SQL Server 2022 real en Docker, directo y vía gateway (ver «SQL Server» más abajo).
- **Reales, pendientes de un servidor accesible**: el resto de bases JDBC (Postgres, MySQL, Oracle…; el intento de conexión es real).
- **OneDrive / SharePoint**: ejecutor real con Microsoft Graph, probado contra un Graph simulado; falta la prueba con un registro de app real de Azure (ver [29](./29-onedrive-sharepoint.md)).
- **Implementados, pendientes de credenciales/registro de app**: Google Drive, BigQuery, Snowflake, etc. (devuelven error claro, no éxito fingido).

## Seguridad
Credenciales AWS desde `~/.aws` (nunca en el repo). Secretos enmascarados en la API. La base de datos con las conexiones (`data/`) está excluida de git.

## Archivos
`frontend/js/connections.js`, `frontend/js/conn-hub.js`, `frontend/css/connections-hub.css`,
`frontend/js/app-editor.js` (Conexiones realizadas + selector de datos), `frontend/css/editor.css` (`.ed-ds-*`),
`backend: web/ConnectionController.java`, `web/GlobalConnectionController.java`, `web/ScriptController.java`, `repo/ConnectionRepository.java`, `engine/connect/*` (incl. `LoadScripts.java`).


---

## Conexiones por usuario y compartidas (módulo «Conexiones»)

Las conexiones **ya no pertenecen a una app**: son del usuario que las crea y se reutilizan en todos sus proyectos.

- **Quién crea**: quien tenga el permiso `connections:manage` (administrador y desarrollador por defecto).
- **Privacidad estricta**: solo ven una conexión su dueño y las personas con quienes la comparta. **Ni el administrador** ve las privadas de otros (guardan credenciales). Un administrador puede crear una y compartirla a un desarrollador, y viceversa.
- **Compartir**: el dueño elige personas activas con `connections:manage`. Quien la recibe puede **usarla** (explorar, vista previa, cargar datos en sus apps) pero no editarla, borrarla ni re-compartirla. Si un usuario pierde `connections:manage`, pierde sus conexiones compartidas. Al eliminar un usuario, sus conexiones y apps pasan a quien lo elimina.
- **Migración**: las conexiones antiguas (ligadas a una app) pasaron a su dueño y quedaron privadas; la tabla vieja quedó como `connections_legacy`.
- **Tablas**: `data_connections` (dueño, conector, espacio, config) y `connection_shares`.

### API
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/connections` | Propias (`mine:true`, con `shared_with`) y compartidas (`mine:false`, con `owner_name`). Secretos enmascarados. |
| POST | `/connections` | Crea `{name, connector, space?, config}`. |
| POST | `/connections/test` | Prueba real sin guardar. |
| PUT / DELETE | `/connections/{id}` | Editar / eliminar (solo el dueño; los secretos `••••••` se conservan). |
| GET | `/connections/share-targets` | Personas con quienes se puede compartir. |
| PUT | `/connections/{id}/shares` | `{user_ids}` reemplaza la lista (`[]` = privada). |

Las rutas `/apps/{id}/connections…` siguen como alias de compatibilidad (el editor de carga las usa) y aplican las mismas reglas.

### Pantalla
`frontend/pages/conexiones.html` + `js/conexiones.js`, con tres pestañas: **Mis conexiones** (agrupadas por proveedor, con distintivos Tuya/Compartida por, probar, editar, compartir, eliminar), **Catálogo de conectores** y **Conectar un agente** (bloque `mcp.json` para usar el MCP de PROTHEO).
El catálogo (`js/connections.js`) se organiza por proveedor: **AWS**, **Microsoft**, **Google**, **Bases de datos**, **APIs y archivos web** e **IA y agentes (MCP)**. Con ejecutor real (**Disponible**): s3, athena, postgres, mysql, mariadb, sqlserver, oracle, redshift, webfile, rest, onedrive y sharepoint (Microsoft Graph, ver [29](./29-onedrive-sharepoint.md)). El resto guarda la configuración pero responde con un aviso honesto al probar/cargar (**Vista previa**).

### MCP
`create_connection`, `test_connection`, `update_connection`, `delete_connection`, `get_connection_share_targets`, `share_connection`, `list_all_connections`,
y para big data `start_big_load`, `get_big_load`, `list_big_loads`, `cancel_big_load`.


---

## SQL Server: conexión directa y vía gateway

### Causa del «no conecta» y qué se corrigió
- PROTHEO en la nube no ve la red interna del cliente: ninguna URL JDBC lo arregla. Para eso existe el **gateway** (abajo).
- El campo servidor no entendía `SERVIDOR\INSTANCIA`, `SERVIDOR,PUERTO`, `tcp:SERVIDOR` ni `SERVIDOR:PUERTO` (`JdbcExecutor.sqlServerTarget`). Ahora los separa en host, puerto e instancia; lo escrito en los campos Puerto o Instancia manda. Con instancia sin puerto el driver consulta SQL Browser (UDP 1434).
- La URL JDBC fija `encrypt` (por defecto `true`) y `trustServerCertificate` (por defecto `true`, porque casi todo SQL Server local usa certificado propio), `loginTimeout=8` y `applicationName=PROTHEO`. Ambos se pueden cambiar en el formulario.
- Autenticación de Windows (`authType: windows`, con `domain`): NTLM en Java con usuario y contraseña. No usa el inicio de sesión del equipo (no hay SSO).
- Los errores del driver (inglés y crípticos) se traducen en `JdbcExecutor` a mensajes en español con la causa probable: servidor o puerto inalcanzable, inicio de sesión rechazado, base inexistente, TLS o certificado, falla NTLM.
- Errores no mostrados: en **Seleccionar datos** la vista previa fallida decía solo «La extracción falló.» porque el área de trabajo se repintaba y borraba el motivo. Ahora el estado muestra la causa (`frontend/js/data-selector.js`, `validate()`).
- Fechas: `Timestamp.toString()` añadía «.0» a las horas exactas (`2024-02-29 08:00:00.0`); `JdbcExecutor.text()` lo quita para que la conexión directa y la del gateway den el mismo texto.
- Cargas parcial, muestra y todo usan `SELECT TOP n` / `ORDER BY NEWID()`; **Todo** cuenta antes las filas y avisa si pasa de 200.000. **Big data** de SQL Server lee con un cursor a Parquet (`BigLoadService`).

### Vía gateway
Al elegir **Conectar vía gateway** en el formulario de SQL Server, la conexión guarda `config.gatewayId` y todas las operaciones (probar, explorar, vista previa, cargar, big data) las ejecuta el agente en la red del cliente. La contraseña viaja cifrada con la clave pública del gateway. Guía completa, instalación y seguridad: [27-gateway-datos.md](./27-gateway-datos.md).

### Archivos
`backend: engine/connect/JdbcExecutor.java`, `web/GlobalConnectionController.java` (valida `gatewayId`), `web/BigLoadService.java`, `gateway/*`; `frontend/js/connections.js` (selector de gateway), `frontend/js/conexiones.js` (pestaña Gateways), `gateway/` (agente).
MCP: `list_gateways`, `create_gateway`, `rename_gateway`, `test_gateway`, `regenerate_gateway_token`, `revoke_gateway`, `delete_gateway`, `create_gateway_connection`.
