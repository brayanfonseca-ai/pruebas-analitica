# 28 · Preparar datos

Paso de la cascada de datos: **Carga de datos → Modelado de datos → Preparar datos → Capa de negocio**.
Funciona como el editor de Power Query de Power BI, pero es un **editor visual del script de carga**: cada
transformación queda como un paso pendiente que se puede revisar, desactivar, mover o borrar, y al pulsar
**Aplicar a los datos** los pasos se escriben como **SQL real** en el bloque `CREATE TABLE` de la tabla en el script.
El script no lleva comentarios descriptivos de lo que se hizo: lleva el código que lo hace.

## Pantalla (`#preparar`)

- **Tablas** (izquierda): tablas de la app con datos locales. Las de big data y consulta directa no aparecen. Cada tabla
  tiene su menú **⋮** (como el de las consultas de Power Query; ver «Menú ⋮ de la tabla»).
- **Cinta** (arriba): pestañas con los pasos disponibles (tipos, limpieza, columnas, filas, combinar).
- **Vista previa** (centro): la tabla tal como la produce el script cargado, con los pasos pendientes encima. Calidad por
  columna (válidos, vacíos, errores), los tres valores más frecuentes y el número de distintos.
- **Panel derecho**: «En el script» lista, en solo lectura, lo que el SELECT del bloque ya hace (renombres, CAST, TRIM,
  UPPER/LOWER, columnas calculadas, columnas de otra tabla, JOIN, WHERE, GROUP BY, DISTINCT, QUALIFY, ORDER BY, UNION,
  y lo que hace la subconsulta del FROM), con el enlace **Ver en el script**.
  Debajo, «Por aplicar»: los pasos nuevos. **Descartar** borra los pendientes; lo aplicado se deshace desde el historial de
  versiones del script.
- **Unificar tablas relacionadas**: une en una sola tabla las tablas relacionadas en el Modelado de datos.

## De script a visual

La tabla se muestra tal como la deja el script. Si se escribe `cliente AS nombre_cliente` en el bloque y se ejecuta el
script, Preparar datos muestra `nombre_cliente`. El bloque de carga de un archivo
(`CREATE TABLE t AS SELECT … FROM read_file('lib://DataFiles/t.csv')`) se ejecuta con el motor SQL (`ScriptDuck`) sobre el
dato de origen del archivo (`{tabla}.raw`, copia intacta del archivo subido que se guarda la primera vez), así que la tabla
es exactamente lo que dice su SELECT. Al subir un archivo, el bloque lista todos los campos reales (no `SELECT *`).

## De visual a script (`engine/connect/ScriptSqlEdit.java`)

Cada tabla tiene **una sola sentencia** `CREATE TABLE <t> AS SELECT … FROM …`, y todo paso visual se escribe **editando
ese SELECT**: nunca se añade otra sentencia (`CREATE OR REPLACE TABLE …` aparte) y no se guarda nada oculto, así que
cualquier paso se deshace editando el bloque. Solo se reescribe el bloque de esa tabla; el resto del script (otros
bloques, otras pestañas) no cambia ni un byte. Si el SELECT tiene `*`, se expande a la lista real de columnas cuando un
paso lo necesita.

Las columnas nuevas no dependen de alias: en su expresión, cada nombre de columna se sustituye por la expresión fuente
que ya tiene el SELECT (con `Cedula AS id`, `id` pasa a `Cedula`; con un campo calculado anterior, se inlinea su
expresión). Ejemplo: sobre `SELECT Cedula AS id, Nombre, … FROM read_file('lib://DataFiles/Libro3_Datos.csv')`, unir
`id` y `Nombre` añade `CONCAT_WS(' ,', Cedula, Nombre) AS prueba` como un elemento más del SELECT.

| Paso | SQL que escribe (en el mismo SELECT) |
|---|---|
| `rename` | `expr AS nuevo` |
| `drop` / `keep` / `reorder` | quita / deja / reordena elementos del SELECT |
| `set_type` | `CAST(expr AS BIGINT\|DOUBLE\|VARCHAR\|DATE\|TIMESTAMP\|BOOLEAN)` (al ejecutar, el motor usa `TRY_CAST`: un valor que no se convierte queda vacío) |
| `trim` | `TRIM(expr)` |
| `case` | `UPPER(expr)` / `LOWER(expr)` |
| `replace` | `REPLACE(expr,'a','b')` (contiene), `CASE WHEN expr = 'a' THEN 'b' ELSE expr END` (exacto), `REGEXP_REPLACE` (regex) |
| `fill` | `COALESCE(expr,'v')`; anterior/siguiente/promedio con funciones de ventana dentro del elemento |
| `filter` / `drop_nulls` | `WHERE` (con AND sobre el existente) |
| `dedupe` | sin columnas: `SELECT DISTINCT`; con columnas: `QUALIFY ROW_NUMBER() OVER (PARTITION BY <expr>) = 1` al final (con un orden previo, `… PARTITION BY … ORDER BY …`: queda el primero según ese orden) |
| `calc` | un elemento más: `<expr SQL> AS x` (la fórmula `[campo]` pasa por `CalculatedFields.nativeOf` + `ExprLang.nativeToSql`) |
| `concat` | un elemento más: `CONCAT_WS('sep', a, b) AS x` |
| `split` | la columna se cambia por `NULLIF(TRIM(SPLIT_PART(expr,'d',n)),'') AS parte_n` |
| `date_parts` | elementos `YEAR/MONTH/DAY/QUARTER(CAST(expr AS DATE)) AS …`, nombre de mes y día con `CASE` |
| `sort` | `ORDER BY …` al final (un orden anterior queda como desempate) |
| `group` | el SELECT pasa a `SELECT by, SUM(x) AS … FROM … GROUP BY by` |
| `pivot` / `unpivot` | `SELECT * FROM (PIVOT (<SELECT anterior>) ON col USING SUM(v) GROUP BY …) AS dinamizada` / `… UNPIVOT (…) ON a, b INTO NAME n VALUE v) AS anulada` |
| `merge` | `LEFT JOIN (SELECT k AS __clave1, x FROM otra) AS m1 ON <expr k> = m1.__clave1`, con `m1.x` como elemento del SELECT (anti: `WHERE m1.__clave1 IS NULL`) |
| `map` | `LEFT JOIN (SELECT CAST(k AS VARCHAR) AS k, ANY_VALUE(v) AS v FROM mapa WHERE k IS NOT NULL GROUP BY 1) AS mp1 ON mp1.k = CAST(<expr clave> AS VARCHAR)` y el elemento `COALESCE(mp1.v, 'defecto') AS nueva` (con `replace`: `l.* REPLACE (… AS clave)`). La traducción está en `engine/connect/MappingSql.java` |
| `append` | `… UNION ALL BY NAME SELECT * FROM otra` dentro del mismo CREATE TABLE |

Cuando un paso no puede ir en el SELECT actual sin cambiar el resultado (un filtro después de quitar duplicados o de una
función de ventana, agrupar algo ya ordenado o combinado, cualquier paso después de agrupar, anexar o dinamizar), el
SELECT anterior pasa a subconsulta del mismo bloque: `SELECT … FROM (SELECT … ) AS origen`. Solo en esos casos.

**Sentencias anteriores.** Los scripts que ya tienen `CREATE OR REPLACE TABLE t AS SELECT … FROM t` (de versiones
anteriores de Preparar datos o escritas a mano) siguen ejecutándose igual y no se borran solas. Al aplicar un paso nuevo
sobre esa tabla, se pliegan dentro del SELECT del `CREATE TABLE` si se puede sin cambiar el resultado (columnas nuevas
sobre `*`, WHERE, QUALIFY, ORDER BY, DISTINCT); si no (GROUP BY, JOIN, UNION, comentarios…), se dejan como están, el paso
se escribe en la última de ellas y la respuesta de `apply` trae el motivo en `warnings`.

**Tablas de una conexión** (`USE CONNECTION …; CREATE TABLE …`): el SELECT va entero al origen, que no siempre admite
subconsultas ni `QUALIFY`; ahí los pasos que añaden columnas o cláusulas se siguen escribiendo como sentencia
`CREATE OR REPLACE TABLE t AS SELECT … FROM t` aparte, que ejecuta el motor SQL local.

No disponibles en modo script (la interfaz y la API lo dicen): `case` con `title` (el motor no tiene función de
mayúscula inicial), `fill` con `median`, `set_type` con `format` de fecha. Después de `pivot` no se pueden encadenar más
pasos en la misma aplicación (sus columnas dependen de los datos): se aplica y se sigue.

Al aplicar: se ejecuta la sentencia nueva; si falla, 400 con el motivo y el script no se toca. Si sale bien, se guarda
una versión del script («Preparar datos: ventas — renombrar monto→valor, recortar cliente, …»), se recarga la tabla y la
lista de pasos pendientes queda vacía.

Las sentencias con JOIN, GROUP BY, ORDER BY, QUALIFY, PIVOT, UNION, ventanas, funciones que el formato interno no
conoce (`CONCAT_WS`, `SPLIT_PART`…) o que leen su propia tabla
(`CREATE OR REPLACE TABLE t AS SELECT … FROM t`) se ejecutan con DuckDB en memoria (`engine/connect/ScriptDuck.java`),
que solo ve las tablas del modelo (el acceso a archivos queda bloqueado tras cargarlas).

## Combinar (Merge) y Mapear (Mapping)

- **Merge (Combinar consultas, Power BI)** une dos tablas por una o varias columnas clave con un tipo de unión (izquierda,
  interna, completa, derecha, anti) y trae las columnas que se marquen de la otra tabla. Si la clave se repite en la otra
  tabla, **las filas se multiplican**. El formulario muestra la descripción del tipo de unión y, en vivo, «X de Y filas de
  esta tabla coinciden» y cuántas filas tendrá el resultado.
- **Mapping (Qlik: `MAPPING LOAD` + `ApplyMap`)** es una búsqueda código → valor. Es el paso **«Mapear valores»**
  (`type: "map"`, grupo «Combinar»): se elige la columna clave de esta tabla, la tabla de mapeo con su columna clave y su columna
  de valor, el nombre de la columna nueva (o «Reemplazar la columna clave») y el valor si no hay coincidencia.
  **Nunca multiplica filas**: si el mapa repite una clave se usa la primera con valor. Sin coincidencia queda el valor por
  defecto (vacío si no se indica).
- **En qué se parecen**: los dos buscan en otra tabla por una clave y traen datos a la actual. **Cuándo usar cada uno**:
  *Combinar* cuando necesitas traer varias columnas, otro tipo de unión que no sea la izquierda o aceptas que las filas se
  multipliquen; *Mapear* cuando es un código → descripción 1:1 y las filas no deben cambiar nunca.

Parámetros de `map`: `{column, with_table, key, value, as, default?, replace?}` (`column` es la clave en esta tabla; `key` y
`value` son columnas de `with_table`; con `replace: true` el resultado sustituye a `column` y no hace falta `as`).
El paso se calcula en streaming con el mapa en memoria (`PrepareEngine.mapValues`).

**Scripts Qlik.** «Convertir a SQL» entiende `Nombre: MAPPING LOAD clave, valor FROM|RESIDENT|SQL …;` y
`ApplyMap('Nombre', campo [, defecto])` (`ScriptSql`). El mapa no crea tabla: el bloque queda como un comentario
`-- #mapa Nombre …` y cada `ApplyMap` trae el mapa en un `LEFT JOIN (SELECT CAST(clave AS VARCHAR) AS "_mk", ANY_VALUE(valor)
AS "_mv" … GROUP BY 1) AS m1 ON m1."_mk" = CAST(campo AS VARCHAR)` con `COALESCE(m1."_mv", defecto)`. Sin defecto, Qlik devuelve
el propio campo, y el SQL también (`COALESCE(m1."_mv", CAST(campo AS VARCHAR))`). El mapa no aparece en Modelado, Preparar ni hojas
porque nunca es una tabla del modelo. Un `ApplyMap` cuyo mapa no se define antes con `MAPPING LOAD` deja el bloque comentado con
`-- REVISAR:`.

## Menú ⋮ de la tabla

El botón **⋮** de cada tabla de la lista abre un menú (se cierra con Escape o con un clic fuera). Todo lo que hace queda
en el script como SQL real y guarda una versión del script. Funciones en `engine/connect/ScriptSqlEdit.java`
(`blockText`, `insertAfter`, `copyBlock`, `referenceBlock`, `renameTable`/`renameRefs`, `dependents`, `removeBlock`).

| Acción | Qué escribe en el script |
|---|---|
| **Duplicar…** | Copia el bloque entero con otro nombre (por defecto `<tabla>_2`), justo después del original: mismo origen y mismos pasos. Si el primer SELECT lee el archivo directamente, va como `SELECT * FROM (<SELECT original>) AS origen`, para que el motor SQL lea el archivo original y no los datos ya transformados |
| **Referenciar…** | `CREATE TABLE <tabla>_ref AS SELECT <columnas> FROM <tabla>;`: lee el resultado de la original y lo recibe en cada carga |
| **Cambiar nombre…** | Cambia el nombre en el CREATE, en las sentencias que la leen (`FROM`, `JOIN`, `UNION`, calificadores `t.campo`) y en su archivo `read_file('lib://DataFiles/<tabla>.csv')`; también el registro de la tabla y el Modelado de datos (relaciones, asociaciones, posiciones, tablas de enlace) |
| **Combinar consultas…** / **Anexar consultas…** / **Aplicar mapeo (ApplyMap)…** | Abren el diálogo del paso `merge` / `append` / `map`. «Dónde queda el resultado»: *en esta tabla* (un paso más, por aplicar) o *en una tabla nueva* (como «Combinar consultas como nuevas» de Power BI): se crea ya una referencia de la tabla con los pasos pendientes y este encima |
| **Eliminar…** | Pide confirmación, quita el bloque del script, respalda los datos en `backups/tablas-retiradas/{app}/` y retira la tabla del modelo. Deshabilitado («en uso») si otra tabla la lee; el servidor responde 409 con los nombres |

Duplicar, referenciar, cambiar nombre y eliminar solo están para tablas con su propio `CREATE TABLE` en el script
(`own_block` en la lista); las de una conexión, cápsula, big data o consulta directa se gestionan en Carga de datos o
Conexiones realizadas. Los campos calculados de la tabla no se copian al duplicar. Un nombre de tabla admite letras,
números, espacios, `_`, `-`, `.` y paréntesis (máximo 64) y no puede repetirse en la app.

## Tablas sin bloque SQL (modo «legacy»)

Las tablas de una conexión, una cápsula, big data o consulta directa, o de un script en la sintaxis anterior, siguen con
el mecanismo anterior: los pasos se guardan aparte, se aplican sobre el dato crudo (`{tabla}.raw`) y se reaplican en cada
recarga. `GET /prepare/{tableId}` devuelve `mode: "script" | "legacy"`.

## Sin pestañas documentales

El script ya no lleva la pestaña «Preparar datos» con bloques `-- #preparar …` ni la pestaña «Modelado de datos» con
`-- #modelo …`. Las relaciones siguen guardadas en el Modelado y el motor las usa. Si un script guardado todavía los trae,
al guardarlo (o al aplicar desde Preparar datos) se quitan esos bloques y, si la pestaña queda vacía, la pestaña.

## Unificar

`POST /prepare/unify` recorre las relaciones explícitas del Modelado entre las tablas elegidas y escribe en el script la
sentencia `CREATE TABLE <nombre> AS SELECT a.x, b.y, … FROM a LEFT JOIN b ON a.k = b.k …` en una pestaña nueva con el
nombre de la tabla (las demás pestañas no cambian); cada «Ejecutar script» la reconstruye con los datos recién cargados. Con `replace: true` se ejecuta el mismo
JOIN, las originales se respaldan en `{data-dir}/backups/tablas-retiradas/{app}/`, se retiran del modelo y sus bloques
salen del script; como ya no hay de dónde volver a unir, la tabla unificada queda con su propio bloque
`SELECT <campos> FROM read_file('lib://DataFiles/<nombre>.csv')`.

## API (`/api/v1/apps/{appId}/prepare`)

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/prepare` | Tablas: `table_id, name, rows, columns, steps_count, state, applied_at, dirty, own_block, used_by` |
| GET | `/prepare/{tableId}` | `mode`, pasos pendientes, `script_steps` (solo lectura) y origen |
| PUT | `/prepare/{tableId}/steps` | `{steps}`: guarda en borrador; 400 si un tipo no existe |
| POST | `/prepare/{tableId}/preview` | `{steps?, limit?, offset?}` → `columns, rows, sample_rows, errors, duration_ms` |
| POST | `/prepare/{tableId}/apply` | Modo script: reescribe el bloque y recarga → `rows, columns, script_changed, version, message, warnings` |
| POST | `/prepare/{tableId}/reset?keep_steps=` | Modo script: descarta pendientes. Legacy: vuelve al crudo |
| POST | `/prepare/unify` | `{name, tables, kind, replace}` → `table_id, name, rows, columns, joined, retired` |
| POST | `/prepare/{tableId}/derive` | `{mode: duplicate\|reference, name?, steps?}` → `table_id, name, rows, columns, version, warnings`. Con `steps` (merge, append, map…) los pasos se escriben en la tabla nueva |
| POST | `/prepare/{tableId}/rename` | `{name}` → `table_id, name, changed, version` |
| DELETE | `/prepare/{tableId}` | Elimina la tabla (bloque del script fuera, datos respaldados) → `deleted, backup, version`; 409 si otra tabla la lee |

Permiso: `data:model` (también para leer, porque expone los datos crudos).
Persistencia: tabla `table_prepare` (migración `20270106000000_preparar_datos`), solo para pasos pendientes y tablas legacy.
MCP: `list_prepare_tables`, `get_prepare_steps`, `save_prepare_steps`, `preview_prepare`, `apply_prepare`,
`reset_prepare`, `unify_tables`, `derive_prepare_table`, `rename_prepare_table`, `delete_prepare_table`.
