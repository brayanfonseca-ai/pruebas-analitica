/**
 * Esquemas de input (zod) de las tools de lectura (contexto) del MCP.
 *
 * Se exportan como "raw shapes" (objetos de ZodType) porque el SDK MCP
 * (server.tool / registerTool) recibe la forma del input como un record de
 * esquemas zod, no como un ZodObject ya cerrado.
 */

import { z } from "zod";

/** Identificador de aplicacion ZENTRA. */
export const appIdShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
};

/** appId + tableId (para leer una tabla concreta). */
export const tableIdShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
  tableId: z.string().min(1).describe("Identificador de la tabla (tableId)."),
};

/** appId + nombre de campo (para obtener los valores distintos de un campo). */
export const fieldValuesShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
  field: z
    .string()
    .min(1)
    .describe("Nombre del campo del que se quieren obtener los valores."),
  selections: z
    .record(z.string(), z.array(z.any()))
    .optional()
    .describe(
      "Selecciones actuales { <campo>: [valores] }. Con ellas cada valor devuelve su estado asociativo: selected (seleccionado), possible (compatible), alternative (este campo tiene seleccion y el valor es compatible con las demas) o excluded (incompatible con la seleccion de otros campos, tambien entre tablas asociadas).",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(5000)
    .optional()
    .describe("Maximo de valores (solo tablas en consulta directa; default 1000)."),
  search: z
    .string()
    .optional()
    .describe("Texto que debe contener el valor (solo tablas en consulta directa: se busca en Athena, sin distinguir mayusculas)."),
};

// ----------------------------------------------------------------------------
// Esquemas de input (zod) de las tools de ACCION (ejecucion) — FEAT-002.
// ----------------------------------------------------------------------------

/** Aggregaciones soportadas por el motor de query (default sum). */
export const aggEnum = z
  .enum(["sum", "count", "avg", "min", "max"])
  .describe("Agregacion: sum|count|avg|min|max (default sum).");

/** create_app {name}. */
export const createAppShape = {
  name: z
    .string()
    .min(1)
    .describe("Nombre de la nueva aplicacion (no vacio)."),
};

/** Referencia a dimension dentro de un QuerySpec. */
const dimensionSchema = z
  .object({
    table: z.string().min(1).describe("Tabla de la dimension."),
    field: z.string().min(1).describe("Campo de la dimension."),
  })
  .describe("Dimension de agrupacion: {table, field}. Omitir para KPI escalar.");

/** Referencia a una medida dentro de un QuerySpec. */
const measureSchema = z.object({
  table: z.string().optional().describe("Tabla de la medida (no hace falta si se envia 'expression')."),
  field: z.string().optional().describe("Campo de la medida (no hace falta si se envia 'expression')."),
  agg: aggEnum.optional(),
  label: z.string().optional().describe("Etiqueta opcional de la medida."),
  expression: z
    .string()
    .optional()
    .describe(
      "Medida fx (simple o COMPUESTA), p. ej. \"Count([FECHA RETIRO]) / Count([CEDULA]) * 100\", \"Sum(If([ESTADO]='Inactivo',1,0))\" o \"Count(DISTINCT [CEDULA])\". El tool la valida con /expressions/parse y envia {table, field, agg, formula, parts}.",
    ),
  formula: z.string().optional().describe("Formula externa de una medida compuesta (sobre [__a0], [__a1]…), tal como la devuelve parse_expression."),
  parts: z.array(z.record(z.string(), z.any())).optional().describe("Partes de una medida compuesta [{agg, field|expr, distinct}], tal como las devuelve parse_expression."),
});

/**
 * run_query {appId, dimension?, measures, chart_type?, selections?}.
 * Sin dimension -> KPI escalar en QueryResult.value; con dimension -> labels+series.
 */
export const runQueryShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
  dimension: dimensionSchema.optional(),
  dimension2: dimensionSchema
    .optional()
    .describe(
      "2.a dimension (requiere 'dimension'): devuelve en UNA consulta el cruce labels (1.a) x labels2 (2.a) con matrix[medida][i][j] (null = sin filas). Para tabla dinamica, cuadricula/heatmap y Sankey.",
    ),
  dimensions: z
    .array(dimensionSchema)
    .min(1)
    .max(8)
    .optional()
    .describe(
      "Dimensiones ENCADENADAS de una tabla simple (1 a 8): una fila por combinacion. La respuesta trae dimension_labels[k][fila] (valor de la dimension k), labels (= la 1.a) y series[m].values[fila]. Funciona en tablas en memoria, big data y consulta directa (GROUP BY de todas las dimensiones; las de otra tabla solo en memoria, con el modelo de relaciones; en big data y directa mezclar tablas da un error claro). Mas de 50 000 combinaciones (5 000 en consulta directa) se truncan con warning.",
    ),
  measures: z
    .array(measureSchema)
    .optional()
    .describe("Medidas a calcular. Obligatorias salvo en la tabla simple (chart_type 'table' o con 'dimensions'): sin medidas devuelve las combinaciones distintas de las dimensiones."),
  chart_type: z
    .string()
    .optional()
    .describe("Tipo de grafico sugerido (kpi|bar|pie|line|table)."),
  selections: z
    .record(z.string(), z.array(z.any()))
    .optional()
    .describe("Selecciones/filtros por campo: { <field>: [valores] }."),
};

/** query_distribution {appId, dimension, measure, detail?, points?, selections?}. */
export const queryDistributionShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
  dimension: dimensionSchema.describe("Grupo (una caja o una fila de puntos por valor): {table, field}."),
  measure: measureSchema.describe("La medida: {table, field, agg} o {expression}. Se evalua por cada valor de 'detail', o sobre cada fila si no hay detalle."),
  detail: dimensionSchema
    .optional()
    .describe("Campo de detalle {table, field} en el que se evalua la medida (p. ej. cliente: la venta total por cliente dentro de cada grupo). Obligatorio si la medida es compuesta."),
  points: z.boolean().optional().describe("true = incluir los puntos (hasta 600 por grupo, ordenados) para el diagrama de distribucion."),
  selections: z
    .record(z.string(), z.array(z.any()))
    .optional()
    .describe("Selecciones/filtros por campo: { <field>: [valores] }."),
};

/** set_script {appId, text}. */
export const setScriptShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
  text: z.string().describe("Texto completo del script de carga."),
};

/** Objeto de hoja (dashboard) para create_sheet/update_sheet. */
const sheetObjectSchema = z
  .object({
    type: z
      .string()
      .min(1)
      .describe(
        "Tipo de objeto. Datos: kpi|bar|line|pie|table (tabla simple: hasta 8 dimensiones encadenadas como columnas en memoria, big data y consulta directa; la medida es OPCIONAL, sin ella muestra las combinaciones distintas)|filterpane|combo|scatter|pivot (tabla dinamica: hasta 4 dimensiones en Filas/Columnas con {field, pivot:'row'|'col'} y hasta 4 medidas; subtotales, totales y +/- por grupo)|gauge|histogram|boxplot|treemap(block)|waterfall (ejes, subtotales, colores subida/bajada/total)|mekko (columnas de ancho variable al 100 %, hasta 2 dimensiones y 2 medidas)|funnel|sankey|map (mapa de burbujas por ciudad/departamento/pais)|text… (ver list_chart_types). Machine Learning: ml-clustermap|ml-elbow|ml-silhouette|ml-segments|ml-profile|ml-sizes|ml-actualpred|ml-importance|ml-coefs|ml-roc|ml-confusion|ml-leaderboard|ml-forecast|ml-corr|ml-pca|ml-anomaly|ml-rules|ml-metrics|ml-insights (requieren props.ml={experimentId,runId}; mas facil: add_ml_chart).",
      ),
    title: z.string().optional().describe("Titulo del objeto."),
    dimension: z
      .union([
        z.string(),
        z.object({ source: z.literal("master"), masterId: z.string(), label: z.string().optional() }).passthrough(),
        z.array(z.union([
          z.string(),
          z.object({ source: z.literal("master"), masterId: z.string(), label: z.string().optional() }).passthrough(),
          z.object({
            field: z.string(),
            pivot: z.enum(["row", "col"]).optional().describe("Solo pivot: la dimension va en Filas (row) o en Columnas (col)."),
            label: z.string().optional(),
            limit: z
              .object({
                mode: z.enum(["top", "bottom", "gt", "ge", "lt", "le"]),
                n: z.number().int().min(1).optional().describe("top/bottom: cuantos valores (default 10)."),
                value: z.number().optional().describe("gt/gte/lt/lte: el umbral de la primera medida."),
              })
              .optional()
              .describe("Limitacion de la 1.a dimension, como Qlik, sobre la PRIMERA medida: top N, bottom N, o solo los valores con medida > (gt) | >= (ge) | < (lt) | <= (le) value. Se guarda en props.dims[0].limit. Aplica a bar, line, pie, table, combo, mekko…"),
          }).passthrough(),
        ])).min(1),
      ])
      .optional()
      .describe("Campo de dimension, o lista de campos ['Region','Categoria'] para pivot, block (treemap) o filterpane con varios campos. En 'pivot' (hasta 4) cada item puede ser {field, pivot:'row'|'col'}: las de fila se anidan en ese orden (region > ciudad) y las de columna forman cabeceras de varios niveles; sin pivot, la 2.a va en columnas y el resto en filas. En 'table' la lista son dimensiones ENCADENADAS (hasta 8): cada una es una columna de la tabla en ese orden (Dimension 1, 2, 3…) y hay una fila por combinacion; las dimensiones alternativas (intercambiables) van aparte en props.altDims. Tambien {source:'master', masterId} para una dimension maestra; si es JERARQUICA (ver list_hierarchies / save_hierarchy) el objeto (bar, line, pie, table, combo...) hace drill-down: muestra el primer nivel, al seleccionar un valor baja al siguiente y la ruta de navegacion sube; en filterpane muestra todos los niveles."),
    measure: z
      .union([
        z.object({
          field: z.string().optional().describe("Campo de la medida."),
          agg: aggEnum.optional(),
          expression: z.string().optional().describe("Medida SQL simple o COMPUESTA (p. ej. \"ROUND(100.0 * COUNT(*) FILTER (WHERE \\\"ESTADO CONTRATO\\\" = 'Inactivo') / COUNT(CEDULA), 2)\"); se valida y se guarda como item fx."),
          label: z.string().optional().describe("Etiqueta de la medida."),
          fmt: z.record(z.string(), z.any()).optional().describe("Formato de presentacion: {type: number|integer|percent|currency|unit, decimals, scale: K|M|B|auto, prefix, suffix, currency: COP|USD|EUR} (p. ej. {type:'currency',currency:'COP',scale:'M',decimals:1} → $ 6,0 M). Sin fmt usa el de la medida maestra o el automatico."),
          source: z.enum(["master", "expr"]).optional().describe("'master' + masterId para usar una medida maestra."),
          masterId: z.string().optional(),
        }).passthrough(),
        z.array(z.record(z.string(), z.any())),
      ])
      .optional()
      .describe("Medida: {field, agg} | {expression} (fx, admite compuestas) | {source:'master', masterId}; o una lista de ellas."),
    x: z.number().optional().describe("Columna inicial (rejilla de 24 col)."),
    y: z.number().optional().describe("Fila inicial."),
    w: z.number().optional().describe("Ancho en columnas (rejilla de 24)."),
    h: z.number().optional().describe("Alto en filas."),
  })
  .passthrough();

/** create_sheet {appId, title?, description?, objects?, props?}. */
export const createSheetShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
  title: z.string().optional().describe("Titulo de la hoja/dashboard."),
  description: z.string().optional().describe("Descripcion de la hoja."),
  objects: z
    .array(sheetObjectSchema)
    .optional()
    .describe(
      "Objetos del dashboard (kpi|bar|pie|line|table|filterpane) con x,y,w,h en rejilla de 24 columnas.",
    ),
  props: z
    .record(z.string(), z.any())
    .optional()
    .describe("Propiedades libres de la hoja."),
};

/** update_sheet {appId, sheetId, title?, description?, objects?, props?}. */
export const updateSheetShape = {
  appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."),
  sheetId: z.string().min(1).describe("Identificador de la hoja (sheetId)."),
  title: z.string().optional().describe("Titulo de la hoja/dashboard."),
  description: z.string().optional().describe("Descripcion de la hoja."),
  objects: z
    .array(sheetObjectSchema)
    .optional()
    .describe(
      "Objetos del dashboard (kpi|bar|pie|line|table|filterpane) con x,y,w,h en rejilla de 24 columnas.",
    ),
  props: z
    .record(z.string(), z.any())
    .optional()
    .describe("Propiedades libres de la hoja."),
};

/** create_connection {appId, name, connector, space?, config}. */
export const createConnectionShape = {
  appId: z.string().min(1).optional().describe("Opcional y solo por compatibilidad: las conexiones son del USUARIO, no de una app."),
  name: z.string().min(1).describe("Nombre de la conexion."),
  connector: z
    .string()
    .min(1)
    .describe("Tipo de conector (ej. aws, postgres, csv)."),
  space: z.string().optional().describe("Espacio opcional de la conexion."),
  config: z
    .record(z.string(), z.any())
    .describe("Configuracion/credenciales del conector."),
};

/** test_connection {appId, connector, config}. */
export const testConnectionShape = {
  appId: z.string().min(1).optional().describe("Opcional y solo por compatibilidad: probar una conexion no depende de una app."),
  connector: z.string().min(1).describe("Tipo de conector a probar."),
  config: z
    .record(z.string(), z.any())
    .describe("Configuracion/credenciales del conector a probar."),
};

/** ai_modelar / ai_disenar: payload libre (Map). */
export const aiFreeShape = {
  payload: z
    .record(z.string(), z.any())
    .optional()
    .describe("Payload libre para el agente de IA (perfil de datos, modelo, etc.)."),
};

/** ai_analizar {pregunta, contexto?}. */
export const aiAnalizarShape = {
  pregunta: z.string().min(1).describe("Pregunta para el agente de IA."),
  contexto: z
    .record(z.string(), z.any())
    .optional()
    .describe("Contexto opcional para la pregunta."),
};

/** appId para delete_app / run_script. */
export { appIdShape as deleteAppShape };
