# Módulo: Hoja — Analizar

La vista de **análisis**: una hoja con objetos (KPIs, gráficos, tablas, filtros) donde hacer **selecciones asociativas**. Es el corazón de la experiencia tipo Qlik.

## A nivel de usuario
- Ves los objetos de la hoja con sus datos reales.
- Al hacer clic en un valor (una barra, una porción, un valor de un filtro), haces una **selección**: todos los objetos se recalculan y el modelo marca qué datos están asociados.
- Barra de selecciones activas; puedes limpiar o combinar selecciones.
- Botón **Editar hoja** para pasar al modo construcción.
- El **asistente "estrellita"** aquí es un *analista*: responde preguntas sobre el tablero, los KPIs y las selecciones, con datos reales (no adivina).

## A nivel visual
- Rejilla de 24 columnas; cada objeto ocupa `{x,y,w,h}`.
- Gráficos con Chart.js; paleta de series en `chart-types.js` (`PALETTE`), independiente del acento de marca.
- Estilos en `frontend/css/hoja.css`.

## A nivel de desarrollo
- Frontend: `frontend/js/app-hoja.js` (maneja **vista** `st.edit=false` y **edición** `st.edit=true`). Render de contenido en `frontend/js/hoja-render.js` (`renderChart`, `renderKpi`, `renderTable`, `renderFilterPane`).
- Cada objeto consulta `POST /query` con `{dimension, measures:[{table,field,agg}], selections}`.
- **Selecciones asociativas**: antes de agregar, `QueryEngine.associate` filtra cada tabla con las selecciones de sus campos y propaga los valores de clave que sobreviven a las tablas enlazadas por un campo común, hasta que no cambia nada (una selección en `categoria` de `productos` filtra las filas de `ventas` por `producto_id`). Si la dimensión vive en otra tabla, `withDim` lleva su valor a cada fila de la tabla de la medida por la clave común (la medida se agrega sobre filas reales); `AssociativeJoin` queda para medidas de varias tablas.
- **Estados asociativos** (`POST /fields/values` con `{field, selections}` → `QueryEngine.fieldStates`): con las selecciones de los demás campos propagadas entre tablas, cada valor sale `selected` (verde), `possible` (blanco), `alternative` (gris claro: el campo ya tiene selección y el valor es compatible con las demás) o `excluded` (gris). Lo usan el panel de filtrado y el desplegable de la barra de filtros. En tablas grandes se calcula con las selecciones de la propia tabla.
- **Dos dimensiones en una consulta**: `POST /query` acepta `dimension2`; la respuesta añade `labels2` y `matrix[medida][i][j]` (null = sin filas; `series` son los totales por la 1.ª dimensión). Tabla dinámica, cuadrícula, Sankey y organigrama hacen UNA consulta (antes, una por valor). Tope: 500.000 celdas (400 si se supera). La agrupación es de una sola pasada (índices de fila por grupo).
- **Caja y distribución**: `POST /query/distribution` (`dimension` = grupo, `measures[0]`, `detail` opcional, `chart_type: "box" | "distribution"`). Como en Qlik, la medida se evalúa por cada valor del campo de detalle (2.ª dimensión opcional del objeto) o, sin detalle, sobre cada fila. Devuelve por grupo `count, min, q1, median, q3, max, mean`, bigotes de Tukey (`whiskerLow/High`, dato más lejano dentro de 1,5×IQR), `outliers` y, para distribución, `points` (hasta 600). Cuartiles por interpolación lineal (tipo 7). No disponible aún sobre tablas grandes.
- **Rendimiento**: `TableStore.loadShared` cachea los CSV ya leídos (se invalida por fecha/tamaño del archivo y al guardar/borrar; tope 6 M celdas); `DataFrame` infiere el tipo de una columna solo cuando se pide; las dimensiones calculadas maestras solo se evalúan si la consulta las nombra. `/query`, `/fields/values`, `/expressions/parse` y guardar un elemento maestro usan la caché.
- **Consulta directa (Athena)**: si la tabla del objeto se cargó en ese modo (`/fields` marca `direct: true`), `POST /query` y `/fields/values` ejecutan SQL de agregación en Athena (`QueryController.directQuery` → `DirectQueryService`). El objeto muestra «Consultando Athena…» mientras espera, el indicador **Consulta directa · Athena** (con caché, tiempo y bytes en el tooltip) y un aviso ámbar si no filtra por partición. No hay asociación con otras tablas (error claro), ni estados «excluidos», ni caja/distribución. Ver [26](./26-consulta-directa.md).
- Los **rótulos** de dimensiones/medidas usan el display de `/fields` (respeta overrides).

## Archivos
`frontend/js/app-hoja.js`, `frontend/js/hoja-render.js`, `frontend/js/chart-types.js`, `frontend/css/hoja.css`,
`backend: web/QueryController.java`, `engine/QueryEngine.java`, `engine/AssociativeJoin.java`.
