// app.js — marco de la aplicación (in-app).
//
// Lee ?app=<id>. Se navega con el menú lateral de la app, agrupado en Explorar /
// Comunicar / Inteligencia / Datos / Operar, con atajos Alt+Shift+letra. Cada vista
// es un módulo cargado de forma perezosa. Todos los datos pasan por el backend (js/api.js).

import { svg } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import { getApp, recordView } from "./api.js";
import { mountSheetMenu } from "./sheet-menu.js";
import { openPublishModal, openMoveModal, isPublishedCopy, spaceLabel } from "./publish-modal.js";
import { esc, toast } from "./ui-kit.js";

if (!authService.isAuthenticated()) location.replace("index.html");

const params = new URLSearchParams(location.search);
const APP_ID = params.get("app");
if (!APP_ID) location.replace("catalogo.html");

// «perm»: permiso que exige la vista. Quien no lo tiene ni la ve en el selector (el servidor también lo exige).
const VIEW_GROUPS = [
  {
    label: "Explorar",
    views: [
      { key: "hoja", label: "Hojas", icon: "pages", shortcut: "A", module: "./app-hoja.js" },
      { key: "insights", label: "Explicar y actuar", icon: "analyze", shortcut: "Q", module: "./app-insights.js", need: "analysis:insights" },
      { key: "cuaderno", label: "Cuaderno de análisis", icon: "book", shortcut: "N", module: "./app-cuaderno.js", need: "analysis:notebooks" },
    ],
  },
  { label: "Comunicar", views: [{ key: "informes", label: "Informes", icon: "catalog", shortcut: "R", module: "./app-informes.js", need: "reports:view" }] },
  {
    label: "Inteligencia",
    views: [{ key: "lab", label: "Modelos de ML", icon: "predict", shortcut: "L", module: "./app-lab.js", perm: "ml:run" }],
  },
  {
    label: "Datos",
    views: [
      { key: "editor", label: "Carga de datos", icon: "script", shortcut: "E", module: "./app-editor.js", perm: "data:import", need: "data:script" },
      { key: "preparar", label: "Preparar datos", icon: "prepare", shortcut: "P", module: "./app-preparar.js", perm: "data:import", need: "data:prepare" },
      { key: "modelo", label: "Modelado de datos", icon: "model", shortcut: "M", module: "./app-modelo.js", perm: "data:import", need: "data:model" },
      { key: "datos", label: "Tablas y campos", icon: "database", shortcut: "D", module: "./app-datos.js", perm: "data:import", need: "data:fields" },
      { key: "logico", label: "Capa de negocio", icon: "box", shortcut: "G", module: "./app-logico.js", perm: "charts:edit", need: "business:edit" },
    ],
  },
  {
    label: "Operar",
    views: [{ key: "automatizar", label: "Automatizar", icon: "auto", shortcut: "T", module: "./app-automatizar.js", need: "flows:view" }],
  },
];
// «need»: permiso detallado adicional (catálogo de roles). Un rol a medida (p. ej. «Analista») ve solo las vistas que tiene.
// Se recalculan al cargar la app (computeViews): una copia publicada no muestra las vistas de edición.
let VISIBLE_GROUPS = [];
let ALL_VIEWS = [];
const DEFAULT_VIEW = "hoja";

const ctx = { appId: APP_ID, can: (perm) => authService.can(perm), me: () => authService.current() };
let currentCleanup = null;
let viewSeq = 0;
let sheetMenuCleanup = null;

// Puente entre la vista Hoja (que conoce la hoja activa) y el botón "···" del
// crumb. La vista llama registerSheetMenu(ctx) cuando está lista, y lo limpia al
// salir. Así el menú vive en el shell pero opera sobre el estado de la vista.
const crumbMenu = () => document.getElementById("crumbMenu");
window.__dsRegisterSheetMenu = (menuCtx) => {
  if (sheetMenuCleanup) { sheetMenuCleanup(); sheetMenuCleanup = null; }
  const host = crumbMenu();
  if (!host || !menuCtx) { if (host) host.hidden = true; return; }
  host.hidden = false;
  sheetMenuCleanup = mountSheetMenu(host, menuCtx);
};

/* ----------------------- Selector de vista ----------------------- */
function renderViewSelect(activeKey) {
  const nav = document.getElementById("nav");
  const active = ALL_VIEWS.find((v) => v.key === activeKey) || ALL_VIEWS.find((v) => v.key === DEFAULT_VIEW);
  const crumb = document.getElementById("crumbView");
  if (crumb) crumb.textContent = active.label;
  nav.innerHTML = `
    <button type="button" class="q-nav-item ds-nav-fold" id="dsNavFold" data-tip="Plegar / desplegar menú" title="Plegar / desplegar menú" aria-label="Plegar o desplegar el menú">
      <span class="q-nav-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></span>
      <span class="q-nav-label">Plegar menú</span>
    </button>
    ${VISIBLE_GROUPS.map((g) => `
      <div class="ds-nav-group">${g.label}</div>
      ${g.views.map((v) => `
        <a class="q-nav-item ${v.key === active.key ? "active" : ""}" href="#${v.key}" data-key="${v.key}"
           data-tip="${v.label} · Alt+Shift+${v.shortcut}" ${v.key === active.key ? 'aria-current="page"' : ""}>
          <span class="q-nav-ico">${svg(v.icon)}</span>
          <span class="q-nav-label">${v.label}</span>
        </a>`).join("")}`).join("")}`;
  // La hamburguesa del menú lateral pliega/despliega el menú (la de la barra se oculta dentro de la app; ver topbar.js).
  document.getElementById("dsNavFold")?.addEventListener("click", () => window.DSSide?.toggle());
}

// Atajos Alt+Shift+letra (solo vistas disponibles).
document.addEventListener("keydown", (e) => {
  if (!e.altKey || !e.shiftKey) return;
  const v = ALL_VIEWS.find((x) => x.module && x.shortcut === e.key.toUpperCase());
  if (v) { e.preventDefault(); location.hash = v.key; }
});

/* ----------------------- Menú de perfil ----------------------- */
function renderProfile() {
  const user = authService.current() || {};
  const avatar = document.getElementById("avatar");
  const pop = document.getElementById("profilePop");
  const initials = (user.name || user.email || "D").split(/[\s@.]+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  avatar.textContent = initials;
  pop.innerHTML = `
    <div class="q-prof-avatar">${initials}</div>
    <div class="q-prof-name">${user.name || "Usuario"}</div>
    <div class="q-prof-mail">${user.email || ""}</div>
    <div class="q-prof-row">Rol: <strong>${user.role || "-"}</strong></div>
    <button class="q-prof-item" id="profCatalog">Ir a Aplicaciones</button>
    <button class="q-prof-item" id="profAccount">Mi cuenta</button>
    <button class="q-prof-item" id="profLogout">Cerrar sesión</button>`;
  // Sin stopPropagation: así los demás menús (hoja, espacio, app) también se cierran con este clic.
  avatar.addEventListener("click", () => {
    pop.hidden = !pop.hidden;
    avatar.setAttribute("aria-expanded", String(!pop.hidden));
  });
  document.addEventListener("click", (e) => { if (!pop.contains(e.target) && e.target !== avatar) pop.hidden = true; });
  pop.querySelector("#profCatalog").addEventListener("click", () => { location.href = "catalogo.html"; });
  pop.querySelector("#profAccount").addEventListener("click", () => { location.href = "configuracion.html?tab=cuenta"; });
  pop.querySelector("#profLogout").addEventListener("click", () => { authService.logout(); location.replace("index.html"); });
}

/* ----------------------- Espacio de la app (Personal · compartido · gestionado) ----------------------- */
const TYPE_DESC = { shared: "Espacio compartido (desarrollo)", managed: "Espacio gestionado (producción)" };
const EDIT_PERMS = new Set(["charts:edit", "data:import"]);
// Permisos que una copia publicada no concede dentro de la app (editar hojas, datos, publicar hojas o certificar).
const READ_ONLY_DENY = new Set(["charts:edit", "data:import", "apps:publish"]);

/** Recalcula las vistas visibles: en una copia publicada no hay vistas de edición de datos. */
function computeViews(readOnly) {
  const ok = (v) => (!v.perm || authService.can(v.perm)) && (!v.need || authService.can(v.need)) && !(readOnly && EDIT_PERMS.has(v.perm));
  VISIBLE_GROUPS = VIEW_GROUPS.map((g) => ({ ...g, views: g.views.filter(ok) })).filter((g) => g.views.length);
  ALL_VIEWS = VISIBLE_GROUPS.flatMap((g) => g.views);
}

/** Sustituye el «Personal» fijo de la miga por el espacio real; con menú para mover y publicar según los derechos. */
function mountSpaceChip(app) {
  const host = document.querySelector(".q-app-space");
  if (!host) return;
  const copy = isPublishedCopy(app);
  const stage = app.stage || "personal";
  const canMove = !copy && app.space_type !== "managed" && (authService.can("charts:edit") || authService.can("apps:publish"));
  const canPublish = canMove;
  const editable = canMove || canPublish;
  host.className = `q-app-space ds-stage ${stage}`;
  host.title = copy ? "Copia publicada de solo lectura" : (TYPE_DESC[app.space_type] || "Solo la ves tú");
  host.innerHTML = `<span class="ds-stage-dot"></span>${esc(spaceLabel(app))}${copy ? ` · v${esc(app.publish_version ?? 1)}` : ""}${editable ? ' <span class="ds-stage-caret">▾</span>' : ""}`;
  if (!editable) return;
  host.tabIndex = 0;
  host.setAttribute("role", "button");
  host.style.cursor = "pointer";
  const pop = document.createElement("div");
  pop.className = "ds-card-pop";
  pop.setAttribute("role", "menu");
  pop.hidden = true;
  document.body.appendChild(pop);
  const close = () => { pop.hidden = true; };
  const ico = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICON_FOLDER = '<path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4.2l2 2.3H19a1.5 1.5 0 0 1 1.5 1.5v7.7A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>';
  const ICON_ROCKET = '<path d="M12 3c3.5 1.5 5.5 5 5.5 9l-2 3h-7l-2-3c0-4 2-7.5 5.5-9z"/><circle cx="12" cy="9.5" r="1.7"/><path d="M9.5 15 8 19l4-1.5M14.5 15 16 19l-4-1.5"/>';
  const reload = () => location.reload();
  const open = () => {
    pop.innerHTML = `<div class="ds-card-pop-h">Espacio: ${esc(spaceLabel(app))}</div>
      ${canMove ? `<button type="button" role="menuitem" data-a="move">${ico(ICON_FOLDER)}<span>Mover a espacio…</span></button>` : ""}
      ${canPublish ? `<button type="button" role="menuitem" data-a="publish">${ico(ICON_ROCKET)}<span>Publicar…</span></button>` : ""}`;
    const r = host.getBoundingClientRect();
    pop.style.top = `${r.bottom + 8}px`;
    pop.style.left = `${Math.max(8, r.left)}px`;
    pop.hidden = false;
  };
  host.addEventListener("click", (e) => { e.stopPropagation(); pop.hidden ? open() : close(); });
  host.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); host.click(); } });
  document.addEventListener("click", (e) => { if (!pop.contains(e.target)) close(); });
  pop.addEventListener("click", (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    close();
    if (b.dataset.a === "move") openMoveModal(app, { onDone: reload });
    else openPublishModal(app, { onDone: () => { toast("Publicada. Puedes verla desde Aplicaciones."); } });
  });
}

/** Aviso de solo lectura en una copia publicada, con enlace a la app de desarrollo si la persona puede verla. */
async function mountCopyBanner(app) {
  const bar = document.createElement("div");
  bar.className = "cfg-callout";
  bar.id = "copyBanner";
  bar.setAttribute("role", "status");
  bar.style.margin = "0";
  bar.style.borderRadius = "0";
  const base = `Versión publicada en «${esc(spaceLabel(app))}» · v${esc(app.publish_version ?? 1)}. Para cambiarla edita la app de desarrollo y vuelve a publicar`;
  bar.innerHTML = `${base}.`;
  // Va entre la barra superior y el cuerpo; el cuerpo descuenta su alto para no desbordar la pantalla.
  const body = document.querySelector(".q-body");
  body?.before(bar);
  const fit = () => { if (body) body.style.height = `calc(100vh - var(--q-topbar-h) - ${bar.offsetHeight}px)`; };
  fit();
  addEventListener("resize", fit);
  try {
    const src = await getApp(app.source_app_id);
    if (src?.id) bar.innerHTML = `${base}: <a href="app.html?app=${encodeURIComponent(src.id)}">${esc(src.name)}</a>.`;
  } catch { /* sin acceso a la app de desarrollo: queda solo el texto */ }
}

/* ----------------------- Router ----------------------- */
async function showView(key) {
  if (!ALL_VIEWS.length) return; // la app aún no cargó (las vistas dependen de si es copia publicada)
  const view = ALL_VIEWS.find((v) => v.key === key && v.module) || ALL_VIEWS.find((v) => v.key === DEFAULT_VIEW);
  renderViewSelect(view.key);
  const mount = document.getElementById("appView");
  mount.dataset.view = view.key;

  if (typeof currentCleanup === "function") {
    try { currentCleanup(); } catch {}
    currentCleanup = null;
  }
  // Oculta el menú "···" de la hoja; la vista Hoja lo re-registra si aplica.
  window.__dsRegisterSheetMenu(null);
  mount.innerHTML = `<p style="color:var(--q-muted);padding:18px 26px;">Cargando ${view.label.toLowerCase()}…</p>`;

  const token = ++viewSeq;
  try {
    const mod = await import(view.module);
    if (token !== viewSeq) return; // el usuario ya cambió de sección
    mount.innerHTML = "";
    const cleanup = await mod.render(mount, ctx);
    if (typeof cleanup === "function") currentCleanup = cleanup;
  } catch (err) {
    if (token !== viewSeq) return;
    mount.innerHTML = `<p style="color:#b54848;padding:18px 26px;">No se pudo cargar la vista: ${err.message}</p>`;
    console.error(err);
  }
}

function currentKey() {
  const hash = (location.hash || "").replace(/^#/, "");
  // Compatibilidad con enlaces viejos a #analizar.
  if (hash === "analizar") return "hoja";
  return ALL_VIEWS.some((v) => v.key === hash && v.module) ? hash : DEFAULT_VIEW;
}

window.addEventListener("hashchange", () => showView(currentKey()));

async function boot() {
  try {
    const app = await getApp(APP_ID);
    document.getElementById("appName").textContent = app.name || "Aplicación";
    document.title = `PROTHEO · ${app.name || "Aplicación"}`;
    ctx.app = app;
    // En una copia publicada nadie edita (el servidor también lo impide): las vistas reciben can() sin permisos de edición.
    const readOnly = isPublishedCopy(app);
    ctx.readOnly = readOnly;
    if (readOnly) ctx.can = (perm) => !READ_ONLY_DENY.has(perm) && authService.can(perm);
    computeViews(readOnly);
    mountSpaceChip(app);
    if (readOnly) mountCopyBanner(app);
    // Uso de los tableros (Inicio): cuenta que se abrió la app. Sin await: no demora la vista.
    recordView(APP_ID);
  } catch (err) {
    document.getElementById("appView").innerHTML =
      `<p style="color:#b54848;padding:18px 26px;">No se pudo abrir la aplicación: ${err.message}</p>`;
    return;
  }
  renderProfile();
  showView(currentKey());
}

boot();
