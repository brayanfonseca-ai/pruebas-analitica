// catalogo.js — lista/crea/abre aplicaciones. Las apps viven en el backend
// (FEAT-002); aquí solo transportamos via js/api.js. Reutiliza el chrome del hub.

import { renderNav, wireAppsButton, renderProfileMenu, svg } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import { listApps, createApp, deleteApp, usageDashboard, listSpaces } from "./api.js";
import { appMenuBtn, registerApps, onAppsChanged, hasPublishedCopy } from "./app-menu.js";
import { mountAsk } from "./ask-home.js";
import { confirmBox, toast } from "./ui-kit.js";
import { spaceLabel, isPublishedCopy } from "./publish-modal.js";

// Guard de sesión.
if (!authService.isAuthenticated()) {
  location.replace("index.html");
}

const grid = document.getElementById("appsGrid");
const searchInput = document.getElementById("searchInput");
let apps = [];

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return esc(iso);
  return d.toLocaleDateString("es", { year: "numeric", month: "short", day: "numeric" });
}

/** Entorno de una app para el indicador de la tarjeta: Producción (espacio gestionado), Desarrollo (compartido) o Personal. */
function envOf(a) {
  if (a.space_type === "managed" || a.stage === "produccion") return { key: "prod", label: "Producción", title: "Versión publicada en un espacio gestionado: es la que ven los usuarios finales" };
  if (a.space_type === "shared" || a.stage === "desarrollo") return { key: "dev", label: "Desarrollo", title: "Copia de trabajo en un espacio compartido: aquí se edita y se prueba antes de publicar" };
  return { key: "personal", label: "Personal", title: "Solo la ves tú" };
}
/** Tarjeta de aplicación (mismo estilo para «Abiertas hace poco» y «Todas las aplicaciones»). */
function appCardHtml(a, when = "") {
  const env = envOf(a);
  const copy = isPublishedCopy(a);
  const hasProd = !copy && hasPublishedCopy(a.id);
  const sheets = a.sheets ? `${a.published}/${a.sheets} hojas publicadas` : "Sin hojas";
  return `
    <article class="q-home-card ds-app-tile env-${env.key}" data-id="${esc(a.id)}">
      ${appMenuBtn(a.id)}
      ${authService.can("apps:delete") ? `<button type="button" class="ds-tile-del" title="Eliminar" aria-label="Eliminar ${esc(a.name)}" data-del="${esc(a.id)}">✕</button>` : ""}
      <a class="ds-tile-link" href="app.html?app=${encodeURIComponent(a.id)}">
        <div class="q-home-thumb">
          <span class="ds-env-badge env-${env.key}" title="${esc(env.title)}"><span class="ds-env-dot"></span>${esc(env.label)}${copy ? ` · v${esc(a.publish_version ?? 1)}` : ""}</span>
          ${svg("analyze")}
        </div>
        <div class="q-home-body">
          <div class="q-home-name" title="${esc(a.name)}">${esc(a.name)}</div>
          <div class="q-home-meta"><span class="ds-stage ${esc(a.stage)}"><span class="ds-stage-dot"></span>${esc(spaceLabel(a))}</span>
            ${hasProd ? `<span class="ds-env-link" title="Esta app de desarrollo tiene una versión publicada en producción">↗ Publicada en producción</span>` : ""}
            ${copy ? `<span class="ds-env-link" title="Copia de solo lectura: se cambia editando la app de desarrollo y volviendo a publicar">Solo lectura</span>` : ""}</div>
          <div class="q-home-meta">${when ? `${when} · ` : ""}${sheets}</div>
          <div class="q-home-meta">${a.owner_name ? `${esc(a.owner_name)} · ` : ""}Creada: ${fmtDate(a.created_at)}</div>
        </div>
      </a>
    </article>`;
}
// Filtros reales: espacio (Todas · Personal · cada espacio compartido y gestionado) y «solo mías».
const catFilter = { space: "", mine: false };
let spaces = [];

/** Pastillas del filtro: Todas, Personal, espacios compartidos (desarrollo) y gestionados (producción). */
function renderSpaceFilter() {
  const box = document.getElementById("stageFilter");
  if (!box) return;
  // Si el espacio filtrado ya no existe (p. ej. se eliminó), se vuelve a «Todas».
  if (catFilter.space && catFilter.space !== "personal" && !spaces.some((s) => s.id === catFilter.space)) catFilter.space = "";
  const pill = (val, label, title = "") =>
    `<button type="button" class="ds-stage-f ${catFilter.space === val ? "on" : ""}" data-space="${esc(val)}"${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</button>`;
  const shared = spaces.filter((s) => s.type === "shared"), managed = spaces.filter((s) => s.type === "managed");
  box.innerHTML = pill("", "Todas") + pill("personal", "Personal", "Solo las ves tú")
    + shared.map((s) => pill(s.id, s.name, "Espacio compartido (desarrollo)")).join("")
    + managed.map((s) => pill(s.id, s.name, "Espacio gestionado (producción)")).join("");
}

function render() {
  const q = (searchInput?.value || "").trim().toLowerCase();
  const me = authService.current()?.userId;
  const filtered = apps.filter((a) =>
    (!q || (a.name || "").toLowerCase().includes(q)) &&
    (!catFilter.space || (catFilter.space === "personal" ? !a.space_id : a.space_id === catFilter.space)) &&
    (!catFilter.mine || a.owner_id === me));
  if (!filtered.length) {
    const canCreate = authService.can("apps:create");
    grid.innerHTML = `<p style="color:var(--q-muted);">${apps.length
      ? "Ninguna aplicación coincide con el filtro."
      : canCreate ? "No hay aplicaciones todavía. Pulsa “Crear aplicación” para empezar."
        : "Todavía no hay aplicaciones para ti. Cuando te den acceso a un espacio con aplicaciones, aparecerán aquí."}</p>`;
    return;
  }
  grid.innerHTML = filtered.map(appCardHtml).join("");
}

document.getElementById("stageFilter")?.addEventListener("click", (e) => {
  const b = e.target.closest("[data-space]");
  if (!b) return;
  catFilter.space = b.dataset.space;
  document.querySelectorAll("#stageFilter .ds-stage-f").forEach((x) => x.classList.toggle("on", x === b));
  render();
});
document.getElementById("onlyMine")?.addEventListener("change", (e) => { catFilter.mine = e.target.checked; render(); });
if (!authService.can("apps:create")) document.getElementById("newAppBtn")?.remove();

async function load() {
  grid.innerHTML = `<p style="color:var(--q-muted);">Cargando…</p>`;
  try {
    const [list, sp] = await Promise.all([listApps(), listSpaces().catch(() => [])]);
    apps = list; spaces = sp || [];
    registerApps(apps);
    renderSpaceFilter();
    render();
    renderRecent();
  } catch (err) {
    grid.innerHTML = `<p style="color:#b54848;">Error al cargar aplicaciones: ${esc(err.message)}</p>`;
  }
}

/* ----------------------- Abiertas hace poco (por tus visitas reales) ----------------------- */
function recentCard(a, when) { return appCardHtml(a, when); }
async function renderRecent() {
  const sec = document.getElementById("recentSec"), box = document.getElementById("recentGrid");
  if (!sec || !box) return;
  let mine = [];
  try { mine = (await usageDashboard(30)).mine || []; } catch { mine = []; }
  const byId = new Map(apps.map((a) => [a.id, a]));
  const recent = mine.map((m) => byId.get(m.id) && { app: byId.get(m.id), at: m.last_viewed_at }).filter(Boolean).slice(0, 4);
  sec.hidden = !recent.length;
  box.innerHTML = recent.map((r) => recentCard(r.app, `Abierta ${fmtDate(r.at)}`)).join("");
}

onAppsChanged(() => load());

/* ----------------------- Abrir / eliminar ----------------------- */
grid.addEventListener("click", async (e) => {
  const delBtn = e.target.closest("[data-del]");
  if (delBtn) {
    e.preventDefault();
    const id = delBtn.getAttribute("data-del");
    const app = apps.find((a) => a.id === id);
    const ok = await confirmBox({
      title: "Eliminar aplicación",
      message: `¿Eliminar <strong>${esc(app?.name || id)}</strong> y todos sus datos? No se puede deshacer.`,
      okLabel: "Eliminar", danger: true,
    });
    if (!ok) return;
    try {
      await deleteApp(id);
      apps = apps.filter((a) => a.id !== id);
      render();
      toast("Aplicación eliminada.");
    } catch (err) {
      toast("No se pudo eliminar: " + err.message, "err");
    }
    return;
  }
  const card = e.target.closest(".ds-app-tile");
  if (card && !e.target.closest("a")) {
    location.href = `app.html?app=${encodeURIComponent(card.dataset.id)}`;
  }
});

/* ----------------------- Modal crear ----------------------- */
const modal = {
  backdrop: document.getElementById("createBackdrop"),
  name: document.getElementById("appName"),
  status: document.getElementById("createStatus"),
};

function openModal() {
  modal.name.value = "";
  modal.status.textContent = "";
  modal.backdrop.hidden = false;
  modal.name.focus();
}
function closeModal() { modal.backdrop.hidden = true; }

document.getElementById("newAppBtn")?.addEventListener("click", openModal);
document.getElementById("createX").addEventListener("click", closeModal);
document.getElementById("createCancel").addEventListener("click", closeModal);
modal.backdrop.addEventListener("click", (e) => { if (e.target === modal.backdrop) closeModal(); });
modal.name.addEventListener("keydown", (e) => { if (e.key === "Enter") commit(); });
document.getElementById("createCommit").addEventListener("click", commit);

async function commit() {
  const name = modal.name.value.trim();
  if (!name) { modal.status.textContent = "Ingresa un nombre."; modal.status.style.color = "#b54848"; return; }
  modal.status.textContent = "Creando…";
  modal.status.style.color = "";
  try {
    const app = await createApp(name);
    location.href = `app.html?app=${encodeURIComponent(app.id)}`;
  } catch (err) {
    modal.status.textContent = "Error: " + err.message;
    modal.status.style.color = "#b54848";
  }
}

searchInput?.addEventListener("input", render);

/* ----------------------- Arranque ----------------------- */
renderNav("nav", { active: "catalogo" });
wireAppsButton();
renderProfileMenu(authService);
load();
mountAsk(document.getElementById("askHome"), { onAppsChanged: load });
