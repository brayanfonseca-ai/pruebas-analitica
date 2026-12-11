// hub.js — shell genérico de las páginas del menú lateral de PROTHEO,
// con las páginas que sí tienen contenido real: Colecciones, Analizar (galería de cuadernos de análisis, js/analizar.js) y Temas.
// Se retiraron las pantallas de relleno sin motor (Páginas, Alimentar, Favoritos, Mercado de datos,
// Productos, Calidad, Asistentes, Automatizaciones, Alertas, Suscripciones e Información).
//
// Cada página se describe de forma declarativa y se renderiza según ?page=<key>.

import { renderNav, wireAppsButton, renderProfileMenu, svg, DUO as D, BRAIN } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import { analizarHtml, mountAnalizar, newNotebookButton } from "./analizar.js";
import { confirmBox, toast, modal as uiModal } from "./ui-kit.js";

if (!authService.isAuthenticated()) location.replace("index.html");

const SOON = "Próximamente";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// Tipos de contenido que Qlik muestra en el desplegable "Tipos" (fiel a la captura).
const CONTENT_TYPES = [
  "Aplicaciones", "Asistentes", "Automatizaciones", "Bases de conocimientos",
  "Conjuntos de datos", "Contratos de API", "Enlaces", "Experimentos de ML",
  "Flujos de datos", "Glosarios", "Gráficos", "Implementaciones de ML",
  "Notas", "Productos de datos", "Recetas de tabla", "Scripts",
];

/* -------------------------------------------------------------------------
   Desplegables de filtro reutilizables (abren bajo el chip, cierran al salir)
   ------------------------------------------------------------------------- */
let openMenuEl = null;
function closeMenu() { if (openMenuEl) { openMenuEl.remove(); openMenuEl = null; document.removeEventListener("pointerdown", onDocDown, true); } }
function onDocDown(e) { if (openMenuEl && !openMenuEl.contains(e.target) && !e.target.closest("[data-filter-chip]")) closeMenu(); }

function openDropdown(anchor, html, onMount) {
  closeMenu();
  const menu = document.createElement("div");
  menu.className = "q-dropdown";
  menu.innerHTML = html;
  document.body.appendChild(menu);
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.min(r.left, window.innerWidth - menu.offsetWidth - 12)}px`;
  menu.style.top = `${r.bottom + 4}px`;
  openMenuEl = menu;
  setTimeout(() => document.addEventListener("pointerdown", onDocDown, true), 0);
  if (onMount) onMount(menu);
  return menu;
}

function typesMenu() {
  return `<div class="q-dd-list">${CONTENT_TYPES.map((t) => `
    <label class="q-dd-check"><input type="checkbox" data-type="${esc(t)}" /> <span>${esc(t)}</span></label>`).join("")}</div>`;
}
function ownerMenu() {
  return `<div class="q-dd-pad">
    <input class="q-dd-search" placeholder="Buscar usuarios" />
    <label class="q-dd-radio"><input type="radio" name="owner" value="any" checked /> <span>Cualquiera</span></label>
    <label class="q-dd-radio"><input type="radio" name="owner" value="me" /> <span>Tú</span></label>
    <label class="q-dd-radio"><input type="radio" name="owner" value="others" /> <span>Otros</span></label>
  </div>`;
}
function collectionTypeMenu(current = "todos") {
  return `<div class="q-dd-pad">
    ${[["todos", "Todos"], ["privado", "Privado"], ["publico", "Público"]].map(([v, l]) =>
      `<label class="q-dd-radio"><input type="radio" name="ctype" value="${v}" ${current === v ? "checked" : ""} /> <span>${l}</span></label>`).join("")}
  </div>`;
}

/* Iconos extra para las tarjetas de creación (además de los de hub-nav). */
const EXTRA_ICON = {
  app: `<rect ${D} x="3" y="3" width="18" height="18" rx="3"/><path d="M8 16v-4M12 16V8M16 16v-6"/>`,
  ml: BRAIN,
  autoflow: `<circle ${D} cx="6.5" cy="6.5" r="3"/><circle ${D} cx="17.5" cy="17.5" r="3"/><path d="M9.5 6.5H15a2.5 2.5 0 0 1 2.5 2.5v5.5M6.5 9.5V15A2.5 2.5 0 0 0 9 17.5h5.5"/>`,
  conn: `<rect ${D} x="4" y="3.5" width="6" height="7" rx="1.6" transform="rotate(45 7 7)"/><rect ${D} x="14" y="13.5" width="6" height="7" rx="1.6" transform="rotate(45 17 17)"/><path d="m9.5 14.5 5-5"/>`,
  flow: `<rect ${D} x="3" y="3.5" width="7" height="5.5" rx="1.4"/><rect ${D} x="14" y="14.5" width="7" height="5.5" rx="1.4"/><path d="M6.5 9v3.5a3 3 0 0 0 3 3H14"/>`,
  note: `<path ${D} d="M5 4.5A1.5 1.5 0 0 1 6.5 3h11A1.5 1.5 0 0 1 19 4.5V15l-4.5 5.5h-8A1.5 1.5 0 0 1 5 19z"/><path d="M19 15h-3.5a1 1 0 0 0-1 1v4.5M9 8h6M9 11.5h6"/>`,
  upload: `<path ${D} d="M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15z"/><path d="M12 15V4.5M8 8.2l4-4 4 4"/>`,
  dataset: `<ellipse ${D} cx="12" cy="5.5" rx="8" ry="3"/><path d="M4 5.5v13c0 1.7 3.6 3 8 3s8-1.3 8-3v-13"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/>`,
  recipe: `<rect ${D} x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M9 9.5V20M15 9.5V20"/>`,
  robot: `<rect ${D} x="4" y="8" width="16" height="11.5" rx="3.5"/><path d="M12 8V5.2M2.5 12.5v3M21.5 12.5v3"/><circle cx="12" cy="4" r="1.3"/><circle cx="9" cy="13.5" r="1.1" fill="currentColor"/><circle cx="15" cy="13.5" r="1.1" fill="currentColor"/><path d="M9.5 17h5"/>`,
  knowledge: `<path ${D} d="M5 4.5A1.5 1.5 0 0 1 6.5 3H19v15H6.5A1.5 1.5 0 0 0 5 19.5z"/><path d="M5 19.5A1.5 1.5 0 0 0 6.5 21H19v-3M9.5 7.5h6M9.5 11h4"/>`,
};

function icon(name, cls = "") {
  if (EXTRA_ICON[name]) {
    return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${EXTRA_ICON[name]}</svg>`;
  }
  return svg(name, cls);
}

/* -------------------------------------------------------------------------
   Bloques reutilizables
   ------------------------------------------------------------------------- */
function createCards(cards) {
  return `<div class="q-create-grid">${cards.map((c) => `
    <article class="q-create-card ${c.soon ? "soon" : ""}" ${c.href ? `data-href="${esc(c.href)}"` : ""} ${c.soon ? `title="${SOON}"` : ""}>
      <div class="q-create-card-head">
        <span class="q-create-ico">${icon(c.icon)}</span>
        ${c.soon ? `<span class="q-chip">${SOON}</span>` : `<button class="q-create-add" title="Crear">+</button>`}
      </div>
      <h3 class="q-create-card-title">${esc(c.title)}</h3>
      <p class="q-create-card-desc">${esc(c.desc)}</p>
      <span class="q-create-more">Más información</span>
    </article>`).join("")}</div>`;
}

// filters: array de {label, kind} o string (kind = label en minúscula sin tilde).
function filterBar(filters, { search = true, right = "", searchId = "" } = {}) {
  const norm = (f) => (typeof f === "string" ? { label: f, kind: f.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "") } : f);
  return `<div class="q-filterbar">
    ${search ? `<div class="q-filter-search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/></svg><input ${searchId ? `id="${searchId}"` : ""} placeholder="Filtrar por nombre" /></div>` : ""}
    ${filters.map(norm).map((f) => `<button class="q-filter-chip" data-filter-chip data-kind="${esc(f.kind)}">${esc(f.label)} <span class="q-caret">▾</span></button>`).join("")}
    <div class="q-filterbar-right">${right}</div>
  </div>`;
}

/** Cablea los chips de filtro de una página a sus desplegables. */
function wireFilterChips(main, { onCollectionType } = {}) {
  main.querySelectorAll("[data-filter-chip]").forEach((chip) => {
    if (chip.dataset.wired) return;
    chip.dataset.wired = "1";
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      const kind = chip.dataset.kind;
      if (kind === "tipos") openDropdown(chip, typesMenu());
      else if (kind === "propietario") openDropdown(chip, ownerMenu());
      else if (kind === "tipo") openDropdown(chip, collectionTypeMenu(), (menu) => {
        menu.querySelectorAll('input[name="ctype"]').forEach((r) => r.addEventListener("change", () => { if (r.checked && onCollectionType) onCollectionType(r.value); closeMenu(); }));
      });
      else if (kind === "todos los filtros") openAllFiltersPanel(main);
    });
  });
}

/** Panel lateral "Todos los filtros" (Tipos + Propietario), como en Qlik. */
function openAllFiltersPanel(main) {
  closeMenu();
  let panel = main.querySelector(".q-filters-panel");
  if (panel) { panel.remove(); return; }
  panel = document.createElement("aside");
  panel.className = "q-filters-panel";
  panel.innerHTML = `
    <div class="q-fp-head"><span>FILTROS</span><button class="q-fp-x" aria-label="Cerrar">✕</button></div>
    <button class="q-btn q-fp-clear">Borrar todos</button>
    <div class="q-fp-section"><div class="q-fp-title">Tipos</div>${typesMenu()}</div>
    <div class="q-fp-section"><div class="q-fp-title">Propietario</div>${ownerMenu()}</div>`;
  const body = main.querySelector(".q-page-body") || main;
  body.classList.add("with-filters");
  body.prepend(panel);
  panel.querySelector(".q-fp-x").addEventListener("click", () => { panel.remove(); body.classList.remove("with-filters"); });
  panel.querySelector(".q-fp-clear").addEventListener("click", () => panel.querySelectorAll("input[type=checkbox]").forEach((c) => (c.checked = false)));
}

function emptyState({ icon: ic = "empty", title, text, action }) {
  const ill = {
    feed: '<rect x="4" y="5" width="16" height="12" rx="1"/><path d="M7 15c2-4 4-4 5-2s3 2 5-3"/>',
    star: '<path d="m12 4 2 4 4 .5-3 3 .8 4.3L12 17.6 8.2 19.8 9 15.5l-3-3 4-.5z"/><path d="M5 6l1 1M19 6l-1 1"/>',
    book: '<path d="M4 5h11a2 2 0 0 1 2 2v12H6a2 2 0 0 0-2 2z"/><path d="M15 3v4"/>',
    shop: '<path d="M4 9h16l-1 11H5z"/><path d="M4 9l2-4h12l2 4"/><path d="M9 13h6"/>',
    chart: '<path d="M4 18c3-6 6-6 8-3s5 3 8-5"/><circle cx="6" cy="16" r="1.2"/><circle cx="18" cy="8" r="1.2"/>',
    empty: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M8 10h8M8 14h5"/>',
  }[ic] || '<rect x="4" y="5" width="16" height="14" rx="2"/>';
  return `<div class="q-empty big">
    <svg viewBox="0 0 24 24" class="q-empty-ico">${ill}</svg>
    <p class="q-empty-title">${esc(title)}</p>
    ${text ? `<p class="q-empty-text">${esc(text)}</p>` : ""}
    ${action ? `<button class="q-btn primary">${esc(action)}</button>` : ""}
  </div>`;
}

/* -------------------------------------------------------------------------
   Definición de cada página (fiel a las capturas de Qlik)
   ------------------------------------------------------------------------- */
const PAGES = {
  colecciones: {
    title: "Colecciones",
    sub: "Agrupa dashboards para encontrarlos rápido. Una colección organiza pero no da acceso: lo que ve cada persona depende de sus espacios.",
    headerRight: () => (authService.can("charts:edit") ? `<button class="q-btn primary" id="newCollectionBtn">+ Crear colección</button>` : ""),
    body: () => filterBar(["Tipo"]) +
      `<div id="collectionsWrap"></div>`,
    mount: mountCollections,
  },

  // Cuadernos de análisis de todas las aplicaciones (js/analizar.js); cada uno se abre en app.html#cuaderno.
  analizar: {
    title: "Analizar",
    sub: "Cuadernos de análisis: SQL, perfil de campos, Pareto/ABC, correlación y atípicos sobre los datos de cada aplicación, documentados y guardados.",
    headerRight: () => newNotebookButton(),
    body: () => analizarHtml(),
    mount: (main) => mountAnalizar(main),
  },

  // Apariencia real de PROTHEO: la aplica js/theme.js (preferencias por navegador).
  temas: {
    title: "Temas",
    sub: "Modo, color de acento y fondo de PROTHEO en este navegador.",
    body: () => temasHtml(),
    mount: (main) => mountTemas(main),
  },
};

/* -------------------------------------------------------------------------
   Página «Temas»: modo, color de acento, fondo y animaciones
   ------------------------------------------------------------------------- */
const TM_MODES = [
  { v: "light", label: "Claro", desc: "Contenido claro con marco oscuro de neón." },
  { v: "dark", label: "Oscuro", desc: "Todo oscuro, ideal para salas y de noche." },
  { v: "system", label: "Sistema", desc: "Sigue el modo de Windows automáticamente." },
];
const TM_BG_DESC = { grid: "Rejilla técnica con aurora de color.", aurora: "Solo resplandores de color difuminados.", plain: "Fondo limpio, sin decoración." };

function temasHtml() {
  const T = window.DSTheme;
  if (!T) return emptyState({ icon: "chart", title: "Tema no disponible", text: "Recarga la página." });
  const modeCards = TM_MODES.map((m) => `
    <button type="button" class="ds-tm-card" data-k="theme" data-v="${m.v}">
      <div class="ds-tm-prev ${m.v}" aria-hidden="true"><i class="t"></i><i class="s"></i><div class="c"><i></i><i></i><i></i><i></i></div></div>
      <strong>${esc(m.label)}</strong><span class="ds-tm-desc">${esc(m.desc)}</span>
    </button>`).join("");
  const swatches = T.accents.map((a) => `
    <button type="button" class="ds-tm-sw" data-k="accent" data-v="${esc(a.id)}">
      <b style="background:linear-gradient(135deg, ${esc(a.color)}, ${esc(a.second)})"></b>${esc(a.label)}
    </button>`).join("");
  const bgCards = T.backgrounds.map((b) => `
    <button type="button" class="ds-tm-card" data-k="bg" data-v="${esc(b.id)}">
      <div class="ds-tm-prev bg bg-${esc(b.id)}" aria-hidden="true"></div>
      <strong>${esc(b.label)}</strong><span class="ds-tm-desc">${esc(TM_BG_DESC[b.id] || "")}</span>
    </button>`).join("");
  return `
    <div class="ds-tm">
      <section class="ds-tm-sec"><h2>Modo</h2><p>Elige cómo se ve PROTHEO. También puedes cambiarlo con el botón junto a la campana.</p>
        <div class="ds-tm-grid">${modeCards}</div></section>
      <section class="ds-tm-sec"><h2>Color de acento</h2><p>Botones, enlaces, brillos y el marco de neón usan este color.</p>
        <div class="ds-tm-sws">${swatches}</div></section>
      <section class="ds-tm-sec"><h2>Fondo</h2><p>Decoración del fondo de todas las páginas.</p>
        <div class="ds-tm-grid">${bgCards}</div></section>
      <section class="ds-tm-sec"><h2>Movimiento y atajos</h2><p>Preferencias de este navegador.</p>
        <div class="ds-tm-row"><div><strong>Animaciones</strong><small>Aurora, línea de neón, elevación de tarjetas y transiciones.</small></div>
          <button type="button" class="ds-tm-switch" role="switch" id="dsTmMotion" aria-label="Animaciones"></button></div>
        <div class="ds-tm-row"><div><strong>Paleta de comandos</strong><small class="ds-tm-kbd">Pulsa <kbd>Ctrl</kbd> + <kbd>K</kbd> en cualquier página para buscar apps, páginas y acciones.</small></div>
          <button type="button" class="q-btn primary" id="dsTmPalette">Abrir paleta</button></div>
        <div class="ds-tm-row"><div><strong>Restablecer apariencia</strong><small>Vuelve a modo sistema, acento Índigo, rejilla y animaciones activadas.</small></div>
          <button type="button" class="q-btn" id="dsTmReset">Restablecer</button></div>
      </section>
    </div>`;
}

function mountTemas(main) {
  const T = window.DSTheme;
  if (!T) return;
  const sync = () => {
    const p = T.prefs();
    main.querySelectorAll("[data-k]").forEach((el) => {
      const on = p[el.dataset.k] === el.dataset.v;
      el.classList.toggle("on", on);
      el.setAttribute("aria-pressed", on ? "true" : "false");
    });
    const sw = main.querySelector("#dsTmMotion");
    if (sw) sw.setAttribute("aria-checked", p.motion === "on" ? "true" : "false");
  };
  main.querySelectorAll("[data-k]").forEach((el) => el.addEventListener("click", () => T.setPref(el.dataset.k, el.dataset.v)));
  main.querySelector("#dsTmMotion")?.addEventListener("click", () => T.setPref("motion", T.prefs().motion === "on" ? "off" : "on"));
  main.querySelector("#dsTmPalette")?.addEventListener("click", () => T.openPalette());
  main.querySelector("#dsTmReset")?.addEventListener("click", () => {
    ["theme", "accent", "bg", "motion"].forEach((k) => { try { localStorage.removeItem("ds." + k); } catch { /* sin storage */ } });
    T.setPref("theme", "system");
  });
  window.addEventListener("ds-theme", sync);
  sync();
}

/* -------------------------------------------------------------------------
   Montajes dinámicos (contenido real donde existe motor)
   ------------------------------------------------------------------------- */
async function mountCollections(main) {
  const openId = new URLSearchParams(location.search).get("id");
  if (openId) { await mountCollectionDetail(main, openId); return; }
  wireFilterChips(main, { onCollectionType: (v) => applyCollectionFilter(main, v) });
  const btn = main.querySelector("#newCollectionBtn");
  if (btn) btn.addEventListener("click", () => openCollectionModal(main));
  await loadCollections(main);
  // «Crear → Colección» llega con ?new=1.
  if (btn && new URLSearchParams(location.search).get("new") === "1") {
    history.replaceState(null, "", "hub.html?page=colecciones");
    openCollectionModal(main);
  }
}

let _collections = [];
let _collectionFilter = "todos";

async function loadCollections(main) {
  const wrap = main.querySelector("#collectionsWrap");
  if (!wrap) return;
  wrap.innerHTML = `<p class="q-muted" style="padding:8px">Cargando…</p>`;
  try {
    const api = await import("./api.js");
    _collections = await api.listCollections();
    renderCollections(main);
  } catch (e) {
    wrap.innerHTML = `<p style="color:#c0392b;padding:8px">No se pudieron cargar las colecciones: ${esc(e.message)}</p>`;
  }
}

function applyCollectionFilter(main, v) { _collectionFilter = v; renderCollections(main); }

function renderCollections(main) {
  const wrap = main.querySelector("#collectionsWrap");
  if (!wrap) return;
  let list = _collections;
  if (_collectionFilter === "privado") list = list.filter((c) => c.visibility !== "publica");
  else if (_collectionFilter === "publico") list = list.filter((c) => c.visibility === "publica");
  if (!list.length) {
    wrap.innerHTML = `<div class="q-empty-box">${emptyState({ icon: "book", title: "Aún no tienes colecciones", text: "Agrupa aplicaciones, hojas y gráficos en una colección para tenerlos a mano.", action: "Crear colección" })}</div>`;
    wrap.querySelector(".q-btn")?.addEventListener("click", () => openCollectionModal(main));
    return;
  }
  const me = authService.current()?.userId;
  const mine = (c) => !c.owner_id || c.owner_id === me || authService.can("users:manage");
  wrap.innerHTML = `<div class="q-coll-grid">${list.map((c) => {
    const n = c.items_count ?? (c.items || []).length;
    return `
    <article class="q-coll-card" data-id="${esc(c.id)}" tabindex="0" role="link" aria-label="Abrir la colección ${esc(c.name)}" style="cursor:pointer">
      <div class="q-coll-top">${icon("book")}${mine(c) ? `<button class="q-coll-del" data-del="${esc(c.id)}" title="Eliminar" aria-label="Eliminar ${esc(c.name)}">✕</button>` : ""}</div>
      <h3 class="q-coll-name">${esc(c.name)}</h3>
      <p class="q-coll-desc">${esc(c.description || "")}</p>
      <span class="q-coll-vis ${c.visibility === "publica" ? "pub" : ""}">${c.visibility === "publica" ? "Pública" : "Privada"}</span>
      ${Number.isFinite(n) ? `<span class="q-coll-vis">${n} ${n === 1 ? "dashboard" : "dashboards"}</span>` : ""}
    </article>`;
  }).join("")}</div>`;
  wrap.querySelectorAll(".q-coll-card[data-id]").forEach((card) => {
    const go = () => { location.href = `hub.html?page=colecciones&id=${encodeURIComponent(card.dataset.id)}`; };
    card.addEventListener("click", (e) => { if (!e.target.closest("[data-del]")) go(); });
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.target.closest("[data-del]")) go(); });
  });
  wrap.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    const id = b.dataset.del;
    const c = _collections.find((x) => x.id === id);
    if (!(await deleteCollectionConfirm(c || { id, name: id }))) return;
    _collections = _collections.filter((x) => x.id !== id);
    renderCollections(main);
  }));
}

/** Confirma y elimina una colección con el modal del hub. Devuelve true si se eliminó. */
async function deleteCollectionConfirm(c) {
  const ok = await confirmBox({
    title: "Eliminar colección",
    message: `¿Eliminar la colección <strong>${esc(c.name)}</strong>? Las aplicaciones no se borran; solo deja de existir este grupo. No se puede deshacer.`,
    okLabel: "Eliminar", danger: true,
  });
  if (!ok) return false;
  try { const api = await import("./api.js"); await api.deleteCollection(c.id); toast("Colección eliminada."); return true; }
  catch (err) { toast("No se pudo eliminar: " + err.message, "err"); return false; }
}

const STAGE_TXT = { personal: "Personal", desarrollo: "Desarrollo", produccion: "Producción" };
const COLL_NOTE = "Una colección solo organiza: agregar un dashboard aquí no le da acceso a nadie. Cada persona ve únicamente los que su espacio le permite.";

/* Detalle de una colección (hub.html?page=colecciones&id=…): sus dashboards, agregar, quitar y editar. */
async function mountCollectionDetail(main, id) {
  const api = await import("./api.js");
  main.innerHTML = `<p class="q-muted" style="padding:20px">Cargando colección…</p>`;
  let c;
  try { c = await api.getCollection(id); }
  catch (e) {
    main.innerHTML = `<div class="q-greeting"><h1>Colección</h1></div>
      <div class="cfg-card cfg-pad"><p class="cfg-err">No se pudo abrir la colección: ${esc(e.message)}</p>
      <a class="q-btn" href="hub.html?page=colecciones">← Colecciones</a></div>`;
    return;
  }
  const me = authService.current()?.userId;
  const canEdit = !c.owner_id || c.owner_id === me || authService.can("users:manage");
  const items = [...(c.items || [])].sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
  document.title = `PROTHEO · ${c.name}`;
  const lock = canEdit ? "" : 'disabled title="Solo quien creó la colección puede cambiarla"';
  main.innerHTML = `
    <div class="q-greeting">
      <div><h1>${esc(c.name)} <span class="q-coll-vis ${c.visibility === "publica" ? "pub" : ""}">${c.visibility === "publica" ? "Pública" : "Privada"}</span></h1>
        ${c.description ? `<p class="ds-page-sub">${esc(c.description)}</p>` : ""}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="q-btn" href="hub.html?page=colecciones">← Colecciones</a>
        <button type="button" class="q-btn" id="colEdit" ${lock}>${svg("settings")} Editar</button>
        <button type="button" class="q-btn danger" id="colDel" ${lock}>${svg("trash")} Eliminar</button>
        <button type="button" class="q-btn primary" id="colAdd" ${lock}>+ Agregar dashboard</button>
      </div>
    </div>
    <div class="cfg-callout">${esc(COLL_NOTE)} El acceso se da en <a href="espacios.html">Espacios</a>.</div>
    <section class="cn-group"><h2 class="cn-group-h">Dashboards<em>${items.length}</em></h2>
      ${items.length ? `<div class="cn-cards">${items.map((it) => `
        <article class="cn-card" data-app="${esc(it.id ?? it.app_id)}" style="cursor:pointer" tabindex="0" role="link" aria-label="Abrir ${esc(it.name)}">
          <div class="cn-card-top"><span class="q-create-ico" aria-hidden="true">${icon("app")}</span>
            <div class="cn-card-t"><h3 title="${esc(it.name)}">${esc(it.name)}</h3>
              <small>${esc(it.space_name || STAGE_TXT[it.stage] || "Personal")}</small></div>
            ${canEdit ? `<button type="button" class="cfg-icon danger" data-rm="${esc(it.id ?? it.app_id)}" title="Quitar de la colección" aria-label="Quitar ${esc(it.name)}">${svg("trash")}</button>` : ""}
          </div>
          <div class="cn-card-meta"><span class="ds-stage ${esc(it.stage || "personal")}"><span class="ds-stage-dot"></span>${esc(STAGE_TXT[it.stage] || it.stage || "Personal")}</span></div>
        </article>`).join("")}</div>`
        : `<div class="cfg-card cn-empty"><div class="cn-empty-ic">${icon("book")}</div><h3>Esta colección está vacía</h3>
            <p>Agrega dashboards que quieras tener a mano.</p>
            <button type="button" class="q-btn primary" id="colAdd2" ${lock}>+ Agregar dashboard</button></div>`}
    </section>`;
  const reload = () => mountCollectionDetail(main, id);
  main.querySelectorAll("[data-app]").forEach((card) => {
    const go = () => { location.href = `app.html?app=${encodeURIComponent(card.dataset.app)}`; };
    card.addEventListener("click", (e) => { if (!e.target.closest("[data-rm]")) go(); });
    card.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.target.closest("[data-rm]")) go(); });
  });
  main.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", async (e) => {
    e.stopPropagation();
    b.disabled = true;
    try { await api.removeCollectionItem(id, b.dataset.rm); toast("Dashboard quitado de la colección."); reload(); }
    catch (err) { toast(err.message, "err"); b.disabled = false; }
  }));
  const add = () => openAddAppPicker(c, items, reload);
  main.querySelector("#colAdd")?.addEventListener("click", add);
  main.querySelector("#colAdd2")?.addEventListener("click", add);
  main.querySelector("#colEdit")?.addEventListener("click", () => openCollectionModal(main, c, reload));
  main.querySelector("#colDel")?.addEventListener("click", async () => {
    if (await deleteCollectionConfirm(c)) location.href = "hub.html?page=colecciones";
  });
}

/** Selector de apps que la persona puede ver, para agregarlas a la colección. */
async function openAddAppPicker(c, items, onDone) {
  const api = await import("./api.js");
  const m = uiModal({
    title: `Agregar dashboard · ${c.name}`,
    wide: true,
    body: `<div class="cfg-search" style="max-width:none;margin-bottom:10px"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="apQ" type="search" placeholder="Buscar aplicación" aria-label="Buscar aplicación" autocomplete="off" /></div>
      <div class="cfg-card" style="max-height:360px;overflow:auto"><table class="cfg-table"><tbody id="apList"><tr><td class="cfg-empty">Cargando aplicaciones…</td></tr></tbody></table></div>
      <p class="cfg-hint">${esc(COLL_NOTE)}</p><p class="cfg-err" id="apErr" hidden></p>`,
    actions: `<button type="button" class="q-btn" data-x>Cerrar</button>`,
  });
  const $ = (s) => m.el.querySelector(s);
  const inColl = new Set(items.map((i) => i.id ?? i.app_id));
  let apps = [], added = false;
  try { apps = await api.listApps(); }
  catch (e) { $("#apList").innerHTML = `<tr><td class="cfg-empty">No se pudieron cargar las aplicaciones: ${esc(e.message)}</td></tr>`; return; }
  const paint = () => {
    const q = ($("#apQ").value || "").trim().toLowerCase();
    const list = apps.filter((a) => !q || (a.name || "").toLowerCase().includes(q));
    $("#apList").innerHTML = list.map((a) => `<tr data-id="${esc(a.id)}">
        <td><strong>${esc(a.name)}</strong><br /><small class="cfg-muted">${esc(a.space_name || STAGE_TXT[a.stage] || "Personal")}</small></td>
        <td class="cfg-actions">${inColl.has(a.id) ? `<button type="button" class="q-btn" disabled>Agregado</button>` : `<button type="button" class="q-btn primary" data-add>+ Agregar</button>`}</td></tr>`).join("")
      || `<tr><td class="cfg-empty">${apps.length ? "Ninguna aplicación coincide." : "No ves ninguna aplicación todavía."}</td></tr>`;
  };
  paint();
  $("#apQ").addEventListener("input", paint);
  $("#apList").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-add]");
    if (!b) return;
    const appId = b.closest("tr").dataset.id;
    b.disabled = true;
    try { await api.addCollectionItem(c.id, appId); inColl.add(appId); added = true; paint(); toast("Dashboard agregado."); }
    catch (err) { const er = $("#apErr"); er.textContent = err.message; er.hidden = false; b.disabled = false; }
  });
  // Al cerrar el selector se recarga el detalle si se agregó algo.
  new MutationObserver((_, obs) => { if (!m.el.isConnected) { obs.disconnect(); if (added) onDone(); } }).observe(document.body, { childList: true });
  setTimeout(() => $("#apQ").focus(), 0);
}

/** Crear (sin `existing`) o editar una colección: nombre, descripción y visibilidad. */
function openCollectionModal(main, existing = null, onSaved = null) {
  closeMenu();
  const editing = !!existing;
  const back = document.createElement("div");
  back.className = "q-modal-backdrop";
  back.innerHTML = `
    <div class="q-modal">
      <div class="q-modal-head"><h2>${editing ? "Editar colección" : "Crear una nueva colección"}</h2><button class="q-modal-x" data-x aria-label="Cerrar">✕</button></div>
      <div class="q-modal-body">
        <label class="q-p-label" for="colName">Nombre</label>
        <input id="colName" class="q-input" placeholder="" value="${esc(existing?.name || "")}" />
        <label class="q-p-label" for="colDesc" style="margin-top:12px;display:block">Descripción</label>
        <textarea id="colDesc" class="q-input" rows="3">${esc(existing?.description || "")}</textarea>
        <label class="q-p-label" for="colVis" style="margin-top:12px;display:block">Visibilidad</label>
        <select id="colVis" class="q-input"><option value="privada">Privada: solo tú la ves</option><option value="publica" ${existing?.visibility === "publica" ? "selected" : ""}>Pública: la ven todos</option></select>
        <p class="cfg-hint" style="margin:10px 0 0">${esc(COLL_NOTE)}</p>
        <p class="q-upload-status" id="colStatus" style="color:#c0392b"></p>
      </div>
      <div class="q-modal-foot"><button class="q-btn" data-x>Cancelar</button><button class="q-btn primary" data-commit ${editing ? "" : "disabled"}>${editing ? "Guardar" : "Crear"}</button></div>
    </div>`;
  document.body.appendChild(back);
  const name = back.querySelector("#colName");
  const commit = back.querySelector("[data-commit]");
  const close = () => back.remove();
  name.addEventListener("input", () => { commit.disabled = !name.value.trim(); });
  back.querySelectorAll("[data-x]").forEach((b) => b.addEventListener("click", close));
  back.addEventListener("pointerdown", (e) => { if (e.target === back) close(); });
  commit.addEventListener("click", async () => {
    const payload = { name: name.value.trim(), description: back.querySelector("#colDesc").value.trim(), visibility: back.querySelector("#colVis").value };
    if (!payload.name) return;
    commit.disabled = true;
    try {
      const api = await import("./api.js");
      if (editing) {
        await api.updateCollection(existing.id, payload);
        close();
        toast("Colección actualizada.");
        if (onSaved) onSaved();
        return;
      }
      const created = await api.createCollection(payload);
      close();
      if (created?.id) { location.href = `hub.html?page=colecciones&id=${encodeURIComponent(created.id)}`; return; }
      _collections.unshift(created);
      renderCollections(main);
    } catch (e) {
      back.querySelector("#colStatus").textContent = "Error: " + e.message;
      commit.disabled = false;
    }
  });
  setTimeout(() => name.focus(), 0);
}

async function mountThemes(main) {
  try {
    const { theme } = await import("./store.js");
    const cur = theme.get();
    const radio = main.querySelector(`input[name="theme"][value="${cur}"]`);
    if (radio) radio.checked = true;
    main.querySelectorAll('input[name="theme"]').forEach((r) =>
      r.addEventListener("change", () => { if (r.checked) theme.set(r.value); }));
  } catch {}
}

const STAGE_LABEL = { personal: "Personal", desarrollo: "Desarrollo", produccion: "Producción" };

let analyzeMenuWired = false;
async function mountAnalyzeApps(main) {
  const grid = main.querySelector("#appsGrid");
  if (!grid) return;
  const menu = await import("./app-menu.js");
  grid.innerHTML = `<div class="q-muted" style="padding:16px">Cargando aplicaciones…</div>`;
  let apps = [];
  try {
    const api = await import("./api.js");
    apps = await api.listApps();
    menu.registerApps(apps);
    if (!analyzeMenuWired) { analyzeMenuWired = true; menu.onAppsChanged(() => mountAnalyzeApps(main)); }
  } catch (e) {
    grid.innerHTML = `<div class="q-muted" style="padding:16px">No se pudieron cargar las aplicaciones: ${esc(e.message)}</div>`;
    return;
  }
  let stage = "", q = "";
  const draw = () => {
    const list = apps.filter((a) => (!stage || a.stage === stage) && (!q || a.name.toLowerCase().includes(q)));
    if (!list.length) {
      grid.innerHTML = emptyState({ icon: "empty", title: apps.length ? "Ninguna aplicación coincide." : "No hay aplicaciones para ti todavía.",
        text: apps.length ? "Cambia el filtro de etapa o la búsqueda." : "Las aplicaciones aparecen aquí según su etapa: un visualizador solo ve las que están en Producción." });
      return;
    }
    grid.innerHTML = list.map((a) => `
      <a class="q-app-card" href="app.html?app=${encodeURIComponent(a.id)}">
        ${menu.appMenuBtn(a.id)}
        <div class="q-app-thumb">${icon("app")}</div>
        <div class="q-app-name">${esc(a.name)}</div>
        <div class="q-app-meta q-muted"><span class="ds-stage ${esc(a.stage)}"><span class="ds-stage-dot"></span>${esc(STAGE_LABEL[a.stage] || a.stage)}</span>
          ${a.sheets ? ` · ${a.published}/${a.sheets} hojas publicadas` : " · sin hojas"}${a.owner_name ? ` · ${esc(a.owner_name)}` : ""}</div>
      </a>`).join("");
  };
  main.querySelector("#stageFilter")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-stage]");
    if (!b) return;
    stage = b.dataset.stage;
    main.querySelectorAll("#stageFilter .ds-stage-f").forEach((x) => x.classList.toggle("on", x === b));
    draw();
  });
  main.querySelector("#appsSearch")?.addEventListener("input", (e) => { q = e.target.value.trim().toLowerCase(); draw(); });
  draw();
}

/* -------------------------------------------------------------------------
   Arranque
   ------------------------------------------------------------------------- */
function renderAvatar() {
  // Avatar + menú de perfil (incluye "Cerrar sesión"), compartido con el resto del hub.
  renderProfileMenu(authService);
}

function currentPageKey() {
  const p = new URLSearchParams(location.search).get("page");
  // Páginas retiradas en la depuración (Páginas, Alimentar, Mercado…): a Inicio, no a una pantalla vacía.
  if (!PAGES[p]) location.replace("inicio.html");
  return PAGES[p] ? p : "colecciones";
}

function render() {
  const key = currentPageKey();
  const page = PAGES[key];
  renderNav("nav", { active: key });
  wireAppsButton();
  renderAvatar();

  const main = document.getElementById("main");
  const header = page.title || page.headerRight
    ? `<div class="q-greeting">
        <div><h1>${esc(page.title)}${page.preview ? ` <span class="q-nav-preview inline">Vista preliminar</span>` : ""}</h1>
        ${page.sub ? `<p class="ds-page-sub">${esc(page.sub)}</p>` : ""}</div>
        ${page.headerRight ? page.headerRight() : ""}
      </div>`
    : "";
  main.innerHTML = `${page.topbar ? page.topbar() : ""}${header}<div class="q-page-body">${page.body()}</div>`;
  document.title = `PROTHEO · ${page.title || "Analítica"}`;
  // Tarjetas de creación con destino: navegan; las "Próximamente" no hacen nada.
  main.querySelectorAll(".q-create-card[data-href]").forEach((card) =>
    card.addEventListener("click", () => { location.href = card.dataset.href; }));
  if (page.mount) page.mount(main);
  // Cablea cualquier chip de filtro que la página no haya cableado ya en su mount.
  wireFilterChips(main);
}

render();
