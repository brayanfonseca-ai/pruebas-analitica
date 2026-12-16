// capsulas.js — módulo Cápsulas: tablas ya extraídas y preparadas, guardadas en formato columnar comprimido (.pcap),
// que cualquier app carga sin volver a la fuente. Cada cápsula es de quien la crea; la comparte con personas
// (ver o editar) o la abre a toda la organización. La página muestra la galería de tarjetas, el detalle (resumen y
// linaje, esquema, datos, versiones, acceso y uso) y los asistentes para crear, actualizar, usar en una app y compartir.

import { renderNav, wireAppsButton, renderProfileMenu, svg } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import * as api from "./api.js";
import { esc, norm, initials, fmtDate, toast, modal, confirmBox, copyText } from "./ui-kit.js";
import { checkDataFile, DATA_ACCEPT } from "./upload-file.js";

/** Las cápsulas guardan la tabla entera en memoria: tope de 50 MB (las apps admiten 1 GB). */
const CAPSULE_MAX_BYTES = 50 * 1024 * 1024;

if (!authService.isAuthenticated()) location.replace("index.html");
if (!authService.can("capsules:view")) location.replace("inicio.html");

const main = document.getElementById("main");
const canCreate = authService.can("capsules:create");
const canCertify = authService.can("business:certify");
const canConn = authService.can("connections:use");
const st = { caps: [], apps: [], filter: "all", q: "", tag: "", sort: "recent", loading: true, error: "", open: null, tab: "resumen" };

const ACCENTS = ["#1f5fbf", "#6b9ad8", "#6b9ad8", "#1f5fbf", "#b8902a", "#d98a8a", "#d98a8a", "#1f5fbf"];
const TYPE = { number: ["Número", "num"], date: ["Fecha", "date"], text: ["Texto", "txt"] };

/* =========================== utilidades =========================== */
const n0 = (v) => Number(v || 0).toLocaleString("es");
function bytes(b) {
  b = Number(b || 0);
  if (b < 1024) return `${b} B`;
  const u = ["KB", "MB", "GB"]; let i = -1;
  do { b /= 1024; i++; } while (b >= 1024 && i < u.length - 1);
  return `${b.toLocaleString("es", { maximumFractionDigits: b < 10 ? 1 : 0 })} ${u[i]}`;
}
function ago(iso) {
  if (!iso) return "nunca";
  const s = (Date.now() - new Date(iso)) / 1000;
  if (s < 60) return "hace un momento";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  const d = Math.round(s / 86400);
  return d === 1 ? "ayer" : `hace ${d} días`;
}
/** Frescura: 1 recién actualizada → 0 a los 7 días; color verde / ámbar / rojo. */
function fresh(iso) {
  const h = iso ? (Date.now() - new Date(iso)) / 3.6e6 : 1e9;
  return { k: Math.max(0, 1 - h / 168), cls: h < 24 ? "ok" : h < 72 ? "warn" : "old" };
}
const accentOf = (c) => c.color || ACCENTS[[...String(c.id)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % ACCENTS.length];
/** Icono de la cápsula en el mismo cuadro de color que usan los conectores (.cn-tile). */
const tile = (c, size = "lg") => `<span class="cn-tile ${size}" style="--cn-c:${accentOf(c)}">${svg("capsule")}</span>`;
function dna(schema, max = 42) {
  const cols = schema || [];
  if (!cols.length) return `<div class="cap-dna empty"><span>Sin columnas</span></div>`;
  const step = Math.ceil(cols.length / max);
  const segs = [];
  for (let i = 0; i < cols.length; i += step) {
    const grp = cols.slice(i, i + step);
    const t = grp[0].type in TYPE ? grp[0].type : "text";
    segs.push(`<i class="${TYPE[t][1]}" title="${esc(grp.map((g) => `${g.name} · ${TYPE[g.type]?.[0] || "Texto"}`).join("\n"))}"></i>`);
  }
  const cnt = (t) => cols.filter((c) => (c.type || "text") === t).length;
  return `<div class="cap-dna" aria-label="Columnas: ${cnt("text")} de texto, ${cnt("number")} numéricas, ${cnt("date")} de fecha">${segs.join("")}</div>`;
}
function visBadge(c) {
  const shared = c.audience ? c.audience.shared_with.length : c.shared_count || 0;
  if (!c.mine) return `<span class="cn-owner">${svg("share")}De ${esc(c.owner_name || "otra persona")}</span>`;
  if (c.visibility === "org") return `<span class="cn-owner mine">${svg("users")}Toda la organización</span>`;
  return `<span class="cn-owner mine">${svg("lock")}${shared ? `Tuya · compartida con ${shared}` : "Tuya · privada"}</span>`;
}
const accessLabel = (a) => ({ manage: "Dueño", edit: "Puede editar", view: "Solo lectura" }[a] || a);

const CONNECTOR_NAMES = { athena: "Amazon Athena", s3: "Amazon S3", postgres: "PostgreSQL", mysql: "MySQL", mariadb: "MariaDB", sqlserver: "SQL Server",
  oracle: "Oracle", redshift: "Amazon Redshift", webfile: "Archivo web", rest: "API REST" };
const connLabel = (k) => CONNECTOR_NAMES[k] || k || "Conexión";
/** Origen de la cápsula en una línea: «Conexión · Athena prod › ventas.pedidos», «Archivo · datos.csv» o «App › tabla». */
function sourceText(c) {
  if (c.source_kind === "upload") return `Archivo · ${c.source_table || ""}`;
  if (c.source_kind === "connection") return `Conexión · ${c.source_conn_name || "eliminada"} › ${c.source_table || ""}`;
  return `${c.source_app_name || "App eliminada"} › ${c.source_table || ""}`;
}

/* =========================== datos =========================== */
async function load() {
  try {
    const [caps, apps] = await Promise.all([api.listCapsules(), api.listApps().catch(() => [])]);
    st.caps = caps; st.apps = apps; st.error = "";
  } catch (e) { st.error = e.message; }
  st.loading = false;
}

function visible() {
  const q = norm(st.q);
  let list = st.caps.filter((c) => (st.filter === "all"
      || (st.filter === "mine" && c.mine) || (st.filter === "shared" && !c.mine && c.visibility !== "org")
      || (st.filter === "org" && c.visibility === "org") || (st.filter === "certified" && c.certified))
    && (!st.tag || (c.tags || []).includes(st.tag))
    && (!q || norm(`${c.name} ${c.description} ${(c.tags || []).join(" ")} ${c.source_app_name || ""} ${c.source_conn_name || ""} ${c.source_table || ""} ${c.owner_name || ""}`).includes(q)));
  const by = { recent: (a, b) => String(b.refreshed_at || b.updated_at).localeCompare(String(a.refreshed_at || a.updated_at)),
    name: (a, b) => a.name.localeCompare(b.name, "es"), rows: (a, b) => b.rows - a.rows, size: (a, b) => b.size_bytes - a.size_bytes,
    used: (a, b) => (b.used_by || 0) - (a.used_by || 0) }[st.sort];
  return list.sort(by);
}

/* =========================== galería =========================== */
const FILTERS = [["all", "Todas", "capsule"], ["mine", "Mías", "lock"], ["shared", "Compartidas conmigo", "share"], ["org", "Organización", "users"], ["certified", "Certificadas", "check"]];
const SORTS = [["recent", "Más recientes"], ["name", "Nombre"], ["rows", "Más filas"], ["size", "Más pesadas"], ["used", "Más usadas"]];
const inFilter = (c, f) => f === "all" || (f === "mine" && c.mine) || (f === "shared" && !c.mine && c.visibility !== "org")
  || (f === "org" && c.visibility === "org") || (f === "certified" && c.certified);

function render() {
  main.innerHTML = `
    <div class="q-greeting"><h1>Cápsulas</h1></div>
    <p class="cfg-sub">Prepara una tabla una sola vez, guárdala comprimida y úsala en todas tus apps sin volver a la fuente. Cada cápsula conserva sus versiones y tú decides quién la ve.</p>
    <div class="cfg-tabs" role="tablist">${FILTERS.map(([k, l, ic]) => {
      const n = st.caps.filter((c) => inFilter(c, k)).length;
      return `<button type="button" class="cfg-tab ${st.filter === k ? "on" : ""}" role="tab" aria-selected="${st.filter === k}" data-filter="${k}">${svg(ic)}<span>${l}</span>${st.loading ? "" : `<em class="cap-n">${n}</em>`}</button>`;
    }).join("")}</div>
    <div class="cfg-pane">${body()}</div>`;
  wire();
}

function bar(list) {
  const tags = [...new Set(st.caps.flatMap((c) => c.tags || []))].sort();
  const rows = list.reduce((s, c) => s + (c.rows || 0), 0);
  const saved = list.reduce((s, c) => s + Math.max(0, (c.raw_bytes || 0) - (c.size_bytes || 0)), 0);
  return `<div class="cfg-bar">
      <div class="cfg-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="capQ" type="search" placeholder="Buscar por nombre, etiqueta, app o dueño" value="${esc(st.q)}" aria-label="Buscar cápsulas"/></div>
      <select id="capSort" aria-label="Ordenar">${SORTS.map(([k, l]) => `<option value="${k}" ${st.sort === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      ${tags.length ? `<select id="capTag" aria-label="Filtrar por etiqueta"><option value="">Todas las etiquetas</option>${tags.map((t) => `<option value="${esc(t)}" ${st.tag === t ? "selected" : ""}>#${esc(t)}</option>`).join("")}</select>` : ""}
      <span class="cfg-count">${list.length} de ${st.caps.length} · ${n0(rows)} filas · ${bytes(saved)} ahorrados</span>
      ${canCreate ? `<button type="button" class="q-btn primary" id="capNew">+ Nueva cápsula</button>` : ""}
    </div>`;
}

function body() {
  if (st.loading) return `<p class="cfg-muted">Cargando cápsulas…</p>`;
  if (st.error) return `<div class="cfg-card cfg-pad"><p class="cn-status err">${esc(st.error)}</p></div>`;
  const list = visible();
  if (!st.caps.length) return bar(list) + `<div class="cfg-card cn-empty">
      <div class="cn-empty-ic">${svg("capsule")}</div>
      <h3>Aún no tienes cápsulas</h3>
      <p>Una cápsula guarda una tabla lista para usar: desde una de tus apps, un archivo Excel o CSV, o una conexión como Athena.
        Después puedes analizarla, compartirla y usarla en cualquier app sin volver a prepararla.</p>
      ${canCreate ? `<button type="button" class="q-btn primary" id="capNew2">+ Crear mi primera cápsula</button>` : `<p class="cfg-muted">Cuando alguien comparta una cápsula contigo aparecerá aquí.</p>`}
    </div>`;
  if (!list.length) return bar(list) + `<div class="cfg-card cn-empty"><p>Ninguna cápsula coincide con el filtro.</p></div>`;
  return bar(list) + `<div class="cn-cards">${list.map(card).join("")}</div>`;
}

function card(c) {
  const f = fresh(c.refreshed_at);
  const failed = c.last_status === "error";
  return `<article class="cn-card cap-card ${c.mine ? "" : "foreign"}" data-id="${esc(c.id)}" style="--cn-c:${accentOf(c)}" tabindex="0" aria-label="Cápsula ${esc(c.name)}">
    <div class="cn-card-top">
      ${tile(c)}
      <div class="cn-card-t"><h3 title="${esc(c.name)}">${esc(c.name)}</h3>
        <small title="${esc(sourceText(c))}${c.source_kind === "connection" && c.source_connector ? ` (${esc(connLabel(c.source_connector))})` : ""}">${esc(sourceText(c))}</small></div>
      ${c.certified ? `<i class="cn-badge ready" title="Certificada por ${esc(c.certified_by || "")}">Certificada</i>` : ""}
      <i class="cn-badge cap-ver" title="Versión actual">v${c.current_version}</i>
    </div>
    ${c.description ? `<p class="cap-desc">${esc(c.description)}</p>` : ""}
    <div class="cap-figs">
      <div><b>${n0(c.rows)}</b><span>filas</span></div>
      <div><b>${n0(c.columns)}</b><span>columnas</span></div>
      <div title="${Math.round(c.saving_pct || 0)}% menos que el mismo contenido en CSV"><b>${bytes(c.size_bytes)}</b><span>−${Math.round(c.saving_pct || 0)}% vs CSV</span></div>
    </div>
    ${dna(c.schema)}
    <div class="cn-card-meta">
      ${visBadge(c)}
      <span class="cap-pill" title="Tablas de apps que se alimentan de esta cápsula">${svg("feed")}${n0(c.used_by || 0)} en uso</span>
      ${(c.tags || []).map((t) => `<span class="cn-space">#${esc(t)}</span>`).join("")}
    </div>
    <div class="cn-card-foot">
      <small class="cap-fresh ${failed ? "old" : f.cls}" title="Última actualización: ${esc(fmtDate(c.refreshed_at))}"><i></i>${failed ? "Falló la última actualización" : `Actualizada ${ago(c.refreshed_at)}`}</small>
      <div class="cfg-actions">
        <button type="button" class="cfg-icon" data-act="open" title="Ver detalle" aria-label="Ver ${esc(c.name)}">${svg("eye")}</button>
        <button type="button" class="cfg-icon" data-act="use" title="Usar en una app" aria-label="Usar ${esc(c.name)} en una app">${svg("feed")}</button>
        ${c.can_edit ? `<button type="button" class="cfg-icon" data-act="refresh" title="Publicar una versión nueva" aria-label="Actualizar ${esc(c.name)}">${svg("refresh")}</button>` : ""}
        ${c.can_manage ? `<button type="button" class="cfg-icon" data-act="share" title="Compartir" aria-label="Compartir ${esc(c.name)}">${svg("share")}</button>` : ""}
      </div>
    </div>
  </article>`;
}

function wire() {
  main.querySelectorAll("[data-filter]").forEach((b) => b.addEventListener("click", () => { st.filter = b.dataset.filter; render(); }));
  const q = main.querySelector("#capQ");
  q?.addEventListener("input", () => { st.q = q.value; const p = q.selectionStart; render(); const nq = main.querySelector("#capQ"); nq.focus(); nq.setSelectionRange(p, p); });
  main.querySelector("#capSort")?.addEventListener("change", (e) => { st.sort = e.target.value; render(); });
  main.querySelector("#capTag")?.addEventListener("change", (e) => { st.tag = e.target.value; render(); });
  main.querySelectorAll("#capNew, #capNew2").forEach((b) => b.addEventListener("click", newCapsule));
  main.querySelectorAll(".cap-card[data-id]").forEach((el) => {
    const c = st.caps.find((x) => x.id === el.dataset.id);
    el.addEventListener("click", (e) => { const a = e.target.closest("[data-act]"); act(a ? a.dataset.act : "open", c); });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === el) openDetail(c.id); });
  });
}

function act(a, c) {
  ({ open: () => openDetail(c.id), use: () => useInApp(c), refresh: () => refreshCap(c), share: () => shareCap(c) })[a]?.();
}

/* =========================== detalle =========================== */
async function openDetail(id, tab) {
  let c;
  try { c = await api.getCapsule(id); } catch (e) { toast(e.message, "err"); return; }
  st.open = c; st.tab = tab || st.tab || "resumen";
  history.replaceState(null, "", `capsulas.html?id=${encodeURIComponent(id)}`);
  let dr = document.getElementById("capDrawer");
  if (!dr) {
    dr = document.createElement("div");
    dr.id = "capDrawer";
    dr.className = "cap-drawer-bd";
    document.body.appendChild(dr);
    dr.addEventListener("pointerdown", (e) => { if (e.target === dr) closeDetail(); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && document.getElementById("capDrawer") && !document.querySelector(".cfg-modal-bd")) closeDetail(); });
  }
  drawDetail();
}

function closeDetail() {
  document.getElementById("capDrawer")?.remove();
  st.open = null;
  history.replaceState(null, "", "capsulas.html");
}

function drawDetail() {
  const c = st.open, dr = document.getElementById("capDrawer");
  if (!c || !dr) return;
  const tabs = [["resumen", "Resumen", "info"], ["analizar", "Analizar", "analyze"], ["esquema", "Esquema", "catalog"], ["datos", "Datos", "pages"],
    ["versiones", "Versiones", "refresh"], ["acceso", "Acceso", "lock"], ["uso", "Usar en…", "rocket"]];
  dr.innerHTML = `<aside class="cap-drawer" role="dialog" aria-modal="true" aria-label="Cápsula ${esc(c.name)}" style="--cn-c:${accentOf(c)}">
    <header class="cap-dh">
      ${tile(c)}
      <div class="cap-dh-t">
        <h2>${esc(c.name)} ${c.certified ? `<i class="cn-badge ready" title="Certificada por ${esc(c.certified_by || "")}">Certificada</i>` : ""}</h2>
        <p>v${c.current_version} · ${n0(c.rows)} filas · ${n0(c.columns)} columnas · ${bytes(c.size_bytes)} · ${accessLabel(c.access)}</p>
      </div>
      <div class="cap-dh-a">
        <button type="button" class="q-btn" data-d="use">${svg("feed")} Usar en app</button>
        ${c.can_edit ? `<button type="button" class="q-btn primary" data-d="refresh">${svg("refresh")} Actualizar</button>` : ""}
        ${c.can_manage || c.can_edit ? `<button type="button" class="cfg-icon" data-d="more" title="Más acciones" aria-label="Más acciones">⋯</button>` : ""}
        <button type="button" class="cfg-icon" data-d="close" title="Cerrar" aria-label="Cerrar">✕</button>
      </div>
    </header>
    ${c.last_status === "error" ? `<div class="cap-alert">${svg("alert")} Falló la última actualización: ${esc(c.last_message || "")}</div>` : ""}
    <div class="cap-dtabs"><div class="cfg-tabs sm" role="tablist">${tabs.map(([k, l, ic]) => `<button type="button" role="tab" class="cfg-tab ${st.tab === k ? "on" : ""}" aria-selected="${st.tab === k}" data-tab="${k}">${svg(ic)}<span>${l}</span></button>`).join("")}</div></div>
    <div class="cap-dbody" id="capDBody">${tabBody(c)}</div>
  </aside>`;
  dr.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { st.tab = b.dataset.tab; drawDetail(); }));
  dr.querySelector('[data-d="close"]').addEventListener("click", closeDetail);
  dr.querySelector('[data-d="use"]').addEventListener("click", () => useInApp(c));
  dr.querySelector('[data-d="refresh"]')?.addEventListener("click", () => refreshCap(c));
  dr.querySelector('[data-d="more"]')?.addEventListener("click", (e) => moreMenu(c, e.currentTarget));
  wireTab(c, dr);
}

function tabBody(c) {
  switch (st.tab) {
    case "esquema": return schemaTab(c);
    case "datos": return `<div class="cap-data" id="capData"><p class="cfg-muted">Cargando vista previa…</p></div>`;
    case "analizar": return analyzeTab(c);
    case "versiones": return versionsTab(c);
    case "acceso": return accessTab(c);
    case "uso": return usageTab(c);
    default: return summaryTab(c);
  }
}

function summaryTab(c) {
  const f = fresh(c.refreshed_at);
  const cnt = (t) => (c.schema || []).filter((s) => (s.type || "text") === t).length;
  return `
    ${c.description ? `<p class="cap-ddesc">${esc(c.description)}</p>` : ""}
    <div class="cap-kpis">
      <div><span>Filas</span><b>${n0(c.rows)}</b></div>
      <div><span>Columnas</span><b>${n0(c.columns)}</b><small>${cnt("text")} texto · ${cnt("number")} número · ${cnt("date")} fecha</small></div>
      <div><span>En disco</span><b>${bytes(c.size_bytes)}</b><small>${bytes(c.raw_bytes)} como CSV</small></div>
      <div><span>Compresión</span><b>${Math.round(c.saving_pct || 0)}%</b><small>menos que en CSV</small></div>
      <div><span>Actualizada</span><b class="cap-fresh ${f.cls}"><i></i>${ago(c.refreshed_at)}</b><small>${esc(fmtDate(c.refreshed_at))}</small></div>
    </div>
    <h3 class="cap-h">ADN de columnas</h3>
    ${dna(c.schema, 80)}
    <div class="cap-legend"><span><i class="txt"></i>Texto</span><span><i class="num"></i>Número</span><span><i class="date"></i>Fecha</span></div>
    <h3 class="cap-h">Linaje</h3>
    ${lineage(c)}
    <dl class="cap-meta">
      <dt>Dueño</dt><dd>${esc(c.owner_name || "—")}</dd>
      <dt>Creada</dt><dd>${esc(fmtDate(c.created_at))}</dd>
      <dt>Origen</dt><dd>${c.source_kind === "upload" ? `Archivo «${esc(c.source_table || "")}»`
        : c.source_kind === "connection" ? `Conexión · ${esc(c.source_conn_name || "eliminada")}${c.source_connector ? ` (${esc(connLabel(c.source_connector))})` : ""} › ${esc(c.source_table || "")}`
        : `${esc(c.source_app_name || "App eliminada")} › ${esc(c.source_table || "")}`}</dd>
      ${c.certified ? `<dt>Certificada</dt><dd>${esc(c.certified_by || "")} · ${esc(fmtDate(c.certified_at, false))}</dd>` : ""}
      ${(c.tags || []).length ? `<dt>Etiquetas</dt><dd>${c.tags.map((t) => `<span class="cap-chip">#${esc(t)}</span>`).join(" ")}</dd>` : ""}
    </dl>`;
}

/** Origen → cápsula → apps que la usan, como un pequeño grafo con curvas. */
function lineage(c) {
  const uses = c.usages || [];
  const right = uses.length ? uses : [{ app_name: "Ninguna app la usa todavía", table_name: "Úsala con «Usar en app»", empty: true }];
  const H = Math.max(120, right.length * 54 + 20), W = 640, ly = H / 2;
  const ry = (i) => (H / (right.length + 1)) * (i + 1);
  const src = c.source_kind === "upload" ? { a: "Archivo", b: c.source_table || "" }
    : c.source_kind === "connection" ? { a: c.source_conn_name || "Conexión eliminada", b: `${connLabel(c.source_connector)} › ${c.source_table || ""}` }
    : { a: c.source_app_name || "App eliminada", b: c.source_table || "" };
  return `<div class="cap-lineage"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Linaje de la cápsula">
    <defs><linearGradient id="lg" x1="0" x2="1"><stop offset="0" stop-color="var(--cap)" stop-opacity=".2"/><stop offset=".5" stop-color="var(--cap)"/><stop offset="1" stop-color="var(--cap)" stop-opacity=".25"/></linearGradient></defs>
    <path d="M190 ${ly} C 240 ${ly}, 250 ${ly}, 270 ${ly}" class="ln" />
    ${right.map((_, i) => `<path d="M370 ${ly} C 420 ${ly}, 420 ${ry(i)}, 450 ${ry(i)}" class="ln ${right[i].empty ? "dim" : "flow"}"/>`).join("")}
    <foreignObject x="0" y="${ly - 26}" width="190" height="52"><div class="ln-node src"><b>${esc(src.a)}</b><small>${esc(src.b)}</small></div></foreignObject>
    <foreignObject x="270" y="${ly - 30}" width="100" height="60"><div class="ln-node cap"><b>v${c.current_version}</b><small>${n0(c.rows)} filas</small></div></foreignObject>
    ${right.map((u, i) => `<foreignObject x="450" y="${ry(i) - 23}" width="190" height="46"><div class="ln-node dst ${u.empty ? "empty" : ""}"><b>${esc(u.app_name)}</b><small>${esc(u.table_name)}</small></div></foreignObject>`).join("")}
  </svg></div>`;
}

function schemaTab(c) {
  const cols = c.schema || [];
  return `<div class="cap-schema">${cols.map((s) => {
    const t = TYPE[s.type] || TYPE.text;
    const nullPct = s.total ? (s.nulls / s.total) * 100 : 0;
    const range = s.avg !== undefined ? `${n0(s.min)} … ${n0(s.max)} · prom. ${n0(s.avg)}` : s.min !== undefined ? `${esc(String(s.min).slice(0, 18))} … ${esc(String(s.max).slice(0, 18))}` : "";
    return `<div class="cap-col">
      <div class="cap-col-h"><span class="cap-type ${t[1]}">${t[0]}</span><b title="${esc(s.name)}">${esc(s.name)}</b></div>
      <div class="cap-col-s"><span>${n0(s.distinct)} distintos</span><span>${range}</span></div>
      <div class="cap-nulls" title="${nullPct.toFixed(1)}% vacíos (${n0(s.nulls)})"><i style="width:${Math.max(0, 100 - nullPct)}%"></i></div>
      <div class="cap-top">${(s.top || []).map((v) => `<span title="${esc(v.value)}">${esc(String(v.value).slice(0, 22))}<em>${n0(v.count)}</em></span>`).join("")}</div>
    </div>`;
  }).join("")}</div>`;
}

function versionsTab(c) {
  const vs = c.versions || [];
  return `<ol class="cap-timeline">${vs.map((v, i) => {
    const prev = vs[i + 1];
    const delta = prev ? v.rows - prev.rows : null;
    const cur = v.version === c.current_version;
    return `<li class="${cur ? "cur" : ""}">
      <span class="cap-tl-dot"></span>
      <div class="cap-tl-h"><b>v${v.version}</b>${cur ? `<span class="cap-tl-cur">Actual</span>` : ""}<time>${esc(fmtDate(v.created_at))}</time></div>
      <p>${esc(v.message || "Sin nota")}</p>
      <div class="cap-tl-s"><span>${n0(v.rows)} filas${delta !== null && delta !== 0 ? ` <em class="${delta > 0 ? "up" : "down"}">${delta > 0 ? "+" : ""}${n0(delta)}</em>` : ""}</span>
        <span>${bytes(v.size_bytes)}</span><span>${esc(v.author_name || "")}</span><span class="mono" title="SHA-256 ${esc(v.checksum)}">${esc(String(v.checksum).slice(0, 10))}</span></div>
      <div class="cap-tl-a">
        <button type="button" class="q-btn sm" data-vdl="${v.version}">${svg("copy")} CSV</button>
        ${c.can_edit && !cur ? `<button type="button" class="q-btn sm" data-vrestore="${v.version}">${svg("refresh")} Restaurar</button>` : ""}
      </div>
    </li>`;
  }).join("")}</ol>
  <p class="cfg-hint">Se conservan las 10 versiones más recientes. Restaurar crea una versión nueva con esos datos: no se pierde nada.</p>`;
}

function accessTab(c) {
  const a = c.audience || {};
  const via = { owner: ["Dueño", "own"], shared: ["Compartida", "sh"], org: ["Organización", "org"] };
  return `
    <div class="cap-aud-h">
      <div class="cap-aud-n"><b>${n0(a.total || 0)}</b><span>${a.total === 1 ? "persona puede verla" : "personas pueden verla"}</span></div>
      <div class="cap-aud-v ${a.org ? "org" : "priv"}">${a.org ? `${svg("users")}<span><b>Abierta a la organización</b>Cualquiera con el permiso «Ver y usar cápsulas»</span>` : `${svg("lock")}<span><b>Privada</b>Solo su dueño y las personas con quienes se comparte</span>`}</div>
      ${c.can_manage ? `<button type="button" class="q-btn primary" data-share>${svg("share")} Gestionar acceso</button>` : ""}
    </div>
    <ul class="cap-people">${(a.people || []).map((p) => `<li>
      <span class="cfg-avatar sm">${esc(initials(p.name))}</span>
      <span class="cap-p-n"><b>${esc(p.name)}</b><small>${esc(p.email)}</small></span>
      ${p.via === "owner" ? "" : `<span class="cap-via ${via[p.via]?.[1] || ""}">${via[p.via]?.[0] || p.via}</span>`}
      <span class="cap-acc ${p.access}">${accessLabel(p.access)}</span></li>`).join("")}</ul>
    <p class="cfg-hint">${svg("info")} Además, ${a.admins === 1 ? "el administrador puede" : `los ${n0(a.admins)} administradores pueden`} ver y gestionar todas las cápsulas de la plataforma.</p>`;
}

/* ----------------------------- Analizar ----------------------------- */
const OPS = [["count", "Conteo de filas"], ["sum", "Suma"], ["avg", "Promedio"], ["min", "Mínimo"], ["max", "Máximo"], ["distinct", "Valores distintos"]];

function analyzeTab(c) {
  const cols = c.schema || [];
  const nums = cols.filter((s) => s.type === "number");
  // Propuesta inicial: agrupar por el primer campo de texto con pocos valores distintos.
  const g = cols.find((s) => s.type !== "number" && s.distinct > 1 && s.distinct <= 60) || cols.find((s) => s.type !== "number");
  const opt = (s, sel) => `<option value="${esc(s.name)}" ${sel ? "selected" : ""}>${esc(s.name)}</option>`;
  return `
    <p class="cfg-hint" style="margin-top:0">Agrupa y calcula directamente sobre la versión actual, sin cargarla en una app. Son las mismas cifras que obtienen los agentes, las automatizaciones y el MCP.</p>
    <form class="cap-an" id="capAn">
      <label>Agrupar por<select name="g1"><option value="">(un solo total)</option>${cols.map((s) => opt(s, g && s.name === g.name)).join("")}</select></label>
      <label>y por<select name="g2"><option value="">—</option>${cols.map((s) => opt(s, false)).join("")}</select></label>
      <label>Calcular<select name="op">${OPS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
      <label>de<select name="field"><option value="">—</option>${[...nums, ...cols.filter((s) => s.type !== "number")].map((s) => opt(s, false)).join("")}</select></label>
      <label>Filtrar<select name="ff"><option value="">Sin filtro</option>${cols.map((s) => opt(s, false)).join("")}</select></label>
      <label>igual a<input name="fv" placeholder="valor"/></label>
      <label>Mostrar<select name="limit"><option>10</option><option selected>20</option><option>50</option><option>200</option></select></label>
      <button type="submit" class="q-btn primary">${svg("analyze")} Calcular</button>
    </form>
    <div id="capAnOut" class="cap-an-out"></div>`;
}

function wireAnalyze(c, dr) {
  const f = dr.querySelector("#capAn");
  if (!f) return;
  const run = async () => {
    const v = Object.fromEntries(new FormData(f).entries());
    const out = dr.querySelector("#capAnOut");
    if (v.op !== "count" && !v.field) { out.innerHTML = `<p class="cn-status err">Elige el campo para calcular «${esc(OPS.find((o) => o[0] === v.op)[1])}».</p>`; return; }
    const body = {
      group_by: [v.g1, v.g2].filter(Boolean),
      measures: [{ op: v.op, field: v.op === "count" ? undefined : v.field }],
      limit: Number(v.limit) || 20,
    };
    if (v.ff && v.fv) body.filters = { [v.ff]: [v.fv] };
    out.innerHTML = `<p class="cfg-muted">Calculando…</p>`;
    try { out.innerHTML = analysisHtml(await api.queryCapsule(c.id, body)); }
    catch (e) { out.innerHTML = `<p class="cn-status err">${esc(e.message)}</p>`; }
  };
  f.addEventListener("submit", (e) => { e.preventDefault(); run(); });
  run();
}

function analysisHtml(r) {
  const pctIdx = r.columns.indexOf("% del total");
  const valIdx = r.mode === "groups" ? r.columns.length - (pctIdx >= 0 ? 2 : 1) : -1;
  const max = valIdx >= 0 ? Math.max(...r.rows.map((x) => Math.abs(Number(x[valIdx]) || 0)), 0) : 0;
  const fmt = (v) => typeof v === "number" ? v.toLocaleString("es", { maximumFractionDigits: 2 }) : esc(v ?? "");
  return `<div class="cap-data-h"><span>${n0(r.rows_matched)} de ${n0(r.rows_total)} filas · ${r.mode === "groups" ? `${n0(r.groups)} grupo(s)` : "total"} · v${r.version}${r.truncated ? " · se muestran los primeros" : ""}</span></div>
    <div class="cap-table"><table><thead><tr>${r.columns.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
    <tbody>${r.rows.map((row) => `<tr>${row.map((v, i) => i === valIdx && max > 0
      ? `<td class="cap-bar-cell"><i style="width:${(Math.abs(Number(v) || 0) / max * 100).toFixed(1)}%"></i><span>${fmt(v)}</span></td>`
      : `<td>${i === pctIdx && v != null ? `${fmt(v)} %` : fmt(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

/* ----------------------------- Usar en… ----------------------------- */
function usageTab(c) {
  const uses = c.usages || [];
  const exps = c.experiments || [];
  const go = (k, ic, t, d, ok = true) => ok ? `<button type="button" class="cap-go" data-go="${k}">${svg(ic)}<span><b>${t}</b><small>${d}</small></span></button>` : "";
  return `
    <div class="cap-gos">
      ${go("app", "feed", "Cargar en una app", "Crea una tabla alimentada por la cápsula: cada recarga trae la versión más reciente.")}
      ${go("ml", "neural", "Entrenar un modelo de ML", "Segmentar, predecir o pronosticar sobre la cápsula, sin cargarla en una app.", authService.can("ml:train"))}
      ${go("agent", "agent", "Preguntar a un agente", "Un agente de IA la describe, filtra y agrupa con cifras calculadas, no inventadas.", authService.can("agents:build"))}
      ${go("flow", "auto", "Automatizar", "Al publicar una versión: reentrenar el modelo, resumirla con IA o avisar.", authService.can("flows:edit"))}
    </div>
    <h3 class="cap-h">En el script de carga</h3>
    <div class="cap-code"><code>${esc(c.script)}</code><button type="button" class="cfg-icon" data-copy title="Copiar">${svg("copy")}</button></div>
    <h3 class="cap-h">Apps que la usan (${uses.length})</h3>
    ${uses.length ? `<ul class="cap-uses">${uses.map((u) => `<li><a href="app.html?app=${encodeURIComponent(u.app_id)}#datos">${svg("catalog")}<b>${esc(u.app_name)}</b><span>${esc(u.table_name)}</span></a><time>${esc(fmtDate(u.loaded_at, false))}</time></li>`).join("")}</ul>`
      : `<p class="cfg-muted">Ninguna app la usa todavía.</p>`}
    <h3 class="cap-h">Experimentos de ML sobre ella (${exps.length})</h3>
    ${exps.length ? `<ul class="cap-uses">${exps.map((x) => `<li><a href="experimento.html?id=${encodeURIComponent(x.id)}">${svg("neural")}<b>${esc(x.name)}</b><span>${n0(x.runs)} ejecución(es)${x.last_algorithm ? ` · ${esc(x.last_algorithm)}` : ""}</span></a><time>${esc(fmtDate(x.updated_at, false))}</time></li>`).join("")}</ul>`
      : `<p class="cfg-muted">Ningún experimento entrena sobre esta cápsula todavía.</p>`}
    <h3 class="cap-h">Nodos de automatización</h3>
    <ul class="cap-auto">
      <li>${svg("auto")}<span><b>Al actualizarse una cápsula</b>Disparador: arranca cuando publica una versión o falla.</span></li>
      <li>${svg("auto")}<span><b>Actualizar · Leer · Analizar · Cargar en una app</b>Publicar versiones, pasar sus registros o sus totales por grupo a correo, WhatsApp o webhook.</span></li>
      <li>${svg("auto")}<span><b>Reentrenar modelo de ML</b>Repite el entrenamiento de un experimento con los datos nuevos.</span></li>
      <li>${svg("auto")}<span><b>Agente de IA con cápsula</b>Un agente que conoce sus campos y la analiza por su cuenta.</span></li>
    </ul>`;
}

/** Atajos de «Usar en…»: cada uno abre el módulo correspondiente con la cápsula ya elegida. */
function goTo(k, c) {
  const id = encodeURIComponent(c.id);
  if (k === "app") return useInApp(c);
  if (k === "ml") return createExperimentFor(c);
  if (k === "agent") { location.href = `agentes.html?template=capsules&capsule=${encodeURIComponent(c.name)}`; return; }
  if (k === "flow") {
    const exps = c.experiments || [];
    const m = modal({
      title: `Automatizar «${c.name}»`,
      body: `<div class="cap-gos one">
        <button type="button" class="cap-go" data-t="capsule_ml" ${exps.length ? "" : "disabled"}>${svg("neural")}<span><b>Reentrenar un modelo al actualizarse</b><small>${exps.length ? "Usa el experimento de ML de esta cápsula y te avisa la métrica nueva frente a la anterior." : "Primero crea un experimento de ML sobre la cápsula."}</small></span></button>
        <button type="button" class="cap-go" data-t="capsule_agent">${svg("agent")}<span><b>Resumen de un agente de IA al actualizarse</b><small>Un agente la analiza con cifras y te deja el resumen en la campana.</small></span></button>
        ${c.can_edit ? `<button type="button" class="cap-go" data-t="capsule_daily">${svg("refresh")}<span><b>Actualizarla cada día</b><small>Recarga el origen a las 5:30, publica la versión, la reparte y avisa si falla.</small></span></button>` : ""}
      </div>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button>`,
    });
    m.el.querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => {
      const exp = b.dataset.t === "capsule_ml" && exps[0] ? `&experiment=${encodeURIComponent(exps[0].id)}` : "";
      location.href = `automatizaciones.html?template=${b.dataset.t}&capsule=${id}${exp}`;
    }));
  }
}

/** Crea un experimento de ML con la cápsula como fuente y abre el estudio de modelado. */
function createExperimentFor(c) {
  const m = modal({
    title: `Entrenar un modelo sobre «${c.name}»`,
    body: `<form class="cap-form" id="mlForm">
      <p class="cfg-hint" style="margin-top:0">El experimento entrena con la versión más reciente de la cápsula (${n0(c.rows)} filas, ${n0(c.columns)} columnas). Aplicación: <b>Ninguna</b>, el análisis queda en la cápsula. Si quieres, después lo llevas a una app con «Llevar el análisis a una app».</p>
      <label>Nombre<input name="name" maxlength="120" value="${esc(`Modelo · ${c.name}`)}"/></label>
      <label>Objetivo (opcional)<textarea name="description" rows="2" maxlength="400" placeholder="Ej.: segmentar clientes por comportamiento de compra"></textarea></label>
      <p class="fl-err" id="mlErr"></p></form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="mlOk">${svg("neural")} Crear y abrir</button>`,
  });
  m.el.querySelector("#mlOk").addEventListener("click", async (e) => {
    const f = m.el.querySelector("#mlForm"), btn = e.currentTarget;
    if (!f.elements.name.value.trim()) { m.el.querySelector("#mlErr").textContent = "Escribe un nombre."; return; }
    btn.disabled = true;
    try {
      const x = await api.createExperiment({ capsuleId: c.id, name: f.elements.name.value.trim(), description: f.elements.description.value.trim() });
      location.href = `experimento.html?id=${encodeURIComponent(x.id)}`;
    } catch (x) { m.el.querySelector("#mlErr").textContent = x.message; btn.disabled = false; }
  });
}

function wireTab(c, dr) {
  if (st.tab === "datos") loadData(c);
  if (st.tab === "analizar") wireAnalyze(c, dr);
  dr.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => goTo(b.dataset.go, c)));
  dr.querySelector("[data-copy]")?.addEventListener("click", () => copyText(c.script, "Línea copiada."));
  dr.querySelector("[data-share]")?.addEventListener("click", () => shareCap(c));
  dr.querySelectorAll("[data-vdl]").forEach((b) => b.addEventListener("click", () => api.downloadCapsule(c.id, "csv", Number(b.dataset.vdl)).catch((e) => toast(e.message, "err"))));
  dr.querySelectorAll("[data-vrestore]").forEach((b) => b.addEventListener("click", async () => {
    const v = Number(b.dataset.vrestore);
    const ok = await confirmBox({ title: `Restaurar v${v}`, message: `Se publicará una versión nueva con los datos de <strong>v${v}</strong> y llegará a las apps que usan la cápsula.`, okLabel: "Restaurar" });
    if (!ok) return;
    try { await api.restoreCapsuleVersion(c.id, v, true); toast(`v${v} restaurada como versión nueva.`); await reloadAll(c.id); } catch (e) { toast(e.message, "err"); }
  }));
}

async function loadData(c) {
  const box = document.getElementById("capData");
  try {
    const p = await api.capsulePreview(c.id, { limit: 100 });
    if (!box.isConnected) return;
    box.innerHTML = `<div class="cap-data-h"><span>Mostrando ${n0(p.shown)} de ${n0(p.total)} filas · v${p.version}</span>
        <div><button type="button" class="q-btn sm" data-dl="csv">${svg("copy")} Descargar CSV</button>
        <button type="button" class="q-btn sm" data-dl="pcap" title="El archivo de la cápsula (formato columnar comprimido)">${svg("capsule")} Descargar .pcap</button></div></div>
      <div class="cap-table"><table><thead><tr>${p.columns.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${p.rows.map((r) => `<tr>${r.map((v) => `<td>${v === null ? '<i class="nil">∅</i>' : esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
    box.querySelectorAll("[data-dl]").forEach((b) => b.addEventListener("click", () => api.downloadCapsule(c.id, b.dataset.dl).catch((e) => toast(e.message, "err"))));
  } catch (e) { box.innerHTML = `<p class="cn-status err">${esc(e.message)}</p>`; }
}

function moreMenu(c, anchor) {
  document.querySelector(".cap-menu")?.remove();
  const items = [
    c.can_edit && ["edit", "settings", "Editar nombre, descripción y etiquetas"],
    c.can_edit && ["upload", "refresh", "Subir una versión desde un archivo"],
    c.can_manage && ["share", "share", "Compartir"],
    c.can_manage && canCertify && ["certify", "check", c.certified ? "Quitar certificación" : "Certificar como fuente oficial"],
    ["csv", "copy", "Descargar CSV"],
    c.can_manage && ["delete", "trash", "Eliminar cápsula"],
  ].filter(Boolean);
  const m = document.createElement("div");
  m.className = "cap-menu";
  m.innerHTML = items.map(([k, ic, l]) => `<button type="button" data-m="${k}" class="${k === "delete" ? "danger" : ""}">${svg(ic)}${esc(l)}</button>`).join("");
  document.body.appendChild(m);
  const r = anchor.getBoundingClientRect();
  m.style.top = `${r.bottom + 6}px`;
  m.style.left = `${Math.max(12, r.right - m.offsetWidth)}px`;
  const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener("pointerdown", off); } };
  setTimeout(() => document.addEventListener("pointerdown", off));
  m.addEventListener("click", async (e) => {
    const k = e.target.closest("[data-m]")?.dataset.m;
    if (!k) return;
    m.remove();
    if (k === "edit") editCap(c);
    else if (k === "upload") uploadVersion(c);
    else if (k === "share") shareCap(c);
    else if (k === "csv") api.downloadCapsule(c.id, "csv").catch((x) => toast(x.message, "err"));
    else if (k === "certify") { try { await api.certifyCapsule(c.id, !c.certified); toast(c.certified ? "Certificación retirada." : "Cápsula certificada."); await reloadAll(c.id); } catch (x) { toast(x.message, "err"); } }
    else if (k === "delete") delCap(c);
  });
}

async function reloadAll(openId) {
  await load();
  render();
  if (openId && document.getElementById("capDrawer")) await openDetail(openId, st.tab);
}

/* =========================== asistentes =========================== */
const colorPicker = (cur) => `<div class="cap-colors" role="radiogroup" aria-label="Color">${ACCENTS.map((c) =>
  `<label style="--c:${c}"><input type="radio" name="color" value="${c}" ${cur === c ? "checked" : ""}/><span></span></label>`).join("")}</div>`;
const visPicker = (cur = "private") => `<div class="cap-visp">
  <label><input type="radio" name="visibility" value="private" ${cur !== "org" ? "checked" : ""}/><span>${svg("lock")}<b>Privada</b><small>Solo tú y las personas con quienes la compartas</small></span></label>
  <label><input type="radio" name="visibility" value="org" ${cur === "org" ? "checked" : ""}/><span>${svg("users")}<b>Organización</b><small>Todos con permiso para ver cápsulas</small></span></label></div>`;

/* ----------------------------- origen: una conexión ----------------------------- */
const DATA_CONNECTORS = new Set(Object.keys(CONNECTOR_NAMES));
const SINGLE_RESOURCE = new Set(["webfile", "rest"]);
const NO_SQL = new Set(["s3", "webfile", "rest"]);

/**
 * Panel «Desde una conexión» del modal de nueva cápsula: elige la conexión, explora base › tabla (u objeto de S3) o
 * escribe una consulta, define cuántas filas extraer y valida con una vista previa. `onChange` avisa cuando cambia lo
 * elegido (habilita «Encapsular»). Devuelve {open, params, connectionId, suggestName}.
 */
function connectionSource(box, onChange) {
  const cn = { list: null, error: "", id: "", tab: "browse", db: "", level: "", items: null, loading: false, browseErr: "", q: "",
    sel: null, query: "", mode: "all", limit: "1000", prev: null, prevErr: "", prevBusy: false };
  const cur = () => cn.list?.find((x) => x.id === cn.id);
  const kind = () => cur()?.connector || "";
  const single = () => SINGLE_RESOURCE.has(kind());
  const hasSql = () => !NO_SQL.has(kind());

  /** Parámetros de extracción de lo elegido, o null si todavía no hay nada válido. */
  function params() {
    if (!cur()) return null;
    const p = {};
    if (!single()) {
      if (cn.tab === "query") { if (!cn.query.trim()) return null; p.query = cn.query.trim(); }
      else if (cn.sel) Object.assign(p, cn.sel);
      else return null;
    }
    if (!single() && kind() !== "s3") {
      p.mode = cn.mode;
      if (cn.mode === "partial") p.limit = Math.max(1, parseInt(cn.limit, 10) || 1000);
    }
    return p;
  }
  function suggestName() {
    const s = cn.sel || {};
    if (cn.tab === "browse" && s.table) return s.table;
    if (cn.tab === "browse" && s.key) return s.key.replace(/^.*\//, "").replace(/\.[^.]+$/, "");
    return cur()?.name || "";
  }
  const changed = () => { cn.prev = null; cn.prevErr = ""; drawPrev(); syncValidate(); onChange(); };
  const syncValidate = () => { const b = box.querySelector("#ncValidate"); if (b) b.disabled = !params() || cn.prevBusy; };

  async function loadList() {
    try {
      const all = await api.listAllConnections();
      cn.list = (all || []).filter((x) => DATA_CONNECTORS.has(x.connector));
      cn.id = cn.list[0]?.id || "";
    } catch (e) { cn.error = e.message; cn.list = []; }
    draw();
    onChange();
  }

  async function browse() {
    // Cada exploración tiene su turno: si la persona cambia de conexión o de base mientras otra respuesta llega,
    // la vieja se descarta sin bloquear a la nueva.
    const id = cn.id, db = cn.db, turn = (cn.turn = (cn.turn || 0) + 1);
    const stale = () => turn !== cn.turn || id !== cn.id || db !== cn.db;
    cn.loading = true; cn.items = null; cn.browseErr = "";
    drawBrowse();
    try {
      const r = await api.browseConnection(id, kind() === "athena" && db ? { database: db } : {});
      if (stale()) return;
      if (r.ok === false) { cn.browseErr = r.unsupported ? "Este conector no permite explorar objetos: escribe una consulta SQL propia." : (r.message || "No se pudo explorar la conexión."); cn.items = []; }
      else { cn.items = r.items || []; cn.level = r.level || ""; }
    } catch (e) { if (stale()) return; cn.browseErr = e.message; cn.items = []; }
    cn.loading = false;
    drawBrowse();
  }

  async function validate() {
    const p = params();
    if (!p) return;
    cn.prevBusy = true; cn.prev = null; cn.prevErr = "";
    drawPrev(); syncValidate();
    try {
      const r = await api.previewConnection(cn.id, p);
      if (r.ok === false) cn.prevErr = r.message || "No se pudo extraer de la conexión.";
      else cn.prev = r;
    } catch (e) { cn.prevErr = e.message; }
    cn.prevBusy = false;
    drawPrev(); syncValidate(); onChange();
  }

  const isSel = (name) => !!cn.sel && cn.sel.table === name || (!!cn.sel && cn.sel.key === name);
  const metaOf = (i) => cn.level === "databases" ? "base de datos"
    : kind() === "s3" ? `${i.type || ""} · ${bytes(i.size)}`
    : i.columns ? `${i.columns.length} columnas`
    : /view/i.test(i.type || "") ? "vista" : "tabla";

  function drawBrowse() {
    const list = box.querySelector("#ncList"), crumbs = box.querySelector("#ncCrumbs"), chosen = box.querySelector("#ncChosen");
    if (!list) return;
    if (crumbs) crumbs.innerHTML = kind() === "athena"
      ? `<button type="button" data-up>Bases de datos</button>${cn.db ? ` › <b>${esc(cn.db)}</b>` : ""}` : "";
    if (cn.loading || cn.items === null) list.innerHTML = `<div class="cap-pick-empty">Explorando la conexión…</div>`;
    else if (cn.browseErr) list.innerHTML = `<div class="cap-pick-empty"><span class="cn-status err">${esc(cn.browseErr)}</span></div>`;
    else {
      const q = norm(cn.q);
      const items = cn.items.filter((i) => !q || norm(i.name).includes(q));
      list.innerHTML = items.length
        ? `<ul class="cap-pick">${items.map((i) => `<li><button type="button" data-name="${esc(i.name)}" class="${cn.level !== "databases" && isSel(i.name) ? "on" : ""}"><span>${esc(i.name)}</span><small>${esc(metaOf(i))}</small></button></li>`).join("")}</ul>`
        : `<div class="cap-pick-empty">${cn.items.length ? "Nada coincide con la búsqueda." : "No hay objetos para mostrar en esta conexión."}</div>`;
    }
    if (chosen) {
      const s = cn.sel;
      const what = !s ? "" : s.key ? s.key : `${s.database ? `${s.database}.` : ""}${s.table}`;
      chosen.innerHTML = what ? `Se encapsulará: <b>${esc(what)}</b>` : kind() === "athena" && cn.level === "databases" ? "Elige una base de datos para ver sus tablas." : "Elige la tabla o el archivo que quieres encapsular.";
    }
  }

  function drawPrev() {
    const el = box.querySelector("#ncPrev");
    if (!el) return;
    if (cn.prevBusy) { el.innerHTML = `<p class="cfg-muted">Extrayendo una muestra de la conexión…</p>`; return; }
    if (cn.prevErr) { el.innerHTML = `<p class="cn-status err">${esc(cn.prevErr)}</p>`; return; }
    if (!cn.prev) { el.innerHTML = ""; return; }
    const r = cn.prev, rows = (r.rows || []).slice(0, 50);
    el.innerHTML = `<p class="cn-status ok">${esc(r.message || "Extracción validada.")}</p>
      <div class="cap-table"><table><thead><tr>${(r.columns || []).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
      <tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v === null || v === undefined ? '<i class="nil">∅</i>' : esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function draw() {
    if (!cn.list) { box.innerHTML = `<p class="cfg-muted">Cargando tus conexiones…</p>`; return; }
    if (cn.error) { box.innerHTML = `<p class="cn-status err">${esc(cn.error)}</p>`; return; }
    if (!cn.list.length) {
      box.innerHTML = `<div class="cap-conn-none">Todavía no tienes conexiones de datos (Athena, SQL, S3…). <a href="conexiones.html">Crea una en Conexiones</a> y vuelve para encapsular una de sus tablas.</div>`;
      return;
    }
    const k = kind();
    box.innerHTML = `
      <label>Conexión<select id="ncConnSel">${cn.list.map((x) => `<option value="${esc(x.id)}" ${x.id === cn.id ? "selected" : ""}>${esc(x.name)} · ${esc(connLabel(x.connector))}${x.mine ? "" : " (compartida)"}</option>`).join("")}</select></label>
      ${single()
        ? `<p class="cfg-hint" style="margin:0">Esta conexión trae un único recurso (la URL configurada): se encapsula completo.</p>`
        : `<div class="cap-conn-tabs" role="tablist">
            <button type="button" role="tab" data-ctab="browse" class="${cn.tab === "browse" ? "on" : ""}">Explorar ${k === "s3" ? "archivos" : "tablas"}</button>
            ${hasSql() ? `<button type="button" role="tab" data-ctab="query" class="${cn.tab === "query" ? "on" : ""}">Consulta SQL propia</button>` : ""}
          </div>
          ${cn.tab === "query"
            ? `<label>Consulta SQL<textarea id="ncQuery" rows="4" placeholder="SELECT * FROM mi_base.mi_tabla WHERE ...">${esc(cn.query)}</textarea></label>`
            : `<div class="cap-crumbs" id="ncCrumbs"></div>
               <input id="ncSearch" type="search" class="cap-search" placeholder="Filtrar por nombre" aria-label="Filtrar objetos" value="${esc(cn.q)}"/>
               <div id="ncList"></div><p class="cap-chosen" id="ncChosen"></p>`}
          ${k !== "s3" ? `<div class="cap-grid2">
            <label>Extracción<select id="ncMode"><option value="all" ${cn.mode === "all" ? "selected" : ""}>Todas las filas</option><option value="partial" ${cn.mode === "partial" ? "selected" : ""}>Solo las primeras N filas</option></select></label>
            ${cn.mode === "partial" ? `<label>Número de filas<input id="ncLimit" inputmode="numeric" value="${esc(cn.limit)}"/></label>` : ""}
          </div>` : ""}`}
      <div class="cap-conn-row"><button type="button" class="q-btn" id="ncValidate" disabled>Validar extracción</button>
        <span class="cfg-hint" style="margin:0">Cuenta las filas y trae una muestra de 50 para comprobar que se lee bien.</span></div>
      <div class="cap-conn-prev" id="ncPrev"></div>`;
    box.querySelector("#ncConnSel").addEventListener("change", (e) => {
      Object.assign(cn, { id: e.target.value, db: "", level: "", items: null, browseErr: "", q: "", sel: null, query: "", tab: "browse", prev: null, prevErr: "" });
      draw(); onChange();
    });
    box.querySelectorAll("[data-ctab]").forEach((b) => b.addEventListener("click", () => { cn.tab = b.dataset.ctab; cn.prev = null; cn.prevErr = ""; draw(); onChange(); }));
    box.querySelector("#ncQuery")?.addEventListener("input", (e) => { cn.query = e.target.value; changed(); });
    box.querySelector("#ncMode")?.addEventListener("change", (e) => { cn.mode = e.target.value; cn.prev = null; cn.prevErr = ""; draw(); onChange(); });
    box.querySelector("#ncLimit")?.addEventListener("input", (e) => { cn.limit = e.target.value; changed(); });
    box.querySelector("#ncValidate").addEventListener("click", validate);
    box.querySelector("#ncSearch")?.addEventListener("input", (e) => { cn.q = e.target.value; drawBrowse(); });
    box.querySelector("#ncCrumbs")?.addEventListener("click", (e) => {
      if (!e.target.closest("[data-up]") || !cn.db) return;
      Object.assign(cn, { db: "", sel: null, q: "", items: null, prev: null, prevErr: "" });
      draw(); onChange();
    });
    box.querySelector("#ncList")?.addEventListener("click", (e) => {
      const b = e.target.closest("[data-name]");
      if (!b) return;
      const name = b.dataset.name;
      if (cn.level === "databases") { Object.assign(cn, { db: name, sel: null, q: "", items: null, prev: null, prevErr: "" }); draw(); onChange(); return; }
      cn.sel = k === "s3" ? { key: name } : k === "athena" ? { database: cn.db, table: name } : { table: name };
      drawBrowse(); changed();
    });
    if (cn.tab === "browse" && !single()) { drawBrowse(); if (cn.items === null) browse(); }
    drawPrev(); syncValidate();
  }

  // «Validar» falló (p. ej. la tabla supera el máximo de filas por extracción): no se puede encapsular así.
  return { open() { if (!cn.list) { draw(); loadList(); } }, params, connectionId: () => cn.id, suggestName, blocked: () => !!cn.prevErr };
}

function newCapsule() {
  const m = modal({
    title: "Nueva cápsula", wide: true,
    body: `<form class="cap-form" id="ncForm">
      <div class="cap-src" role="tablist">
        <label><input type="radio" name="src" value="table" checked/><span>${svg("catalog")}<b>Desde una app</b><small>Una tabla ya preparada, con sus renombres y columnas ocultas</small></span></label>
        <label><input type="radio" name="src" value="file"/><span>${svg("notes")}<b>Desde un archivo</b><small>CSV o Excel de hasta 50 MB</small></span></label>
        ${canConn ? `<label><input type="radio" name="src" value="connection"/><span>${svg("plug")}<b>Desde una conexión</b><small>Una tabla de Athena, SQL, S3 o una API</small></span></label>` : ""}
      </div>
      <div data-when="table" class="cap-grid2">
        <label>Aplicación<select name="app_id" disabled><option value="">Buscando apps con tablas…</option></select></label>
        <label>Tabla<select name="table" disabled><option value="">—</option></select></label>
      </div>
      <div data-when="file" hidden><label class="cap-drop" id="ncDrop"><input type="file" name="file" accept="${DATA_ACCEPT}"/>${svg("notes")}<span>Arrastra el archivo aquí o <u>elígelo</u> (Excel o CSV, hasta 50 MB; de un libro se usa la primera hoja)</span><small id="ncFileName"></small></label></div>
      ${canConn ? `<div data-when="connection" hidden><div class="cap-conn" id="ncConn"></div></div>` : ""}
      <label>Nombre<input name="name" required maxlength="80" placeholder="Ej.: Ventas consolidadas 2026"/></label>
      <label>Descripción<textarea name="description" rows="2" maxlength="400" placeholder="Qué contiene, de dónde sale y para qué sirve"></textarea></label>
      <div class="cap-grid2"><label>Etiquetas<input name="tags" placeholder="ventas, finanzas"/></label><label>Color${colorPicker(ACCENTS[0])}</label></div>
      <div><span class="cap-lbl">Quién la ve</span>${visPicker()}</div>
      <p class="fl-err" id="ncErr"></p>
    </form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="ncOk">${svg("capsule")} Encapsular</button>`,
  });
  const f = m.el.querySelector("#ncForm");
  const appSel = f.elements.app_id, tblSel = f.elements.table, okBtn = m.el.querySelector("#ncOk");
  const tablesCache = {};
  /** «Encapsular» solo se habilita cuando hay algo válido que encapsular (una tabla elegida o un archivo). */
  const syncOk = () => {
    const s = f.elements.src.value;
    okBtn.disabled = s === "file" ? !f.elements.file.files[0] : s === "connection" ? !(conn && conn.params() && !conn.blocked()) : !tblSel.value;
    // Al elegir otra tabla u objeto de la conexión, el nombre sugerido la sigue mientras la persona no lo haya cambiado.
    if (s === "connection" && conn && !f.elements.name.dataset.touched) f.elements.name.value = conn.suggestName();
  };
  const conn = canConn ? connectionSource(m.el.querySelector("#ncConn"), () => syncOk()) : null;
  const loadTables = async () => {
    tblSel.disabled = true;
    tblSel.innerHTML = `<option value="">Cargando tablas…</option>`;
    syncOk();
    if (!appSel.value) { tblSel.innerHTML = `<option value="">—</option>`; return; }
    try {
      const ts = tablesCache[appSel.value] || (tablesCache[appSel.value] = await api.listTables(appSel.value));
      tblSel.innerHTML = ts.length ? ts.map((t) => `<option value="${esc(t.name)}">${esc(t.name)} · ${n0(t.rows)} filas</option>`).join("") : `<option value="">La app no tiene tablas</option>`;
      tblSel.disabled = !ts.length;
      if (!f.elements.name.dataset.touched && ts[0]) f.elements.name.value = ts[0].name;
    } catch (e) { tblSel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
    syncOk();
  };
  appSel.addEventListener("change", loadTables);
  tblSel.addEventListener("change", () => { if (!f.elements.name.dataset.touched) f.elements.name.value = tblSel.value; });
  f.elements.name.addEventListener("input", () => { f.elements.name.dataset.touched = "1"; });
  f.querySelectorAll('input[name="src"]').forEach((r) => r.addEventListener("change", () => {
    f.querySelectorAll("[data-when]").forEach((d) => { d.hidden = d.dataset.when !== f.elements.src.value; });
    if (f.elements.src.value === "connection") conn?.open();
  }));
  const drop = m.el.querySelector("#ncDrop"), fileIn = f.elements.file;
  const showFile = () => { const fl = fileIn.files[0]; m.el.querySelector("#ncFileName").textContent = fl ? `${fl.name} · ${bytes(fl.size)}` : ""; if (fl && !f.elements.name.dataset.touched) f.elements.name.value = fl.name.replace(/\.[^.]+$/, ""); syncOk(); };
  fileIn.addEventListener("change", showFile);
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files[0]) { fileIn.files = e.dataTransfer.files; showFile(); } });
  f.elements.file.addEventListener("change", syncOk);
  f.querySelectorAll('input[name="src"]').forEach((r) => r.addEventListener("change", syncOk));
  syncOk();
  // Primero las apps con tablas; las vacías quedan al final y deshabilitadas (no hay nada que encapsular en ellas).
  (async () => {
    const found = await Promise.all(st.apps.map((a) => api.listTables(a.id).then((t) => { tablesCache[a.id] = t; return t.length; }).catch(() => 0)));
    const withTables = st.apps.filter((_, i) => found[i] > 0), empty = st.apps.filter((_, i) => !found[i]);
    appSel.innerHTML = withTables.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("")
      + empty.map((a) => `<option value="${esc(a.id)}" disabled>${esc(a.name)} · sin tablas</option>`).join("");
    if (!withTables.length) {
      appSel.innerHTML = `<option value="">Ninguna app tiene tablas todavía</option>`;
      f.querySelector('input[name="src"][value="file"]').click();
      syncOk();
      return;
    }
    appSel.disabled = false;
    loadTables();
  })();
  m.el.querySelector("#ncOk").addEventListener("click", async (e) => {
    const btn = e.currentTarget, err = m.el.querySelector("#ncErr");
    const v = Object.fromEntries(new FormData(f).entries());
    err.textContent = "";
    if (!v.name?.trim()) { err.textContent = "Escribe un nombre."; return; }
    btn.disabled = true; btn.classList.add("busy");
    try {
      const meta = { name: v.name.trim(), description: v.description, tags: v.tags, color: v.color, visibility: v.visibility };
      const tagList = (v.tags || "").split(",").map((t) => t.trim()).filter(Boolean);
      const c = v.src === "file"
        ? (fileIn.files[0] ? await (() => { const bad = checkDataFile(fileIn.files[0], { max: CAPSULE_MAX_BYTES }); if (bad) throw new Error(bad); return api.uploadCapsule(fileIn.files[0], meta); })() : (() => { throw new Error("Elige un archivo."); })())
        : v.src === "connection"
          ? await api.createCapsuleFromConnection({ ...meta, tags: tagList, connection_id: conn.connectionId(), params: conn.params() })
          : await api.createCapsule({ ...meta, app_id: v.app_id, table: v.table, tags: (v.tags || "").split(",").map((t) => t.trim()).filter(Boolean) });
      m.close();
      toast(`Cápsula «${c.name}» creada: ${n0(c.rows)} filas en ${bytes(c.size_bytes)} (${Math.round(c.saving_pct)}% menos que en CSV).`);
      await reloadAll();
      openDetail(c.id, "resumen");
    } catch (x) { err.textContent = x.message; }
    btn.classList.remove("busy"); syncOk();
  });
}

function refreshCap(c) {
  const file = c.source_kind === "upload";
  if (file) { uploadVersion(c); return; }
  const viaConn = c.source_kind === "connection";
  const m = modal({
    title: `Actualizar «${c.name}»`,
    body: `<form class="cap-form" id="rfForm">
      ${viaConn
        ? `<p class="cfg-hint" style="margin-top:0">Se publicará <b>v${c.current_version + 1}</b> volviendo a extraer <b>${esc(c.source_table || "")}</b> de la conexión <b>${esc(c.source_conn_name || "eliminada")}</b>${c.source_connector ? ` (${esc(connLabel(c.source_connector))})` : ""} con los mismos parámetros de la primera vez.${c.source_conn_name ? "" : " La conexión ya no existe: no se puede actualizar."}</p>`
        : `<p class="cfg-hint" style="margin-top:0">Se publicará <b>v${c.current_version + 1}</b> con los datos actuales de <b>${esc(c.source_app_name || "")} › ${esc(c.source_table || "")}</b>.</p>
      <label class="fe-chk"><input type="checkbox" name="reload_source"/> Recargar antes la app de origen desde sus conexiones</label>`}
      <label class="fe-chk"><input type="checkbox" name="propagate" checked/> Llevar los datos nuevos a las ${n0(c.used_by || 0)} tabla(s) que la usan</label>
      <label>Nota de la versión<input name="message" maxlength="200" placeholder="Ej.: Corte de cierre de mes"/></label>
      <p class="fl-err" id="rfErr"></p></form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="rfOk">${svg("refresh")} Publicar versión</button>`,
  });
  m.el.querySelector("#rfOk").addEventListener("click", async (e) => {
    const f = m.el.querySelector("#rfForm"), btn = e.currentTarget;
    btn.disabled = true; btn.classList.add("busy");
    try {
      const r = await api.refreshCapsule(c.id, { reload_source: !!f.elements.reload_source?.checked, propagate: f.elements.propagate.checked, message: f.elements.message.value });
      m.close();
      toast(`«${r.name}» v${r.refreshed_version}: ${n0(r.rows)} filas${r.propagated ? ` · llegó a ${r.propagated} tabla(s)` : ""}.`);
      await reloadAll(st.open ? c.id : null);
    } catch (x) { m.el.querySelector("#rfErr").textContent = x.message; }
    btn.disabled = false; btn.classList.remove("busy");
  });
}

function uploadVersion(c) {
  const m = modal({
    title: `Nueva versión de «${c.name}» desde un archivo`,
    body: `<form class="cap-form" id="uvForm">
      <label class="cap-drop"><input type="file" name="file" accept="${DATA_ACCEPT}"/>${svg("notes")}<span>Elige el archivo Excel o CSV (hasta 50 MB; de un libro se usa la primera hoja)</span><small id="uvName"></small></label>
      <label class="fe-chk"><input type="checkbox" name="propagate" checked/> Llevar los datos nuevos a las apps que la usan</label>
      <label>Nota de la versión<input name="message" maxlength="200"/></label>
      <p class="fl-err" id="uvErr"></p></form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="uvOk">Publicar versión</button>`,
  });
  const f = m.el.querySelector("#uvForm");
  f.elements.file.addEventListener("change", () => { const x = f.elements.file.files[0]; m.el.querySelector("#uvName").textContent = x ? `${x.name} · ${bytes(x.size)}` : ""; });
  m.el.querySelector("#uvOk").addEventListener("click", async () => {
    const file = f.elements.file.files[0];
    if (!file) { m.el.querySelector("#uvErr").textContent = "Elige un archivo."; return; }
    const bad = checkDataFile(file, { max: CAPSULE_MAX_BYTES });
    if (bad) { m.el.querySelector("#uvErr").textContent = bad; return; }
    try {
      const r = await api.uploadCapsuleVersion(c.id, file, { propagate: f.elements.propagate.checked, message: f.elements.message.value });
      m.close(); toast(`«${r.name}» v${r.refreshed_version}: ${n0(r.rows)} filas.`); await reloadAll(st.open ? c.id : null);
    } catch (x) { m.el.querySelector("#uvErr").textContent = x.message; }
  });
}

function useInApp(c) {
  const m = modal({
    title: `Usar «${c.name}» en una app`,
    body: `<form class="cap-form" id="uaForm">
      <p class="cfg-hint" style="margin-top:0">Se crea una tabla alimentada por la cápsula. Cada recarga de la app trae su versión más reciente; si ya existe una tabla con ese nombre, se reemplaza.</p>
      <label>Aplicación<select name="app">${st.apps.map((a) => `<option value="${esc(a.id)}">${esc(a.name)} · ${esc(a.stage)}</option>`).join("")}</select></label>
      <label>Nombre de la tabla<input name="table_name" value="${esc(c.name)}" maxlength="80"/></label>
      <p class="fl-err" id="uaErr"></p></form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="uaOk">${svg("feed")} Cargar en la app</button>`,
  });
  m.el.querySelector("#uaOk").addEventListener("click", async (e) => {
    const f = m.el.querySelector("#uaForm"), btn = e.currentTarget;
    btn.disabled = true;
    try {
      const r = await api.loadCapsuleIntoApp(f.elements.app.value, c.id, f.elements.table_name.value.trim());
      m.close();
      toast(r.message);
      await reloadAll(st.open ? c.id : null);
    } catch (x) { m.el.querySelector("#uaErr").textContent = x.message; }
    btn.disabled = false;
  });
}

async function shareCap(c) {
  let targets = [], full = c;
  try { [targets, full] = await Promise.all([api.capsuleShareTargets(c.id), c.audience ? c : api.getCapsule(c.id)]); } catch (e) { toast(e.message, "err"); return; }
  const cur = new Map((full.audience?.shared_with || []).map((s) => [s.user_id, s.access]));
  const m = modal({
    title: `Acceso a «${c.name}»`, wide: true,
    body: `<form class="cap-form" id="shForm">
      <div><span class="cap-lbl">Visibilidad</span>${visPicker(full.visibility)}</div>
      <div class="cap-share-h"><span class="cap-lbl">Personas</span><div class="cfg-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg><input id="shQ" type="search" placeholder="Buscar persona" aria-label="Buscar persona"/></div></div>
      ${targets.length ? `<ul class="cap-share">${targets.map((u) => `<li data-n="${esc(norm(u.name + " " + u.email))}">
        <span class="cfg-avatar sm">${esc(initials(u.name))}</span>
        <span class="cap-p-n"><b>${esc(u.name)}</b><small>${esc(u.email)}${u.is_admin ? " · administrador (ya ve todas)" : ""}</small></span>
        <select name="acc_${esc(u.user_id)}" aria-label="Acceso de ${esc(u.name)}">
          <option value="">Sin acceso</option>
          <option value="view" ${cur.get(u.user_id) === "view" ? "selected" : ""}>Puede ver y usar</option>
          ${u.can_edit ? `<option value="edit" ${cur.get(u.user_id) === "edit" ? "selected" : ""}>Puede editar</option>` : ""}
        </select></li>`).join("")}</ul>`
        : `<p class="cfg-muted">No hay otras personas con permiso para ver cápsulas. Un administrador puede dárselo en Configuración.</p>`}
      <p class="cfg-hint">«Puede ver y usar»: la ve y la carga en sus apps. «Puede editar»: además publica versiones nuevas. Solo tú compartes, cambias la visibilidad o la eliminas. Cada persona nueva recibe un aviso en la campana.</p>
    </form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="shOk">Guardar</button>`,
  });
  const q = m.el.querySelector("#shQ");
  q.addEventListener("input", () => m.el.querySelectorAll(".cap-share li").forEach((li) => { li.hidden = !li.dataset.n.includes(norm(q.value)); }));
  m.el.querySelector("#shOk").addEventListener("click", async () => {
    const f = m.el.querySelector("#shForm");
    const people = [...f.querySelectorAll("select[name^='acc_']")].filter((s) => s.value).map((s) => ({ user_id: s.name.slice(4), access: s.value }));
    try {
      const r = await api.shareCapsule(c.id, people, f.elements.visibility.value);
      m.close();
      toast(`Acceso guardado: ${r.audience.total} ${r.audience.total === 1 ? "persona puede" : "personas pueden"} verla.`);
      await reloadAll(st.open ? c.id : null);
    } catch (x) { toast(x.message, "err"); }
  });
}

function editCap(c) {
  const m = modal({
    title: `Editar «${c.name}»`,
    body: `<form class="cap-form" id="edForm">
      <label>Nombre<input name="name" value="${esc(c.name)}" maxlength="80" ${c.can_manage ? "" : "disabled"}/></label>
      ${c.can_manage ? "" : `<small class="cfg-hint">Solo el dueño puede renombrarla.</small>`}
      <label>Descripción<textarea name="description" rows="3" maxlength="400">${esc(c.description || "")}</textarea></label>
      <div class="cap-grid2"><label>Etiquetas<input name="tags" value="${esc((c.tags || []).join(", "))}"/></label><label>Color${colorPicker(accentOf(c))}</label></div>
      <p class="fl-err" id="edErr"></p></form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="edOk">Guardar</button>`,
  });
  m.el.querySelector("#edOk").addEventListener("click", async () => {
    const f = m.el.querySelector("#edForm");
    const body = { description: f.elements.description.value, tags: f.elements.tags.value.split(",").map((t) => t.trim()).filter(Boolean), color: f.elements.color.value };
    if (c.can_manage) body.name = f.elements.name.value.trim();
    try { await api.updateCapsule(c.id, body); m.close(); toast("Cápsula actualizada."); await reloadAll(c.id); }
    catch (x) { m.el.querySelector("#edErr").textContent = x.message; }
  });
}

async function delCap(c) {
  const ok = await confirmBox({
    title: "Eliminar cápsula",
    message: `¿Eliminar <strong>${esc(c.name)}</strong> y sus ${(c.versions || []).length || "—"} versiones?${c.used_by ? ` Las ${c.used_by} tabla(s) que la usan conservan sus datos, pero dejarán de actualizarse desde ella.` : ""}`,
    okLabel: "Eliminar", danger: true,
  });
  if (!ok) return;
  try { const r = await api.deleteCapsule(c.id); toast(r.message); closeDetail(); await reloadAll(); } catch (e) { toast(e.message, "err"); }
}

/* =========================== arranque =========================== */
renderNav("nav", { active: "capsulas" });
wireAppsButton();
renderProfileMenu(authService);
render();
load().then(() => {
  render();
  const id = new URLSearchParams(location.search).get("id");
  if (id) openDetail(id, "resumen");
  // Desde «Carga de datos → DataFiles → Crear cápsula»: abre directamente el asistente de nueva cápsula.
  else if (new URLSearchParams(location.search).get("new") === "1") document.getElementById("capNew")?.click();
});
