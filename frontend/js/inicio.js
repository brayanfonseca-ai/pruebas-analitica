// inicio.js — Inicio: tablero de uso de los tableros (apps) que la persona puede ver.
// Visitas y personas del periodo con su tendencia, visitas por día, uso por tablero (con sus hojas más vistas),
// tableros sin uso y lo que la persona abrió hace poco. Los datos salen de GET /api/v1/usage; cada apertura de una
// app u hoja la registra app.js / app-hoja.js (POST /api/v1/usage/views).
// Lo que antes vivía aquí (preguntar a los datos y las apps recientes) está ahora en Aplicaciones.

import { renderProfileMenu, svg } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import { usageDashboard } from "./api.js";

if (!authService.isAuthenticated()) location.replace("index.html");

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const n0 = (n) => Number(n || 0).toLocaleString("es-CO");
const STAGE = { personal: "Personal", desarrollo: "Desarrollo", produccion: "Producción" };
const $ = (id) => document.getElementById(id);
const st = { days: Number(localStorage.getItem("ds.usage.days")) || 30, data: null, q: "" };

function rel(iso) {
  const t = Date.parse(iso || "");
  if (!t) return "";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "hace un momento";
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  if (s < 30 * 86400) return `hace ${Math.round(s / 86400)} d`;
  return new Date(t).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" });
}
const dayLabel = (d) => new Date(`${d}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "short" });

/** «▲ 12 %», «▼ 8 %», «= 0 %» o «Nuevo» (sin visitas en el periodo anterior). */
function trend(pct, cur) {
  if (pct === null || pct === undefined) return cur > 0 ? `<span class="us-trend new" title="Sin visitas en el periodo anterior">Nuevo</span>` : "";
  if (pct === 0) return `<span class="us-trend flat" title="Igual que el periodo anterior">= 0 %</span>`;
  const up = pct > 0;
  return `<span class="us-trend ${up ? "up" : "down"}" title="Frente a los ${st.days} días anteriores">${up ? "▲" : "▼"} ${Math.abs(pct)} %</span>`;
}

/** Mini serie diaria (SVG). */
function spark(values) {
  const max = Math.max(1, ...values);
  const w = 120, h = 30, n = values.length;
  const pts = values.map((v, i) => `${n === 1 ? w : (i * w) / (n - 1)},${h - 2 - (v / max) * (h - 4)}`).join(" ");
  return `<svg class="us-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="0,${h} ${pts} ${w},${h}" class="area"/><polyline points="${pts}" class="line"/></svg>`;
}

function renderKpis(t) {
  const kpi = (ico, label, value, extra, cls = "") => `
    <div class="us-kpi ${cls}">
      <span class="us-kpi-ico">${svg(ico)}</span>
      <span class="us-kpi-t"><small>${label}</small><b>${value}</b>${extra ? `<em>${extra}</em>` : ""}</span>
    </div>`;
  $("usKpis").innerHTML =
    kpi("eye", "Visitas", n0(t.views), `${trend(t.views_trend_pct, t.views)} <span class="us-kpi-prev">antes ${n0(t.prev_views)}</span>`) +
    kpi("users", "Personas activas", n0(t.users), `${trend(t.prev_users ? Math.round(((t.users - t.prev_users) * 100) / t.prev_users) : null, t.users)} <span class="us-kpi-prev">antes ${n0(t.prev_users)}</span>`) +
    kpi("analyze", "Tableros con uso", `${n0(t.apps_used)} <span class="us-of">de ${n0(t.apps)}</span>`, t.apps ? `<span class="us-bar"><i style="width:${Math.round((t.apps_used * 100) / t.apps)}%"></i></span>` : "") +
    kpi("alert", "Sin uso en el periodo", n0(t.apps_idle), t.apps_idle ? "Nadie los abrió" : "Todos se usaron", t.apps_idle ? "warn" : "ok");
}

function renderChart(daily) {
  const total = daily.reduce((s, d) => s + d.views, 0);
  $("usChartSub").textContent = total ? `${n0(total)} visitas en ${st.days} días` : "";
  if (!total) {
    $("usChart").innerHTML = `<div class="us-empty">${svg("analyze")}<p>Todavía no hay visitas en este periodo.</p><small>Se cuentan desde que se activó el registro de uso, cada vez que alguien abre un tablero.</small></div>`;
    return;
  }
  const max = Math.max(...daily.map((d) => d.views));
  // Se dibuja al ancho real del panel (sin estirar el SVG, que deformaría las etiquetas).
  const W = Math.max(320, $("usChart").clientWidth || 720), H = 200, pad = 30, bw = (W - pad) / daily.length;
  const bars = daily.map((d, i) => {
    const h = d.views ? Math.max(3, (d.views / max) * (H - 30)) : 0;
    return `<g><rect x="${pad + i * bw + bw * 0.14}" y="${H - 18 - h}" width="${Math.max(2, bw * 0.72)}" height="${h}" rx="${Math.min(4, bw * 0.3)}"/>
      <rect class="hit" x="${pad + i * bw}" y="0" width="${bw}" height="${H - 18}"><title>${esc(dayLabel(d.date))}: ${n0(d.views)} visita${d.views === 1 ? "" : "s"}</title></rect></g>`;
  }).join("");
  const step = Math.ceil(daily.length / 6);
  const labels = daily.map((d, i) => (i % step === 0 || i === daily.length - 1) && !(i !== daily.length - 1 && daily.length - 1 - i < step / 2)
    ? `<text x="${pad + i * bw + bw / 2}" y="${H - 3}" text-anchor="middle">${esc(dayLabel(d.date))}</text>` : "").join("");
  $("usChart").innerHTML = `<svg class="us-bars" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Visitas por día">
    <line x1="${pad}" y1="${H - 18}" x2="${W}" y2="${H - 18}" class="axis"/>
    <text x="0" y="12" class="max">${n0(max)}</text>${bars}${labels}</svg>`;
}

function renderMine(mine) {
  $("usMine").innerHTML = mine.length
    ? mine.map((m) => `<a class="us-mine-it" href="app.html?app=${encodeURIComponent(m.id)}">
        <span class="us-mine-ico">${svg("analyze")}</span>
        <span class="us-mine-t"><b>${esc(m.name)}</b><small><span class="ds-stage ${esc(m.stage)}"><span class="ds-stage-dot"></span>${esc(STAGE[m.stage] || m.stage)}</span> · ${esc(rel(m.last_viewed_at))}</small></span>
      </a>`).join("")
    : `<p class="cfg-muted us-pad">Cuando abras tableros aparecerán aquí para volver con un clic. <a href="catalogo.html">Ver aplicaciones</a></p>`;
}

function renderTop(top) {
  $("usTopWrap").hidden = !top;
  if (!top) return;
  const max = Math.max(1, ...top.map((x) => x.views));
  $("usTop").innerHTML = top.length
    ? top.map((x) => `<div class="us-top-it"><span>${esc(x.name)}</span><span class="us-bar"><i style="width:${Math.round((x.views * 100) / max)}%"></i></span><b>${n0(x.views)}</b></div>`).join("")
    : `<p class="cfg-muted us-pad">Nadie ha abierto tableros en este periodo.</p>`;
}

function appCard(a) {
  const sheets = a.top_sheets.length
    ? `<ul class="us-sheets">${a.top_sheets.map((s) => `<li><a href="app.html?app=${encodeURIComponent(a.id)}&sheet=${encodeURIComponent(s.id)}">${esc(s.title)}</a><span>${n0(s.views)}</span></li>`).join("")}</ul>`
    : "";
  return `
    <article class="cn-card us-app" style="--cn-c:${a.views ? "var(--ds-a)" : "var(--ds-border-2)"}">
      <div class="cn-card-top">
        <span class="us-app-ico">${svg("analyze")}</span>
        <div class="cn-card-t">
          <h3 title="${esc(a.name)}"><a href="app.html?app=${encodeURIComponent(a.id)}">${esc(a.name)}</a></h3>
          <small><span class="ds-stage ${esc(a.stage)}"><span class="ds-stage-dot"></span>${esc(STAGE[a.stage] || a.stage)}</span>${a.owner_name ? ` · ${esc(a.owner_name)}` : ""}</small>
        </div>
        ${trend(a.trend_pct, a.views)}
      </div>
      <div class="us-app-nums">
        <div><b>${n0(a.views)}</b><small>visitas</small></div>
        <div><b>${n0(a.users)}</b><small>${a.users === 1 ? "persona" : "personas"}</small></div>
        ${spark(a.daily)}
      </div>
      ${sheets ? `<div class="us-app-sub">Hojas más vistas</div>${sheets}` : ""}
      <div class="cn-card-foot">
        <small>${a.last_viewed_at ? `Última visita ${esc(rel(a.last_viewed_at))}${a.last_viewed_by ? ` · ${esc(a.last_viewed_by)}` : ""}` : "Nunca se ha abierto"}</small>
        <a class="q-btn us-open" href="app.html?app=${encodeURIComponent(a.id)}">Abrir</a>
      </div>
    </article>`;
}

function renderApps() {
  const d = st.data;
  if (!d) return;
  const q = st.q.trim().toLowerCase();
  const used = d.apps.filter((a) => a.views > 0 && (!q || a.name.toLowerCase().includes(q)));
  const idle = d.apps.filter((a) => !a.views && (!q || a.name.toLowerCase().includes(q)));
  $("usApps").innerHTML = used.length
    ? used.map(appCard).join("")
    : `<div class="cfg-card cn-empty us-none"><div class="cn-empty-ic">${svg("eye")}</div><h3>${d.apps.length ? (q ? "Ningún tablero coincide" : "Ningún tablero se abrió en este periodo") : "Aún no puedes ver tableros"}</h3>
        <p>${d.apps.length ? "Las visitas se cuentan cada vez que alguien abre un tablero o una de sus hojas." : "Cuando te compartan o publiquen una aplicación, su uso aparecerá aquí."}</p></div>`;
  $("usIdleSec").hidden = !idle.length;
  $("usIdleSub").textContent = idle.length ? `${n0(idle.length)} tablero${idle.length === 1 ? "" : "s"} que nadie abrió en ${st.days} días` : "";
  $("usIdle").innerHTML = idle.map((a) => `<a class="us-idle-it" href="app.html?app=${encodeURIComponent(a.id)}">
      <b>${esc(a.name)}</b><small>${a.last_viewed_at ? `Última visita ${esc(rel(a.last_viewed_at))}` : "Nunca se ha abierto"}</small></a>`).join("");
}

async function load() {
  document.querySelectorAll("#usRange .cfg-tab").forEach((b) => {
    const on = Number(b.dataset.days) === st.days;
    b.classList.toggle("on", on);
    b.setAttribute("aria-selected", String(on));
  });
  $("usKpis").innerHTML = `<div class="us-kpi skel"></div>`.repeat(4);
  if (!st.data) $("usApps").innerHTML = `<p class="cfg-muted">Cargando el uso de tus tableros…</p>`;
  try {
    st.data = await usageDashboard(st.days);
    renderKpis(st.data.totals);
    renderChart(st.data.daily);
    renderMine(st.data.mine);
    renderTop(st.data.top_users);
    renderApps();
  } catch (e) {
    $("usKpis").innerHTML = "";
    $("usApps").innerHTML = `<p class="cn-status err">No se pudo cargar el uso de los tableros: ${esc(e.message)}</p>`;
  }
}

function renderGreeting() {
  const name = authService.current()?.name || "Usuario";
  const h = new Date().getHours();
  $("greeting").textContent = `${h < 12 ? "Buenos días" : h < 19 ? "Buenas tardes" : "Buenas noches"}, ${name}.`;
}

$("usRange").addEventListener("click", (e) => {
  const b = e.target.closest("[data-days]");
  if (!b || Number(b.dataset.days) === st.days) return;
  st.days = Number(b.dataset.days);
  localStorage.setItem("ds.usage.days", String(st.days));
  load();
});
$("usQ").addEventListener("input", (e) => { st.q = e.target.value; renderApps(); });
let resizeT = 0;
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => st.data && renderChart(st.data.daily), 150); });
$("topCreate")?.addEventListener("click", () => { location.href = "crear.html"; });

renderProfileMenu(authService);
renderGreeting();
load();
