/**
 * Tools de ACCION (ejecucion) del MCP de PROTHEO.
 *
 * Dan al agente la capacidad de EJECUTAR acciones reales en el aplicativo:
 * crear/borrar apps, correr queries/agregaciones, gestionar el script de carga,
 * crear/actualizar hojas y dashboards, crear/probar conexiones e invocar la IA.
 *
 * Cada tool llama al http-client contra el backend REST /api/v1 y devuelve el
 * JSON de respuesta como contenido de texto para el agente. Rutas EXACTAS
 * segun .kiro/qa/mcp-plan.md. NO modifica el backend Java.
 */

import { z } from "zod";
import { get, post, put, del, toToolText } from "../http-client.js";
import type { ContextTool } from "./context-tools.js";
import {
  createAppShape,
  deleteAppShape,
  runQueryShape,
  queryDistributionShape,
  setScriptShape,
  createSheetShape,
  updateSheetShape,
  createConnectionShape,
  testConnectionShape,
  aiFreeShape,
  aiAnalizarShape,
} from "./schemas.js";

/** Codifica el appId para usarlo en la ruta. */
function appPath(appId: unknown): string {
  return `/api/v1/apps/${encodeURIComponent(String(appId))}`;
}

/** Medida de /query: {table, field, agg} tal cual, o {expression:'fx'} validada con /expressions/parse (formula + parts si es compuesta). */
async function resolveQueryMeasure(appId: unknown, m: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (typeof m.expression === "string" && m.expression.trim()) {
    const r = (await post(`${appPath(appId)}/expressions/parse`, { kind: "measure", expression: m.expression })) as Record<string, unknown>;
    return {
      table: r.table, field: r.field, agg: r.agg, label: m.label ?? m.expression,
      ...(r.formula ? { formula: r.formula, parts: r.parts } : {}),
    };
  }
  if (!m.table || !m.field) throw new Error("Cada medida necesita {table, field} o 'expression'.");
  const { expression: _e, ...rest } = m;
  return rest;
}

/**
 * Objetos de hoja: cada medida {expression:'fx'} se valida en el motor (/expressions/parse) y se convierte en un
 * item fx {source:'expr', expression, table, field, agg, formula?, parts?} (asi funcionan las medidas compuestas).
 */
async function resolveSheetMeasures(appId: string, objects: unknown[]): Promise<unknown[]> {
  const resolveOne = async (m: unknown): Promise<unknown> => {
    if (!m || typeof m !== "object") return m;
    const mm = m as Record<string, unknown>;
    if (typeof mm.expression !== "string" || !mm.expression.trim() || mm.source) return m;
    const r = (await post(`${appPath(appId)}/expressions/parse`, { kind: "measure", expression: mm.expression })) as Record<string, unknown>;
    return {
      source: "expr", expression: mm.expression, table: r.table, field: r.field, agg: r.agg,
      ...(r.formula ? { formula: r.formula, parts: r.parts } : {}),
      ...(mm.label ? { label: mm.label } : {}),
      ...(mm.fmt ? { fmt: mm.fmt } : mm.format ? { fmt: mm.format } : {}),
    };
  };
  const out: unknown[] = [];
  for (const o of objects ?? []) {
    if (!o || typeof o !== "object") { out.push(o); continue; }
    const obj = { ...(o as Record<string, unknown>) };
    for (const key of ["measure", "measures"]) {
      const v = obj[key];
      if (Array.isArray(v)) obj[key] = await Promise.all(v.map(resolveOne));
      else if (v) obj[key] = await resolveOne(v);
    }
    out.push(obj);
  }
  return out;
}

/**
 * Las tools de accion comparten la misma forma que las de contexto
 * (name/title/description/inputShape/handler), por lo que se registran con el
 * mismo bucle en tools.ts.
 */
export const actionTools: ContextTool[] = [
  {
    name: "record_app_view",
    title: "Registrar una visita a un tablero",
    description:
      "Cuenta que el usuario del MCP abrio una app (o una de sus hojas), igual que la pantalla al abrirla; alimenta el uso de Inicio (get_usage). " +
      "{appId, sheetId? (hoja de esa app)}. Exige poder ver la app. Una persona suma como maximo una visita por app/hoja cada 10 minutos. " +
      "Devuelve {ok, recorded (false si ya conto una hace poco)}. POST /api/v1/usage/views.",
    inputShape: {
      appId: z.string().min(1).describe("Id de la app."),
      sheetId: z.string().optional().describe("Id de la hoja abierta (opcional)."),
    },
    handler: async (args) => toToolText(await post("/api/v1/usage/views", args.sheetId ? { app_id: args.appId, sheet_id: args.sheetId } : { app_id: args.appId })),
  },
  {
    name: "create_app",
    title: "Crear aplicacion",
    description:
      "Crea una nueva aplicacion PROTHEO. Devuelve 201 AppOut {id, name, created_at}. POST /api/v1/apps con {name}.",
    inputShape: createAppShape,
    handler: async (args) =>
      toToolText(await post("/api/v1/apps", { name: String(args.name) })),
  },
  {
    name: "delete_app",
    title: "Borrar aplicacion",
    description:
      "ACCION DESTRUCTIVA: elimina permanentemente una aplicacion y todo su contenido (tablas, hojas, conexiones). No se puede deshacer. Devuelve 204 No Content. DELETE /api/v1/apps/{appId}.",
    inputShape: deleteAppShape,
    handler: async (args) => toToolText(await del(appPath(args.appId))),
  },
  {
    name: "run_query",
    title: "Ejecutar query / agregacion",
    description:
      "Ejecuta una query de agregacion sobre TODO el dataset (en el motor, sin traer filas). Sin 'dimension' -> KPI escalar en QueryResult.value; con 'dimension' -> labels + series; con 'dimensions' (1-8, tabla simple con dimensiones encadenadas; funciona en memoria, big data y consulta directa) -> dimension_labels[k][fila] + series. 'measures' es opcional SOLO para la tabla simple (chart_type 'table' o 'dimensions'): sin medidas devuelve las combinaciones distintas de las dimensiones (SELECT DISTINCT), con el tope de filas habitual y 'warning' de truncado; el resto de consultas exigen medida. Cada medida es {table, field, agg} (sum|count|avg|min|max, default sum) o {expression} con una medida SQL simple o COMPUESTA (SUM(x), COUNT(DISTINCT x), COUNT(*) FILTER (WHERE …), 100.0 * a / b; la sintaxis anterior tambien sirve): el tool la valida con POST /expressions/parse y envia formula+parts. POST /api/v1/apps/{appId}/query con QuerySpec.",
    inputShape: runQueryShape,
    handler: async (args) => {
      const measures = [];
      for (const m of (args.measures ?? []) as Array<Record<string, unknown>>) measures.push(await resolveQueryMeasure(args.appId, m));
      const spec: Record<string, unknown> = { measures };
      if (args.dimension !== undefined) spec.dimension = args.dimension;
      if (args.dimension2 !== undefined) spec.dimension2 = args.dimension2;
      if (args.dimensions !== undefined) {
        spec.dimensions = args.dimensions;
        if (spec.dimension === undefined) spec.dimension = (args.dimensions as unknown[])[0];
      }
      if (args.chart_type !== undefined) spec.chart_type = args.chart_type;
      if (args.selections !== undefined) spec.selections = args.selections;
      return toToolText(await post(`${appPath(args.appId)}/query`, spec));
    },
  },
  {
    name: "query_distribution",
    title: "Distribucion estadistica por grupo (caja / distribucion)",
    description:
      "Calcula en el servidor la distribucion de una medida por cada valor de 'dimension' (el grupo): count, min, q1, median, q3, max, mean, whiskerLow/whiskerHigh (dato mas lejano dentro de 1,5 x IQR) y outliers (fuera de 1,5 x IQR). Cuartiles por interpolacion lineal (tipo 7). Como en Qlik, la medida se evalua por cada valor de 'detail' (p. ej. venta total por cliente) o, sin detalle, sobre cada fila. Es lo que dibujan los objetos boxplot y distribution. Con points=true cada grupo trae ademas 'points' (hasta 600, ordenados). Respeta las selecciones asociativas entre tablas. No disponible en tablas grandes (big data) ni en consulta directa (necesita filas). Devuelve {basis:'detail:<campo>'|'row', groups:[...]}. POST /api/v1/apps/{appId}/query/distribution con QuerySpec {dimension, measures:[m], detail?, selections?, chart_type:'box'|'distribution'}.",
    inputShape: queryDistributionShape,
    handler: async (args) => {
      const spec: Record<string, unknown> = {
        dimension: args.dimension,
        measures: [await resolveQueryMeasure(args.appId, args.measure as Record<string, unknown>)],
        chart_type: args.points ? "distribution" : "box",
      };
      if (args.detail !== undefined) spec.detail = args.detail;
      if (args.selections !== undefined) spec.selections = args.selections;
      return toToolText(await post(`${appPath(args.appId)}/query/distribution`, spec));
    },
  },
  {
    name: "set_script",
    title: "Guardar script de carga",
    description:
      "Guarda el script de carga de una aplicacion con control de versiones: si el texto cambio respecto a la version principal se crea una version nueva (v1, v2…) y la anterior queda en el historial (list_script_versions). 'message' describe el cambio (como un commit). El script va en SQL (CREATE TABLE t AS SELECT … FROM ( consulta ) AS origen WHERE …; ver convert_script) o en la sintaxis anterior; si es SQL se valida al guardar (400 con la tabla y la linea del error). En las tablas cargadas por conexion, una columna comentada con -- (o // en la sintaxis anterior) NO se carga al ejecutar run_script. Devuelve {app_id, text, is_custom, version, version_created, version_message}. PUT /api/v1/apps/{appId}/script con {text, message?}.",
    inputShape: { ...setScriptShape, message: z.string().optional().describe("Descripcion del cambio (como un mensaje de commit).") },
    handler: async (args) =>
      toToolText(
        await put(`${appPath(args.appId)}/script`, { text: String(args.text), ...(args.message ? { message: String(args.message) } : {}) }),
      ),
  },
  {
    name: "list_script_versions",
    title: "Historial de versiones del script",
    description: "Versiones guardadas del script de carga (la primera es la principal/HEAD): [{version, message, author_name, created_at, lines, added, removed, is_head}]. GET /api/v1/apps/{appId}/script/versions.",
    inputShape: { appId: z.string().min(1).describe("Identificador de la aplicacion (appId).") },
    handler: async (args) => toToolText(await get(`${appPath(args.appId)}/script/versions`)),
  },
  {
    name: "get_script_version",
    title: "Ver una version del script",
    description: "Texto completo de una version y su diff linea a linea contra la anterior ([{op:' '|'+'|'-', text}]). GET /api/v1/apps/{appId}/script/versions/{version}.",
    inputShape: { appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."), version: z.number().int().min(1).describe("Numero de version (1, 2, …).") },
    handler: async (args) => toToolText(await get(`${appPath(args.appId)}/script/versions/${encodeURIComponent(String(args.version))}`)),
  },
  {
    name: "restore_script_version",
    title: "Restaurar una version del script",
    description: "Vuelve a una version anterior SIN borrar historia: crea una version nueva con ese contenido y la deja como principal. Luego usa run_script para recargar. POST /api/v1/apps/{appId}/script/versions/{version}/restore.",
    inputShape: { appId: z.string().min(1).describe("Identificador de la aplicacion (appId)."), version: z.number().int().min(1).describe("Version a restaurar.") },
    handler: async (args) => toToolText(await post(`${appPath(args.appId)}/script/versions/${encodeURIComponent(String(args.version))}/restore`, {})),
  },
  {
    name: "run_script",
    title: "Correr script (recargar modelo)",
    description:
      "Ejecuta el script de carga y RECARGA el modelo de datos de la aplicacion. Como en Qlik, el modelo se reconstruye desde el script: las tablas que ningun bloque del script produce (ver list_orphan_tables) " +
        "se retiran del modelo si la carga termina sin advertencias, con respaldo en {data-dir}/backups/tablas-retiradas/. Devuelve {ok, log:[string], tables:[{table,rows,fields}], retired:[tablas retiradas]}. Si alguna pestaña no se puede interpretar (p. ej. sintaxis Qlik dentro de un script SQL) responde 400 con la pestaña y la linea, y no recarga ni retira ninguna tabla. " +
        "Una sentencia = una tabla: cada CREATE TABLE nombre AS SELECT … FROM read_file('lib://DataFiles/x.csv') (o FROM otra tabla ya creada, o una conexion con USE CONNECTION) " +
        "que no tiene tabla en el modelo se crea en la carga (admite *, alias, CASE WHEN, WHERE y funciones), y en cada recarga se recalcula desde su sentencia. " +
        "Con USE CONNECTION 'nombre'; (conexion propia o compartida, buscada por nombre) la sentencia se ejecuta en esa conexion con cualquier conector (SQL Server directo o via gateway, Postgres, MySQL, Oracle, Redshift, Athena): " +
        "FROM ( SELECT … ) AS origen o FROM una tabla remota (que no sea del modelo); con JOIN/GROUP BY el SELECT va tal cual al origen. La tabla nueva queda registrada con su origen y las recargas la traen igual. " +
        "Con la marca -- #bigdata delante, la sentencia encola la carga completa por segmentos (Athena, SQL Server) con su SELECT completo (el log dice «Tabla X: carga big data en segundo plano…»; sigue el avance con list_big_loads); " +
        "con -- #directquery registra la tabla en consulta directa (Athena). Duplicar un bloque de conexion con otro nombre y un campo extra produce otra tabla. " +
        "Si dos CREATE TABLE usan el mismo nombre (sin distinguir mayusculas, en cualquier pestaña) responde 400 «La tabla «X» se crea dos veces: lineas N y M (pestaña «P»). Cambia el nombre de una de ellas.» y no cambia nada " +
        "(CREATE OR REPLACE TABLE explicito si se permite). POST /api/v1/apps/{appId}/script/run.",
    inputShape: deleteAppShape,
    handler: async (args) =>
      toToolText(await post(`${appPath(args.appId)}/script/run`)),
  },
  {
    name: "create_sheet",
    title: "Crear hoja / dashboard",
    description:
      "Crea una hoja (dashboard) con objetos de visualizacion. 'objects' admite tipo kpi|bar|pie|line|table|filterpane… con dimension y measure = {field,agg} | {expression:'fx'} (medida simple o COMPUESTA: Count([A]) / Count([B]) * 100, Sum(If(...)), Count(DISTINCT [x]); el tool la valida con /expressions/parse) | {source:'master', masterId}, y x,y,w,h en una rejilla de 24 columnas (sin solapes). 'dimension' es un campo o una lista (gridchart, sankey, orgchart, boxplot, distribution y mekko admiten 2; filterpane 4; pivot (tabla dinamica) 4, cada una {field, pivot:'row'|'col'} en Filas o Columnas (sin pivot: la 2.a en columnas, el resto en filas; ver list_chart_types); table hasta 8 dimensiones ENCADENADAS: cada una es una columna, en el orden de la lista, en tablas en memoria, big data y consulta directa; en table la medida es OPCIONAL: sin medidas muestra las combinaciones distintas de las dimensiones, y basta 1 dimension O 1 medida). Maximo de medidas por objeto (las de mas se descartan): table 5; pivot 4; bar, line, radar 3; kpi, combo, scatter, mekko 2; filterpane y objetos de diseno 0; el resto 1. Devuelve 201 SheetOut. POST /api/v1/apps/{appId}/sheets con {title,description,objects,props}.",
    inputShape: createSheetShape,
    handler: async (args) => {
      const body: Record<string, unknown> = {};
      if (args.title !== undefined) body.title = args.title;
      if (args.description !== undefined) body.description = args.description;
      if (args.objects !== undefined) body.objects = await resolveSheetMeasures(String(args.appId), args.objects as unknown[]);
      if (args.props !== undefined) body.props = args.props;
      return toToolText(await post(`${appPath(args.appId)}/sheets`, body));
    },
  },
  {
    name: "update_sheet",
    title: "Actualizar hoja / dashboard",
    description:
      "Actualiza una hoja existente (titulo, descripcion, objetos y/o props). Devuelve SheetOut. PUT /api/v1/apps/{appId}/sheets/{sheetId}.",
    inputShape: updateSheetShape,
    handler: async (args) => {
      const body: Record<string, unknown> = {};
      if (args.title !== undefined) body.title = args.title;
      if (args.description !== undefined) body.description = args.description;
      if (args.objects !== undefined) body.objects = await resolveSheetMeasures(String(args.appId), args.objects as unknown[]);
      if (args.props !== undefined) body.props = args.props;
      return toToolText(
        await put(
          `${appPath(args.appId)}/sheets/${encodeURIComponent(String(args.sheetId))}`,
          body,
        ),
      );
    },
  },
  {
    name: "create_connection",
    title: "Crear conexion de datos",
    description:
      "Crea una conexion de datos (s3, athena, postgres, mysql, mariadb, sqlserver, oracle, redshift, webfile, rest, onedrive y sharepoint (usa create_onedrive_connection), etc.). Las conexiones son del USUARIO que las crea (la cuenta con la que entra el MCP): privadas hasta que se comparten con share_connection, y reutilizables en todos sus proyectos. Los conectores sin ejecutor real (vista previa) guardan la config pero al probar/cargar devuelven un aviso honesto. SQL Server (sqlserver): config {host (admite SERVIDOR\\INSTANCIA y servidor,puerto), port?, database, authType? sql|windows, domain?, username, password, encrypt?, trustServerCertificate?, gatewayId?}; con gatewayId (de list_gateways) la conexion se ejecuta por un gateway de datos en la red del cliente (ver create_gateway_connection). Devuelve 201 con la conexion. POST /api/v1/connections con {name, connector, space?, config}. Requiere connections:manage.",
    inputShape: createConnectionShape,
    handler: async (args) => {
      const body: Record<string, unknown> = {
        name: args.name,
        connector: args.connector,
        config: args.config,
      };
      if (args.space !== undefined) body.space = args.space;
      return toToolText(await post("/api/v1/connections", body));
    },
  },
  {
    name: "test_connection",
    title: "Probar conexion de datos",
    description:
      "Prueba una conexion de datos sin crearla. Devuelve {ok:boolean, message:string}. POST /api/v1/connections/test con {connector, config}.",
    inputShape: testConnectionShape,
    handler: async (args) =>
      toToolText(
        await post("/api/v1/connections/test", {
          connector: args.connector,
          config: args.config,
        }),
      ),
  },
  {
    name: "ai_modelar",
    title: "IA: modelar datos",
    description:
      "Invoca al agente de IA para proponer un modelado de datos. Payload libre (perfil de datos). Devuelve {ok, message, agent, action?}. POST /api/v1/ai/modelar.",
    inputShape: aiFreeShape,
    handler: async (args) =>
      toToolText(await post("/api/v1/ai/modelar", args.payload ?? {})),
  },
  {
    name: "ai_analizar",
    title: "IA: analizar",
    description:
      "Invoca al agente de IA para responder una pregunta sobre los datos. Requiere 'pregunta'; 'contexto' opcional. Devuelve {ok, message, agent}. POST /api/v1/ai/analizar con {pregunta, contexto?}.",
    inputShape: aiAnalizarShape,
    handler: async (args) => {
      const body: Record<string, unknown> = { pregunta: String(args.pregunta) };
      if (args.contexto !== undefined) body.contexto = args.contexto;
      return toToolText(await post("/api/v1/ai/analizar", body));
    },
  },
  {
    name: "ai_disenar",
    title: "IA: disenar dashboard",
    description:
      "Invoca al agente de IA para proponer el diseno de un dashboard. Payload libre (modelo/campos). Devuelve {ok, message, agent, action?}. POST /api/v1/ai/disenar.",
    inputShape: aiFreeShape,
    handler: async (args) =>
      toToolText(await post("/api/v1/ai/disenar", args.payload ?? {})),
  },
];
