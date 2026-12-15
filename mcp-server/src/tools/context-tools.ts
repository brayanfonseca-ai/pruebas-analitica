/**
 * Tools de CONTEXTO (solo lectura) del MCP de PROTHEO.
 *
 * Cada tool llama al http-client contra el backend REST /api/v1 y devuelve el
 * JSON de respuesta como contenido de texto para el agente. Rutas EXACTAS
 * segun .kiro/qa/mcp-plan.md.
 */

import { z } from "zod";
import { get, post, toToolText } from "../http-client.js";
import { appIdShape, tableIdShape, fieldValuesShape } from "./schemas.js";

/**
 * Forma de una tool de contexto lista para registrar en el Server MCP.
 * - inputShape: record de esquemas zod (la "raw shape" que espera el SDK).
 * - handler: recibe los argumentos validados y devuelve el payload de texto.
 */
export interface ContextTool {
  name: string;
  title: string;
  description: string;
  inputShape: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => Promise<string>;
}

export const contextTools: ContextTool[] = [
  {
    name: "get_usage",
    title: "Uso de los tableros (Inicio)",
    description:
      "Tablero de uso de las apps que el usuario del MCP puede ver, igual que la pantalla Inicio. {days? (7 a 365, por defecto 30)}. Devuelve " +
      "{days, since, totals: {views, prev_views, views_trend_pct, users, prev_users, apps, apps_used, apps_idle}, daily: [{date, views}], " +
      "apps: [{id, name, stage, owner_name, sheets, views, users, prev_views, trend_pct (null = sin visitas antes), last_viewed_at, last_viewed_by, daily[], " +
      "top_sheets: [{id, title, views}]}] (ordenadas por visitas), mine: [{id, name, stage, last_viewed_at}] (lo que abrio el usuario), top_users? (solo administradores)}. " +
      "Una visita = abrir la app (las de hojas cuentan aparte en top_sheets); una persona suma como maximo una por app/hoja cada 10 minutos. GET /api/v1/usage?days=N.",
    inputShape: { days: z.number().int().min(7).max(365).optional().describe("Periodo en dias (7 a 365, por defecto 30).") },
    handler: async (args) => toToolText(await get(`/api/v1/usage?days=${encodeURIComponent(String(args.days ?? 30))}`)),
  },
  {
    name: "list_apps",
    title: "Listar aplicaciones",
    description:
      "Lista las aplicaciones que el usuario del MCP puede ver (personales propias, las de los espacios de los que es miembro; el admin ve todas). " +
      "Devuelve AppOut[] = [{id, name, created_at, stage (personal|desarrollo|produccion, derivada del espacio), owner_id, owner_name, sheets, published, " +
      "space_id, space_name, space_type (shared|managed|null si es personal), source_app_id (en copias publicadas: la original), publish_version, published_at, published_by}]. " +
      "Las apps de un espacio gestionado son de solo lectura. GET /api/v1/apps.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/apps")),
  },
  {
    name: "get_app",
    title: "Detalle de aplicacion",
    description:
      "Obtiene el detalle de una aplicacion por su appId. Devuelve AppOut {id, name, created_at, stage, owner_id, owner_name, sheets, published, space_id, space_name, space_type, source_app_id, publish_version, published_at, published_by}. GET /api/v1/apps/{appId}.",
    inputShape: appIdShape,
    handler: async (args) =>
      toToolText(await get(`/api/v1/apps/${encodeURIComponent(String(args.appId))}`)),
  },
  {
    name: "list_tables",
    title: "Listar tablas",
    description:
      "Lista las tablas de una aplicacion. Devuelve TableOut[] (cada uno con preview capado a 50 filas). En una tabla en consulta directa, 'direct' es true, 'rows' son las filas de la tabla remota (contadas en Athena) y 'rows_at' la fecha del recuento; la vista previa es solo una muestra. GET /api/v1/apps/{appId}/tables.",
    inputShape: appIdShape,
    handler: async (args) =>
      toToolText(
        await get(`/api/v1/apps/${encodeURIComponent(String(args.appId))}/tables`),
      ),
  },
  {
    name: "read_table",
    title: "Leer tabla",
    description:
      "Lee una tabla concreta: devuelve TableOut con 'columns' (perfil), 'rows' (total real de filas) y 'preview'. ADVERTENCIA: 'preview' esta CAPADO a 50 filas; no es el dataset completo. 'rows' es el total. Para calculos o agregaciones sobre TODO el dataset, usa la tool run_query (no el preview). GET /api/v1/apps/{appId}/tables/{tableId}.",
    inputShape: tableIdShape,
    handler: async (args) =>
      toToolText(
        await get(
          `/api/v1/apps/${encodeURIComponent(String(args.appId))}/tables/${encodeURIComponent(String(args.tableId))}`,
        ),
      ),
  },
  {
    name: "get_fields",
    title: "Obtener campos",
    description:
      "Obtiene los campos (dimensiones y medidas) de una aplicacion. Devuelve {dimensions:[{table,field,type}], measures:[...]}. GET /api/v1/apps/{appId}/fields.",
    inputShape: appIdShape,
    handler: async (args) =>
      toToolText(
        await get(`/api/v1/apps/${encodeURIComponent(String(args.appId))}/fields`),
      ),
  },
  {
    name: "get_field_values",
    title: "Valores de un campo",
    description:
      "Obtiene los valores distintos de un campo con su estado asociativo (como Qlik). Devuelve {field, values:[{value,state}]} con state = selected (seleccionado), possible (compatible con las selecciones de los otros campos), alternative (el campo tiene seleccion y el valor la cambiaria sin romper las demas) o excluded (incompatible con las selecciones de otros campos, tambien de otras tablas asociadas por un campo comun). Sin 'selections' todos son possible. En una tabla en consulta directa (Athena sin almacenar datos) el valor sale de un SELECT DISTINCT limitado en Athena: solo hay selected/possible/alternative (nunca excluded), 'limit' (default 1000, max 5000) y 'search' (texto contenido) se resuelven en Athena, y la respuesta trae 'direct' {cache, ms, bytes_scanned, truncated, warnings, partition_warning}. POST /api/v1/apps/{appId}/fields/values con {field, selections?, limit?, search?}.",
    inputShape: fieldValuesShape,
    handler: async (args) =>
      toToolText(
        await post(
          `/api/v1/apps/${encodeURIComponent(String(args.appId))}/fields/values`,
          {
            field: String(args.field),
            ...(args.selections !== undefined ? { selections: args.selections } : {}),
            ...(args.limit !== undefined ? { limit: args.limit } : {}),
            ...(args.search !== undefined ? { search: args.search } : {}),
          },
        ),
      ),
  },
  {
    name: "get_model",
    title: "Modelo de datos",
    description:
      "Obtiene el modelo de datos (grafo de nodos/enlaces/avisos) de una aplicacion. GET /api/v1/apps/{appId}/model.",
    inputShape: appIdShape,
    handler: async (args) =>
      toToolText(
        await get(`/api/v1/apps/${encodeURIComponent(String(args.appId))}/model`),
      ),
  },
  {
    name: "get_script",
    title: "Leer script de carga",
    description:
      "Lee el script de carga de una aplicacion. Devuelve {app_id, text, is_custom, language: 'sql'|'qlik'}. Un script nuevo (auto-generado) viene en SQL; uno guardado antes puede estar en la sintaxis anterior (usa convert_script para pasarlo a SQL). GET /api/v1/apps/{appId}/script.",
    inputShape: appIdShape,
    handler: async (args) =>
      toToolText(
        await get(`/api/v1/apps/${encodeURIComponent(String(args.appId))}/script`),
      ),
  },
  {
    name: "list_sheets",
    title: "Listar hojas",
    description:
      "Lista las hojas (dashboards) de una aplicacion. Devuelve SheetOut[]. GET /api/v1/apps/{appId}/sheets.",
    inputShape: appIdShape,
    handler: async (args) =>
      toToolText(
        await get(`/api/v1/apps/${encodeURIComponent(String(args.appId))}/sheets`),
      ),
  },
  {
    name: "list_connections",
    title: "Listar conexiones",
    description:
      "Lista las conexiones de datos de la cuenta del MCP (propias y compartidas con ella; las conexiones son del usuario, no de una app). Equivale a list_all_connections. GET /api/v1/apps/{appId}/connections.",
    inputShape: appIdShape,
    handler: async (args) =>
      toToolText(
        await get(
          `/api/v1/apps/${encodeURIComponent(String(args.appId))}/connections`,
        ),
      ),
  },
  {
    name: "ai_health",
    title: "Salud del agente IA",
    description:
      "Comprueba el estado del agente de IA del backend. Devuelve {ok, agent, model, region}. GET /api/v1/ai/health.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/ai/health")),
  },
  {
    name: "ai_status",
    title: "Estado de credenciales de la IA",
    description:
      "Comprueba si el motor de IA tiene credenciales de AWS, SIN llamar al modelo. Devuelve {ok, region, model, profile, credentials: 'ok'|'missing'|'error', message}. GET /api/v1/ai/status.",
    inputShape: {},
    handler: async () => toToolText(await get("/api/v1/ai/status")),
  },
];
