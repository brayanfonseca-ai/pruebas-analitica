// api.js — envoltura fina sobre el backend FEAT-002 en /api/v1 (mismo origen,
// sin CORS). Solo transporte: no hay lógica de negocio aquí. El motor Python es
// la única fuente de verdad del modelo y de las agregaciones.
//
// Los errores del backend llegan como JSON {detail, code}; aquí los parseamos y
// lanzamos un Error con un mensaje legible (y adjuntamos .code).

const BASE = "/api/v1";

/** Cabecera Authorization con el token de la sesión (lo emite POST /auth/login). */
export function authHeader() {
  // Página incrustada (/embed/<token>): siempre el token del embed, nunca una sesión de usuario.
  if (typeof window !== "undefined" && window.__DS_EMBED && window.__DS_EMBED.token) {
    return { Authorization: `Bearer ${window.__DS_EMBED.token}` };
  }
  try {
    const s = JSON.parse(localStorage.getItem("ds.session") || "null");
    return s && s.token ? { Authorization: `Bearer ${s.token}` } : {};
  } catch {
    return {};
  }
}

async function request(path, { method = "GET", body, isForm = false } = {}) {
  const opts = { method, headers: { ...authHeader() } };
  if (body !== undefined) {
    if (isForm) {
      opts.body = body; // FormData: el navegador fija el Content-Type (boundary).
    } else {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
  }

  let res;
  try {
    res = await fetch(`${BASE}${path}`, opts);
  } catch (netErr) {
    throw new Error("No se pudo contactar con el servidor. ¿Está el backend en marcha?");
  }

  if (res.status === 204) return null;

  let data = null;
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    data = await res.json().catch(() => null);
  }

  if (res.status === 401 && path !== "/auth/login" && !(window.__DS_EMBED && window.__DS_EMBED.token)) {
    // Sesión vencida o revocada (p. ej. un admin desactivó la cuenta): volver al login.
    try { localStorage.removeItem("ds.session"); } catch { /* sin storage */ }
    if (!location.pathname.endsWith("/index.html")) location.replace("/pages/index.html");
  }

  if (!res.ok) {
    const detail = (data && (data.detail || data.message)) || `Error ${res.status}`;
    const err = new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
    err.code = data && data.code;
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ----------------------- Apps ----------------------- */
export const listApps = () => request("/apps");

/* ----------------------- Uso de los tableros (Inicio) ----------------------- */
export const usageDashboard = (days = 30) => request(`/usage?days=${encodeURIComponent(days)}`);
/** Registra que se abrió la app o una de sus hojas. Nunca interrumpe la vista si falla. */
export const recordView = (appId, sheetId) =>
  request("/usage/views", { method: "POST", body: sheetId ? { app_id: appId, sheet_id: sheetId } : { app_id: appId } }).catch(() => null);
export const createApp = (name) => request("/apps", { method: "POST", body: { name } });
/** Cambia la etapa de una app: personal | desarrollo | produccion (ownerId solo lo aplica un admin). */
export const setAppStage = (appId, stage, ownerId) =>
  request(`/apps/${encodeURIComponent(appId)}/stage`, { method: "PUT", body: ownerId ? { stage, owner_id: ownerId } : { stage } });

/* ----------------------- Sesión, usuarios y permisos ----------------------- */
export const apiLogin = (email, password) => request("/auth/login", { method: "POST", body: { email, password } });
export const authMe = () => request("/auth/me");
export const authCatalog = () => request("/auth/catalog");
// Permisos que trae cada rol (solo administradores): fijar / volver a los de fábrica.
export const setRolePermissions = (role, permissions) => request(`/users/roles/${encodeURIComponent(role)}`, { method: "PUT", body: { permissions } });
export const resetRolePermissions = (role) => request(`/users/roles/${encodeURIComponent(role)}`, { method: "DELETE" });
// Roles personalizados: crear (copiando otro o con permisos), renombrar/cambiar permisos y borrar (con reasignación).
export const createRole = (body) => request("/users/roles", { method: "POST", body });
export const updateRole = (role, patch) => request(`/users/roles/${encodeURIComponent(role)}`, { method: "PUT", body: patch });
export const deleteRole = (role, reassignTo) => request(`/users/roles/${encodeURIComponent(role)}${reassignTo ? `?reassign_to=${encodeURIComponent(reassignTo)}` : ""}`, { method: "DELETE" });
// Agentes de IA propios (estudio, conversaciones con traza de herramientas).
export const agentCatalog = () => request("/agents/catalog");
export const listAgents = () => request("/agents");
export const getAgent = (id) => request(`/agents/${encodeURIComponent(id)}`);
export const createAgent = (body) => request("/agents", { method: "POST", body });
export const updateAgent = (id, patch) => request(`/agents/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
export const deleteAgent = (id) => request(`/agents/${encodeURIComponent(id)}`, { method: "DELETE" });
export const agentChat = (id, message, conversationId) => request(`/agents/${encodeURIComponent(id)}/chat`, { method: "POST", body: { message, ...(conversationId ? { conversation_id: conversationId } : {}) } });
export const agentConversations = (id) => request(`/agents/${encodeURIComponent(id)}/conversations`);
export const agentConversation = (id, cid) => request(`/agents/${encodeURIComponent(id)}/conversations/${encodeURIComponent(cid)}`);
export const deleteAgentConversation = (id, cid) => request(`/agents/${encodeURIComponent(id)}/conversations/${encodeURIComponent(cid)}`, { method: "DELETE" });
// Base de conocimiento personal (apagada por defecto).
const qs = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
export const kbSettings = () => request("/knowledge/settings");
export const kbUpdateSettings = (patch) => request("/knowledge/settings", { method: "PUT", body: patch });
export const kbDocs = (p = {}) => request(`/knowledge/docs?${qs(p)}`);
export const kbSearch = (q, p = {}) => request(`/knowledge/search?${qs({ q, ...p })}`);
export const kbGraph = (p = {}) => request(`/knowledge/graph?${qs(p)}`);
export const kbEntity = (key) => request(`/knowledge/entities/${encodeURIComponent(key)}`);
export const kbAddNote = (body) => request("/knowledge/notes", { method: "POST", body });
export const kbCapture = (body) => request("/knowledge/capture", { method: "POST", body });
export const kbDeleteDoc = (id) => request(`/knowledge/docs/${encodeURIComponent(id)}`, { method: "DELETE" });
export const kbClear = () => request("/knowledge/docs", { method: "DELETE" });
export const kbExport = () => request("/knowledge/export");
// Permisos efectivos de una persona con el motivo de cada uno, y auditoría de seguridad.
export const userEffective = (id) => request(`/users/${encodeURIComponent(id)}/effective`);
export const securityAudit = ({ limit = 150, targetType, targetId } = {}) =>
  request(`/users/audit?limit=${limit}${targetType ? `&target_type=${encodeURIComponent(targetType)}` : ""}${targetId ? `&target_id=${encodeURIComponent(targetId)}` : ""}`);
export const changeMyPassword = (current, password) => request("/auth/password", { method: "PUT", body: { current, password } });
export const listUsers = () => request("/users");
export const createUser = (user) => request("/users", { method: "POST", body: user });
export const updateUser = (id, patch) => request(`/users/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
export const resetUserPassword = (id, password) => request(`/users/${encodeURIComponent(id)}/password`, { method: "PUT", body: { password } });
export const deleteUser = (id) => request(`/users/${encodeURIComponent(id)}`, { method: "DELETE" });
export const getApp = (appId) => request(`/apps/${encodeURIComponent(appId)}`);
export const deleteApp = (appId) => request(`/apps/${encodeURIComponent(appId)}`, { method: "DELETE" });

/* ----------------------- Tablas (datos) ----------------------- */
/**
 * Sube un archivo como tabla (Excel .xlsx/.xlsm/.xls o texto .csv/.tsv/.txt, hasta 1 GB). Para Excel puede traer
 * `sheet` (nombre de la hoja) y `headerRow` (fila de Excel con los encabezados); con `uploadId` usa un libro que ya se
 * subió con inspectWorkbook() en lugar de volver a enviarlo.
 */
export function uploadTable(appId, file, { uploadId, sheet, headerRow } = {}) {
  const fd = new FormData();
  if (uploadId) fd.append("upload_id", uploadId); else fd.append("file", file, file.name);
  if (sheet) fd.append("sheet", sheet);
  if (headerRow) fd.append("header_row", String(headerRow));
  return request(`/apps/${encodeURIComponent(appId)}/tables`, { method: "POST", body: fd, isForm: true });
}
/** Sube un libro de Excel sin crear la tabla: devuelve {upload_id, sheets, sheet, rows:[{row, cells}]}. */
export function inspectWorkbook(appId, file) {
  const fd = new FormData();
  fd.append("file", file, file.name);
  return request(`/apps/${encodeURIComponent(appId)}/tables/inspect`, { method: "POST", body: fd, isForm: true });
}
export const inspectWorkbookSheet = (appId, uploadId, sheet) =>
  request(`/apps/${encodeURIComponent(appId)}/tables/inspect/${encodeURIComponent(uploadId)}`, { method: "POST", body: { sheet } });
/** Carga varias hojas de un libro subido, cada una como tabla: sheets = [{sheet, header_row, name}]. → {tables:[{sheet, table, script}], errors:[{sheet, message}]} */
export const loadWorkbookSheets = (appId, uploadId, sheets) =>
  request(`/apps/${encodeURIComponent(appId)}/tables/inspect/${encodeURIComponent(uploadId)}/load`, { method: "POST", body: { sheets } });

export const discardWorkbook = (appId, uploadId) =>
  request(`/apps/${encodeURIComponent(appId)}/tables/inspect/${encodeURIComponent(uploadId)}`, { method: "DELETE" });
/** Espacio en disco de la app: {bytes, upload_limit_bytes, tables:[{id,name,kind,bytes}]}. */
export const appStorage = (appId) => request(`/apps/${encodeURIComponent(appId)}/storage`);
export const listTables = (appId) => request(`/apps/${encodeURIComponent(appId)}/tables`);
export const getTable = (appId, tableId) =>
  request(`/apps/${encodeURIComponent(appId)}/tables/${encodeURIComponent(tableId)}`);
export const deleteTable = (appId, tableId) =>
  request(`/apps/${encodeURIComponent(appId)}/tables/${encodeURIComponent(tableId)}`, { method: "DELETE" });

/* ----------------------- Preparación visual de campos (field overrides) ----------------------- */
// Capa por tabla para renombrar/forzar tipo/ocultar columnas sin escribir script.
// GET devuelve [{source_field, rename, forced_type, hidden}]; PUT recibe el mismo
// array (upsert) y devuelve la lista resultante.
export const getFieldOverrides = (appId, tableId) =>
  request(`/apps/${encodeURIComponent(appId)}/tables/${encodeURIComponent(tableId)}/field-overrides`);
export const putFieldOverrides = (appId, tableId, overrides) =>
  request(`/apps/${encodeURIComponent(appId)}/tables/${encodeURIComponent(tableId)}/field-overrides`, {
    method: "PUT", body: overrides,
  });

/* ----------------------- Campos calculados por fila (Tablas y campos) ----------------------- */
const calcPath = (appId, tableId) => `/apps/${encodeURIComponent(appId)}/tables/${encodeURIComponent(tableId)}/calculated-fields`;
export const listCalculatedFields = (appId, tableId) => request(calcPath(appId, tableId));
export const previewCalculatedField = (appId, tableId, body) => request(`${calcPath(appId, tableId)}/preview`, { method: "POST", body });
export const createCalculatedField = (appId, tableId, body) => request(calcPath(appId, tableId), { method: "POST", body });
export const updateCalculatedField = (appId, tableId, fieldId, body) =>
  request(`${calcPath(appId, tableId)}/${encodeURIComponent(fieldId)}`, { method: "PUT", body });
export const deleteCalculatedField = (appId, tableId, fieldId) =>
  request(`${calcPath(appId, tableId)}/${encodeURIComponent(fieldId)}`, { method: "DELETE" });

/* ----------------------- Asociaciones ----------------------- */
export const recommendAssociations = (appId) =>
  request(`/apps/${encodeURIComponent(appId)}/associations/recommend`);
export const listAssociations = (appId) =>
  request(`/apps/${encodeURIComponent(appId)}/associations`);
// Crea una asociación personalizada (is_custom=true).
export const createAssociation = (appId, assoc) =>
  request(`/apps/${encodeURIComponent(appId)}/associations`, { method: "POST", body: assoc });
// Acepta/persiste una asociación recomendada (is_custom=false).
export const acceptAssociation = (appId, assoc) =>
  request(`/apps/${encodeURIComponent(appId)}/associations`, { method: "PUT", body: assoc });
export const deleteAssociation = (appId, assocId) =>
  request(`/apps/${encodeURIComponent(appId)}/associations/${encodeURIComponent(assocId)}`, { method: "DELETE" });

/* ----------------------- Modelado de datos (relaciones entidad-relación) ----------------------- */
const DM = (appId) => `/apps/${encodeURIComponent(appId)}/data-model`;
export const getDataModel = (appId) => request(DM(appId));
export const retireStaleTables = (appId, tables) => request(`${DM(appId)}/retire`, { method: "POST", body: { tables: tables || [] } });
export const previewRelation = (appId, rel) => request(`${DM(appId)}/relations/preview`, { method: "POST", body: rel });
export const createRelation = (appId, rel) => request(`${DM(appId)}/relations`, { method: "POST", body: rel });
export const updateRelation = (appId, relId, patch) =>
  request(`${DM(appId)}/relations/${encodeURIComponent(relId)}`, { method: "PUT", body: patch });
export const deleteRelation = (appId, relId) =>
  request(`${DM(appId)}/relations/${encodeURIComponent(relId)}`, { method: "DELETE" });
export const createCompositeKey = (appId, body) => request(`${DM(appId)}/composite-key`, { method: "POST", body });
export const createLinkTable = (appId, body) => request(`${DM(appId)}/link-tables`, { method: "POST", body });
export const deleteLinkTable = (appId, name) =>
  request(`${DM(appId)}/link-tables/${encodeURIComponent(name)}`, { method: "DELETE" });
export const getRelationSuggestions = (appId) => request(`${DM(appId)}/suggestions`);
export const saveModelLayout = (appId, body) => request(`${DM(appId)}/positions`, { method: "PUT", body });
export const saveModelSettings = (appId, body) => request(`${DM(appId)}/settings`, { method: "PUT", body });

/* ----------------------- Preparar datos (pasos aplicados por tabla, estilo Power Query) ----------------------- */
const PREP = (appId) => `/apps/${encodeURIComponent(appId)}/prepare`;
export const listPrepare = (appId) => request(PREP(appId));
export const getPrepare = (appId, tableId) => request(`${PREP(appId)}/${encodeURIComponent(tableId)}`);
export const savePrepareSteps = (appId, tableId, steps) =>
  request(`${PREP(appId)}/${encodeURIComponent(tableId)}/steps`, { method: "PUT", body: { steps } });
export const previewPrepare = (appId, tableId, body = {}) =>
  request(`${PREP(appId)}/${encodeURIComponent(tableId)}/preview`, { method: "POST", body });
export const applyPrepare = (appId, tableId) => request(`${PREP(appId)}/${encodeURIComponent(tableId)}/apply`, { method: "POST" });
export const resetPrepare = (appId, tableId, keepSteps = false) =>
  request(`${PREP(appId)}/${encodeURIComponent(tableId)}/reset?keep_steps=${keepSteps ? "true" : "false"}`, { method: "POST" });
export const unifyPrepare = (appId, body) => request(`${PREP(appId)}/unify`, { method: "POST", body });
// Menú «⋮» de cada tabla: duplicar / referenciar (con pasos opcionales: combinar, anexar o mapear como tabla nueva), renombrar y eliminar.
export const derivePrepare = (appId, tableId, body) => request(`${PREP(appId)}/${encodeURIComponent(tableId)}/derive`, { method: "POST", body });
export const renamePrepareTable = (appId, tableId, name) => request(`${PREP(appId)}/${encodeURIComponent(tableId)}/rename`, { method: "POST", body: { name } });
export const deletePrepareTable = (appId, tableId) => request(`${PREP(appId)}/${encodeURIComponent(tableId)}`, { method: "DELETE" });

/* ----------------------- Modelo ----------------------- */
export const getModel = (appId) => request(`/apps/${encodeURIComponent(appId)}/model`);

/* ----------------------- Script (Editor de carga) ----------------------- */
export const getScript = (appId) => request(`/apps/${encodeURIComponent(appId)}/script`);
// Guarda el script; si cambió, crea una versión nueva (control de versiones) -> {version, version_created, version_message}
export const putScript = (appId, text, message) =>
  request(`/apps/${encodeURIComponent(appId)}/script`, { method: "PUT", body: message ? { text, message } : { text } });
// Control de versiones del script: historial, una versión (texto + diff) y restaurar (crea versión nueva).
export const listScriptVersions = (appId) => request(`/apps/${encodeURIComponent(appId)}/script/versions`);
export const getScriptVersion = (appId, v) => request(`/apps/${encodeURIComponent(appId)}/script/versions/${encodeURIComponent(v)}`);
export const restoreScriptVersion = (appId, v) =>
  request(`/apps/${encodeURIComponent(appId)}/script/versions/${encodeURIComponent(v)}/restore`, { method: "POST" });
/** Tablas del modelo que el script guardado ya no produce: {orphans:[{id, name}], count}. Se retiran al ejecutar el script. */
export const listOrphanTables = (appId) => request(`/apps/${encodeURIComponent(appId)}/script/orphans`);
/** Retira del modelo las tablas huérfanas (todas, o solo las de `tables`): {retired:[nombres], message}. */
export const retireOrphanTables = (appId, tables) =>
  request(`/apps/${encodeURIComponent(appId)}/script/orphans/retire`, { method: "POST", body: tables ? { tables } : {} });
export const runScript = (appId) =>
  request(`/apps/${encodeURIComponent(appId)}/script/run`, { method: "POST" });

/* ----------------------- Query (Analizar) ----------------------- */
export const getFields = (appId) => request(`/apps/${encodeURIComponent(appId)}/fields`);
// Consultas idénticas en curso (mismo app y mismo cuerpo) se resuelven con UNA sola petición; cada quien recibe su copia.
const inflightQueries = new Map();
export const query = (appId, spec) => {
  const key = `${appId}|${JSON.stringify(spec)}`;
  let p = inflightQueries.get(key);
  if (!p) {
    p = request(`/apps/${encodeURIComponent(appId)}/query`, { method: "POST", body: spec });
    inflightQueries.set(key, p);
    p.finally(() => inflightQueries.delete(key)).catch(() => {});
  }
  return p.then((r) => (r && typeof r === "object" ? structuredClone(r) : r));
};
// Diagrama de caja / distribución: {basis, groups:[{label, count, min, q1, median, q3, max, mean, whiskerLow, whiskerHigh, outliers, points?}]}.
export const queryDistribution = (appId, spec) =>
  request(`/apps/${encodeURIComponent(appId)}/query/distribution`, { method: "POST", body: spec });

/* ----------------------- Variables de la app ----------------------- */
export const listVariables = (appId) => request(`/apps/${encodeURIComponent(appId)}/variables`);
export const createVariable = (appId, v) =>
  request(`/apps/${encodeURIComponent(appId)}/variables`, { method: "POST", body: v });
export const updateVariable = (appId, id, v) =>
  request(`/apps/${encodeURIComponent(appId)}/variables/${encodeURIComponent(id)}`, { method: "PUT", body: v });
export const deleteVariable = (appId, id) =>
  request(`/apps/${encodeURIComponent(appId)}/variables/${encodeURIComponent(id)}`, { method: "DELETE" });

/* ----------------------- Valores de campo (panel de filtrado) ----------------------- */
// Devuelve {field, values:[{value, state}]} con state = selected|possible|alternative|excluded.
export const getFieldValues = (appId, field, selections = {}, limit = 1000, search = "") =>
  request(`/apps/${encodeURIComponent(appId)}/fields/values`, {
    method: "POST", body: { field, selections, limit, ...(search ? { search } : {}) },
  });

/* ----------------------- Expresiones (fx) ----------------------- */
// Valida una expresión en el motor y devuelve {table, field, agg?}.
// Una dimensión que no es un campo simple es CALCULADA: devuelve {table, field, expr, calculated:true, distinct, sample}.
export const parseExpression = (appId, kind, expression, name) =>
  request(`/apps/${encodeURIComponent(appId)}/expressions/parse`, {
    method: "POST", body: name ? { kind, expression, name } : { kind, expression },
  });
// SQL ⇄ sintaxis anterior: {expression, to, from}.
export const translateExpression = (appId, expression, to = "sql") =>
  request(`/apps/${encodeURIComponent(appId)}/expressions/translate`, { method: "POST", body: { expression, to } });
// Ayuda de IA (máx. 500 caracteres): {ok, expression, explanation, value?, sample?} | {ok:false, message}.
export const assistExpression = (appId, kind, prompt, current) =>
  request(`/apps/${encodeURIComponent(appId)}/expressions/assist`, { method: "POST", body: { kind, prompt, current: current || undefined } });
// Script de carga SQL ⇄ sintaxis anterior (sin guardar): {text, language}.
export const convertScript = (appId, text, to = "sql") =>
  request(`/apps/${encodeURIComponent(appId)}/script/convert`, { method: "POST", body: { text, to } });

/* ----------------------- Elementos maestros ----------------------- */
export const listMasterItems = (appId) =>
  request(`/apps/${encodeURIComponent(appId)}/master-items`);
export const createMasterItem = (appId, item) =>
  request(`/apps/${encodeURIComponent(appId)}/master-items`, { method: "POST", body: item });
export const updateMasterItem = (appId, itemId, item) =>
  request(`/apps/${encodeURIComponent(appId)}/master-items/${encodeURIComponent(itemId)}`, {
    method: "PUT", body: item,
  });
export const deleteMasterItem = (appId, itemId) =>
  request(`/apps/${encodeURIComponent(appId)}/master-items/${encodeURIComponent(itemId)}`, {
    method: "DELETE",
  });
// Métrica certificada: {certified, note?} (requiere apps:publish).
export const certifyMasterItem = (appId, itemId, certified, note) =>
  request(`/apps/${encodeURIComponent(appId)}/master-items/${encodeURIComponent(itemId)}/certify`, {
    method: "POST", body: note ? { certified, note } : { certified },
  });
export const listMasterItemVersions = (appId, itemId) =>
  request(`/apps/${encodeURIComponent(appId)}/master-items/${encodeURIComponent(itemId)}/versions`);
export const restoreMasterItemVersion = (appId, itemId, version) =>
  request(`/apps/${encodeURIComponent(appId)}/master-items/${encodeURIComponent(itemId)}/versions/${encodeURIComponent(version)}/restore`, { method: "POST" });

/* ----------------------- Pregúntale a tus datos / De archivo a tablero ----------------------- */
export const askData = (appId, question) =>
  request(`/apps/${encodeURIComponent(appId)}/ask`, { method: "POST", body: { question } });
export const askSuggestions = (appId) => request(`/apps/${encodeURIComponent(appId)}/ask/suggestions`);
export const autoDashboard = (appId, opts = {}) =>
  request(`/apps/${encodeURIComponent(appId)}/auto-dashboard`, { method: "POST", body: opts });

/* ----------------------- Automatización: carga programada, alertas, salud ----------------------- */
const A = (appId) => `/apps/${encodeURIComponent(appId)}`;
export const getSchedule = (appId) => request(`${A(appId)}/schedule`);
export const saveSchedule = (appId, s) => request(`${A(appId)}/schedule`, { method: "PUT", body: s });
export const deleteSchedule = (appId) => request(`${A(appId)}/schedule`, { method: "DELETE" });
export const runScheduleNow = (appId) => request(`${A(appId)}/schedule/run`, { method: "POST" });
export const listReloadRuns = (appId, limit = 20) => request(`${A(appId)}/reload-runs?limit=${limit}`);
export const listAlerts = (appId) => request(`${A(appId)}/alerts`);
export const createAlert = (appId, a) => request(`${A(appId)}/alerts`, { method: "POST", body: a });
export const updateAlert = (appId, id, a) => request(`${A(appId)}/alerts/${encodeURIComponent(id)}`, { method: "PUT", body: a });
export const deleteAlert = (appId, id) => request(`${A(appId)}/alerts/${encodeURIComponent(id)}`, { method: "DELETE" });
export const checkAlert = (appId, id) => request(`${A(appId)}/alerts/${encodeURIComponent(id)}/check`, { method: "POST" });
export const getHealth = (appId) => request(`${A(appId)}/health`);
// Qué cambió · registros · ¿qué pasaría si…? · listas de acción · agente de guardia
export const explainChange = (appId, body) => request(`${A(appId)}/insights/explain`, { method: "POST", body });
// Cuadernos de análisis: SQL, perfil, Pareto/ABC, correlación, atípicos y notas.
export const listNotebooks = (appId) => request(`${A(appId)}/notebooks`);
export const getNotebook = (appId, id) => request(`${A(appId)}/notebooks/${encodeURIComponent(id)}`);
export const createNotebook = (appId, body) => request(`${A(appId)}/notebooks`, { method: "POST", body });
export const updateNotebook = (appId, id, body) => request(`${A(appId)}/notebooks/${encodeURIComponent(id)}`, { method: "PUT", body });
export const deleteNotebook = (appId, id) => request(`${A(appId)}/notebooks/${encodeURIComponent(id)}`, { method: "DELETE" });
export const notebookSchema = (appId) => request(`${A(appId)}/notebooks/schema`);
export const runNotebookCell = (appId, cell) => request(`${A(appId)}/notebooks/run`, { method: "POST", body: { cell } });
export const insightRows = (appId, body) => request(`${A(appId)}/insights/rows`, { method: "POST", body });
export const whatIf = (appId, body) => request(`${A(appId)}/insights/whatif`, { method: "POST", body });
export async function downloadRowsCsv(appId, body, filename) {
  const r = await fetch(`/api/v1${A(appId)}/insights/rows.csv`, { method: "POST", headers: { ...authHeader(), "Content-Type": "application/json" }, body: JSON.stringify({ ...body, filename }) });
  if (!r.ok) { let m = `Error ${r.status}`; try { m = (await r.json()).message || m; } catch {} throw new Error(m); }
  return saveBlob(await r.blob(), `${filename || "registros"}.csv`);
}
/** Descarga el agente gateway (zentra-gateway.zip) para instalarlo en el equipo o servidor del cliente. */
export async function downloadGatewayZip() {
  const r = await fetch("/api/v1/gateways/download", { headers: authHeader() });
  if (!r.ok) { let m = `Error ${r.status}`; try { m = (await r.json()).message || m; } catch {} throw new Error(m); }
  return saveBlob(await r.blob(), "zentra-gateway.zip");
}
export async function downloadActionCsv(appId, id, filename) {
  const r = await fetch(`/api/v1${A(appId)}/actions/${encodeURIComponent(id)}/export.csv`, { headers: authHeader() });
  if (!r.ok) throw new Error(`Error ${r.status}`);
  return saveBlob(await r.blob(), `${filename || "lista"}.csv`);
}
function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return blob.size;
}
export const listActions = (appId) => request(`${A(appId)}/actions`);
export const createAction = (appId, a) => request(`${A(appId)}/actions`, { method: "POST", body: a });
export const updateAction = (appId, id, a) => request(`${A(appId)}/actions/${encodeURIComponent(id)}`, { method: "PUT", body: a });
export const deleteAction = (appId, id) => request(`${A(appId)}/actions/${encodeURIComponent(id)}`, { method: "DELETE" });
export const runAction = (appId, id, send) => request(`${A(appId)}/actions/${encodeURIComponent(id)}/run`, { method: "POST", body: { send: !!send } });
export const getWatchdog = (appId) => request(`${A(appId)}/watchdog`);
export const saveWatchdog = (appId, w) => request(`${A(appId)}/watchdog`, { method: "PUT", body: w });
export const deleteWatchdog = (appId) => request(`${A(appId)}/watchdog`, { method: "DELETE" });
export const runWatchdog = (appId) => request(`${A(appId)}/watchdog/run`, { method: "POST" });

/* ----------------------- Automatizaciones por nodos ----------------------- */
export const flowCatalog = () => request("/flows/catalog");
export const flowTemplates = () => request("/flows/templates");
export const listFlows = () => request("/flows");
export const getFlow = (id) => request(`/flows/${encodeURIComponent(id)}`);
export const createFlow = (f) => request("/flows", { method: "POST", body: f });
export const updateFlow = (id, f) => request(`/flows/${encodeURIComponent(id)}`, { method: "PUT", body: f });
export const deleteFlow = (id) => request(`/flows/${encodeURIComponent(id)}`, { method: "DELETE" });
export const setFlowEnabled = (id, enabled) => request(`/flows/${encodeURIComponent(id)}/enabled`, { method: "POST", body: { enabled } });
export const runFlow = (id, data) => request(`/flows/${encodeURIComponent(id)}/run`, { method: "POST", body: data ? { data } : {} });
export const listFlowRuns = (id) => request(`/flows/${encodeURIComponent(id)}/runs?limit=30`);
export const getFlowRun = (id, runId) => request(`/flows/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}`);
export const rotateFlowWebhook = (id) => request(`/flows/${encodeURIComponent(id)}/webhook/rotate`, { method: "POST" });
export const listFlowCredentials = () => request("/flows/credentials");
export const createFlowCredential = (c) => request("/flows/credentials", { method: "POST", body: c });
export const updateFlowCredential = (id, c) => request(`/flows/credentials/${encodeURIComponent(id)}`, { method: "PUT", body: c });
export const deleteFlowCredential = (id) => request(`/flows/credentials/${encodeURIComponent(id)}`, { method: "DELETE" });
export const testFlowCredential = (id) => request(`/flows/credentials/${encodeURIComponent(id)}/test`, { method: "POST" });

/* ----------------------- Comentarios ----------------------- */
export const listComments = (appId, { sheetId, objectId } = {}) => {
  const q = new URLSearchParams();
  if (sheetId) q.set("sheetId", sheetId);
  if (objectId) q.set("objectId", objectId);
  return request(`/apps/${encodeURIComponent(appId)}/comments${q.toString() ? `?${q}` : ""}`);
};
export const createComment = (appId, comment) =>
  request(`/apps/${encodeURIComponent(appId)}/comments`, { method: "POST", body: comment });
export const resolveComment = (appId, commentId, resolved) =>
  request(`/apps/${encodeURIComponent(appId)}/comments/${encodeURIComponent(commentId)}`, { method: "PUT", body: { resolved } });
export const deleteComment = (appId, commentId) =>
  request(`/apps/${encodeURIComponent(appId)}/comments/${encodeURIComponent(commentId)}`, { method: "DELETE" });

/* ----------------------- Hojas ----------------------- */
export const listSheets = (appId) => request(`/apps/${encodeURIComponent(appId)}/sheets`);
export const createSheet = (appId, sheet) =>
  request(`/apps/${encodeURIComponent(appId)}/sheets`, { method: "POST", body: sheet });
export const updateSheet = (appId, sheetId, sheet) =>
  request(`/apps/${encodeURIComponent(appId)}/sheets/${encodeURIComponent(sheetId)}`, {
    method: "PUT", body: sheet,
  });
export const deleteSheet = (appId, sheetId) =>
  request(`/apps/${encodeURIComponent(appId)}/sheets/${encodeURIComponent(sheetId)}`, {
    method: "DELETE",
  });
export const setSheetVisibility = (appId, sheetId, visibility) =>
  request(`/apps/${encodeURIComponent(appId)}/sheets/${encodeURIComponent(sheetId)}/visibility`, {
    method: "PUT", body: { visibility },
  });

/* ----------------------- Colecciones ----------------------- */
export const listCollections = () => request("/collections");
export const createCollection = (collection) =>
  request("/collections", { method: "POST", body: collection });
export const deleteCollection = (id) =>
  request(`/collections/${encodeURIComponent(id)}`, { method: "DELETE" });
export const getCollection = (id) => request(`/collections/${encodeURIComponent(id)}`);
export const updateCollection = (id, patch) =>
  request(`/collections/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
export const addCollectionItem = (id, appId) =>
  request(`/collections/${encodeURIComponent(id)}/items`, { method: "POST", body: { app_id: appId } });
export const removeCollectionItem = (id, appId) =>
  request(`/collections/${encodeURIComponent(id)}/items/${encodeURIComponent(appId)}`, { method: "DELETE" });

/* ----------------------- Grupos de usuarios (administradores) ----------------------- */
export const listGroups = () => request("/users/groups");
export const createGroup = (group) => request("/users/groups", { method: "POST", body: group });
export const getGroup = (id) => request(`/users/groups/${encodeURIComponent(id)}`);
export const updateGroup = (id, patch) => request(`/users/groups/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
export const deleteGroup = (id) => request(`/users/groups/${encodeURIComponent(id)}`, { method: "DELETE" });
export const setGroupMembers = (id, userIds) =>
  request(`/users/groups/${encodeURIComponent(id)}/members`, { method: "PUT", body: { user_ids: userIds } });

/* ----------------------- Espacios (compartidos y gestionados) ----------------------- */
export const listSpaces = () => request("/spaces");
export const createSpace = (space) => request("/spaces", { method: "POST", body: space });
export const getSpace = (id) => request(`/spaces/${encodeURIComponent(id)}`);
export const updateSpace = (id, patch) => request(`/spaces/${encodeURIComponent(id)}`, { method: "PUT", body: patch });
export const deleteSpace = (id) => request(`/spaces/${encodeURIComponent(id)}`, { method: "DELETE" });
export const getSpaceMembers = (id) => request(`/spaces/${encodeURIComponent(id)}/members`);
/** members: [{principal_type:'user'|'group'|'all', principal_id ('*' para todos), roles:[...]}] */
export const setSpaceMembers = (id, members) =>
  request(`/spaces/${encodeURIComponent(id)}/members`, { method: "PUT", body: members });
export const spaceShareTargets = () => request("/spaces/share-targets");

/* ----------------------- Mover, publicar y duplicar apps ----------------------- */
/** Mueve una app entre Personal (spaceId = null) y un espacio compartido. */
export const moveAppToSpace = (appId, spaceId) =>
  request(`/apps/${encodeURIComponent(appId)}/space`, { method: "PUT", body: { space_id: spaceId || null } });
/** Publica en un espacio gestionado. body: {space_id, mode:'new'|'replace', target_app_id?, name?} */
export const publishApp = (appId, body) =>
  request(`/apps/${encodeURIComponent(appId)}/publish`, { method: "POST", body });
export const listPublications = (appId) => request(`/apps/${encodeURIComponent(appId)}/publications`);
export const duplicateApp = (appId, name) =>
  request(`/apps/${encodeURIComponent(appId)}/duplicate`, { method: "POST", body: name ? { name } : {} });

/* ----------------------- Asistente de IA (estrellita) ----------------------- */
// Transporte puro hacia /api/v1/ai/* (FEAT-001). El backend serializa el body y
// responde SIEMPRE 200 con {ok, message, agent}; nunca lanza 5xx. El frontend
// NUNCA ve credenciales AWS: todo pasa por el backend.
export const aiModelar = (appId, payload = {}) =>
  request("/ai/modelar", { method: "POST", body: { appId, ...payload } });
export const aiAnalizar = (appId, payload = {}) =>
  request("/ai/analizar", { method: "POST", body: { appId, ...payload } });
export const aiDisenar = (appId, payload = {}) =>
  request("/ai/disenar", { method: "POST", body: { appId, ...payload } });

/* ----------------------- Conexiones de datos ----------------------- */
export const listConnections = (appId) =>
  request(`/apps/${encodeURIComponent(appId)}/connections`);
export const createConnection = (appId, conn) =>
  request(`/apps/${encodeURIComponent(appId)}/connections`, { method: "POST", body: conn });
export const testConnection = (appId, conn) =>
  request(`/apps/${encodeURIComponent(appId)}/connections/test`, { method: "POST", body: conn });
// Carga REAL desde una conexión existente: materializa una tabla del modelo
// (mismo camino que subir un archivo). params opcional {tableName,table,query,key,object,limit}.
// Responde {ok, message, table:{id,name,rows,fields}} o {ok:false, message:<error real>}.
export const loadConnection = (appId, connId, params = {}) =>
  request(`/apps/${encodeURIComponent(appId)}/connections/${encodeURIComponent(connId)}/load`, { method: "POST", body: params });
// Big data: carga completa por segmentos en segundo plano; el avance se consulta con getBigLoad.
export const startBigLoad = (appId, connId, params = {}) =>
  request(`/apps/${encodeURIComponent(appId)}/connections/${encodeURIComponent(connId)}/big-load`, { method: "POST", body: params });
export const getBigLoad = (appId, jobId) => request(`/apps/${encodeURIComponent(appId)}/connections/big-loads/${encodeURIComponent(jobId)}`);
export const cancelBigLoad = (appId, jobId) => request(`/apps/${encodeURIComponent(appId)}/connections/big-loads/${encodeURIComponent(jobId)}`, { method: "DELETE" });

/* ---- Conexiones POR USUARIO (no ligadas a una app): crear, probar, editar, borrar y compartir ---- */
// Cada conexión es de quien la crea; solo ella/él y con quien la comparta la ven.
export const createConnectionGlobal = (conn) => request("/connections", { method: "POST", body: conn });
export const testConnectionGlobal = (conn) => request("/connections/test", { method: "POST", body: conn });
// Iniciar sesión con Microsoft (OneDrive / SharePoint): código para la página de Microsoft y consulta del estado.
export const microsoftAuthConfig = () => request("/connections/microsoft/config");
export const startMicrosoftAuth = () => request("/connections/microsoft/start", { method: "POST" });
export const verifyMicrosoftAuth = (authRef, code) => request("/connections/microsoft/verify", { method: "POST", body: { authRef, code } });
export const updateConnection = (connId, body) =>
  request(`/connections/${encodeURIComponent(connId)}`, { method: "PUT", body });
export const deleteConnectionGlobal = (connId) =>
  request(`/connections/${encodeURIComponent(connId)}`, { method: "DELETE" });
// Usuarios con quienes se puede compartir: [{id, name, email, role}]
export const connectionShareTargets = () => request("/connections/share-targets");

/* Gateways de datos (agente en la red del cliente, conexión saliente a ZENTRA). El token en claro solo llega al crear o regenerar. */
export const listGateways = () => request("/gateways");
export const createGateway = (name) => request("/gateways", { method: "POST", body: { name } });
export const renameGateway = (id, name) => request(`/gateways/${encodeURIComponent(id)}`, { method: "PUT", body: { name } });
export const regenerateGatewayToken = (id) => request(`/gateways/${encodeURIComponent(id)}/token`, { method: "POST" });
export const revokeGateway = (id) => request(`/gateways/${encodeURIComponent(id)}/revoke`, { method: "POST" });
export const deleteGateway = (id) => request(`/gateways/${encodeURIComponent(id)}`, { method: "DELETE" });
export const testGateway = (id) => request(`/gateways/${encodeURIComponent(id)}/test`, { method: "POST" });
export const shareConnection = (connId, userIds) =>
  request(`/connections/${encodeURIComponent(connId)}/shares`, { method: "PUT", body: { user_ids: userIds } });

/* ---- Notas para el agente (diccionario de datos por app) ---- */
export const getNotes = (appId) => request(`/apps/${encodeURIComponent(appId)}/notes`);
export const saveNotes = (appId, body) => request(`/apps/${encodeURIComponent(appId)}/notes`, { method: "PUT", body });
export const getNotesContext = (appId) => request(`/apps/${encodeURIComponent(appId)}/notes/context`);
export const suggestNotes = (appId, body = {}) => request(`/apps/${encodeURIComponent(appId)}/notes/suggest`, { method: "POST", body });

/* ---- Embedding (tableros incrustables con token) ---- */
export const listEmbeds = () => request("/embeds");
export const createEmbed = (body) => request("/embeds", { method: "POST", body });
export const updateEmbed = (id, body) => request(`/embeds/${encodeURIComponent(id)}`, { method: "PUT", body });
export const rotateEmbed = (id) => request(`/embeds/${encodeURIComponent(id)}/rotate`, { method: "POST" });
export const deleteEmbed = (id) => request(`/embeds/${encodeURIComponent(id)}`, { method: "DELETE" });

/* ---- Conexiones realizadas (todas las apps): stack con permisos ---- */
// [{id, name, connector, space, app_id, app_name, config(enmascarada), created_at}]
export const listAllConnections = () => request("/connections");

/* ----------------------- Cápsulas ----------------------- */
const C = (id) => `/capsules/${encodeURIComponent(id)}`;
export const listCapsules = () => request("/capsules");
export const getCapsule = (id) => request(C(id));
/** Desde la tabla de una app: {name, app_id, table, description?, tags?, color?, visibility?}. */
export const createCapsule = (body) => request("/capsules", { method: "POST", body });
/** Cápsula extraída de una conexión: {name, connection_id, params:{table|query|key, database?, mode?, limit?}, description?, tags?, color?, visibility?}. */
export const createCapsuleFromConnection = (body) => request("/capsules/from-connection", { method: "POST", body });
/** Desde un archivo CSV/Excel. */
export function uploadCapsule(file, { name, description, tags, color, visibility } = {}) {
  const f = new FormData();
  f.append("file", file);
  for (const [k, v] of Object.entries({ name, description, tags, color, visibility })) if (v) f.append(k, v);
  return request("/capsules/upload", { method: "POST", body: f, isForm: true });
}
export const updateCapsule = (id, body) => request(C(id), { method: "PUT", body });
export const deleteCapsule = (id) => request(C(id), { method: "DELETE" });
export const refreshCapsule = (id, body = {}) => request(`${C(id)}/refresh`, { method: "POST", body });
export function uploadCapsuleVersion(id, file, { propagate = true, message } = {}) {
  const f = new FormData();
  f.append("file", file);
  f.append("propagate", String(propagate));
  if (message) f.append("message", message);
  return request(`${C(id)}/upload`, { method: "POST", body: f, isForm: true });
}
export const capsulePreview = (id, { version = 0, limit = 50 } = {}) => request(`${C(id)}/preview?version=${version}&limit=${limit}`);
export const capsuleVersions = (id) => request(`${C(id)}/versions`);
/** Analiza sin cargar en una app: {group_by?, measures?, filters?, conditions?, fields?, sort?, order?, limit?, version?}. */
export const queryCapsule = (id, body = {}) => request(`${C(id)}/query`, { method: "POST", body });
export const restoreCapsuleVersion = (id, version, propagate = true) =>
  request(`${C(id)}/versions/${version}/restore`, { method: "POST", body: { propagate } });
export const capsuleAudience = (id) => request(`${C(id)}/audience`);
export const capsuleShareTargets = (id) => request(`${C(id)}/share-targets`);
/** people: [{user_id, access: "view"|"edit"}]; visibility: "private"|"org". */
export const shareCapsule = (id, people, visibility) =>
  request(`${C(id)}/shares`, { method: "PUT", body: visibility ? { people, visibility } : { people } });
export const certifyCapsule = (id, certified) => request(`${C(id)}/certify`, { method: "POST", body: { certified } });
export const loadCapsuleIntoApp = (appId, capsuleId, tableName) =>
  request(`/apps/${encodeURIComponent(appId)}/capsules/${encodeURIComponent(capsuleId)}/load`, { method: "POST", body: tableName ? { table_name: tableName } : {} });
/** Carga varias cápsulas en la app de una vez: items = [{id, table_name?}]. Devuelve {loaded, errors, script_note?, message}. */
export const loadCapsulesIntoApp = (appId, items) =>
  request(`/apps/${encodeURIComponent(appId)}/capsules/load`, { method: "POST", body: { capsules: items } });
export const appCapsules = (appId) => request(`/apps/${encodeURIComponent(appId)}/capsules`);
/** Descarga CSV o .pcap con la sesión (el enlace directo no lleva el token). */
export async function downloadCapsule(id, format = "csv", version = 0) {
  const res = await fetch(`${BASE}${C(id)}/download?format=${format}&version=${version}`, { headers: { ...authHeader() } });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message || `Error ${res.status}`);
  const cd = res.headers.get("content-disposition") || "";
  const m = /filename\*=UTF-8''([^;]+)|filename="?([^";]+)"?/i.exec(cd);
  const name = m ? decodeURIComponent(m[1] || m[2]) : `capsula.${format}`;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
// Explora objetos: { ok, level, items:[{name, type, schema?, columns?}] }. params {database?, prefix?}
export const browseConnection = (connId, params = {}) =>
  request(`/connections/${encodeURIComponent(connId)}/browse`, { method: "POST", body: params });
// Vista previa SIN materializar: { ok, columns, rows, total, script, message }
export const previewConnection = (connId, params = {}) =>
  request(`/connections/${encodeURIComponent(connId)}/preview`, { method: "POST", body: params });
// Re-aplica transformaciones a la muestra ya extraída: {params, columns, rows} -> {columns, rows, warnings, transformError?, script, sql}
export const transformConnection = (connId, body) =>
  request(`/connections/${encodeURIComponent(connId)}/transform`, { method: "POST", body });
// "Editar script": {script, columns, params} -> {ok, params (con transform), script, sql} | {ok:false, message}
export const parseLoadScript = (connId, body) =>
  request(`/connections/${encodeURIComponent(connId)}/parse-script`, { method: "POST", body });

/* ----------------------- Modelo lógico (Business Logic) ----------------------- */
const LM = (appId) => `/apps/${encodeURIComponent(appId)}/logical-model`;
export const getLogicalModel = (appId) => request(LM(appId));
export const putLogicalModel = (appId, doc) => request(LM(appId), { method: "PUT", body: doc });
export const resetLogicalModel = (appId) => request(`${LM(appId)}/reset`, { method: "POST", body: {} });
export const enableLogicalModel = (appId) => request(`${LM(appId)}/enable`, { method: "POST", body: {} });
export const disableLogicalModel = (appId) => request(`${LM(appId)}/disable`, { method: "POST", body: {} });
export const addHierarchy = (appId, h) => request(`${LM(appId)}/hierarchies`, { method: "POST", body: h });
export const updateHierarchy = (appId, id, h) => request(`${LM(appId)}/hierarchies/${encodeURIComponent(id)}`, { method: "PUT", body: h });
export const deleteHierarchy = (appId, id) => request(`${LM(appId)}/hierarchies/${encodeURIComponent(id)}`, { method: "DELETE" });
export const addLmGroup = (appId, g) => request(`${LM(appId)}/groups`, { method: "POST", body: g });
export const deleteLmGroup = (appId, id) => request(`${LM(appId)}/groups/${encodeURIComponent(id)}`, { method: "DELETE" });
export const addCalendarPeriod = (appId, p) => request(`${LM(appId)}/calendar-periods`, { method: "POST", body: p });
export const deleteCalendarPeriod = (appId, id) => request(`${LM(appId)}/calendar-periods/${encodeURIComponent(id)}`, { method: "DELETE" });

/* ----------------------- Laboratorio de ML ----------------------- */

/* ----------------------- Experimentos de ML (proceso independiente) ----------------------- */
export const listExperiments = () => request("/ml/experiments");
export const createExperiment = (body) => request("/ml/experiments", { method: "POST", body });
export const getExperiment = (id) => request(`/ml/experiments/${encodeURIComponent(id)}`);
export const updateExperiment = (id, body) => request(`/ml/experiments/${encodeURIComponent(id)}`, { method: "PUT", body });
export const deleteExperiment = (id) => request(`/ml/experiments/${encodeURIComponent(id)}`, { method: "DELETE" });
// { algorithm, params, label?, save? } -> resultado (+ runId si se guardó)
/** Repite la última ejecución (o runId) con los datos actuales de la app o la cápsula. */
export const retrainExperiment = (id, body = {}) => request(`/ml/experiments/${encodeURIComponent(id)}/retrain`, { method: "POST", body });
export const trainExperiment = (id, body) => request(`/ml/experiments/${encodeURIComponent(id)}/runs`, { method: "POST", body });
export const getExperimentRun = (id, runId) => request(`/ml/experiments/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}`);
export const deleteExperimentRun = (id, runId) => request(`/ml/experiments/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}`, { method: "DELETE" });
// "Asociar a": { appId?, sheetTitle? } -> { ok, appId, table:{id,name,rows,fields}, key, sheet:{id,title,objects}, message }
export const associateExperimentRun = (id, runId, body = {}) =>
  request(`/ml/experiments/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}/associate`, { method: "POST", body });

/* ----------------------- Extensiones («Gráficas personalizadas») ----------------------- */
// Extensiones de visualización de Qlik Sense (.zip con .qext + módulo AMD). Instalar y quitar es de administración.
export const listExtensions = () => request("/extensions");
export function uploadExtension(file) {
  const fd = new FormData();
  fd.append("file", file, file.name);
  return request("/extensions", { method: "POST", body: fd, isForm: true });
}
export const setExtensionEnabled = (id, enabled) => request(`/extensions/${encodeURIComponent(id)}`, { method: "PUT", body: { enabled } });
export const deleteExtension = (id) => request(`/extensions/${encodeURIComponent(id)}`, { method: "DELETE" });
