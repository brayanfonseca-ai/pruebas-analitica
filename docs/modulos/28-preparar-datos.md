# 28 · Preparar datos

Paso de la cascada de datos: **Carga de datos → Modelado de datos → Preparar datos → Capa de negocio**.
Funciona como el editor de Power Query de Power BI: cada transformación queda como un **paso aplicado** que se puede
revisar, desactivar, mover o borrar. Nada cambia en los datos hasta pulsar **Aplicar a los datos**.

## Pantalla (`#preparar`)

- **Tablas** (izquierda): tablas de la app con datos locales. Las de big data y consulta directa no aparecen.
- **Cinta** (arriba): pestañas con los pasos disponibles (tipos, limpieza, columnas, filas, combinar).
- **Vista previa** (centro): primeras filas del resultado, con calidad por columna (válidos, vacíos, errores),
  los tres valores más frecuentes y el número de distintos. Sale de las primeras 20.000 filas del origen.
- **Pasos aplicados** (derecha): lista ordenable; al pulsar un paso, la vista previa muestra el resultado hasta él.
- **Unificar tablas relacionadas**: une en una sola tabla las tablas relacionadas en el Modelado de datos.

## Pasos

| Tipo | Parámetros |
|---|---|
| `set_type` | `column`, `type` (text, integer, decimal, date, datetime, boolean), `format?`, `locale?` |
| `rename` | `column`, `to` |
| `drop` / `keep` / `reorder` | `columns` |
| `trim` / `drop_nulls` / `dedupe` | `columns?` (todas si se omite) |
| `case` | `columns?`, `mode` (upper, lower, title) |
| `replace` | `columns`, `find`, `with`, `mode?` |
| `fill` | `columns`, `mode`, `value?` |
| `filter` | `conditions:[{column, op, value}]` con op `= <> > >= < <= contains starts ends in empty not_empty`, `combine` (and, or) |
| `split` | `column`, `delimiter`, `names?` |
| `concat` | `columns`, `separator?`, `name` |
| `calc` | `name`, `expr` (misma sintaxis que los campos calculados) |
| `date_parts` | `column`, `parts`, `prefix?` |
| `sort` | `by` |
| `group` | `by`, `aggs` (sum, avg, min, max, count, count_distinct) |
| `unpivot` | `columns`, `name_col?`, `value_col?` |
| `pivot` | `column`, `values_column`, `fn` |
| `merge` | `with_table` (id), `left_keys`, `right_keys`, `kind` (left, inner, full, right, anti), `columns?`, `prefix?` |
| `append` | `with_table` (id) |

## Datos crudos y recargas

- Al aplicar por primera vez, el CSV vigente se copia a `{data-dir}/tables/{app}/{tabla}.raw`. Los pasos siempre se
  ejecutan sobre ese crudo; el CSV queda con el resultado, que es lo que leen hojas, Modelado y Capa de negocio.
- **Restablecer** devuelve el crudo como versión vigente (conservando los pasos en borrador o borrándolos).
- Cada recarga del script guarda el dato nuevo como crudo y reaplica los pasos (antes de los campos calculados).
  Un paso que falla se omite y queda como advertencia en el registro de la carga.

## Reflejo en el script de carga

Lo que se hace después de cargar queda escrito en el script, como comentarios que el motor no ejecuta:

- **Preparar datos** (al aplicar o restablecer): pestaña «Preparar datos», bloque `-- #preparar <tabla> … -- #fin preparar <tabla>`
  con la lista de pasos. Los pasos se reaplican solos en cada «Ejecutar script».
- **Modelado de datos** (al crear, cambiar o borrar relaciones y tablas de enlace): pestaña «Modelado de datos», bloque
  `-- #modelo … -- #fin modelo` con las relaciones.

Cada cambio crea una versión en el historial del script. Los bloques solo se reemplazan a sí mismos (`web/ScriptMirror.java`).

## Unificar

`POST /prepare/unify` recorre las relaciones explícitas del Modelado entre las tablas elegidas y encadena una
combinación por relación. La receta (tabla base y combinaciones, por nombre) se guarda en `table_prepare.recipe_json`
y la tabla unificada se reconstruye al final de cada «Ejecutar script» con los datos recién cargados. Con `replace: true` las tablas originales se respaldan en
`{data-dir}/backups/tablas-retiradas/{app}/` y se retiran del modelo.

## API (`/api/v1/apps/{appId}/prepare`)

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/prepare` | Tablas: `table_id, name, rows, columns, steps_count, state, applied_at, dirty` |
| GET | `/prepare/{tableId}` | Pasos y origen (`source.rows`, `source.columns`) |
| PUT | `/prepare/{tableId}/steps` | `{steps}`: guarda en borrador; 400 si un tipo no existe |
| POST | `/prepare/{tableId}/preview` | `{steps?, limit?}` → `columns, rows, sample_rows, errors, duration_ms` |
| POST | `/prepare/{tableId}/apply` | Aplica sobre todo el crudo → `rows, columns, duration_ms` |
| POST | `/prepare/{tableId}/reset?keep_steps=` | Vuelve al crudo |
| POST | `/prepare/unify` | `{name, tables, kind, replace}` → `table_id, name, rows, columns, joined, retired` |

Permiso: `data:model` (también para leer, porque expone los datos crudos).
Persistencia: tabla `table_prepare` (migración `20270106000000_preparar_datos`).
MCP: `list_prepare_tables`, `get_prepare_steps`, `save_prepare_steps`, `preview_prepare`, `apply_prepare`,
`reset_prepare`, `unify_tables`.
