// conexiones.js — módulo Conexiones. Las conexiones son del USUARIO: se crean una vez y sirven en todos
// sus proyectos. Solo las ve quien las creó y con quien las comparta (ni siquiera el administrador ve las
// privadas de otros: contienen credenciales). Pueden crearlas quienes tienen el permiso `connections:manage`
// (administrador y desarrollador por defecto).
//
//  · Mis conexiones: propias y compartidas conmigo; probar, editar, compartir y eliminar.
//  · Catálogo: conectores agrupados por proveedor (AWS, Microsoft, Google, bases de datos, APIs, IA y MCP).
//  · Conectar un agente: configuración para que un agente de IA use ZENTRA por MCP.

import { renderNav, wireAppsButton, renderProfileMenu, svg } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import * as api from "./api.js";
import { makeModalHost } from "./conn-hub.js";
import { openConnectionWizard, PROVIDERS, GATEWAY_STATUS, connectorById, connectorTile, providerOf, isReady } from "./connections.js";
import { esc, norm, initials, fmtDate, toast, modal, confirmBox, copyText } from "./ui-kit.js";

if (!authService.isAuthenticated()) location.replace("index.html");
if (!authService.can("connections:manage")) location.replace("inicio.html");

const main = document.getElementById("main");
const st = { tab: "mias", conns: [], gws: [], gwError: "", q: "", prov: "", loading: true, error: "" };

async function load() {
  try { st.conns = await api.listAllConnections(); st.error = ""; } catch (e) { st.error = e.message; }
  await loadGateways();
  st.loading = false;
}

async function loadGateways() {
  try { st.gws = await api.listGateways(); st.gwError = ""; } catch (e) { st.gwError = e.message; }
}

/* ----------------------- Estructura ----------------------- */
function tabs() {
  const list = [["mias", "Mis conexiones", "plug"], ["gateways", "Gateways", "link"], ["catalogo", "Catálogo de conectores", "catalog"], ["agente", "Conectar un agente", "assist"]];
  return `<div class="cfg-tabs" role="tablist">${list.map(([id, label, ic]) =>
    `<button type="button" class="cfg-tab ${st.tab === id ? "on" : ""}" role="tab" aria-selected="${st.tab === id}" data-tab="${id}">${svg(ic)}<span>${label}</span></button>`).join("")}</div>`;
}

function render() {
  const body = { mias: miasView, gateways: gatewaysView, catalogo: catalogView, agente: agenteView }[st.tab]();
  main.innerHTML = `
    <div class="q-greeting"><h1>Conexiones</h1></div>
    <p class="cfg-sub">Conéctate una vez y úsalo en todos tus proyectos. Cada conexión es tuya: solo la ves tú y las personas con las que decidas compartirla.</p>
    ${tabs()}
    <div class="cfg-pane">${body}</div>`;
  wire();
}

/* =======================  MIS CONEXIONES  ======================= */
function visibleConns() {
  const q = norm(st.q);
  return st.conns.filter((c) => (!st.prov || providerOf(c.connector)?.id === st.prov)
    && (!q || norm(`${c.name} ${c.connector} ${c.space} ${c.owner_name}`).includes(q)));
}

/** Distintivo «vía gateway» de una conexión SQL Server que se ejecuta en la red del cliente. */
function gwChip(id) {
  const g = st.gws.find((x) => x.id === id);
  const s = g ? GATEWAY_STATUS[g.status] : null;
  return `<span class="cn-space" title="Se ejecuta en la red del cliente a través de este gateway"><span class="gw-dot ${g ? g.status : ""}"></span>vía ${esc(g ? g.name : "gateway eliminado")}${s ? " · " + esc(s.label) : ""}</span>`;
}

function connCard(c) {
  const meta = connectorById(c.connector);
  const shared = c.shared_with || [];
  const mine = c.mine !== false;
  const ready = isReady(c.connector);
  return `<article class="cn-card ${mine ? "" : "foreign"}" data-id="${esc(c.id)}">
    <div class="cn-card-top">
      ${connectorTile(c.connector, "lg")}
      <div class="cn-card-t"><h3 title="${esc(c.name)}">${esc(c.name)}</h3>
        <small>${esc(meta?.name || c.connector)} · ${esc(providerOf(c.connector)?.label || "")}</small></div>
      <i class="cn-badge ${ready ? "ready" : "soon"}" title="${ready ? "Conecta de verdad" : "Guarda la configuración; aún no se conecta"}">${ready ? "Disponible" : "Vista previa"}</i>
    </div>
    <div class="cn-card-meta">
      <span class="cn-owner ${mine ? "mine" : ""}">${mine ? svg("lock") + "Tuya" : svg("share") + "Compartida por " + esc(c.owner_name || "otro usuario")}</span>
      ${c.space ? `<span class="cn-space" title="Espacio">${esc(c.space)}</span>` : ""}
      ${c.config?.gatewayId ? gwChip(c.config.gatewayId) : ""}
    </div>
    ${mine ? `<div class="cn-shared">${shared.length
      ? `<div class="cn-avs">${shared.slice(0, 4).map((u) => `<span class="cfg-avatar sm" title="${esc(u.name)}">${esc(initials(u.name))}</span>`).join("")}</div>
         <span>Compartida con ${shared.length === 1 ? esc(shared[0].name) : shared.length + " personas"}</span>`
      : `<span class="cn-priv">${svg("lock")} Privada: solo tú la ves</span>`}</div>` : ""}
    <div class="cn-card-foot">
      <small>${esc(fmtDate(c.created_at, false))}</small>
      <div class="cfg-actions">
        <button type="button" class="cfg-icon" data-act="test" title="Probar conexión" aria-label="Probar ${esc(c.name)}">${svg("refresh")}</button>
        ${mine ? `<button type="button" class="cfg-icon" data-act="share" title="Compartir" aria-label="Compartir ${esc(c.name)}">${svg("share")}</button>
        <button type="button" class="cfg-icon" data-act="edit" title="Editar" aria-label="Editar ${esc(c.name)}">${svg("settings")}</button>
        <button type="button" class="cfg-icon danger" data-act="del" title="Eliminar" aria-label="Eliminar ${esc(c.name)}">${svg("trash")}</button>` : ""}
      </div>
    </div>
  </article>`;
}

function miasView() {
  if (st.loading) return `<p class="cfg-muted">Cargando conexiones…</p>`;
  if (st.error) return `<div class="cfg-card cfg-pad"><p class="cn-status err">${esc(st.error)}</p></div>`;
  const list = visibleConns();
  const mine = st.conns.filter((c) => c.mine !== false).length;
  const bar = `
    <div class="cfg-bar">
      <div class="cfg-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="cnQ" type="search" placeholder="Buscar por nombre, conector o espacio" value="${esc(st.q)}" aria-label="Buscar conexiones" /></div>
      <select id="cnProv" aria-label="Filtrar por proveedor"><option value="">Todos los proveedores</option>
        ${PROVIDERS.map((p) => `<option value="${p.id}" ${st.prov === p.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}</select>
      <span class="cfg-count">${list.length} de ${st.conns.length} · ${mine} tuyas</span>
      <button type="button" class="q-btn primary" id="cnNew">+ Nueva conexión</button>
    </div>`;
  if (!st.conns.length) {
    return bar + `<div class="cfg-card cn-empty">
      <div class="cn-empty-ic">${svg("plug")}</div>
      <h3>Aún no tienes conexiones</h3>
      <p>Crea una conexión a Amazon S3, Athena, una base de datos o una API y úsala en cualquiera de tus aplicaciones.</p>
      <button type="button" class="q-btn primary" id="cnNew2">+ Crear mi primera conexión</button></div>`;
  }
  if (!list.length) return bar + `<div class="cfg-card cn-empty"><p>Ninguna conexión coincide con el filtro.</p></div>`;
  // Agrupadas por proveedor para que sea fácil de recorrer.
  const groups = PROVIDERS.map((p) => ({ p, items: list.filter((c) => providerOf(c.connector)?.id === p.id) }))
    .concat([{ p: { id: "otros", label: "Otros", color: "#536C78" }, items: list.filter((c) => !providerOf(c.connector)) }])
    .filter((g) => g.items.length);
  return bar + groups.map((g) => `
    <section class="cn-group" style="--cn-c:${g.p.color}">
      <h2 class="cn-group-h"><span class="cn-prov-dot"></span>${esc(g.p.label)}<em>${g.items.length}</em></h2>
      <div class="cn-cards">${g.items.map(connCard).join("")}</div>
    </section>`).join("");
}

/* =======================  GATEWAYS  ======================= */
function ago(iso) {
  if (!iso) return "nunca";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return fmtDate(iso, false);
}

function gwCard(g) {
  const s = GATEWAY_STATUS[g.status] || { label: g.status, cls: "off" };
  const revoked = g.status === "revoked";
  return `<article class="cn-card gw-card ${g.status}" data-gw="${esc(g.id)}" style="--cn-c:${g.status === "online" ? "#1f9d6b" : "#8a94a6"}">
    <div class="cn-card-top">
      <span class="cn-tile lg" style="--cn-c:#216477">${svg("link")}</span>
      <div class="cn-card-t"><h3 title="${esc(g.name)}">${esc(g.name)}</h3>
        <small>${g.host ? esc(g.host) : "Aún no se ha conectado"}</small></div>
      <i class="cn-badge ${s.cls}"><span class="gw-dot ${g.status}"></span>${esc(s.label)}</i>
    </div>
    <dl class="gw-meta">
      <div><dt>Última señal</dt><dd>${esc(ago(g.last_seen_at))}</dd></div>
      <div><dt>Versión</dt><dd>${esc(g.version || "—")}</dd></div>
      <div><dt>Token</dt><dd><code>${esc(g.token_hint)}</code></dd></div>
      <div><dt>Conexiones</dt><dd>${g.connections}</dd></div>
    </dl>
    <div class="cn-card-foot">
      <small>${esc(fmtDate(g.created_at, false))}</small>
      <div class="cfg-actions">
        <button type="button" class="cfg-icon" data-gact="test" title="Probar el gateway" aria-label="Probar ${esc(g.name)}" ${revoked ? "disabled" : ""}>${svg("refresh")}</button>
        <button type="button" class="cfg-icon" data-gact="rename" title="Renombrar" aria-label="Renombrar ${esc(g.name)}">${svg("settings")}</button>
        <button type="button" class="cfg-icon" data-gact="token" title="Generar un token nuevo (el anterior deja de valer)" aria-label="Nuevo token de ${esc(g.name)}">${svg("key")}</button>
        <button type="button" class="cfg-icon" data-gact="revoke" title="Revocar: el gateway deja de poder conectarse" aria-label="Revocar ${esc(g.name)}" ${revoked ? "disabled" : ""}>${svg("lock")}</button>
        <button type="button" class="cfg-icon danger" data-gact="del" title="Eliminar" aria-label="Eliminar ${esc(g.name)}">${svg("trash")}</button>
      </div>
    </div>
  </article>`;
}

function gatewaysView() {
  if (st.loading) return `<p class="cfg-muted">Cargando gateways…</p>`;
  if (st.gwError) return `<div class="cfg-card cfg-pad"><p class="cn-status err">${esc(st.gwError)}</p></div>`;
  const bar = `<div class="cfg-bar">
      <span class="cfg-count">${st.gws.length} ${st.gws.length === 1 ? "gateway" : "gateways"} · ${st.gws.filter((g) => g.status === "online").length} en línea</span>
      <span style="flex:1"></span>
      <button type="button" class="q-btn primary" id="gwNew">+ Nuevo gateway</button></div>`;
  const how = `<p class="cfg-hint cn-cat-hint">Un <strong>gateway</strong> es un agente que instalas en un equipo de la red de tu cliente que ya llega al servidor de base de datos.
    Se conecta <strong>hacia ZENTRA</strong> (HTTPS saliente), así que no hay que abrir puertos ni crear VPN. ZENTRA le envía las consultas y él devuelve los datos.
    Después, al crear una conexión de <em>Microsoft SQL Server</em>, elige «Conectar vía gateway».</p>`;
  if (!st.gws.length) {
    return how + bar + `<div class="cfg-card cn-empty">
      <div class="cn-empty-ic">${svg("link")}</div>
      <h3>Aún no tienes gateways</h3>
      <p>Crea uno, copia su token y sigue los pasos de instalación en el equipo del cliente.</p>
      <button type="button" class="q-btn primary" id="gwNew2">+ Crear mi primer gateway</button></div>`;
  }
  return how + bar + `<div class="cn-cards">${st.gws.map(gwCard).join("")}</div>`;
}

/** Instrucciones de instalación con el token recién emitido (se muestra una sola vez). */
function tokenModal(name, token, regenerated) {
  // La dirección que verá el servidor del cliente: la de este ZENTRA. Si es http (sin certificado), el instalador
  // necesita -AllowInsecureHttp y lo avisa.
  const insecure = location.protocol === "http:" && !["localhost", "127.0.0.1"].includes(location.hostname);
  const cmd = `cd C:\\ZENTRA\\gateway\npowershell -ExecutionPolicy Bypass -File .\\install-service.ps1 -Url ${location.origin} -Token ${token}${insecure ? " -AllowInsecureHttp" : ""}`;
  const m = modal({
    title: regenerated ? `Token nuevo para «${name}»` : `Gateway «${name}» creado`,
    wide: true,
    body: `<p class="cn-status err" style="margin-top:0">Copia el token ahora: <strong>no se vuelve a mostrar</strong>. Si lo pierdes, genera uno nuevo.</p>
      <div class="cn-code"><button type="button" class="cn-code-copy" data-copy="tok">${svg("copy")} Copiar</button><pre><code id="gwTok">${esc(token)}</code></pre></div>
      <ol class="cn-steps">
        <li>En el servidor o equipo del cliente que llega al SQL Server, instala <strong>Node.js 18 o superior</strong> (<a href="https://nodejs.org" target="_blank" rel="noopener">nodejs.org</a>, versión LTS).</li>
        <li>Descarga el gateway y descomprímelo en <code>C:\\ZENTRA</code> (queda la carpeta <code>C:\\ZENTRA\\gateway</code>):
          <button type="button" class="q-btn sm" id="gwZip">${svg("download")} Descargar gateway (.zip)</button></li>
        <li>Abre PowerShell <strong>como administrador</strong> en ese servidor y pega estas dos líneas:</li>
      </ol>
      <div class="cn-code cn-code-wrap"><button type="button" class="cn-code-copy" data-copy="cmd">${svg("copy")} Copiar</button><pre><code id="gwCmd">${esc(cmd)}</code></pre></div>
      ${insecure ? `<p class="cn-note">Este ZENTRA se publica por <b>http</b>, sin cifrar: el token y los datos viajan en claro hasta el servidor. Por eso el comando lleva <code>-AllowInsecureHttp</code>. Cuando el servidor tenga https, reinstala el gateway sin esa opción.</p>` : ""}
      <p class="cfg-hint">En unos segundos el gateway aparece «En línea». El registro queda en <code>C:\\ZENTRA\\gateway\\logs\\gateway.log</code>.</p>`,
    actions: `<button type="button" class="q-btn primary" data-x>Listo</button>`,
  });
  m.el.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () =>
    copyText(m.el.querySelector(b.dataset.copy === "tok" ? "#gwTok" : "#gwCmd").textContent, "Copiado.")));
  m.el.querySelector("#gwZip").addEventListener("click", async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await api.downloadGatewayZip(); toast("Gateway descargado: zentra-gateway.zip"); }
    catch (err) { toast(err.message, "err"); }
    b.disabled = false;
  });
}

async function newGateway() {
  const m = modal({
    title: "Nuevo gateway",
    body: `<label class="ed-field"><span>Nombre del gateway <span class="cn-req">*</span></span>
      <input id="gwName" maxlength="80" placeholder="Oficina Bogotá – servidor SQL" /></label>
      <p class="cfg-hint">Usa un nombre que identifique la red o el cliente donde lo instalarás.</p><p class="cn-status" id="gwErr"></p>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="gwCreate">Crear gateway</button>`,
  });
  const input = m.el.querySelector("#gwName");
  setTimeout(() => input.focus(), 30);
  const go = async () => {
    const name = input.value.trim();
    const err = m.el.querySelector("#gwErr");
    if (!name) { err.textContent = "El nombre es obligatorio."; err.className = "cn-status err"; return; }
    try {
      const r = await api.createGateway(name);
      m.close();
      await loadGateways(); render();
      tokenModal(r.gateway.name, r.token, false);
    } catch (e) { err.textContent = e.message; err.className = "cn-status err"; }
  };
  m.el.querySelector("#gwCreate").addEventListener("click", go);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}

async function gatewayAction(g, act, btn) {
  if (act === "test") {
    btn.disabled = true;
    try {
      const r = await api.testGateway(g.id);
      toast(r.ok ? r.message : `«${g.name}»: ${r.message}`, r.ok ? undefined : "err");
    } catch (e) { toast(e.message, "err"); }
    btn.disabled = false;
    return;
  }
  if (act === "rename") {
    const m = modal({
      title: "Renombrar gateway",
      body: `<label class="ed-field"><span>Nombre del gateway <span class="cn-req">*</span></span>
        <input id="gwRename" maxlength="80" value="${esc(g.name)}" /></label><p class="cn-status" id="gwRenErr"></p>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="gwRenOk">Guardar</button>`,
    });
    const input = m.el.querySelector("#gwRename");
    setTimeout(() => input.select(), 30);
    const go = async () => {
      const name = input.value.trim();
      const err = m.el.querySelector("#gwRenErr");
      if (!name) { err.textContent = "El nombre es obligatorio."; err.className = "cn-status err"; return; }
      try { await api.renameGateway(g.id, name); m.close(); toast("Gateway renombrado."); await loadGateways(); render(); }
      catch (e) { err.textContent = e.message; err.className = "cn-status err"; }
    };
    m.el.querySelector("#gwRenOk").addEventListener("click", go);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    return;
  }
  if (act === "token") {
    const ok = await confirmBox({ title: "Generar token nuevo", message: `El token actual de <strong>${esc(g.name)}</strong> dejará de valer y habrá que actualizarlo en el equipo donde está instalado.`, okLabel: "Generar token", danger: true });
    if (!ok) return;
    try { const r = await api.regenerateGatewayToken(g.id); await loadGateways(); render(); tokenModal(g.name, r.token, true); } catch (e) { toast(e.message, "err"); }
    return;
  }
  if (act === "revoke") {
    const ok = await confirmBox({ title: "Revocar gateway", message: `<strong>${esc(g.name)}</strong> dejará de poder conectarse a ZENTRA de inmediato. Las conexiones que lo usan fallarán hasta que generes un token nuevo o elijas otro gateway.`, okLabel: "Revocar", danger: true });
    if (!ok) return;
    try { await api.revokeGateway(g.id); toast("Gateway revocado."); await loadGateways(); render(); } catch (e) { toast(e.message, "err"); }
    return;
  }
  if (act === "del") {
    const ok = await confirmBox({ title: "Eliminar gateway", message: `¿Eliminar <strong>${esc(g.name)}</strong>?${g.connections ? ` Hay ${g.connections} ${g.connections === 1 ? "conexión que lo usa y dejará" : "conexiones que lo usan y dejarán"} de poder conectarse.` : ""}`, okLabel: "Eliminar", danger: true });
    if (!ok) return;
    try { await api.deleteGateway(g.id); toast("Gateway eliminado."); await loadGateways(); render(); } catch (e) { toast(e.message, "err"); }
  }
}

/* =======================  CATÁLOGO  ======================= */
function catalogView() {
  // Los conectores en «Vista previa» (sin ejecutor real) solo los ve el administrador; el resto de roles ve solo los activos.
  const showPreview = authService.current()?.role === "admin";
  const intro = showPreview
    ? `<p class="cfg-hint cn-cat-hint">Elige un conector para crear una conexión. Los marcados <i class="cn-badge ready">Disponible</i> se conectan de verdad;
    los de <i class="cn-badge soon">Vista previa</i> guardan la configuración pero aún no abren la conexión (verás un aviso claro, nunca un resultado falso).</p>`
    : `<p class="cfg-hint cn-cat-hint">Elige un conector para crear una conexión.</p>`;
  return intro
    + PROVIDERS.map((p) => {
      const items = p.items.map(connectorById).filter(Boolean).filter((c) => showPreview || isReady(c.id));
      if (!items.length) return "";
      return `
    <section class="cn-prov cn-prov-big" style="--cn-c:${p.color}">
      <header class="cn-prov-h"><span class="cn-prov-dot"></span><strong>${esc(p.label)}</strong><small>${esc(p.hint)}</small></header>
      <div class="cn-tiles">${items.map((c) => `
        <button type="button" class="cn-pick" data-new="${c.id}">
          ${connectorTile(c.id)}
          <span class="cn-pick-t"><b>${esc(c.name)}</b><i class="cn-badge ${isReady(c.id) ? "ready" : "soon"}">${isReady(c.id) ? "Disponible" : "Vista previa"}</i></span>
        </button>`).join("")}</div>
    </section>`;
    }).join("");
}

/* =======================  CONECTAR UN AGENTE  ======================= */
function agenteView() {
  const base = location.origin;
  const cfg = JSON.stringify({
    mcpServers: {
      datasense: {
        command: "node",
        args: ["<ruta-al-proyecto>/mcp-server/dist/src/index.js"],
        env: { DATASENSE_BASE_URL: base, DATASENSE_USER: "tu-correo@empresa.com", DATASENSE_PASSWORD: "tu-contraseña" },
      },
    },
  }, null, 2);
  return `
    <div class="cfg-card cfg-pad cn-agent">
      <h3>${svg("assist")} Usa ZENTRA desde un agente de IA</h3>
      <p>ZENTRA incluye un servidor <strong>MCP</strong> (Model Context Protocol) con todas las acciones de la plataforma: crear aplicaciones, cargar datos,
        consultar, crear hojas, compartir conexiones, escribir notas para el agente y más. Cualquier agente compatible (Kiro, Claude, etc.) puede usarlo.</p>
      <ol class="cn-steps">
        <li>Compila el servidor una vez: <code>npm install &amp;&amp; npm run build</code> dentro de <code>mcp-server/</code>.</li>
        <li>Agrega este bloque a la configuración MCP de tu agente (en Kiro: <code>~/.kiro/settings/mcp.json</code>).</li>
        <li>Reconecta el servidor <code>datasense</code> desde el panel MCP del agente.</li>
      </ol>
      <div class="cn-code"><button type="button" class="cn-code-copy" id="cnCopyCfg">${svg("copy")} Copiar</button><pre><code>${esc(cfg)}</code></pre></div>
      <p class="cfg-hint">El agente entra con la cuenta que pongas en <code>DATASENSE_USER</code> y <strong>solo ve las conexiones de esa cuenta</strong> (propias y compartidas con ella).
        Para que un agente entienda tus datos, documenta las columnas en <a href="notas.html">Notas para agente</a>.</p>
    </div>
    <div class="cfg-card cfg-pad cn-agent">
      <h3>${svg("plug")} Que ZENTRA use un servidor MCP externo</h3>
      <p>También puedes registrar servidores MCP de otros (stdio o HTTP/SSE) como conexión para tenerlos guardados junto a tus demás conectores.</p>
      <div class="cn-tiles">${["mcp-stdio", "mcp-http"].map(connectorById).map((c) => `
        <button type="button" class="cn-pick" data-new="${c.id}">${connectorTile(c.id)}<span class="cn-pick-t"><b>${esc(c.name)}</b><i class="cn-badge soon">Vista previa</i></span></button>`).join("")}</div>
    </div>`;
}

/* ----------------------- Acciones ----------------------- */
let host = null;
function newConn(connector) {
  host = makeModalHost();
  openConnectionWizard(null, host, async (created) => {
    await load(); st.tab = "mias"; render();
    if (created?.id) flash(created.id);
  }, connector ? { connector } : {});
}
function flash(id) {
  const el = main.querySelector(`[data-id="${CSS.escape(id)}"]`);
  if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.classList.add("cn-flash"); setTimeout(() => el.classList.remove("cn-flash"), 2200); }
}

async function testConn(c, btn) {
  btn.disabled = true;
  try {
    const r = await api.browseConnection(c.id, {});
    if (r.ok) toast(`«${c.name}»: conexión correcta${r.items ? ` (${r.items.length} ${r.level === "database" ? "bases de datos" : "objetos"} visibles)` : ""}.`);
    else toast(`«${c.name}»: ${r.message || "no se pudo conectar."}`, "err");
  } catch (e) { toast(`«${c.name}»: ${e.message}`, "err"); }
  btn.disabled = false;
}

async function shareConn(c) {
  let targets = [];
  try { targets = await api.connectionShareTargets(); } catch (e) { toast(e.message, "err"); return; }
  const cur = new Set((c.shared_with || []).map((u) => u.user_id));
  const m = modal({
    title: `Compartir «${c.name}»`,
    body: `<p class="cfg-hint" style="margin-top:0">Quien reciba la conexión podrá <strong>usarla</strong> (explorar y cargar datos) en sus proyectos, pero no editarla, eliminarla ni compartirla. Tus credenciales no se muestran.</p>
      ${targets.length ? `<ul class="cn-targets">${targets.map((u) => `
        <li><label><input type="checkbox" value="${esc(u.id)}" ${cur.has(u.id) ? "checked" : ""}/>
          <span class="cfg-avatar sm">${esc(initials(u.name))}</span>
          <span class="cn-t-n"><b>${esc(u.name)}</b><small>${esc(u.email)}</small></span>
          <span class="cfg-role ${esc(u.role)}">${esc(u.role === "admin" ? "Administrador" : u.role === "editor" ? "Desarrollador" : u.role)}</span></label></li>`).join("")}</ul>`
        : `<p class="cfg-muted">No hay otras personas con permiso para usar conexiones. Un administrador puede dárselo en Configuración.</p>`}`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="cnShareOk" ${targets.length ? "" : "disabled"}>Guardar</button>`,
  });
  m.el.querySelector("#cnShareOk").addEventListener("click", async () => {
    const ids = [...m.el.querySelectorAll('input[type="checkbox"]:checked')].map((i) => i.value);
    try {
      await api.shareConnection(c.id, ids);
      m.close();
      toast(ids.length ? `Conexión compartida con ${ids.length} ${ids.length === 1 ? "persona" : "personas"}.` : "Conexión privada de nuevo.");
      await load(); render();
    } catch (e) { toast(e.message, "err"); }
  });
}

async function editConn(c) {
  host = makeModalHost();
  openConnectionWizard(null, host, async () => { await load(); render(); }, { connection: c });
}

async function delConn(c) {
  const n = (c.shared_with || []).length;
  const ok = await confirmBox({
    title: "Eliminar conexión",
    message: `¿Eliminar <strong>${esc(c.name)}</strong>?${n ? ` Dejará de estar disponible para las ${n} ${n === 1 ? "persona" : "personas"} con quien la compartiste.` : ""} Las tablas ya cargadas en tus aplicaciones no se borran.`,
    okLabel: "Eliminar", danger: true,
  });
  if (!ok) return;
  try { await api.deleteConnectionGlobal(c.id); toast("Conexión eliminada."); await load(); render(); } catch (e) { toast(e.message, "err"); }
}

function wire() {
  main.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", async () => {
    st.tab = b.dataset.tab; render();
    // El estado de un gateway cambia solo (en línea / desconectado): al entrar a la pestaña se pide de nuevo.
    if (st.tab === "gateways" && !st.loading) { await loadGateways(); if (st.tab === "gateways") render(); }
  }));
  main.querySelectorAll("[data-new]").forEach((b) => b.addEventListener("click", () => newConn(b.dataset.new)));
  const q = main.querySelector("#cnQ");
  if (q) q.addEventListener("input", () => {
    st.q = q.value; const pos = q.selectionStart; render();
    const nq = main.querySelector("#cnQ"); nq.focus(); nq.setSelectionRange(pos, pos);
  });
  const pv = main.querySelector("#cnProv");
  if (pv) pv.addEventListener("change", () => { st.prov = pv.value; render(); });
  main.querySelectorAll("#cnNew, #cnNew2").forEach((b) => b.addEventListener("click", () => newConn()));
  main.querySelectorAll(".cn-card [data-act]").forEach((b) => b.addEventListener("click", () => {
    const c = st.conns.find((x) => x.id === b.closest(".cn-card").dataset.id);
    if (!c) return;
    ({ test: () => testConn(c, b), share: () => shareConn(c), edit: () => editConn(c), del: () => delConn(c) })[b.dataset.act]();
  }));
  main.querySelectorAll("#gwNew, #gwNew2").forEach((b) => b.addEventListener("click", newGateway));
  main.querySelectorAll(".gw-card [data-gact]").forEach((b) => b.addEventListener("click", () => {
    const g = st.gws.find((x) => x.id === b.closest(".gw-card").dataset.gw);
    if (g) gatewayAction(g, b.dataset.gact, b);
  }));
  const cp = main.querySelector("#cnCopyCfg");
  if (cp) cp.addEventListener("click", () => copyText(main.querySelector(".cn-code code").textContent, "Configuración copiada."));
}

/* ----------------------- Arranque ----------------------- */
renderNav("nav", { active: "conexiones" });
wireAppsButton();
renderProfileMenu(authService);
render();
load().then(render);
// El estado de los gateways cambia solo (en línea / desconectado): se refresca cada 10 s mientras se mira esa pestaña
// y no hay ningún cuadro abierto.
setInterval(async () => {
  if (st.tab !== "gateways" || document.hidden || document.querySelector(".q-modal, .ui-modal, [role=dialog]")) return;
  await loadGateways(); render();
}, 10000);
