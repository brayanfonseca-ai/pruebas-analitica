/**
 * Tools de PLATAFORMA del MCP de ZENTRA: cubren todo lo que hace la UI y no
 * estaba en las tools de contexto/accion originales.
 *
 *  - Conexiones realizadas (stack global): listar, explorar, vista previa, cargar, borrar.
 *  - Datos: subir archivo (CSV/Excel), borrar tabla, preparacion de campos (overrides).
 *  - Modelo: asociaciones (recomendar, crear, aceptar, borrar) y Modelado de datos (relaciones campo A <-> campo B,
 *    clave compuesta, tabla de enlace, posiciones del lienzo).
 *  - Elementos maestros y validador de expresiones.
 *  - Modelo logico (documento, activar/reset, grupos, paquetes, jerarquias, comportamientos, periodos).
 *  - Hojas: borrar, visibilidad, catalogo de tipos, anadir gráficos de ML.
 *  - Experimentos de ML: CRUD, entrenar, ejecuciones, "Asociar a" (tabla + hoja).
 *  - Colecciones (solo organizan), grupos de usuarios y espacios (compartidos/gestionados), mover, publicar y duplicar apps.
 *
 * REGLA DEL PROYECTO: toda funcionalidad nueva de ZENTRA debe exponerse aqui
 * (o en action/context-tools) en el mismo cambio. Ver .kiro/steering/mcp-paridad.md.
 */

import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { z } from "zod";
import { get, post, put, del, postForm, toToolText } from "../http-client.js";
import { getBaseUrl } from "../config.js";
import type { ContextTool } from "./context-tools.js";
import { buildStory } from "./story.js";

const id = (d: string) => z.string().min(1).describe(d);
const appId = { appId: id("Identificador de la aplicacion (appId).") };
const A = (appIdValue: unknown) => `/api/v1/apps/${encodeURIComponent(String(appIdValue))}`;
const E = (v: unknown) => encodeURIComponent(String(v));

/** Formatos de tabla que acepta POST /apps/{appId}/tables y el límite de tamaño (1 GB; .xls 50 MB). */
const DATA_EXT = [".xlsx", ".xlsm", ".xlsb", ".xls", ".csv", ".tsv", ".txt"];
const MAX_UPLOAD = 1024 ** 3;
const MAX_XLS = 50 * 1024 ** 2;

/** Blob respaldado por el archivo en disco (no lo lee a memoria) tras validar formato y tamaño con el mismo mensaje que el servidor. */
async function fileBlob(path: string): Promise<Blob> {
  const ext = extname(path).toLowerCase();
  if (!DATA_EXT.includes(ext)) throw new Error(`Formato no soportado: ${basename(path)}. Usa Excel (.xlsx, .xlsm, .xlsb, .xls) o texto (.csv, .tsv, .txt).`);
  const size = (await stat(path)).size;
  if (size > MAX_UPLOAD) throw new Error(`${basename(path)} pesa ${(size / 1024 ** 3).toFixed(2)} GB y el límite es 1 GB por archivo.`);
  if (ext === ".xls" && size > MAX_XLS) throw new Error(`${basename(path)} pesa ${(size / 1024 ** 2).toFixed(1)} MB; los .xls se limitan a 50 MB (guárdalo como .xlsx).`);
  return openAsBlob(path);
}
const free = (d: string) => z.record(z.string(), z.any()).describe(d);

/** Quita claves undefined para no enviarlas al backend. */
function pick(args: Record<string, unknown>, keys: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) if (args[k] !== undefined) out[k] = args[k];
  return out;
}

/* ------------------------------------------------------------------------ */
/* Catalogos estaticos (para que el agente sepa que puede pedir)             */
/* ------------------------------------------------------------------------ */

const ML_ALGORITHMS = {
  nota: "POST train_model con {algorithm, params}. 'features' = lista de campos numericos (rules: categoricos). Campos por nombre fisico de la tabla del experimento.",
  segmentacion: {
    kmeans: { params: { features: "string[] (>=2 numericos)", k: "int (0/omitir = automatico por silueta)", standardize: "bool (default true)" } },
    hierarchical: { params: { features: "string[] (>=2)", linkage: "ward|average|complete|single", k: "int (0 = automatico)" } },
    dbscan: { params: { features: "string[] (>=2)", eps: "number (omitir = automatico)", minPts: "int (omitir = automatico)" } },
  },
  exploracion: {
    pca: { params: { features: "string[] (>=2)" } },
    correlation: { params: { features: "string[] (>=2)" } },
    anomaly: { params: { features: "string[] (>=1)", method: "both|zscore|iqr", threshold: "number (default 2.5)" } },
    rules: { params: { features: "string[] categoricos (>=2)", minSupport: "0.01-0.9 (0.1)", minConfidence: "0.05-1 (0.5)" } },
  },
  regresion: {
    linear: { params: { target: "campo numerico", features: "string[]", testSize: "0-0.5 (0.2)" } },
    ridge: { params: { target: "", features: "", lambda: "number (1)", testSize: "" } },
    lasso: { params: { target: "", features: "", lambda: "number (0.1)", testSize: "" } },
    poly: { params: { target: "", features: "", degree: "2|3|4", lambda: "number (1)", testSize: "" } },
    tree: { params: { task: "regression", target: "", features: "", maxDepth: "1-12 (5)", minLeaf: "int (5)" } },
    forest: { params: { task: "regression", target: "", features: "", nTrees: "5-300 (60)", maxDepth: "1-12 (8)", minLeaf: "int (3)" } },
    gbm: { params: { task: "regression", target: "", features: "", rounds: "10-400 (80)", learningRate: "0.01-1 (0.1)", maxDepth: "1-6 (3)" } },
    knn: { params: { task: "regression", target: "", features: "", k: "1-50 (5)" } },
  },
  clasificacion: {
    logistic: { params: { target: "campo (categorico o numerico con threshold)", features: "string[]", positive: "valor de la clase positiva (opcional)", threshold: "number (objetivo numerico)", testSize: "" } },
    bayes: { params: { target: "", features: "", positive: "", threshold: "" } },
    tree: { params: { task: "classification", target: "", features: "", maxDepth: "", minLeaf: "" } },
    forest: { params: { task: "classification", target: "", features: "", nTrees: "", maxDepth: "" } },
    gbm: { params: { task: "classification", target: "", features: "", rounds: "", learningRate: "", maxDepth: "" } },
    knn: { params: { task: "classification", target: "", features: "", k: "" } },
  },
  series: { forecast: { params: { measure: "campo numerico", period: "campo de periodo (fecha, mes, anio…)", horizon: "1-24 (3)", aggregation: "sum|avg" } } },
  automl: { automl: { params: { task: "regression|classification", target: "", features: "", testSize: "", positive: "(clasificacion)" } } },
  probar_un_caso: "Anadir params.input = {campo: valor, ...} devuelve 'prediction' sin guardar la ejecucion.",
};

const CHART_TYPES = {
  datos: {
    nota: "Formato plano en create_sheet/update_sheet: {type, title, dimension:'campo' | ['c1','c2'], measure:{field,agg} | [..], x,y,w,h}. Rejilla de 24 columnas, sin solapes. table (tabla simple): hasta 8 dimensiones encadenadas (una columna cada una) en tablas en memoria, big data y consulta directa; la medida es OPCIONAL (sin medidas muestra las combinaciones distintas) y basta 1 dimension O 1 medida. boxplot y distribution: dimension ['grupo'] o ['grupo','detalle'] (el detalle es el campo en el que se evalua la medida; sin el, cada fila es un punto) y 1 medida; sus datos salen de query_distribution. gridchart, sankey y orgchart con 2 dimensiones se calculan en UNA consulta (run_query con dimension2).",
    pivot: "Tabla dinamica (como Excel/Qlik): hasta 4 dimensiones y 4 medidas. Cada dimension va en Filas o Columnas con pivot:'row'|'col' en el item (dimension:[{field:'region',pivot:'row'},{field:'ciudad',pivot:'row'},{field:'anio',pivot:'col'}]); sin pivot, la 2.a dimension va en columnas y las demas en filas. Las de fila se anidan (grupos con +/- y subtotal en la fila del grupo), las de columna forman cabeceras de varios niveles y cada medida es una subcolumna. Total de filas y de columnas (props.look.totals=false los oculta). Suma y Recuento suman las celdas; Promedio, Min., Max. y medidas compuestas se totalizan con consultas propias sin la dimension totalizada. Orden de miembros por item.sort (alpha-asc|alpha-desc|num-asc|num-desc), formato por item.fmt. Datos: run_query con dimensions:[todas las de fila y columna] (una fila por combinacion). Muestra hasta 2000 filas y 150 columnas.",
    visualizaciones: ["bar", "line", "pie", "combo", "scatter", "kpi", "gauge", "table", "pivot", "annotationtable", "filterpane", "histogram", "boxplot", "distribution", "block", "gridchart", "funnel", "waterfall", "bulletchart", "mekko", "sankey", "map", "orgchart"],
    cuadro_de_mando: ["text", "button", "variableinput", "slider", "datepicker", "animator", "nlinsights", "hline", "navmenu", "image", "video", "layoutcontainer", "tabcontainer", "matrixcontainer"],
    cuadro_de_mando_props: {
      nota: "Objetos interactivos sin dimensiones/medidas: su configuracion va en props.dash (y props.text / props.imageUrl / props.videoUrl). Los campos son nombres de campo reales. En modo diseno no ejecutan. Las variables se gestionan con list_variables/save_variable y se usan como $(nombre) en textos y formulas.",
      button: "props.dash = {label, size:'s'|'m'|'l', icon:''|'arrow'|'reload'|'clear'|'check'|'play'|'star'|'home'|'plus', bg:'#hex', color:'#hex', actions:[{type:'goSheet', mode:'first'|'next'|'prev'|'id', sheetId?} | {type:'clearAll'} | {type:'clearField', field} | {type:'selectValues', field, values:'a;b', add?:bool} | {type:'selectAll', field} | {type:'setVar', name, value} | {type:'openUrl', url:'https://…', newTab?:bool} | {type:'reload'}]}. Las acciones se ejecutan en orden.",
      variableinput: "props.dash = {variable:'nombre', label, mode:'text'|'select'|'buttons'|'slider', options:'a;b;c' (select/buttons), min, max, step (slider)}.",
      slider: "props.dash = {source:'field'|'variable', field (numerico o fecha) , range:true|false, variable, min, max, step, label}. Con field selecciona los valores del rango; con variable fija su valor.",
      datepicker: "props.dash = {field:'campo de fecha (AAAA-MM-DD o DD/MM/AAAA)', mode:'range'|'single', label}.",
      animator: "props.dash = {field, speed:400|700|1500|3000 (ms), loop:bool, accumulate:bool, label}. Recorre los valores del campo seleccionandolos uno a uno.",
      nlinsights: "props.dash = {dim:'campo dimension', measure:'campo numerico', agg:'sum'|'avg'|'count'|'min'|'max'}. Resume total, maximo, minimo y tendencia en texto.",
      image: "props.imageUrl + props.dash = {fit:'contain'|'cover'|'fill', align:'center'|'top'|'bottom'|'left'|'right', alt, link:'https://…'}.",
      video: "props.videoUrl (mp4/webm o enlace de YouTube/Vimeo) + props.dash = {controls:bool, autoplay:bool, loop:bool}.",
      navmenu: "props.dash = {orientation:'h'|'v', style:'buttons'|'tabs', sheetIds:[ids] (vacio = todas las hojas)}.",
      hline: "props.dash = {orientation:'h'|'v', thickness:1-12, lineStyle:'solid'|'dashed'|'dotted', color:'#hex'}.",
      tabcontainer: "props.children = [{id, type, props, tab:'Titulo de la pestana'}] (una pestana por hijo; type = cualquier visualizacion u objeto salvo otro contenedor; props = las del objeto) + props.activeTab = indice de la pestana activa (0..n-1). En el editor: arrastra un tipo sobre el contenedor para anadirlo; doble clic en la pestana para renombrar.",
      layoutcontainer: "props.children = [{id, type, props, x, y, w, h}] con x,y,w,h en PORCENTAJE del contenedor (0-100); los hijos se colocan libremente y pueden solaparse. Un hijo unico suele ser {x:0,y:0,w:100,h:100}.",
      matrixcontainer: "props.matrix = {rows, cols} (1-12) + props.children = [{id, type, props}] en orden por filas: el hijo i ocupa la celda i; si hay mas hijos que celdas se anaden filas.",
      colocacion: "Al soltar en el editor un objeto nuevo sobre un area ocupada o que no cabe, se coloca en el hueco libre mas cercano; si no hay hueco del tamano por defecto se encoge al mayor rectangulo libre (minimo 2x2) y, si no, se alarga la hoja (props.extend=true). Al mover o redimensionar, los objetos que chocan bajan en cascada; nunca se solapan. Los hijos de un contenedor se ven y editan igual que los objetos de la hoja (mismos props).",
      text: "props.text (admite $(variable)) + props.look.textAlign + props.dash = {fontSize:px, bold, italic, color:'#hex'}.",
    },
    heredado: ["radar", "network", "wordcloud", "variance"],
  },
  machine_learning: {
    nota: "Dibujan una ejecucion guardada de Experimentos de ML: props.ml = {experimentId, runId}. Usa add_ml_chart para anadirlos con la ejecucion validada.",
    clusterizacion: { "ml-clustermap": "Mapa de clusters (12x9)", "ml-elbow": "Eleccion de k: inercia y silueta (12x9)", "ml-silhouette": "Silhouette score (6x4)", "ml-segments": "Perfiles de segmentos (24x8)", "ml-profile": "Perfil z por segmento (12x8)", "ml-sizes": "Tamano de segmentos (12x8)" },
    regresion: { "ml-actualpred": "Real vs predicho (12x9)", "ml-importance": "Importancia de variables (12x8)", "ml-coefs": "Coeficientes (12x8)" },
    clasificacion: { "ml-roc": "Curva ROC (12x9)", "ml-confusion": "Matriz de confusion (10x8)" },
    series: { "ml-forecast": "Pronostico (24x9)" },
    exploracion: { "ml-corr": "Matriz de correlacion (12x9)", "ml-pca": "Varianza PCA (12x8)", "ml-anomaly": "Distribucion de atipicos (12x8)", "ml-rules": "Reglas de asociacion (24x8)" },
    cualquier_modelo: { "ml-metrics": "Metricas del modelo (24x3)", "ml-insights": "Lectura del resultado (12x5)", "ml-leaderboard": "Ranking AutoML (12x9, solo automl)" },
    presentacion: "props.look.legend (bool), props.look.tooltip (bool), props.look.mlPalette ('datasense'|'sense').",
    aspecto_graficos: "props.look de bar|line|pie|combo|scatter|table…: color (#hex), palette ('protheo'|'azules'|'vivos'|'calida'|'fria'|'pastel'|'sobria', series y colorear por dimension), byDimension (bool), fontSize ('small'|'normal'|'large'), padding ('compact'|'normal'|'spacious'), valueLabels (bool; en lineas densas solo max/min/ultimo y sin solaparse), scrollbar (bool, desplazamiento con muchas categorias), orientation ('vertical'|'horizontal'), barMode ('grouped'|'stacked'), lineStyle ('line'|'area'), donut (bool), legend (bool), legendPos ('auto'|'right'|'bottom'|'left'|'top'), xLabels/yLabels (bool), xTitle/yTitle (texto), xGrid (bool, defecto false)/yGrid (bool, defecto true) cuadricula, yMin/yMax (numero, rango del eje de valores; vacio = auto), tooltip (bool). Cascada (waterfall/variance): 1 dimension (paso) y 1 medida (cambio); dibuja ejes, etiquetas de valor (valueLabels, por defecto true) y barras de subida/bajada/total con look.wfUp, look.wfDown, look.wfTotalColor (#hex); look.wfTotal (bool, barra final de total, defecto true) y look.wfSubtotals (texto 'Norte, Sur': valores de la dimension tras los cuales se intercala un subtotal acumulado); xTitle/yTitle. Mekko: dimension 1 = columna, dimension 2 opcional = segmento (cada columna se apila al 100 %), medida 1 = valor, medida 2 opcional = ancho de columna (sin ella, el total de la columna); look.palette, look.color (un solo segmento), legend, valueLabels, xTitle. Mapa (map): dimension de ubicacion = ciudad o departamento de Colombia, pais (nombre en español o ingles) o texto 'lat, lng'; mapa Leaflet de burbujas (tamano = medida, look.color) con leyenda y lista lateral; las ubicaciones desconocidas se listan 'sin coordenadas'. Panel de filtrado (filterpane): con poco ancho colapsa las listas a encabezados desplegables. Titulo/subtitulo/nota que empiezan por '=' son expresiones (p. ej. '=Sum(Ventas)') evaluadas con las selecciones. props.addons: limit (Top N), includeZero (bool, defecto true; false oculta dimensiones con medida 0/nula), calcCond ('Count(Pedido) > 10', compara medidas o numeros con > < >= <= = <>) y calcMsg (mensaje si no se cumple), refLines [{label,value,color,show:'both'|'label'|'value'}] (valor; show elige que texto lleva la linea, por defecto etiqueta y valor; el texto no tapa las etiquetas de valor de las barras), dimRefLines [{label,value,color}] (valor de dimension), shapes [{kind:'band'|'rect',from,to,color}] (rango de valores). Formato numerico por medida: measures[i].fmt ('auto'|'number'|'integer'|'percent'|'money'); en auto los ejes y etiquetas abrevian (111,5 k · 2,3 M) y el KPI con dos decimales (2,23 M). Sin orden elegido (sort.by 'auto'), una dimension de fechas AAAA-MM-DD o de numeros se ordena ascendente. Props de la HOJA (create_sheet/update_sheet 'props'): grid ('estrecho'|'medio'|'ancho'|'personalizado' + gutterPx), size ('adaptable'|'personalizado' + cols, cellH), extend (bool), small ('lista'|'cuadricula'), bg ('#hex', color de fondo de la hoja; sin bg = fondo del tema).",
  },
};

const ML_SIZES: Record<string, [number, number]> = {
  "ml-clustermap": [12, 9], "ml-elbow": [12, 9], "ml-silhouette": [6, 4], "ml-segments": [24, 8], "ml-profile": [12, 8], "ml-sizes": [12, 8],
  "ml-actualpred": [12, 9], "ml-importance": [12, 8], "ml-coefs": [12, 8], "ml-roc": [12, 9], "ml-confusion": [10, 8], "ml-leaderboard": [12, 9],
  "ml-forecast": [24, 9], "ml-corr": [12, 9], "ml-pca": [12, 8], "ml-anomaly": [12, 8], "ml-rules": [24, 8], "ml-metrics": [24, 3], "ml-insights": [12, 5],
};
const ML_TITLES: Record<string, string> = {
  "ml-clustermap": "Mapa de clusters", "ml-elbow": "Elección de k (inercia y silueta)", "ml-silhouette": "Silhouette score", "ml-segments": "Perfiles de segmentos",
  "ml-profile": "Perfil z por segmento", "ml-sizes": "Tamaño de segmentos", "ml-actualpred": "Real vs predicho", "ml-importance": "Importancia de variables",
  "ml-coefs": "Coeficientes", "ml-roc": "Curva ROC", "ml-confusion": "Matriz de confusión", "ml-leaderboard": "Ranking AutoML", "ml-forecast": "Pronóstico",
  "ml-corr": "Matriz de correlación", "ml-pca": "Varianza explicada (PCA)", "ml-anomaly": "Distribución de atípicos", "ml-rules": "Reglas de asociación",
  "ml-metrics": "Métricas del modelo", "ml-insights": "Lectura del resultado",
};

/** ¿La vista ML se puede dibujar con este resultado? (misma regla que frontend/js/ml-views.js) */
function mlFits(type: string, r: Record<string, any>): boolean {
  const b = r?.algorithm === "automl" && r.best ? r.best : r;
  const cluster = ["kmeans", "hierarchical", "dbscan"].includes(b?.algorithm);
  const cls = b?.task === "classification" || b?.algorithm === "logistic";
  const reg = !cls && (b?.task === "regression" || b?.algorithm === "linear");
  switch (type) {
    case "ml-clustermap": case "ml-elbow": case "ml-segments": case "ml-profile": case "ml-sizes": return cluster;
    case "ml-silhouette": return cluster && b.silhouette != null;
    case "ml-actualpred": return reg && !!b.scatter?.length;
    case "ml-importance": return !!b?.importance?.length;
    case "ml-coefs": return !!b?.coefficients?.length;
    case "ml-roc": return cls && !!b.roc?.length;
    case "ml-confusion": return cls && !!b.confusion;
    case "ml-leaderboard": return r?.algorithm === "automl";
    case "ml-forecast": return r?.algorithm === "forecast";
    case "ml-corr": return r?.algorithm === "correlation";
    case "ml-pca": return r?.algorithm === "pca";
    case "ml-anomaly": return r?.algorithm === "anomaly";
    case "ml-rules": return r?.algorithm === "rules";
    case "ml-metrics": case "ml-insights": return true;
    default: return false;
  }
}

/** Primer hueco libre w×h en la rejilla de 24 columnas. */
function freeSlot(objects: Array<Record<string, any>>, w: number, h: number): { x: number; y: number } {
  const occ = (x: number, y: number) => objects.some((o) => x < (o.x ?? 0) + (o.w ?? 0) && x + w > (o.x ?? 0) && y < (o.y ?? 0) + (o.h ?? 0) && y + h > (o.y ?? 0));
  for (let y = 0; y < 400; y++) for (let x = 0; x + w <= 24; x++) if (!occ(x, y)) return { x, y };
  return { x: 0, y: objects.reduce((m, o) => Math.max(m, (o.y ?? 0) + (o.h ?? 0)), 0) };
}

/** Parametros de extraccion comunes a preview_connection / load_connection. */
const EXTRACTION = {
  table: z.string().optional().describe("Tabla (SQL/Athena)."),
  database: z.string().optional().describe("Base (Athena)."),
  query: z.string().optional().describe("Consulta SQL propia (reemplaza 'table')."),
  key: z.string().optional().describe("Archivo de una conexion de archivos: objeto S3 (CSV/xlsx) o, en OneDrive/SharePoint (Microsoft 365), la ruta del archivo desde la raiz de la unidad (ej. Documentos/Datos/ventas.xlsx; el campo 'name' de browse_connection). Formatos: csv, tsv, txt, xlsx, xlsm, xlsb, xls."),
  mode: z.enum(["all", "partial", "sample", "big", "direct"]).optional().describe("all = todo sin limite (max 200.000 filas; en Athena usa big); partial = primeras 'limit' filas (default); sample = 'limit' filas aleatorias; big = (Athena y SQL Server, tambien via gateway) tabla completa por segmentos sin LIMIT: con preview_connection devuelve el script big data (marca #bigdata) y la carga se hace con start_big_load (load_connection lo rechaza); direct = (solo Athena) CONSULTA DIRECTA: no se descargan filas, load_connection registra solo el esquema (campos, tipos, particiones) y cada consulta (run_query, get_field_values, objetos de hoja) se ejecuta como SQL de agregacion en Athena; con preview_connection devuelve el script con la marca #directquery."),
  limit: z.number().optional().describe("Cantidad de filas para partial/sample (default 1000)."),
  tableName: z.string().optional().describe("Nombre de la tabla destino."),
  transform: z.object({
    columns: z.array(z.object({
      source: z.string().describe("Columna de origen."),
      include: z.boolean().optional().describe("false = no se carga."),
      name: z.string().optional().describe("Nuevo nombre (en el script: [origen] AS [nombre])."),
      type: z.enum(["auto", "text", "integer", "decimal", "date"]).optional(),
      text: z.enum(["none", "trim", "upper", "lower"]).optional(),
      nulls: z.enum(["keep", "remove", "fill"]).optional().describe("remove = quitar filas con vacio; fill = reemplazar por 'fill'."),
      fill: z.string().optional(),
    }).passthrough()).optional(),
    computed: z.array(z.object({ name: z.string(), expr: z.string().describe("Ej: [A] + [B], [Nombre] & ' ' & [Apellido], If([x] > 0, 'Si', 'No'), Round([v], 2), Year([fecha]).") })).optional(),
    filter: z.string().optional().describe("Condicion de filas a conservar, ej: [ANIO] >= 2024 AND [ESTADO] = 'ACTIVO'."),
    distinct: z.boolean().optional().describe("Quitar filas duplicadas."),
  }).optional().describe("Transformaciones previas a la carga (estilo Power Query)."),
};
const EXTRACTION_KEYS = Object.keys(EXTRACTION);

const mlChartType = z.enum(Object.keys(ML_SIZES) as [string, ...string[]]).describe("Tipo de grafico de ML (ver list_chart_types).");
const logicalCollections = z.enum(["groups", "packages", "hierarchies", "behaviors", "calendar-periods"]).describe("Coleccion del modelo logico.");

export const platformTools: ContextTool[] = [
  /* ============================ Catalogos ============================ */
  {
    name: "list_chart_types",
    title: "Catalogo de tipos de grafico",
    description: "Devuelve todos los tipos de objeto de hoja que se pueden crear (datos y Machine Learning) con su formato y tamano por defecto.",
    inputShape: {},
    handler: async () => toToolText(CHART_TYPES),
  },
  {
    name: "list_ml_algorithms",
    title: "Catalogo de algoritmos de ML",
    description: "Devuelve los 24 algoritmos de Experimentos de ML con los params que acepta train_model (features, target, k, task, horizon…).",
    inputShape: {},
    handler: async () => toToolText(ML_ALGORITHMS),
  },

  /* ============================ Conexiones realizadas ============================ */
  {
    name: "list_all_connections",
    title: "Conexiones realizadas (todas las apps)",
    description: "Conexiones de la cuenta del MCP: las que creo ('mine':true, con 'shared_with') y las que le compartieron ('mine':false, con 'owner_name'). Las conexiones son del USUARIO y privadas: ni siquiera el admin ve las ajenas no compartidas. Secretos enmascarados. GET /api/v1/connections.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/connections")),
  },
  {
    name: "browse_connection",
    title: "Explorar una conexion",
    description: "Explora objetos de una conexion. Athena: sin 'database' lista bases; con 'database' lista tablas con columnas. JDBC: tablas/vistas. S3: archivos CSV/Excel bajo 'prefix'. OneDrive/SharePoint: carpetas y archivos (CSV/TSV/TXT/Excel) de la carpeta 'path' (vacia = carpeta inicial de la conexion o raiz de la unidad); devuelve {level:'folder', drive, path, parent, root, items:[{name (ruta completa = key), label, folder, type, size, modified}]}. POST /api/v1/connections/{connId}/browse.",
    inputShape: {
      connId: id("Id de la conexion."), database: z.string().optional().describe("Base (Athena)."), prefix: z.string().optional().describe("Prefijo/carpeta (S3)."),
      path: z.string().optional().describe("Carpeta a listar, relativa a la raiz de la unidad (OneDrive/SharePoint)."),
    },
    handler: async (a) => toToolText(await post(`/api/v1/connections/${E(a.connId)}/browse`, pick(a, ["database", "prefix", "path"]))),
  },
  {
    name: "preview_connection",
    title: "Validar extraccion (vista previa)",
    description: "Valida la extraccion: trae una muestra REAL (max 50 filas, todas las columnas en 'raw') SIN cargarla, le aplica 'transform' y devuelve {raw, columns, rows (transformadas), nulls por columna, warnings, transformError?, sql, script, total_rows (filas de la extraccion completa con mode=all en Athena/SQL; -1 si no se cuenta), max_rows (maximo por extraccion)}. Si la extraccion supera max_rows (200.000 por defecto) responde {ok:false,message} sin descargar: usa mode=partial o una query que filtre un periodo. Errores reales de la fuente en {ok:false,message}. POST /api/v1/connections/{connId}/preview.",
    inputShape: { connId: id("Id de la conexion."), ...EXTRACTION },
    handler: async (a) => toToolText(await post(`/api/v1/connections/${E(a.connId)}/preview`, pick(a, EXTRACTION_KEYS))),
  },
  {
    name: "transform_preview",
    title: "Re-aplicar transformaciones a una muestra",
    description: "Aplica 'params.transform' a una muestra ya extraida (columns + rows de preview_connection.raw) sin volver a la fuente. Devuelve columnas/filas transformadas, avisos, el SQL y el script de carga (LOAD con AS, Num(), Alt(), WHERE…). POST /api/v1/connections/{connId}/transform.",
    inputShape: {
      connId: id("Id de la conexion."), params: free("Params de carga (table/query, database, mode, limit, tableName, transform)."),
      columns: z.array(z.string()).describe("Columnas de origen de la muestra."), rows: z.array(z.array(z.any())).describe("Filas de la muestra."),
    },
    handler: async (a) => toToolText(await post(`/api/v1/connections/${E(a.connId)}/transform`, pick(a, ["params", "columns", "rows"]))),
  },
  {
    name: "parse_load_script",
    title: "Interpretar un script de carga editado",
    description: "Convierte un bloque de script ([Tabla]: LOAD campos [AS …] [WHERE …]; SQL SELECT …;) en params de carga + transform, para luego usar load_connection. Las columnas conocidas no listadas quedan excluidas. POST /api/v1/connections/{connId}/parse-script.",
    inputShape: {
      connId: id("Id de la conexion."), script: id("Bloque de script."),
      columns: z.array(z.string()).optional().describe("Columnas de origen conocidas (de preview_connection.raw.columns)."),
      params: free("Params actuales (p. ej. database).").optional(),
    },
    handler: async (a) => toToolText(await post(`/api/v1/connections/${E(a.connId)}/parse-script`, pick(a, ["script", "columns", "params"]))),
  },
  {
    name: "load_connection",
    title: "Cargar datos desde una conexion",
    description: "Trae datos de una conexion (de cualquier app), aplica 'transform' (quitar/renombrar columnas, tipos, limpieza de nulos, calculadas, filtro, duplicados) y los materializa como tabla del modelo de 'appId'. mode: all (todo) | partial (primeras 'limit') | sample (aleatorias 'limit'). Maximo por extraccion: 200.000 filas (DATASENSE_CONN_MAX_ROWS); con mode=all se cuentan antes en el origen y, si se pasan, responde {ok:false,message} sin descargar (filtra un periodo con query, usa partial o, en Athena o SQL Server, start_big_load para la tabla completa sin limite). Reemplaza la tabla si existe; el script auto-generado queda con LIB CONNECT + LOAD + SQL y run_script re-extrae con las mismas transformaciones. Devuelve {ok, message, table, rowsExtracted, warnings?, replaced, script}. POST /api/v1/apps/{appId}/connections/{connId}/load.",
    inputShape: { ...appId, connId: id("Id de la conexion."), ...EXTRACTION },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/connections/${E(a.connId)}/load`, pick(a, EXTRACTION_KEYS))),
  },
  {
    name: "start_big_load",
    title: "Carga big data (toda la tabla, por segmentos)",
    description: "Big data para Amazon Athena y Microsoft SQL Server (directo o via gateway): carga la tabla o consulta COMPLETA, sin tope de filas, en segundo plano. Athena la exporta en segmentos Parquet (UNLOAD); SQL Server la lee con un cursor (o el gateway la envia por lotes) a disco y se convierte a Parquet. Los graficos, KPI y filtros de esa tabla se calculan con un motor columnar sobre todas las filas (las vistas fila a fila usan una muestra de 20.000). Via gateway aplica el tope maxRowsBigJob del agente (50 M por defecto) y falla con mensaje claro si se supera. Reemplaza la tabla si existe. Los pasos 'transform' no se aplican: filtra con 'query'. Responde al momento con el trabajo {id, state, step, rows, ...}; sigue el avance con get_big_load. POST /api/v1/apps/{appId}/connections/{connId}/big-load.",
    inputShape: { ...appId, connId: id("Id de la conexion Athena o SQL Server."), ...EXTRACTION },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/connections/${E(a.connId)}/big-load`, pick(a, EXTRACTION_KEYS.filter((k) => k !== "transform")))),
  },
  {
    name: "get_big_load",
    title: "Avance de una carga big data",
    description: "Estado de una carga big data: state (queued|running|done|error|cancelled), step (texto), segments_done/segments_total, bytes descargados, rows y columns al terminar, table_id, message y script (al terminar: la sentencia SQL de la carga, sin LIMIT y con la marca #bigdata; pégala en el script de la app con put_script, y run_script relanza la carga completa por segmentos). GET /api/v1/apps/{appId}/connections/big-loads/{jobId}.",
    inputShape: { ...appId, jobId: id("Id del trabajo (start_big_load.id).") },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/connections/big-loads/${E(a.jobId)}`)),
  },
  {
    name: "list_big_loads",
    title: "Cargas big data de una app",
    description: "Lista las cargas big data de la app (la mas reciente primero), con el mismo formato que get_big_load. GET /api/v1/apps/{appId}/connections/big-loads.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/connections/big-loads`)),
  },
  {
    name: "cancel_big_load",
    title: "Cancelar una carga big data",
    description: "Cancela una carga big data en cola o en curso (detiene la exportacion de Athena, la descarga de segmentos o la lectura de SQL Server / del gateway; la tabla anterior, si existia, se conserva). Devuelve {ok:true}. DELETE /api/v1/apps/{appId}/connections/big-loads/{jobId}.",
    inputShape: { ...appId, jobId: id("Id del trabajo.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/connections/big-loads/${E(a.jobId)}`)),
  },
  {
    name: "load_direct_query",
    title: "Registrar una tabla en consulta directa (Athena)",
    description: "Carga una tabla Athena en modo CONSULTA DIRECTA (como Direct Query de Qlik): NO descarga filas; guarda solo el esquema (campos, tipos, claves de particion) y una muestra de 100 filas para la vista previa. Despues cada run_query / get_field_values / objeto de hoja sobre esa tabla se traduce a SQL de agregacion (GROUP BY, SUM/COUNT/AVG/MIN/MAX, COUNT DISTINCT, WHERE con las selecciones) y se ejecuta en Athena; solo vuelve el resultado agregado. Hay cache en memoria (TTL 5 min), deduplicacion de consultas identicas, cola de 3 consultas simultaneas por conexion, tiempo maximo de 60 s y tope de 5.000 filas por consulta. Limites: no asocia tablas (un objeto usa campos de una sola tabla), sin estados 'excluded', sin dimensiones calculadas ni funciones en medidas compuestas (solo aritmetica entre agregaciones), sin query_distribution. Athena cobra por bytes escaneados: si la tabla esta particionada, selecciona una particion (year, month...) para escanear menos. Cuenta las filas reales de la tabla remota con un SELECT COUNT(*) y las guarda en el esquema con su fecha. Devuelve {ok, message, table:{id,name,rows (filas en origen),rows_known,rows_at,fields}, partitions, script (con la marca #directquery)}; list_tables (GET /tables) trae rows/rows_at/direct de esa tabla. Volver a cargar la tabla actualiza su esquema sin cambiar su id. Equivale a load_connection con mode=direct. POST /api/v1/apps/{appId}/connections/{connId}/load.",
    inputShape: { ...appId, connId: id("Id de la conexion Athena."), ...Object.fromEntries(Object.entries(EXTRACTION).filter(([k]) => ["table", "database", "query", "tableName"].includes(k))) },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/connections/${E(a.connId)}/load`, { ...pick(a, ["table", "database", "query", "tableName"]), mode: "direct" })),
  },
  {
    name: "get_direct_query_stats",
    title: "Estado de la consulta directa",
    description: "Contadores de la consulta directa del servidor: aciertos de cache (cache_hits), consultas compartidas con otra en vuelo (shared_with_inflight), consultas ejecutadas en Athena (executed), errores, resultados reutilizados por Athena (reused_by_engine), bytes escaneados y coste estimado en USD (estimated_cost_usd, 5 USD/TB con minimo de 10 MB por consulta), consultas en curso y en cola (running/waiting y sus maximos), entradas y bytes de la cache, y los limites activos. Incluye 'tables': las tablas de la app en consulta directa con su conexion, numero de campos, filas en origen (rows, contadas en Athena) y su fecha (rows_at) y claves de particion. GET /api/v1/apps/{appId}/direct/stats.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/direct/stats`)),
  },
  {
    name: "clear_direct_query_cache",
    title: "Vaciar la cache de consulta directa",
    description: "Vacia la cache de resultados de la consulta directa (y la memoria de errores por limite de bytes): la siguiente consulta de cada objeto va a Athena y cobra bytes escaneados. Usala cuando los datos de origen cambiaron. Devuelve {ok:true}. DELETE /api/v1/apps/{appId}/direct/cache.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/direct/cache`)),
  },
  {
    name: "delete_connection",
    title: "Borrar conexion",
    description: "ACCION DESTRUCTIVA: elimina una conexion propia (deja de estar disponible tambien para quienes la compartieron). Solo el dueno puede borrarla. Las tablas ya cargadas no se borran. DELETE /api/v1/connections/{connId}.",
    inputShape: { appId: z.string().optional().describe("Obsoleto, se ignora (las conexiones son del usuario)."), connId: id("Id de la conexion.") },
    handler: async (a) => toToolText(await del(`/api/v1/connections/${E(a.connId)}`)),
  },
  {
    name: "update_connection",
    title: "Editar una conexion propia",
    description: "Cambia nombre, espacio, descripcion o configuracion de una conexion propia ({name?, space?, description?, config?}). Los secretos enmascarados ('••••••') se conservan. Solo el dueno puede editarla. PUT /api/v1/connections/{connId}.",
    inputShape: {
      connId: id("Id de la conexion."), name: z.string().optional().describe("Nombre nuevo."), space: z.string().optional().describe("Espacio."),
      description: z.string().optional().describe("Descripcion."), config: free("Configuracion del conector (parcial o completa).").optional(),
    },
    handler: async (a) => toToolText(await put(`/api/v1/connections/${E(a.connId)}`, pick(a, ["name", "space", "description", "config"]))),
  },
  /* ============================ Gateways de datos ============================ */
  {
    name: "list_gateways",
    title: "Gateways de datos",
    description: "Lista tus gateways de datos (agentes que el cliente instala en su red y que se conectan de forma saliente a ZENTRA para llegar a un SQL Server que ZENTRA no ve). Cada uno trae {id, name, status: online|offline|pending|revoked, last_seen_at, version, host, token_hint, connections (cuántas conexiones lo usan)}. Nunca devuelve el token. Para usar uno, crea la conexion SQL Server con config.gatewayId = id. GET /api/v1/gateways.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/gateways")),
  },
  {
    name: "create_gateway",
    title: "Crear un gateway de datos",
    description: "Crea un gateway y devuelve {gateway, token}. El token (gwt_…) SOLO se muestra en esta respuesta: el cliente lo pone en gateway.config.json o en install-service.ps1 (ver docs/modulos/27-gateway-datos.md). Hasta que el agente se conecte, status = pending. Requiere connections:share. POST /api/v1/gateways con {name}.",
    inputShape: { name: id("Nombre del gateway (max 80), p. ej. la red o el cliente donde se instalara.") },
    handler: async (a) => toToolText(await post("/api/v1/gateways", { name: a.name })),
  },
  {
    name: "get_gateway_install",
    title: "Como instalar el gateway en otro servidor",
    description: "Devuelve lo necesario para instalar el agente gateway en el servidor del cliente (el que llega al SQL Server): la URL de descarga del paquete (.zip) y el comando de instalacion ya armado. El .zip (GET /api/v1/gateways/download) trae src/, el instalador install-service.ps1, el README y la config de ejemplo, sin node_modules ni secretos (el instalador hace npm install). Pasa el 'token' gwt_... que devolvio create_gateway para incrustarlo en el comando; si el servidor publica ZENTRA por http (sin certificado) agrega -AllowInsecureHttp. No llama al backend: arma las instrucciones con la URL base del MCP.",
    inputShape: {
      token: z.string().optional().describe("Token gwt_... de create_gateway, para incrustarlo en el comando de instalacion."),
      allowInsecureHttp: z.boolean().optional().describe("true si ZENTRA se publica por http (sin certificado): agrega -AllowInsecureHttp al comando."),
    },
    handler: async (a) => {
      const base = getBaseUrl();
      const insecure = a.allowInsecureHttp === true || base.startsWith("http://");
      const token = (a.token && String(a.token).trim()) || "gwt_PEGA_AQUI_EL_TOKEN";
      const cmd = `cd C:\\ZENTRA\\gateway\npowershell -ExecutionPolicy Bypass -File .\\install-service.ps1 -Url ${base} -Token ${token}${insecure ? " -AllowInsecureHttp" : ""}`;
      return toToolText({
        downloadUrl: `${base}/api/v1/gateways/download`,
        downloadFilename: "zentra-gateway.zip",
        unzipTo: "C:\\ZENTRA (queda C:\\ZENTRA\\gateway)",
        requires: "Node.js 18 o superior en el servidor del cliente",
        installCommand: cmd,
        insecureHttp: insecure,
        note: "Crea antes el gateway con create_gateway y usa su token. Tras instalar, el gateway pasa a En linea en unos segundos (list_gateways / test_gateway).",
      });
    },
  },
  {
    name: "rename_gateway",
    title: "Renombrar un gateway",
    description: "Cambia el nombre de un gateway propio. Requiere connections:share. PUT /api/v1/gateways/{gatewayId} con {name}.",
    inputShape: { gatewayId: id("Id del gateway."), name: id("Nombre nuevo (max 80).") },
    handler: async (a) => toToolText(await put(`/api/v1/gateways/${E(a.gatewayId)}`, { name: a.name })),
  },
  {
    name: "test_gateway",
    title: "Probar un gateway",
    description: "Le pide un ping al agente y mide el tiempo de ida y vuelta. Devuelve {ok, message, details?}; si esta desconectado, {ok:false, message} con la causa probable. POST /api/v1/gateways/{gatewayId}/test.",
    inputShape: { gatewayId: id("Id del gateway.") },
    handler: async (a) => toToolText(await post(`/api/v1/gateways/${E(a.gatewayId)}/test`, {})),
  },
  {
    name: "regenerate_gateway_token",
    title: "Generar un token nuevo para un gateway",
    description: "ACCION SENSIBLE: genera un token nuevo; el anterior deja de valer al instante (el agente instalado se desconecta hasta actualizar su configuracion) y un gateway revocado vuelve a estar activo. Devuelve {gateway, token}; el token solo se muestra aqui. Requiere connections:share. POST /api/v1/gateways/{gatewayId}/token.",
    inputShape: { gatewayId: id("Id del gateway.") },
    handler: async (a) => toToolText(await post(`/api/v1/gateways/${E(a.gatewayId)}/token`, {})),
  },
  {
    name: "revoke_gateway",
    title: "Revocar un gateway",
    description: "ACCION DESTRUCTIVA: revoca el gateway; su token deja de valer y el agente se desconecta. Las conexiones que lo usan fallan hasta elegir otro gateway o regenerar el token. Requiere connections:share. POST /api/v1/gateways/{gatewayId}/revoke.",
    inputShape: { gatewayId: id("Id del gateway.") },
    handler: async (a) => toToolText(await post(`/api/v1/gateways/${E(a.gatewayId)}/revoke`, {})),
  },
  {
    name: "delete_gateway",
    title: "Eliminar un gateway",
    description: "ACCION DESTRUCTIVA: elimina el gateway (y revoca su token). Las conexiones que lo usaban dejan de poder conectarse. Requiere connections:share. DELETE /api/v1/gateways/{gatewayId}.",
    inputShape: { gatewayId: id("Id del gateway.") },
    handler: async (a) => toToolText(await del(`/api/v1/gateways/${E(a.gatewayId)}`)),
  },
  {
    name: "create_gateway_connection",
    title: "Crear una conexion SQL Server via gateway",
    description: "Atajo para crear una conexion Microsoft SQL Server que se ejecuta por un gateway (en vez de salir desde ZENTRA). El gateway debe ser tuyo y no estar revocado. 'host' es el servidor tal como lo ve el equipo del gateway (admite SERVIDOR\\INSTANCIA y servidor,puerto). authType sql (usuario/contraseña, recomendado un usuario db_datareader) o windows (con domain). La contraseña viaja cifrada con la clave publica del gateway. Despues usa test_connection / browse_connection / preview_connection / load_connection como con cualquier conexion. Devuelve 201 con la conexion. POST /api/v1/connections con connector 'sqlserver' y config.gatewayId.",
    inputShape: {
      name: id("Nombre de la conexion."), gatewayId: id("Id del gateway (list_gateways)."), host: id("Servidor SQL (nombre, IP, SERVIDOR\\INSTANCIA o servidor,puerto)."),
      database: id("Base de datos."), port: z.string().optional().describe("Puerto (vacio = 1433 o el de la instancia)."),
      authType: z.enum(["sql", "windows"]).optional().describe("sql (defecto) o windows."), domain: z.string().optional().describe("Dominio (solo windows)."),
      username: z.string().optional(), password: z.string().optional(),
      encrypt: z.boolean().optional().describe("Cifrar con TLS (defecto true)."), trustServerCertificate: z.boolean().optional().describe("Confiar en el certificado (defecto true)."),
      space: z.string().optional().describe("Espacio."),
    },
    handler: async (a) => {
      const config = pick(a, ["gatewayId", "host", "database", "port", "authType", "domain", "username", "password", "encrypt", "trustServerCertificate"]);
      return toToolText(await post("/api/v1/connections", { name: a.name, connector: "sqlserver", space: a.space, config }));
    },
  },
  /* ---- OneDrive / SharePoint (Microsoft 365, Microsoft Graph) ---- */
  {
    name: "start_microsoft_auth",
    title: "Iniciar sesion con Microsoft (OneDrive / SharePoint)",
    description: "Primer paso para conectar OneDrive o SharePoint con la cuenta de la persona, como en Qlik: devuelve {authRef, authorizeUrl}. La persona abre authorizeUrl, entra con su correo y contraseña de Microsoft y al terminar Microsoft la deja en una pagina en blanco (https://login.microsoftonline.com/common/oauth2/nativeclient?code=...). Esa direccion completa (o solo el code) se pasa a verify_microsoft_auth y despues authRef a create_onedrive_connection. No se pide tenant. Requiere DATASENSE_MS_CLIENT_ID en el servidor (si no, 400). POST /api/v1/connections/microsoft/start.",
    inputShape: {},
    handler: async () => toToolText(await post("/api/v1/connections/microsoft/start", {})),
  },
  {
    name: "verify_microsoft_auth",
    title: "Verificar el inicio de sesion con Microsoft",
    description: "Canjea lo que la persona copio de la pagina de Microsoft tras entrar (la direccion completa con ?code=... o solo el codigo) para el inicio de sesion authRef de start_microsoft_auth. Devuelve {status:'authenticated', account:{upn, name, tenantId}} o 400 con el motivo (codigo vencido o ya usado, de otro inicio de sesion, app de ZENTRA mal configurada). El token nunca se devuelve: queda en el servidor y se usa al crear la conexion con authRef. POST /api/v1/connections/microsoft/verify.",
    inputShape: { authRef: id("authRef devuelto por start_microsoft_auth."), code: id("Direccion completa de la pagina de Microsoft o solo el codigo.") },
    handler: async (a) => toToolText(await post("/api/v1/connections/microsoft/verify", { authRef: a.authRef, code: a.code })),
  },
  {
    name: "create_onedrive_connection",
    title: "Crear una conexion OneDrive / SharePoint (Microsoft 365)",
    description: "Crea una conexion a OneDrive o SharePoint. Forma normal (como Qlik): con 'authRef' de start_microsoft_auth ya autenticado; la conexion usa la cuenta de esa persona (acceso delegado, solo lectura) y su OneDrive por defecto (/me/drive), o el sitio 'siteUrl' / 'driveId' si se indican. Forma avanzada: aplicacion propia registrada en Microsoft Entra ID (tenantId, clientId, clientSecret; permisos de aplicacion Files.Read.All y Sites.Read.All con consentimiento de administrador) y, para 'onedrive', userPrincipalName, driveId o siteUrl. connector 'sharepoint': siteUrl (https://<empresa>.sharepoint.com/sites/<sitio>) y library opcional. 'folder' opcional limita todo a esa carpeta. Los secretos (clientSecret, refreshToken) se guardan en el servidor y la API los devuelve enmascarados. Formatos: csv, tsv, txt, xlsx, xlsm, xlsb, xls (max 100 MB por archivo). Despues: test_onedrive_connection, browse_onedrive y load_onedrive_file. Devuelve 201 con la conexion. POST /api/v1/connections con connector 'onedrive' | 'sharepoint'.",
    inputShape: {
      name: id("Nombre de la conexion."),
      connector: z.enum(["onedrive", "sharepoint"]).optional().describe("onedrive (defecto) o sharepoint."),
      authRef: z.string().optional().describe("authRef de start_microsoft_auth con status authenticated (forma normal)."),
      tenantId: z.string().optional().describe("Solo con aplicacion propia: ID de directorio (Tenant ID, GUID o dominio .onmicrosoft.com)."),
      clientId: z.string().optional().describe("Solo con aplicacion propia: ID de aplicacion (Client ID, GUID)."),
      clientSecret: z.string().optional().describe("Solo con aplicacion propia: valor del secreto de cliente (no su ID)."),
      userPrincipalName: z.string().optional().describe("Correo (UPN) del dueño del OneDrive."),
      driveId: z.string().optional().describe("Drive ID (b!...). Tiene prioridad sobre usuario y sitio."),
      siteUrl: z.string().optional().describe("URL del sitio de SharePoint (https://<empresa>.sharepoint.com/sites/<sitio>)."),
      library: z.string().optional().describe("Biblioteca de documentos del sitio (vacio = la principal)."),
      folder: z.string().optional().describe("Carpeta inicial; si se indica, solo se explora y carga lo que cuelga de ella."),
      space: z.string().optional().describe("Espacio."),
    },
    handler: async (a) => {
      const config = pick(a, ["authRef", "tenantId", "clientId", "clientSecret", "userPrincipalName", "driveId", "siteUrl", "library", "folder"]);
      return toToolText(await post("/api/v1/connections", { name: a.name, connector: a.connector ?? "onedrive", space: a.space, config }));
    },
  },
  {
    name: "test_onedrive_connection",
    title: "Probar una conexion OneDrive / SharePoint",
    description: "Prueba REAL contra Microsoft Graph: pide el token, resuelve la unidad y lista la carpeta inicial. Dos formas: con 'connId' (conexion ya guardada; usa su config del servidor: POST /api/v1/connections/{connId}/browse) o con los campos de la conexion sin guardar (POST /api/v1/connections/test). Devuelve {ok, message, details?}; los errores de Entra/Graph (secreto invalido, falta consentimiento de administrador, 429 con Retry-After...) llegan como {ok:false, message} en español.",
    inputShape: {
      connId: z.string().optional().describe("Id de una conexion guardada. Si se indica, se ignoran los demas campos."),
      connector: z.enum(["onedrive", "sharepoint"]).optional().describe("onedrive (defecto) o sharepoint."),
      authRef: z.string().optional().describe("authRef de start_microsoft_auth ya autenticado (cuenta de la persona)."),
      tenantId: z.string().optional(), clientId: z.string().optional(), clientSecret: z.string().optional(),
      userPrincipalName: z.string().optional(), driveId: z.string().optional(), siteUrl: z.string().optional(),
      library: z.string().optional(), folder: z.string().optional(),
    },
    handler: async (a) => {
      if (a.connId) return toToolText(await post(`/api/v1/connections/${E(a.connId)}/browse`, {}));
      const config = pick(a, ["authRef", "tenantId", "clientId", "clientSecret", "userPrincipalName", "driveId", "siteUrl", "library", "folder"]);
      return toToolText(await post("/api/v1/connections/test", { connector: a.connector ?? "onedrive", config }));
    },
  },
  {
    name: "browse_onedrive",
    title: "Explorar carpetas y archivos de OneDrive / SharePoint",
    description: "Lista las subcarpetas y los archivos cargables (CSV/TSV/TXT/Excel) de una carpeta de una conexion OneDrive/SharePoint. 'path' vacio = carpeta inicial de la conexion (o la raiz de la unidad). Devuelve {ok, level:'folder', drive, path, parent, root, items:[{name (ruta completa: usala como 'key' en load_onedrive_file), label, folder, type, size, modified}]}. Equivale a browse_connection con path. POST /api/v1/connections/{connId}/browse con {path}.",
    inputShape: { connId: id("Id de la conexion OneDrive/SharePoint."), path: z.string().optional().describe("Carpeta relativa a la raiz de la unidad, ej. Documentos/Datos.") },
    handler: async (a) => toToolText(await post(`/api/v1/connections/${E(a.connId)}/browse`, pick(a, ["path"]))),
  },
  {
    name: "load_onedrive_file",
    title: "Cargar un archivo de OneDrive / SharePoint como tabla",
    description: "Descarga un archivo (csv, tsv, txt, xlsx, xlsm, xlsb, xls; max 100 MB) de la conexion y lo materializa como tabla del modelo de 'appId', igual que un archivo subido (primera hoja, primera fila = encabezado). 'key' es la ruta completa desde la raiz de la unidad (el 'name' de browse_onedrive). Si la tabla ya existe la reemplaza. Devuelve {ok, message, table:{id,name,rows,fields}, replaced, script}. Equivale a load_connection con key. POST /api/v1/apps/{appId}/connections/{connId}/load.",
    inputShape: { ...appId, connId: id("Id de la conexion OneDrive/SharePoint."), key: id("Ruta del archivo, ej. Documentos/Datos/ventas.xlsx."), tableName: z.string().optional().describe("Nombre de la tabla destino (defecto: nombre del archivo sin extension).") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/connections/${E(a.connId)}/load`, pick(a, ["key", "tableName"]))),
  },
  {
    name: "get_connection_share_targets",
    title: "Con quien se puede compartir una conexion",
    description: "Usuarios activos con permiso connections:manage (distintos de la cuenta del MCP) a quienes se puede compartir una conexion: [{id, name, email, role}]. GET /api/v1/connections/share-targets.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/connections/share-targets")),
  },
  {
    name: "share_connection",
    title: "Compartir una conexion",
    description: "Define con quien se comparte una conexion PROPIA (reemplaza la lista; [] la vuelve privada). Quien la recibe puede usarla (explorar, vista previa, cargar datos) pero no editarla, borrarla ni re-compartirla. Ej.: el admin crea una conexion y se la comparte al desarrollador. PUT /api/v1/connections/{connId}/shares con {user_ids}.",
    inputShape: { connId: id("Id de la conexion."), userIds: z.array(z.string()).describe("Ids de usuario (de get_connection_share_targets o list_users). [] = privada.") },
    handler: async (a) => toToolText(await put(`/api/v1/connections/${E(a.connId)}/shares`, { user_ids: a.userIds })),
  },

  /* ============================ Permisos por rol ============================ */
  {
    name: "set_role_permissions",
    title: "Permisos de un rol",
    description: "Fija la lista COMPLETA de permisos detallados de un rol (editor = Desarrollador, viewer = Visualizador o un rol personalizado r-…; el admin siempre tiene todo). Se aplica al instante a todas las personas con ese rol; los permisos sueltos por usuario siguen encima. Debe incluir apps:view. Ids detallados en get_security_catalog (p. ej. sheets:delete, data:reload, business:certify, reports:export); los nombres antiguos (charts:edit, data:import…) se aceptan y se expanden a los detallados que cubrian. Requiere roles:manage. Queda en la auditoria. Devuelve {id, label, permissions, custom, customized, users}. PUT /api/v1/users/roles/{role} con {permissions}.",
    inputShape: { role: id("Id del rol: editor | viewer | r-…"), permissions: z.array(z.string()).describe("Lista completa de permisos del rol.") },
    handler: async (a) => toToolText(await put(`/api/v1/users/roles/${E(a.role)}`, { permissions: a.permissions })),
  },
  {
    name: "reset_role_permissions",
    title: "Restablecer permisos de un rol de fabrica",
    description: "Devuelve un rol de fabrica (editor | viewer) a sus permisos de fabrica. Con un rol personalizado usa delete_role. Requiere roles:manage. DELETE /api/v1/users/roles/{role}.",
    inputShape: { role: id("editor | viewer.") },
    handler: async (a) => toToolText(await del(`/api/v1/users/roles/${E(a.role)}`)),
  },
  {
    name: "create_role",
    title: "Crear rol personalizado",
    description: "Crea un rol para un puesto de trabajo (p. ej. «Analista financiero»). Con copy_from copia los permisos de otro rol; con permissions fija la lista (debe incluir apps:view); sin nada parte del Visualizador. El id se genera (r-analista-financiero). Requiere roles:manage. Devuelve 201 {id, label, description, permissions, custom:true, users}. POST /api/v1/users/roles con {label, description?, copy_from?, permissions?}.",
    inputShape: {
      label: id("Nombre visible del rol (unico, max 60)."), description: z.string().optional(),
      copy_from: z.string().optional().describe("Rol del que copiar los permisos (admin | editor | viewer | r-…)."),
      permissions: z.array(z.string()).optional().describe("Permisos detallados del rol."),
    },
    handler: async (a) => toToolText(await post("/api/v1/users/roles", pick(a, ["label", "description", "copy_from", "permissions"]))),
  },
  {
    name: "update_role",
    title: "Renombrar o cambiar un rol personalizado",
    description: "Cambia nombre, descripcion y/o permisos de un rol personalizado (r-…). En roles de fabrica solo se cambian los permisos (usa set_role_permissions). Requiere roles:manage. PUT /api/v1/users/roles/{role} con {label?, description?, permissions?}.",
    inputShape: { role: id("Id del rol personalizado (r-…)."), label: z.string().optional(), description: z.string().optional(), permissions: z.array(z.string()).optional() },
    handler: async (a) => toToolText(await put(`/api/v1/users/roles/${E(a.role)}`, pick(a, ["label", "description", "permissions"]))),
  },
  {
    name: "delete_role",
    title: "Borrar rol personalizado",
    description: "ACCION DESTRUCTIVA. Borra un rol personalizado. Si alguien lo tiene responde 409 salvo que se indique reassign_to (rol al que pasan esas personas). Requiere roles:manage. DELETE /api/v1/users/roles/{role}?reassign_to=….",
    inputShape: { role: id("Id del rol personalizado (r-…)."), reassign_to: z.string().optional().describe("Rol de destino para quienes lo tienen.") },
    handler: async (a) => toToolText(await del(`/api/v1/users/roles/${E(a.role)}${a.reassign_to ? `?reassign_to=${E(a.reassign_to)}` : ""}`)),
  },
  {
    name: "get_effective_permissions",
    title: "Permisos efectivos de una persona",
    description: "Cada permiso detallado de un usuario con su origen: source = rol | concedido (excepcion a favor) | denegado (el rol lo da pero se le quito) | ninguno, y granted. Devuelve {user, role, permissions:[{id, label, module, action, risk, source, granted}], granted, total}. Requiere users:manage. GET /api/v1/users/{id}/effective.",
    inputShape: { userId: id("Id del usuario.") },
    handler: async (a) => toToolText(await get(`/api/v1/users/${E(a.userId)}/effective`)),
  },
  {
    name: "list_security_audit",
    title: "Auditoria de seguridad",
    description: "Historial (mas reciente primero) de cambios de cuentas, roles y permisos: [{at, actor_name, action (user.create|user.role|user.permissions|user.password|user.activate|user.deactivate|user.delete|role.create|role.permissions|role.rename|role.reset|role.delete), target_type user|role, target_id, target_label, summary, detail}]. Requiere audit:view. GET /api/v1/users/audit?limit=&target_type=&target_id=.",
    inputShape: { limit: z.number().int().min(1).max(500).optional(), target_type: z.enum(["user", "role"]).optional(), target_id: z.string().optional() },
    handler: async (a) => {
      const qs = [`limit=${a.limit ?? 100}`, a.target_type ? `target_type=${E(a.target_type)}` : "", a.target_id ? `target_id=${E(a.target_id)}` : ""].filter(Boolean).join("&");
      return toToolText(await get(`/api/v1/users/audit?${qs}`));
    },
  },

  /* ============================ Notas para el agente (diccionario de datos) ============================ */
  {
    name: "get_data_notes",
    title: "Notas para el agente (leer)",
    description: "Diccionario de datos de una app: contexto del negocio, tablas y columnas con tipo, muestras, descripcion, tipo semantico (id|dimension|measure|date|category|text|flag), sinonimos, cruces definidos y cruces sugeridos por nombre, mas la cobertura (% documentado). Requiere charts:edit. GET /api/v1/apps/{appId}/notes.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/notes`)),
  },
  {
    name: "update_data_notes",
    title: "Notas para el agente (guardar)",
    description: "Guarda (upsert) el diccionario de datos: {app_text?, tables:[{name, description?, grain?, columns:[{name, description?, semantic?, synonyms? (texto), joins?:[{table, column, note?}]}]}]}. Solo cambia lo enviado; una columna sin nada se borra. Los asistentes de IA y get_agent_context leen estas notas. PUT /api/v1/apps/{appId}/notes.",
    inputShape: { ...appId, appText: z.string().optional().describe("Contexto general del negocio para la app."), tables: z.array(free("Tabla: {name, description?, grain?, columns:[...]}")).optional().describe("Tablas y columnas a documentar.") },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/notes`, { ...(a.appText !== undefined ? { app_text: a.appText } : {}), ...(a.tables ? { tables: a.tables } : {}) })),
  },
  {
    name: "get_agent_context",
    title: "Contexto de datos para el agente",
    description: "Texto (markdown) con lo documentado de la app: que es cada tabla/columna, sinonimos y con que se cruza. Leelo ANTES de analizar o modelar los datos de una app. Si viene vacio, documenta con update_data_notes o suggest_data_notes. GET /api/v1/apps/{appId}/notes/context.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/notes/context`)),
  },
  {
    name: "suggest_data_notes",
    title: "Notas para el agente: borradores con IA",
    description: "Pide a la IA borradores de descripcion y tipo semantico para lo no documentado ({table?} limita a una tabla). NO guarda: revisa y guarda con update_data_notes. Devuelve {ok, tables:[{name, description, columns:[{name, description, semantic}]}]}. POST /api/v1/apps/{appId}/notes/suggest.",
    inputShape: { ...appId, table: z.string().optional().describe("Solo esta tabla.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/notes/suggest`, pick(a, ["table"]))),
  },

  /* ============================ Embedding (tableros incrustables) ============================ */
  {
    name: "list_embeds",
    title: "Embeds de tableros",
    description: "Lista los embeds con id, token (dse_…), app, hojas (sheet_ids y sheets:[{id, title, published}]; sheet_id = la primera), estado (active|revoked|expired|unpublished), orígenes permitidos, vencimiento, vistas y URL (/embed/{token}). Requiere embed:manage. GET /api/v1/embeds.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/embeds")),
  },
  {
    name: "create_embed",
    title: "Crear un embed",
    description: "Crea un embed (ID + token de solo lectura) de UNA o VARIAS hojas de una app para incrustarlas en otra pagina web con <iframe src='{base}/embed/{token}'> o el SDK /js/embed-sdk.js. Con varias hojas el tablero muestra pestañas (en el orden de sheetIds) y conserva los filtros al cambiar. Solo muestra datos si la app esta publicada en un espacio gestionado (publish_app; etapa produccion); de sus hojas se ven las publicadas (set_sheet_visibility). {name, appId, sheetIds: [..] (o sheetId), allowedOrigins? (vacio = cualquier sitio), expiresInDays? (0/omitir = nunca), options? {theme: light|dark, hideTitle, hideSelections, hideTabs}}. Max 20 hojas. POST /api/v1/embeds.",
    inputShape: {
      name: id("Nombre del embed."), appId: id("Id de la app."),
      sheetIds: z.array(z.string()).min(1).max(20).optional().describe("Hojas del embed, en el orden de las pestañas."),
      sheetId: z.string().optional().describe("Una sola hoja (equivale a sheetIds: [sheetId])."),
      allowedOrigins: z.array(z.string()).optional().describe("Sitios que pueden incrustarlo, ej. https://portal.miempresa.com."),
      expiresInDays: z.number().int().min(0).optional().describe("Dias hasta que vence el token (0 = nunca)."),
      options: free("{theme?, hideTitle?, hideSelections?, hideTabs?}").optional(),
    },
    handler: async (a) => toToolText(await post("/api/v1/embeds", {
      name: a.name, app_id: a.appId,
      ...(a.sheetIds ? { sheet_ids: a.sheetIds } : { sheet_id: a.sheetId }),
      ...(a.allowedOrigins ? { allowed_origins: a.allowedOrigins } : {}),
      ...(a.expiresInDays !== undefined ? { expires_in_days: a.expiresInDays } : {}),
      ...(a.options ? { options: a.options } : {}),
    })),
  },
  {
    name: "update_embed",
    title: "Editar, activar o desactivar un embed",
    description: "{name?, enabled? (false = revoca sin borrar), sheetIds? (reemplaza las hojas; orden = pestañas), allowedOrigins?, expiresInDays? (0 = quitar vencimiento), options? {theme, hideTitle, hideSelections, hideTabs}}. El token no cambia. PUT /api/v1/embeds/{embedId}.",
    inputShape: {
      embedId: id("Id del embed."), name: z.string().optional().describe("Nombre."), enabled: z.boolean().optional().describe("Activo o revocado."),
      sheetIds: z.array(z.string()).min(1).max(20).optional().describe("Hojas del embed (reemplaza), en orden de pestañas."),
      allowedOrigins: z.array(z.string()).optional().describe("Sitios permitidos (reemplaza)."), expiresInDays: z.number().int().min(0).optional().describe("Dias hasta vencer; 0 = nunca."),
      options: free("{theme?, hideTitle?, hideSelections?}").optional(),
    },
    handler: async (a) => toToolText(await put(`/api/v1/embeds/${E(a.embedId)}`, {
      ...pick(a, ["name", "enabled", "options"]),
      ...(a.sheetIds ? { sheet_ids: a.sheetIds } : {}),
      ...(a.allowedOrigins ? { allowed_origins: a.allowedOrigins } : {}),
      ...(a.expiresInDays !== undefined ? { expires_in_days: a.expiresInDays } : {}),
    })),
  },
  {
    name: "rotate_embed_token",
    title: "Rotar el token de un embed",
    description: "Genera un token nuevo; el anterior deja de servir AL INSTANTE (hay que actualizar el codigo donde se use). Devuelve el embed con el token nuevo. POST /api/v1/embeds/{embedId}/rotate.",
    inputShape: { embedId: id("Id del embed.") },
    handler: async (a) => toToolText(await post(`/api/v1/embeds/${E(a.embedId)}/rotate`, {})),
  },
  {
    name: "delete_embed",
    title: "Borrar un embed",
    description: "ACCION DESTRUCTIVA: elimina el embed; las paginas que usen su token dejan de mostrar el tablero. DELETE /api/v1/embeds/{embedId}.",
    inputShape: { embedId: id("Id del embed.") },
    handler: async (a) => toToolText(await del(`/api/v1/embeds/${E(a.embedId)}`)),
  },

  /* ============================ Extensiones (Gráficas personalizadas) ============================ */
  {
    name: "list_extensions",
    title: "Listar extensiones (gráficas personalizadas)",
    description: "Extensiones de visualización instaladas (compatibles con las de Qlik Sense: .qext + módulo AMD). Cada una: {id, name, title, description, version, author, enabled, entry, base_url, created_at, updated_at}. Las personas no administradoras solo ven las activas. En una hoja se usan como objeto de tipo 'ext:<name>' con dims y measures. GET /api/v1/extensions.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/extensions")),
  },
  {
    name: "upload_extension",
    title: "Instalar extensión desde un .zip",
    description: "Instala (o reemplaza, si ya existe una con el mismo nombre) una extensión de visualización desde un .zip local con su manifiesto .qext y el módulo .js del mismo nombre (máx. 10 MB). Solo administradores. Devuelve la extensión {id, name, title, version, enabled, replaced}. Aparece en Diseño → Gráficas personalizadas. POST multipart /api/v1/extensions.",
    inputShape: { filePath: id("Ruta absoluta del .zip en el equipo donde corre el MCP.") },
    handler: async (a) => {
      const path = String(a.filePath);
      const buf = await readFile(path);
      const form = new FormData();
      form.append("file", new Blob([buf]), basename(path));
      return toToolText(await postForm("/api/v1/extensions", form));
    },
  },
  {
    name: "set_extension_enabled",
    title: "Activar o desactivar una extensión",
    description: "Activa (enabled=true) o desactiva una extensión: desactivada no aparece en Gráficas personalizadas y sus objetos no se dibujan. Solo administradores. Devuelve la extensión. PUT /api/v1/extensions/{id}.",
    inputShape: { id: id("Id de la extensión."), enabled: z.boolean().describe("true = disponible en las hojas.") },
    handler: async (a) => toToolText(await put(`/api/v1/extensions/${E(a.id)}`, { enabled: a.enabled })),
  },
  {
    name: "delete_extension",
    title: "Eliminar una extensión",
    description: "ACCION DESTRUCTIVA: desinstala una extensión y borra sus archivos; los objetos de las hojas que la usan dejan de dibujarse. Solo administradores. Devuelve {ok:true}. DELETE /api/v1/extensions/{id}.",
    inputShape: { id: id("Id de la extensión.") },
    handler: async (a) => toToolText(await del(`/api/v1/extensions/${E(a.id)}`)),
  },
  /* ============================ Datos ============================ */
  {
    name: "upload_table",
    title: "Subir archivo (Excel/CSV) como tabla",
    description:
      "Sube un archivo local a una app y lo guarda como tabla. Formatos: Excel (.xlsx, .xlsm, .xlsb, .xls) y texto (.csv, .tsv, .txt); máximo 1 GB por archivo " +
      "(.xls: 50 MB). Las macros de un .xlsm/.xlsb NUNCA se ejecutan: solo se leen los valores. Para varias hojas usa inspect_workbook + load_workbook_sheets. " +
      "Se procesa en streaming en disco; una tabla de más de 6 millones de celdas se convierte a tabla grande (Parquet + muestra) y todas sus filas se consultan igual. " +
      "Para Excel: sheet (nombre de la hoja; por defecto la primera) y headerRow (fila de Excel con los encabezados; por defecto la primera con datos). " +
      "Se envía el archivo con filePath, o un libro ya subido con inspect_workbook usando uploadId (no se vuelve a enviar). " +
      "Devuelve la tabla {id, name, rows, columns, preview}. Si el libro tiene varias hojas y eliges una, la tabla se llama «archivo_hoja». " +
      "Si ya hay una tabla de archivo con ese nombre, la REEMPLAZA en el sitio (misma tabla, hojas y campos calculados intactos) y el dato anterior queda respaldado en " +
      "backups/tablas-reemplazadas/{appId}; la respuesta trae {replaced, columns_added, columns_removed, script_updated, script_notes, backup}. " +
      "Como en Qlik, el script se pone al día: SELECT * recoge la columna nueva solo; una lista de campos escrita por el sistema se reescribe; un SELECT personalizado " +
      "se respeta, y si usa una columna que ya no existe responde 409 con el motivo sin cambiar nada. " +
      "POST multipart /api/v1/apps/{appId}/tables {file | upload_id, sheet?, header_row?}.",
    inputShape: {
      ...appId,
      filePath: z.string().optional().describe("Ruta absoluta del archivo en el equipo donde corre el MCP (si no usas uploadId)."),
      uploadId: z.string().optional().describe("upload_id devuelto por inspect_workbook (en lugar de filePath)."),
      sheet: z.string().optional().describe("Excel: nombre de la hoja (por defecto la primera)."),
      headerRow: z.number().int().min(1).optional().describe("Excel: número de fila de Excel con los encabezados (por defecto la primera fila con datos)."),
    },
    handler: async (a) => {
      const form = new FormData();
      if (a.uploadId) form.append("upload_id", String(a.uploadId));
      else {
        if (!a.filePath) throw new Error("Indica filePath (archivo local) o uploadId (libro subido con inspect_workbook).");
        form.append("file", await fileBlob(String(a.filePath)), basename(String(a.filePath)));
      }
      if (a.sheet) form.append("sheet", String(a.sheet));
      if (a.headerRow) form.append("header_row", String(a.headerRow));
      return toToolText(await postForm(`${A(a.appId)}/tables`, form));
    },
  },
  {
    name: "inspect_workbook",
    title: "Ver las hojas de un libro de Excel antes de cargarlo",
    description:
      "Lista las hojas de un libro de Excel. Sube el libro (.xlsx, .xlsm, .xlsb, .xls; máx. 1 GB, .xls 50 MB) SIN crear tablas y devuelve {upload_id, filename, size, sheets:[nombres], " +
      "sheet_info:[{name, rows, columns, exact}] (filas y columnas de TODAS las hojas; en .xlsx/.xlsm es la dimensión declarada por Excel, exact=false; -1 = desconocido), " +
      "sheet (la mostrada), rows:[{row (número de fila de Excel), cells}] (primeras 30 filas), max_columns}. " +
      "Luego carga varias hojas con load_workbook_sheets (una tabla y una sección de script por hoja) o una sola con upload_table(uploadId, sheet, headerRow); el libro no se vuelve a enviar. " +
      "Para ver otra hoja del mismo libro pasa uploadId y sheet en lugar de filePath. El libro subido vence a los 30 minutos (o con discard_workbook_upload). " +
      "POST multipart /api/v1/apps/{appId}/tables/inspect (file) · POST /api/v1/apps/{appId}/tables/inspect/{uploadId} {sheet}.",
    inputShape: {
      ...appId,
      filePath: z.string().optional().describe("Ruta absoluta del libro (primera llamada)."),
      uploadId: z.string().optional().describe("upload_id de una llamada anterior, para ver otra hoja."),
      sheet: z.string().optional().describe("Hoja a mostrar (con uploadId)."),
    },
    handler: async (a) => {
      if (a.uploadId) return toToolText(await post(`${A(a.appId)}/tables/inspect/${E(a.uploadId)}`, { sheet: a.sheet }));
      if (!a.filePath) throw new Error("Indica filePath (primera llamada) o uploadId (para ver otra hoja).");
      const form = new FormData();
      form.append("file", await fileBlob(String(a.filePath)), basename(String(a.filePath)));
      return toToolText(await postForm(`${A(a.appId)}/tables/inspect`, form));
    },
  },
  {
    name: "load_workbook_sheets",
    title: "Cargar varias hojas de un libro de Excel (una tabla y una sección de script por hoja)",
    description:
      "Carga las hojas elegidas de un libro ya subido con inspect_workbook, cada una como una tabla separada (lo mismo que «Confirmar carga» en la ventana de hojas de Carga de datos). " +
      "sheets: [{sheet, headerRow?, name?}]; sin name la tabla se llama «libro_hoja». Solo carga: no transforma nada. Las macros de un .xlsm/.xlsb nunca se ejecutan. " +
      "Una hoja que falla (vacía, nombre de tabla ya usado…) no frena las demás y va en errors; si todas cargan, el libro subido se borra del servidor. " +
      "Con addToScript (por defecto true) añade al FINAL del script de carga una sección (pestaña «-- #pestaña <hoja>») por cada hoja cargada, sin tocar las secciones existentes; " +
      "si la tabla ya tiene un bloque en el script, no añade otro (lo indica en script.skipped). " +
      "Devuelve {tables:[{sheet, table:{id, name, rows, columns}, script}], errors:[{sheet, message}], script?:{version, added:[pestañas], skipped:[tablas]}}. " +
      "POST /api/v1/apps/{appId}/tables/inspect/{uploadId}/load {sheets:[{sheet, header_row, name}]} y, con addToScript, GET + PUT /api/v1/apps/{appId}/script.",
    inputShape: {
      ...appId,
      uploadId: id("upload_id devuelto por inspect_workbook."),
      sheets: z.array(z.object({
        sheet: z.string().min(1).describe("Nombre exacto de la hoja."),
        headerRow: z.number().int().min(1).optional().describe("Fila de Excel con los encabezados (por defecto la primera con datos)."),
        name: z.string().optional().describe("Nombre de la tabla (por defecto «libro_hoja»)."),
      })).min(1).describe("Hojas a cargar."),
      addToScript: z.boolean().optional().describe("Añadir una sección de script por hoja (por defecto true)."),
    },
    handler: async (a) => {
      const sheets = (a.sheets as Array<{ sheet: string; headerRow?: number; name?: string }>).map((s) => ({ sheet: s.sheet, header_row: s.headerRow, name: s.name }));
      // El script se lee ANTES de cargar: si la app aún usa el auto-generado, después de cargar ya incluiría las tablas
      // nuevas (todas en la primera pestaña) y cada hoja parecería «ya estar» en el script.
      const cur = (a.addToScript === false ? {} : await get(`${A(a.appId)}/script`)) as { text?: string };
      const r = await post(`${A(a.appId)}/tables/inspect/${E(a.uploadId)}/load`, { sheets }) as { tables: Array<{ sheet: string; table: { name: string }; script: string }>; errors: unknown[] };
      if (a.addToScript === false || !r.tables?.length) return toToolText(r);
      let text = String(cur.text || "").replace(/\s+$/, "");
      const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const tabs = new Set([...text.matchAll(/^[ \t]*(?:\/\/\/\$tab|--[ \t]*#pesta[ñn]a)[ \t]*(.*)$/gim)].map((m) => m[1].trim().toLowerCase()));
      const added: string[] = [], skipped: string[] = [];
      for (const t of r.tables) {
        const nm = esc(t.table.name);
        if (new RegExp(`^[ \\t]*CREATE[ \\t]+(?:OR[ \\t]+REPLACE[ \\t]+)?TABLE[ \\t]+(?:"${nm}"|\\[${nm}\\]|${nm})[ \\t]+AS\\b`, "im").test(text)) { skipped.push(t.table.name); continue; }
        let tab = t.sheet, n = 2;
        // Misma regla que la interfaz: si dos libros traen una hoja con el mismo nombre, la segunda pestaña se llama como su tabla.
        if (tabs.has(tab.toLowerCase()) && !tabs.has(t.table.name.toLowerCase())) tab = t.table.name;
        const base = tab;
        while (tabs.has(tab.toLowerCase())) tab = `${base} (${n++})`;
        tabs.add(tab.toLowerCase());
        const block = t.script.replace(/^[ \t]*--[ \t]*#pesta[ñn]a.*\n/im, `-- #pestaña ${tab}\n`).replace(/\s+$/, "");
        text = (text ? text + "\n\n" : "") + block;
        added.push(tab);
      }
      if (!added.length) return toToolText({ ...r, script: { added, skipped } });
      const sv = await put(`${A(a.appId)}/script`, { text: text + "\n", message: `Carga de hojas: ${added.join(", ")}` }) as { version?: number };
      return toToolText({ ...r, script: { version: sv.version, added, skipped } });
    },
  },
  {
    name: "list_orphan_tables",
    title: "Tablas que ya no están en el script de carga",
    description:
      "Lista las tablas del modelo que el script de carga guardado ya no produce (su bloque se borró del script, o se vació el script) pero que una versión anterior sí producía. " +
      "Son las que se retiran del modelo la próxima vez que se ejecuta el script (run_script) si la carga termina sin advertencias. Las tablas que nunca estuvieron en el script " +
      "(subidas desde Tablas y campos sin tocar el script) no aparecen. Devuelve {app_id, orphans:[{id, name}], count}. GET /api/v1/apps/{appId}/script/orphans.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/script/orphans`)),
  },
  {
    name: "retire_orphan_tables",
    title: "Retirar del modelo las tablas que ya no están en el script",
    description:
      "ACCION DESTRUCTIVA (recuperable): retira del modelo las tablas huérfanas (ver list_orphan_tables), igual que el botón «Retirar del modelo» de Tablas y campos: " +
      "borra su registro, columnas, asociaciones, relaciones del Modelado, campos calculados, origen y preparación de campos. Antes deja un respaldo en " +
      "{data-dir}/backups/tablas-retiradas/{appId}/ con manifest.json y los archivos de datos movidos (CSV, segmentos big data, consulta directa); si el respaldo falla, la tabla no se toca. " +
      "Nunca toca tablas que el script produce ni de otras apps. tables: nombres a retirar (por defecto todas las huérfanas). " +
      "Devuelve {app_id, retired:[nombres], errors:[...], backup_dir, message}. POST /api/v1/apps/{appId}/script/orphans/retire {tables?}.",
    inputShape: {
      ...appId,
      tables: z.array(z.string().min(1)).optional().describe("Nombres de tablas huérfanas a retirar (por defecto, todas)."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/script/orphans/retire`, a.tables ? { tables: a.tables } : {})),
  },
  {
    name: "discard_workbook_upload",
    title: "Descartar un libro subido con inspect_workbook",
    description: "Borra del servidor el libro que se subió con inspect_workbook y que ya no se va a cargar. Devuelve {ok:true}. DELETE /api/v1/apps/{appId}/tables/inspect/{uploadId}.",
    inputShape: { ...appId, uploadId: id("upload_id de inspect_workbook.") },
    handler: async (a) => { await del(`${A(a.appId)}/tables/inspect/${E(a.uploadId)}`); return toToolText({ ok: true }); },
  },
  {
    name: "get_app_storage",
    title: "Espacio en disco de una app",
    description: "Cuánto ocupa la app en el disco del servidor: {app_id, bytes (total), upload_limit_bytes (1 GB por archivo subido), tables:[{id, name, kind (csv|big|direct), bytes}]}. Incluye los segmentos Parquet de las tablas grandes. GET /api/v1/apps/{appId}/storage.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/storage`)),
  },
  {
    name: "delete_table",
    title: "Borrar tabla",
    description:
      "ACCION DESTRUCTIVA: elimina una tabla del modelo. Como en Qlik, el modelo es lo que produce el script: se quita tambien su bloque del script guardado " +
      "(version nueva), sus asociaciones, campos calculados y datos en disco, que quedan respaldados en backups/tablas-retiradas/{appId}. 409 si otra tabla del script la lee. " +
      "DELETE /api/v1/apps/{appId}/tables/{tableId}.",
    inputShape: { ...appId, tableId: id("Id de la tabla.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/tables/${E(a.tableId)}`)),
  },
  {
    name: "get_field_overrides",
    title: "Preparacion de campos (leer)",
    description: "Renombres, tipos forzados y campos ocultos de una tabla. GET /api/v1/apps/{appId}/tables/{tableId}/field-overrides.",
    inputShape: { ...appId, tableId: id("Id de la tabla.") },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/tables/${E(a.tableId)}/field-overrides`)),
  },
  {
    name: "set_field_overrides",
    title: "Preparacion de campos (guardar)",
    description: "Reemplaza la preparacion de campos: [{source_field, rename?, forced_type? (text|number|date), hidden?}]. PUT /api/v1/apps/{appId}/tables/{tableId}/field-overrides.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), overrides: z.array(z.record(z.string(), z.any())).describe("Lista de overrides.") },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/tables/${E(a.tableId)}/field-overrides`, a.overrides)),
  },

  /* ============================ Campos calculados por fila ============================ */
  {
    name: "list_calculated_fields",
    title: "Campos calculados de una tabla",
    description: "Lista los campos calculados por fila de una tabla (el «Campo calculado» del Gestor de datos): {supported, reason?, fields:[{id,name,expr,native,description,type,fields,materialized}], load_computed:[columnas calculadas de la carga (asistente/script), solo lectura aqui], columns:[columnas fisicas con tipo]}. supported=false en tablas big data y consulta directa (reason lo explica). GET /api/v1/apps/{appId}/tables/{tableId}/calculated-fields.",
    inputShape: { ...appId, tableId: id("Id de la tabla (list_tables).") },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/tables/${E(a.tableId)}/calculated-fields`)),
  },
  {
    name: "preview_calculated_field",
    title: "Validar y previsualizar un campo calculado",
    description: "Valida una formula por fila sobre la tabla y devuelve sin guardar {native, fields, type, rows:[{campo.., __result}] (20 primeras filas), evaluated, empty, errors}. La formula va en SQL (precio - costo, YEAR(fecha), UPPER(region), CASE WHEN … END, COALESCE, ROUND, 'a' || b) o con la sintaxis anterior ([precio] - [costo], If([x]>0,'Si','No'), Year([fecha])); solo funciones por fila, NO agregaciones. Los campos son columnas fisicas de la tabla (y otros campos calculados). Error 400 con el motivo si no es valida. POST /api/v1/apps/{appId}/tables/{tableId}/calculated-fields/preview.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), expr: z.string().describe("Formula por fila."), name: z.string().optional().describe("Nombre propuesto (valida que no choque con un campo)."), fieldId: z.string().optional().describe("Id del campo calculado que se esta editando.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/tables/${E(a.tableId)}/calculated-fields/preview`, { expr: a.expr, name: a.name, field_id: a.fieldId })),
  },
  {
    name: "create_calculated_field",
    title: "Crear campo calculado",
    description: "Crea un campo calculado por fila en una tabla: se guarda en el modelo de la app, se MATERIALIZA como una columna mas de la tabla (disponible en graficos, filtros y asociaciones como cualquier campo), se reaplica en cada recarga del script y se refleja en el script de carga como un bloque derivado `#calculados <tabla>` (solo se anade o reemplaza ese bloque). {name, expr, description?}. No disponible en tablas big data ni en consulta directa. Devuelve {ok, field, rows, columns}. POST /api/v1/apps/{appId}/tables/{tableId}/calculated-fields.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), name: z.string().describe("Nombre del campo (no puede ser un campo existente)."), expr: z.string().describe("Formula por fila (SQL o sintaxis anterior), p. ej. precio - costo."), description: z.string().optional() },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/tables/${E(a.tableId)}/calculated-fields`, pick(a, ["name", "expr", "description"]))),
  },
  {
    name: "update_calculated_field",
    title: "Editar o renombrar campo calculado",
    description: "Cambia la formula, el nombre o la descripcion de un campo calculado (cualquiera de {name, expr, description}); recalcula la columna y los campos calculados siguientes y actualiza el bloque del script. Renombrar no reescribe las hojas que ya lo usan por su nombre anterior. PUT /api/v1/apps/{appId}/tables/{tableId}/calculated-fields/{fieldId}.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), fieldId: id("Id del campo calculado (list_calculated_fields)."), name: z.string().optional(), expr: z.string().optional(), description: z.string().optional() },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/tables/${E(a.tableId)}/calculated-fields/${E(a.fieldId)}`, pick(a, ["name", "expr", "description"]))),
  },
  {
    name: "delete_calculated_field",
    title: "Borrar campo calculado",
    description: "ACCION DESTRUCTIVA: elimina el campo calculado, quita su columna de la tabla y de su bloque en el script. Los graficos y filtros que lo usan dejan de encontrarlo. DELETE /api/v1/apps/{appId}/tables/{tableId}/calculated-fields/{fieldId}.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), fieldId: id("Id del campo calculado.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/tables/${E(a.tableId)}/calculated-fields/${E(a.fieldId)}`)),
  },

  /* ============================ Asociaciones ============================ */
  {
    name: "recommend_associations",
    title: "Asociaciones recomendadas",
    description: "Asociaciones entre tablas por campos con el mismo nombre (con confianza). GET /api/v1/apps/{appId}/associations/recommend.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/associations/recommend`)),
  },
  {
    name: "list_associations",
    title: "Asociaciones guardadas",
    description: "GET /api/v1/apps/{appId}/associations.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/associations`)),
  },
  {
    name: "save_association",
    title: "Crear o aceptar asociacion",
    description: "mode=create: crea una asociacion personalizada; mode=accept: acepta una recomendada. Body {left_table, right_table, fields:[...], ...}. POST|PUT /api/v1/apps/{appId}/associations.",
    inputShape: { ...appId, mode: z.enum(["create", "accept"]).describe("create|accept"), association: free("Cuerpo de la asociacion.") },
    handler: async (a) => toToolText(a.mode === "accept"
      ? await put(`${A(a.appId)}/associations`, a.association)
      : await post(`${A(a.appId)}/associations`, a.association)),
  },
  {
    name: "delete_association",
    title: "Borrar asociacion",
    description: "DELETE /api/v1/apps/{appId}/associations/{assocId}.",
    inputShape: { ...appId, assocId: id("Id de la asociacion.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/associations/${E(a.assocId)}`)),
  },

  /* ============================ Modelado de datos (entidad-relacion) ============================ */
  {
    name: "get_data_model",
    title: "Modelado de datos (leer)",
    description: "Modelo entidad-relacion de la app que usa el motor asociativo: tables:[{name, kind (table|link|ml), rows, position, fields:[{name, type, distinct, filled, unique_pct, key_candidate}]}], relations:[{id, from_table, from_fields, to_table, to_fields, origin (auto | manual | composite | link; auto = mismo nombre de campo, id auto~TablaA~TablaB~campo), active, state (active|inactive|deleted), cardinality (1:1|1:*|*:1|*:*, lado from primero), match_from_pct, match_to_pct, valid}], link_tables, warnings:{synthetic_keys, loops, broken_relations}, auto_associate (true = como Qlik, las tablas se asocian solas por los campos con el mismo nombre; lo normal en apps nuevas; se cambia con set_auto_associate). Las sugerencias se piden aparte con suggest_relations. Las apps antiguas con asociaciones por nombre se convierten una sola vez en relaciones explicitas (converted:true). GET /api/v1/apps/{appId}/data-model.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/data-model`)),
  },
  {
    name: "suggest_relations",
    title: "Sugerir relaciones (opt-in)",
    description: "Propone relaciones que aun no existen, sin crear nada: {suggestions:[{kind (same_name = mismo nombre y tipo | value_match = nombre distinto con valores que coinciden con una clave unica), from_table, from_field, to_table, to_field, cardinality, match_from_pct}]}. Para aceptar una, llama a create_relation con sus tablas y campos. Equivale al panel Sugerir relaciones del Modelado de datos. GET /api/v1/apps/{appId}/data-model/suggestions.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/data-model/suggestions`)),
  },
  {
    name: "preview_relation",
    title: "Previsualizar relacion",
    description: "Cardinalidad detectada y % de coincidencia de una relacion sin guardarla: {cardinality, from_unique, to_unique, from_distinct, to_distinct, common, match_from_pct, match_to_pct, valid}. POST /api/v1/apps/{appId}/data-model/relations/preview.",
    inputShape: { ...appId, fromTable: id("Tabla A."), fromField: id("Campo de la tabla A."), toTable: id("Tabla B."), toField: id("Campo de la tabla B.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/data-model/relations/preview`,
      { from_table: a.fromTable, from_field: a.fromField, to_table: a.toTable, to_field: a.toField })),
  },
  {
    name: "create_relation",
    title: "Crear relacion",
    description: "Crea una relacion explicita campo A <-> campo B entre dos tablas aunque los campos se llamen distinto (p. ej. ventas.id_prod <-> productos.codigo); con fromFields/toFields de varios campos forma una clave compuesta. El motor la usa para propagar selecciones y llevar dimensiones entre tablas. Equivale a arrastrar de un campo a otro en la UI (409 si ya existe). Devuelve la relacion con cardinalidad y coincidencia. POST /api/v1/apps/{appId}/data-model/relations.",
    inputShape: {
      ...appId, fromTable: id("Tabla A."), toTable: id("Tabla B."),
      fromField: z.string().optional().describe("Campo de A (un campo)."), toField: z.string().optional().describe("Campo de B (un campo)."),
      fromFields: z.array(z.string()).optional().describe("Campos de A (clave compuesta, mismo orden que toFields)."),
      toFields: z.array(z.string()).optional().describe("Campos de B (clave compuesta)."),
      active: z.boolean().optional().describe("false = crearla desactivada."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/data-model/relations`, {
      from_table: a.fromTable, to_table: a.toTable, from_field: a.fromField, to_field: a.toField,
      from_fields: a.fromFields, to_fields: a.toFields, active: a.active,
    })),
  },
  {
    name: "update_relation",
    title: "Editar, activar o desactivar relacion",
    description: "Cambia una relacion: active (true/false) y/o tablas y campos (fromTable, fromField(s), toTable, toField(s)). Una relacion inactiva no propaga selecciones. PUT /api/v1/apps/{appId}/data-model/relations/{relId}.",
    inputShape: {
      ...appId, relId: id("Id de la relacion (get_data_model)."), active: z.boolean().optional(),
      fromTable: z.string().optional(), fromField: z.string().optional(), fromFields: z.array(z.string()).optional(),
      toTable: z.string().optional(), toField: z.string().optional(), toFields: z.array(z.string()).optional(),
    },
    handler: async (a) => {
      const body: Record<string, unknown> = {};
      const map: Record<string, string> = { active: "active", fromTable: "from_table", fromField: "from_field", fromFields: "from_fields", toTable: "to_table", toField: "to_field", toFields: "to_fields" };
      for (const [k, v] of Object.entries(map)) if (a[k] !== undefined) body[v] = a[k];
      return toToolText(await put(`${A(a.appId)}/data-model/relations/${E(a.relId)}`, body));
    },
  },
  {
    name: "delete_relation",
    title: "Borrar relacion",
    description: "ACCION DESTRUCTIVA: borra una relacion (equivale a seleccionar su linea en la UI y borrarla); las tablas dejan de estar unidas por ella. DELETE /api/v1/apps/{appId}/data-model/relations/{relId}.",
    inputShape: { ...appId, relId: id("Id de la relacion.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/data-model/relations/${E(a.relId)}`)),
  },
  {
    name: "create_composite_key",
    title: "Crear clave compuesta",
    description: "Resuelve una clave sintetica como en Qlik: escribe en el script de carga una pestana 'Llave_<A>_<B>' con CREATE OR REPLACE TABLE A AS SELECT *, COALESCE(CAST(f1 AS VARCHAR),'') || '|' || ... AS \"%Key_<A>_<B>\" FROM A (y lo mismo para B), reconstruye las dos tablas y sustituye las relaciones que ya unen el par por UNA relacion A.%Key_<A>_<B> -> B.%Key_<A>_<B>. Los campos originales se conservan. Sin fields usa las relaciones activas del par; con fields (mismo nombre en ambas) los usa (minimo 2). Devuelve la relacion con key_field, script_tab y script. Se quita con delete_composite_key. POST /api/v1/apps/{appId}/data-model/composite-key.",
    inputShape: { ...appId, left: id("Tabla A."), right: id("Tabla B."), fields: z.array(z.string()).optional().describe("Campos comunes de la clave.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/data-model/composite-key`, pick(a, ["left", "right", "fields"]))),
  },
  {
    name: "delete_composite_key",
    title: "Quitar clave compuesta",
    description: "ACCION DESTRUCTIVA: quita una clave compuesta: borra su pestana 'Llave_<A>_<B>' del script, reconstruye las dos tablas sin el campo %Key y restaura las relaciones que habia unido. DELETE /api/v1/apps/{appId}/data-model/composite-key/{relId} (equivale a DELETE /relations/{relId}).",
    inputShape: { ...appId, relId: id("Id de la relacion de la clave compuesta (get_data_model, origin composite).") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/data-model/composite-key/${E(a.relId)}`)),
  },
  {
    name: "create_link_table",
    title: "Crear tabla de enlace",
    description: "Crea una tabla de enlace (link table de Qlik) como tabla REAL del script de carga: pestana 'Link_Table' con CREATE TABLE <name> AS SELECT DISTINCT <comunes unidos con |> AS \"Pk_Link_<Ti>\", <comunes> FROM Ti UNION ALL BY NAME ... (uno por hecho) y, por hecho, CREATE OR REPLACE TABLE Ti AS SELECT * EXCLUDE (<comunes>), <misma union> AS \"Pk_Link_<Ti>\" FROM Ti. Con dropCommonFields=false (por defecto true, como Qlik) los hechos conservan los campos comunes (sin EXCLUDE). Cada hecho queda relacionado SOLO con la tabla de enlace por su Pk_Link_<Ti>; las relaciones directas entre hechos por esos campos se suspenden y las de dimensiones (p. ej. calendario por fecha) pasan a la tabla de enlace. Los objetos de hojas que usaban los campos comunes de los hechos se reapuntan a <name>.<campo>. {tables:[A,B,...], fields? (por defecto los comunes a todas), name? (por defecto LINK_TABLE), dropCommonFields?}. Devuelve {name, tables, fields, keys, script_tab, rows, script, repointed_objects, warnings}. POST /api/v1/apps/{appId}/data-model/link-tables.",
    inputShape: {
      ...appId, tables: z.array(z.string()).min(2).describe("Tablas de hechos a enlazar."), fields: z.array(z.string()).optional(), name: z.string().optional(),
      dropCommonFields: z.boolean().optional().describe("Quitar los campos comunes de las tablas de hechos (por defecto true, como Qlik)."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/data-model/link-tables`, { ...pick(a, ["tables", "fields", "name"]), drop_common_fields: a.dropCommonFields })),
  },
  {
    name: "delete_link_table",
    title: "Quitar tabla de enlace",
    description: "ACCION DESTRUCTIVA: quita una tabla de enlace: borra su pestana del script, reconstruye los hechos (recuperan sus campos y pierden Pk_Link), elimina la tabla, reapunta los objetos de hojas al hecho original y reactiva las relaciones que reemplazaba. Tambien quita las tablas de enlace virtuales antiguas. DELETE /api/v1/apps/{appId}/data-model/link-tables/{name}.",
    inputShape: { ...appId, name: id("Nombre de la tabla de enlace.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/data-model/link-tables/${E(a.name)}`)),
  },
  {
    name: "save_model_layout",
    title: "Guardar posiciones del lienzo",
    description: "Guarda la posicion de las tarjetas del lienzo de Modelado de datos (se fusiona con las guardadas): positions {tabla: {x, y}} y zoom opcional (0.2-3). PUT /api/v1/apps/{appId}/data-model/positions.",
    inputShape: { ...appId, positions: z.record(z.string(), z.object({ x: z.number(), y: z.number() })).describe("{tabla: {x, y}}"), zoom: z.number().optional() },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/data-model/positions`, pick(a, ["positions", "zoom"]))),
  },
  {
    name: "set_auto_associate",
    title: "Asociar por nombre de campo",
    description: "Enciende o apaga la asociacion automatica por nombre de campo de la app, como Qlik: encendida, dos tablas con un campo del MISMO nombre se asocian solas por el (cada una se puede quitar con delete_relation o desactivar con update_relation; varias entre el mismo par forman una clave sintetica). Las apps nuevas la traen encendida. Al apagarla, las asociaciones automaticas vigentes se convierten en relaciones explicitas para que el modelo no cambie. Devuelve {auto_associate, converted}. PUT /api/v1/apps/{appId}/data-model/settings.",
    inputShape: { ...appId, enabled: z.boolean().describe("true = asociar por nombre de campo (como Qlik); false = solo relaciones creadas.") },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/data-model/settings`, { auto_associate: a.enabled })),
  },

  /* ============================ Preparar datos (pasos aplicados, estilo Power Query) ============================ */
  {
    name: "list_prepare_tables",
    title: "Tablas de Preparar datos",
    description: "Tablas con datos locales que se pueden preparar: [{table_id, name, rows, columns, steps_count, state (none|draft|applied), applied_at, dirty (pasos sin aplicar)}]. GET /api/v1/apps/{appId}/prepare.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/prepare`)),
  },
  {
    name: "get_prepare_steps",
    title: "Pasos aplicados de una tabla",
    description: "Pasos de una tabla y su origen: {table_id, name, mode (script: los pasos se escriben como SQL en el bloque CREATE TABLE de la tabla en el script | legacy: tabla de conexión, cápsula, big data o consulta directa, pasos guardados aparte), steps:[{id, type, enabled, params}] (pendientes de aplicar), script_steps:[{type, label, detail, line, tab}] (lo que el SELECT del script ya hace: renombres, CAST, TRIM, columnas calculadas, JOIN, WHERE, GROUP BY, DISTINCT/QUALIFY, ORDER BY, UNION…; solo lectura), source:{rows, columns:[{name, type}]}, state, applied_at}. GET /api/v1/apps/{appId}/prepare/{tableId}.",
    inputShape: { ...appId, tableId: id("Id de la tabla.") },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/prepare/${E(a.tableId)}`)),
  },
  {
    name: "save_prepare_steps",
    title: "Guardar pasos de Preparar datos",
    description: "Reemplaza la lista de pasos pendientes de una tabla (quedan en borrador; usa apply_prepare para escribirlos en el script). Cada paso {id?, type, enabled?, params}. Tipos y params: set_type{column,type(text|integer|decimal|date|datetime|boolean),format?,locale?} (en modo script sin format), rename{column,to}, drop{columns}, keep{columns}, reorder{columns}, trim{columns?}, case{columns?,mode(upper|lower|title; title no disponible en modo script)}, replace{columns,find,with,mode(exact|contains|regex)?}, fill{columns,mode(constant|previous|next|mean|median; median no disponible en modo script),value?}, drop_nulls{columns?}, dedupe{columns?}, filter{conditions:[{column,op (= <> > >= < <= contains starts ends in empty not_empty),value}],combine(and|or)}, split{column,delimiter,names}, concat{columns,separator?,name}, calc{name,expr ([campo] o SQL)}, date_parts{column,parts,prefix?}, sort{keys:[{column,desc?}]}, group{by,aggs:[{fn sum|avg|min|max|count|count_distinct,column,as?}]}, unpivot{columns,name_col?,value_col?}, pivot{column,values_column,fn}, merge{with_table (id),left_keys,right_keys,kind(left|inner|full|right|anti),columns?,prefix?} (Combinar consultas de Power BI: puede multiplicar filas si la clave se repite en la otra tabla), map{column,with_table (id),key,value,as?,default?,replace?} (Mapear valores = MAPPING LOAD + ApplyMap de Qlik: busca column en la columna key de la tabla with_table y trae su columna value como columna nueva «as» (o, con replace=true, sustituye a column); nunca cambia el número de filas: con claves repetidas en el mapa toma la primera; sin coincidencia queda default o vacío), append{with_table (id)}. 400 si un tipo no existe. PUT /api/v1/apps/{appId}/prepare/{tableId}/steps.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), steps: z.array(z.object({ id: z.string().optional(), type: z.string(), enabled: z.boolean().optional(), params: z.record(z.string(), z.any()).optional() })) },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/prepare/${E(a.tableId)}/steps`, { steps: a.steps })),
  },
  {
    name: "preview_prepare",
    title: "Vista previa de Preparar datos",
    description: "Calcula la vista previa (sin guardar) de los pasos dados o de los guardados: {columns:[{name, type, valid_pct, empty_pct, error_pct, distinct, top}], rows, sample_rows, errors:[{step_id, message}], duration_ms}. La muestra sale de las primeras 20.000 filas del origen. POST /api/v1/apps/{appId}/prepare/{tableId}/preview.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), steps: z.array(z.record(z.string(), z.any())).optional(), limit: z.number().int().min(1).max(1000).optional() },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/prepare/${E(a.tableId)}/preview`, pick(a, ["steps", "limit"]))),
  },
  {
    name: "apply_prepare",
    title: "Aplicar Preparar datos",
    description: "Modo script (tablas con bloque CREATE TABLE en el script): REESCRIBE EL SCRIPT. Traduce los pasos guardados a SQL real EDITANDO el único CREATE TABLE <tabla> AS SELECT … de la tabla (nunca añade otra sentencia): rename → expr AS nuevo, set_type → CAST, trim → TRIM, case → UPPER/LOWER, replace → REPLACE/CASE, fill → COALESCE (o ventana), calc/concat/split/date_parts → un elemento más del SELECT con los nombres de columna sustituidos por su expresión fuente (p. ej. CONCAT_WS(' ,', Cedula, Nombre) AS prueba), filter → WHERE, dedupe → DISTINCT o QUALIFY ROW_NUMBER() OVER (PARTITION BY …) = 1, sort → ORDER BY, merge → LEFT JOIN (SELECT … FROM otra) AS m1 ON …, append → UNION ALL BY NAME, group/pivot/unpivot → reescriben el SELECT; el SELECT anterior pasa a subconsulta FROM (SELECT …) AS origen solo cuando hace falta. Sentencias CREATE OR REPLACE de versiones anteriores se pliegan en el CREATE TABLE si se puede sin cambiar el resultado; si no, se dejan y se avisa en warnings. Tablas de una conexión (USE CONNECTION): lo que no cabe en el SELECT remoto va como CREATE OR REPLACE TABLE <tabla> AS SELECT … FROM <tabla> aparte. El resto del script no cambia ni un byte. Guarda una versión del script («Preparar datos: <tabla> — …»), recarga la tabla y deja vacía la lista de pasos pendientes. Si un paso no se puede escribir en SQL o la sentencia falla, 400 y el script no se toca. Modo legacy (conexión, cápsula, big data, consulta directa): aplica los pasos al dato crudo y los reaplica en cada recarga. Devuelve {rows, columns, duration_ms, script_changed, version?, message?, warnings?}. POST /api/v1/apps/{appId}/prepare/{tableId}/apply.",
    inputShape: { ...appId, tableId: id("Id de la tabla.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/prepare/${E(a.tableId)}/apply`, {})),
  },
  {
    name: "reset_prepare",
    title: "Restablecer Preparar datos",
    description: "ACCION DESTRUCTIVA: modo script: descarta los pasos pendientes (lo ya aplicado está en el script y se deshace con restore_script_version). Modo legacy: devuelve la tabla a su dato crudo; con keepSteps=true los pasos quedan en borrador, si no se borran. POST /api/v1/apps/{appId}/prepare/{tableId}/reset?keep_steps=.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), keepSteps: z.boolean().optional() },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/prepare/${E(a.tableId)}/reset?keep_steps=${a.keepSteps ? "true" : "false"}`, {})),
  },
  {
    name: "unify_tables",
    title: "Unificar tablas relacionadas",
    description: "Une en UNA tabla nueva las tablas indicadas siguiendo sus relaciones explícitas del Modelado de datos (como Combinar consultas de Power BI). REESCRIBE EL SCRIPT: añade la sentencia SQL real CREATE TABLE <name> AS SELECT … FROM a LEFT JOIN b ON a.k = b.k … en una pestaña nueva con el nombre de la tabla; cada «Ejecutar script» la reconstruye. {name, tables:[ids], kind (left|inner|full), replace (true: ejecuta el JOIN, retira las originales del modelo con respaldo, quita sus bloques del script y deja la unificada con su propio bloque read_file)}. Devuelve {table_id, name, rows, columns, joined, retired}. 400 si alguna tabla no está relacionada. POST /api/v1/apps/{appId}/prepare/unify.",
    inputShape: { ...appId, name: z.string().min(1), tables: z.array(z.string()).min(2), kind: z.enum(["left", "inner", "full"]).optional(), replace: z.boolean().optional() },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/prepare/unify`, pick(a, ["name", "tables", "kind", "replace"]))),
  },
  {
    name: "derive_prepare_table",
    title: "Duplicar o referenciar una tabla (Preparar datos)",
    description: "Menú «⋮» de la tabla en Preparar datos (como Duplicar / Referencia de Power Query). REESCRIBE EL SCRIPT: añade la tabla nueva justo después del bloque de la original y la carga. mode=duplicate copia el bloque CREATE TABLE completo (mismo origen y mismos pasos; si el primer SELECT lee el archivo directamente, va como subconsulta FROM (SELECT …) AS origen); mode=reference escribe CREATE TABLE <name> AS SELECT <columnas> FROM <tabla> (lee el resultado de la original). name opcional (por defecto <tabla>_2 / <tabla>_ref / <tabla>_nueva; 400 si ya existe). steps opcional, mismos tipos que save_prepare_steps, se escriben en el SELECT de la tabla nueva: así se hace «Combinar consultas como nuevas» (mode=reference, steps=[{type:'merge', params:{with_table, left_keys, right_keys, kind, columns}}]), «Anexar como nueva» (append{with_table}) o «Aplicar mapeo» en una tabla nueva (map{column, with_table, key, value, as, default}). Solo tablas con bloque propio en el script (no de conexión, cápsula, big data ni consulta directa). Si la sentencia falla, 400 y el script no se toca. Devuelve {table_id, name, rows, columns, version, warnings}. POST /api/v1/apps/{appId}/prepare/{tableId}/derive.",
    inputShape: {
      ...appId, tableId: id("Id de la tabla original."),
      mode: z.enum(["duplicate", "reference"]).optional().describe("duplicate (por defecto reference)."),
      name: z.string().optional().describe("Nombre de la tabla nueva (opcional)."),
      steps: z.array(z.record(z.string(), z.unknown())).optional().describe("Pasos {type, params, enabled?} que se escriben en la tabla nueva."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/prepare/${E(a.tableId)}/derive`, pick(a, ["mode", "name", "steps"]))),
  },
  {
    name: "rename_prepare_table",
    title: "Cambiar el nombre de una tabla (Preparar datos)",
    description: "REESCRIBE EL SCRIPT: cambia el nombre de la tabla en su bloque CREATE TABLE, en las sentencias que la leen (FROM, JOIN, UNION, calificadores tabla.campo) y en su archivo read_file('lib://DataFiles/<tabla>.csv'); actualiza el registro de la tabla y el Modelado de datos (relaciones, asociaciones, posiciones, tablas de enlace). Guarda una versión del script. 400 si el nombre ya existe o la tabla no tiene bloque propio. Devuelve {table_id, name, changed, version}. POST /api/v1/apps/{appId}/prepare/{tableId}/rename.",
    inputShape: { ...appId, tableId: id("Id de la tabla."), name: z.string().min(1).describe("Nombre nuevo.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/prepare/${E(a.tableId)}/rename`, { name: a.name })),
  },
  {
    name: "delete_prepare_table",
    title: "Eliminar una tabla (Preparar datos)",
    description: "ACCION DESTRUCTIVA: quita el bloque de la tabla del script (queda en el historial de versiones), respalda sus datos en backups/tablas-retiradas/{appId}/ y la retira del modelo (relaciones del Modelado incluidas). 409 si otras tablas la leen (FROM, JOIN, anexar, mapeo o su archivo): el mensaje dice cuáles. Devuelve {deleted, backup, version}. DELETE /api/v1/apps/{appId}/prepare/{tableId}.",
    inputShape: { ...appId, tableId: id("Id de la tabla.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/prepare/${E(a.tableId)}`)),
  },

  /* ============================ Elementos maestros ============================ */
  {
    name: "list_master_items",
    title: "Elementos maestros",
    description: "Dimensiones y medidas maestras (incluye las dimensiones jerarquicas: resolved.hierarchy=true y resolved.levels; ver list_hierarchies / save_hierarchy). kind opcional dimension|measure. GET /api/v1/apps/{appId}/master-items.",
    inputShape: { ...appId, kind: z.enum(["dimension", "measure"]).optional() },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/master-items${a.kind ? `?kind=${E(a.kind)}` : ""}`)),
  },
  {
    name: "save_master_item",
    title: "Crear/editar elemento maestro",
    description: "Sin itemId crea; con itemId actualiza. {kind: dimension|measure, name, expression, description?, format?}. La expresion va en SQL (lenguaje por defecto; la sintaxis anterior con [corchetes] tambien se acepta). Campos sin comillas (cedula) o entre comillas dobles si tienen espacios/tildes (\"ESTADO CONTRATO\"); no distingue mayusculas ni tildes y elige la tabla que contiene todos los campos. Medida: SUM(ventas), COUNT(cedula), COUNT(*), COUNT(DISTINCT cedula), AVG/MIN/MAX, condiciones con FILTER: COUNT(*) FILTER (WHERE \"ESTADO CONTRATO\" = 'Inactivo'), SUM(valor) FILTER (WHERE sucursal IN ('CALI','NEIVA')), compuestas: ROUND(100.0 * COUNT(*) FILTER (WHERE …) / COUNT(cedula), 2); todos los campos en una misma tabla; /0 da 0. Dimension: un campo (sucursal) o CALCULADA por fila: CASE WHEN \"EDAD EN AÑOS\" >= 40 THEN 'Mayor de 40' ELSE 'Menor de 40' END, CLASS(antiguedad, 12), YEAR(fecha), empresa || ' - ' || cargo; funciones CASE, COALESCE, CAST(x AS INTEGER|DOUBLE|VARCHAR|DATE), ROUND, FLOOR, CEIL, ABS, UPPER, LOWER, TRIM, LENGTH, SUBSTRING, LEFT, RIGHT, REPLACE, YEAR, MONTH, DAY, EXTRACT, IN, BETWEEN, LIKE 'AB%', IS [NOT] NULL, ||. El 'name' de una calculada es el campo por el que se agrupa (no puede coincidir con un campo existente). 'format' (presentacion, no cambia la definicion ni crea version): {type: number|integer|percent|currency|unit|date|text, decimals 0-4, scale: K|M|B|auto, prefix, suffix (p. ej. ' kg', ' L', ' °C'), currency: COP|USD|EUR, date: 'dd/mm/aaaa'|'d mmm aaaa'|'mmm aaaa'|'aaaa-mm'|'aaaa', case: upper|lower|title, thousands:false}; null = automatico. Con itemId y solo 'format' cambia unicamente el formato. En create_sheet usa el elemento con {source:'master', masterId}. POST|PUT /api/v1/apps/{appId}/master-items.",
    inputShape: {
      ...appId, itemId: z.string().optional().describe("Id para actualizar."),
      kind: z.enum(["dimension", "measure"]).optional(), name: z.string().optional(), expression: z.string().optional(), description: z.string().optional(),
      levels: z.array(z.string()).optional().describe("Solo dimension JERARQUICA (drill-down): campos en orden de desglose; en ese caso no se usa 'expression'. Ver save_hierarchy."),
      format: z.record(z.string(), z.any()).nullable().optional().describe("Formato de presentacion (moneda, millones, kg, %, fecha…); null = automatico."),
    },
    handler: async (a) => {
      const body = pick(a, ["kind", "name", "expression", "description", "levels", "format"]);
      return toToolText(a.itemId ? await put(`${A(a.appId)}/master-items/${E(a.itemId)}`, body) : await post(`${A(a.appId)}/master-items`, body));
    },
  },
  {
    name: "delete_master_item",
    title: "Borrar elemento maestro",
    description: "ACCION DESTRUCTIVA. DELETE /api/v1/apps/{appId}/master-items/{itemId}.",
    inputShape: { ...appId, itemId: id("Id del elemento.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/master-items/${E(a.itemId)}`)),
  },
  /* ---- Dimensiones jerarquicas (drill-down) ---- */
  {
    name: "list_hierarchies",
    title: "Dimensiones jerarquicas (listar)",
    description:
      "Lista las dimensiones maestras JERARQUICAS (drill-down: lista ordenada de campos, p. ej. Pais > Departamento > Ciudad). Son las mismas que se ven en Elementos maestros > Dimensiones (icono de jerarquia) y en la Capa de negocio > Jerarquias. " +
      "Devuelve [{id, name, description, levels:[{table, field, expr?}], version}]. Usa el id como masterId en create_sheet/add_object: {source:'master', masterId}. " +
      "GET /api/v1/apps/{appId}/master-items?kind=dimension (filtradas por resolved.hierarchy=true).",
    inputShape: appId,
    handler: async (a) => {
      const all = (await get(`${A(a.appId)}/master-items?kind=dimension`)) as any[];
      return toToolText(
        all
          .filter((m) => m?.resolved?.hierarchy === true)
          .map((m) => ({ id: m.id, name: m.name, description: m.description, levels: m.resolved.levels, version: m.version, format: m.format ?? null })),
      );
    },
  },
  {
    name: "save_hierarchy",
    title: "Dimension jerarquica (crear/editar)",
    description:
      "Sin itemId crea; con itemId actualiza (reemplaza nombre, descripcion y niveles). levels = lista ORDENADA de campos, de lo general a lo especifico, minimo 2 y sin repetir: ['PAIS','DEPARTAMENTO','CIUDAD'] (nombre de campo, 'Tabla.Campo' o {table, field}; tambien vale el nombre de una dimension calculada maestra). " +
      "En un grafico (barras, lineas, tarta, tabla, combinado...) se muestra el primer nivel; al seleccionar un valor baja al siguiente nivel y la ruta de navegacion permite subir. " +
      "Se guarda como elemento maestro kind=dimension con resolved={hierarchy:true, table, field (primer nivel), levels:[{table, field}]}; la Capa de negocio la lista en logical-model.hierarchies. " +
      "POST|PUT /api/v1/apps/{appId}/master-items con {kind:'dimension', name, description?, levels}.",
    inputShape: {
      ...appId, itemId: z.string().optional().describe("Id de la jerarquia para actualizarla."),
      name: z.string().min(1).describe("Nombre (unico entre las jerarquias de la app)."),
      description: z.string().optional(),
      levels: z.array(z.string().min(1)).min(2).describe("Campos en orden de desglose, de lo general a lo especifico."),
    },
    handler: async (a) => {
      const body = { kind: "dimension", ...pick(a, ["name", "description", "levels"]) };
      return toToolText(a.itemId ? await put(`${A(a.appId)}/master-items/${E(a.itemId)}`, body) : await post(`${A(a.appId)}/master-items`, body));
    },
  },
  {
    name: "delete_hierarchy",
    title: "Dimension jerarquica (borrar)",
    description:
      "ACCION DESTRUCTIVA: elimina la dimension jerarquica; los graficos que la usaban quedan sin esa dimension. DELETE /api/v1/apps/{appId}/master-items/{itemId} (mismo almacen que la Capa de negocio).",
    inputShape: { ...appId, itemId: id("Id de la dimension jerarquica.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/master-items/${E(a.itemId)}`)),
  },
  /* ============================ Variables de la app ============================ */
  {
    name: "list_variables",
    title: "Variables de la app",
    description: "Lista las variables de la app (valor inicial que leen y escriben los objetos Entrada variable, Deslizador, Boton y Texto; en textos y formulas de medidas se usan como $(nombre)). Devuelve [{id, name, value, description, updated_at}]. GET /api/v1/apps/{appId}/variables.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/variables`)),
  },
  {
    name: "save_variable",
    title: "Crear/editar variable",
    description: "Sin variableId crea la variable {name, value?, description?}: el nombre admite letras, numeros y guion bajo (max. 40, no empieza por numero) y es unico en la app. Con variableId cambia {value?, description?}. Devuelve la variable. POST|PUT /api/v1/apps/{appId}/variables[/{variableId}].",
    inputShape: {
      ...appId, variableId: z.string().optional().describe("Id para actualizar."),
      name: z.string().optional().describe("Nombre (solo al crear)."), value: z.string().optional().describe("Valor (max. 1000 caracteres)."), description: z.string().optional(),
    },
    handler: async (a) => {
      const body = pick(a, a.variableId ? ["value", "description"] : ["name", "value", "description"]);
      return toToolText(a.variableId ? await put(`${A(a.appId)}/variables/${E(a.variableId)}`, body) : await post(`${A(a.appId)}/variables`, body));
    },
  },
  {
    name: "delete_variable",
    title: "Borrar variable",
    description: "ACCION DESTRUCTIVA. Elimina la variable; los objetos que la usan quedan sin valor. DELETE /api/v1/apps/{appId}/variables/{variableId}.",
    inputShape: { ...appId, variableId: id("Id de la variable.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/variables/${E(a.variableId)}`)),
  },
  {
    name: "parse_expression",
    title: "Validar expresion fx",
    description: "Valida una expresion SQL (o de la sintaxis anterior) contra los campos de la app. Medida: SUM(ventas) o compuesta (100.0 * COUNT(*) FILTER (WHERE x IS NULL) / COUNT(cedula), COUNT(DISTINCT cedula), SUM(CASE WHEN … END)): devuelve {table, field, agg, value (total con todos los datos), language:'sql', native (traduccion interna)} y, si es compuesta, {composite:true, formula, parts, fields}. Dimension: campo o calculada (CASE WHEN, CLASS, YEAR, ||…): devuelve {table, field, expr, calculated:true, distinct, sample}. Los errores dicen el campo que no existe y sugieren el parecido. POST /api/v1/apps/{appId}/expressions/parse.",
    inputShape: { ...appId, expression: id("Expresion."), kind: z.enum(["dimension", "measure"]).optional().describe("default measure"), name: z.string().optional().describe("Nombre de la dimension calculada.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/expressions/parse`, { kind: String(a.kind ?? "measure"), expression: String(a.expression), ...(a.name ? { name: String(a.name) } : {}) })),
  },
  {
    name: "translate_expression",
    title: "Traducir expresion SQL ⇄ sintaxis anterior",
    description: "Convierte una medida/dimension entre SQL y la sintaxis anterior estilo Qlik (Sum([x]), If(…), &). to='sql' (default) devuelve SQL legible con los nombres reales de los campos (p. ej. Sum(If([ESTADO CONTRATO]='Inactivo',1,0)) → COUNT(*) FILTER (WHERE \"ESTADO CONTRATO\" = 'Inactivo')); to='native' devuelve el formato interno que evalua el motor. El resultado numerico es el mismo. Devuelve {expression, to, from}. POST /api/v1/apps/{appId}/expressions/translate.",
    inputShape: { ...appId, expression: id("Expresion a convertir."), to: z.enum(["sql", "native"]).optional().describe("default sql") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/expressions/translate`, { expression: String(a.expression), to: String(a.to ?? "sql") })),
  },
  {
    name: "suggest_expression",
    title: "Ayuda de IA para una medida o dimension",
    description: "Describe en espanol lo que necesitas (maximo 500 caracteres, p. ej. «porcentaje de inactivos sobre el total de conductores») y la IA (Bedrock) escribe la expresion SQL con los campos reales de la app; se valida en el motor y, si falla, se corrige una vez. Solo ve el catalogo de campos (nombre, tabla, tipo y algunos valores de texto), no filas. Requiere ai:use. Devuelve {ok, expression, explanation, table, value? (medida: total con todos los datos), sample? (dimension), attempts} o {ok:false, message}. No guarda nada: usa save_master_item para guardarla. POST /api/v1/apps/{appId}/expressions/assist con {kind, prompt, current?}.",
    inputShape: {
      ...appId, prompt: z.string().min(1).max(500).describe("Que necesitas, en lenguaje natural (max. 500)."),
      kind: z.enum(["measure", "dimension"]).optional().describe("default measure"), current: z.string().optional().describe("Expresion actual de la que partir."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/expressions/assist`, { kind: String(a.kind ?? "measure"), prompt: String(a.prompt), ...(a.current ? { current: String(a.current) } : {}) })),
  },
  {
    name: "convert_script",
    title: "Convertir script de carga SQL ⇄ sintaxis anterior",
    description: "Convierte un script de carga (sin guardarlo) a SQL (to='sql', default) o a la sintaxis anterior estilo Qlik (to='qlik'). Sin 'text' convierte el script actual de la app. El script SQL tiene por tabla: CREATE TABLE nombre AS SELECT [DISTINCT] col, CAST(col AS INTEGER) AS col2, CASE WHEN … END AS col3 FROM ( consulta de la conexion ) AS origen | read_file('lib://conexion/archivo') WHERE condicion; antes de las tablas de una conexion USE CONNECTION 'nombre'; secciones con -- #pestaña Nombre; una columna comentada con -- no se carga. Con 'text' puedes convertir solo el codigo de UNA pestaña (como hace el boton «Convertir a SQL» del editor): LIB CONNECT TO, LOAD con SELECT previo, RESIDENT, NoConcatenate, LET, $(variable) y DROP TABLE se convierten lo mas fiel posible y lo que no tiene equivalente queda con un comentario '-- REVISAR:'. Devuelve {text, language}. Para aplicarlo usa set_script y luego run_script. POST /api/v1/apps/{appId}/script/convert con {text?, to}.",
    inputShape: { ...appId, text: z.string().optional().describe("Script a convertir (default: el actual)."), to: z.enum(["sql", "qlik"]).optional().describe("default sql") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/script/convert`, { to: String(a.to ?? "sql"), ...(a.text ? { text: String(a.text) } : {}) })),
  },
  {
    name: "certify_master_item",
    title: "Certificar metrica (elemento maestro)",
    description: "Marca (certified=true, default) o desmarca (false) un elemento maestro como METRICA CERTIFICADA: la definicion oficial de la empresa, con quien y cuando la certifico y una nota opcional. Se distingue con ✓ en la UI, la IA la usa tal cual y solo quien tiene apps:publish puede modificarla o borrarla. Requiere apps:publish. Devuelve el elemento con {certified, certified_by, certified_at, certified_note, version}. POST /api/v1/apps/{appId}/master-items/{itemId}/certify con {certified, note?}.",
    inputShape: { ...appId, itemId: id("Id del elemento maestro."), certified: z.boolean().optional().describe("true = certificar (default), false = quitar la certificacion."), note: z.string().optional().describe("Nota: que valida esta definicion.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/master-items/${E(a.itemId)}/certify`, { certified: a.certified !== false, ...(a.note ? { note: String(a.note) } : {}) })),
  },
  {
    name: "list_master_item_versions",
    title: "Historial de un elemento maestro",
    description: "Versiones de la definicion de un elemento maestro (la mas reciente primero): [{version, name, expression, description, message, author_name, created_at, is_current}]. Cada cambio de nombre/expresion/descripcion crea una version. GET /api/v1/apps/{appId}/master-items/{itemId}/versions.",
    inputShape: { ...appId, itemId: id("Id del elemento maestro.") },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/master-items/${E(a.itemId)}/versions`)),
  },
  {
    name: "restore_master_item_version",
    title: "Restaurar version de un elemento maestro",
    description: "Restaura una version anterior de la definicion: se valida de nuevo y queda como una version NUEVA (el historial no se reescribe). Si el elemento esta certificado requiere apps:publish. Devuelve el elemento actualizado. POST /api/v1/apps/{appId}/master-items/{itemId}/versions/{version}/restore.",
    inputShape: { ...appId, itemId: id("Id del elemento maestro."), version: z.number().int().min(1).describe("Version a restaurar.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/master-items/${E(a.itemId)}/versions/${E(a.version)}/restore`)),
  },

  /* ===================== Preguntale a tus datos / De archivo a tablero ===================== */
  {
    name: "ask_data",
    title: "Preguntale a tus datos",
    description: "Responde una pregunta en espanol sobre los datos de una app ('% de inactivos por sucursal', 'top 5 sucursales por cantidad de servicios', 'cuantos conductores hay en 2025', 'evolucion de ventas por periodo'). Interprete determinista (sin IA): reconoce metricas certificadas y maestras, campos (nombre, nombre visible y sinonimos de las Notas para agente), valores como filtros, agregaciones (cuantos, total, promedio, maximo, minimo, distintos, %), agrupacion ('por', 'segun', 'evolucion') y top N. Devuelve {ok, answer (frase), chart kpi|bar|line, result {value | labels, values, groups, total}, how {measure {label, expression, source, certified}, dimension, filters, order, top, table, rows, steps[]}, query (QuerySpec exacto), sheetObject (objeto para create_sheet)} o {ok:false, message, suggestions}. POST /api/v1/apps/{appId}/ask con {question}.",
    inputShape: { ...appId, question: id("Pregunta en lenguaje natural (max 400).") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/ask`, { question: String(a.question) })),
  },
  {
    name: "ask_suggestions",
    title: "Preguntas sugeridas",
    description: "Preguntas de ejemplo construidas con el modelo real de la app (metricas certificadas, categorias, medidas, tiempo) y verificadas con el interprete de ask_data. GET /api/v1/apps/{appId}/ask/suggestions.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/ask/suggestions`)),
  },
  {
    name: "auto_dashboard",
    title: "De archivo a tablero (tablero automatico)",
    description: "Genera y guarda una hoja a partir de los datos de una tabla: KPIs (metricas certificadas, registros, distintos del identificador, totales/promedios), barras por la mejor categoria, torta, evolucion en el tiempo, tabla de detalle y panel de filtros, en la rejilla de 24x12. Flujo 'archivo a tablero': create_app -> upload_table -> auto_dashboard. Devuelve 201 {sheet, summary {table, rows, columns, dimensions, measures, time, id, objects}, questions (sugeridas)}. POST /api/v1/apps/{appId}/auto-dashboard con {table?, title?}.",
    inputShape: { ...appId, table: z.string().optional().describe("Tabla base (default: la de mas filas)."), title: z.string().optional().describe("Titulo de la hoja.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/auto-dashboard`, pick(a, ["table", "title"]))),
  },

  /* ===================== Agentes de IA propios ===================== */
  {
    name: "agent_catalog",
    title: "Catalogo de agentes",
    description: "Plantillas de agente (analyst, sentinel, narrator, strategist, modeler, custom), herramientas de solo lectura (preguntar, que_cambio, registros, simular, salud, medidas, conocimiento) con su formato, estilos (concise|executive|detailed) y el motor (Bedrock interno). GET /api/v1/agents/catalog.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/agents/catalog")),
  },
  {
    name: "list_agents",
    title: "Agentes",
    description: "Agentes visibles: los propios (borrador o publicados) y los publicados de otros cuya app puedes ver. [{id, name, description, template, app_id, app_name, tools, knowledge, memory, max_steps, style, guard_pii, starters, status draft|published, uses, last_used_at, editable}]. Requiere agents:use. GET /api/v1/agents.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/agents")),
  },
  {
    name: "get_agent",
    title: "Ver agente",
    description: "Un agente con su configuracion completa (incluye layout de nodos del estudio). GET /api/v1/agents/{id}.",
    inputShape: { agentId: id("Id del agente.") },
    handler: async (a) => toToolText(await get(`/api/v1/agents/${E(a.agentId)}`)),
  },
  {
    name: "save_agent",
    title: "Crear/editar agente",
    description: "Sin agentId crea (template analyst|sentinel|narrator|strategist|modeler|custom; nace en borrador con las herramientas de la plantilla); con agentId actualiza solo lo enviado. Campos: name, description, icon, color, instructions (max 4000), app_id (la app que consulta), tools [ids de agent_catalog], knowledge (usar la base de conocimiento de quien conversa), memory 0-20 turnos, max_steps 1-8, style concise|executive|detailed, guard_pii (oculta correos/telefonos/documentos), starters [preguntas sugeridas], status draft|published (publicado = lo usa quien vea su app). Requiere agents:build; solo el dueño o un admin edita. POST /api/v1/agents | PUT /api/v1/agents/{id}.",
    inputShape: {
      agentId: z.string().optional(), template: z.string().optional(), name: z.string().optional(), description: z.string().optional(),
      icon: z.string().optional(), color: z.string().optional(), instructions: z.string().optional(), app_id: z.string().optional(),
      tools: z.array(z.string()).optional(), knowledge: z.boolean().optional(), memory: z.number().int().min(0).max(20).optional(),
      max_steps: z.number().int().min(1).max(8).optional(), style: z.enum(["concise", "executive", "detailed"]).optional(),
      guard_pii: z.boolean().optional(), starters: z.array(z.string()).optional(), status: z.enum(["draft", "published"]).optional(),
    },
    handler: async (a) => {
      const body = pick(a, ["template", "name", "description", "icon", "color", "instructions", "app_id", "tools", "knowledge", "memory", "max_steps", "style", "guard_pii", "starters", "status"]);
      return toToolText(a.agentId ? await put(`/api/v1/agents/${E(a.agentId)}`, body) : await post("/api/v1/agents", body));
    },
  },
  {
    name: "delete_agent",
    title: "Borrar agente",
    description: "ACCION DESTRUCTIVA. Borra el agente y todas sus conversaciones. Solo el dueño o un admin. Requiere agents:build. DELETE /api/v1/agents/{id}.",
    inputShape: { agentId: id("Id del agente.") },
    handler: async (a) => toToolText(await del(`/api/v1/agents/${E(a.agentId)}`)),
  },
  {
    name: "agent_chat",
    title: "Conversar con un agente",
    description: "Envia un mensaje al agente. Razona, usa sus herramientas de solo lectura sobre su app (con los permisos de quien llama) y, si tiene conocimiento activo, cita la base personal como [K1]. Con conversation_id continua la misma conversacion (memoria). Devuelve {ok, answer, steps:[{tool, label, input, ok, result, ms}], knowledge:[{id,title,kind}], conversation_id, duration_ms} o {ok:false, error}. Requiere agents:use. POST /api/v1/agents/{id}/chat con {message, conversation_id?}.",
    inputShape: { agentId: id("Id del agente."), message: id("Mensaje (max 2000)."), conversation_id: z.string().optional() },
    handler: async (a) => toToolText(await post(`/api/v1/agents/${E(a.agentId)}/chat`, { message: String(a.message), ...(a.conversation_id ? { conversation_id: String(a.conversation_id) } : {}) })),
  },
  {
    name: "list_agent_conversations",
    title: "Conversaciones con un agente",
    description: "Conversaciones propias con el agente (sin conversationId) o una completa con sus mensajes y la traza de herramientas (con conversationId). GET /api/v1/agents/{id}/conversations[/{cid}].",
    inputShape: { agentId: id("Id del agente."), conversationId: z.string().optional() },
    handler: async (a) => toToolText(await get(`/api/v1/agents/${E(a.agentId)}/conversations${a.conversationId ? `/${E(a.conversationId)}` : ""}`)),
  },

  /* ===================== Base de conocimiento personal ===================== */
  {
    name: "knowledge_settings",
    title: "Base de conocimiento: ajustes",
    description: "Sin argumentos lee; con enabled/sources/retention_days los cambia. La base esta APAGADA por defecto y es personal: solo guarda cuando quien la usa la activa. sources: {ask, ai, insight, report, agent, sheet, master, notebook, note: bool}; retention_days 0 (siempre) a 3650. Devuelve {enabled, sources, retention_days, enabled_at, source_catalog, stats {docs, entities, edges, by_kind, last_at}}. Requiere knowledge:use. GET|PUT /api/v1/knowledge/settings.",
    inputShape: { enabled: z.boolean().optional(), sources: z.record(z.string(), z.boolean()).optional(), retention_days: z.number().int().min(0).max(3650).optional() },
    handler: async (a) => {
      const body = pick(a, ["enabled", "sources", "retention_days"]);
      return toToolText(Object.keys(body).length ? await put("/api/v1/knowledge/settings", body) : await get("/api/v1/knowledge/settings"));
    },
  },
  {
    name: "knowledge_search",
    title: "Buscar en la base de conocimiento",
    description: "Busqueda por relevancia (BM25 con normalizacion del español y refuerzo por entidad) en lo que la persona pregunto, analizo, informo o converso. Devuelve {query, total, results:[{id, kind, app_id, app_name, title, text, snippet, score, entities, created_at}], entities:[{key,label,type,docs}]}. GET /api/v1/knowledge/search?q=&app_id=&kind=&limit=.",
    inputShape: { q: id("Que buscar (max 300)."), app_id: z.string().optional(), kind: z.string().optional(), limit: z.number().int().min(1).max(100).optional() },
    handler: async (a) => {
      const qs = [`q=${E(a.q)}`, a.app_id ? `app_id=${E(a.app_id)}` : "", a.kind ? `kind=${E(a.kind)}` : "", `limit=${a.limit ?? 20}`].filter(Boolean).join("&");
      return toToolText(await get(`/api/v1/knowledge/search?${qs}`));
    },
  },
  {
    name: "knowledge_docs",
    title: "Documentos de la base de conocimiento",
    description: "Documentos recientes (sin docId) o uno (con docId). kind: ask|ai|insight|report|agent|sheet|master|notebook|note. GET /api/v1/knowledge/docs[?kind=&app_id=&limit=&offset=] | /docs/{id}.",
    inputShape: { docId: z.string().optional(), kind: z.string().optional(), app_id: z.string().optional(), limit: z.number().int().min(1).max(200).optional() },
    handler: async (a) => {
      if (a.docId) return toToolText(await get(`/api/v1/knowledge/docs/${E(a.docId)}`));
      const qs = [a.kind ? `kind=${E(a.kind)}` : "", a.app_id ? `app_id=${E(a.app_id)}` : "", `limit=${a.limit ?? 50}`].filter(Boolean).join("&");
      return toToolText(await get(`/api/v1/knowledge/docs?${qs}`));
    },
  },
  {
    name: "knowledge_graph",
    title: "Grafo de conocimiento",
    description: "Red de entidades (app, measure, dimension, field, value, agent, concept) con su peso (documentos) y aristas (aparecieron juntas, con peso). Con entity devuelve el detalle de una entidad: documentos y vecinos. Con docs=true añade los documentos como nodos. GET /api/v1/knowledge/graph?app_id=&kind=&limit=&docs= | /entities/{key}.",
    inputShape: { entity: z.string().optional().describe("Clave de entidad (p. ej. v:andina)."), app_id: z.string().optional(), kind: z.string().optional(),
      limit: z.number().int().min(10).max(600).optional(), docs: z.boolean().optional() },
    handler: async (a) => {
      if (a.entity) return toToolText(await get(`/api/v1/knowledge/entities/${E(a.entity)}`));
      const qs = [a.app_id ? `app_id=${E(a.app_id)}` : "", a.kind ? `kind=${E(a.kind)}` : "", `limit=${a.limit ?? 200}`, `docs=${a.docs === true}`].filter(Boolean).join("&");
      return toToolText(await get(`/api/v1/knowledge/graph?${qs}`));
    },
  },
  {
    name: "knowledge_add_note",
    title: "Nota en la base de conocimiento",
    description: "Guarda una nota manual (acuerdos, contexto del negocio) que la busqueda y los agentes usaran. 409 si la base esta apagada. POST /api/v1/knowledge/notes con {title, text, app_id?, entities?: [{label, type}]}.",
    inputShape: { title: id("Titulo."), text: z.string().optional(), app_id: z.string().optional(),
      entities: z.array(z.object({ label: z.string(), type: z.string().optional() })).optional() },
    handler: async (a) => toToolText(await post("/api/v1/knowledge/notes", pick(a, ["title", "text", "app_id", "entities"]))),
  },
  {
    name: "knowledge_delete",
    title: "Borrar de la base de conocimiento",
    description: "ACCION DESTRUCTIVA. Con docId borra un documento; con all=true vacia toda la base de quien llama (documentos, entidades y aristas). DELETE /api/v1/knowledge/docs[/{id}].",
    inputShape: { docId: z.string().optional(), all: z.boolean().optional() },
    handler: async (a) => {
      if (a.docId) return toToolText(await del(`/api/v1/knowledge/docs/${E(a.docId)}`));
      if (a.all === true) return toToolText(await del("/api/v1/knowledge/docs"));
      throw new Error("Indica docId o all=true.");
    },
  },

  /* ===================== Informes: historia de datos ===================== */
  {
    name: "data_story",
    title: "Historia de datos (informe por diapositivas)",
    description: "Arma la misma 'Historia de datos' de Informes → Historia y presentacion: una secuencia de diapositivas con conclusion en el titular, datos del grafico, viñetas, '¿Como leerlo?' y notas del presentador. Usa las medidas maestras (la principal se elige por significado: ventas/ingresos primero) y el motor de consultas. Diapositivas: cover, kpis (max 4, con variacion ultimo vs anterior periodo), trend (line), pareto (cuantos explican el 80 %), mix (doughnut), perf (tasa por dimension), risk (tasa de riesgo), findings (resumen + recomendaciones; con useAI redacta el resumen con Bedrock), annex (tabla). Solo lectura: no guarda nada. El PDF y el modo presentacion se generan en el navegador (vista Informes). Devuelve {appName, title, period, measure, summarySource ia|reglas, slides:[{id, type, kicker, title, sub, chart? {kind, labels, series, ref?, cum?, highlight?}, items?, bullets?, how?, notes, cards?, recs?, head?, rows?}], measures:[{id,name}], dims, facts}. Usa GET /api/v1/apps/{appId}, GET /fields, GET /master-items, POST /expressions/parse, POST /query y (useAI) POST /api/v1/ai/analizar.",
    inputShape: {
      ...appId,
      title: z.string().optional().describe("Titulo de la portada (default: '<medida>: lo que dicen los datos')."),
      mainMeasureId: z.string().optional().describe("Id de la medida maestra principal (default: automatica)."),
      mainDim: z.string().optional().describe("Campo de la dimension principal (default: automatica)."),
      useAI: z.boolean().optional().describe("Resumen redactado por la IA (default false: resumen por reglas)."),
    },
    handler: async (a) => toToolText(await buildStory(String(a.appId), {
      title: a.title ? String(a.title) : undefined, mainMeasureId: a.mainMeasureId ? String(a.mainMeasureId) : undefined,
      mainDim: a.mainDim ? String(a.mainDim) : undefined, useAI: a.useAI === true,
    })),
  },

  /* ===================== Automatizar: carga programada, alertas, salud ===================== */
  {
    name: "get_schedule",
    title: "Carga programada (leer)",
    description: "Programacion de la carga de una app y su historial reciente: {schedule: {frequency, interval_minutes, time_of_day, weekday, notify, enabled, description, next_run_at, last_run_at, last_status ok|warn|fail, last_message, owner_name} | null, runs: [...]}. GET /api/v1/apps/{appId}/schedule.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/schedule`)),
  },
  {
    name: "set_schedule",
    title: "Programar la carga de datos",
    description: "Crea o reemplaza la carga programada (una por app). Corre el mismo 'Cargar datos' del editor con los permisos de quien la guarda. frequency: interval (interval_minutes 5-10080) | hourly | daily (time_of_day HH:MM) | weekly (weekday 1=lunes..7 y time_of_day). notify: fail (default) | always | never: avisos en la campana del dueno. Requiere data:import. PUT /api/v1/apps/{appId}/schedule.",
    inputShape: {
      ...appId,
      frequency: z.enum(["interval", "hourly", "daily", "weekly"]),
      interval_minutes: z.number().int().optional(), time_of_day: z.string().optional().describe("HH:MM 24 h."),
      weekday: z.number().int().min(1).max(7).optional(), notify: z.enum(["fail", "always", "never"]).optional(), enabled: z.boolean().optional(),
    },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/schedule`, pick(a, ["frequency", "interval_minutes", "time_of_day", "weekday", "notify", "enabled"]))),
  },
  {
    name: "delete_schedule",
    title: "Quitar la carga programada",
    description: "ACCION DESTRUCTIVA: elimina la programacion (los datos no se tocan). DELETE /api/v1/apps/{appId}/schedule.",
    inputShape: appId,
    handler: async (a) => toToolText(await del(`${A(a.appId)}/schedule`)),
  },
  {
    name: "run_reload_now",
    title: "Ejecutar la carga ahora",
    description: "Recarga los datos ahora (como 'Ejecutar ahora'): queda en el historial, actualiza la salud y revisa las alertas 'al recargar'. Devuelve {ok, status ok|warn|fail, message, log, tables, alerts_checked}. POST /api/v1/apps/{appId}/schedule/run.",
    inputShape: appId,
    handler: async (a) => toToolText(await post(`${A(a.appId)}/schedule/run`)),
  },
  {
    name: "list_reload_runs",
    title: "Historial de cargas",
    description: "Cargas recientes (manuales, programadas y 'ejecutar ahora'): [{trigger manual|schedule|now, status, message, duration_ms, started_at, user_name}]. GET /api/v1/apps/{appId}/reload-runs?limit=.",
    inputShape: { ...appId, limit: z.number().int().min(1).max(60).optional() },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/reload-runs?limit=${E(a.limit ?? 20)}`)),
  },
  {
    name: "list_alerts",
    title: "Alertas de una app",
    description: "Alertas de datos: [{id, name, expression | master_id, op, threshold, condition, selections, check_mode reload|interval, interval_minutes, enabled, state ok|triggered|error|unknown, last_value, last_message, last_checked_at, last_triggered_at, owner_name}]. GET /api/v1/apps/{appId}/alerts.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/alerts`)),
  },
  {
    name: "save_alert",
    title: "Crear/editar alerta",
    description: "Sin alertId crea; con alertId actualiza (solo su dueno o quien publica). La medida es una fx simple o compuesta (expression, p. ej. \"Count([FECHA RETIRO]) / Count([CEDULA]) * 100\") o una medida maestra (master_id). op: > >= < <= = != o change (cambio en % respecto a la revision anterior; threshold en %). selections {campo:[valores]} filtra. check_mode: reload (al recargar, default) | interval (cada interval_minutes >= 5). Se valida en el motor y se revisa al guardar; al dispararse o resolverse avisa en la campana de su dueno. POST|PUT /api/v1/apps/{appId}/alerts[/{alertId}].",
    inputShape: {
      ...appId, alertId: z.string().optional(), name: id("Nombre de la alerta."),
      expression: z.string().optional(), master_id: z.string().optional(),
      op: z.enum([">", ">=", "<", "<=", "=", "!=", "change"]), threshold: z.number(),
      selections: z.record(z.string(), z.array(z.any())).optional(),
      check_mode: z.enum(["reload", "interval"]).optional(), interval_minutes: z.number().int().optional(), enabled: z.boolean().optional(),
      action_id: z.string().optional().describe("Lista de accion a ejecutar (y enviar a su webhook) cuando la alerta se dispare."),
    },
    handler: async (a) => {
      const body = pick(a, ["name", "expression", "master_id", "op", "threshold", "selections", "check_mode", "interval_minutes", "enabled", "action_id"]);
      return toToolText(a.alertId ? await put(`${A(a.appId)}/alerts/${E(a.alertId)}`, body) : await post(`${A(a.appId)}/alerts`, body));
    },
  },
  {
    name: "check_alert",
    title: "Revisar una alerta ahora",
    description: "Calcula la medida de la alerta y la compara con su condicion (avisa en la campana si cambia de estado). Devuelve la alerta con state y last_value. POST /api/v1/apps/{appId}/alerts/{alertId}/check.",
    inputShape: { ...appId, alertId: id("Id de la alerta.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/alerts/${E(a.alertId)}/check`)),
  },
  {
    name: "delete_alert",
    title: "Borrar alerta",
    description: "ACCION DESTRUCTIVA: borra una alerta (solo su dueno o quien publica). DELETE /api/v1/apps/{appId}/alerts/{alertId}.",
    inputShape: { ...appId, alertId: id("Id de la alerta.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/alerts/${E(a.alertId)}`)),
  },
  {
    name: "get_data_health",
    title: "Salud de datos",
    description: "Revisa la calidad de los datos de una app: {score 0-100, status buena|regular|mala, tables [{table, rows, previous_rows, rows_change_pct, last_load, newest_date, duplicate_rows}], issues [{severity critical|warning|info, table, column, message, fix}], counts}. Detecta tablas vacias o que perdieron filas, columnas vacias o constantes, duplicados, numeros mezclados con texto, datos viejos y cargas programadas fallidas o atrasadas. GET /api/v1/apps/{appId}/health.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/health`)),
  },

  /* ===================== Que cambio y por que · registros · que pasaria si ===================== */
  {
    name: "explain_change",
    title: "Que cambio y por que",
    description: "Compara una medida (expression fx simple/compuesta o master_id) entre dos periodos de un campo de tiempo (automatico: el periodo mas fino; current/previous por defecto el ultimo y el anterior) y descompone el cambio por las dimensiones candidatas (o las de 'dimensions'). En medidas aditivas (Sum/Count) cada segmento trae share = % del cambio; en no aditivas (%, promedios) los segmentos se ordenan por cambio ponderado por su volumen (weight). Devuelve {measure, time_field, periods, current, previous, current_value, previous_value, delta, delta_pct, drivers:[{dimension, display, items:[{value, previous, current, delta, share|weight}]}], story (relato en espanol), trend? [{period, value}]}. Con drivers:false omite el desglose; con trend:true agrega la serie de los ultimos 12 periodos. POST /api/v1/apps/{appId}/insights/explain.",
    inputShape: {
      ...appId, expression: z.string().optional(), master_id: z.string().optional(), label: z.string().optional(),
      time_field: z.string().optional(), current: z.string().optional(), previous: z.string().optional(),
      selections: z.record(z.string(), z.array(z.any())).optional(), dimensions: z.array(z.string()).optional(), top: z.number().int().min(1).max(10).optional(),
      drivers: z.boolean().optional().describe("false = sin desglose por dimensiones (mas rapido)."),
      trend: z.boolean().optional().describe("true = agrega trend [{period, value}] con hasta 12 periodos hasta el actual."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/insights/explain`, pick(a, ["expression", "master_id", "label", "time_field", "current", "previous", "selections", "dimensions", "top", "drivers", "trend"]))),
  },
  {
    name: "find_rows",
    title: "Registros detras de una cifra",
    description: "Del dato a la accion: los registros concretos de una tabla que cumplen filtros (selections {campo:[valores]}) y una condicion por fila opcional (where, p. ej. \"[probabilidad_retiro] > 0.6 AND [horizonte_meses] <= 3\"), con columnas (fields), orden (sort, desc) y limit (max 10000). Si no se indica table, se elige la que tiene los campos usados. Devuelve {table, columns, rows, total, truncated, table_rows}. POST /api/v1/apps/{appId}/insights/rows (CSV: /insights/rows.csv).",
    inputShape: {
      ...appId, table: z.string().optional(), selections: z.record(z.string(), z.array(z.any())).optional(), where: z.string().optional(),
      fields: z.array(z.string()).optional(), sort: z.string().optional(), desc: z.boolean().optional(), limit: z.number().int().min(1).max(10000).optional(),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/insights/rows`, pick(a, ["table", "selections", "where", "fields", "sort", "desc", "limit"]))),
  },
  {
    name: "simulate_whatif",
    title: "Que pasaria si (simulacion)",
    description: "Aplica cambios hipoteticos a una COPIA de los datos y recalcula medidas antes/despues (no modifica nada). changes: [{field, op: set|multiply|add, value, share? (% de filas elegibles, 1-100, reparto determinista), selections? {campo:[valores]}, where? (condicion por fila)}]. Ej.: retener el 20% de los inactivos de GALAPA = {field:'ESTADO CONTRATO', op:'set', value:'Activo', share:20, selections:{'ESTADO CONTRATO':['Inactivo'], SUCURSAL:['GALAPA']}}. measures: [{expression | master_id, label?}]; dimension opcional para ver el efecto por segmento. Devuelve {changes (con rows_changed y texto), results:[{label, before, after, delta, delta_pct, by?}], story}. POST /api/v1/apps/{appId}/insights/whatif.",
    inputShape: {
      ...appId,
      measures: z.array(z.object({ expression: z.string().optional(), master_id: z.string().optional(), label: z.string().optional() })).min(1),
      changes: z.array(z.object({
        field: z.string(), op: z.enum(["set", "multiply", "add"]), value: z.union([z.string(), z.number()]),
        share: z.number().min(1).max(100).optional(), selections: z.record(z.string(), z.array(z.any())).optional(), where: z.string().optional(),
      })).min(1),
      dimension: z.string().optional(), selections: z.record(z.string(), z.array(z.any())).optional(),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/insights/whatif`, pick(a, ["measures", "changes", "dimension", "selections"]))),
  },

  /* ===================== Del dato a la accion: listas · agente de guardia ===================== */
  {
    name: "list_action_lists",
    title: "Listas de accion",
    description: "Listas guardadas de la app: [{id, name, table_name, selections, where_expr, fields, sort_field, has_webhook, webhook_url (enmascarada), last_count, last_run_at, last_status, last_message}]. GET /api/v1/apps/{appId}/actions.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/actions`)),
  },
  {
    name: "save_action_list",
    title: "Crear/editar lista de accion",
    description: "Sin actionId crea; con actionId actualiza. {name, table?, selections?, where?, fields?, sort?, desc?, webhook_url? (http/https: Teams, Power Automate, Zapier, n8n, un API propio; recibe JSON {source, app, list, reason, count, columns, rows, text}), description?}. Se valida contra los datos. Una alerta puede ejecutarla al dispararse (save_alert con action_id). Requiere charts:edit. POST|PUT /api/v1/apps/{appId}/actions[/{actionId}].",
    inputShape: {
      ...appId, actionId: z.string().optional(), name: id("Nombre de la lista."), description: z.string().optional(),
      table: z.string().optional(), selections: z.record(z.string(), z.array(z.any())).optional(), where: z.string().optional(),
      fields: z.array(z.string()).optional(), sort: z.string().optional(), desc: z.boolean().optional(), webhook_url: z.string().optional(),
    },
    handler: async (a) => {
      const body = pick(a, ["name", "description", "table", "selections", "where", "fields", "sort", "desc", "webhook_url"]);
      return toToolText(a.actionId ? await put(`${A(a.appId)}/actions/${E(a.actionId)}`, body) : await post(`${A(a.appId)}/actions`, body));
    },
  },
  {
    name: "run_action_list",
    title: "Ejecutar lista de accion",
    description: "Ejecuta la lista: cuenta los registros y devuelve una muestra; con send=true la envia tambien a su webhook (ENVIA DATOS FUERA de ZENTRA). Devuelve {count, sent, status ok|fail|no_webhook, message, columns, rows}. POST /api/v1/apps/{appId}/actions/{actionId}/run.",
    inputShape: { ...appId, actionId: id("Id de la lista."), send: z.boolean().optional() },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/actions/${E(a.actionId)}/run`, { send: a.send === true })),
  },
  {
    name: "delete_action_list",
    title: "Borrar lista de accion",
    description: "ACCION DESTRUCTIVA: borra la lista (las alertas que la usaban quedan sin lista). DELETE /api/v1/apps/{appId}/actions/{actionId}.",
    inputShape: { ...appId, actionId: id("Id de la lista.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/actions/${E(a.actionId)}`)),
  },
  {
    name: "get_watchdog",
    title: "Agente de guardia (leer)",
    description: "Configuracion y ultima revision del agente de guardia: {watchdog: {enabled, threshold_pct, measures (ids de maestras; vacio = certificadas, si no maestras, si no registros y totales), last_run_at, last_summary {measures, findings, headline, health_score}} | null}. GET /api/v1/apps/{appId}/watchdog.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/watchdog`)),
  },
  {
    name: "set_watchdog",
    title: "Activar/configurar agente de guardia",
    description: "Activa el agente de guardia: tras cada carga y al menos a diario compara el ultimo periodo con el anterior en las metricas vigiladas; si alguna cambia mas que threshold_pct (en metricas que son %, en puntos) o la salud de datos tiene problemas criticos, avisa en la campana del dueno con el relato del porque. Requiere charts:edit. PUT /api/v1/apps/{appId}/watchdog con {threshold_pct?, measures?, enabled?}.",
    inputShape: { ...appId, threshold_pct: z.number().positive().optional(), measures: z.array(z.string()).optional(), enabled: z.boolean().optional() },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/watchdog`, pick(a, ["threshold_pct", "measures", "enabled"]))),
  },
  {
    name: "run_watchdog",
    title: "Revisar ahora (agente de guardia)",
    description: "Ejecuta la revision del agente ahora y devuelve el resumen {measures:[{label, previous, current, previous_value, current_value, change, unit, flag, story}], findings, headline, health_score, health_critical}; si hay hallazgos avisa en la campana. POST /api/v1/apps/{appId}/watchdog/run.",
    inputShape: appId,
    handler: async (a) => toToolText(await post(`${A(a.appId)}/watchdog/run`)),
  },

  /* ======================= Automatizaciones (flujos por nodos) ======================= */
  {
    name: "list_flow_nodes",
    title: "Catalogo de nodos de automatizacion",
    description: "Catalogo para construir automatizaciones: {categories:[{id,label,color}], nodes:[{type, category, label, description, icon, input (false = disparador), outputs (puertos; logic.if: true/false), params:[{key,label,type (text|textarea|number|bool|select|app|table|field|measure|json|kv|credential:<kind>),default,required,options,show_if}]}], credentials:[{kind,label,help,fields:[{key,label,secret}]}], template_help}. Tipos (23): trigger.manual|schedule|webhook|reload|alert, data.reload|query|rows|ask|explain|health|whatif, ai.agent (role analyst|writer|classifier|hr|custom; consulta la app con herramientas), logic.if|filter|set|aggregate|wait, action.email|whatsapp|chat|http|notify. Plantillas {{ }}: $json, $items, $node[\"Nombre\"].json, $trigger, $now, $today; filtros number, percent, upper, lower, json, count, join, list:campo, table, default, round. GET /api/v1/flows/catalog.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/flows/catalog")),
  },
  {
    name: "list_flow_templates",
    title: "Plantillas de automatizacion",
    description: "Galeria de plantillas [{id, name, description, node_types, graph}]. El graph trae marcadores {{app}}, {{smtp}}, {{email}}, {{phone}}, {{whatsapp}}, {{webhook}}, {{measure}}, {{measure_label}} que hay que reemplazar (ids de app/credencial, correo, telefono, expresion fx) antes de save_flow. GET /api/v1/flows/templates.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/flows/templates")),
  },
  {
    name: "list_flows",
    title: "Listar automatizaciones",
    description: "Automatizaciones del usuario (el admin ve todas): [{id, name, description, enabled, trigger, node_types, nodes_count, last_run_at, last_status, next_run_at, owner_name}]. GET /api/v1/flows.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/flows")),
  },
  {
    name: "get_flow",
    title: "Leer automatizacion",
    description: "Automatizacion completa: {id, name, description, enabled, graph {nodes:[{id,type,name,x,y,params,disabled?}], edges:[{from,port,to}]}, problems (pendientes: sin disparador, parametros obligatorios vacios…), webhook_path, next_run_at, last_*}. GET /api/v1/flows/{id}.",
    inputShape: { flowId: id("Id de la automatizacion.") },
    handler: async (a) => toToolText(await get(`/api/v1/flows/${E(a.flowId)}`)),
  },
  {
    name: "save_flow",
    title: "Crear o actualizar automatizacion",
    description: "Crea (sin flowId; POST /api/v1/flows, 201) o reemplaza (con flowId; PUT /api/v1/flows/{id}) una automatizacion. graph = {nodes:[{id, type (ver list_flow_nodes), name (unico; lo usa $node[\"Nombre\"]), x, y, params, disabled?}], edges:[{from, port ('out' o 'true'/'false' en logic.if), to}]}. Cada nodo acepta params.on_error='continue' para seguir si falla. Un disparador no puede recibir conexiones. Devuelve la automatizacion con problems y webhook_path. Si estaba activa y quedan pendientes, se pausa. Requiere charts:edit.",
    inputShape: {
      flowId: z.string().optional().describe("Id para actualizar; omitir para crear."),
      name: z.string().optional().describe("Nombre (obligatorio al crear)."),
      description: z.string().optional(),
      graph: free("Grafo {nodes, edges}.").optional(),
    },
    handler: async (a) => {
      const body = pick(a, ["name", "description", "graph"]);
      return toToolText(a.flowId ? await put(`/api/v1/flows/${E(a.flowId)}`, body) : await post("/api/v1/flows", body));
    },
  },
  {
    name: "delete_flow",
    title: "Eliminar automatizacion",
    description: "ACCION DESTRUCTIVA: elimina la automatizacion y todo su historial de ejecuciones. 204. DELETE /api/v1/flows/{id}.",
    inputShape: { flowId: id("Id de la automatizacion.") },
    handler: async (a) => toToolText(await del(`/api/v1/flows/${E(a.flowId)}`)),
  },
  {
    name: "set_flow_enabled",
    title: "Activar / pausar automatizacion",
    description: "Activa (corre sola segun su disparador: programado, al recargar, alerta o webhook) o pausa. Falla con 400 si tiene pendientes. Devuelve la automatizacion con next_run_at. POST /api/v1/flows/{id}/enabled con {enabled}.",
    inputShape: { flowId: id("Id de la automatizacion."), enabled: z.boolean() },
    handler: async (a) => toToolText(await post(`/api/v1/flows/${E(a.flowId)}/enabled`, { enabled: a.enabled })),
  },
  {
    name: "run_flow",
    title: "Ejecutar automatizacion ahora",
    description: "Ejecuta la automatizacion ya (aunque este pausada) y espera el resultado: {run_id, status (ok|error), error, duration_ms, steps:[{node_id, name, type, status (ok|warning|error|skipped), ms, input_count, output_count {puerto:n}, output (muestra), error, note}], output (registros del ultimo nodo)}. ENVIA de verdad correos/WhatsApp/mensajes si el flujo los tiene. 'data' llega como $trigger. POST /api/v1/flows/{id}/run con {data?}.",
    inputShape: { flowId: id("Id de la automatizacion."), data: free("Datos de arranque ($trigger).").optional() },
    handler: async (a) => toToolText(await post(`/api/v1/flows/${E(a.flowId)}/run`, a.data ? { data: a.data } : {})),
  },
  {
    name: "list_flow_runs",
    title: "Historial de ejecuciones",
    description: "Ultimas ejecuciones: [{id, flow_id, trigger (manual|schedule|webhook|reload|alert), status, error, duration_ms, started_at}]. GET /api/v1/flows/{id}/runs?limit=.",
    inputShape: { flowId: id("Id de la automatizacion."), limit: z.number().int().positive().max(200).optional() },
    handler: async (a) => toToolText(await get(`/api/v1/flows/${E(a.flowId)}/runs${a.limit ? `?limit=${a.limit}` : ""}`)),
  },
  {
    name: "get_flow_run",
    title: "Detalle de una ejecucion",
    description: "Ejecucion con el detalle por nodo (steps con salida de muestra y errores). GET /api/v1/flows/{id}/runs/{runId}.",
    inputShape: { flowId: id("Id de la automatizacion."), runId: id("Id de la ejecucion.") },
    handler: async (a) => toToolText(await get(`/api/v1/flows/${E(a.flowId)}/runs/${E(a.runId)}`)),
  },
  {
    name: "rotate_flow_webhook",
    title: "Regenerar URL del webhook",
    description: "Genera una URL nueva para el disparador webhook; la anterior deja de funcionar (404). Devuelve la automatizacion con webhook_path. La URL publica (POST JSON o GET con parametros) es http://<host>/api/v1/hooks/flows/{token} y responde {ok, run_id, data}. POST /api/v1/flows/{id}/webhook/rotate.",
    inputShape: { flowId: id("Id de la automatizacion.") },
    handler: async (a) => toToolText(await post(`/api/v1/flows/${E(a.flowId)}/webhook/rotate`)),
  },
  {
    name: "list_flow_credentials",
    title: "Credenciales de automatizacion",
    description: "Credenciales propias (SMTP, WhatsApp Meta/Twilio, webhook de Teams/Slack, cabecera HTTP): [{id, kind, name, config}] con los secretos ocultos como '••••••'. GET /api/v1/flows/credentials.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/flows/credentials")),
  },
  {
    name: "save_flow_credential",
    title: "Crear o editar credencial",
    description: "Crea (sin credentialId; POST /api/v1/flows/credentials con {kind, name, config}) o edita (PUT /api/v1/flows/credentials/{id} con {name, config}). kind: smtp {host, port, security (starttls|ssl|none), user, password, from} | whatsapp_meta {phone_number_id, token, api_base?} | whatsapp_twilio {account_sid, auth_token, from} | webhook {url} | http {header, value}. Al editar, un secreto vacio o '••••••' conserva el guardado. Devuelve la credencial con secretos ocultos.",
    inputShape: {
      credentialId: z.string().optional().describe("Id para editar; omitir para crear."),
      kind: z.enum(["smtp", "whatsapp_meta", "whatsapp_twilio", "webhook", "http"]).optional().describe("Tipo (obligatorio al crear)."),
      name: id("Nombre visible."),
      config: free("Campos del tipo (ver list_flow_nodes -> credentials)."),
    },
    handler: async (a) => toToolText(a.credentialId
      ? await put(`/api/v1/flows/credentials/${E(a.credentialId)}`, pick(a, ["name", "config"]))
      : await post("/api/v1/flows/credentials", pick(a, ["kind", "name", "config"]))),
  },
  {
    name: "delete_flow_credential",
    title: "Borrar credencial",
    description: "ACCION DESTRUCTIVA: borra la credencial; los nodos que la usan dejan de enviar. 204. DELETE /api/v1/flows/credentials/{id}.",
    inputShape: { credentialId: id("Id de la credencial.") },
    handler: async (a) => toToolText(await del(`/api/v1/flows/credentials/${E(a.credentialId)}`)),
  },
  {
    name: "test_flow_credential",
    title: "Probar credencial",
    description: "SMTP: se conecta y se autentica de verdad; los demas tipos validan que esten completos. {ok, message}. POST /api/v1/flows/credentials/{id}/test.",
    inputShape: { credentialId: id("Id de la credencial.") },
    handler: async (a) => toToolText(await post(`/api/v1/flows/credentials/${E(a.credentialId)}/test`)),
  },

  /* ============================ Comentarios ============================ */
  {
    name: "list_comments",
    title: "Comentarios de una hoja / objeto",
    description: "Comentarios del equipo sobre los objetos de las hojas: [{id, sheet_id, object_id, point, selections, text, author_name, resolved, created_at}] (mas antiguos primero). Filtros opcionales sheetId y objectId. GET /api/v1/apps/{appId}/comments?sheetId=&objectId=.",
    inputShape: { ...appId, sheetId: z.string().optional().describe("Solo los de esta hoja."), objectId: z.string().optional().describe("Solo los de este objeto.") },
    handler: async (a) => {
      const q = new URLSearchParams();
      if (a.sheetId) q.set("sheetId", String(a.sheetId));
      if (a.objectId) q.set("objectId", String(a.objectId));
      return toToolText(await get(`${A(a.appId)}/comments${q.toString() ? `?${q}` : ""}`));
    },
  },
  {
    name: "add_comment",
    title: "Comentar un objeto de una hoja",
    description: "Agrega un comentario a un objeto (grafico, KPI, tabla…) de una hoja. 'point' ancla el comentario a un punto legible (p. ej. 'EMPRESA = Vigia') y 'selections' guarda la seleccion {campo:[valores]} para volver a ese punto desde la UI. Requiere dashboard:view. Devuelve 201 con el comentario. POST /api/v1/apps/{appId}/comments con {sheetId, objectId, text, point?, selections?}.",
    inputShape: {
      ...appId, sheetId: id("Id de la hoja."), objectId: id("Id del objeto de la hoja (get_sheet -> objects[].id)."), text: id("Texto del comentario (max 2000)."),
      point: z.string().optional().describe("Punto al que se refiere, legible."), selections: z.record(z.string(), z.array(z.any())).optional().describe("Seleccion {campo: [valores]} del punto."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/comments`, pick(a, ["sheetId", "objectId", "text", "point", "selections"]))),
  },
  {
    name: "resolve_comment",
    title: "Resolver / reabrir comentario",
    description: "Marca un comentario como resuelto (resolved=true, default) o lo reabre (false). PUT /api/v1/apps/{appId}/comments/{commentId} con {resolved}.",
    inputShape: { ...appId, commentId: id("Id del comentario."), resolved: z.boolean().optional() },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/comments/${E(a.commentId)}`, { resolved: a.resolved !== false })),
  },
  {
    name: "delete_comment",
    title: "Borrar comentario",
    description: "ACCION DESTRUCTIVA: borra un comentario. Solo su autor o quien tiene apps:publish. DELETE /api/v1/apps/{appId}/comments/{commentId}.",
    inputShape: { ...appId, commentId: id("Id del comentario.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/comments/${E(a.commentId)}`)),
  },

  /* ============================ Cuadernos de analisis ============================ */
  {
    name: "list_notebooks",
    title: "Listar cuadernos de analisis",
    description:
      "Cuadernos de analisis de la app (sin celdas): [{id, name, description, cell_count, kinds:{sql:n,...}, owner_id, owner_name, created_at, updated_at}], " +
      "del mas reciente al mas antiguo. GET /api/v1/apps/{appId}/notebooks.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/notebooks`)),
  },
  {
    name: "get_notebook",
    title: "Leer un cuaderno",
    description:
      "Cuaderno con sus celdas: {id, name, description, cells:[{id, kind: sql|profile|pareto|correlation|outliers|note, title, sql?, text?, params?, view?}], owner_id, ...}. " +
      "Los resultados no se guardan: ejecuta cada celda con run_notebook_cell. GET /api/v1/apps/{appId}/notebooks/{id}.",
    inputShape: { ...appId, notebookId: id("Id del cuaderno.") },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/notebooks/${E(a.notebookId)}`)),
  },
  {
    name: "notebook_schema",
    title: "Tablas y columnas para el cuaderno",
    description:
      "Tablas de la app con sus filas y columnas para escribir consultas: [{table, rows, columns:[{name, type: number|text|date, display?}]}]. " +
      "GET /api/v1/apps/{appId}/notebooks/schema.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/notebooks/schema`)),
  },
  {
    name: "save_notebook",
    title: "Crear o actualizar un cuaderno",
    description:
      "Sin notebookId crea el cuaderno (POST /api/v1/apps/{appId}/notebooks; sin cells arranca con una consulta de la tabla principal). " +
      "Con notebookId lo actualiza (PUT /api/v1/apps/{appId}/notebooks/{id}): solo cambia lo que envies; cells REEMPLAZA la lista completa. " +
      "Celda: {id?, kind: sql|profile|pareto|correlation|outliers|note, title?, sql? (kind sql), text? (kind note, markdown), " +
      "params? {table, field (profile/outliers), dimension+measure+where (pareto; en la UI magg: count|sum|avg|distinct + mfield), fields[] (correlation), k (outliers, 1.5 por defecto)}, view? {chart: auto|table|bar|line|pie|kpi|scatter}, " +
      "builder? (kind sql en modo visual: {table, dims[campo], metrics[{agg: count|sum|avg|min|max|median|distinct, field}], filters[{field, op: eq|ne|gt|gte|lt|lte|contains|starts|in|null|notnull, value}], order{by, dir: asc|desc}, limit, manual?}; " +
      "la UI regenera el SQL desde builder, asi que envia tambien el sql equivalente; manual:true = la celda se edita como SQL)}. " +
      "Maximo 80 celdas. Requiere charts:edit; actualizar solo su dueno o un administrador. Devuelve el cuaderno con celdas.",
    inputShape: {
      ...appId,
      notebookId: z.string().optional().describe("Id del cuaderno a actualizar; omitir para crear uno nuevo."),
      name: z.string().max(120).optional().describe("Nombre (hasta 120 caracteres)."),
      description: z.string().max(300).nullable().optional().describe("Descripcion; null la borra."),
      cells: z.array(z.record(z.string(), z.any())).max(80).optional().describe("Lista completa de celdas (reemplaza la actual)."),
    },
    handler: async (a) => {
      const body = pick(a, ["name", "description", "cells"]);
      return toToolText(a.notebookId
        ? await put(`${A(a.appId)}/notebooks/${E(a.notebookId)}`, body)
        : await post(`${A(a.appId)}/notebooks`, body));
    },
  },
  {
    name: "delete_notebook",
    title: "Borrar cuaderno",
    description: "ACCION DESTRUCTIVA: elimina el cuaderno y todas sus celdas. Solo su dueno o un administrador. DELETE /api/v1/apps/{appId}/notebooks/{id}.",
    inputShape: { ...appId, notebookId: id("Id del cuaderno.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/notebooks/${E(a.notebookId)}`)),
  },
  {
    name: "run_notebook_cell",
    title: "Ejecutar SQL o un analisis del cuaderno",
    description:
      "Ejecuta una celda en el motor (solo lectura, no guarda nada). POST /api/v1/apps/{appId}/notebooks/run {cell:{kind, sql, params}}. " +
      "kind=sql: SELECT [DISTINCT] ... FROM tabla [WHERE] [GROUP BY] [HAVING] [ORDER BY] [LIMIT n] sobre UNA tabla (sin JOIN ni WITH); " +
      "agregaciones SUM/AVG/COUNT/COUNT(DISTINCT)/MIN/MAX/MEDIAN/STDDEV/PERCENTILE(campo, p) con FILTER (WHERE ...), CASE, LIKE, IN, BETWEEN; " +
      "LIMIT 1000 por defecto, maximo 10000. Devuelve {columns, types, rows, row_count, total_rows, truncated, chart, summary, ms}. " +
      "kind=profile {table, field}: vacios, distintos, percentiles, asimetria, histograma o valores frecuentes. " +
      "kind=pareto {table, dimension, measure (SQL, p. ej. SUM(ventas)), where?}: % acumulado y clases A/B/C (A hasta 80 %, B hasta 95 %). " +
      "kind=correlation {table, fields?[]}: matriz de Pearson y parejas ordenadas por fuerza. " +
      "kind=outliers {table, field, k?}: atipicos de Tukey (IQR) con z-score y registros. " +
      "Alternativa: notebookId + cellId ejecuta una celda guardada.",
    inputShape: {
      ...appId,
      kind: z.enum(["sql", "profile", "pareto", "correlation", "outliers"]).optional().describe("Tipo de celda (sql por defecto)."),
      sql: z.string().max(20000).optional().describe("Consulta (kind sql)."),
      params: free("Parametros del analisis: table, field, dimension, measure, where, fields, k.").optional(),
      notebookId: z.string().optional().describe("Ejecutar una celda guardada de este cuaderno (con cellId)."),
      cellId: z.string().optional().describe("Id de la celda guardada a ejecutar."),
    },
    handler: async (a) => {
      let cell: Record<string, unknown> = { kind: a.kind ?? "sql", sql: a.sql, params: a.params };
      if (a.notebookId && a.cellId) {
        const nb = (await get(`${A(a.appId)}/notebooks/${E(a.notebookId)}`)) as { cells?: Array<Record<string, unknown>> };
        const c = nb?.cells?.find((x) => x.id === a.cellId);
        if (!c) throw new Error(`La celda ${String(a.cellId)} no existe en el cuaderno ${String(a.notebookId)}.`);
        cell = { kind: c.kind, sql: c.sql, params: c.params };
      }
      return toToolText(await post(`${A(a.appId)}/notebooks/run`, { cell }));
    },
  },

  /* ============================ Modelo logico ============================ */
  {
    name: "get_logical_model",
    title: "Modelo logico (leer)",
    description: "Documento del modelo logico (Business Logic): campos clasificados, grupos, paquetes, jerarquias, comportamientos, periodos de calendario. GET /api/v1/apps/{appId}/logical-model.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/logical-model`)),
  },
  {
    name: "set_logical_model",
    title: "Modelo logico (guardar documento)",
    description: "Reemplaza el documento completo del modelo logico. PUT /api/v1/apps/{appId}/logical-model.",
    inputShape: { ...appId, document: free("Documento del modelo logico.") },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/logical-model`, a.document)),
  },
  {
    name: "logical_model_action",
    title: "Modelo logico: reset/activar/desactivar",
    description: "POST /api/v1/apps/{appId}/logical-model/{reset|enable|disable}.",
    inputShape: { ...appId, action: z.enum(["reset", "enable", "disable"]) },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/logical-model/${a.action}`)),
  },
  {
    name: "logical_model_item",
    title: "Modelo logico: crear/editar/borrar elemento",
    description: "op=create|update|delete sobre groups|packages|hierarchies|behaviors|calendar-periods. update/delete requieren itemId. Las 'hierarchies' ({name, description?, levels:[campos en orden]}) son las dimensiones maestras jerarquicas (mismo almacen que save_hierarchy). POST|PUT|DELETE /api/v1/apps/{appId}/logical-model/{collection}[/{id}].",
    inputShape: { ...appId, collection: logicalCollections, op: z.enum(["create", "update", "delete"]), itemId: z.string().optional(), item: free("Cuerpo del elemento.").optional() },
    handler: async (a) => {
      const base = `${A(a.appId)}/logical-model/${a.collection}`;
      if (a.op === "create") return toToolText(await post(base, a.item ?? {}));
      if (!a.itemId) throw new Error("itemId es obligatorio para update/delete.");
      return toToolText(a.op === "update" ? await put(`${base}/${E(a.itemId)}`, a.item ?? {}) : await del(`${base}/${E(a.itemId)}`));
    },
  },

  /* ============================ Hojas ============================ */
  {
    name: "delete_sheet",
    title: "Borrar hoja",
    description: "ACCION DESTRUCTIVA: elimina una hoja. DELETE /api/v1/apps/{appId}/sheets/{sheetId}.",
    inputShape: { ...appId, sheetId: id("Id de la hoja.") },
    handler: async (a) => toToolText(await del(`${A(a.appId)}/sheets/${E(a.sheetId)}`)),
  },
  {
    name: "set_sheet_visibility",
    title: "Publicar / privatizar hoja",
    description:
      "visibility = privada (borrador) | publica (publicada). Un visualizador solo ve hojas publicadas de apps en produccion (ver set_app_stage). " +
      "Requiere el permiso apps:publish. PUT /api/v1/apps/{appId}/sheets/{sheetId}/visibility.",
    inputShape: { ...appId, sheetId: id("Id de la hoja."), visibility: id("privada|publica|comunidad") },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/sheets/${E(a.sheetId)}/visibility`, { visibility: String(a.visibility) })),
  },
  {
    name: "add_ml_chart",
    title: "Anadir grafico de ML a una hoja",
    description: "Anade un grafico de Machine Learning (ml-clustermap, ml-elbow, ml-silhouette, ml-segments, ml-roc, ml-confusion, ml-actualpred, ml-forecast…) a una hoja existente, ligado a una ejecucion guardada. Valida que el grafico aplique al resultado. Sin x/y lo coloca en el primer hueco libre. Si la hoja la creo associate_ml_run y no se pasa runId, usa su ejecucion.",
    inputShape: {
      ...appId, sheetId: id("Id de la hoja."), type: mlChartType,
      experimentId: z.string().optional(), runId: z.string().optional(), title: z.string().optional(),
      x: z.number().optional(), y: z.number().optional(), w: z.number().optional(), h: z.number().optional(),
      look: free("Presentacion: {legend, tooltip, mlPalette: datasense|sense}.").optional(),
    },
    handler: async (a) => {
      const sheets = (await get(`${A(a.appId)}/sheets`)) as Array<Record<string, any>>;
      const sheet = sheets.find((s) => s.id === a.sheetId);
      if (!sheet) throw new Error(`Hoja no encontrada: ${a.sheetId}`);
      let expId = a.experimentId as string | undefined, runId = a.runId as string | undefined;
      if (!runId && sheet.props?.ml?.ejecucionId) { expId = sheet.props.ml.experimentoId; runId = sheet.props.ml.ejecucionId; }
      if (!expId || !runId) throw new Error("Indica experimentId y runId (list_experiments / get_experiment).");
      const result = (await get(`/api/v1/ml/experiments/${E(expId)}/runs/${E(runId)}`)) as Record<string, any>;
      const type = String(a.type);
      if (!mlFits(type, result)) throw new Error(`El grafico ${type} no aplica a una ejecucion de ${result.algorithm}${result.task ? " (" + result.task + ")" : ""}.`);
      const [dw, dh] = ML_SIZES[type];
      const w = Number(a.w ?? dw), h = Number(a.h ?? dh);
      const objects = (sheet.objects || []) as Array<Record<string, any>>;
      const pos = a.x !== undefined && a.y !== undefined ? { x: Number(a.x), y: Number(a.y) } : freeSlot(objects, w, h);
      const obj = {
        id: `ml${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, type, ...pos, w, h,
        props: { title: a.title ?? ML_TITLES[type], dims: [], measures: [], ml: { experimentId: expId, runId }, ...(a.look ? { look: a.look } : {}) },
      };
      const saved = await put(`${A(a.appId)}/sheets/${E(a.sheetId)}`, {
        title: sheet.title, description: sheet.description, objects: [...objects, obj], props: { ...(sheet.props || {}), ...(pos.y + h > 18 ? { extend: true } : {}) },
      }) as Record<string, any>;
      return toToolText({ ok: true, added: obj, sheet: { id: saved.id, title: saved.title, objects: saved.objects?.length } });
    },
  },

  /* ============================ Experimentos de ML ============================ */
  {
    name: "list_experiments",
    title: "Experimentos de ML",
    description: "Lista experimentos con su fuente (source: app | capsule), app o capsula (capsule_id, capsule_name), tabla, n de ejecuciones y ultimo algoritmo. Los de capsulas solo aparecen si puedes ver la capsula. GET /api/v1/ml/experiments.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/ml/experiments")),
  },
  {
    name: "create_experiment",
    title: "Crear experimento de ML",
    description: "Crea un experimento sobre la tabla de una app {appId, table? (id o nombre)} o directamente sobre una capsula {capsuleId (id o nombre)}, sin cargarla en ninguna app. Mas {name, description?}. POST /api/v1/ml/experiments.",
    inputShape: {
      appId: z.string().optional().describe("Id de la app (fuente = tabla de la app)."),
      capsuleId: z.string().optional().describe("Id o nombre de la capsula (fuente = capsula)."),
      name: id("Nombre."), description: z.string().optional(), table: z.string().optional().describe("Id o nombre de la tabla (solo con appId)."),
    },
    handler: async (a) => {
      if (!a.appId && !a.capsuleId) throw new Error("Indica appId (tabla de una app) o capsuleId (capsula).");
      return toToolText(await post("/api/v1/ml/experiments", pick(a, ["appId", "capsuleId", "name", "description", "table"])));
    },
  },
  {
    name: "retrain_experiment",
    title: "Reentrenar experimento",
    description: "Repite la ultima ejecucion guardada (o runId) con los datos actuales de su app o capsula: mismo algoritmo y parametros. Devuelve la metrica nueva (metric_name, metric_value) y la anterior (previous_metric). POST /api/v1/ml/experiments/{id}/retrain.",
    inputShape: { experimentId: id("Id del experimento."), runId: z.string().optional(), label: z.string().optional() },
    handler: async (a) => toToolText(await post(`/api/v1/ml/experiments/${E(a.experimentId)}/retrain`, pick(a, ["runId", "label"]))),
  },
  {
    name: "get_experiment",
    title: "Detalle de experimento",
    description: "Experimento con tablas de la app, perfil del dataset (campos numericos/categoricos/fechas) y lista de ejecuciones (runList). GET /api/v1/ml/experiments/{id}.",
    inputShape: { experimentId: id("Id del experimento.") },
    handler: async (a) => toToolText(await get(`/api/v1/ml/experiments/${E(a.experimentId)}`)),
  },
  {
    name: "update_experiment",
    title: "Editar experimento",
    description: "{name?, description?, table?}. PUT /api/v1/ml/experiments/{id}.",
    inputShape: { experimentId: id("Id del experimento."), name: z.string().optional(), description: z.string().optional(), table: z.string().optional() },
    handler: async (a) => toToolText(await put(`/api/v1/ml/experiments/${E(a.experimentId)}`, pick(a, ["name", "description", "table"]))),
  },
  {
    name: "delete_experiment",
    title: "Borrar experimento",
    description: "ACCION DESTRUCTIVA: elimina el experimento y sus ejecuciones. DELETE /api/v1/ml/experiments/{id}.",
    inputShape: { experimentId: id("Id del experimento.") },
    handler: async (a) => toToolText(await del(`/api/v1/ml/experiments/${E(a.experimentId)}`)),
  },
  {
    name: "train_model",
    title: "Entrenar modelo (ejecucion de ML)",
    description: "Entrena un algoritmo en el experimento y guarda la ejecucion (runId). {algorithm, params, label?, save?}. Ver list_ml_algorithms. Con params.input devuelve la prediccion de un caso sin guardar. POST /api/v1/ml/experiments/{id}/runs.",
    inputShape: {
      experimentId: id("Id del experimento."), algorithm: id("kmeans|hierarchical|dbscan|pca|correlation|anomaly|rules|linear|ridge|lasso|poly|tree|forest|gbm|knn|logistic|bayes|forecast|automl"),
      params: free("Parametros (features, target, task, k, horizon…)."), label: z.string().optional(), save: z.boolean().optional(),
    },
    handler: async (a) => toToolText(await post(`/api/v1/ml/experiments/${E(a.experimentId)}/runs`, pick(a, ["algorithm", "params", "label", "save"]))),
  },
  {
    name: "get_ml_run",
    title: "Resultado de una ejecucion",
    description: "Resultado completo de una ejecucion guardada (metricas, segmentos, coeficientes, lectura…). GET /api/v1/ml/experiments/{id}/runs/{runId}.",
    inputShape: { experimentId: id("Id del experimento."), runId: id("Id de la ejecucion.") },
    handler: async (a) => toToolText(await get(`/api/v1/ml/experiments/${E(a.experimentId)}/runs/${E(a.runId)}`)),
  },
  {
    name: "delete_ml_run",
    title: "Borrar ejecucion",
    description: "DELETE /api/v1/ml/experiments/{id}/runs/{runId}.",
    inputShape: { experimentId: id("Id del experimento."), runId: id("Id de la ejecucion.") },
    handler: async (a) => toToolText(await del(`/api/v1/ml/experiments/${E(a.experimentId)}/runs/${E(a.runId)}`)),
  },
  {
    name: "associate_ml_run",
    title: "Asociar a (ML -> tabla del modelo + hoja)",
    description: "Lleva una ejecucion a una app: crea la tabla ML_... con el resultado por registro (segmento, prediccion, probabilidad, atipico) enlazada por clave, y una hoja con graficos de ML (mapa de clusters, silueta, ROC…) y de datos; el analista IA puede explicarla. Re-asociar reemplaza tabla y hoja. {appId? (default la del experimento; OBLIGATORIO si la fuente es una capsula: la tabla incluye entonces las columnas de la capsula), sheetTitle?}. POST /api/v1/ml/experiments/{id}/runs/{runId}/associate.",
    inputShape: { experimentId: id("Id del experimento."), runId: id("Id de la ejecucion."), appId: z.string().optional(), sheetTitle: z.string().optional() },
    handler: async (a) => toToolText(await post(`/api/v1/ml/experiments/${E(a.experimentId)}/runs/${E(a.runId)}/associate`, pick(a, ["appId", "sheetTitle"]))),
  },
  {
    name: "ml_datasets",
    title: "Tablas de una app para ML",
    description: "Tablas con campos agrupados (numeric, categorical, dates). GET /api/v1/apps/{appId}/ml/datasets.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/ml/datasets`)),
  },

  /* ============================ Colecciones ============================ */
  {
    name: "list_collections",
    title: "Colecciones",
    description:
      "Lista las colecciones que el usuario puede ver: las publicas y sus propias privadas (el administrador ve todas). Una coleccion SOLO organiza apps: " +
      "no da acceso a ellas. Devuelve [{id, name, description, visibility (privada|publica), owner_id, owner_name, created_at, updated_at, items_count, " +
      "items: AppOut[]}] donde items son solo las apps de la coleccion que el usuario puede ver. GET /api/v1/collections.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/collections")),
  },
  {
    name: "create_collection",
    title: "Crear coleccion",
    description:
      "Crea una coleccion (agrupa apps para organizarlas, no da acceso). {name, description?, visibility? privada (default, solo su dueño) | publica (la ve todo el mundo)}. " +
      "Devuelve la coleccion con items vacio. POST /api/v1/collections.",
    inputShape: {
      name: id("Nombre."),
      description: z.string().optional(),
      visibility: z.enum(["privada", "publica"]).optional().describe("privada (default) | publica."),
    },
    handler: async (a) => toToolText(await post("/api/v1/collections", pick(a, ["name", "description", "visibility"]))),
  },
  {
    name: "get_collection",
    title: "Detalle de una coleccion",
    description:
      "Devuelve una coleccion con sus apps (items), filtradas a las que el usuario puede ver. 404 si es privada de otra persona. GET /api/v1/collections/{collectionId}.",
    inputShape: { collectionId: id("Id de la coleccion.") },
    handler: async (a) => toToolText(await get(`/api/v1/collections/${E(a.collectionId)}`)),
  },
  {
    name: "update_collection",
    title: "Editar coleccion",
    description:
      "Cambia nombre, descripcion o visibilidad (privada|publica) de una coleccion. Solo su dueño o un administrador. Devuelve la coleccion. " +
      "PUT /api/v1/collections/{collectionId}.",
    inputShape: {
      collectionId: id("Id de la coleccion."),
      name: z.string().optional(),
      description: z.string().optional(),
      visibility: z.enum(["privada", "publica"]).optional(),
    },
    handler: async (a) => toToolText(await put(`/api/v1/collections/${E(a.collectionId)}`, pick(a, ["name", "description", "visibility"]))),
  },
  {
    name: "add_app_to_collection",
    title: "Añadir una app a una coleccion",
    description:
      "Añade una app a una coleccion (solo organiza; no da acceso a la app). Debes poder ver la app y ser dueño de la coleccion (o administrador). " +
      "Devuelve la coleccion actualizada. POST /api/v1/collections/{collectionId}/items {app_id}.",
    inputShape: { collectionId: id("Id de la coleccion."), appId: id("Id de la app a añadir.") },
    handler: async (a) => toToolText(await post(`/api/v1/collections/${E(a.collectionId)}/items`, { app_id: a.appId })),
  },
  {
    name: "remove_app_from_collection",
    title: "Quitar una app de una coleccion",
    description:
      "Quita una app de una coleccion (la app no se borra). Solo el dueño de la coleccion o un administrador. Devuelve la coleccion actualizada. " +
      "DELETE /api/v1/collections/{collectionId}/items/{appId}.",
    inputShape: { collectionId: id("Id de la coleccion."), appId: id("Id de la app a quitar.") },
    handler: async (a) => toToolText(await del(`/api/v1/collections/${E(a.collectionId)}/items/${E(a.appId)}`)),
  },
  {
    name: "delete_collection",
    title: "Borrar coleccion",
    description:
      "ACCION DESTRUCTIVA: borra la coleccion (las apps que contiene no se tocan). Solo su dueño o un administrador. DELETE /api/v1/collections/{id}.",
    inputShape: { collectionId: id("Id de la coleccion.") },
    handler: async (a) => toToolText(await del(`/api/v1/collections/${E(a.collectionId)}`)),
  },

  /* ============================ Notificaciones ============================ */
  {
    name: "list_notifications",
    title: "Notificaciones de actividad",
    description:
      "La campana del usuario del MCP: SOLO lo que esa persona hizo (kind app | publish | sheet | table | master | connection | " +
      "collection | experiment | run) y lo que le concierne (alert | alert_ok | reload | reload_fail | health | insight | flow | " +
      "capsule | capsule_fail de los que es duena; share_space | share_connection | comment dirigidos a ella). Nunca la actividad " +
      "de otros usuarios, tampoco para el administrador. Ids 'evt:<id>'. Devuelve {items:[{id, kind, title, " +
      "detail, app_id, ref_id, extra, created_at, read, link}], unread, total}. GET /api/v1/notifications?limit=&unread=.",
    inputShape: {
      limit: z.number().int().min(1).max(200).optional().describe("Máximo de notificaciones (por defecto 50)."),
      unreadOnly: z.boolean().optional().describe("Solo las no leídas."),
    },
    handler: async (a) => {
      const qs = new URLSearchParams();
      if (a.limit !== undefined) qs.set("limit", String(a.limit));
      if (a.unreadOnly) qs.set("unread", "true");
      const q = qs.toString();
      return toToolText(await get(`/api/v1/notifications${q ? `?${q}` : ""}`));
    },
  },
  {
    name: "mark_notifications_read",
    title: "Marcar notificaciones como leídas",
    description:
      "Sin notificationId marca TODAS como leídas (POST /api/v1/notifications/read-all); con notificationId " +
      "(p. ej. 'evt:<id>') marca solo esa (POST /api/v1/notifications/{id}/read). Solo cambia el estado de lectura del usuario del MCP.",
    inputShape: { notificationId: z.string().optional().describe("Id de la notificación (kind:id). Omitir para todas.") },
    handler: async (a) =>
      toToolText(a.notificationId
        ? (await post(`/api/v1/notifications/${E(a.notificationId)}/read`)) ?? { ok: true }
        : await post("/api/v1/notifications/read-all")),
  },
  {
    name: "clear_notifications",
    title: "Vaciar el panel de notificaciones",
    description: "Oculta del panel del usuario del MCP todas sus notificaciones actuales (no afecta a otros usuarios); NO borra apps, hojas ni datos. POST /api/v1/notifications/clear.",
    inputShape: {},
    handler: async () => toToolText(await post("/api/v1/notifications/clear")),
  },

  /* ============================ Usuarios, roles, permisos y etapas ============================ */
  {
    name: "get_current_user",
    title: "Usuario con el que opera el MCP",
    description: "Usuario autenticado (rol y permisos efectivos). GET /api/v1/auth/me. Las credenciales salen de DATASENSE_USER / DATASENSE_PASSWORD.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/auth/me")),
  },
  {
    name: "get_security_catalog",
    title: "Catalogo de roles, permisos y etapas",
    description:
      "Roles (admin, editor, viewer y personalizados r-…, con custom/customized) con sus permisos detallados, el catálogo de permisos " +
      "({id, label, module, action ver|crear|editar|eliminar|publicar|ejecutar|exportar|administrar, risk bajo|medio|alto, description}), los módulos, " +
      "las equivalencias de los permisos antiguos (legacy: {id, anchor, covers}) y las etapas de una app (personal → desarrollo → produccion). GET /api/v1/auth/catalog.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/auth/catalog")),
  },
  {
    name: "list_users",
    title: "Usuarios",
    description: "Lista los usuarios con rol, estado y permisos efectivos (requiere users:manage). GET /api/v1/users.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/users")),
  },
  {
    name: "create_user",
    title: "Crear usuario",
    description:
      "{email, name?, password (8+), role: admin|editor|viewer|r-… (personalizado), active?, grant?: [permisos extra], deny?: [permisos quitados]}. " +
      "Dar un rol distinto de viewer o excepciones requiere roles:manage; solo un administrador asigna admin. Queda en la auditoria. " +
      "POST /api/v1/users. Permisos válidos: ver get_security_catalog.",
    inputShape: {
      email: id("Correo (único)."),
      name: z.string().optional().describe("Nombre visible."),
      password: z.string().min(8).describe("Contraseña inicial (mínimo 8 caracteres)."),
      role: z.string().min(1).describe("Rol base: admin | editor | viewer | id de un rol personalizado (r-…)."),
      active: z.boolean().optional(),
      grant: z.array(z.string()).optional().describe("Permisos extra sobre los del rol."),
      deny: z.array(z.string()).optional().describe("Permisos que se le quitan aunque su rol los tenga."),
    },
    handler: async (a) => toToolText(await post("/api/v1/users", pick(a, ["email", "name", "password", "role", "active", "grant", "deny"]))),
  },
  {
    name: "update_user",
    title: "Editar usuario",
    description:
      "Cambia nombre, correo, rol, estado o permisos individuales (solo lo enviado). Al cambiar acceso se cierran sus sesiones. " +
      "Nunca deja la plataforma sin un administrador activo. Cambiar rol o grant/deny (permisos detallados; los antiguos se expanden) requiere roles:manage; " +
      "solo un administrador asigna admin. Cada cambio queda en la auditoria. PUT /api/v1/users/{id}.",
    inputShape: {
      userId: id("Id del usuario."),
      email: z.string().optional(), name: z.string().optional(),
      role: z.string().optional().describe("admin | editor | viewer | r-…"), active: z.boolean().optional(),
      grant: z.array(z.string()).optional(), deny: z.array(z.string()).optional(),
    },
    handler: async (a) => toToolText(await put(`/api/v1/users/${E(a.userId)}`, pick(a, ["email", "name", "role", "active", "grant", "deny"]))),
  },
  {
    name: "reset_user_password",
    title: "Restablecer contrasena",
    description: "Fija una nueva contraseña (8+) y cierra las sesiones de ese usuario. PUT /api/v1/users/{id}/password.",
    inputShape: { userId: id("Id del usuario."), password: z.string().min(8).describe("Nueva contraseña.") },
    handler: async (a) => toToolText(await put(`/api/v1/users/${E(a.userId)}/password`, { password: a.password })),
  },
  {
    name: "delete_user",
    title: "Eliminar usuario",
    description:
      "ACCION DESTRUCTIVA: elimina al usuario; sus aplicaciones pasan a quien ejecuta la acción. No permite borrar la propia cuenta " +
      "ni al último administrador. DELETE /api/v1/users/{id}.",
    inputShape: { userId: id("Id del usuario.") },
    handler: async (a) => toToolText(await del(`/api/v1/users/${E(a.userId)}`)),
  },
  {
    name: "set_app_stage",
    title: "Etapa de una aplicacion",
    description:
      "COMPATIBILIDAD: la etapa de una app se DERIVA de su espacio (sin espacio = personal, espacio compartido = desarrollo, espacio gestionado = produccion). " +
      "stage=personal saca la app de su espacio compartido (solo su dueño); stage=desarrollo la mueve al espacio compartido por defecto «Desarrollo»; " +
      "stage=produccion responde 400: para eso usa publish_app (copia en un espacio gestionado). Una app ya publicada (espacio gestionado) no cambia de etapa. " +
      "Opcionalmente cambia el dueño con ownerId (solo admin). Para elegir otro espacio usa move_app_to_space. " +
      "Un visualizador solo ve las hojas publicadas (set_sheet_visibility publica/privada). Devuelve AppOut. PUT /api/v1/apps/{appId}/stage.",
    inputShape: {
      ...appId,
      stage: z.enum(["personal", "desarrollo", "produccion"]).describe("Etapa de destino."),
      ownerId: z.string().optional().describe("Nuevo dueño (id de usuario). Solo administradores."),
    },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/stage`, a.ownerId ? { stage: a.stage, owner_id: a.ownerId } : { stage: a.stage })),
  },

  /* ============================ Grupos de usuarios ============================ */
  {
    name: "list_groups",
    title: "Grupos de usuarios",
    description:
      "Lista los grupos de usuarios (sirven para dar acceso a un espacio a varias personas a la vez). Requiere users:manage. " +
      "Devuelve [{id, name, description, created_at, updated_at, members_count, members:[{id, name, email}]}]. GET /api/v1/users/groups.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/users/groups")),
  },
  {
    name: "create_group",
    title: "Crear grupo",
    description:
      "Crea un grupo de usuarios (nombre unico). {name, description?, userIds? (ids de usuario)}. Requiere users:manage; queda en la auditoria. " +
      "Devuelve el grupo. POST /api/v1/users/groups {name, description, user_ids}.",
    inputShape: {
      name: id("Nombre del grupo (unico)."),
      description: z.string().optional(),
      userIds: z.array(z.string()).optional().describe("Ids de los usuarios miembros."),
    },
    handler: async (a) => toToolText(await post("/api/v1/users/groups", { name: a.name, description: a.description, user_ids: a.userIds })),
  },
  {
    name: "update_group",
    title: "Editar grupo",
    description:
      "Cambia el nombre o la descripcion de un grupo (los miembros se cambian con set_group_members). Requiere users:manage. Devuelve el grupo. " +
      "PUT /api/v1/users/groups/{groupId}.",
    inputShape: { groupId: id("Id del grupo."), name: z.string().optional(), description: z.string().optional() },
    handler: async (a) => toToolText(await put(`/api/v1/users/groups/${E(a.groupId)}`, pick(a, ["name", "description"]))),
  },
  {
    name: "delete_group",
    title: "Eliminar grupo",
    description:
      "ACCION DESTRUCTIVA: elimina el grupo y lo quita de los espacios donde tenia acceso (sus miembros pierden ese acceso). Requiere users:manage. " +
      "DELETE /api/v1/users/groups/{groupId}.",
    inputShape: { groupId: id("Id del grupo.") },
    handler: async (a) => toToolText(await del(`/api/v1/users/groups/${E(a.groupId)}`)),
  },
  {
    name: "set_group_members",
    title: "Miembros de un grupo",
    description:
      "REEMPLAZA los miembros de un grupo por la lista indicada (ids de usuario). Requiere users:manage. Devuelve el grupo con sus miembros. " +
      "PUT /api/v1/users/groups/{groupId}/members {user_ids}.",
    inputShape: { groupId: id("Id del grupo."), userIds: z.array(z.string()).describe("Ids de todos los usuarios que deben quedar en el grupo.") },
    handler: async (a) => toToolText(await put(`/api/v1/users/groups/${E(a.groupId)}/members`, { user_ids: a.userIds })),
  },

  /* ============================ Espacios ============================ */
  {
    name: "list_spaces",
    title: "Espacios",
    description:
      "Lista los espacios de los que el usuario es miembro (el administrador ve todos). Un espacio es 'shared' (compartido: desarrollo y colaboracion; roles manage, edit, view) " +
      "o 'managed' (gestionado: produccion y consumo; roles manage, publish, contribute, view, operate); el dueño tiene todos. Las apps sin espacio son personales. " +
      "Devuelve [{id, name, type, description, owner_id, owner_name, created_at, updated_at, my_roles, members_count, apps_count}]. GET /api/v1/spaces.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/spaces")),
  },
  {
    name: "create_space",
    title: "Crear espacio",
    description:
      "Crea un espacio y te hace su dueño. type=shared: cualquiera con apps:create. type=managed (produccion): el administrador o quien tenga el permiso de Publicacion (apps:publish). Nombre unico. " +
      "{name, type (shared|managed), description?}. Devuelve el espacio. POST /api/v1/spaces.",
    inputShape: {
      name: id("Nombre del espacio (unico)."),
      type: z.enum(["shared", "managed"]).describe("shared = desarrollo y colaboracion; managed = produccion y consumo."),
      description: z.string().optional(),
    },
    handler: async (a) => toToolText(await post("/api/v1/spaces", pick(a, ["name", "type", "description"]))),
  },
  {
    name: "get_space",
    title: "Detalle de un espacio",
    description:
      "Devuelve un espacio con tus roles (my_roles), members_count y apps_count. 404 si no eres miembro (salvo administrador). GET /api/v1/spaces/{spaceId}.",
    inputShape: { spaceId: id("Id del espacio.") },
    handler: async (a) => toToolText(await get(`/api/v1/spaces/${E(a.spaceId)}`)),
  },
  {
    name: "update_space",
    title: "Editar espacio",
    description:
      "Cambia el nombre o la descripcion de un espacio (el tipo no cambia). Requiere ser dueño, tener el rol manage o ser administrador. Devuelve el espacio. " +
      "PUT /api/v1/spaces/{spaceId}.",
    inputShape: { spaceId: id("Id del espacio."), name: z.string().optional(), description: z.string().optional() },
    handler: async (a) => toToolText(await put(`/api/v1/spaces/${E(a.spaceId)}`, pick(a, ["name", "description"]))),
  },
  {
    name: "delete_space",
    title: "Eliminar espacio",
    description:
      "ACCION DESTRUCTIVA: elimina un espacio. Solo si no tiene apps (409 si las tiene: muevelas o eliminalas antes). Requiere ser dueño, manage o administrador. " +
      "DELETE /api/v1/spaces/{spaceId}.",
    inputShape: { spaceId: id("Id del espacio.") },
    handler: async (a) => toToolText(await del(`/api/v1/spaces/${E(a.spaceId)}`)),
  },
  {
    name: "get_space_members",
    title: "Miembros de un espacio",
    description:
      "Lista quien tiene acceso a un espacio: el dueño primero (is_owner, roles ['owner']) y luego usuarios, grupos y 'all' (todos). " +
      "Devuelve [{principal_type (user|group|all), principal_id ('*' para todos), name, email, roles, is_owner, created_at}]. Cualquier miembro puede verlos. " +
      "GET /api/v1/spaces/{spaceId}/members.",
    inputShape: { spaceId: id("Id del espacio.") },
    handler: async (a) => toToolText(await get(`/api/v1/spaces/${E(a.spaceId)}/members`)),
  },
  {
    name: "set_space_members",
    title: "Cambiar los miembros de un espacio",
    description:
      "REEMPLAZA los miembros de un espacio. Cada miembro: {principal_type: user|group|all, principal_id (id de usuario o de grupo; '*' para all), roles:[…]}. " +
      "Roles en espacio shared: manage, edit, view. En espacio managed: manage, publish, contribute, view, operate. Los roles se suman (directo + grupos + todos). " +
      "'publish' por si solo no deja abrir las apps; 'operate' puede recargar datos. Requiere ser dueño, manage o administrador. Devuelve la lista de miembros. " +
      "PUT /api/v1/spaces/{spaceId}/members [{principal_type, principal_id, roles}].",
    inputShape: {
      spaceId: id("Id del espacio."),
      members: z.array(z.object({
        principal_type: z.enum(["user", "group", "all"]),
        principal_id: z.string().describe("Id del usuario o grupo; '*' para 'all'."),
        roles: z.array(z.string()).describe("Roles del miembro."),
      })).describe("Lista COMPLETA de miembros (reemplaza la actual)."),
    },
    handler: async (a) => toToolText(await put(`/api/v1/spaces/${E(a.spaceId)}/members`, a.members)),
  },
  {
    name: "move_app_to_space",
    title: "Mover una app a un espacio",
    description:
      "Mueve una app entre su espacio personal (spaceId omitido/null) y un espacio COMPARTIDO. Necesitas poder editar la app y el rol edit/manage en el destino " +
      "(devolverla a personal: ser su dueño). A un espacio gestionado no se mueve: usa publish_app. La etapa se actualiza sola. Devuelve AppOut. " +
      "PUT /api/v1/apps/{appId}/space {space_id|null}.",
    inputShape: { ...appId, spaceId: z.string().nullable().optional().describe("Id del espacio compartido de destino; null/omitido = espacio personal.") },
    handler: async (a) => toToolText(await put(`${A(a.appId)}/space`, { space_id: a.spaceId ?? null })),
  },
  {
    name: "publish_app",
    title: "Publicar una app en un espacio gestionado",
    description:
      "Publica una app personal o de un espacio compartido en un espacio GESTIONADO (necesitas poder editarla y el rol publish/manage/dueño en el destino, o ser admin). " +
      "mode=new (default): crea una COPIA PROFUNDA (datos, hojas -todas publicas-, script, modelo, elementos maestros…; no copia comentarios, alertas ni usos) con source_app_id = la original. " +
      "mode=replace: reemplaza el contenido de una copia existente CONSERVANDO su id (enlaces, embeds, comentarios y alertas siguen funcionando) y suma 1 a publish_version; " +
      "indica targetAppId si hay varias copias en el espacio. name solo aplica a mode=new. Devuelve la AppOut de la copia. " +
      "POST /api/v1/apps/{appId}/publish {space_id, mode, target_app_id?, name?}.",
    inputShape: {
      ...appId,
      spaceId: id("Id del espacio gestionado de destino."),
      mode: z.enum(["new", "replace"]).optional().describe("new (default) | replace."),
      targetAppId: z.string().optional().describe("Copia a reemplazar (mode=replace)."),
      name: z.string().optional().describe("Nombre de la copia nueva (mode=new)."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/publish`, { space_id: a.spaceId, mode: a.mode ?? "new", target_app_id: a.targetAppId, name: a.name })),
  },
  {
    name: "list_app_publications",
    title: "Publicaciones de una app",
    description:
      "Para una app original devuelve sus copias publicadas (con space_name, space_type, publish_version, published_at); para una copia devuelve su original. " +
      "Solo incluye lo que el usuario puede ver. Devuelve {source: AppOut|null, copies: AppOut[]}. GET /api/v1/apps/{appId}/publications.",
    inputShape: appId,
    handler: async (a) => toToolText(await get(`${A(a.appId)}/publications`)),
  },
  {
    name: "duplicate_app",
    title: "Duplicar una app",
    description:
      "Crea una copia profunda de una app que puedes ver en TU espacio personal (eres su dueño). Copia datos, hojas, script y modelo; no comentarios, alertas ni usos. " +
      "Requiere apps:create. {name? (default 'Copia de …')}. Devuelve AppOut. POST /api/v1/apps/{appId}/duplicate.",
    inputShape: { ...appId, name: z.string().optional().describe("Nombre de la copia.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/duplicate`, pick(a, ["name"]))),
  },

  /* ============================ Cápsulas ============================ */
  {
    name: "list_capsules",
    title: "Cápsulas de datos",
    description:
      "Lista las cápsulas que el usuario puede ver (propias, compartidas con él o abiertas a la organización). Una cápsula es una tabla ya " +
      "extraída y preparada, guardada en formato columnar comprimido (.pcap) para que cualquier app la cargue sin volver a la fuente. " +
      "Cada una trae {id, name, description, tags, owner_name, visibility (private|org), access (view|edit|manage), can_edit, can_manage, " +
      "source_kind (table|upload|connection), source_app_name, source_conn_id, source_conn_name, source_connector, source_table, current_version, rows, columns, size_bytes, raw_bytes, saving_pct, " +
      "schema:[{name, type, distinct, nulls, top, min, max}], certified, refreshed_at, last_status, used_by, shared_count, script}. GET /api/v1/capsules.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/capsules")),
  },
  {
    name: "get_capsule",
    title: "Detalle de una cápsula",
    description:
      "Detalle completo: metadatos, esquema con perfil de columnas, versiones [{version, rows, size_bytes, checksum, message, author_name, created_at}], " +
      "usages (tablas de apps que se alimentan de ella), experiments (experimentos de ML que entrenan sobre ella: {id, name, runs, last_algorithm}) " +
      "y audience (quién puede verla: owner, shared_with con su acceso, org, org_count, admins, people). " +
      "GET /api/v1/capsules/{capsuleId}.",
    inputShape: { capsuleId: id("Id de la cápsula.") },
    handler: async (a) => toToolText(await get(`/api/v1/capsules/${E(a.capsuleId)}`)),
  },
  {
    name: "create_capsule",
    title: "Crear una cápsula desde una tabla de una app",
    description:
      "Encapsula una tabla de una app tal como se ve en la app (renombres, columnas ocultas y tipos de la preparación de datos) y publica la v1. " +
      "{name (único, 2-80 caracteres), appId, table (nombre o id), description?, tags?, color? (#rrggbb), visibility? (private | org)}. " +
      "Requiere capsules:create y poder ver la app. Luego úsala en otras apps con load_capsule_into_app. POST /api/v1/capsules.",
    inputShape: {
      name: id("Nombre de la cápsula."), appId: id("App de origen."), table: id("Tabla de origen (nombre o id)."),
      description: z.string().optional().describe("Qué contiene y para qué sirve."),
      tags: z.array(z.string()).optional().describe("Etiquetas (máx. 8)."),
      color: z.string().optional().describe("Color de la tarjeta, #rrggbb."),
      visibility: z.enum(["private", "org"]).optional().describe("private (por defecto) u org (toda la organización)."),
    },
    handler: async (a) => toToolText(await post("/api/v1/capsules", { app_id: a.appId, ...pick(a, ["name", "table", "description", "tags", "color", "visibility"]) })),
  },
  {
    name: "create_capsule_from_file",
    title: "Crear una cápsula desde un archivo",
    description: "Crea una cápsula a partir de un archivo local CSV o Excel (máx. 50 MB). {filePath, name? (por defecto el nombre del archivo), description?, tags? (coma), visibility?}. POST multipart /api/v1/capsules/upload.",
    inputShape: {
      filePath: id("Ruta absoluta del archivo en el equipo donde corre el MCP."),
      name: z.string().optional().describe("Nombre de la cápsula."), description: z.string().optional().describe("Descripción."),
      tags: z.string().optional().describe("Etiquetas separadas por coma."), visibility: z.enum(["private", "org"]).optional().describe("Visibilidad."),
    },
    handler: async (a) => {
      const path = String(a.filePath);
      const form = new FormData();
      form.append("file", new Blob([await readFile(path)]), basename(path));
      for (const k of ["name", "description", "tags", "visibility"]) if (a[k] !== undefined) form.append(k, String(a[k]));
      return toToolText(await postForm("/api/v1/capsules/upload", form));
    },
  },
  {
    name: "create_capsule_from_connection",
    title: "Crear una cápsula desde una conexión",
    description:
      "Encapsula datos extraídos directamente de una conexión (Athena, PostgreSQL/MySQL/MariaDB/SQL Server/Oracle/Redshift, S3, archivo web, API REST), " +
      "sin pasar por una app, y publica la v1. Se guardan la conexión y los parámetros para que refresh_capsule vuelva a extraer. " +
      "{connectionId (list_connections / list_all_connections), params: {table | query | key, database? (Athena), mode? (all | partial), limit? (con partial), transform?}, " +
      "name? (único, 2-80 caracteres; por defecto la tabla o el archivo), description?, tags?, color? (#rrggbb), visibility? (private | org)}. " +
      "Usa table+database para Athena, table (esquema.tabla) o query para SQL, key para S3; webfile y rest no piden params. Explora antes con browse_connection y valida con preview_connection. " +
      "Maximo 200.000 filas por extraccion (DATASENSE_CONN_MAX_ROWS): con mode=all se cuentan antes y una tabla mas grande devuelve error 400 legible sin descargar; filtra un periodo con query o usa mode=partial. " +
      "Requiere capsules:create y poder usar conexiones. Los errores de la fuente (credenciales AWS, SQL) vuelven como error 400 legible. POST /api/v1/capsules/from-connection.",
    inputShape: {
      connectionId: id("Id de la conexión."),
      params: z.record(z.string(), z.any()).optional().describe("Parámetros de extracción: {table|query|key, database?, mode?, limit?, transform?}."),
      name: z.string().optional().describe("Nombre de la cápsula."),
      description: z.string().optional().describe("Qué contiene y para qué sirve."),
      tags: z.array(z.string()).optional().describe("Etiquetas (máx. 8)."),
      color: z.string().optional().describe("Color de la tarjeta, #rrggbb."),
      visibility: z.enum(["private", "org"]).optional().describe("private (por defecto) u org."),
    },
    handler: async (a) => toToolText(await post("/api/v1/capsules/from-connection", {
      connection_id: a.connectionId, params: a.params ?? {}, ...pick(a, ["name", "description", "tags", "color", "visibility"]),
    })),
  },
  {
    name: "refresh_capsule",
    title: "Actualizar una cápsula (versión nueva)",
    description:
      "Publica una versión nueva con los datos actuales de su origen. Si la cápsula viene de una conexión (source_kind=connection), vuelve a extraer de la " +
      "conexión con los mismos parámetros guardados (usa el acceso del dueño de la cápsula; si la conexión se borró, falla). Si viene de una app: " +
      "{reloadSource? (recarga antes la app de origen desde sus conexiones; requiere poder recargarla; se ignora con conexiones), propagate? (por defecto true: lleva los datos nuevos a todas las tablas de apps que la usan), message?}. Requiere " +
      "acceso de edición. Devuelve el detalle con refreshed_version y propagated. Dispara las automatizaciones «Al actualizarse una cápsula». POST /api/v1/capsules/{capsuleId}/refresh.",
    inputShape: {
      capsuleId: id("Id de la cápsula."), reloadSource: z.boolean().optional().describe("Recargar antes la app de origen."),
      propagate: z.boolean().optional().describe("Actualizar las apps que la usan (por defecto true)."), message: z.string().optional().describe("Nota de la versión."),
    },
    handler: async (a) => toToolText(await post(`/api/v1/capsules/${E(a.capsuleId)}/refresh`, {
      ...(a.reloadSource !== undefined ? { reload_source: a.reloadSource } : {}),
      ...(a.propagate !== undefined ? { propagate: a.propagate } : {}),
      ...(a.message ? { message: a.message } : {}),
    })),
  },
  {
    name: "upload_capsule_version",
    title: "Nueva versión de una cápsula desde un archivo",
    description: "Reemplaza los datos de la cápsula con un archivo CSV/Excel local como versión nueva. {capsuleId, filePath, propagate? (true), message?}. POST multipart /api/v1/capsules/{capsuleId}/upload.",
    inputShape: {
      capsuleId: id("Id de la cápsula."), filePath: id("Ruta absoluta del archivo."),
      propagate: z.boolean().optional().describe("Actualizar las apps que la usan."), message: z.string().optional().describe("Nota de la versión."),
    },
    handler: async (a) => {
      const path = String(a.filePath);
      const form = new FormData();
      form.append("file", new Blob([await readFile(path)]), basename(path));
      if (a.propagate !== undefined) form.append("propagate", String(a.propagate));
      if (a.message) form.append("message", String(a.message));
      return toToolText(await postForm(`/api/v1/capsules/${E(a.capsuleId)}/upload`, form));
    },
  },
  {
    name: "preview_capsule",
    title: "Vista previa de los datos de una cápsula",
    description: "Primeras filas de la cápsula (o de una versión): {columns, rows, shown, total, version}. {capsuleId, version? (0 = actual), limit? (1-500, 50)}. GET /api/v1/capsules/{capsuleId}/preview.",
    inputShape: {
      capsuleId: id("Id de la cápsula."), version: z.number().int().min(0).optional().describe("Versión (0 = la actual)."),
      limit: z.number().int().min(1).max(500).optional().describe("Filas (máx. 500)."),
    },
    handler: async (a) => toToolText(await get(`/api/v1/capsules/${E(a.capsuleId)}/preview?version=${a.version ?? 0}&limit=${a.limit ?? 50}`)),
  },
  {
    name: "query_capsule",
    title: "Analizar una cápsula (filtrar, agrupar y calcular)",
    description:
      "Analiza la cápsula sin cargarla en una app. Con group_by y/o measures devuelve un registro por grupo (más '% del total' si la primera medida es count o sum); sin ellos devuelve filas (fields, sort). " +
      "measures: 'sum:VENTAS, avg:MARGEN, count' o [{op, field, as?}] con op count|sum|avg|min|max|distinct. filters: {CAMPO: [valores]}. conditions: [{field, op (= != > >= < <= contains), value}]. " +
      "Devuelve {capsule, version, mode (rows|groups|totals), columns, rows, rows_matched, rows_total, total?, truncated}. Solo requiere ver la cápsula. POST /api/v1/capsules/{capsuleId}/query.",
    inputShape: {
      capsuleId: id("Id o nombre de la cápsula."),
      group_by: z.union([z.string(), z.array(z.string())]).optional().describe("Hasta 3 campos (coma o lista)."),
      measures: z.union([z.string(), z.array(z.record(z.string(), z.any()))]).optional().describe("'sum:VENTAS, count' o [{op, field, as?}]."),
      filters: z.record(z.string(), z.array(z.any())).optional().describe("{CAMPO: [valores]} (igualdad, sin distinguir mayúsculas)."),
      conditions: z.array(z.object({ field: z.string(), op: z.string(), value: z.any() })).optional(),
      fields: z.union([z.string(), z.array(z.string())]).optional().describe("Solo en modo filas: columnas a devolver."),
      sort: z.string().optional().describe("Columna de salida por la que ordenar (por defecto la primera medida)."),
      order: z.enum(["asc", "desc"]).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      version: z.number().int().min(0).optional().describe("Versión (0 = la actual)."),
    },
    handler: async (a) => toToolText(await post(`/api/v1/capsules/${E(a.capsuleId)}/query`,
      pick(a, ["group_by", "measures", "filters", "conditions", "fields", "sort", "order", "limit", "version"]))),
  },
  {
    name: "list_capsule_versions",
    title: "Historial de versiones de una cápsula",
    description: "Versiones conservadas (las 10 más recientes): [{version, rows, columns, size_bytes, raw_bytes, checksum (SHA-256), message, author_name, created_at}]. GET /api/v1/capsules/{capsuleId}/versions.",
    inputShape: { capsuleId: id("Id de la cápsula.") },
    handler: async (a) => toToolText(await get(`/api/v1/capsules/${E(a.capsuleId)}/versions`)),
  },
  {
    name: "restore_capsule_version",
    title: "Restaurar una versión de una cápsula",
    description: "Publica una versión NUEVA con los datos de la versión indicada (no borra nada). {capsuleId, version, propagate? (true)}. POST /api/v1/capsules/{capsuleId}/versions/{version}/restore.",
    inputShape: { capsuleId: id("Id de la cápsula."), version: z.number().int().min(1).describe("Versión a restaurar."), propagate: z.boolean().optional().describe("Actualizar las apps que la usan.") },
    handler: async (a) => toToolText(await post(`/api/v1/capsules/${E(a.capsuleId)}/versions/${E(a.version)}/restore`, pick(a, ["propagate"]))),
  },
  {
    name: "load_capsule_into_app",
    title: "Usar una cápsula en una app",
    description:
      "Crea (o reemplaza) en la app una tabla alimentada por la cápsula; cada recarga de la app trae su versión más reciente (en el script aparece " +
      "como LOAD * FROM [capsule://Nombre];). {appId, capsuleId, tableName? (por defecto el nombre de la cápsula)}. Requiere data:upload y poder " +
      "modificar la app. POST /api/v1/apps/{appId}/capsules/{capsuleId}/load.",
    inputShape: { ...appId, capsuleId: id("Id de la cápsula."), tableName: z.string().optional().describe("Nombre de la tabla en la app.") },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/capsules/${E(a.capsuleId)}/load`, a.tableName ? { table_name: a.tableName } : {})),
  },
  {
    name: "load_capsules_into_app",
    title: "Cargar varias capsulas en una app",
    description:
      "Carga una o varias capsulas en la app de una vez (es lo que hace «Cargar cápsulas» en Carga de datos). Cada una queda como tabla alimentada por su capsula " +
      "(cada recarga trae su ultima version) y el script de la app recibe UN bloque por tabla en su propia pestaña, con una sola version nueva. Una que falla no impide las demas. " +
      "{appId, capsules: [{id (id o nombre de la capsula), tableName? (por defecto el nombre de la capsula)}]}. Devuelve {loaded:[{table:{id,name,rows,fields,columns}, replaced, version}], " +
      "errors:[{capsule, message}], script_note, message}. Requiere data:upload y poder modificar la app. POST /api/v1/apps/{appId}/capsules/load.",
    inputShape: {
      ...appId,
      capsules: z.array(z.object({ id: id("Id o nombre de la capsula."), tableName: z.string().optional().describe("Nombre de la tabla en la app.") })).min(1).max(50)
        .describe("Capsulas a cargar."),
    },
    handler: async (a) => toToolText(await post(`${A(a.appId)}/capsules/load`, {
      capsules: (a.capsules as { id: string; tableName?: string }[]).map((c) => (c.tableName ? { id: c.id, table_name: c.tableName } : { id: c.id })),
    })),
  },
  {
    name: "list_app_capsules",
    title: "Cápsulas que usa una app",
    description: "Tablas de la app alimentadas por una cápsula: [{table_id, table_name, capsule_id, capsule_name, current_version, refreshed_at}]. GET /api/v1/apps/{appId}/capsules.",
    inputShape: { ...appId },
    handler: async (a) => toToolText(await get(`${A(a.appId)}/capsules`)),
  },
  {
    name: "update_capsule",
    title: "Editar una cápsula",
    description: "{name? (solo el dueño), description?, tags?, color? (#rrggbb o vacío), visibility? (private|org; solo el dueño)}. Requiere acceso de edición. PUT /api/v1/capsules/{capsuleId}.",
    inputShape: {
      capsuleId: id("Id de la cápsula."), name: z.string().optional().describe("Nombre nuevo."), description: z.string().optional().describe("Descripción."),
      tags: z.array(z.string()).optional().describe("Etiquetas (reemplaza)."), color: z.string().optional().describe("Color #rrggbb."),
      visibility: z.enum(["private", "org"]).optional().describe("Visibilidad."),
    },
    handler: async (a) => toToolText(await put(`/api/v1/capsules/${E(a.capsuleId)}`, pick(a, ["name", "description", "tags", "color", "visibility"]))),
  },
  {
    name: "capsule_share_targets",
    title: "Personas a las que se puede compartir una cápsula",
    description: "[{user_id, name, email, role, can_edit (puede recibir acceso de edición), is_admin}]. Solo el dueño. GET /api/v1/capsules/{capsuleId}/share-targets.",
    inputShape: { capsuleId: id("Id de la cápsula.") },
    handler: async (a) => toToolText(await get(`/api/v1/capsules/${E(a.capsuleId)}/share-targets`)),
  },
  {
    name: "share_capsule",
    title: "Compartir una cápsula",
    description:
      "Reemplaza quién tiene acceso: people [{userId, access: view (ver y usar en sus apps) | edit (además publicar versiones)}] y, opcionalmente, " +
      "visibility (private | org = toda la organización con permiso de ver cápsulas). Solo el dueño o un administrador. Cada persona nueva recibe un " +
      "aviso en la campana. Devuelve el detalle con audience. PUT /api/v1/capsules/{capsuleId}/shares.",
    inputShape: {
      capsuleId: id("Id de la cápsula."),
      people: z.array(z.object({ userId: z.string(), access: z.enum(["view", "edit"]) })).describe("Personas con acceso (lista completa)."),
      visibility: z.enum(["private", "org"]).optional().describe("Visibilidad."),
    },
    handler: async (a) => toToolText(await put(`/api/v1/capsules/${E(a.capsuleId)}/shares`, {
      people: (a.people as Array<{ userId: string; access: string }>).map((p) => ({ user_id: p.userId, access: p.access })),
      ...(a.visibility ? { visibility: a.visibility } : {}),
    })),
  },
  {
    name: "capsule_audience",
    title: "Quién puede ver una cápsula",
    description: "{visibility, shared_with, org, org_count, admins, people:[{user_id, name, email, access, via: owner|shared|org}], total}. GET /api/v1/capsules/{capsuleId}/audience.",
    inputShape: { capsuleId: id("Id de la cápsula.") },
    handler: async (a) => toToolText(await get(`/api/v1/capsules/${E(a.capsuleId)}/audience`)),
  },
  {
    name: "certify_capsule",
    title: "Certificar una cápsula",
    description: "Marca (o desmarca) la cápsula como fuente oficial. Requiere ser su dueño y business:certify. {capsuleId, certified}. POST /api/v1/capsules/{capsuleId}/certify.",
    inputShape: { capsuleId: id("Id de la cápsula."), certified: z.boolean().describe("true = certificar, false = quitar.") },
    handler: async (a) => toToolText(await post(`/api/v1/capsules/${E(a.capsuleId)}/certify`, { certified: a.certified })),
  },
  {
    name: "delete_capsule",
    title: "Eliminar una cápsula",
    description: "ACCION DESTRUCTIVA: elimina la cápsula, sus versiones y archivos. Las tablas que la usaban conservan sus datos pero dejan de actualizarse desde ella. Solo el dueño o un administrador. DELETE /api/v1/capsules/{capsuleId}.",
    inputShape: { capsuleId: id("Id de la cápsula.") },
    handler: async (a) => toToolText(await del(`/api/v1/capsules/${E(a.capsuleId)}`)),
  },

  /* ============================ Centro de ayuda ============================ */
  {
    name: "get_help",
    title: "Centro de ayuda (manual técnico y FAQ)",
    description:
      "Contenido del centro de ayuda de ZENTRA (botón «?»): primeros pasos, manual técnico, preguntas frecuentes y " +
      "atajos. Con 'query' devuelve solo los artículos que contienen todas las palabras; con 'section' (inicio | manual | " +
      "faq | atajos) solo esa sección. Fuente: GET /help/ayuda.json.",
    inputShape: {
      query: z.string().optional().describe("Palabras a buscar (sin distinguir tildes ni mayúsculas)."),
      section: z.enum(["inicio", "manual", "faq", "atajos"]).optional().describe("Sección concreta."),
    },
    handler: async (a) => {
      const data = (await get("/help/ayuda.json")) as { secciones: Array<{ id: string; titulo: string; items: Array<{ titulo: string; cuerpo: string }> }> };
      const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      const words = a.query ? norm(String(a.query)).split(/\s+/).filter(Boolean) : [];
      const secciones = data.secciones
        .filter((s) => !a.section || s.id === a.section)
        .map((s) => ({ ...s, items: s.items.filter((it) => words.every((w) => norm(`${it.titulo} ${it.cuerpo}`).includes(w))) }))
        .filter((s) => s.items.length);
      return toToolText({ resultados: secciones.reduce((n, s) => n + s.items.length, 0), secciones });
    },
  },
];
