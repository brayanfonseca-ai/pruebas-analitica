# Módulo: Editor de hoja — Construir dashboards

El modo **edición** de la Hoja: construir el dashboard arrastrando gráficos, campos y elementos maestros a la rejilla, y ajustar propiedades.

## A nivel de usuario
- Botón **Editar hoja** activa el modo edición (botón pasa a **Listo**).
- Riel izquierdo de **activos**: Hojas, Marcadores, Campos, Elementos maestros, **Gráficos** (catálogo de tipos), Variables.
- Arrastras un tipo de gráfico a la rejilla, o un campo sobre un objeto para asignarlo como dimensión/medida.
- Panel derecho de **Propiedades**: título, dimensiones, medidas, estilo (orientación, dona, etiquetas de valor, etc.).
- El **asistente "estrellita"** aquí es un *diseñador*: propone y **crea** gráficos/KPIs/estructura; puede construir un dashboard completo de una instrucción.

## A nivel visual
- Rejilla de 24 columnas con objetos redimensionables/movibles; fantasma de posición al arrastrar.
- Catálogo de tipos en `chart-types.js` (barras, tarta, línea, combo, treemap, embudo, cascada, mapa, KPI, tabla, filtro, etc.; los `available:true` se pueden usar).
- Estilos en `frontend/css/hoja.css`.

## A nivel de desarrollo
- `frontend/js/app-hoja.js`: `setEdit(v)`, `renderChrome()`, drag & drop (`dragPayload`, `dropRect`), `addItem`, `defaultProps`. Objeto = `{id, type, x, y, w, h, props:{title, dims:[{source,table,field}], measures:[{...,agg}], look}}`.
- Persistencia: `POST/PUT /sheets`. El backend **normaliza** objetos "planos" (los que manda el MCP/IA con `dimension`/`measure`) al formato interno vía `SheetObjectNormalizer` (resuelve tabla, genera `id`, arma `props.dims/measures`). Por eso una hoja creada por IA se pinta igual que una hecha a mano.
- El asistente usa `aiDisenar`; si devuelve `action` (`build-sheet`/`add-objects`), `applyPlan()` crea los objetos reales en la hoja.

## Archivos
`frontend/js/app-hoja.js`, `frontend/js/chart-types.js`, `frontend/js/hoja-templates.js`, `frontend/js/hoja-render.js`,
`backend: web/SheetController.java`, `repo/SheetRepository.java`, `repo/SheetObjectNormalizer.java`.


## Tabla simple: dimensiones encadenadas

En el objeto **Tabla simple** (`type: "table"`) cada dimensión que se añade es **una columna más** (como en Qlik o Power BI), no una alternativa.
- **Panel de propiedades**: el bloque *Dimensiones* muestra «Dimensión 1», «Dimensión 2», «Dimensión 3»… (hasta 8). «Añadir» agrega la siguiente columna; cada una se reordena con ▲/▼ (o arrastrando la manija ⋮⋮) y se quita con «Eliminar». El orden de la lista es el de las columnas.
- **Dimensiones alternativas**: siguen en su bloque aparte y son opcionales (intercambio en vivo desde el menú del objeto). En la tabla, una alternativa tiene el botón «＋ columna» para convertirla en columna.
- **Formato guardado**: `props.dims` es la lista de columnas y `props.altDims` las alternativas. Las hojas antiguas con una sola dimensión se ven igual que antes.
- **Consulta**: `buildQuery` (`hoja-render.js`) envía, con 2 o más dimensiones, `dimensions: [{table, field, expr?}, …]` además de `dimension` (= la 1.ª). `QueryEngine.aggregateChain` agrupa por la combinación de todas y responde `dimension_labels[k][fila]` + `series[m].values[fila]` (una fila por combinación; más de 50 000 se truncan con `warning`; 5 000 en consulta directa). Las dimensiones de otras tablas llegan por el camino de relaciones del modelo (`withDim`).
- **Render**: `renderChainedTable` pinta una columna por dimensión, la fila de totales y ordena por la 1.ª dimensión, luego la 2.ª… (o por la medida si el orden del objeto lo pide). En análisis, un clic en una celda de dimensión selecciona ese valor. «Ver datos» y «Descargar CSV» exportan todas las columnas.
- **Todas las fuentes**: las dimensiones encadenadas funcionan igual en tablas en memoria, **big data** (`BigTables.chainQuery`: `GROUP BY` de todas las dimensiones en DuckDB, hasta 50 000 combinaciones) y **consulta directa** (`DirectSql.chain` + `DirectQueryService.query`: mismo `GROUP BY` en Athena, con caché, cola, tope de filas de la consulta directa y aviso de truncado). Todas devuelven `dimension_labels[k][fila]`. Las selecciones siguen filtrando. Si el objeto mezcla campos de varias tablas, big data y consulta directa responden un aviso claro (no asocian tablas) en vez de quitar columnas; en memoria las dimensiones de otra tabla llegan por las relaciones. Las dimensiones calculadas no están disponibles en big data ni en consulta directa.
- **La medida es opcional** (como en Qlik): hace falta al menos **1 dimensión o 1 medida**. Solo con dimensiones, la tabla muestra las **combinaciones distintas** (`SELECT DISTINCT` / `GROUP BY` sin agregados), sin columna de medida ni fila de totales, con el mismo tope de filas y aviso de truncado. Solo con medidas, una fila con el valor de cada una. `buildQuery` envía `dimensions` también con 1 dimensión sin medidas y el backend acepta `measures: []` solo para `table` (`QuerySpec.distinctOnly()`); el resto de gráficos siguen exigiendo medida. Las hojas guardadas no cambian.
- **Normalizador**: `SheetObjectNormalizer` acepta hasta 8 dimensiones en `table` (`dimension: ['Region','Categoria','Canal']` desde el MCP) y ninguna medida.
- **MCP**: `create_sheet`/`update_sheet` con `dimension` como lista para `table` (y sin `measure` si se quiere solo combinaciones); `run_query` con `dimensions` (1-8) y `measures` opcional con `chart_type: "table"`.

## Dimensiones calculadas

Una dimensión ya no tiene que ser un campo: puede ser una **expresión por fila**.

- **Dónde**: Hoja en modo edición → *Elementos maestros* → **Dimensiones +** → pestaña **Calculada (expresión)**. También en el editor *fx* de la dimensión de un gráfico.
- **Ejemplos**:
  - `If([EDAD EN AÑOS] >= 40, 'Mayor de 40', 'Menor de 40')`
  - `Class([ANTIGÜEDAD EN MESES], 12)` → rangos «0 - 12», «12 - 24»…
  - `Year([FECHA RETIRO])`, `Month([FECHA CONTRATO])`
  - `[EMPRESA] & ' - ' & [CARGO]`
  - `If([ESTADO CONTRATO] = 'Activo', 'Vigente', 'Retirado')`
- **Funciones**: If, Class (rangos), Match, Year, Month, Day, Round, Floor, Ceil, Abs, Upper, Lower, Trim, Len, Left, Right, Mid, Replace, Alt, IsNull, Num, Text, Date; operadores `&` `+ - * /` `= <> < > <= >=` `AND OR NOT`.
- **Probar** muestra la tabla, cuántos valores distintos da y unos ejemplos antes de guardar.
- **Reglas**: todos los campos deben estar en una misma tabla; el **nombre** es el campo por el que se agrupa, selecciona y filtra, así que no puede coincidir con un campo existente ni con otra dimensión calculada.
- **Cómo funciona**: `Expressions.compile` marca la dimensión como calculada (`resolved = {table, field: nombre, expr, calculated}`); en cada `/query` `QueryController` añade a la tabla una columna con `Expressions.withCalculated` (evaluada con `RowExpression`) para las dimensiones calculadas maestras y la de la propia consulta (`dimension.expr`). Así funcionan igual que un campo: agrupación, selecciones, filtros por objeto, panel de filtrado (`/fields/values`) y asociación con otras tablas.
- **MCP**: `save_master_item` (kind `dimension` con la expresión) y `parse_expression` (con `name`) para probarla.


## Estudio de expresiones

Crear o editar una **medida** o **dimensión** maestra, y el botón **fx** de un gráfico, abren el **Estudio de expresiones** (`frontend/js/expr-studio.js`): una ventana amplia (hasta 1320 × 820 px) con tres zonas.
- **Izquierda**: nombre, descripción (amplia) y **tipo detectado en vivo** (Campo · Dimensión calculada · Medida).
- **Centro**: editor grande con números de línea y **resaltado de sintaxis** (campos, textos, números, funciones, operadores), barra de operadores, **Probar** (`Ctrl+Enter`, valida en el motor y muestra tabla, campos usados y valores de ejemplo; en medidas, el resultado con todos los datos), **Ordenar** (`Ctrl+Shift+F`, parte If anidados en varias líneas), aviso inmediato de paréntesis, corchetes o comillas sin cerrar, y contador de caracteres y líneas.
- **Derecha**: catálogo con **Campos** (buscables, por tabla, con tipo; en medidas, accesos rápidos Σ Sum y # Count), **Funciones** (firma y descripción; un clic inserta la plantilla) y **Ejemplos** construidos con los campos reales del modelo.
- Las expresiones en varias líneas se guardan en una sola línea para el motor.
- Las expresiones se escriben en **SQL** (`SUM(ventas)`, `COUNT(*) FILTER (WHERE …)`, `CASE WHEN …`); las de sintaxis anterior se convierten al abrir. Incluye una **ayuda de IA** (máx. 500 caracteres) y un **panel de formato** (moneda, millones, kg, °C, fechas…), también disponible junto a cada medida y dimensión en las propiedades del gráfico. Ver [19 · SQL, formato e IA](./19-sql-formato-ia.md).

## Medidas compuestas

Una medida ya no es solo una agregación sobre un campo. Puedes escribir:
- **Aritmética entre agregaciones**: `Count([FECHA RETIRO]) / Count([CEDULA]) * 100`, `Max([EDAD EN AÑOS]) - Min([EDAD EN AÑOS])`, `Sum([VALOR MOVIMIENTO]) / Count(DISTINCT [CEDULA])`.
- **Agregación sobre una expresión por fila**: `Sum(If([ESTADO CONTRATO] = 'Inactivo', 1, 0))` (cuántos cumplen una condición). Dentro de la agregación valen todas las funciones de las dimensiones calculadas (If, Year, Upper…) y también los nombres de las dimensiones calculadas maestras.
- **Count(DISTINCT [campo])**: valores distintos (personas únicas).
- **Funciones sobre el resultado**: `Round(Sum(If([ESTADO CONTRATO] = 'Inactivo', 1, 0)) / Count([CEDULA]) * 100, 2)`, `If(Count([x]) > 0, …, 0)`.
- **Reglas**: cada campo va dentro de una agregación; todos los campos en una misma tabla; no se anidan agregaciones (`Sum(Count(…))`). Dentro de una compuesta, **Count cuenta valores no vacíos** y una división por cero da 0.
- **Cómo funciona**: `Expressions.compile` extrae cada `Func(...)` (paréntesis balanceados), lo sustituye por `[__a0]`, `[__a1]`… y devuelve `{table, field, agg, formula, parts:[{agg, field|expr, distinct}], composite:true}`. `QueryEngine.aggregateComposite` calcula cada parte sobre las filas del grupo y evalúa la fórmula con `RowExpression`. Si la dimensión está en otra tabla, cada fila de la tabla de la medida toma la etiqueta por la clave compartida (no se pre-agrega, porque un % no es aditivo). `/expressions/parse` devuelve además `value` (el total con todos los datos) y el estudio lo muestra al **Probar**, con las agregaciones combinadas.

## Métricas certificadas e historial

- En el estudio de un elemento maestro existente aparece el bloque **Gobierno**: estado (✓ Métrica certificada, por quién, cuándo y la nota) y los botones **✓ Certificar / Quitar certificación** (solo con `apps:publish`) y **⟲ Historial · vN**.
- Una métrica certificada lleva la insignia **✓ Certificada** en *Elementos maestros* y aparece primero (con ✓) al elegir una medida para un gráfico. Solo quien puede publicar la modifica o la borra (403 para el resto). La IA la recibe en su contexto como definición oficial y la usa tal cual.
- **Historial**: cada cambio de nombre, expresión o descripción crea una versión (`master_item_versions`) con autor, fecha y mensaje («Creación», «Cambio de expresión»…). Desde el historial puedes **Ver** una versión (la carga en el editor) o **Restaurar** (se valida y queda como versión nueva; nada se reescribe).
- API: `POST /apps/{id}/master-items/{itemId}/certify` `{certified, note?}`, `GET …/versions`, `POST …/versions/{v}/restore`. MCP: `certify_master_item`, `list_master_item_versions`, `restore_master_item_version`.

## Comentarios sobre objetos

- Menú **⋯** de cualquier objeto → **Comentarios (N)**. El hilo muestra autor, fecha, el punto al que se refiere y acciones **Ver ese punto** (vuelve a aplicar la selección que había al comentar), **Marcar resuelto / Reabrir** y **Borrar** (autor o quien publica).
- Al escribir con selecciones activas puedes **anclar el comentario a la selección actual** («EMPRESA = Vigía»). `Ctrl+Enter` envía.
- Los objetos con comentarios sin resolver muestran el chip **💬 N** en la esquina inferior izquierda; un clic abre el hilo.
- Cualquiera que vea la app comenta (también un visualizador en Producción). No aparece en tableros incrustados.
- API: `GET/POST /apps/{id}/comments`, `PUT/DELETE /apps/{id}/comments/{commentId}` (tabla `comments`). MCP: `list_comments`, `add_comment`, `resolve_comment`, `delete_comment`.

## Auditoría del panel de propiedades (expresiones, módulos y ejes)

- **Botones fx de Título, Subtítulo y Nota a pie de página**: abren el Estudio de expresiones en **modo texto** (`openTextExpression` → `openExprStudio({mode:"text"})`), como el fx de Título en Qlik Sense: sin TIPO ni FORMATO numérico, con ayuda y ejemplos de cadenas (`&`, `Num()`, `Date()`, `If()`, `Upper()`, `Lower()`). Al aceptar se escribe `=<expresión>` en el campo y se guarda. Un texto que empieza por `=` se evalúa en el cliente (`text-expr.js`, `evalText` en `app-hoja.js`): se separa por `&`, los literales `'texto'` se unen tal cual y cada agregación o cálculo se resuelve con `POST /apps/{id}/expressions/parse` + `POST /apps/{id}/query` y las selecciones actuales; si la expresión no es válida se muestra el texto tal cual. Junto a Título y Subtítulo, los enlaces **Aa · Estilo del título** y **Aa · Estilo del subtítulo** abren Aspecto → Estilos (tipo de letra, tamaño, color, negrita y alineación) y resaltan el grupo correspondiente. En modo diseño, el título muestra la expresión al pasar el cursor. Al aceptar el editor, la expresión se escribe directamente en `props.title` / `subtitle` / `footnote` del objeto vigente (antes se escribía en el campo del panel, que podía haberse repintado mientras el editor estaba abierto, y el cambio se perdía).
- **Módulos adicionales → Manejo de datos**:
  - «Incluir valores cero» viene activado. Si se desactiva (`addons.includeZero = false`), `applySortLimit` (`hoja-render.js`) quita las categorías cuyas medidas son todas 0 o nulas.
  - «Condición de cálculo» (`addons.calcCond`) se evalúa antes de pedir los datos (`evalCondition`): `<medida o número> <op> <medida o número>` con `> < >= <= = <>`, o una medida sola (≠ 0). Si no se cumple, el objeto muestra `addons.calcMsg`.
- **Líneas de referencia por dimensión** (`addons.dimRefLines`) y **Formas** (`addons.shapes`, banda o rectángulo entre `from` y `to`): las dibuja el plugin `shapesPlugin` de Chart.js en `hoja-render.js`. Antes se guardaban sin pintarse.
- **Eje X / Eje Y**: «Mostrar cuadrícula» (`look.xGrid`, por defecto apagada; `look.yGrid`, por defecto encendida) y rango del eje de valores (`look.yMin` / `look.yMax`; vacío = automático; en barras horizontales se aplica al eje X).

## Un solo menú flotante a la vez

Perfil, lanzador de secciones, ayuda y notificaciones son excluyentes: abrir uno cierra los demás (`closeProfile()` en `topbar.js`, que además cierra el perfil con cualquier `pointerdown` fuera de él). Los disparadores del perfil (`app.js`, `hub-nav.js`) y del lanzador, la ayuda y las notificaciones ya no detienen la propagación del clic, para que los cierres por clic de los menús de espacio, hoja y aplicación también se ejecuten. Los menús ⋯ de objetos, el selector de color (`.cp-pop`) y el desplegable de filtros (`.ho-selpop`) se cierran al pulsar fuera (`pointerdown` / `mousedown` en captura).

El lanzador, la ayuda y las notificaciones tienen un fondo a pantalla completa que tapaba los demás botones de la barra: con un menú abierto, pulsar el perfil o la campana solo cerraba el menú. `closeAndPass()` (`topbar.js`) cierra el panel y, si bajo el cursor hay otro botón de `.q-top-actions`, lo activa en el `click` siguiente (que se detiene en el fondo para que no cierre el menú recién abierto). El botón que abrió el panel solo lo cierra.

## Menú del objeto, clic derecho y barra de edición

- **Menú ⋯ y clic derecho** (`openObjMenu`): Ver detalles · Pantalla completa · **Ver datos** · **Descargar datos (CSV)** · **Descargar como imagen (PNG)** · Comentarios · y en diseño Copiar, Duplicar y Eliminar. El clic derecho sobre un objeto abre el mismo menú en el punto del cursor (y en diseño lo selecciona), como en Qlik Sense.
  - *Ver datos* y *Descargar datos* ejecutan la misma consulta que dibuja el objeto (`buildQuery` + `POST /apps/{id}/query`, con las selecciones actuales); la tabla se pinta con `renderTable` en una ventana y el CSV lleva `;` como separador y BOM UTF-8 (Excel en español). Se ven deshabilitados, con el motivo en el `title`, en objetos sin medidas (panel de filtrado, organigrama, objetos del cuadro de mando y de ML).
  - *Descargar como imagen* copia el `<canvas>` del gráfico sobre el color de fondo del objeto. Solo existe para los gráficos de Chart.js (barras, líneas, tarta, combinado, dispersión, radar); en los gráficos HTML/SVG (cascada, mekko, mapa…) se ve deshabilitado con el motivo.
- **Barra de edición** (`syncTools`): Cortar, Copiar y Eliminar se deshabilitan sin objeto seleccionado; Pegar, sin nada copiado; Deshacer y Rehacer, sin historial. El `title` añade el motivo. Se recalcula al seleccionar (`renderProps`), al guardar historial (`pushHistory`) y al copiar.
- **Gráfico de dispersión**: con «Mostrar etiquetas de valores» cada burbuja se rotula con su valor de dimensión (antes salía «[object Object]»).
- **Eje de categorías**: `autoSkipPadding` 20 para que las fechas largas no queden pegadas.
- **Orden automático** (`applySortLimit`, `sort.by` «auto» o vacío): si todas las etiquetas de la dimensión son fechas `AAAA-MM-DD…` o números, se ordenan de menor a mayor, como hace Qlik por defecto. Antes quedaban en el orden de carga y la línea de tiempo saltaba de un mes a otro.

## Propiedades de hoja

Título, descripción, espaciado de cuadrícula (`grid`, `gutterPx`), tamaño (`size`, `cols`, `cellH`), formato de pantalla pequeña (`small`), ampliar hoja (`extend`) y **color de fondo** (`props.bg`, con el selector de color del hub; «Usar el fondo del tema» lo quita). `relayout()` pinta `bg` como `background-color` de la rejilla; la cuadrícula de diseño sigue encima.

## Panel de propiedades: solo opciones con efecto

Auditoría por tipo (24 tipos de datos, cada opción de Aspecto activada y comparada con el objeto dibujado). Cambios:

- **Tamaño de letra** y **Espaciado y relleno** (Presentación) ahora también se aplican a los objetos dibujados en HTML (tabla, tabla dinámica, mapa, indicador, embudo, cascada, bloques, cuadrícula, histograma, caja, distribución, viñetas, sankey, organigrama, nube de palabras): `renderContent` pone `data-fs` / `data-pad` en `.ho-obj-inner` y `hoja.css` escala los tamaños con `--ho-fs` (0,88 / 1,2) y ajusta el margen del cuerpo. En Chart.js los sigue aplicando `renderChart`.
- **Colores** en bloques y embudo (`_cOf` en `hoja-render.js`): por dimensión con la paleta elegida (por defecto) o «Un solo color» con el color del objeto. Antes usaban siempre la paleta base. En la **tarta**, «Un solo color» pinta todos los sectores iguales; el selector muestra «Por dimensión» por defecto en tarta, bloques y embudo (`byDimOf`), que es como se dibujan.
- **Gráfico de cuadrícula**: la intensidad usa el color del objeto (antes, verde fijo). No dibuja leyenda, así que ya no ofrece controles de leyenda (`legend:false` en `chart-types.js`). El **mapa** (vista de lista con barras) tampoco.
- **Etiquetas de valores**: solo en Chart.js (apagadas por defecto) y en bloques y embudo (encendidas por defecto; la casilla ahora lo refleja).
- **Eje X / Eje Y**, **Líneas de referencia**, **Formas** y **Barra de desplazamiento** solo aparecen en gráficos de Chart.js con ejes (`cjsAxes`). Cascada, histograma, caja y distribución se dibujan en HTML y no los aplicaban. El diagrama de caja ya no ofrece orientación (siempre vertical).
- **Estilos**: «Etiquetas de los ejes», «Títulos de los ejes», «Etiquetas de valores» y «Leyenda» solo en Chart.js; la tabla simple conserva «Texto de las celdas» y «Cabecera»; el KPI, «Etiqueta de la medida» y «Valor del KPI».
- **Información sobre herramientas** solo en Chart.js (los gráficos HTML muestran siempre el valor en el `title` del elemento). «Etiquetas de los ejes» ya no aparece en la tarta (no tiene ejes).
- Sin efecto visible por diseño (igual que en Qlik): «Mostrar detalles» y «Menú activable» cambian el menú del objeto, no el dibujo; «Exención de responsabilidad» necesita texto; «Valores perdidos» solo se nota con huecos en los datos; «Leyenda» y «Paleta (cuando hay varias medidas)» con una sola medida.

## Objetos del cuadro de mando (grupo «Cuadro de mando»)

Código: `frontend/js/hoja-objetos.js` (render, acciones y panel), `frontend/js/hoja-vars.js` (almacén de variables y `$(nombre)`), adaptador `dashHost` en `app-hoja.js`. Estilos `.dx-*` en `css/hoja.css`. Al seleccionar uno, **Propiedades › Configuración** se abre sola. Su configuración vive en `props.dash` (más `props.text`, `props.imageUrl`, `props.videoUrl`). En modo **Diseñar** no ejecutan nada (controles deshabilitados). Sin configurar muestran un estado vacío que dice qué falta.

| Objeto | Qué hace | `props.dash` |
|---|---|---|
| Botón | Cadena de acciones en orden | `label`, `size` (s/m/l), `icon`, `bg`, `color`, `actions[]` |
| Entrada variable | Lee y escribe una variable | `variable`, `label`, `mode` (text/select/buttons/slider), `options` ("a;b;c"), `min`, `max`, `step` |
| Deslizador | Sobre un campo numérico o de fecha (rango o valor único) o sobre una variable | `source` (field/variable), `field`, `range`, `variable`, `min`, `max`, `step`, `label` |
| Selector de fechas | Calendario de fecha única o rango sobre un campo de fecha (AAAA-MM-DD o DD/MM/AAAA) | `field`, `mode` (range/single), `label` |
| Animador | Recorre los valores de un campo seleccionándolos uno a uno (▶ ⏸ ⏮ ⏭ ⏹) | `field`, `speed` (ms), `loop`, `accumulate`, `label` |
| Información en LN | Resumen en texto (total, máximo, mínimo, concentración, tendencia) de una medida por una dimensión, con `POST /apps/{id}/query`; sin IA externa. La tendencia solo si la dimensión es numérica o de fecha | `dim`, `measure`, `agg` |
| Imagen | URL http(s), `data:image/` o ruta `/…` | `fit` (contain/cover/fill), `align`, `alt`, `link` |
| Vídeo | mp4/webm o enlace de YouTube/Vimeo | `controls`, `autoplay` (sin sonido), `loop` |
| Menú de navegación | Botones o pestañas hacia las hojas | `orientation` (h/v), `style` (buttons/tabs), `sheetIds[]` (vacío = todas) |
| Línea | Separador | `orientation`, `thickness` (1-12), `lineStyle`, `color` |
| Texto | `props.text` con `$(variable)` | `fontSize`, `bold`, `italic`, `color` (+ `look.textAlign`) |

**Acciones del botón** (`actions[]`, `type`): `goSheet` {mode first/next/prev/id, sheetId} · `clearAll` · `clearField` {field} · `selectValues` {field, values "a;b", add} · `selectAll` {field} · `setVar` {name, value} · `openUrl` {url http(s), newTab} · `reload` (`POST /apps/{id}/schedule/run`). Si una acción falla, se muestra el aviso y se corta la cadena. `goSheet` también corta la cadena.

### Variables
Tabla `app_variables` (migración `20261225000000_variables`), endpoints `GET|POST /api/v1/apps/{appId}/variables` y `PUT|DELETE …/variables/{id}` (`VariableController`). Nombre: letras, números y `_` (máx. 40), único por app. El valor guardado es el **inicial**; lo que se cambia al usar la hoja vale solo para la sesión del navegador (`sessionStorage`). Se gestionan en el panel de Botón, Entrada variable, Deslizador y Texto. `$(nombre)` se sustituye en el texto de los objetos Texto y Botón, y en la fórmula/partes de medidas compuestas al construir cada consulta. Limitación: el Estudio de expresiones valida la sintaxis en el servidor y puede rechazar `$(…)` al crear una medida maestra.

## Colocación automática y contenedores

Código: `frontend/js/hoja-layout.js` (motor de colocación, funciones puras), `frontend/js/hoja-containers.js` (contenedores) y el pegamento en `app-hoja.js` (`placeNew`, `insertChild`, `moveIntoContainer`, `extractChild`, `onChildPointerDown`, `mountChild`). Estilos al final de `css/hoja.css`.

### Colocación sin solapes

- **Soltar un objeto nuevo** (`findPlacement`): si el área bajo el puntero está libre se queda ahí. Si está ocupada o no cabe, va al **hueco libre del mismo tamaño más cercano** (hasta 6 celdas de distancia); si no lo hay, se **encoge al mayor rectángulo libre que contiene el punto** (mínimo 2×2); si tampoco, va **debajo del último objeto** y la hoja se **alarga** (se activa `props.extend`). El fantasma muestra la posición, el tamaño final (`W×H`) y una nota («Se ajusta al hueco libre», «Se amplía la hoja»).
- **Mover y redimensionar** (`pushDown`): el objeto nunca se rechaza; los que chocan **bajan en cascada** y se ve la vista previa mientras se arrastra (borde discontinuo y «empuja N»). Si algo queda por debajo de la hoja visible, se activa «Ampliar hoja».
- **Pegar** usa el mismo motor. La rejilla sigue siendo de 24 columnas (o las del tamaño personalizado) y 200 filas como máximo.
- **Contenido adaptable**: los estados vacíos («Medidas», «Añadir», «Haz clic para añadir un título») usan *container queries* sobre el propio objeto y se compactan en objetos pequeños (p. ej. 4×2 celdas). Los gráficos se redibujan solos al cambiar de tamaño (Chart.js responsive; las extensiones tienen su propio observador).

### Contenedores

Todo vive en `props` del contenedor, así que viaja con la hoja y con `create_sheet` / `update_sheet`. Un hijo es `{id, type, props}` (mismos `props` que un objeto de la hoja; se pinta con el mismo `renderContent`, se selecciona y se edita en el panel derecho). No se permiten contenedores dentro de contenedores.

| Tipo | Formato |
|---|---|
| `tabcontainer` | `props.children = [{id, type, props, tab}]` (una pestaña por hijo; `tab` = título) y `props.activeTab` (índice de la activa). |
| `layoutcontainer` | `props.children = [{id, type, props, x, y, w, h}]` con `x,y,w,h` en **% del contenedor** (0–100): se redimensiona con él. Los hijos se colocan libremente y pueden solaparse. |
| `matrixcontainer` | `props.matrix = {rows, cols}` (1–12) y `props.children = [{id, type, props}]`; el hijo *i* ocupa la celda *i* (por filas); si hay más hijos que celdas se añaden filas. |

Interacción en modo diseño:

- Arrastrar un tipo del panel izquierdo **sobre** un contenedor lo añade dentro (el contenedor se resalta; en la matriz, la celda bajo el puntero).
- Arrastrar un objeto de la hoja sobre un contenedor lo **mueve dentro**. Arrastrar un hijo fuera del contenedor lo devuelve a la hoja (con fantasma) y arrastrarlo sobre otro contenedor lo traslada. También hay botones ⤴ (sacar) y ✕ (quitar) en cada hijo y en el panel de propiedades.
- Pestañas: clic cambia; doble clic renombra; × quita; ↑/↓ reordena (panel **Datos**).
- Diseño: los hijos se mueven y se redimensionan con las asas. Matriz: arrastrar un hijo a otra celda lo reordena.
- Con un hijo seleccionado, el panel de propiedades muestra «◂ Volver a …» para regresar al contenedor.
- Deshacer/rehacer, copiar (un hijo copiado se pega como objeto de la hoja), cortar y suprimir funcionan también con hijos.

MCP: el formato está descrito en `list_chart_types` → `cuadro_de_mando_props` (`tabcontainer`, `layoutcontainer`, `matrixcontainer`, `colocacion`); se crean con `create_sheet` / `update_sheet` incluyendo `props.children`.

## Cascada, mekko, mapa y ajustes de la QA de proyecto

- **Gráfico en cascada** (`waterfall` y el heredado `variance`; `renderWaterfall` en `hoja-render.js`, SVG): como el Waterfall de Qlik, cada valor de la dimensión suma o resta al acumulado. Dibuja eje de valores con marcas redondas y rejilla, eje de categorías (gira las etiquetas si no caben), conectores punteados entre barras y etiquetas de valor (`+420`, `-150`, acumulado en subtotales y total). Presentación: colores de **Subida / Bajada / Total** (`look.wfUp`, `look.wfDown`, `look.wfTotalColor`), **Mostrar barra de total final** (`look.wfTotal`, por defecto sí), **Subtotales después de** (`look.wfSubtotals`, valores de la dimensión separados por coma: tras cada uno se intercala una barra con el acumulado) y títulos de ejes (`xTitle`, `yTitle`). Un clic en una barra selecciona su valor. Se redibuja al cambiar de tamaño (`ResizeObserver`).
- **Mekko** (`render: "mekko"`, `renderMekko`): columnas de **ancho variable** apiladas al 100 %. Dimensión 1 = columna, dimensión 2 (opcional) = segmento; medida 1 = valor del segmento, medida 2 (opcional) = ancho de la columna (sin ella, el total de la columna). Bajo cada columna se ve su etiqueta y su % del ancho total; en cada segmento, su % dentro de la columna; leyenda con la paleta. Orden por defecto: la columna más ancha primero; respeta «Ordenar» y el límite Top N. Los datos se piden por cada valor de la 2.ª dimensión (`api.query` con ese valor como selección).
- **Tabla dinámica** (`pivot`; rama `r === "pivot"` de `renderContent` en `app-hoja.js`, `assemblePivot` / `renderPivot` / `pivotPlace` en `hoja-render.js`): como Excel o Qlik. Hasta **4 dimensiones y 4 medidas**. Cada dimensión tiene **Ubicación: Filas / Columnas** en el panel (`item.pivot = "row" | "col"`; sin valor, la 2.ª va en columnas y el resto en filas; ▲/▼ cambian el nivel). Las de fila se anidan en forma compacta (una columna con sangría) con **+/−** por grupo y **Expandir todo / Contraer todo**; el estado vive en memoria por objeto (`pivotUi`). Cada fila de grupo muestra su **subtotal**, abajo va la fila **Total** y a la derecha la columna **Total** (Presentación → Mostrar totales, `look.totals`). Las dimensiones de columna forman cabeceras de varios niveles y cada medida es una subcolumna. Cabecera y primera columna fijas, fila Total fija abajo, desplazamiento horizontal y vertical; formato por medida (`item.fmt`) y por dimensión; orden de miembros con «Ordenar por este campo» (alfabético por defecto o numérico, asc/desc). Clic en un miembro de fila o de columna = selección asociativa en su campo; los excluidos se atenúan. Tope de **2000 filas** visibles y **150 columnas** con aviso. Consultas: una con `dimensions` = todas las de fila y columna (GROUP BY de todas, `dimension_labels`); Suma y Recuento suman esas celdas para subtotales y totales; Promedio, Mín., Máx. y medidas compuestas se piden en consultas propias sin la dimensión totalizada (por nivel de fila, con y sin las columnas), en paralelo, nunca sumando celdas. Sin medidas o dimensiones se ve el estado vacío del objeto; sin filas, «No hay datos para la selección actual».
- **Mapa** (`renderMap`): mapa **Leaflet 1.9.4** cargado bajo demanda desde jsDelivr (igual que Chart.js) con teselas de OpenStreetMap. La dimensión de ubicación se busca en la tabla embebida `frontend/js/map-geo.js` (33 departamentos, unas 70 ciudades de Colombia, capitales latinoamericanas y unos 60 países, sin tildes ni mayúsculas; también acepta «lat, lng» o «Medellín, Antioquia»). Cada ubicación es una burbuja de tamaño proporcional a la medida (color = Aspecto → Color), con tooltip y clic para seleccionar. Leyenda de tamaños abajo a la izquierda y, si el objeto tiene ancho, lista lateral con barras; las ubicaciones desconocidas aparecen «sin coordenadas» en la lista.
- **Líneas de referencia**: cada línea tiene **Texto de la línea** (`show`: `both` etiqueta y valor, `label` solo etiqueta, `value` solo valor). El texto lleva fondo y su caja se reserva para que las etiquetas de valor de las barras no lo pisen (se desplazan dentro de la barra, en blanco).
- **Panel de filtrado estrecho** (`renderFilterPane`): con menos de ~210 px por lista, los valores se ajustan en varias líneas en vez de cortarse y, con varias dimensiones, las listas se colapsan a **encabezados desplegables** (una abierta a la vez, con el nº de seleccionados). El texto completo sigue en el tooltip.
- **Barra de filtros**: el chip y su desplegable muestran la etiqueta de la dimensión maestra que usa el campo (o la etiqueta de la dimensión en la hoja o el nombre visible del campo) en vez del nombre técnico (`fieldLabel` en `app-hoja.js`).
- **Gráficas personalizadas**: el hipercubo lleva el formato numérico efectivo de cada medida y dimensión (el propio o el de la maestra): `qText` sale formateado y `qNum` conserva el número (`measCell`/`dimCell` en `extension-runtime.js`).
- **Contenedor de pestañas**: al arrastrar un gráfico del panel sobre el cuerpo de una pestaña se marca el destino («Suelta para añadir … como pestaña nueva») y al soltar se crea una pestaña nueva con ese gráfico.

## Dimensiones jerárquicas y drill-down

- **Crear/editar**: *Elementos maestros → Dimensiones → «+» → Jerárquica* (o el lápiz de una existente). Se eligen los niveles en orden (País › Departamento › Ciudad). La jerarquía aparece con su icono en la lista, en el catálogo de dimensiones de un gráfico y en la Capa de negocio ([06](./06-modelo-logico.md)).
- **En un gráfico** (barras, líneas, tarta, tabla, combinado y el resto de objetos con dimensión; en el panel de filtrado se muestran todos los niveles): se ve el primer nivel; al hacer clic en un valor se selecciona y el objeto baja al siguiente nivel. Sobre el objeto hay una **ruta de navegación** («Geografía › Colombia › Antioquia › Ciudad»): un clic en el nombre vuelve al primer nivel y un clic en un valor sube a ese punto.
- **Sin estado propio**: el nivel visible es el primero que no tiene exactamente un valor seleccionado, así que las selecciones aparecen en la barra de filtros, afectan a todos los objetos (modelo asociativo) y quitarlas desde la barra también sube. Implementación: `drillProps`/`drillCrumbs`/`drillUp` en `app-hoja.js`; cada nivel se consulta como un campo normal, con el formato de la maestra.

## Diseño como Qlik: autocompletado, mover y redimensionar, Limitación, pantalla completa y lienzo sin márgenes
- **Autocompletado de campos** (`expr-studio.js`, `computeGhost` / `acceptGhost`, clase `.xs-ghost` en `theme.css`): al
  escribir «pla» en el editor de expresiones de una medida o dimensión aparece el resto del campo («cas») en gris. **Tab** o
  **Mayús sola** lo aceptan (el campo queda entre comillas si lo necesita); seguir escribiendo o Esc lo descartan. También
  sugiere funciones (`SUM(`). No sugiere dentro de textos entre comillas simples.
- **Mover y redimensionar** (`onObjPointerDown` en `app-hoja.js`): un objeto se mueve o se redimensiona con la primera
  pulsación, sin hacer clic afuera antes; `preventDefault` evita que el navegador empiece a seleccionar texto. Se
  redimensiona desde cualquier borde o esquina (`edgeHandle` / `EDGE_CURSOR`, franja de 8 px) y las asas miden 12 px.
- **Limitación** (Datos → dimensión, como Qlik; `limitField`, `limitIdx` en `hoja-render.js`): Sin limitación · Mayores
  (Top N) · Menores (Bottom N) · Medida mayor que · mayor o igual · menor que · menor o igual, siempre sobre la **primera
  medida**. Se guarda en `props.dims[0].limit = {mode: top|bottom|gt|ge|lt|le, n, value}` y la aplican barras, líneas, tarta,
  tabla, mekko y los demás que usan `applySortLimit`. Reemplaza «Ordenar por este campo» de cada medida o dimensión y la
  Limitación de Módulos adicionales; una hoja antigua con `addons.limit` se sigue viendo y se muestra como Top N. Al
  cambiar el modo la dimensión sigue abierta para escribir el número.
- **Pantalla completa mientras se diseña** (`expandObject`): en Diseñar, la vista ampliada ocupa el lienzo y deja visible
  el panel de **Propiedades** del objeto (lo selecciona y lo abre si estaba cerrado). Lo que se cambia en el panel se
  redibuja también en la vista ampliada (`fullId` en `renderContent`). Fuera de Diseñar la pantalla completa no cambia.
- **Sin márgenes en Diseñar**: los paneles de activos y de propiedades van pegados al lienzo (sin margen, sin esquinas
  redondeadas ni sombra); la rejilla ocupa todo el ancho entre los dos paneles.
- **MCP**: `create_sheet` / `update_sheet` aceptan `dimension: [{field, limit: {mode, n?, value?}}]`; el backend la conserva
  (`SheetObjectNormalizer.keepPresentation`).
