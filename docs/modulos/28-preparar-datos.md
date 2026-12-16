# 28 · Preparar datos

Paso de la cascada de datos: **Carga de datos → Modelado de datos → Preparar datos → Capa de negocio**.
Funciona como el editor de Power Query de Power BI, pero es un **editor visual del script de carga**: cada
transformación queda como un paso pendiente que se puede revisar, desactivar, mover o borrar, y al pulsar
**Aplicar a los datos** los pasos se escriben como **SQL real** en el bloque `CREATE TABLE` de la tabla en el script.
El script no lleva comentarios descriptivos de lo que se hizo: lleva el código que lo hace.

## Pantalla (`#preparar`)

- **Tablas** (izquierda): tablas de la app con datos locales. Las de big data y consulta directa no aparecen.
- **Cinta** (arriba): pestañas con los pasos disponibles (tipos, limpieza, columnas, filas, combinar).
- **Vista previa** (centro): la tabla tal como la produce el script cargado, con los pasos pendientes encima. Calidad por
  columna (válidos, vacíos, errores), los tres valores más frecuentes y el número de distintos.
- **Panel derecho**: «En el script» lista, en solo lectura, lo que el SELECT del bloque ya hace (renombres, CAST, TRIM,
  UPPER/LOWER, expresiones, DISTINCT, WHERE, columnas nuevas de las sentencias siguientes), con el enlace **Ver en el script**.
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

Solo se reescribe el bloque de esa tabla (su `CREATE TABLE` y las `CREATE OR REPLACE TABLE` que la siguen); el resto del
script no cambia ni un byte. Si el SELECT tiene `*`, se expande a la lista real de columnas cuando un paso lo necesita.

| Paso | SQL que escribe |
|---|---|
| `rename` | `expr AS nuevo` |
| `drop` / `keep` / `reorder` | quita / deja / reordena elementos del SELECT |
| `set_type` | `CAST(expr AS BIGINT\|DOUBLE\|VARCHAR\|DATE\|TIMESTAMP\|BOOLEAN)` (al ejecutar, el motor usa `TRY_CAST`: un valor que no se convierte queda vacío) |
| `trim` | `TRIM(expr)` |
| `case` | `UPPER(expr)` / `LOWER(expr)` |
| `replace` | `REPLACE(expr,'a','b')` (contiene), `CASE WHEN expr = 'a' THEN 'b' ELSE expr END` (exacto), `REGEXP_REPLACE` (regex) |
| `fill` | `COALESCE(expr,'v')`; anterior/siguiente/promedio con funciones de ventana |
| `filter` / `drop_nulls` | `WHERE` (con AND sobre el existente) |
| `dedupe` | sin columnas: `SELECT DISTINCT`; con columnas: `QUALIFY ROW_NUMBER() OVER (PARTITION BY …) = 1` |
| `calc` | `CREATE OR REPLACE TABLE t AS SELECT *, <expr SQL> AS x FROM t;` (la fórmula `[campo]` pasa por `CalculatedFields.nativeOf` + `ExprLang.nativeToSql`) |
| `concat` | `… CONCAT_WS('sep', a, b) AS x …` |
| `split` | `… NULLIF(TRIM(SPLIT_PART(col,'d',n)),'') AS parte_n …` |
| `date_parts` | `YEAR/MONTH/DAY/QUARTER(CAST(col AS DATE))`, nombre de mes y día con `CASE` |
| `sort` | `… ORDER BY …` |
| `group` | `… SELECT by, SUM(x) AS … FROM t GROUP BY by` |
| `pivot` / `unpivot` | `PIVOT t ON col USING SUM(v) GROUP BY …` / `UNPIVOT t ON a, b INTO NAME n VALUE v` |
| `merge` | `SELECT l.*, r.x FROM t AS l LEFT JOIN otra AS r ON l.k = r.k` (anti: `WHERE r.k IS NULL`) |
| `append` | `SELECT * FROM t UNION ALL BY NAME SELECT * FROM otra` |

No disponibles en modo script (la interfaz y la API lo dicen): `case` con `title` (el motor no tiene función de
mayúscula inicial), `fill` con `median`, `set_type` con `format` de fecha. Después de `pivot` no se pueden encadenar más
pasos en la misma aplicación (sus columnas dependen de los datos): se aplica y se sigue.

Al aplicar: se ejecuta la sentencia nueva; si falla, 400 con el motivo y el script no se toca. Si sale bien, se guarda
una versión del script («Preparar datos: ventas — renombrar monto→valor, recortar cliente, …»), se recarga la tabla y la
lista de pasos pendientes queda vacía.

Las sentencias con JOIN, GROUP BY, ORDER BY, PIVOT, UNION, ventanas o que leen su propia tabla
(`CREATE OR REPLACE TABLE t AS SELECT … FROM t`) se ejecutan con DuckDB en memoria (`engine/connect/ScriptDuck.java`),
que solo ve las tablas del modelo (el acceso a archivos queda bloqueado tras cargarlas).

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
| GET | `/prepare` | Tablas: `table_id, name, rows, columns, steps_count, state, applied_at, dirty` |
| GET | `/prepare/{tableId}` | `mode`, pasos pendientes, `script_steps` (solo lectura) y origen |
| PUT | `/prepare/{tableId}/steps` | `{steps}`: guarda en borrador; 400 si un tipo no existe |
| POST | `/prepare/{tableId}/preview` | `{steps?, limit?, offset?}` → `columns, rows, sample_rows, errors, duration_ms` |
| POST | `/prepare/{tableId}/apply` | Modo script: reescribe el bloque y recarga → `rows, columns, script_changed, version, message` |
| POST | `/prepare/{tableId}/reset?keep_steps=` | Modo script: descarta pendientes. Legacy: vuelve al crudo |
| POST | `/prepare/unify` | `{name, tables, kind, replace}` → `table_id, name, rows, columns, joined, retired` |

Permiso: `data:model` (también para leer, porque expone los datos crudos).
Persistencia: tabla `table_prepare` (migración `20270106000000_preparar_datos`), solo para pasos pendientes y tablas legacy.
MCP: `list_prepare_tables`, `get_prepare_steps`, `save_prepare_steps`, `preview_prepare`, `apply_prepare`,
`reset_prepare`, `unify_tables`.
