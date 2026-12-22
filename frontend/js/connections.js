// connections.js — creación y gestión de CONEXIONES DE DATOS estilo Qlik.
//
// Flujo (como en Qlik): "Crear conexión" → lista de conectores agrupada y
// buscable → formulario dinámico del conector elegido → "Probar conexión" →
// "Crear". Las conexiones creadas quedan listadas y se pueden eliminar.
//
// Los campos de Amazon Athena replican la documentación oficial de Qlik
// (AWS Region, Data source/catálogo, Database, Workgroup, credenciales IAM,
// ubicación de salida S3, etc.). Otros conectores (S3, Redshift, Postgres,
// MySQL, SQL Server, ODBC, REST) tienen sus campos típicos.

import * as api from "./api.js";
import { svg } from "./hub-nav.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* ---------------------------------------------------------------------------
   Catálogo de conectores (agrupado como en Qlik) + definición de sus campos.
   type: text | password | number | select | checkbox
   --------------------------------------------------------------------------- */
const F = (name, label, opts = {}) => ({ name, label, type: opts.type || "text", required: !!opts.required,
  placeholder: opts.placeholder || "", options: opts.options || null, value: opts.value, help: opts.help, min: opts.min, max: opts.max, html: opts.html });

const AWS_AUTH = [
  F("authType", "Autenticación", { type: "select", options: [["default","Credenciales por defecto"],["iam","Credenciales IAM"]], value: "default" }),
  F("accessKeyId", "Access Key ID", { placeholder: "AKIA…", help: "Requerido con credenciales IAM" }),
  F("secretKey", "Secret Key", { type: "password", help: "Requerido con credenciales IAM" }),
  F("sessionToken", "Session Token", { type: "password" }),
];
const OAUTH = [ F("authType", "Autenticación", { type: "select", options: [["oauth","OAuth 2.0"],["token","Token de acceso"]], value: "oauth" }),
  F("accessToken", "Token de acceso", { type: "password" }) ];

// Microsoft 365 (OneDrive / SharePoint) vía Microsoft Graph: aplicación registrada en Microsoft Entra ID.
const M365_GUIDE = `<details class="cn-guide"><summary>Cómo registrar la aplicación en Azure (Microsoft Entra ID)</summary>
  <ol>
    <li>Entra al <b>portal de Azure</b> → <b>Microsoft Entra ID</b> → <b>Registros de aplicaciones</b> → <b>Nuevo registro</b>. Ponle un nombre (por ejemplo «PROTHEO») y deja «Solo esta organización».</li>
    <li>En la página <b>Información general</b> copia el <b>Id. de aplicación (cliente)</b> y el <b>Id. de directorio (inquilino)</b>.</li>
    <li><b>Certificados y secretos</b> → <b>Nuevo secreto de cliente</b> → copia el <b>Valor</b> (solo se muestra una vez; no uses el «Id. de secreto»).</li>
    <li><b>Permisos de API</b> → <b>Agregar un permiso</b> → <b>Microsoft Graph</b> → <b>Permisos de aplicación</b> → marca <b>Files.Read.All</b> y <b>Sites.Read.All</b> (con <b>Sites.Selected</b> limitas el acceso a sitios concretos).</li>
    <li>Pulsa <b>Conceder consentimiento de administrador</b> (necesita un administrador global). Sin este paso Microsoft responde 403.</li>
    <li>Rellena el formulario. «Probar conexión» comprueba el token, la unidad y la carpeta.</li>
  </ol>
  <p>PROTHEO solo lee archivos (CSV, TSV, TXT y Excel). El secreto se guarda en el servidor y la interfaz nunca lo vuelve a mostrar (aparece enmascarado).</p></details>`;
const M365_APP = [
  F("tenantId", "ID de directorio (Tenant ID)", { required: true, placeholder: "00000000-0000-0000-0000-000000000000", help: "También sirve el dominio, por ejemplo empresa.onmicrosoft.com." }),
  F("clientId", "ID de aplicación (Client ID)", { required: true, placeholder: "00000000-0000-0000-0000-000000000000" }),
  F("clientSecret", "Secreto de cliente (Client Secret)", { type: "password", required: true, help: "El valor del secreto, no su ID." }),
];

export const CONNECTORS = {
  "Almacenamiento en la nube": [
    { id: "s3", name: "Amazon S3", icon: "s3", fields: [
      F("bucket", "Bucket", { required: true, placeholder: "mi-bucket" }),
      F("awsRegion", "Región AWS", { required: true, type: "select", options: AWS_REGIONS() }),
      F("prefix", "Prefijo / carpeta", { placeholder: "datos/ventas/" }), ...AWS_AUTH,
    ]},
    { id: "onedrive", name: "Microsoft OneDrive", icon: "cloud", fields: [
      F("guide", "", { type: "note", html: M365_GUIDE }),
      ...M365_APP,
      F("userPrincipalName", "Usuario (OneDrive personal de la organización)", { placeholder: "ana@empresa.com", help: "Correo del dueño del OneDrive. Alternativa: Drive ID o URL de un sitio de SharePoint (basta uno de los tres)." }),
      F("driveId", "Drive ID (opcional)", { placeholder: "b!AbC…", help: "Si lo indicas, tiene prioridad sobre el usuario." }),
      F("siteUrl", "URL del sitio de SharePoint (opcional)", { placeholder: "https://empresa.sharepoint.com/sites/datos" }),
      F("folder", "Carpeta inicial", { placeholder: "Documentos/Datos", help: "Opcional. Si la indicas, solo se podrá explorar y cargar lo que cuelga de ella." }),
    ]},
    { id: "sharepoint", name: "Microsoft SharePoint", icon: "cloud", fields: [
      F("guide", "", { type: "note", html: M365_GUIDE }),
      ...M365_APP,
      F("siteUrl", "URL del sitio", { required: true, placeholder: "https://empresa.sharepoint.com/sites/datos" }),
      F("library", "Biblioteca de documentos", { placeholder: "Documents", help: "Vacío = la biblioteca principal del sitio." }),
      F("folder", "Carpeta inicial", { placeholder: "General/Datos", help: "Opcional. Si la indicas, solo se podrá explorar y cargar lo que cuelga de ella." }),
    ]},
    { id: "gdrive", name: "Google Drive", icon: "cloud", fields: [
      F("folderId", "ID de carpeta", { placeholder: "1AbC…" }), ...OAUTH,
    ]},
    { id: "gcs", name: "Google Cloud Storage", icon: "cloud", fields: [
      F("bucket", "Bucket", { required: true }), F("serviceAccount", "Service Account (JSON)", { type: "password" }),
    ]},
    { id: "azureblob", name: "Azure Blob Storage", icon: "azure", fields: [
      F("account", "Cuenta de almacenamiento", { required: true }),
      F("container", "Contenedor", { required: true }), F("sasToken", "SAS Token", { type: "password" }),
    ]},
    { id: "dropbox", name: "Dropbox", icon: "cloud", fields: [ F("folder", "Carpeta"), ...OAUTH ]},
  ],
  "Bases de datos": [
    { id: "athena", name: "Amazon Athena", icon: "athena", fields: [
      F("awsRegion", "Región AWS", { required: true, type: "select", options: AWS_REGIONS() }),
      F("dataSource", "Data source (catálogo)", { required: true, placeholder: "AwsDataCatalog", value: "AwsDataCatalog" }),
      F("database", "Base de datos (schema)", { required: true, placeholder: "default" }),
      F("workgroup", "Workgroup", { required: true, placeholder: "primary", value: "primary" }),
      ...AWS_AUTH,
      F("s3Output", "Ubicación de salida S3", { placeholder: "s3://mi-bucket/athena-results/", help: "Necesaria si el workgroup no define salida" }),
      F("encryption", "Cifrado de salida", { type: "select", options: [["NOT_SET","Sin cifrado"],["SSE_S3","SSE-S3"],["SSE_KMS","SSE-KMS"],["CSE_KMS","CSE-KMS"]], value: "NOT_SET" }),
      F("queryTimeout", "Tiempo de espera (s)", { type: "number", value: 150 }),
    ]},
    { id: "redshift", name: "Amazon Redshift", icon: "redshift", fields: DB_FIELDS(5439) },
    { id: "rds", name: "Amazon RDS", icon: "db", fields: DB_FIELDS(5432) },
    { id: "dynamodb", name: "Amazon DynamoDB", icon: "db", fields: [
      F("awsRegion", "Región AWS", { required: true, type: "select", options: AWS_REGIONS() }),
      F("table", "Tabla"), ...AWS_AUTH ]},
    { id: "postgres", name: "PostgreSQL", icon: "db", fields: DB_FIELDS(5432) },
    { id: "mysql", name: "MySQL", icon: "db", fields: DB_FIELDS(3306) },
    { id: "sqlserver", name: "Microsoft SQL Server", icon: "db", fields: [
      F("gatewayId", "Conectar vía gateway", { type: "gateway" }),
      F("host", "Servidor (nombre o IP)", { required: true, placeholder: "10.0.0.5, servidor.empresa.com o SERVIDOR\\INSTANCIA", help: "Nombre o dirección IP. También se entiende SERVIDOR\\INSTANCIA o SERVIDOR,PUERTO." }),
      F("port", "Puerto", { type: "number", min: 1, max: 65535, placeholder: "1433", help: "Opcional: vacío = 1433 (o el de la instancia nombrada)." }),
      F("database", "Base de datos", { required: true }),
      F("authType", "Autenticación", { type: "select", options: [["sql", "SQL Server (usuario y contraseña)"], ["windows", "Windows (dominio, usuario y contraseña)"]], value: "sql" }),
      F("domain", "Dominio", { placeholder: "MIEMPRESA", help: "Solo para autenticación de Windows." }),
      F("username", "Usuario", { help: "Recomendado: un usuario de solo lectura (db_datareader)." }),
      F("password", "Contraseña", { type: "password" }),
      F("encrypt", "Cifrar la conexión (TLS)", { type: "checkbox", value: true }),
      F("trustServerCertificate", "Confiar en el certificado del servidor", { type: "checkbox", value: true }),
    ]},
    { id: "mariadb", name: "MariaDB", icon: "db", fields: DB_FIELDS(3306) },
    { id: "oracle", name: "Oracle", icon: "db", fields: DB_FIELDS(1521) },
    { id: "snowflake", name: "Snowflake", icon: "db", fields: [
      F("account", "Cuenta", { required: true, placeholder: "org-account" }),
      F("warehouse", "Warehouse", { required: true }), F("database", "Base de datos", { required: true }),
      F("schema", "Schema", { value: "PUBLIC" }), F("username", "Usuario"), F("password", "Contraseña", { type: "password" }) ]},
    { id: "bigquery", name: "Google BigQuery", icon: "db", fields: [
      F("project", "Proyecto GCP", { required: true }), F("dataset", "Dataset", { required: true }),
      F("serviceAccount", "Service Account (JSON)", { type: "password" }) ]},
    { id: "databricks", name: "Databricks", icon: "db", fields: [
      F("host", "Host", { required: true, placeholder: "adb-….azuredatabricks.net" }),
      F("httpPath", "HTTP Path", { required: true }), F("token", "Token", { type: "password", required: true }) ]},
    { id: "mongodb", name: "MongoDB", icon: "db", fields: [
      F("uri", "URI de conexión", { required: true, placeholder: "mongodb+srv://…" }), F("database", "Base de datos", { required: true }) ]},
    { id: "odbc", name: "ODBC (Direct Access)", icon: "odbc", fields: [
      F("dsn", "DSN", { required: true, placeholder: "MiOrigenODBC" }),
      F("username", "Usuario"), F("password", "Contraseña", { type: "password" }) ]},
  ],
  "APIs y web": [
    { id: "rest", name: "REST", icon: "rest", fields: [
      F("url", "URL", { required: true, placeholder: "https://api.ejemplo.com/datos" }),
      F("method", "Método", { type: "select", options: [["GET","GET"],["POST","POST"]], value: "GET" }),
      F("authHeader", "Cabecera de autorización", { placeholder: "Bearer …", type: "password" }) ]},
    { id: "graphql", name: "GraphQL", icon: "rest", fields: [
      F("url", "Endpoint", { required: true }), F("authHeader", "Autorización", { type: "password" }) ]},
    { id: "odata", name: "OData", icon: "rest", fields: [ F("url", "Service root URL", { required: true }) ]},
    { id: "webfile", name: "Archivo web (URL)", icon: "rest", fields: [
      F("url", "URL del archivo", { required: true, placeholder: "https://…/datos.csv" }) ]},
  ],
  "IA y analítica (AWS)": [
    { id: "bedrock", name: "Amazon Bedrock", icon: "ai", fields: [
      F("awsRegion", "Región AWS", { required: true, type: "select", options: AWS_REGIONS() }),
      F("model", "Modelo", { required: true, placeholder: "anthropic.claude-3-5-sonnet", help: "ID de modelo de Bedrock" }),
      F("mode", "API", { type: "select", options: [["converse","Converse API"],["invoke","InvokeModel"]], value: "converse" }),
      ...AWS_AUTH ]},
    { id: "sagemaker", name: "Amazon SageMaker", icon: "ai", fields: [
      F("endpoint", "Endpoint", { required: true }),
      F("awsRegion", "Región AWS", { required: true, type: "select", options: AWS_REGIONS() }), ...AWS_AUTH ]},
    { id: "comprehend", name: "Amazon Comprehend", icon: "ai", fields: [
      F("awsRegion", "Región AWS", { required: true, type: "select", options: AWS_REGIONS() }), ...AWS_AUTH ]},
    { id: "openai", name: "OpenAI", icon: "ai", fields: [
      F("apiKey", "API Key", { type: "password", required: true }), F("model", "Modelo", { value: "gpt-4o" }) ]},
    { id: "azureopenai", name: "Azure OpenAI", icon: "ai", fields: [
      F("endpoint", "Endpoint", { required: true }), F("apiKey", "API Key", { type: "password", required: true }),
      F("deployment", "Deployment") ]},
  ],
  "Agentes y herramientas (MCP)": [
    { id: "mcp-stdio", name: "Servidor MCP (stdio)", icon: "mcp", fields: [
      F("command", "Comando", { required: true, placeholder: "npx" }),
      F("args", "Argumentos", { placeholder: "-y @modelcontextprotocol/server-filesystem /ruta" }),
      F("env", "Variables de entorno", { placeholder: "KEY=valor; KEY2=valor2" }),
      F("help", "", { help: "MCP = Model Context Protocol. Expone herramientas/recursos de datos a agentes de IA." }) ]},
    { id: "mcp-http", name: "Servidor MCP (HTTP/SSE)", icon: "mcp", fields: [
      F("url", "URL del servidor", { required: true, placeholder: "https://mi-mcp.ejemplo.com/sse" }),
      F("authHeader", "Autorización", { type: "password", placeholder: "Bearer …" }) ]},
  ],
};

function DB_FIELDS(defaultPort) {
  return [
    F("host", "Host", { required: true, placeholder: "db.ejemplo.com" }),
    F("port", "Puerto", { required: true, type: "number", value: defaultPort }),
    F("database", "Base de datos", { required: true }),
    F("username", "Usuario"),
    F("password", "Contraseña", { type: "password" }),
    F("ssl", "Usar SSL", { type: "checkbox", value: true }),
  ];
}
function AWS_REGIONS() {
  return ["us-east-1","us-east-2","us-west-1","us-west-2","eu-west-1","eu-central-1","sa-east-1","ap-south-1"]
    .map((r) => [r, r]);
}

export function allConnectors() {
  const out = [];
  Object.entries(CONNECTORS).forEach(([group, items]) => items.forEach((c) => out.push({ ...c, group })));
  return out;
}
export const connectorById = (id) => allConnectors().find((c) => c.id === id) || null;

/* ---------------------------------------------------------------------------
   Proveedores: así se organiza el catálogo en la pantalla Conexiones y en el asistente.
   «ready» = conectores con ejecutor REAL en el servidor (probar, explorar y cargar datos).
   El resto guarda la configuración, pero al probar/cargar responde con un aviso honesto
   («Vista previa»): no finge conectarse.
   --------------------------------------------------------------------------- */
export const READY = new Set(["s3", "athena", "postgres", "mysql", "mariadb", "sqlserver", "oracle", "redshift", "webfile", "rest", "onedrive", "sharepoint"]);
export const isReady = (id) => READY.has(id);

export const PROVIDERS = [
  { id: "aws", label: "Amazon Web Services", hint: "Almacenamiento, bases de datos e IA de AWS", color: "#b8902a",
    items: ["s3", "athena", "redshift", "rds", "dynamodb", "bedrock", "sagemaker", "comprehend"] },
  { id: "microsoft", label: "Microsoft", hint: "SQL Server, OneDrive, SharePoint, Azure", color: "#1f5fbf",
    items: ["sqlserver", "onedrive", "sharepoint", "azureblob", "azureopenai"] },
  { id: "google", label: "Google", hint: "Drive, Cloud Storage y BigQuery", color: "#6b9ad8",
    items: ["gdrive", "gcs", "bigquery"] },
  { id: "db", label: "Bases de datos", hint: "PostgreSQL, MySQL, Oracle y más", color: "#1f5fbf",
    items: ["postgres", "mysql", "mariadb", "oracle", "snowflake", "databricks", "mongodb", "odbc"] },
  { id: "web", label: "APIs y archivos web", hint: "REST, GraphQL, OData, URL y Dropbox", color: "#1f5fbf",
    items: ["rest", "graphql", "odata", "webfile", "dropbox"] },
  { id: "ai", label: "IA y agentes (MCP)", hint: "OpenAI y servidores MCP para agentes", color: "#c46a2b",
    items: ["openai", "mcp-stdio", "mcp-http"] },
];

/** Glifo (nombre de icono de hub-nav) por conector. */
const GLYPH = {
  s3: "bucket", gcs: "bucket", azureblob: "bucket", athena: "analyze", redshift: "database", rds: "database", dynamodb: "database",
  bedrock: "predict", sagemaker: "predict", comprehend: "predict", openai: "predict", azureopenai: "predict",
  sqlserver: "database", postgres: "database", mysql: "database", mariadb: "database", oracle: "database",
  snowflake: "database", databricks: "database", mongodb: "database", odbc: "database", bigquery: "database",
  onedrive: "cloud", sharepoint: "cloud", gdrive: "cloud", dropbox: "cloud",
  rest: "api", graphql: "api", odata: "api", webfile: "link", "mcp-stdio": "plug", "mcp-http": "plug",
};
/** Estados de un gateway de datos (clase = color del distintivo `cn-badge`). */
export const GATEWAY_STATUS = {
  online: { label: "En línea", cls: "ready" },
  offline: { label: "Desconectado", cls: "off" },
  pending: { label: "Esperando conexión", cls: "soon" },
  revoked: { label: "Revocado", cls: "off" },
};
export const providerOf = (connectorId) => PROVIDERS.find((p) => p.items.includes(connectorId)) || null;

/** Icono cuadrado de color con el glifo del conector (se tiñe con el color del proveedor). */
export function connectorTile(connectorId, size = "") {
  const p = providerOf(connectorId);
  const color = p ? p.color : "#64748b";
  return `<span class="cn-tile ${size}" style="--cn-c:${color}">${svg(GLYPH[connectorId] || "plug")}</span>`;
}

/* ---------------------------------------------------------------------------
   Diálogo. `host` debe exponer openModal(title, bodyHTML, footHTML) -> modalEl,
   closeModal(), y toast(msg, kind). Devuelve el elemento del modal.

   · appId = null  → conexión del USUARIO (API /connections): es la forma normal.
   · appId = "..." → atajo del editor de carga (API /apps/{id}/connections): la conexión se crea
     igualmente a nombre del usuario; la app solo decide dónde se muestra.
   · opts.connection → modo EDICIÓN (PUT /connections/{id}); los secretos enmascarados se conservan.
   · opts.connector  → salta la lista y abre directamente el formulario de ese conector.
   --------------------------------------------------------------------------- */
export function openConnectionWizard(appId, host, onCreated, opts = {}) {
  const editing = opts.connection || null;
  let current = editing ? connectorById(editing.connector) : (opts.connector ? connectorById(opts.connector) : null);
  let space = (editing && editing.space) || host.space || "Personal";

  const testFn = (body) => (appId ? api.testConnection(appId, body) : api.testConnectionGlobal(body));
  const createFn = (body) => (appId ? api.createConnection(appId, body) : api.createConnectionGlobal(body));

  function renderPick(filter = "") {
    const q = filter.trim().toLowerCase();
    const sections = PROVIDERS.map((p) => {
      const vis = p.items.map(connectorById).filter((c) => c && (!q || c.name.toLowerCase().includes(q) || p.label.toLowerCase().includes(q)));
      if (!vis.length) return "";
      return `<section class="cn-prov" style="--cn-c:${p.color}">
        <header class="cn-prov-h"><span class="cn-prov-dot"></span><strong>${esc(p.label)}</strong><small>${esc(p.hint)}</small></header>
        <div class="cn-tiles">${vis.map((c) => `
          <button type="button" class="cn-pick" data-conn="${c.id}">
            ${connectorTile(c.id)}
            <span class="cn-pick-t"><b>${esc(c.name)}</b>
              <i class="cn-badge ${isReady(c.id) ? "ready" : "soon"}">${isReady(c.id) ? "Disponible" : "Vista previa"}</i></span>
          </button>`).join("")}</div>
      </section>`;
    }).join("");
    const body = `
      <label class="ed-field"><span>Espacio</span><input id="cnSpace" value="${esc(space)}" /></label>
      <input class="ed-ad-search" id="cnSearch" placeholder="Buscar fuentes de datos" value="${esc(filter)}" />
      <div class="cn-provs">${sections || `<p class="ed-muted">Sin resultados.</p>`}</div>`;
    const m = host.openModal("Crear conexión de datos", body, `<button class="ho-btn" data-close>Cancelar</button>`);
    const search = m.querySelector("#cnSearch");
    search.addEventListener("input", () => { space = m.querySelector("#cnSpace").value; renderPick(search.value); setTimeout(() => m.querySelector("#cnSearch")?.focus(), 0); });
    m.querySelectorAll("[data-conn]").forEach((b) => b.addEventListener("click", () => {
      space = m.querySelector("#cnSpace").value;
      current = connectorById(b.dataset.conn);
      renderForm();
    }));
  }

  function fieldHtml(f, saved) {
    const id = "cn_" + f.name;
    const req = f.required ? '<span class="cn-req">*</span>' : "";
    const has = saved && saved[f.name] !== undefined && saved[f.name] !== null;
    const val = has ? saved[f.name] : f.value;
    if (f.type === "select") {
      return `<label class="ed-field"><span>${esc(f.label)}${req}</span>
        <select id="${id}" data-field="${f.name}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(val) === String(v) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
        ${f.help ? `<small class="cn-help">${esc(f.help)}</small>` : ""}</label>`;
    }
    if (f.type === "note") return `<div class="cn-wide">${f.html}</div>`;
    if (f.type === "gateway") {
      // Las opciones se cargan al abrir el formulario (GET /gateways).
      return `<label class="ed-field cn-wide"><span>${esc(f.label)}</span>
        <select id="${id}" data-field="${f.name}" data-gateway="${esc(has && val ? val : "")}">
          <option value="">Directo desde PROTHEO (el servidor debe ser visible desde PROTHEO)</option></select>
        <small class="cn-help" id="cnGwHelp">Cargando gateways…</small></label>`;
    }
    if (f.type === "checkbox") {
      return `<label class="cn-check"><input type="checkbox" id="${id}" data-field="${f.name}" ${val === true || val === "true" ? "checked" : ""}/> ${esc(f.label)}</label>`;
    }
    return `<label class="ed-field"><span>${esc(f.label)}${req}</span>
      <input id="${id}" data-field="${f.name}" type="${f.type}" ${f.type === "number" ? `min="${f.min ?? ""}" max="${f.max ?? ""}" step="1" inputmode="numeric"` : ""} ${f.type === "password" ? 'autocomplete="new-password"' : ""} placeholder="${esc(f.placeholder)}" value="${val !== undefined && val !== null ? esc(val) : ""}" />
      ${f.help ? `<small class="cn-help">${esc(f.help)}</small>` : ""}</label>`;
  }

  /** Rellena el selector «Conectar vía gateway» con los gateways del usuario y su estado. */
  async function loadGatewayOptions(m) {
    const sel = m.querySelector("select[data-gateway]");
    if (!sel) return;
    const help = m.querySelector("#cnGwHelp");
    const wanted = sel.dataset.gateway;
    try {
      const list = await api.listGateways();
      list.filter((g) => g.status !== "revoked" || g.id === wanted).forEach((g) => {
        const o = document.createElement("option");
        o.value = g.id;
        o.textContent = `${g.name} · ${GATEWAY_STATUS[g.status]?.label || g.status}`;
        sel.appendChild(o);
      });
      sel.value = wanted && list.some((g) => g.id === wanted) ? wanted : "";
      help.textContent = list.length
        ? "Con un gateway, PROTHEO no se conecta al servidor: lo hace el agente instalado en la red del cliente."
        : "Aún no tienes gateways. Créalo en Conexiones → Gateways e instálalo en un equipo de la red del cliente.";
    } catch (e) {
      help.textContent = "No se pudieron cargar los gateways: " + e.message;
    }
  }

  function collect(m) {
    const config = {};
    m.querySelectorAll("[data-field]").forEach((el) => {
      config[el.dataset.field] = el.type === "checkbox" ? el.checked : (el.type === "password" ? el.value : el.value.trim());
    });
    return config;
  }

  /**
   * Comprueba el formulario ANTES de llamar al servidor. Devuelve el mensaje de error (y marca el campo) o null.
   * SQL Server: servidor sin esquema ni barras, puerto entero entre 1 y 65535 y usuario/contraseña si la autenticación los pide.
   */
  function validate(m, config) {
    m.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
    const bad = (name, msg) => {
      const el = m.querySelector(`[data-field="${name}"]`);
      if (el) { el.setAttribute("aria-invalid", "true"); el.focus(); }
      return msg;
    };
    const empty = (v) => String(v ?? "").trim() === "";
    const missing = current.fields.find((f) => f.required && f.type !== "checkbox" && empty(config[f.name]));
    if (missing) return bad(missing.name, `Falta «${missing.label}».`);
    if (current.id === "onedrive" && empty(config.userPrincipalName) && empty(config.driveId) && empty(config.siteUrl))
      return bad("userPrincipalName", "Indica de quién es el OneDrive: el correo del usuario, un Drive ID o la URL de un sitio de SharePoint.");
    if (current.id === "onedrive" || current.id === "sharepoint") {
      const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      if (!/^[A-Za-z0-9][A-Za-z0-9.-]{1,253}$/.test(config.tenantId)) return bad("tenantId", "El Tenant ID debe ser un GUID (o un dominio como empresa.onmicrosoft.com).");
      if (!guid.test(config.clientId)) return bad("clientId", "El Client ID debe ser un GUID como 00000000-0000-0000-0000-000000000000.");
      if (!empty(config.siteUrl) && !/^https:\/\/[A-Za-z0-9-]+\.sharepoint\.com(\/.*)?$/.test(config.siteUrl.trim()))
        return bad("siteUrl", "La URL del sitio debe ser https://<empresa>.sharepoint.com/sites/<sitio>.");
    }
    if (current.id === "sqlserver") {
      const host = String(config.host);
      if (/\s/.test(host) || /[/]|:\/\//.test(host)) return bad("host", "El servidor debe ser un nombre o una IP, sin espacios, «http://» ni barras. Ejemplos: 10.0.0.5, SERVIDOR\\INSTANCIA, servidor,1435.");
      if (!empty(config.port)) {
        const p = Number(config.port);
        if (!Number.isInteger(p) || p < 1 || p > 65535) return bad("port", "El puerto debe ser un número entero entre 1 y 65535 (SQL Server usa 1433 por defecto).");
      }
      if (empty(config.username)) return bad("username", config.authType === "windows" ? "Con autenticación de Windows indica el usuario." : "Indica el usuario de SQL Server.");
      // En edición la contraseña guardada llega enmascarada y se conserva; al crear es obligatoria.
      if (empty(config.password) && !editing) return bad("password", "Indica la contraseña del usuario.");
      if (config.authType === "windows" && empty(config.domain)) return bad("domain", "Con autenticación de Windows indica el dominio (por ejemplo MIEMPRESA).");
    }
    return null;
  }

  /** Muestra u oculta lo que depende de otra opción y ajusta la ayuda del servidor según haya gateway o no. */
  function syncSqlServer(m) {
    if (current.id !== "sqlserver") return;
    const auth = m.querySelector('[data-field="authType"]');
    const dom = m.querySelector('[data-field="domain"]');
    if (auth && dom) dom.closest("label").style.display = auth.value === "windows" ? "" : "none";
    const gw = m.querySelector('[data-field="gatewayId"]');
    const help = m.querySelector('[data-field="host"]')?.closest("label")?.querySelector(".cn-help");
    if (help) {
      help.textContent = gw && gw.value
        ? "Escríbelo tal como lo ve el equipo del gateway (IP o nombre de la red del cliente; «localhost» si el SQL Server está en ese mismo equipo)."
        : "Nombre o dirección IP visible desde PROTHEO. También se entiende SERVIDOR\\INSTANCIA o SERVIDOR,PUERTO.";
    }
  }

  function renderForm() {
    const saved = editing ? editing.config || {} : null;
    const notReady = !isReady(current.id);
    const body = `
      ${editing ? "" : `<button class="cn-back" id="cnBack">‹ Elegir otro conector</button>`}
      <div class="cn-form-head">${connectorTile(current.id, "lg")}<div><strong>${esc(current.name)}</strong>
        <small>${esc(providerOf(current.id)?.label || "")}</small></div>
        <i class="cn-badge ${notReady ? "soon" : "ready"}">${notReady ? "Vista previa" : "Disponible"}</i></div>
      ${notReady ? `<p class="cn-note">Este conector guarda su configuración, pero todavía no se conecta de verdad: al probar o cargar datos verás un aviso en lugar de un resultado falso.</p>` : ""}
      <label class="ed-field"><span>Nombre de la conexión <span class="cn-req">*</span></span>
        <input id="cnName" value="${esc(editing ? editing.name : `${current.name} - ${space}`)}" /></label>
      <div class="cn-fields">${current.fields.map((f) => fieldHtml(f, saved)).join("")}</div>
      ${editing ? `<p class="cn-help">Los secretos guardados se muestran enmascarados: déjalos como están para conservarlos.</p>` : ""}
      <p class="cn-status" id="cnStatus"></p>`;
    const foot = `<button class="ho-btn" data-close>Cancelar</button>
      <button class="ho-btn" id="cnTest">Probar conexión</button>
      <button class="ho-btn primary" id="cnCreate">${editing ? "Guardar cambios" : "Crear"}</button>`;
    const m = host.openModal((editing ? "Editar conexión · " : "Crear conexión · ") + current.name, body, foot);
    const back = m.querySelector("#cnBack");
    if (back) back.addEventListener("click", () => renderPick());
    loadGatewayOptions(m).then(() => syncSqlServer(m));
    syncSqlServer(m);
    m.querySelectorAll('[data-field="authType"], [data-field="gatewayId"]').forEach((el) => el.addEventListener("change", () => syncSqlServer(m)));
    m.querySelectorAll("[data-field]").forEach((el) => el.addEventListener("input", () => el.removeAttribute("aria-invalid")));

    const statusEl = m.querySelector("#cnStatus");
    const setStatus = (msg, ok) => { statusEl.textContent = msg; statusEl.className = "cn-status " + (ok ? "ok" : "err"); };
    const testBtn = m.querySelector("#cnTest");
    const createBtn = m.querySelector("#cnCreate");

    testBtn.addEventListener("click", async () => {
      const config = collect(m);
      const problem = validate(m, config);
      if (problem) { setStatus(problem, false); return; }
      if (editing && (current.id === "onedrive" || current.id === "sharepoint") && config.clientSecret === "••••••") {
        setStatus("El secreto guardado está oculto. Para probarlo, guarda los cambios y usa el botón «Probar» de la tarjeta, o escribe el secreto otra vez.", false);
        return;
      }
      const viaGw = current.id === "sqlserver" && config.gatewayId;
      testBtn.disabled = createBtn.disabled = true;
      setStatus(viaGw ? "Probando a través del gateway… (puede tardar hasta 30 s)" : "Probando… (puede tardar hasta 15 s)", true);
      try {
        // r.message refleja el resultado REAL de /test (ok real o error real de AWS/JDBC).
        const r = await testFn({ connector: current.id, config });
        let msg = r.message || (r.ok ? "Conexión correcta." : "No se pudo conectar.");
        if (r.details && typeof r.details === "object") {
          const extra = Object.entries(r.details)
            .filter(([, v]) => v !== null && v !== undefined && v !== "" && !msg.includes(String(v)))
            .map(([k, v]) => `${k}: ${v}`).join(" · ");
          if (extra) msg += "  (" + extra + ")";
        }
        setStatus(msg, r.ok);
      } catch (e) { setStatus("Error: " + e.message, false); }
      testBtn.disabled = createBtn.disabled = false;
    });

    createBtn.addEventListener("click", async () => {
      const name = m.querySelector("#cnName").value.trim();
      if (!name) { setStatus("El nombre es obligatorio.", false); m.querySelector("#cnName").focus(); return; }
      const problem = validate(m, collect(m));
      if (problem) { setStatus(problem, false); return; }
      createBtn.disabled = testBtn.disabled = true;
      try {
        let saved2;
        if (editing) {
          saved2 = await api.updateConnection(editing.id, { name, space, config: collect(m) });
          host.toast(`Conexión "${saved2.name}" actualizada.`);
        } else {
          saved2 = await createFn({ name, connector: current.id, space, config: collect(m) });
          host.toast(`Conexión "${saved2.name}" creada.`);
        }
        host.closeModal();
        onCreated && onCreated(saved2);
      } catch (e) { setStatus("Error: " + e.message, false); createBtn.disabled = testBtn.disabled = false; }
    });
  }

  if (current) renderForm(); else renderPick();
}
