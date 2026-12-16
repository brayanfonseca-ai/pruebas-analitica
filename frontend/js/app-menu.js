// app-menu.js — menú «⋯» de las tarjetas de aplicación (Inicio, Catálogo, Analizar).
//
// Reúne en un desplegable las acciones más usadas de una app, sin abrirla:
//   · Mover a un espacio compartido, Publicar en un espacio gestionado (js/publish-modal.js) y Duplicar.
//   · Una copia publicada es de solo lectura: se ocultan las acciones de edición.
//   · Abrir en la hoja, Carga de datos, Tablas y campos, Modelado de datos, Preparar datos, Capa de negocio o Informes.
//   · Notas para agente, Experimento de ML nuevo, Conexiones y Embedding.
//   · Eliminar aplicación (apps:delete; en Producción además apps:publish), con confirmación.
// Cada opción solo aparece si la persona tiene el permiso (el servidor vuelve a validarlo).
//
// Uso:  appMenuBtn(app.id) dentro de la tarjeta;  registerApps(lista);  onAppsChanged(recargar).

import { authService } from "./auth-service.js";
import * as api from "./api.js";
import { toast, confirmBox, esc } from "./ui-kit.js";
import { openPublishModal, openMoveModal, isPublishedCopy, spaceLabel } from "./publish-modal.js";

const can = (p) => authService.can(p);
const registry = new Map();
const listeners = [];

const sourcesWithCopy = new Set();
/** ¿Hay (entre las apps que ve esta persona) alguna copia publicada de esta app? */
export const hasPublishedCopy = (appId) => sourcesWithCopy.has(appId);
export function registerApps(list) {
  registry.clear(); sourcesWithCopy.clear();
  (list || []).forEach((a) => { registry.set(a.id, a); if (a.source_app_id) sourcesWithCopy.add(a.source_app_id); });
}
export function onAppsChanged(fn) { listeners.push(fn); }
const changed = () => listeners.forEach((fn) => { try { fn(); } catch { /* ignorar */ } });

export function appMenuBtn(appId) {
  return `<button type="button" class="ds-card-menu" data-appmenu="${String(appId).replace(/"/g, "&quot;")}" aria-haspopup="menu" aria-label="Más opciones de la aplicación" title="Más opciones">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="19" cy="12" r="1.9"/></svg></button>`;
}

const ICO = {
  rocket: '<path d="M12 3c3.5 1.5 5.5 5 5.5 9l-2 3h-7l-2-3c0-4 2-7.5 5.5-9z"/><circle cx="12" cy="9.5" r="1.7"/><path d="M9.5 15 8 19l4-1.5M14.5 15 16 19l-4-1.5"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  open: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9h18M8.5 9v11"/>',
  db: '<ellipse cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  code: '<path d="m8 7-5 5 5 5M16 7l5 5-5 5M13.6 5 10.4 19"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 12v9M4 7.5l8 4.5 8-4.5"/>',
  doc: '<rect x="5" y="3" width="14" height="18" rx="2.2"/><path d="M9 8h6M9 12h6M9 16h3.5"/>',
  notes: '<path d="M5 3.5h10.5L19 7v13a.5.5 0 0 1-.5.5h-13A.5.5 0 0 1 5 20z"/><path d="M15 3.5V7.5h4M8.5 12h7M8.5 15.5h4.5"/>',
  brain: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M3.5 12h17M6 6c3 2 9 2 12 0M6 18c3-2 9-2 12 0"/>',
  plug: '<path d="M6.5 9h11v3.2a5.5 5.5 0 0 1-11 0z"/><path d="M9.5 3.5V9M14.5 3.5V9M12 17.7V21"/>',
  embed: '<rect x="3" y="4.5" width="18" height="15" rx="2.5"/><path d="m9.8 9.5-2.5 2.5 2.5 2.5M14.2 9.5l2.5 2.5-2.5 2.5"/>',
  folder: '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2.3H19a1.5 1.5 0 0 1 1.5 1.5v7.7A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
  copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6A1.5 1.5 0 0 0 14 4.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5"/>',
  trash: '<path d="M6 7h12l-1 12.2a1.6 1.6 0 0 1-1.6 1.4H8.6A1.6 1.6 0 0 1 7 19.2z"/><path d="M4 7h16M9.5 7V4.8A.8.8 0 0 1 10.3 4h3.4a.8.8 0 0 1 .8.8V7M10 11v6M14 11v6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
  prepare: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.3"/><circle cx="9" cy="17" r="2.3"/>',
};
const ic = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICO[n]}</svg>`;
const go = (u) => () => { location.href = u; };

function itemsFor(app) {
  const id = encodeURIComponent(app.id);
  const items = [];
  // Una copia publicada es de solo lectura: se cambia editando la app de desarrollo y volviendo a publicar.
  const copy = isPublishedCopy(app);
  const canEdit = !copy && can("charts:edit");
  items.push({ ico: "open", label: "Abrir", run: go(`app.html?app=${id}`) });
  if (!copy && app.space_type !== "managed" && (can("apps:publish") || canEdit)) {
    items.push({ sep: true });
    items.push({ ico: "folder", label: "Mover a espacio…", hint: spaceLabel(app), run: () => openMoveModal(app, { onDone: changed }) });
    items.push({ ico: "rocket", label: "Publicar…", hint: hasPublishedCopy(app.id) ? "Ya publicada" : "", run: () => openPublishModal(app, { onDone: changed }) });
  }
  if (can("apps:create")) items.push({ ico: "copy", label: "Duplicar", run: () => duplicate(app) });
  items.push({ sep: true });
  if (can("data:import") && !copy) {
    if (can("data:script")) items.push({ ico: "code", label: "Carga de datos", run: go(`app.html?app=${id}#editor`) });
    if (can("data:prepare")) items.push({ ico: "prepare", label: "Preparar datos", run: go(`app.html?app=${id}#preparar`) });
    if (can("data:model")) items.push({ ico: "link", label: "Modelado de datos", run: go(`app.html?app=${id}#modelo`) });
    if (can("data:fields")) items.push({ ico: "db", label: "Tablas y campos", run: go(`app.html?app=${id}#datos`) });
  }
  if (canEdit && can("business:edit")) items.push({ ico: "box", label: "Capa de negocio", run: go(`app.html?app=${id}#logico`) });
  if (can("reports:view")) items.push({ ico: "doc", label: "Informes", run: go(`app.html?app=${id}#informes`) });
  const more = [];
  if (canEdit && can("notes:edit")) more.push({ ico: "notes", label: "Notas para agente", run: go(`notas.html?app=${id}`) });
  if (can("ml:run") && !copy) more.push({ ico: "brain", label: "Nuevo experimento de ML", run: go(`experimentos.html?new=1&app=${id}`) });
  if (can("connections:manage")) more.push({ ico: "plug", label: "Conexiones", run: go("conexiones.html") });
  if (can("embed:manage")) more.push({ ico: "embed", label: "Embedding", run: go("embedding.html") });
  if (more.length) items.push({ sep: true }, ...more);
  // Una app en Producción solo la puede cambiar (y borrar) quien publica; el servidor lo vuelve a exigir.
  if (can("apps:delete") && (app.stage !== "produccion" || can("apps:publish"))) {
    items.push({ sep: true }, { ico: "trash", label: "Eliminar aplicación", danger: true, run: () => removeApp(app) });
  }
  return items;
}

async function removeApp(app) {
  const n = (v, one, many) => `${v ?? 0} ${(v ?? 0) === 1 ? one : many}`;
  const ok = await confirmBox({
    title: "Eliminar aplicación",
    message: `¿Eliminar <strong>${esc(app.name)}</strong>${app.stage === "produccion" ? " (está en <strong>Producción</strong>)" : ""}? Se borran sus datos cargados, `
      + `${app.sheets ? n(app.sheets, "hoja", "hojas") : "hojas"}, informes, cuadernos, medidas, alertas, embeds y experimentos de ML. No se puede deshacer.`,
    okLabel: "Eliminar",
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deleteApp(app.id);
    registry.delete(app.id);
    toast(`«${app.name}» eliminada.`);
    changed();
  } catch (e) { toast(e.message, "err"); }
}

async function duplicate(app) {
  try {
    const copy = await api.duplicateApp(app.id);
    toast(`«${copy?.name || app.name}» creada en tu espacio Personal.`);
    changed();
  } catch (e) { toast(e.message, "err"); }
}

/* ----------------------- Desplegable ----------------------- */
let pop = null;
function closePop() { if (pop) { pop.remove(); pop = null; } }

function openPop(btn, app) {
  closePop();
  const items = itemsFor(app);
  pop = document.createElement("div");
  pop.className = "ds-card-pop";
  pop.setAttribute("role", "menu");
  pop.innerHTML = `<div class="ds-card-pop-h" title="${app.name.replace(/"/g, "&quot;")}">${app.name.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))}</div>` + items.map((it, i) =>
    it.sep ? `<div class="ds-card-pop-sep"></div>`
      : `<button type="button" role="menuitem" data-i="${i}" class="${it.danger ? "danger" : ""}">${ic(it.ico)}<span>${it.label}</span>${it.hint ? `<em>${it.hint}</em>` : ""}</button>`).join("");
  document.body.appendChild(pop);
  const r = btn.getBoundingClientRect();
  const w = pop.offsetWidth, h = pop.offsetHeight;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
  pop.style.top = `${r.bottom + 6 + h > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-i]");
    if (!b) return;
    const it = items[+b.dataset.i];
    closePop();
    it.run();
  });
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-appmenu]");
  if (b) {
    e.preventDefault(); e.stopPropagation();
    if (pop && pop.dataset.for === b.dataset.appmenu) { closePop(); return; }
    const app = registry.get(b.dataset.appmenu);
    if (app) { openPop(b, app); pop.dataset.for = b.dataset.appmenu; }
    return;
  }
  if (pop && !pop.contains(e.target)) closePop();
}, true);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });
window.addEventListener("scroll", closePop, true);
window.addEventListener("resize", closePop);
