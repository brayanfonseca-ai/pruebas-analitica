// capsulas.js — módulo Cápsulas: tablas ya extraídas y preparadas, guardadas en formato columnar comprimido (.pcap),
// que cualquier app carga sin volver a la fuente. Cada cápsula es de quien la crea; la comparte con personas
// (ver o editar) o la abre a toda la organización. La página muestra la galería de tarjetas, el detalle (resumen y
// linaje, esquema, datos, versiones, acceso y uso) y los asistentes para crear, actualizar, usar en una app y compartir.

import { renderNav, wireAppsButton, renderProfileMenu, svg } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import * as api from "./api.js";
import { esc, norm, initials, fmtDate, toast, modal, confirmBox, copyText } from "./ui-kit.js";

if (!authService.isAuthenticated()) location.replace("index.html");
if (!authService.can("capsules:view")) location.replace("inicio.html");

const main = document.getElementById("main");
const canCreate = authService.can("capsules:create");
const canCertify = authService.can("business:certify");
const st = { caps: [], apps: [], filter: "all", q: "", tag: "", sort: "recent", loading: true, error: "", open: null, tab: "resumen" };

const ACCENTS = ["#22d3ee", "#8b5cf6", "#6366f1", "#10b981", "#f59e0b", "#f43f5e", "#ec4899", "#0ea5e9"];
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
const ring = (k, r = 15, cls = "") => {
  const L = 2 * Math.PI * r;
  return `<svg class="cap-ring ${cls}" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="${r}" class="bg"/>
    <circle cx="20" cy="20" r="${r}" class="fg" stroke-dasharray="${(L * Math.max(0, Math.min(1, k))).toFixed(1)} ${L.toFixed(1)}"/></svg>`;
};
const capIcon = (cls = "") => `<svg class="cap-ico ${cls}" viewBox="0 0 48 48" aria-hidden="true">
  <defs><linearGradient id="cg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".95"/><stop offset="1" stop-color="currentColor" stop-opacity=".35"/></linearGradient></defs>
  <rect x="6" y="15" width="36" height="18" rx="9" fill="url(#cg)" fill-opacity=".18" stroke="currentColor" stroke-width="1.8"/>
  <path d="M24 15v18" stroke="currentColor" stroke-width="1.8"/>
  <rect x="9" y="18" width="13" height="12" rx="6" fill="currentColor" fill-opacity=".28" class="cap-fill"/>
  <circle cx="30" cy="22" r="1.6" fill="currentColor" class="cap-dot d1"/><circle cx="35" cy="26" r="1.2" fill="currentColor" class="cap-dot d2"/><circle cx="31" cy="28.5" r=".9" fill="currentColor" class="cap-dot d3"/></svg>`;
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
  if (c.visibility === "org") return `<span class="cap-vis org">${svg("users")}Toda la organización</span>`;
  if (!c.mine) return `<span class="cap-vis in">${svg("share")}De ${esc(c.owner_name || "otra persona")}</span>`;
  return `<span class="cap-vis priv">${svg("lock")}${shared ? `Compartida con ${shared}` : "Privada"}</span>`;
}
const accessLabel = (a) => ({ manage: "Dueño", edit: "Puede editar", view: "Solo lectura" }[a] || a);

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
    && (!q || norm(`${c.name} ${c.description} ${(c.tags || []).join(" ")} ${c.source_app_name || ""} ${c.source_table || ""} ${c.owner_name || ""}`).includes(q)));
  const by = { recent: (a, b) => String(b.refreshed_at || b.updated_at).localeCompare(String(a.refreshed_at || a.updated_at)),
    name: (a, b) => a.name.localeCompare(b.name, "es"), rows: (a, b) => b.rows - a.rows, size: (a, b) => b.size_bytes - a.size_bytes,
    used: (a, b) => (b.used_by || 0) - (a.used_by || 0) }[st.sort];
  return list.sort(by);
}

/* =========================== galería =========================== */
function render() {
  const all = st.caps;
  const saved = all.reduce((s, c) => s + Math.max(0, (c.raw_bytes || 0) - (c.size_bytes || 0)), 0);
  const tags = [...new Set(all.flatMap((c) => c.tags || []))].sort();
  const list = visible();
  main.innerHTML = `
    <section class="cap-hero">
      <div class="cap-hero-bg" aria-hidden="true">${capIcon("cap-hero-ico")}</div>
      <div class="cap-hero-t">
        <span class="cap-kicker">${svg("capsule")} Datos listos para reutilizar</span>
        <h1>Cápsulas</h1>
        <p>Extrae y prepara una tabla una sola vez, guárdala comprimida y úsala en todas tus apps sin volver a la fuente. Cada cápsula guarda su historial de versiones y su linaje, y tú decides quién la ve.</p>
      </div>
      <div class="cap-stats">
        <div><b>${n0(all.length)}</b><span>cápsulas</span></div>
        <div><b>${n0(all.reduce((s, c) => s + (c.rows || 0), 0))}</b><span>filas encapsuladas</span></div>
        <div><b>${bytes(saved)}</b><span>espacio ahorrado</span></div>
        <div><b>${n0(all.reduce((s, c) => s + (c.used_by || 0), 0))}</b><span>tablas alimentadas</span></div>
      </div>
      ${canCreate ? `<button type="button" class="q-btn primary cap-new" id="capNew">${svg("plus")} Nueva cápsula</button>` : ""}
    </section>
    <div class="cap-bar">
      <div class="cap-seg" role="tablist">${[["all", "Todas"], ["mine", "Mías"], ["shared", "Compartidas conmigo"], ["org", "Organización"], ["certified", "Certificadas"]]
        .map(([k, l]) => `<button type="button" role="tab" class="${st.filter === k ? "on" : ""}" data-filter="${k}" aria-selected="${st.filter === k}">${l}</button>`).join("")}</div>
      <div class="cfg-search cap-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="capQ" type="search" placeholder="Buscar por nombre, etiqueta, app o dueño" value="${esc(st.q)}" aria-label="Buscar cápsulas"/></div>
      <select id="capSort" aria-label="Ordenar">${[["recent", "Más recientes"], ["name", "Nombre"], ["rows", "Más filas"], ["size", "Más pesadas"], ["used", "Más usadas"]]
        .map(([k, l]) => `<option value="${k}" ${st.sort === k ? "selected" : ""}>${l}</option>`).join("")}</select>
    </div>
    ${tags.length ? `<div class="cap-tags">${["", ...tags].map((t) => `<button type="button" class="cap-tag ${st.tag === t ? "on" : ""}" data-tag="${esc(t)}">${t ? "#" + esc(t) : "Todas las etiquetas"}</button>`).join("")}</div>` : ""}
    ${body(list)}`;
  wire();
}

function body(list) {
  if (st.loading) return `<div class="cap-grid">${Array.from({ length: 6 }, () => `<div class="cap-card skeleton"></div>`).join("")}</div>`;
  if (st.error) return `<div class="cfg-card cfg-pad"><p class="cn-status err">${esc(st.error)}</p></div>`;
  if (!st.caps.length) return `<div class="cap-empty">
      ${capIcon("cap-empty-ico")}
      <h2>Tu primera cápsula</h2>
      <p>Toma una tabla ya preparada de cualquier app (o un archivo CSV/Excel) y encapsúlala: queda comprimida, versionada y lista para que otras apps la carguen con una sola línea.</p>
      <code>LOAD * FROM [capsule://Ventas 2026];</code>
      ${canCreate ? `<button type="button" class="q-btn primary" id="capNew2">${svg("plus")} Crear cápsula</button>` : `<p class="cfg-muted">Cuando alguien comparta una cápsula contigo aparecerá aquí.</p>`}
    </div>`;
  if (!list.length) return `<div class="cfg-card cn-empty"><p>Ninguna cápsula coincide con el filtro.</p></div>`;
  return `<div class="cap-grid">${list.map(card).join("")}</div>`;
}

function card(c, i) {
  const f = fresh(c.refreshed_at);
  const color = accentOf(c);
  return `<article class="cap-card ${c.last_status === "error" ? "failed" : ""}" data-id="${esc(c.id)}" style="--cap:${color};--i:${i}" tabindex="0" aria-label="Cápsula ${esc(c.name)}">
    <div class="cap-glare" aria-hidden="true"></div>
    <header class="cap-head">
      <div class="cap-badge">${capIcon()}</div>
      <div class="cap-t"><h3 title="${esc(c.name)}">${esc(c.name)}</h3>
        <small>${c.source_kind === "upload" ? `${svg("notes")}Archivo · ${esc(c.source_table || "")}` : `${svg("catalog")}${esc(c.source_app_name || "App eliminada")} › ${esc(c.source_table || "")}`}</small></div>
      <div class="cap-flags">
        ${c.certified ? `<span class="cap-seal" title="Certificada por ${esc(c.certified_by || "")}">${svg("check")}</span>` : ""}
        <span class="cap-ver" title="Versión actual">v${c.current_version}</span>
      </div>
    </header>
    ${c.description ? `<p class="cap-desc">${esc(c.description)}</p>` : ""}
    ${dna(c.schema)}
    <div class="cap-metrics">
      <div><b>${n0(c.rows)}</b><span>filas</span></div>
      <div><b>${n0(c.columns)}</b><span>columnas</span></div>
      <div><b>${bytes(c.size_bytes)}</b><span>en disco</span></div>
      <div class="cap-save" title="Pesa ${bytes(c.size_bytes)} frente a ${bytes(c.raw_bytes)} como CSV">${ring((c.saving_pct || 0) / 100, 15, "save")}<b>${Math.round(c.saving_pct || 0)}%</b><span>ahorro</span></div>
    </div>
    ${(c.tags || []).length ? `<div class="cap-chips">${c.tags.map((t) => `<span>#${esc(t)}</span>`).join("")}</div>` : ""}
    <footer class="cap-foot">
      <span class="cap-fresh ${f.cls}" title="Última actualización: ${esc(fmtDate(c.refreshed_at))}">${ring(f.k, 15, "fresh " + f.cls)}<span>${c.last_status === "error" ? "Falló la última actualización" : ago(c.refreshed_at)}</span></span>
      <span class="cap-used" title="Tablas de apps que se alimentan de esta cápsula">${svg("feed")}${c.used_by || 0}</span>
      ${visBadge(c)}
    </footer>
    <div class="cap-actions">
      <button type="button" class="cap-act" data-act="open" title="Ver detalle">${svg("eye")}<span>Abrir</span></button>
      <button type="button" class="cap-act" data-act="use" title="Cargar en una app">${svg("feed")}<span>Usar</span></button>
      ${c.can_edit ? `<button type="button" class="cap-act" data-act="refresh" title="Publicar una versión nueva">${svg("refresh")}<span>Actualizar</span></button>` : ""}
      ${c.can_manage ? `<button type="button" class="cap-act" data-act="share" title="Compartir">${svg("share")}<span>Compartir</span></button>` : ""}
    </div>
  </article>`;
}

function wire() {
  main.querySelectorAll("[data-filter]").forEach((b) => b.addEventListener("click", () => { st.filter = b.dataset.filter; render(); }));
  main.querySelectorAll("[data-tag]").forEach((b) => b.addEventListener("click", () => { st.tag = b.dataset.tag; render(); }));
  const q = main.querySelector("#capQ");
  q?.addEventListener("input", () => { st.q = q.value; const p = q.selectionStart; render(); const nq = main.querySelector("#capQ"); nq.focus(); nq.setSelectionRange(p, p); });
  main.querySelector("#capSort")?.addEventListener("change", (e) => { st.sort = e.target.value; render(); });
  main.querySelectorAll("#capNew, #capNew2").forEach((b) => b.addEventListener("click", newCapsule));
  main.querySelectorAll(".cap-card[data-id]").forEach((el) => {
    const c = st.caps.find((x) => x.id === el.dataset.id);
    el.addEventListener("pointermove", (e) => tilt(el, e));
    el.addEventListener("pointerleave", () => { el.style.removeProperty("--rx"); el.style.removeProperty("--ry"); });
    el.addEventListener("click", (e) => { const a = e.target.closest("[data-act]"); act(a ? a.dataset.act : "open", c); });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter") openDetail(c.id); });
  });
}

/** Inclinación 3D y brillo que sigue al puntero (desactivado si el sistema pide menos movimiento). */
function tilt(el, e) {
  if (document.documentElement.dataset.motion === "off") return;
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
  el.style.setProperty("--rx", `${(0.5 - y) * 7}deg`);
  el.style.setProperty("--ry", `${(x - 0.5) * 9}deg`);
  el.style.setProperty("--mx", `${x * 100}%`);
  el.style.setProperty("--my", `${y * 100}%`);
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
  const tabs = [["resumen", "Resumen", "analyze"], ["esquema", "Esquema", "catalog"], ["datos", "Datos", "pages"], ["versiones", "Versiones", "refresh"], ["acceso", "Acceso", "lock"], ["uso", "Uso", "script"]];
  dr.innerHTML = `<aside class="cap-drawer" role="dialog" aria-modal="true" aria-label="Cápsula ${esc(c.name)}" style="--cap:${accentOf(c)}">
    <header class="cap-dh">
      <div class="cap-badge lg">${capIcon()}</div>
      <div class="cap-dh-t">
        <h2>${esc(c.name)} ${c.certified ? `<span class="cap-seal" title="Certificada por ${esc(c.certified_by || "")}">${svg("check")}</span>` : ""}</h2>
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
    <nav class="cap-dtabs" role="tablist">${tabs.map(([k, l, ic]) => `<button type="button" role="tab" class="${st.tab === k ? "on" : ""}" data-tab="${k}">${svg(ic)}${l}</button>`).join("")}</nav>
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
      <div class="cap-kpi-ring">${ring((c.saving_pct || 0) / 100, 16, "save")}<div><span>Compresión</span><b>${Math.round(c.saving_pct || 0)}%</b></div></div>
      <div class="cap-kpi-ring">${ring(f.k, 16, "fresh " + f.cls)}<div><span>Actualizada</span><b>${ago(c.refreshed_at)}</b><small>${esc(fmtDate(c.refreshed_at))}</small></div></div>
    </div>
    <h3 class="cap-h">ADN de columnas</h3>
    ${dna(c.schema, 80)}
    <div class="cap-legend"><span><i class="txt"></i>Texto</span><span><i class="num"></i>Número</span><span><i class="date"></i>Fecha</span></div>
    <h3 class="cap-h">Linaje</h3>
    ${lineage(c)}
    <dl class="cap-meta">
      <dt>Dueño</dt><dd>${esc(c.owner_name || "—")}</dd>
      <dt>Creada</dt><dd>${esc(fmtDate(c.created_at))}</dd>
      <dt>Origen</dt><dd>${c.source_kind === "upload" ? `Archivo «${esc(c.source_table || "")}»` : `${esc(c.source_app_name || "App eliminada")} › ${esc(c.source_table || "")}`}</dd>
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
  const src = c.source_kind === "upload" ? { a: "Archivo", b: c.source_table || "" } : { a: c.source_app_name || "App eliminada", b: c.source_table || "" };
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
      <span class="cap-via ${via[p.via]?.[1] || ""}">${via[p.via]?.[0] || p.via}</span>
      <span class="cap-acc ${p.access}">${accessLabel(p.access)}</span></li>`).join("")}</ul>
    <p class="cfg-hint">${svg("info")} Además, ${a.admins === 1 ? "el administrador puede" : `los ${n0(a.admins)} administradores pueden`} ver y gestionar todas las cápsulas de la plataforma.</p>`;
}

function usageTab(c) {
  const uses = c.usages || [];
  return `
    <h3 class="cap-h">En el script de carga</h3>
    <div class="cap-code"><code>${esc(c.script)}</code><button type="button" class="cfg-icon" data-copy title="Copiar">${svg("copy")}</button></div>
    <p class="cfg-hint">«Usar en app» crea la tabla y la deja alimentada por la cápsula: cada recarga de la app trae la versión más reciente, si quien recarga tiene acceso a la cápsula.</p>
    <h3 class="cap-h">Apps que la usan (${uses.length})</h3>
    ${uses.length ? `<ul class="cap-uses">${uses.map((u) => `<li><a href="app.html?app=${encodeURIComponent(u.app_id)}#datos">${svg("catalog")}<b>${esc(u.app_name)}</b><span>${esc(u.table_name)}</span></a><time>${esc(fmtDate(u.loaded_at, false))}</time></li>`).join("")}</ul>`
      : `<p class="cfg-muted">Ninguna app la usa todavía.</p>`}
    <h3 class="cap-h">En automatizaciones</h3>
    <ul class="cap-auto">
      <li>${svg("auto")}<span><b>Actualizar cápsula</b>Programa una versión nueva cada día y llévala a todas las apps (plantilla «Cápsula diaria»).</span></li>
      <li>${svg("auto")}<span><b>Al actualizarse una cápsula</b>Dispara otros procesos cuando publica una versión o falla.</span></li>
      <li>${svg("auto")}<span><b>Leer cápsula</b>Pasa sus registros a un correo, WhatsApp, agente de IA o webhook.</span></li>
    </ul>
    ${authService.can("charts:edit") ? `<a class="q-btn" href="automatizaciones.html">${svg("auto")} Ir a Automatizaciones</a>` : ""}`;
}

function wireTab(c, dr) {
  if (st.tab === "datos") loadData(c);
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

function newCapsule() {
  const m = modal({
    title: "Nueva cápsula", wide: true,
    body: `<form class="cap-form" id="ncForm">
      <div class="cap-src" role="tablist">
        <label><input type="radio" name="src" value="table" checked/><span>${svg("catalog")}<b>Desde una app</b><small>Una tabla ya preparada, con sus renombres y columnas ocultas</small></span></label>
        <label><input type="radio" name="src" value="file"/><span>${svg("notes")}<b>Desde un archivo</b><small>CSV o Excel de hasta 50 MB</small></span></label>
      </div>
      <div data-when="table" class="cap-grid2">
        <label>Aplicación<select name="app_id">${st.apps.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join("") || "<option value=''>No tienes apps</option>"}</select></label>
        <label>Tabla<select name="table"><option value="">Cargando…</option></select></label>
      </div>
      <div data-when="file" hidden><label class="cap-drop" id="ncDrop"><input type="file" name="file" accept=".csv,.xlsx,.xls,.txt"/>${svg("notes")}<span>Arrastra el archivo aquí o <u>elígelo</u></span><small id="ncFileName"></small></label></div>
      <label>Nombre<input name="name" required maxlength="80" placeholder="Ej.: Ventas consolidadas 2026"/></label>
      <label>Descripción<textarea name="description" rows="2" maxlength="400" placeholder="Qué contiene, de dónde sale y para qué sirve"></textarea></label>
      <div class="cap-grid2"><label>Etiquetas<input name="tags" placeholder="ventas, finanzas"/></label><label>Color${colorPicker(ACCENTS[0])}</label></div>
      <div><span class="cap-lbl">Quién la ve</span>${visPicker()}</div>
      <p class="fl-err" id="ncErr"></p>
    </form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="ncOk">${svg("capsule")} Encapsular</button>`,
  });
  const f = m.el.querySelector("#ncForm");
  const appSel = f.elements.app_id, tblSel = f.elements.table;
  const loadTables = async () => {
    tblSel.innerHTML = `<option value="">Cargando…</option>`;
    if (!appSel.value) { tblSel.innerHTML = `<option value="">—</option>`; return; }
    try {
      const ts = await api.listTables(appSel.value);
      tblSel.innerHTML = ts.length ? ts.map((t) => `<option value="${esc(t.name)}">${esc(t.name)} · ${n0(t.rows)} filas</option>`).join("") : `<option value="">La app no tiene tablas</option>`;
      if (!f.elements.name.value && ts[0]) f.elements.name.value = `${ts[0].name}`;
    } catch (e) { tblSel.innerHTML = `<option value="">${esc(e.message)}</option>`; }
  };
  appSel.addEventListener("change", loadTables);
  tblSel.addEventListener("change", () => { if (!f.elements.name.dataset.touched) f.elements.name.value = tblSel.value; });
  f.elements.name.addEventListener("input", () => { f.elements.name.dataset.touched = "1"; });
  f.querySelectorAll('input[name="src"]').forEach((r) => r.addEventListener("change", () => {
    f.querySelectorAll("[data-when]").forEach((d) => { d.hidden = d.dataset.when !== f.elements.src.value; });
  }));
  const drop = m.el.querySelector("#ncDrop"), fileIn = f.elements.file;
  const showFile = () => { const fl = fileIn.files[0]; m.el.querySelector("#ncFileName").textContent = fl ? `${fl.name} · ${bytes(fl.size)}` : ""; if (fl && !f.elements.name.dataset.touched) f.elements.name.value = fl.name.replace(/\.[^.]+$/, ""); };
  fileIn.addEventListener("change", showFile);
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files[0]) { fileIn.files = e.dataTransfer.files; showFile(); } });
  loadTables();
  m.el.querySelector("#ncOk").addEventListener("click", async (e) => {
    const btn = e.currentTarget, err = m.el.querySelector("#ncErr");
    const v = Object.fromEntries(new FormData(f).entries());
    err.textContent = "";
    if (!v.name?.trim()) { err.textContent = "Escribe un nombre."; return; }
    btn.disabled = true; btn.classList.add("busy");
    try {
      const meta = { name: v.name.trim(), description: v.description, tags: v.tags, color: v.color, visibility: v.visibility };
      const c = v.src === "file"
        ? (fileIn.files[0] ? await api.uploadCapsule(fileIn.files[0], meta) : (() => { throw new Error("Elige un archivo."); })())
        : await api.createCapsule({ ...meta, app_id: v.app_id, table: v.table, tags: (v.tags || "").split(",").map((t) => t.trim()).filter(Boolean) });
      m.close();
      toast(`Cápsula «${c.name}» creada: ${n0(c.rows)} filas en ${bytes(c.size_bytes)} (${Math.round(c.saving_pct)}% menos que en CSV).`);
      await reloadAll();
      openDetail(c.id, "resumen");
    } catch (x) { err.textContent = x.message; }
    btn.disabled = false; btn.classList.remove("busy");
  });
}

function refreshCap(c) {
  const file = c.source_kind === "upload";
  if (file) { uploadVersion(c); return; }
  const m = modal({
    title: `Actualizar «${c.name}»`,
    body: `<form class="cap-form" id="rfForm">
      <p class="cfg-hint" style="margin-top:0">Se publicará <b>v${c.current_version + 1}</b> con los datos actuales de <b>${esc(c.source_app_name || "")} › ${esc(c.source_table || "")}</b>.</p>
      <label class="fe-chk"><input type="checkbox" name="reload_source"/> Recargar antes la app de origen desde sus conexiones</label>
      <label class="fe-chk"><input type="checkbox" name="propagate" checked/> Llevar los datos nuevos a las ${n0(c.used_by || 0)} tabla(s) que la usan</label>
      <label>Nota de la versión<input name="message" maxlength="200" placeholder="Ej.: Corte de cierre de mes"/></label>
      <p class="fl-err" id="rfErr"></p></form>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="rfOk">${svg("refresh")} Publicar versión</button>`,
  });
  m.el.querySelector("#rfOk").addEventListener("click", async (e) => {
    const f = m.el.querySelector("#rfForm"), btn = e.currentTarget;
    btn.disabled = true; btn.classList.add("busy");
    try {
      const r = await api.refreshCapsule(c.id, { reload_source: f.elements.reload_source.checked, propagate: f.elements.propagate.checked, message: f.elements.message.value });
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
      <label class="cap-drop"><input type="file" name="file" accept=".csv,.xlsx,.xls,.txt"/>${svg("notes")}<span>Elige el archivo CSV o Excel</span><small id="uvName"></small></label>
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
});
