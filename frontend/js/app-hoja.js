// app-hoja.js — vista "Hoja" (Analizar) estilo Qlik Sense.
//
// Modo vista: la hoja con sus objetos; los clics en gráficos, tablas y paneles de
// filtrado hacen SELECCIONES que el motor Python propaga de forma asociativa.
// Modo edición ("Editar hoja"): barra de herramientas, riel de activos (Hojas,
// Marcadores, Campos, Elementos maestros, Gráficos, Variables…), rejilla de 24
// columnas donde se ARRASTRAN gráficos, se mueven y se redimensionan, y el panel
// de propiedades en acordeón (Datos / Ordenar / Módulos adicionales / Aspecto).
//
// Todo dato sale del backend: /query, /fields/values, /expressions/parse,
// /master-items y /sheets. Este módulo no agrega ni calcula valores.

import * as api from "./api.js";
import { openHierarchyEditor, HIERARCHY_ICON, isHierarchy, levelNames } from "./hierarchy-editor.js";
import { svg } from "./hub-nav.js";
import {
  CHART_TYPES as BASE_TYPES, GROUPS as BASE_GROUPS, getType as baseGetType, typeIcon, roleLabel, defaultProps, isComplete, PALETTE, PALETTES, themeColor,
} from "./chart-types.js";
import { enhanceColorInputs, normHex } from "./color-picker.js";
import { DASH_TYPES, renderDash, dashPanel, wireDashPanel, stopAnimations } from "./hoja-objetos.js";
import { setVars, putVar, dropVar, substDeep } from "./hoja-vars.js";
import {
  buildQuery, mergeSelections, renderChart, renderKpi, renderTable, renderFilterPane, renderText,
  renderTreemap, renderHeatmap, renderFunnel, renderWaterfall, renderMekko, renderBoxplot, renderDistribution, renderHistogram,
  renderGauge, renderBullet, renderSankey, renderPivot, assemblePivot, pivotPlace, renderOrg, renderNetwork, renderMap, renderWordcloud,
  renderNote, renderButton, renderDivider, renderContainer, renderImage, renderVideo, renderNavMenu,
  esc, fmt, limitIdx,
} from "./hoja-render.js";
import { TEMPLATES, TEMPLATE_CATEGORIES, GRID_COLS, GRID_ROWS, layoutThumb } from "./hoja-templates.js";
import { findPlacement, isFree, bottomOf } from "./hoja-layout.js";
import {
  isContainer, ensureContainer, findChild, addChild, removeChildFrom, matrixSize, containerPropsHtml, wireContainerProps, renderContainerBody,
} from "./hoja-containers.js";
import { renderMlView, ML_FAMILIES, ML_VIEWS, ML_TYPE_DEFS, getMlView, isMlType, runMatches, algoName } from "./ml-views.js";

// Los gráficos de ML se registran aquí también: si el navegador conserva en memoria un
// chart-types.js anterior (pestaña abierta antes de actualizar), siguen disponibles.
const CHART_TYPES = [...BASE_TYPES.filter((t) => t.group !== "ml"), ...ML_TYPE_DEFS];
const GROUPS = BASE_GROUPS.some((g) => g.key === "ml") ? BASE_GROUPS
  : [BASE_GROUPS[0], { key: "ml", label: "Machine Learning" }, ...BASE_GROUPS.slice(1)];
const getType = (type) => baseGetType(type) || ML_TYPE_DEFS.find((d) => d.type === type) || EXT_TYPES.find((d) => d.type === type) || null;
import { EXT_TYPES, loadExtensionTypes, renderExtension, loadModule } from "./extension-runtime.js";
import { renderExtensionProps } from "./extension-props.js";
import { mountEstrellita } from "./estrellita.js";
import { openExprStudio } from "./expr-studio.js";
import { evalTextExpr } from "./text-expr.js";
import { mountFormatPanel, describeFormat } from "./num-format.js";

const MAX_ROWS = 200;
const MIN_W = 2;
const MIN_H = 2;

/**
 * Espaciado de líneas de cuadrícula → separación (gutter) en px entre celdas,
 * replicando los presets de Qlik Sense. "personalizado" usa props.gutterPx.
 * @type {Record<string, number>}
 */
const GRID_GUTTER = { estrecho: 2, medio: 4, ancho: 8 };
/** Columnas que ocupa el "paso" de ajuste (snap) según el espaciado. */
const GRID_SNAP = { estrecho: 1, medio: 1, ancho: 2 };
/** Tamaño de hoja personalizado: límites de alto de fila y de columnas. */
const CELLH_MIN = 24, CELLH_MAX = 120, CUSTOM_COLS_MIN = 12, CUSTOM_COLS_MAX = 48;

/** Valores por defecto de las propiedades de una hoja nueva. */
const DEFAULT_SHEET_PROPS = { grid: "medio", gutterPx: 4, size: "adaptable", cellH: 40, cols: GRID_COLS, small: "lista", extend: false };
const AGG_LABEL = { sum: "Sum", avg: "Avg", count: "Count", min: "Min", max: "Max" };
const AGG_NAME = { sum: "Suma", avg: "Promedio", count: "Recuento", min: "Mínimo", max: "Máximo" };
const SOON = "Próximamente";

// Solo lo que funciona de verdad (Marcadores, Disparadores, Análisis y Variables eran maquetas sin función).
const RAIL = [
  { key: "graficos", label: "Gráficos", icon: "analyze" },
  { key: "personalizadas", label: "Gráficas personalizadas", icon: "puzzle" },

  { key: "campos", label: "Campos", icon: "database" },
  { key: "maestros", label: "Medidas y dimensiones", icon: "box" },
  { key: "objetos", label: "Modelos de ML", icon: "predict" },
  { key: "hojas", label: "Hojas", icon: "pages" },
];

const uid = () => "o" + Math.random().toString(36).slice(2, 10);
const clone = (x) => JSON.parse(JSON.stringify(x));
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export async function render(mount, ctx) {
  const canEdit = ctx.can("charts:edit");
  // Gráficas personalizadas (extensiones instaladas en Configuración → Extensiones).
  await loadExtensionTypes().catch(() => []);
  const LS = (k) => `ds.hoja.${k}.${ctx.appId}`;

  /* ======================================================================
     Estado
     ====================================================================== */
  const st = {
    sheets: [],
    sheet: null,           // copia de trabajo de la hoja activa
    edit: false,
    selectedId: null,
    rail: "graficos",
    assetsOpen: true,
    propsOpen: true,
    accordion: "datos",
    sub: { general: true, presentacion: false, colores: false, ejex: false, ejey: false, tooltip: false, estados: false, manejo: true, reflines: false, formas: false, imagenes: false },
    fields: [],            // [{field, type, tables[]}]
    masters: [],
    selections: loadSelections(),
    touch: localStorage.getItem(`ds.hoja.touch.${ctx.appId}`) === "1",
    selBack: [],
    selFwd: [],
    history: [],
    future: [],
    clipboard: null,
    tableFilter: "",
  };
  const els = new Map();       // objId -> elemento DOM
  const childEls = new Map();  // id de hijo de contenedor -> elemento DOM
  const childIdsOf = new Map(); // id de contenedor -> Set de ids de sus hijos pintados
  const elFor = (id) => els.get(id) || childEls.get(id);
  const cleanups = new Map();  // objId -> destroy()
  const tokens = new Map();    // objId -> token de la última consulta
  const pivotUi = new Map();   // objId -> {mode, ex}: grupos expandidos/contraídos de la tabla dinámica (en memoria)

  /* ---------------- Objetos de Machine Learning (ejecuciones guardadas) ---------------- */
  const mlCache = new Map();   // "expId:runId" -> Promise<resultado>
  let mlExpsP = null;          // Promise<[{id, name, app_id, app_name, runs}]>
  function mlRun(expId, runId) {
    const k = `${expId}:${runId}`;
    if (!mlCache.has(k)) mlCache.set(k, api.getExperimentRun(expId, runId).catch((e) => { mlCache.delete(k); throw e; }));
    return mlCache.get(k);
  }
  /** Experimentos con sus ejecuciones; primero los de esta app. */
  function mlExperiments(force = false) {
    if (!mlExpsP || force) {
      mlExpsP = api.listExperiments().then((list) => Promise.all(
        [...list].sort((a, b) => (b.app_id === ctx.appId) - (a.app_id === ctx.appId)).map((e) =>
          api.getExperiment(e.id).then((d) => ({ id: e.id, name: e.name, app_id: e.app_id, app_name: e.app_name, runs: d.runList || [] }))
            .catch(() => ({ id: e.id, name: e.name, app_id: e.app_id, app_name: e.app_name, runs: [] })))))
        .catch((e) => { mlExpsP = null; throw e; });
    }
    return mlExpsP;
  }
  /** Ejecución por defecto para una vista nueva: la de la hoja (si la generó "Asociar a"), si no la más reciente compatible. */
  async function mlDefaultRef(type) {
    const exps = await mlExperiments().catch(() => []);
    const sm = st.sheet?.props?.ml;
    if (sm?.ejecucionId) {
      const e = exps.find((x) => x.id === sm.experimentoId);
      const run = e?.runs.find((x) => x.id === sm.ejecucionId);
      if (run && runMatches(type, run)) return { experimentId: e.id, runId: run.id };
    }
    for (const e of exps) {
      const run = e.runs.find((x) => runMatches(type, x));
      if (run) return { experimentId: e.id, runId: run.id };
    }
    return null;
  }
  let dragPayload = null;      // {kind:'type', type} | {kind:'field'|'master', ...}
  let saveTimer = null;
  let rowH = 40;
  const listeners = [];
  const on = (target, ev, fn, opts) => { target.addEventListener(ev, fn, opts); listeners.push([target, ev, fn, opts]); };
  let unmountStar = null;   // estrellita: función de limpieza (con .setPersona)

  function loadSelections() {
    try { return JSON.parse(sessionStorage.getItem(`ds.sel.${ctx.appId}`) || "{}") || {}; } catch { return {}; }
  }
  function saveSelections() {
    sessionStorage.setItem(`ds.sel.${ctx.appId}`, JSON.stringify(st.selections));
  }

  /* ======================================================================
     Esqueleto
     ====================================================================== */
  mount.innerHTML = `
    <div class="ho assets-closed" id="ho">
      <div class="ho-toolbar">
        <div class="ho-tb-group">
          <button class="ho-tb-btn edit-only" data-act="activos" title="Mostrar u ocultar el panel de elementos">${svg("analyze")}<span>Elementos</span></button>
          <button class="ho-tb-btn edit-only" data-act="hojas" title="Hojas">${svg("pages")}<span>Hojas</span></button>
        </div>
        <div class="ho-tb-sep edit-only"></div>
        <div class="ho-tb-group edit-only">
          <button class="ho-tb-ico" data-act="cut" title="Cortar (Ctrl+X)">✂</button>
          <button class="ho-tb-ico" data-act="copy" title="Copiar (Ctrl+C)">⧉</button>
          <button class="ho-tb-ico" data-act="paste" title="Pegar (Ctrl+V)">📋</button>
          <button class="ho-tb-ico" data-act="delete" title="Eliminar (Supr)">🗑</button>
        </div>
        <div class="ho-tb-status" id="hoStatus"></div>
        <div class="ho-tb-group right">
          <button class="ho-tb-ico edit-only" data-act="undo" title="Deshacer (Ctrl+Z)">↶</button>
          <button class="ho-tb-ico edit-only" data-act="redo" title="Rehacer (Ctrl+Y)">↷</button>
          <div class="ho-tb-sep edit-only"></div>
          <button class="ho-tb-btn edit-only" data-act="props" title="Mostrar/ocultar propiedades">${svg("catalog")}<span>Propiedades</span></button>
          ${canEdit ? `<button class="ho-tb-edit" data-act="toggleEdit" id="hoEditBtn">✎ <span>Diseñar</span></button>` : ""}
        </div>
      </div>
      <div class="ho-selbar" id="hoSelbar" hidden></div>
      <div class="ho-body">
        <nav class="ho-rail edit-only" id="hoRail"></nav>
        <aside class="ho-assets" id="hoAssets"></aside>
        <section class="ho-stage">
          <header class="ho-sheet-title" id="hoTitle"></header>
          <div class="ho-scroll" id="hoScroll">
            <div class="ho-grid" id="hoGrid"></div>
          </div>
        </section>
        <aside class="ho-props edit-only" id="hoProps"></aside>
      </div>
      <div class="ho-pop" id="hoPop" hidden></div>
      <div class="ho-modal-backdrop" id="hoModal" hidden></div>
    </div>`;

  const $ = (sel) => mount.querySelector(sel);
  const root = $("#ho");
  const grid = $("#hoGrid");
  const scroll = $("#hoScroll");
  const pop = $("#hoPop");
  const modal = $("#hoModal");

  async function loadFields() {
    try {
      const f = await api.getFields(ctx.appId);
      const byName = new Map();
      // La IDENTIDAD de un campo es su nombre físico (c.field); c.display es el
      // alias de presentación del override (rename o el físico). Guardamos ambos
      // para rotular por display sin cambiar la identidad que se envía a /query.
      [...(f.dimensions || []), ...(f.measures || [])].forEach((c) => {
        const cur = byName.get(c.field);
        if (cur) { if (!cur.tables.includes(c.table)) cur.tables.push(c.table); }
        else byName.set(c.field, { field: c.field, display: c.display || c.field, type: c.type, tables: [c.table] });
      });
      st.fields = [...byName.values()].sort((a, b) => (a.display || a.field).localeCompare(b.display || b.field, "es"));
      // Tablas en consulta directa (Athena sin almacenar datos): sus objetos llevan el indicador y consultan al dibujarse.
      st.directTables = new Set([...(f.dimensions || []), ...(f.measures || [])].filter((c) => c.direct).map((c) => c.table));
    } catch { st.fields = []; }
  }

  /** Display (rename del override) de un campo físico; cae al propio nombre si no hay override. */
  function displayOf(field) {
    const f = (st.fields || []).find((x) => x.field === field);
    return (f && f.display) || field;
  }
  async function loadMasters() {
    try { st.masters = await api.listMasterItems(ctx.appId); } catch { st.masters = []; }
  }

  /* ======================================================================
     Hojas: abrir, crear, guardar
     ====================================================================== */
  function docOf(s) {
    return { title: s.title, description: s.description || "", objects: s.objects || [], props: s.props || {} };
  }

  function openSheet(sheet, { quiet = false } = {}) {
    stopAnimations();
    destroyAllContent();
    els.forEach((el) => el.remove());
    els.clear();
    st.sheet = sheet ? clone(sheet) : null;
    st.selectedId = null;
    st.history = [];
    st.future = [];
    if (sheet) localStorage.setItem(LS("last"), sheet.id);
    // La URL refleja la hoja abierta (al recargar se vuelve a ella, no a la del enlace inicial).
    if (sheet && !ctx.embed) {
      try {
        const u = new URL(location.href);
        if (u.searchParams.has("sheet") && u.searchParams.get("sheet") !== sheet.id) { u.searchParams.set("sheet", sheet.id); history.replaceState(history.state, "", u); }
      } catch { /* URL no editable (p. ej. about:blank) */ }
    }
    // Uso de los tableros: cuenta la hoja abierta (las incrustadas tienen su propio contador en Embedding).
    if (sheet && !ctx.embed) api.recordView(ctx.appId, sheet.id);
    if (st.sheet) {
      st.sheet.props = { ...DEFAULT_SHEET_PROPS, ...(st.sheet.props || {}) };
      // Normaliza valores heredados ("adaptable" sin cellH, grid antiguo, etc.).
      if (!(st.sheet.props.grid in GRID_GUTTER) && st.sheet.props.grid !== "personalizado") st.sheet.props.grid = "medio";
      st.sheet.objects.forEach((o) => { o.props = { ...defaultProps(o.type), ...(o.props || {}), look: { ...defaultProps(o.type).look, ...((o.props || {}).look || {}) } }; });
    }
    renderChrome();
    relayout();
    st.comments = [];
    loadComments();
    if (typeof registerSheetMenu === "function") registerSheetMenu();
    if (!quiet) status("");
    if (typeof ctx.onSheetChange === "function") ctx.onSheetChange(st.sheet?.id || null);
  }

  function scheduleSave() {
    if (!st.sheet) return;
    status("Guardando…");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 500);
  }

  async function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!st.sheet) return;
    const s = st.sheet;
    try {
      const saved = await api.updateSheet(ctx.appId, s.id, docOf(s));
      const i = st.sheets.findIndex((x) => x.id === s.id);
      if (i >= 0) st.sheets[i] = saved;
      status("Guardado");
      if (st.rail === "hojas") renderAssets();
    } catch (e) {
      status(`Error al guardar: ${e.message}`, true);
    }
  }

  async function createSheet(template) {
    const n = st.sheets.length + 1;
    const title = st.sheets.some((s) => s.title === "Mi nueva hoja") ? `Mi nueva hoja (${n})` : "Mi nueva hoja";
    const objects = (template?.objects || []).map((t) => ({ id: uid(), type: t.type, x: t.x, y: t.y, w: t.w, h: t.h, props: defaultProps(t.type) }));
    try {
      const created = await api.createSheet(ctx.appId, { title, objects, props: { ...DEFAULT_SHEET_PROPS } });
      st.sheets.push(created);
      if (template) rememberTemplate(template.key);
      openSheet(created);
      setEdit(true);
      st.rail = "graficos";
      renderChrome();
    } catch (e) {
      alert(`No se pudo crear la hoja: ${e.message}`);
    }
  }

  async function duplicateSheet(s) {
    try {
      const copy = await api.createSheet(ctx.appId, {
        title: `${s.title} (copia)`, description: s.description,
        objects: s.objects.map((o) => ({ ...clone(o), id: uid() })), props: clone(s.props || {}),
      });
      st.sheets.push(copy);
      renderAssets();
    } catch (e) { alert(`No se pudo duplicar: ${e.message}`); }
  }

  async function removeSheet(s) {
    if (!confirm(`¿Eliminar la hoja "${s.title}"? Esta acción no se puede deshacer.`)) return;
    try {
      await api.deleteSheet(ctx.appId, s.id);
      st.sheets = st.sheets.filter((x) => x.id !== s.id);
      if (st.sheet?.id === s.id) openSheet(st.sheets[0] || null);
      else renderAssets();
    } catch (e) { alert(`No se pudo eliminar: ${e.message}`); }
  }

  async function renameSheet(s) {
    const t = prompt("Nuevo título de la hoja:", s.title);
    if (!t || !t.trim()) return;
    if (st.sheet?.id === s.id) {
      pushHistory();
      st.sheet.title = t.trim();
      renderTitle();
      if (!st.selectedId) renderProps();
      await saveNow();
    } else {
      try {
        const saved = await api.updateSheet(ctx.appId, s.id, { ...docOf(s), title: t.trim() });
        st.sheets[st.sheets.findIndex((x) => x.id === s.id)] = saved;
      } catch (e) { alert(e.message); }
    }
    renderAssets();
  }

  /* ======================================================================
     Historial (deshacer / rehacer)
     ====================================================================== */
  function pushHistory() {
    if (!st.sheet) return;
    st.history.push(JSON.stringify(docOf(st.sheet)));
    if (st.history.length > 60) st.history.shift();
    st.future = [];
    syncTools();
  }
  /** Barra de edición: cortar/copiar/eliminar sin objeto seleccionado, pegar sin portapapeles o deshacer/rehacer
   *  sin historial se ven deshabilitados (como en Qlik), con el motivo en el title. */
  function syncTools() {
    const has = !!(st.selectedId && objById(st.selectedId));
    const set = (act, on, why) => mount.querySelectorAll(`.ho-tb-ico[data-act="${act}"]`).forEach((b) => {
      b.disabled = !on;
      b.dataset.t0 ||= b.title;
      b.title = on ? b.dataset.t0 : `${b.dataset.t0} · ${why}`;
    });
    ["cut", "copy", "delete"].forEach((a) => set(a, has, "selecciona un objeto"));
    set("paste", !!st.clipboard, "copia o corta un objeto primero");
    set("undo", st.history.length > 0, "no hay cambios que deshacer");
    set("redo", st.future.length > 0, "no hay cambios que rehacer");
  }
  function restore(snapshot) {
    const doc = JSON.parse(snapshot);
    Object.assign(st.sheet, doc);
    if (st.selectedId && !objById(st.selectedId)) st.selectedId = null;
    destroyAllContent();
    els.forEach((el) => el.remove());
    els.clear();
    childEls.clear();
    childIdsOf.clear();
    renderTitle();
    relayout();
    renderProps();
    scheduleSave();
  }
  function undo() {
    if (!st.history.length) return;
    st.future.push(JSON.stringify(docOf(st.sheet)));
    restore(st.history.pop());
  }
  function redo() {
    if (!st.future.length) return;
    st.history.push(JSON.stringify(docOf(st.sheet)));
    restore(st.future.pop());
  }

  /* ======================================================================
     Modo edición / chrome
     ====================================================================== */
  function setEdit(v) {
    const was = st.edit;
    st.edit = !!v && canEdit;
    if (!st.edit) st.selectedId = null;
    if (was !== st.edit) designSpace(st.edit);
    renderChrome();
    relayout();
    rerenderAllContent();
  }

  // En «Diseñar» el menú lateral de la app se pliega solo (sin guardar la preferencia) para dejar
  // sitio a la rejilla; al terminar vuelve como estaba.
  let sideBefore = null;
  function designSpace(on) {
    const html = document.documentElement;
    if (on) {
      sideBefore = html.getAttribute("data-side") || "open";
      html.setAttribute("data-side", "collapsed");
    } else if (sideBefore !== null) {
      html.setAttribute("data-side", sideBefore);
      sideBefore = null;
    }
    setTimeout(() => dispatchEvent(new Event("resize")), 320);
  }

  function renderChrome() {
    root.classList.toggle("editing", st.edit);
    // El panel de activos (Hojas, Marcadores, Gráficos…) solo existe en "Editar hoja".
    root.classList.toggle("assets-closed", !st.edit || !st.assetsOpen);
    root.classList.toggle("props-closed", !st.propsOpen);
    const eb = $("#hoEditBtn");
    if (eb) {
      eb.classList.toggle("on", st.edit);
      eb.innerHTML = st.edit ? "✓ <span>Listo</span>" : "✎ <span>Diseñar</span>";
      eb.disabled = !st.sheet;
    }
    mount.querySelectorAll(".ho-tb-btn[data-act='hojas']").forEach((b) =>
      b.classList.toggle("on", st.edit && st.assetsOpen && st.rail === b.dataset.act));
    renderRail();
    renderAssets();
    renderTitle();
    renderProps();
    renderSelbar();
    syncEstrellita();
  }

  /* ======================================================================
     Estrellita (asistente IA): analista en modo VISTA, diseñador en EDICION.
     Una sola instancia que cambia de personalidad según st.edit.
     ====================================================================== */
  function buildAnalistaContext() {
    const s = st.sheet;
    const objetos = (s?.objects || []).map((o) => ({
      tipo: o.type,
      titulo: (o.props && o.props.title) || "",
      dims: (o.props?.dims || []).map((d) => itemLabel(d)),
      medidas: (o.props?.measures || []).map((m) => itemLabel(m)),
      ...(o.type === "text" && o.props?.text ? { texto: o.props.text } : {}),
    }));
    const ctxOut = {
      tablero: { titulo: s?.title || "", descripcion: s?.description || "", objetos },
      selecciones: st.selections || {},
    };
    // Hoja generada desde Experimentos de ML ("Asociar a"): el analista recibe el
    // resumen del modelo (algoritmo, métricas, segmentos, lectura) para explicarlo.
    if (s?.props?.ml) ctxOut.modeloML = s.props.ml;
    return ctxOut;
  }
  function buildDisenadorContext() {
    return {
      campos: (st.fields || []).map((f) => ({ name: f.field, type: f.type, tables: f.tables })),
      modelo: {
        titulo: st.sheet?.title || "",
        objetos: (st.sheet?.objects || []).map((o) => ({ tipo: o.type, titulo: (o.props && o.props.title) || "" })),
      },
    };
  }
  function syncEstrellita() {
    if (!unmountStar || typeof unmountStar.setPersona !== "function") return;
    if (st.edit) {
      unmountStar.setPersona({
        persona: "diseñador de dashboards",
        title: "Diseñador",
        greeting: "Soy tu diseñador de dashboards. Te propongo gráficos, KPIs, qué visualización va mejor por campo y cómo estructurar la hoja. ¿Qué construimos?",
        sendFn: api.aiDisenar,
        buildContext: buildDisenadorContext,
        onAction: applyPlan, // EDICIÓN: el diseñador puede EJECUTAR el plan
      });
    } else {
      unmountStar.setPersona({
        persona: "analista de datos",
        title: "Analista",
        greeting: "Soy tu analista. Pregúntame sobre el tablero, los KPIs, los gráficos o las selecciones activas.",
        sendFn: api.aiAnalizar,
        buildContext: buildAnalistaContext,
        onAction: null, // VISTA: analista es de solo lectura, sin botón de acción
      });
    }
  }

  function renderRail() {
    $("#hoRail").innerHTML = RAIL.map((r) => `
      <button class="ho-rail-item ${st.rail === r.key && st.assetsOpen ? "active" : ""}" data-rail="${r.key}" title="${esc(r.label)}">
        <span class="ho-rail-ico">${svg(r.icon)}</span>
        <span class="ho-rail-label">${esc(r.label)}</span>
      </button>`).join("");
    $("#hoRail").querySelectorAll("[data-rail]").forEach((b) =>
      b.addEventListener("click", () => {
        const key = b.dataset.rail;
        if (st.rail === key && st.assetsOpen) st.assetsOpen = false;
        else { st.rail = key; st.assetsOpen = true; }
        renderChrome();
        relayout();
      }));
  }

  function renderTitle() {
    const t = $("#hoTitle");
    if (!st.sheet) { t.innerHTML = ""; t.hidden = true; return; }
    t.hidden = false;
    const i = st.sheets.findIndex((s) => s.id === st.sheet.id);
    // Encabezado propio (sin la banda degradada estilo Qlik): título, descripción y navegación entre hojas.
    t.innerHTML = `
      <div class="ho-title-main">
        <span class="ho-title-text">${esc(st.sheet.title)}</span>
        ${st.sheet.description ? `<span class="ho-title-desc" title="${esc(st.sheet.description)}">${esc(st.sheet.description)}</span>` : ""}
      </div>
      ${st.sheets.length > 1 ? `<span class="ho-title-nav">
        <button data-nav="-1" ${i <= 0 ? "disabled" : ""} title="Hoja anterior" aria-label="Hoja anterior">‹</button>
        <span class="ho-title-pos">${i + 1} de ${st.sheets.length}</span>
        <button data-nav="1" ${i >= st.sheets.length - 1 ? "disabled" : ""} title="Hoja siguiente" aria-label="Hoja siguiente">›</button>
      </span>` : ""}`;
    t.querySelectorAll("[data-nav]").forEach((b) => b.addEventListener("click", async () => {
      if (saveTimer) await saveNow();
      const next = st.sheets[i + Number(b.dataset.nav)];
      if (next) { const keepEdit = st.edit; openSheet(next); if (keepEdit) setEdit(true); }
    }));
  }

  function status(text, isError = false) {
    const s = $("#hoStatus");
    if (!s) return;
    s.textContent = text;
    s.classList.toggle("err", !!isError);
  }

  /* ======================================================================
     Rejilla: medidas y distribución
     ====================================================================== */
  function snap() { return GRID_SNAP[st.sheet?.props?.grid] || 1; }

  /** Nº de columnas efectivas de la hoja (fijo en tamaño personalizado). */
  function cols() {
    const p = st.sheet?.props;
    if (p?.size === "personalizado" && p.cols) return Math.max(CUSTOM_COLS_MIN, Math.min(CUSTOM_COLS_MAX, p.cols | 0));
    return GRID_COLS;
  }

  /** Separación (gutter) en px entre celdas, según el espaciado configurado. */
  function gutter() {
    const p = st.sheet?.props;
    if (!p) return 4;
    if (p.grid === "personalizado") return Math.max(0, Math.min(24, p.gutterPx | 0));
    return GRID_GUTTER[p.grid] ?? 4;
  }
  function maxBottom() { return Math.max(0, ...(st.sheet?.objects || []).map((o) => o.y + o.h)); }

  /**
   * Nº de filas que la cuadrícula muestra para LLENAR el lienzo visible.
   *  · Adaptable → 12 filas base (como Qlik), repartidas en la altura visible.
   *  · Personalizado → tantas filas de alto fijo (cellH) como quepan en el
   *    lienzo, nunca menos de 12. Así la cuadrícula siempre ocupa todo el alto.
   * No confundir con "Ampliar hoja", que permite ir aún más abajo al arrastrar.
   */
  function baseRows() {
    const p = st.sheet?.props;
    if (p?.size === "personalizado") {
      const cellH = Math.max(CELLH_MIN, Math.min(CELLH_MAX, p.cellH | 0 || 40));
      const viewH = Math.max(scroll.clientHeight, 360);
      return Math.max(GRID_ROWS, Math.floor(viewH / cellH));
    }
    return GRID_ROWS;
  }
  function rowsShown() { return st.sheet?.props?.extend ? Math.max(baseRows(), maxBottom()) : baseRows(); }

  function fits(rect, ignoreId) {
    if (rect.x < 0 || rect.y < 0 || rect.w < 1 || rect.h < 1) return false;
    if (rect.x + rect.w > cols()) return false;
    const limit = st.sheet.props.extend ? MAX_ROWS : baseRows();
    if (rect.y + rect.h > limit) return false;
    return !st.sheet.objects.some((o) => o.id !== ignoreId && overlaps(o, rect));
  }

  /** Busca el mayor rectángulo libre a partir de (x,y), encogiendo hasta el mínimo. */
  function findFit(x, y, w, h, ignoreId) {
    const C = cols();
    for (let hh = h; hh >= MIN_H; hh--) {
      for (let ww = Math.min(w, C); ww >= MIN_W; ww--) {
        const rect = { x: Math.max(0, Math.min(x, C - ww)), y, w: ww, h: hh };
        if (fits(rect, ignoreId)) return rect;
      }
    }
    return null;
  }

  function relayout() {
    if (!st.sheet) {
      grid.innerHTML = `
        <div class="ho-nosheet">
          ${typeIcon("bar")}
          <p class="ho-nosheet-title">Esta aplicación todavía no tiene hojas.</p>
          ${canEdit && !(st.fields || []).length ? `<p class="muted">Primero carga tus datos: con ellos se arman los gráficos de la hoja.</p>` : ""}
          ${canEdit ? `<div class="ho-nosheet-acts">
            ${!(st.fields || []).length ? `<a class="ho-btn primary" href="#editor">Cargar datos</a>` : ""}
            <button class="ho-btn ${(st.fields || []).length ? "primary" : ""}" id="hoFirstSheet">+ Crear nueva hoja</button></div>`
            : `<p class="muted">Pide a un editor que cree una hoja.</p>`}
        </div>`;
      grid.style.height = "";
      grid.classList.remove("has-sheet");
      const b = grid.querySelector("#hoFirstSheet");
      if (b) b.addEventListener("click", () => openTemplates());
      return;
    }
    grid.querySelector(".ho-nosheet")?.remove();
    grid.classList.add("has-sheet");
    const p = st.sheet.props;
    const C = cols();
    const custom = p.size === "personalizado";
    const viewH = Math.max(scroll.clientHeight, 360);

    // La cuadrícula SIEMPRE llena el lienzo (100% de ancho; alto ≥ área visible).
    // Las propiedades solo cambian la DENSIDAD, nunca encogen el área:
    //  · Columnas → cuántas columnas dividen el mismo ancho (celdas más/menos anchas).
    //  · Alto de fila (cellH) → alto de cada fila; se muestran tantas filas como
    //    quepan para llenar el alto, y si hay más, el lienzo se desplaza.
    //  · Adaptable → 12 filas repartidas en la altura visible.
    const rows = rowsShown();
    if (custom) {
      rowH = Math.max(CELLH_MIN, Math.min(CELLH_MAX, p.cellH | 0 || 40));
    } else {
      rowH = Math.max(28, Math.floor(viewH / GRID_ROWS));
    }

    const extra = p.extend && st.edit ? 2 : 0;
    const totalH = (rows + extra) * rowH;
    grid.style.setProperty("--rowh", `${rowH}px`);
    grid.style.setProperty("--cols", C);
    grid.style.setProperty("--gutter", `${gutter()}px`);
    // El ancho lo gestiona el CSS (100%). El alto llena el lienzo como mínimo.
    grid.style.width = "";
    grid.style.maxWidth = "";
    grid.style.height = `${Math.max(totalH, viewH)}px`;
    grid.classList.toggle("extend", !!p.extend);
    grid.classList.toggle("small-list", p.small === "lista");
    // Fondo de la hoja (Propiedades de hoja): solo el color; la cuadrícula de diseño sigue encima.
    grid.style.backgroundColor = p.bg || "";

    let ext = grid.querySelector(".ho-extend-zone");
    if (st.sheet.props.extend && st.edit) {
      if (!ext) {
        ext = document.createElement("div");
        ext.className = "ho-extend-zone";
        ext.innerHTML = `${svg("plus")} Coloque el objeto aquí para ampliar la hoja.`;
        grid.appendChild(ext);
      }
      ext.style.top = `${rows * rowH}px`;
      ext.style.height = `${2 * rowH}px`;
    } else if (ext) ext.remove();

    const ids = new Set(st.sheet.objects.map((o) => o.id));
    els.forEach((el, id) => { if (!ids.has(id)) { destroyContent(id); disposeChildrenOf(id); el.remove(); els.delete(id); } });
    st.sheet.objects.forEach((o) => {
      let el = els.get(o.id);
      if (!el) { el = createObjEl(o); els.set(o.id, el); grid.appendChild(el); renderContent(o); }
      placeEl(el, o);
      el.classList.toggle("selected", st.edit && st.selectedId === o.id);
    });
  }

  function placeEl(el, r) {
    const C = cols();
    const g = gutter();
    const half = g / 2;
    el.style.left = `calc(${(r.x / C) * 100}% + ${half}px)`;
    el.style.width = `calc(${(r.w / C) * 100}% - ${g}px)`;
    el.style.top = `${r.y * rowH + half}px`;
    el.style.height = `${r.h * rowH - g}px`;
  }

  function cellFromEvent(e) {
    const rect = grid.getBoundingClientRect();
    const C = cols();
    const colW = rect.width / C;
    return {
      cx: Math.max(0, Math.min(C - 1, Math.floor((e.clientX - rect.left) / colW))),
      cy: Math.max(0, Math.floor((e.clientY - rect.top) / rowH)),
      colW,
    };
  }

  /* ======================================================================
     Objetos: elemento, contenido, interacción
     ====================================================================== */
  function createObjEl(o) {
    const el = document.createElement("div");
    el.className = "ho-obj";
    el.dataset.id = o.id;
    el.innerHTML = `
      <div class="ho-obj-inner"></div>
      <div class="ho-obj-tools">
        <button class="ho-obj-tool" data-tool="expand" title="Pantalla completa">⤢</button>
        <button class="ho-obj-tool" data-tool="menu" title="Más acciones">⋯</button>
      </div>
      ${["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((h) => `<span class="ho-handle h-${h}" data-h="${h}"></span>`).join("")}
      <span class="ho-obj-size"></span>`;

    // En fase de captura: en modo diseño el objeto recibe el puntero ANTES que su contenido (p. ej. el mapa de Leaflet,
    // que lo usaba para desplazarse y el objeto no se podía mover). Los hijos de un contenedor tienen su propio manejador.
    el.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".ho-child") && el.contains(e.target.closest(".ho-child"))) return;
      onObjPointerDown(e, o.id);
    }, true);
    // Cursor de redimensionar al acercarse al borde (como Qlik): todo el borde sirve, no solo los puntos.
    el.addEventListener("pointermove", (e) => {
      if (!st.edit || e.buttons) return;
      const h = edgeHandle(el, e.clientX, e.clientY);
      el.style.cursor = h ? EDGE_CURSOR[h] : "";
    });
    el.addEventListener("pointerleave", () => { el.style.cursor = ""; });
    // Doble clic en un Texto (modo diseño): escribir en línea. Va en el contenedor del objeto, que no se reemplaza al
    // seleccionarlo (el cuerpo sí se vuelve a dibujar entre el 1.er y el 2.º clic y el navegador no veía el doble clic).
    el.addEventListener("dblclick", (e) => {
      if (!st.edit || e.target.closest("input, textarea, select, .ho-obj-tools, .ho-handle")) return;
      const cur = (st.sheet?.objects || []).find((x) => x.id === o.id);
      if (!cur || cur.type !== "text") return;
      const body = el.querySelector(".ho-obj-body");
      if (!body) return;
      e.stopPropagation();
      startInlineText(cur, body, cur.props);
    });
    el.querySelector("[data-tool='expand']").addEventListener("click", (e) => { e.stopPropagation(); expandObject(o.id); });
    el.querySelector("[data-tool='menu']").addEventListener("click", (e) => { e.stopPropagation(); openObjMenu(e.currentTarget, o.id); });
    // Clic derecho sobre el objeto: el mismo menú contextual, en el punto del cursor (como en Qlik).
    el.addEventListener("contextmenu", (e) => {
      if (e.target.closest("input, textarea, select")) return;
      e.preventDefault(); e.stopPropagation();
      if (st.edit) select(o.id);
      const pt = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 }) };
      openObjMenu(pt, o.id);
    });

    // Soltar campos / elementos maestros sobre un objeto existente; tipos de gráfico sobre un contenedor.
    wireFieldDrop(el, o.id);
    if (isContainer(o.type)) wireContainerDrop(el, o.id);
    commentChip(el, o.id);
    return el;
  }

  function wireFieldDrop(el, id) {
    el.addEventListener("dragover", (e) => {
      if (!st.edit || !dragPayload || dragPayload.kind === "type") return;
      const cur = objById(id);
      if (cur && isContainer(cur.type)) return; // campos sobre un contenedor: lo resuelve la rejilla
      e.preventDefault();
      e.stopPropagation();
      hideGhost();
      el.classList.add("drop-target");
    });
    el.addEventListener("dragleave", () => el.classList.remove("drop-target"));
    el.addEventListener("drop", (e) => {
      el.classList.remove("drop-target");
      if (!st.edit || !dragPayload || dragPayload.kind === "type") return;
      const cur = objById(id);
      if (!cur || isContainer(cur.type)) return;
      e.preventDefault();
      e.stopPropagation();
      addFromPayload(cur, dragPayload);
      dragPayload = null;
    });
  }

  /** Un tipo de gráfico arrastrado desde el panel izquierdo SOBRE un contenedor se añade dentro de él. */
  function wireContainerDrop(el, id) {
    const accepts = () => st.edit && dragPayload && dragPayload.kind === "type" && !isContainer(dragPayload.type);
    const clearMarks = () => {
      el.classList.remove("drop-into");
      el.querySelectorAll(".drop-cell").forEach((c) => c.classList.remove("drop-cell"));
      el.querySelector(".ho-cont-drophint")?.remove();
    };
    el.addEventListener("dragover", (e) => {
      if (!accepts()) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
      hideGhost();
      el.classList.add("drop-into");
      // Contenedor de pestañas: el destino se ve también sobre el cuerpo de la pestaña (no solo en la barra).
      const parent = objById(id);
      if (parent?.type === "tabcontainer" && !el.querySelector(".ho-cont-drophint")) {
        const hint = document.createElement("div");
        hint.className = "ho-cont-drophint";
        hint.textContent = `Suelta para añadir «${getType(dragPayload.type)?.label || dragPayload.type}» como pestaña nueva`;
        (el.querySelector(".ho-cont") || el.querySelector(".ho-obj-inner") || el).appendChild(hint);
      }
      const cell = e.target.closest?.("[data-cell]");
      el.querySelectorAll(".ho-mx-cell.drop-cell").forEach((c) => { if (c !== cell) c.classList.remove("drop-cell"); });
      cell?.classList.add("drop-cell");
    });
    el.addEventListener("dragleave", (e) => { if (!(e.relatedTarget && el.contains(e.relatedTarget))) clearMarks(); });
    el.addEventListener("drop", (e) => {
      clearMarks();
      if (!accepts()) return;
      e.preventDefault();
      e.stopPropagation();
      const payload = dragPayload;
      dragPayload = null;
      hideGhost();
      const parent = objById(id);
      if (!parent) return;
      const child = { id: uid(), type: payload.type, props: defaultProps(payload.type) };
      if (isMlType(child.type)) assignMlDefault(child);
      insertChild(parent, child, containerAt(el, parent, e.clientX, e.clientY, e.target));
    });
  }

  /** Posición de soltado dentro de un contenedor: % (diseño) o índice de celda (matriz). */
  function containerAt(el, parent, clientX, clientY, target) {
    if (parent.type === "matrixcontainer") {
      const cell = target?.closest?.("[data-cell]") || document.elementsFromPoint(clientX, clientY).find((x) => x.dataset?.cell != null);
      return cell ? Number(cell.dataset.cell) : undefined;
    }
    const cont = el.querySelector(".ho-cont");
    if (!cont || parent.type !== "layoutcontainer") return undefined;
    const r = cont.getBoundingClientRect();
    return { x: ((clientX - r.left) / r.width) * 100, y: ((clientY - r.top) / r.height) * 100 };
  }

  const objById = (id) => st.sheet?.objects.find((o) => o.id === id) || findChild(st.sheet?.objects || [], id)?.child || null;

  function destroyContent(id) {
    const fn = cleanups.get(id);
    if (fn) { try { fn(); } catch {} }
    cleanups.delete(id);
  }
  function destroyAllContent() { [...cleanups.keys()].forEach(destroyContent); }
  function rerenderAllContent() { st.sheet?.objects.forEach((o) => renderContent(o)); }

  /* ---------------- Variables y adaptador de los objetos del cuadro de mando (hoja-objetos.js) ---------------- */
  let varRows = [];            // [{id, name, value}] valores iniciales guardados en la app
  const VAR_SS = `ds.vars.${ctx.appId}`;
  function applyVars() {
    let ses = {};
    try { ses = JSON.parse(sessionStorage.getItem(VAR_SS) || "{}") || {}; } catch { /* sin valores de sesión */ }
    setVars(Object.fromEntries(varRows.map((v) => [v.name, Object.hasOwn(ses, v.name) ? ses[v.name] : v.value])));
    Object.entries(ses).filter(([k]) => !varRows.some((v) => v.name === k)).forEach(([k, v]) => putVar(k, v));
  }
  async function loadVariables() {
    try { varRows = await api.listVariables(ctx.appId); } catch { varRows = []; }
    applyVars();
  }
  const dashHost = {
    edit: () => st.edit,
    fields: () => st.fields,
    sheets: () => st.sheets,
    sheetId: () => st.sheet?.id,
    selections: () => st.selections,
    hasSelections: () => Object.values(st.selections).some((v) => v && v.length),
    setSelections: (next, opts) => setSelections(next, opts),
    openSheet: (id) => { const s = st.sheets.find((x) => x.id === id); if (s) openSheet(s); },
    fieldValues: async (field, sel) => (await api.getFieldValues(ctx.appId, field, sel || {})).values || [],
    query: (spec) => api.query(ctx.appId, spec),
    toast: (msg, isErr) => status(msg, !!isErr),
    alive: (id) => !!objById(id) && !!els.get(id)?.isConnected,
    repaint: (id) => { const o = objById(id); if (o) renderContent(o); },
    reload: async () => {
      status("Recargando datos…");
      try { await api.runScheduleNow(ctx.appId); } catch (e) { throw new Error(`No se pudieron recargar los datos: ${e.message}`); }
      await loadFields();
      rerenderAllContent();
      status("Datos recargados.");
    },
    // Valor en sesión: lo que cambian los usuarios al usar la hoja no se guarda en la app.
    setVar: (name, value) => {
      putVar(name, value);
      let ses = {};
      try { ses = JSON.parse(sessionStorage.getItem(VAR_SS) || "{}") || {}; } catch { /* nada */ }
      ses[name] = String(value ?? "");
      sessionStorage.setItem(VAR_SS, JSON.stringify(ses));
      rerenderAllContent();
    },
    varList: () => varRows.map((v) => ({ ...v })),
    varCreate: async (name, value) => {
      const v = await api.createVariable(ctx.appId, { name, value });
      varRows.push({ id: v.id, name: v.name, value: v.value });
      applyVars();
    },
    varSave: async (id, name, value) => {
      await api.updateVariable(ctx.appId, id, { value });
      const row = varRows.find((v) => v.id === id);
      if (row) row.value = value;
      try { const ses = JSON.parse(sessionStorage.getItem(VAR_SS) || "{}") || {}; delete ses[name]; sessionStorage.setItem(VAR_SS, JSON.stringify(ses)); } catch { /* nada */ }
      applyVars();
      rerenderAllContent();
    },
    varRemove: async (id, name) => {
      await api.deleteVariable(ctx.appId, id);
      varRows = varRows.filter((v) => v.id !== id);
      dropVar(name);
      applyVars();
      rerenderAllContent();
    },
    update: (obj, fn, rerender = true) => updateObjProps(obj, fn, { rerender }),
    rerenderPane: () => renderProps(),
  };

  function resolveItem(item) {
    if (!item) return null;
    if (item.source === "master") {
      const m = st.masters.find((x) => x.id === item.masterId);
      if (!m) return null;
      return { ...m.resolved, label: item.label || m.name };
    }
    if (!item.table || !item.field) return null;
    return {
      table: item.table, field: item.field, agg: item.agg, expr: item.calc || undefined,
      formula: item.formula || undefined, parts: item.parts || undefined, label: item.label || defaultLabel(item),
    };
  }

  // Dimensión lista para /query (dimension, dimension2, detail): {table, field} y, si es calculada, su expr.
  function dimRef(d) {
    const x = { table: d.table, field: d.field };
    if (d.expr) x.expr = d.expr;
    return x;
  }

  // Medida lista para /query: simple {table, field, agg} o compuesta (con fórmula y partes).
  function measureSpec(rr, extra = {}) {
    const s = { table: rr.table, field: rr.field, agg: rr.agg || "sum", ...extra };
    if (rr.formula && rr.parts) { s.formula = substDeep(rr.formula); s.parts = substDeep(rr.parts); } // $(variable)
    return s;
  }

  function defaultLabel(item) {
    if (item.source === "master") return st.masters.find((m) => m.id === item.masterId)?.name || "Elemento eliminado";
    if (item.source === "expr") return item.expression;
    // Rótulo por DISPLAY del override (p.ej. "Ventas"->"Ingresos") manteniendo la
    // identidad física del campo. Si el usuario puso label propio, manda ese.
    const disp = displayOf(item.field);
    if (item.agg) return `${AGG_NAME[item.agg] || AGG_LABEL[item.agg]} de ${disp}`;
    return disp;
  }

  // Sin ítem (p. ej. la dimensión 1 de una tabla de solo medidas) no hay rótulo: antes lanzaba «reading 'label'».
  function itemLabel(item) { return item ? item.label || defaultLabel(item) : ""; }

  /** Medida fx de una sola agregación sobre un campo (Sum([Ventas])): su agregación se puede cambiar desde la lista. */
  function simpleAggExpr(item) {
    if (item?.source !== "expr" || item.formula || item.parts || item.calc || !item.table || !item.field) return null;
    const mt = /^\s*(sum|avg|count|min|max)\s*\(\s*(\[[^\]]+\]|[^\s()[\],]+)\s*\)\s*$/i.exec(item.expression || "");
    return mt ? { agg: mt[1].toLowerCase(), arg: mt[2] } : null;
  }

  /**
   * Nombre para mostrar de un campo en la barra de filtros: la etiqueta de la dimensión maestra que lo usa, o la
   * etiqueta de la dimensión en algún objeto de la hoja (incluidos los de contenedores); si no hay, el nombre del campo.
   */
  function fieldLabel(field) {
    const m = st.masters.find((x) => x.kind === "dimension" && !isHierarchy(x) && x.resolved?.field === field);
    if (m?.name) return m.name;
    const walk = (objs) => {
      for (const o of objs || []) {
        for (const d of o.props?.dims || []) {
          const r = d && !hierarchyOf(d) && resolveItem(d);
          if (r && r.field === field) { const l = d.label || r.label; if (l && l !== field) return l; }
        }
        const inner = walk(o.props?.children);
        if (inner) return inner;
      }
      return null;
    };
    return walk(st.sheet?.objects) || displayOf(field) || field;
  }

  /**
   * «Limitación» de la dimensión, como en Qlik: Top N, Bottom N o mayor / menor que un valor de la primera medida.
   * Se guarda en item.limit = {mode, n, value}. La antigua Top N de Módulos adicionales (addons.limit) se muestra aquí.
   */
  function limitField(item, p) {
    const lim = item.limit || (Number(p.addons?.limit) > 0 ? { mode: "top", n: Number(p.addons.limit) } : null);
    const mode = lim?.mode || "";
    const m0 = p.measures?.[0] ? itemLabel(p.measures[0]) : "la medida";
    const opts = [["", "Sin limitación"], ["top", "Mayores (Top N)"], ["bottom", "Menores (Bottom N)"],
      ["gt", "Medida mayor que"], ["ge", "Medida mayor o igual que"], ["lt", "Medida menor que"], ["le", "Medida menor o igual que"]];
    const byN = mode === "top" || mode === "bottom";
    return `<div class="ho-p-field"><label class="ho-p-label">Limitación</label>
        <select data-item-limit>${opts.map(([v, l]) => `<option value="${v}" ${mode === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>
      ${mode ? `<div class="ho-p-field"><label class="ho-p-label">${byN ? "Cantidad de valores" : "Valor"}</label>
        <input data-item-limitval type="number" ${byN ? 'min="1" max="1000" step="1"' : 'step="any"'} value="${esc(byN ? (lim.n ?? 10) : (lim.value ?? 0))}" /></div>
        <p class="ho-p-hint">${byN ? `Los ${esc(lim.n ?? 10)} valores con ${mode === "top" ? "mayor" : "menor"} ${esc(m0)}.` : `Solo los valores cuya ${esc(m0)} cumple la condición.`}</p>` : ""}`;
  }

  /** Campo «Formato» del panel de propiedades (botón + panel desplegable del módulo de formato). */
  function fmtField(item, kind) {
    const own = item.fmt && item.fmt !== "auto";
    const master = item.source === "master" ? st.masters.find((x) => x.id === item.masterId)?.format : null;
    const label = own ? describeFormat(item.fmt, kind) : master ? `${describeFormat(master, kind)} (de la maestra)` : describeFormat(null, kind);
    return `<div class="ho-p-field"><label class="ho-p-label">Formato</label>
      <button type="button" class="ho-fmt-btn" data-item-fmtbtn><span data-item-fmtlbl>${esc(label)}</span><em>Cambiar</em></button>
      <div class="ho-fmt-box" data-item-fmtbox hidden></div></div>`;
  }

  /** Props con el formato efectivo de cada medida/dimensión: el del gráfico o, si no tiene, el de la maestra. */
  function withFormats(props) {
    if (!props || (!props.measures?.length && !props.dims?.length)) return props;
    const eff = (it) => {
      if (!it || (it.fmt && it.fmt !== "auto") || it.source !== "master") return it;
      const m = st.masters.find((x) => x.id === it.masterId);
      return m?.format ? { ...it, fmt: m.format } : it;
    };
    return { ...props, measures: (props.measures || []).map(eff), dims: (props.dims || []).map(eff) };
  }

  /* ---------------- Drill-down (dimensiones jerárquicas) ----------------
     Una dimensión maestra jerárquica es una lista ordenada de niveles. El nivel visible lo fija la selección asociativa:
     es el primero que aún no tiene exactamente un valor seleccionado. Hacer clic en un valor lo selecciona (el gráfico baja
     al siguiente nivel y la selección aparece en la barra de filtros); la ruta de navegación quita las selecciones de los
     niveles inferiores para subir. Sin estado propio: borrar la selección en la barra de filtros también sube. */
  const hierarchyOf = (item) => {
    const m = item && item.source === "master" ? st.masters.find((x) => x.id === item.masterId) : null;
    return isHierarchy(m) ? m : null;
  };

  /** Posición actual en la jerarquía: nº de niveles ya fijados por la selección (0 = primer nivel; tope = último nivel). */
  function drillDepth(m) {
    const lv = m.resolved.levels || [];
    let d = 0;
    while (d < lv.length - 1 && (st.selections[lv[d].field] || []).length === 1) d++;
    return d;
  }

  const levelItem = (d, m, l, extra = {}) => ({
    ...d, source: "field", masterId: undefined, table: l.table, field: l.field, calc: l.expr || undefined, label: undefined,
    fmt: d.fmt && d.fmt !== "auto" ? d.fmt : (m.format || d.fmt), ...extra,
  });

  /**
   * Props con cada dimensión jerárquica sustituida por el campo de su nivel actual (así todos los gráficos, tablas y
   * extensiones funcionan sin saber de jerarquías). En un panel de filtrado se muestran todos los niveles.
   * Devuelve las mismas props si no hay ninguna jerárquica.
   */
  function drillProps(props, def) {
    if (!props?.dims?.some(hierarchyOf)) return props;
    const dims = [];
    for (const d of props.dims) {
      const m = hierarchyOf(d);
      if (!m) { dims.push(d); continue; }
      const lv = m.resolved.levels || [];
      if (def?.render === "filterpane") lv.forEach((l, i) => dims.push(levelItem(d, m, l, { id: `${d.id}~${i}` })));
      else dims.push(levelItem(d, m, lv[drillDepth(m)], { drill: { masterId: m.id, depth: drillDepth(m) } }));
    }
    return { ...props, dims };
  }

  /** Ruta de navegación de un objeto con dimensiones jerárquicas: «Geografía › Colombia › Antioquia › Ciudad». */
  function drillCrumbs(o, def) {
    if (!def || def.render === "filterpane" || def.noData) return "";
    const bars = [];
    for (const d of o.props?.dims || []) {
      const m = hierarchyOf(d);
      if (!m) continue;
      const lv = m.resolved.levels || [];
      const depth = drillDepth(m);
      const steps = [`<button type="button" class="ho-drill-step root" data-drill-m="${esc(m.id)}" data-drill-keep="0" title="Volver al primer nivel (${esc(displayOf(lv[0].field))})"><span class="ho-hier-ico">${HIERARCHY_ICON}</span>${esc(m.name)}</button>`];
      for (let i = 0; i < depth; i++) {
        const v = (st.selections[lv[i].field] || [])[0];
        steps.push(`<button type="button" class="ho-drill-step" data-drill-m="${esc(m.id)}" data-drill-keep="${i + 1}" title="${esc(displayOf(lv[i].field))}: volver a este nivel">${esc(String(v))}</button>`);
      }
      steps.push(`<span class="ho-drill-step current" title="Nivel actual">${esc(displayOf(lv[depth].field))}</span>`);
      bars.push(`<nav class="ho-drill" aria-label="Ruta de navegación de ${esc(m.name)}">${steps.join('<span class="ho-drill-sep">›</span>')}</nav>`);
    }
    return bars.join("");
  }

  /** Sube en la jerarquía: quita las selecciones de los niveles a partir de `keep` (0 = vuelve al primero). */
  function drillUp(masterId, keep) {
    const m = st.masters.find((x) => x.id === masterId);
    if (!m) return;
    const next = clone(st.selections);
    (m.resolved.levels || []).slice(keep).forEach((l) => { delete next[l.field]; });
    setSelections(next);
  }

  /** Evalúa un texto «=expresión» (título, subtítulo, nota) con el motor y las selecciones actuales; si falla muestra el texto original. */
  async function evalText(raw, { strict = false } = {}) {
    try {
      // Expresión de texto como en Qlik: 'Ventas ' & Num(Sum(x), '#.##0') (ver text-expr.js).
      return await evalTextExpr(raw.replace(/^\s*=/, "").trim(), { num: evalNumber, cond: evalCondition });
    } catch (e) { if (strict) throw e; return raw; }
  }

  /** Valor numérico de una medida («Sum(Ventas)») o de un número literal. */
  async function evalNumber(txt) {
    const t = txt.trim();
    if (t !== "" && Number.isFinite(Number(t))) return Number(t);
    const r = await api.parseExpression(ctx.appId, "measure", t);
    return (await api.query(ctx.appId, { measures: [measureSpec(r)], selections: st.selections })).value;
  }

  /** Condición de cálculo «<expr> <op> <expr>» (op: >=, <=, <>, !=, =, >, <). Devuelve true/false o null si no se pudo evaluar (el objeto se muestra). */
  async function evalCondition(cond) {
    const m = String(cond).replace(/^\s*=/, "").match(/^(.+?)(>=|<=|<>|!=|=|>|<)(.+)$/);
    try {
      if (!m) return Number(await evalNumber(String(cond).replace(/^\s*=/, ""))) !== 0;
      const [a, b] = await Promise.all([evalNumber(m[1]), evalNumber(m[3])]);
      switch (m[2]) {
        case ">": return a > b; case "<": return a < b; case ">=": return a >= b; case "<=": return a <= b;
        case "=": return a === b; default: return a !== b;
      }
    } catch { return null; }
  }

  /* ---------------- Consulta directa: detalle de las consultas de cada objeto ---------------- */
  const dqAcc = new Map(); // objId -> {n, hit, ms, bytes, warn:Set}

  /** Copia de la API cuyas consultas anotan en el objeto el detalle de consulta directa (caché, tiempo, avisos). */
  function trackedApi(id, token) {
    const note = (res) => { if (res && res.direct && tokens.get(id) === token) noteDirect(id, res.direct); return res; };
    return { ...api, query: async (...a) => note(await api.query(...a)), getFieldValues: async (...a) => note(await api.getFieldValues(...a)) };
  }

  function noteDirect(id, d) {
    const a = dqAcc.get(id) || { n: 0, hit: 0, ms: 0, bytes: 0, warn: new Set() };
    a.n++;
    if (d.cache !== "miss") a.hit++; else a.bytes += d.bytes_scanned || 0;
    a.ms = Math.max(a.ms, d.ms || 0);
    (d.warnings || []).forEach((w) => a.warn.add(w));
    if (d.partition_warning) a.warn.add(d.partition_warning);
    dqAcc.set(id, a);
    const b = elFor(id)?.querySelector(".ho-obj-dq");
    if (!b) return;
    b.classList.remove("busy", "err");
    b.classList.toggle("warn", a.warn.size > 0);
    b.textContent = "Consulta directa · Athena" + (a.hit === a.n ? " · caché" : "");
    const mb = (a.bytes / 1048576).toLocaleString("es-CO", { maximumFractionDigits: 1 });
    b.title = [`Consulta directa a ${d.engine || "Athena"}: ${a.n} consulta(s), ${a.hit} desde la caché.`,
      `Tiempo: ${a.ms.toLocaleString("es-CO")} ms · Escaneado: ${mb} MB${d.reused ? " · resultado reutilizado por Athena" : ""}.`, ...a.warn].join("\n");
  }

  /** Aviso del panel de propiedades para un objeto sobre una tabla en consulta directa (coste y falta de filtro por partición). */
  function directNoteHtml(obj) {
    const p = obj.props || {};
    if (!st.directTables?.size) return "";
    const uses = [...(p.dims || []), ...(p.measures || [])].some((it) => { const rr = resolveItem(it); return rr && st.directTables.has(rr.table); });
    if (!uses) return "";
    const warns = [...(dqAcc.get(obj.id)?.warn || [])];
    return `<div class="ho-dq-note${warns.length ? " warn" : ""}"><strong>Consulta directa · Athena.</strong> Este objeto consulta Athena cada vez que cambian las selecciones; Athena cobra por los bytes que escanea y los resultados se guardan en caché unos minutos.${warns.map((w) => `<div class="ho-dq-warn">⚠ ${esc(w)}</div>`).join("")}</div>`;
  }

  function markDirectError(id, msg) {
    const b = elFor(id)?.querySelector(".ho-obj-dq");
    if (!b) return;
    b.classList.remove("busy", "warn");
    b.classList.add("err");
    b.textContent = "Consulta directa · Athena · error";
    b.title = msg;
  }

  async function renderContent(o) {
    // Pantalla completa abierta en Diseñar: lo que se cambia en Propiedades se ve también en la vista ampliada.
    if (fullId && o.id === fullId && els.has(`${fullId}__full`)) renderContent({ ...o, id: `${fullId}__full` });
    const el = elFor(o.id);
    if (!el) return;
    const inner = el.querySelector(".ho-obj-inner");
    const def = getType(o.type);
    const p = withFormats(drillProps(o.props, def));
    const token = (tokens.get(o.id) || 0) + 1;
    tokens.set(o.id, token);
    destroyContent(o.id);
    dqAcc.delete(o.id);
    const api = trackedApi(o.id, token); // en esta función, las consultas anotan su detalle de consulta directa

    const titleOn = p.showTitles !== false && (p.title || p.subtitle);
    const dynAttr = (t) => (String(t || "").trim().startsWith("=") ? ` data-dyn="${esc(String(t).trim())}"` : "");
    const footText = [p.showTitles !== false && p.footnote ? `<span${dynAttr(p.footnote)}>${esc(p.footnote)}</span>` : "", p.disclaimerOn && p.disclaimer ? `<span class="ho-obj-disc">${esc(p.disclaimer)}</span>` : ""].filter(Boolean).join(" ");
    // Menú activable: cuando está desactivado, no se muestran las herramientas
    // (expandir / ⋯) al pasar el cursor (coherente con Qlik).
    el.classList.toggle("no-hover-menu", p.hoverMenu === false);
    // Estilos del objeto (Aspecto → Estilos): fuente, fondo, título, subtítulo y nota.
    const lk = p.look || {};
    const css = (pairs) => pairs.filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => `${k}:${esc(String(v))}`).join(";");
    inner.style.fontFamily = lk.fontFamily && lk.fontFamily !== "auto" ? lk.fontFamily : "";
    // «Tamaño de letra» / «Espaciado y relleno» de los objetos HTML (tabla, embudo, cascada…): variables CSS en hoja.css.
    // En los de Chart.js los aplica renderChart.
    const htmlBody = def && !def.noData && def.render !== "chartjs";
    inner.dataset.fs = htmlBody && (lk.fontSize === "small" || lk.fontSize === "large") ? lk.fontSize : "";
    inner.dataset.pad = htmlBody && (lk.padding === "compact" || lk.padding === "spacious") ? lk.padding : "";
    // «Color» en cascada, histograma, caja, sankey y mapa: sus barras usan var(--ds-accent).
    if (htmlBody && lk.color) inner.style.setProperty("--ds-accent", lk.color); else inner.style.removeProperty("--ds-accent");
    inner.style.background = lk.bgColor || "";
    const titleCss = css([["font-size", lk.titleSize && `${lk.titleSize}px`], ["color", lk.titleColor], ["font-weight", lk.titleWeight], ["font-style", lk.titleItalic ? "italic" : ""], ["text-align", lk.titleAlign]]);
    const subCss = css([["font-size", lk.subtitleSize && `${lk.subtitleSize}px`], ["color", lk.subtitleColor], ["text-align", lk.titleAlign]]);
    inner.innerHTML = `
      ${titleOn ? `<div class="ho-obj-head">${p.title ? `<div class="ho-obj-title" style="${titleCss}"${dynAttr(p.title)}>${esc(p.title)}</div>` : ""}${p.subtitle ? `<div class="ho-obj-sub" style="${subCss}"${dynAttr(p.subtitle)}>${esc(p.subtitle)}</div>` : ""}</div>` : ""}
      ${!titleOn && st.edit && def && !def.noData && o.type !== "filterpane" ? `<div class="ho-obj-addtitle">⊕ Haz clic para añadir un título</div>` : ""}
      ${drillCrumbs(o, def)}
      <div class="ho-obj-body"></div>
      ${footText ? `<div class="ho-obj-foot" style="${subCss}">${footText}</div>` : ""}`;
    // Título, subtítulo y nota que empiezan por «=» son expresiones: se evalúan con el motor.
    inner.querySelectorAll("[data-dyn]").forEach((node) => {
      const raw = node.dataset.dyn;
      if (st.edit) node.title = `Expresión: ${raw}`;
      evalText(raw).then((txt) => { if (tokens.get(o.id) === token) node.textContent = txt; });
    });
    inner.querySelectorAll("[data-drill-m]").forEach((b) => {
      b.disabled = st.edit;
      b.addEventListener("click", (e) => { e.stopPropagation(); if (!st.edit) drillUp(b.dataset.drillM, Number(b.dataset.drillKeep)); });
    });
    const body = inner.querySelector(".ho-obj-body");
    const addTitle = inner.querySelector(".ho-obj-addtitle");
    if (addTitle) addTitle.addEventListener("click", (e) => {
      e.stopPropagation();
      select(o.id);
      st.accordion = "aspecto";
      st.sub.general = true;
      renderProps();
      setTimeout(() => mount.querySelector("#pTitle")?.focus(), 0);
    });

    if (!def || !def.available) {
      body.innerHTML = `<div class="ho-obj-msg">Tipo de objeto no disponible.</div>`;
      return;
    }

    // Objetos sin datos (cuadro de mando) se dibujan directo.
    const r = def.render;
    if (DASH_TYPES.has(o.type) && o.type !== "text") {
      await renderDash(body, o, def, p, dashHost, { stale: () => tokens.get(o.id) !== token });
      return;
    }
    if (r === "text") {
      renderText(body, p);
      if (st.edit) {
        body.title = "Doble clic para escribir el texto";
        body.addEventListener("dblclick", (e) => { e.stopPropagation(); startInlineText(o, body, p); });
      }
      return;
    }
    if (r === "note") { renderNote(body, p, def); return; }
    if (r === "button") { renderButton(body, p); return; }
    if (r === "divider") { renderDivider(body); return; }
    if (r === "container") { renderContainerObj(body, o); return; }
    if (r === "image") { renderImage(body, p); return; }
    if (r === "video") { renderVideo(body, p); return; }
    if (r === "navmenu") {
      renderNavMenu(body, st.sheets, st.edit ? null : (id) => { const s = st.sheets.find((x) => x.id === id); if (s) openSheet(s); }, st.sheet?.id);
      return;
    }
    if (r === "ml") {
      const ref = p.ml;
      if (!ref?.runId) {
        body.innerHTML = `<div class="mlv-empty"><span class="mlv-empty-ico">${typeIcon(def.icon)}</span><strong>${esc(def.label)}</strong>
          <span>${st.edit ? "Elige el experimento y la ejecución en Propiedades › Datos." : "Este gráfico no tiene una ejecución de ML asignada."}</span></div>`;
        return;
      }
      body.innerHTML = `<div class="ho-obj-loading">Cargando el resultado del modelo…</div>`;
      try {
        const res = await mlRun(ref.experimentId, ref.runId);
        if (tokens.get(o.id) !== token) return;
        cleanups.set(o.id, renderMlView(body, o.type, res, { look: p.look }));
      } catch (e) {
        if (tokens.get(o.id) !== token) return;
        body.innerHTML = `<div class="ho-obj-msg">No se pudo cargar la ejecución de ML: ${esc(e.message)}</div>`;
      }
      return;
    }

    if (!isComplete(def, p)) { renderEmptyState(body, o, def); return; }
    // Gráfica personalizada (extensión de Qlik Sense): el runtime arma el hipercubo y llama a su paint().
    if (r === "extension") {
      body.innerHTML = `<div class="ho-obj-loading">Cargando la gráfica personalizada…</div>`;
      // Formato numérico efectivo (el del elemento o el de la maestra, ya resuelto en `p`), alineado con dims/measures.
      const dPairs = p.dims.map((d) => [resolveItem(d), d.fmt]).filter(([r]) => r);
      const mPairs = p.measures.map((m) => [resolveItem(m), m.fmt]).filter(([r]) => r);
      const destroy = await renderExtension(body, def, {
        appId: ctx.appId, objId: o.id, props: p,
        dims: dPairs.map((x) => x[0]), measures: mPairs.map((x) => x[0]),
        dimFmts: dPairs.map((x) => x[1]), measureFmts: mPairs.map((x) => x[1]),
        measureSpec, selections: mergeSelections(st.selections, p.filters), interactive: !st.edit,
        onSelect: (field, value) => toggleSelection(field, value), isStale: () => tokens.get(o.id) !== token,
      });
      if (destroy) cleanups.set(o.id, destroy);
      return;
    }
    // Objeto sobre una tabla en consulta directa: indicador discreto y estado de carga mientras Athena responde.
    const usesDirect = !!st.directTables?.size && [...(p.dims || []), ...(p.measures || [])].some((it) => { const rr = resolveItem(it); return rr && st.directTables.has(rr.table); });
    if (usesDirect) inner.insertAdjacentHTML("beforeend", `<span class="ho-obj-dq busy" title="Consultando Athena…">Consulta directa · Athena</span>`);
    body.innerHTML = `<div class="ho-obj-loading${usesDirect ? " dq" : ""}">${usesDirect ? "Consultando Athena…" : "Calculando…"}</div>`;

    try {
      // Módulos adicionales → Condición de cálculo: si no se cumple, se muestra el mensaje en vez de los datos.
      if (p.addons?.calcCond && r !== "filterpane") {
        const ok = await evalCondition(p.addons.calcCond);
        if (tokens.get(o.id) !== token) return;
        if (ok === false) {
          body.innerHTML = `<div class="ho-obj-msg">${esc(p.addons.calcMsg || "Condición de cálculo no cumplida")}</div>`;
          return;
        }
      }
      // Panel de filtrado: valores con estado asociativo.
      if (r === "filterpane") {
        const lists = await Promise.all(p.dims.map(async (d) => {
          const rr = resolveItem(d);
          if (!rr) return { label: itemLabel(d), field: "", values: [], error: "Dimensión no disponible." };
          try {
            const res = await api.getFieldValues(ctx.appId, rr.field, st.selections);
            return { label: rr.label || rr.field, field: rr.field, values: res.values, truncated: !!res.direct?.truncated };
          } catch (e) { return { label: rr.label || rr.field, field: rr.field, values: [], error: e.message }; }
        }));
        if (tokens.get(o.id) !== token) return;
        const fpDestroy = renderFilterPane(body, lists, {
          interactive: !st.edit, onToggle: toggleSelection,
          // Consulta directa con más valores que el tope: la búsqueda del panel consulta el origen.
          onSearch: async (l, q) => (await api.getFieldValues(ctx.appId, l.field, st.selections, 1000, q)).values,
        });
        if (fpDestroy) cleanups.set(o.id, fpDestroy);
        return;
      }

      const dimFields = p.dims.map(resolveItem).filter(Boolean);
      const sel = mergeSelections(st.selections, p.filters);

      // --- KPI / Gauge: escalar(es) ---
      if (r === "kpi") {
        const vals = await Promise.all(p.measures.map((m) => {
          const rr = resolveItem(m);
          return api.query(ctx.appId, { measures: [measureSpec(rr, { label: rr.label })], selections: sel }).then((x) => x.value);
        }));
        if (tokens.get(o.id) !== token) return;
        renderKpi(body, p, { value: vals[0], compare: vals[1], label: itemLabel(p.measures[0]) });
        return;
      }
      if (r === "gauge") {
        const rr = resolveItem(p.measures[0]);
        const res = await api.query(ctx.appId, { measures: [measureSpec(rr)], selections: sel });
        if (tokens.get(o.id) !== token) return;
        renderGauge(body, p, res.value);
        return;
      }

      // --- Histograma: valores crudos de la medida (agg none vía conteo de filas) ---
      if (r === "histogram") {
        const rr = resolveItem(p.measures[0]);
        const res = await api.query(ctx.appId, {
          dimension: { table: rr.table, field: rr.field },
          measures: [{ table: rr.table, field: rr.field, agg: "count" }], selections: sel,
        });
        if (tokens.get(o.id) !== token) return;
        // labels son los valores distintos; expandimos por su conteo para el histograma.
        const raw = [];
        // Un valor vacío o no numérico no es 0: se descarta (antes los vacíos inflaban el primer intervalo).
        (res.labels || []).forEach((lab, i) => {
          if (lab == null || String(lab).trim() === "" || !Number.isFinite(Number(String(lab).replace(",", "")))) return;
          const n = res.values[i] || 0; for (let k = 0; k < n; k++) raw.push(Number(String(lab).replace(",", "")));
        });
        renderHistogram(body, raw);
        return;
      }

      // --- Mekko: columnas de ancho variable (dim 1) apiladas al 100 % por la dim 2 ---
      if (r === "mekko") {
        const meas = resolveItem(p.measures[0]);
        const wMeas = p.measures[1] ? resolveItem(p.measures[1]) : null;
        const dim0 = { table: dimFields[0].table, field: dimFields[0].field };
        const segNames = []; const byCol = new Map();
        const colOrder = [];
        const take = (res, seg) => (res.labels || []).forEach((lab, i) => {
          const key = String(lab);
          if (!byCol.has(key)) { byCol.set(key, { label: key, key, width: 0, segs: [] }); colOrder.push(key); }
          byCol.get(key).segs.push({ name: seg, v: Number(res.values[i]) || 0 });
        });
        if (dimFields[1]) {
          const segVals = (await api.getFieldValues(ctx.appId, dimFields[1].field, sel)).values.map((v) => v.value).slice(0, 12);
          for (const sv of segVals) {
            const res = await api.query(ctx.appId, { dimension: dim0, measures: [measureSpec(meas)], selections: { ...sel, [dimFields[1].field]: [sv] } });
            segNames.push(String(sv));
            take(res, String(sv));
          }
        } else {
          const res = await api.query(ctx.appId, { dimension: dim0, measures: [measureSpec(meas)], selections: sel });
          segNames.push(itemLabel(p.measures[0]));
          take(res, itemLabel(p.measures[0]));
        }
        let widthOf = null;
        if (wMeas) {
          const wr = await api.query(ctx.appId, { dimension: dim0, measures: [measureSpec(wMeas)], selections: sel });
          widthOf = new Map((wr.labels || []).map((l, i) => [String(l), Number(wr.values[i]) || 0]));
        }
        if (tokens.get(o.id) !== token) return;
        let cols = colOrder.map((k) => byCol.get(k));
        cols.forEach((c) => { c.width = widthOf ? (widthOf.get(c.key) ?? 0) : c.segs.reduce((a, s) => a + Math.max(0, s.v), 0); });
        // Orden y límite del objeto (por defecto, la columna más ancha primero, como en Qlik).
        const by = p.sort?.by;
        if (by === "dim") cols.sort((a, b) => (p.sort.dir === "desc" ? -1 : 1) * a.label.localeCompare(b.label, "es", { numeric: true }));
        else cols.sort((a, b) => (by === "measure" && p.sort.dir === "asc" ? -1 : 1) * (b.width - a.width));
        // Limitación de la dimensión (Top / Bottom N o mayor / menor que), sobre el ancho de cada columna.
        {
          const keep = limitIdx(cols.map((_, k) => k), [{ values: cols.map((c) => c.width) }], p);
          cols = keep.map((k) => cols[k]);
        }
        const destroy = renderMekko(body, p, { cols, segNames }, {
          onSelect: !st.edit ? (v) => toggleSelection(dimFields[0].field, v) : null,
          selectedValues: st.selections[dimFields[0].field] || [],
        });
        if (destroy) cleanups.set(o.id, destroy);
        return;
      }

      // --- Tabla dinámica: dimensiones anidadas en filas y columnas, varias medidas, subtotales y totales ---
      if (r === "pivot") {
        const pd = p.dims.map((d, i) => ({ item: d, rr: resolveItem(d), place: pivotPlace(d, i) })).filter((x) => x.rr);
        const pm = p.measures.map((m) => ({ item: m, rr: resolveItem(m) })).filter((x) => x.rr);
        if (!pd.length || !pm.length) { renderEmptyState(body, o, def); return; }
        const rowD = pd.filter((x) => x.place === "row"), colD = pd.filter((x) => x.place === "col");
        const nR = rowD.length, nC = colD.length, M = pm.length;
        const specs = pm.map((x) => measureSpec(x.rr));
        // Suma y Recuento: los subtotales y totales son la suma de las celdas. El resto (Promedio, Mín., Máx., medidas
        // compuestas) se consulta sin la dimensión que se totaliza: nunca se suman celdas.
        const additive = pm.map((x) => ["sum", "count"].includes(x.rr.agg || "sum") && !x.rr.formula);
        const totalsOn = p.look?.totals !== false;
        // Una consulta agrupada por `dims` con las medidas `idx`. Las medidas de tablas distintas van en consultas
        // separadas (el motor agrupa por todas las dimensiones a la vez solo si las medidas son de la misma tabla).
        const runAll = async (dims, idx) => {
          const byTable = new Map();
          idx.forEach((k) => { const t = specs[k].table; if (!byTable.has(t)) byTable.set(t, []); byTable.get(t).push(k); });
          const merged = new Map(); let warning = "";
          await Promise.all([...byTable.values()].map(async (ks) => {
            const ms = ks.map((k) => specs[k]);
            const q = { measures: ms, selections: sel };
            if (dims.length) q.dimension = dimRef(dims[0]);
            if (dims.length >= 2) q.dimensions = dims.map(dimRef);
            const res = await api.query(ctx.appId, q);
            if (res.warning?.message) warning = res.warning.message;
            const ser = res.series?.length ? res.series.map((s) => s.values || []) : [res.values || []];
            const put = (keys, i) => {
              const id = keys.join("\u0001");
              let row = merged.get(id);
              if (!row) { row = { keys, vals: new Array(M).fill(null) }; merged.set(id, row); }
              ks.forEach((k, j) => { row.vals[k] = ser[j]?.[i] ?? null; });
            };
            if (!dims.length) put([], 0);
            else if (dims.length === 1) (res.labels || []).forEach((l, i) => put([String(l ?? "")], i));
            else { const dl = res.dimension_labels || []; (dl[0] || []).forEach((_, i) => put(dl.map((c) => String(c[i] ?? "")), i)); }
          }));
          return { rows: [...merged.values()], warning };
        };
        const all = specs.map((_, k) => k), na = all.filter((k) => !additive[k]);
        const jobs = [{ n: nR, leaf: true, idx: all }];
        if (na.length) for (let n = 0; n <= nR; n++) for (const leaf of nC ? [true, false] : [false]) {
          if (n === nR && (leaf || !nC)) continue;                       // es la consulta hoja
          if (!totalsOn && (n === 0 || (nC && !leaf))) continue;          // sin totales no hacen falta
          jobs.push({ n, leaf, idx: na });
        }
        const res = await Promise.all(jobs.map((j) => runAll([...rowD.slice(0, j.n), ...(j.leaf ? colD : [])].map((x) => x.rr), j.idx)));
        if (tokens.get(o.id) !== token) return;
        const model = assemblePivot({ nR, nC, M, additive, jobs: jobs.map((j, q) => ({ ...j, rows: res[q].rows })) });
        if (!pivotUi.has(o.id)) pivotUi.set(o.id, { mode: "open", ex: new Set() });
        const dimOpt = (x) => ({ label: itemLabel(x.item), fmt: x.item.fmt, field: x.rr.field, sort: x.item.sort, selected: st.selections[x.rr.field] || [] });
        const pvDestroy = renderPivot(body, model, {
          rowDims: rowD.map(dimOpt), colDims: colD.map(dimOpt),
          measures: pm.map((x) => ({ label: itemLabel(x.item), fmt: x.item.fmt })),
          totals: totalsOn, state: pivotUi.get(o.id), note: res[0].warning,
          onSelect: !st.edit ? (f, v) => toggleSelection(f, v) : null,
        });
        if (pvDestroy) cleanups.set(o.id, pvDestroy);
        return;
      }

      // --- Dos dimensiones: heatmap / gridchart ---
      if (r === "heatmap" && dimFields.length >= 2) {
        const meas = resolveItem(p.measures[0]);
        const grid = {}; const xs = new Set(); const ys = new Set(); let max = 0;
        // UNA consulta con dos dimensiones: labels = 1.ª (filas), labels2 = 2.ª (columnas), matrix[0][i][j] = medida.
        const res = await api.query(ctx.appId, {
          dimension: dimRef(dimFields[0]), dimension2: dimRef(dimFields[1]),
          measures: [measureSpec(meas)], selections: sel,
        });
        if (tokens.get(o.id) !== token) return;
        const mx = res.matrix?.[0] || [];
        (res.labels || []).forEach((xl, i) => (res.labels2 || []).slice(0, 40).forEach((yv, j) => {
          const val = mx[i]?.[j];
          if (val == null) return;
          xs.add(String(xl)); ys.add(String(yv)); grid[`${yv}|${xl}`] = val; if (val > max) max = val;
        }));
        // Orden alfabético (y numérico/fechas) de filas y columnas, como en Qlik; no el orden de carga.
        const cmpL = (a, b) => a.localeCompare(b, "es", { numeric: true });
        const xsS = [...xs].sort(cmpL), ysS = [...ys].sort(cmpL);
        const fx = dimFields[0].field, fy = dimFields[1].field;
        const pick = (f) => (!st.edit ? (v) => toggleSelection(f, v) : null);
        renderHeatmap(body, { xs: xsS, ys: ysS, grid, max, color: p.look?.color },
          { onSelectX: pick(fx), onSelectY: pick(fy), selectedX: st.selections[fx] || [], selectedY: st.selections[fy] || [] });
        return;
      }

      // --- Orgchart / red: dos dimensiones como pares (nodo, padre) ---
      if (r === "orgchart") {
        // UNA consulta nodo × padre: el padre de cada nodo es su primer valor con filas.
        const res = await api.query(ctx.appId, {
          dimension: dimRef(dimFields[0]), dimension2: dimRef(dimFields[1]),
          measures: [{ table: dimFields[0].table, field: dimFields[0].field, agg: "count" }], selections: sel,
        });
        if (tokens.get(o.id) !== token) return;
        const f0 = dimFields[0].field, f1 = dimFields[1].field;
        const pick = (f) => (!st.edit ? (v) => toggleSelection(f, v) : null);
        if (o.type === "network") {
          // Red: una arista por cada par (origen, destino) con datos; no un árbol de un solo padre por nodo.
          const edges = [];
          (res.labels || []).forEach((a, i) => (res.labels2 || []).forEach((b, j) => {
            const v = res.matrix?.[0]?.[i]?.[j];
            if (v) edges.push({ from: String(a), to: String(b), value: v });
          }));
          const nd = renderNetwork(body, edges, {
            onSelectFrom: pick(f0), onSelectTo: pick(f1),
            selectedFrom: st.selections[f0] || [], selectedTo: st.selections[f1] || [],
          });
          if (nd) cleanups.set(o.id, nd);
          return;
        }
        const pairs = (res.labels || []).map((nodeVal, i) => {
          const j = (res.matrix?.[0]?.[i] || []).findIndex((v) => v != null);
          return [String(nodeVal), j >= 0 ? String(res.labels2[j]) : ""];
        });
        renderOrg(body, pairs, {
          onSelect: pick(f0), selectedValues: st.selections[f0] || [],
          onSelectParent: pick(f1), selectedParents: st.selections[f1] || [],
        });
        return;
      }

      // --- Sankey: 2 dims + medida (origen, destino, flujo) ---
      if (r === "sankey") {
        const meas = resolveItem(p.measures[0]);
        const flows = [];
        // UNA consulta origen × destino: matrix[0][i][j] es el flujo de labels[i] a labels2[j].
        const res = await api.query(ctx.appId, {
          dimension: dimRef(dimFields[0]), dimension2: dimRef(dimFields[1]),
          measures: [measureSpec(meas)], selections: sel,
        });
        if (tokens.get(o.id) !== token) return;
        (res.labels || []).slice(0, 30).forEach((og, i) => (res.labels2 || []).forEach((dst, j) => {
          const v = res.matrix?.[0]?.[i]?.[j];
          if (v) flows.push({ from: String(og), to: String(dst), value: v });
        }));
        flows.sort((a, b) => b.value - a.value);
        const sf0 = dimFields[0].field, sf1 = dimFields[1].field;
        const skDestroy = renderSankey(body, flows.slice(0, 60), {
          onSelectFrom: !st.edit ? (v) => toggleSelection(sf0, v) : null,
          onSelectTo: !st.edit ? (v) => toggleSelection(sf1, v) : null,
          selectedFrom: st.selections[sf0] || [], selectedTo: st.selections[sf1] || [],
        });
        if (skDestroy) cleanups.set(o.id, skDestroy);
        return;
      }

      // --- Boxplot: resumen estadístico por grupo (min/q1/med/q3/max) ---
      if (r === "box") {
        const meas = resolveItem(p.measures[0]);
        // Estadística real en el servidor (UNA consulta): la medida se evalúa por cada valor del campo de detalle
        // (2.ª dimensión, opcional) o por fila si no hay detalle.
        const res = await api.queryDistribution(ctx.appId, {
          dimension: dimRef(dimFields[0]), detail: dimFields[1] ? dimRef(dimFields[1]) : undefined,
          measures: [measureSpec(meas)], selections: sel, chart_type: "box",
        });
        if (tokens.get(o.id) !== token) return;
        const items = (res.groups || []).slice(0, 20).map((g) => ({
          label: String(g.label), count: g.count, min: g.min, q1: g.q1, med: g.median, q3: g.q3, max: g.max,
          mean: g.mean, wl: g.whiskerLow, wh: g.whiskerHigh, outliers: g.outliers || [],
        }));
        // Eje según los datos (con un margen), no forzado a 0: si no, las cajas quedan aplastadas arriba.
        const mn = items.length ? Math.min(...items.map((b) => b.min)) : 0;
        const mxv = items.length ? Math.max(...items.map((b) => b.max)) : 1;
        const padv = (mxv - mn) * 0.06 || Math.abs(mxv) * 0.1 || 1;
        const lo = mn >= 0 && mn - padv < 0 ? 0 : mn - padv, hi = mxv + padv;
        const bf = dimFields[0].field;
        renderBoxplot(body, { items, lo, hi, fmt: p.measures[0]?.fmt },
          { onSelect: !st.edit ? (v) => toggleSelection(bf, v) : null, selectedValues: st.selections[bf] || [] });
        return;
      }

      // --- Distribución: un punto por valor del campo de detalle (o por fila) dentro de cada grupo ---
      if (r === "distribution") {
        const meas = resolveItem(p.measures[0]);
        const res = await api.queryDistribution(ctx.appId, {
          dimension: dimRef(dimFields[0]), detail: dimFields[1] ? dimRef(dimFields[1]) : undefined,
          measures: [measureSpec(meas)], selections: sel, chart_type: "distribution",
        });
        if (tokens.get(o.id) !== token) return;
        const groups = (res.groups || []).slice(0, 30).map((g) => ({
          label: String(g.label), count: g.count, min: g.min, med: g.median, max: g.max, points: g.points || [],
        }));
        const df = dimFields[0].field;
        const dnDestroy = renderDistribution(body, { groups, color: p.look?.color, fmt: p.measures[0]?.fmt, basis: res.basis },
          { onSelect: !st.edit ? (v) => toggleSelection(df, v) : null, selectedValues: st.selections[df] || [] });
        if (dnDestroy) cleanups.set(o.id, dnDestroy);
        return;
      }

      // --- El resto parte de una consulta dim + medidas estándar ---
      const spec = buildQuery(def, p, resolveItem, st.selections);
      if (!spec) { renderEmptyState(body, o, def); return; }
      // Tabla: la fila de totales (una consulta sin dimensión: values[i] = medida i) se pide EN PARALELO con la principal.
      const totalsP = r === "table" && p.look.totals !== false && spec.measures.length && dimFields.length
        ? api.query(ctx.appId, { measures: spec.measures, selections: spec.selections })
          .then((x) => spec.measures.map((_, i) => x.values?.[i] ?? null)).catch(() => null)
        : null;
      const result = await api.query(ctx.appId, spec);
      if (tokens.get(o.id) !== token) return;

      // Campos de tablas sin relación: en vez de un gráfico vacío (o una tabla con solo el total), se explica por qué.
      if (result.warning?.code === "unrelated_tables") {
        const tbs = (result.warning.tables || []).map((t) => `«${esc(t)}»`).join(" y ");
        body.innerHTML = `<div class="ho-obj-msg ho-unrel"><strong>Las tablas ${tbs} no están relacionadas.</strong>
          <span>Este objeto usa campos de las dos. Relaciónalas por su campo común en Modelado de datos.</span>
          <a class="q-btn sm" href="#modelo">Ir a Modelado de datos</a></div>`;
        return;
      }

      const dimField = spec.dimension?.field;
      const onSelect = !st.edit && dimField ? (v) => toggleSelection(dimField, v) : null;
      const selectedValues = dimField ? st.selections[dimField] || [] : [];

      if (r === "table") {
        const totals = totalsP ? await totalsP : null;
        if (tokens.get(o.id) !== token) return;
        const chainFields = r === "table" ? dimFields.map((d) => d.field) : [];
        const chained = chainFields.length >= 1 && !!result.dimension_labels;
        renderTable(body, p, result, totals, {
          onSelect: chained ? null : onSelect, selectedValues, dimLabel: itemLabel(p.dims[0]), measureLabels: p.measures.map(itemLabel),
          dimLabels: p.dims.map(itemLabel),
          onSelectDim: chained && !st.edit ? (k, v) => toggleSelection(chainFields[k], v) : null,
          selectedByDim: chained ? chainFields.map((f) => st.selections[f] || []) : [],
          note: result.warning?.message || "",
        });
        return;
      }
      if (r === "treemap") { renderTreemap(body, p, result, { onSelect, selectedValues }); return; }
      if (r === "funnel") { renderFunnel(body, p, result, { onSelect, selectedValues }); return; }
      if (r === "waterfall") {
        const wfDestroy = renderWaterfall(body, p, result, { onSelect, selectedValues });
        if (wfDestroy) cleanups.set(o.id, wfDestroy);
        return;
      }
      if (r === "bullet") { renderBullet(body, p, result, { onSelect, selectedValues }); return; }
      if (r === "map") {
        const mapDestroy = renderMap(body, p, result, { onSelect, selectedValues });
        if (mapDestroy) cleanups.set(o.id, mapDestroy);
        return;
      }
      if (r === "wordcloud") { renderWordcloud(body, result, p, { onSelect, selectedValues }); return; }

      // chartjs: barras, línea, área, tarta, dona, combinado, dispersión, radar, mekko
      const destroy = renderChart(body, def, p, result, { onSelect, selectedValues });
      if (destroy) cleanups.set(o.id, destroy);
    } catch (e) {
      if (tokens.get(o.id) !== token) return;
      body.innerHTML = `<div class="ho-obj-msg err">${esc(e.message)}</div>`;
      if (usesDirect) markDirectError(o.id, e.message);
    }
  }

  function renderEmptyState(body, o, def) {
    const p = o.props;
    const block = (kind, title) => {
      const r = def.roles[kind];
      if (!r || r.max === 0) return "";
      const have = p[kind === "dims" ? "dims" : "measures"].length;
      // Tabla simple: sin datos se pide una dimensión O una medida (ambas son opcionales por separado).
      const need = def.type === "table" ? 1 : r.min;
      if (have >= need) return "";
      const slots = [];
      for (let i = have; i < need; i++) {
        slots.push(`<div class="ho-empty-role">${esc(roleLabel(def, kind, i))}</div>
          ${st.edit ? `<button class="ho-empty-add" data-add="${kind}">Añadir</button>` : ""}`);
      }
      return `<div class="ho-empty-block"><div class="ho-empty-title">${title}</div>${slots.join("")}</div>`;
    };
    body.innerHTML = `
      <div class="ho-empty">
        <span class="ho-empty-ico">${typeIcon(def.icon)}</span>
        ${block("dims", "Dimensiones")}
        ${block("measures", "Medidas")}
        ${def.type === "table" && st.edit ? `<div class="ho-empty-note">Añade una dimensión o una medida (la medida es opcional).</div>` : ""}
        ${st.edit ? "" : `<div class="ho-empty-note">Datos incompletos</div>`}
      </div>`;
    body.querySelectorAll("[data-add]").forEach((b) => {
      b.addEventListener("pointerdown", (e) => e.stopPropagation());
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        select(o.id);
        openCatalog(b, o.id, b.dataset.add === "dims" ? "dimension" : "measure");
      });
    });
  }

  /* ---------------- Contenedores: hijos, soltar dentro y sacar ---------------- */
  function markSelected() {
    const f = (el, oid) => el.classList.toggle("selected", st.edit && oid === st.selectedId);
    els.forEach(f);
    childEls.forEach(f);
  }

  function disposeChildrenOf(parentId) {
    (childIdsOf.get(parentId) || []).forEach((cid) => { destroyContent(cid); childEls.delete(cid); });
    childIdsOf.delete(parentId);
  }

  /** Funciones que el módulo de contenedores necesita de la hoja (historial, guardado, montar hijos…). */
  function containerHelpers(o) {
    return {
      edit: st.edit, esc, getType, typeIcon,
      mountChild,
      disposeChild: (id) => { destroyContent(id); childEls.delete(id); },
      mutate: (fn, refreshProps = false) => { pushHistory(); fn(); renderContent(o); if (refreshProps) renderProps(); scheduleSave(); },
      save: () => scheduleSave(),
      select: (id) => select(id),
      removeChild: (id) => removeChildById(id),
      extract: (id) => extractChild(id),
    };
  }

  function renderContainerObj(body, o) {
    disposeChildrenOf(o.id);
    renderContainerBody(body, o, containerHelpers(o));
  }

  /** Monta un hijo en `host` con el mismo contenido (renderContent) que un objeto de la hoja. */
  function mountChild(child, host, parent) {
    if (!child.props) child.props = defaultProps(child.type);
    const free = parent.type === "layoutcontainer";
    const el = document.createElement("div");
    el.className = `ho-obj ho-child${free ? " ho-child-free" : ""}`;
    el.dataset.id = child.id;
    el.dataset.parent = parent.id;
    el.innerHTML = `
      <div class="ho-obj-inner"></div>
      <div class="ho-obj-tools">
        <button class="ho-obj-tool" data-tool="expand" title="Pantalla completa">⤢</button>
        ${st.edit ? `<button class="ho-obj-tool" data-tool="out" title="Sacar a la hoja">⤴</button><button class="ho-obj-tool" data-tool="del" title="Quitar del contenedor">✕</button>` : ""}
      </div>
      ${free && st.edit ? ["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((h) => `<span class="ho-handle h-${h}" data-h="${h}"></span>`).join("") : ""}`;
    el.addEventListener("pointerdown", (e) => onChildPointerDown(e, child.id));
    el.querySelector("[data-tool='expand']").addEventListener("click", (e) => { e.stopPropagation(); expandObject(child.id); });
    el.querySelector("[data-tool='out']")?.addEventListener("click", (e) => { e.stopPropagation(); extractChild(child.id); });
    el.querySelector("[data-tool='del']")?.addEventListener("click", (e) => { e.stopPropagation(); removeChildById(child.id); });
    wireFieldDrop(el, child.id);
    host.appendChild(el);
    childEls.set(child.id, el);
    if (!childIdsOf.has(parent.id)) childIdsOf.set(parent.id, new Set());
    childIdsOf.get(parent.id).add(child.id);
    el.classList.toggle("selected", st.edit && st.selectedId === child.id);
    renderContent(child);
    return el;
  }

  /** Añade un hijo nuevo a un contenedor y lo deja seleccionado. */
  function insertChild(parent, child, at) {
    pushHistory();
    const label = getType(child.type)?.label || child.type;
    addChild(parent, child, { at, label });
    st.selectedId = child.id;
    st.accordion = "datos";
    renderContent(parent);
    markSelected();
    renderProps();
    scheduleSave();
    status(`«${label}» añadido dentro de «${getType(parent.type)?.label}».`);
  }

  function removeChildById(id) {
    const hit = findChild(st.sheet.objects, id);
    if (!hit) return;
    pushHistory();
    removeChildFrom(hit.parent, id);
    destroyContent(id);
    childEls.delete(id);
    if (st.selectedId === id) st.selectedId = hit.parent.id;
    renderContent(hit.parent);
    markSelected();
    renderProps();
    scheduleSave();
  }

  /** Mueve un objeto de la hoja al interior de un contenedor. */
  function moveIntoContainer(objId, parentId, at) {
    const obj = st.sheet.objects.find((o) => o.id === objId);
    const parent = st.sheet.objects.find((o) => o.id === parentId);
    if (!obj || !parent || obj === parent || isContainer(obj.type) || !isContainer(parent.type)) return false;
    pushHistory();
    st.sheet.objects = st.sheet.objects.filter((o) => o !== obj);
    destroyContent(objId);
    els.get(objId)?.remove();
    els.delete(objId);
    addChild(parent, { id: obj.id, type: obj.type, props: obj.props }, { at, label: getType(obj.type)?.label });
    st.selectedId = obj.id;
    relayout();
    renderContent(parent);
    markSelected();
    renderProps();
    scheduleSave();
    status(`«${getType(obj.type)?.label}» movido dentro de «${getType(parent.type)?.label}».`);
    return true;
  }

  /** Mueve un hijo de un contenedor a otro. */
  function transferChild(id, toId, at) {
    const hit = findChild(st.sheet.objects, id);
    const to = st.sheet.objects.find((o) => o.id === toId);
    if (!hit || !to || to === hit.parent || !isContainer(to.type)) return false;
    pushHistory();
    const c = removeChildFrom(hit.parent, id);
    destroyContent(id);
    childEls.delete(id);
    delete c.x; delete c.y; delete c.w; delete c.h;
    addChild(to, c, { at, label: getType(c.type)?.label });
    st.selectedId = id;
    renderContent(hit.parent);
    renderContent(to);
    markSelected();
    renderProps();
    scheduleSave();
    return true;
  }

  /** Coloca un objeto nuevo en la rejilla (hueco más cercano, o encogido, o alargando la hoja). */
  function placeNew(want, ignoreId) {
    return findPlacement(st.sheet.objects, want, {
      cols: cols(), maxRows: MAX_ROWS, visibleRows: baseRows(), minW: MIN_W, minH: MIN_H, snap: snap(), ignoreId,
    });
  }
  /** Si la colocación sobrepasa la hoja, activa «Ampliar hoja» (props.extend) para que crezca hacia abajo. */
  function ensureExtend(place) {
    if (place?.extends && !st.sheet.props.extend) st.sheet.props.extend = true;
  }
  const placeNote = (pl) => (pl.mode === "exact" ? "" : pl.mode === "shrunk" ? "Se ajusta al hueco libre" : pl.mode === "extended" ? "Se amplía la hoja" : "Hueco libre más cercano")
    + (pl.mode !== "extended" && pl.extends ? " · se amplía la hoja" : "");

  /** Saca un hijo del contenedor y lo deja como objeto de la hoja (junto al contenedor, o en `place`). */
  function extractChild(id, place) {
    const hit = findChild(st.sheet.objects, id);
    if (!hit) return;
    const { parent, child } = hit;
    const def = getType(child.type);
    const pl = place || placeNew({ x: parent.x, y: parent.y + parent.h, w: def.size.w, h: def.size.h });
    if (!pl) { status("No hay espacio en la hoja para sacar el objeto.", true); return; }
    pushHistory();
    removeChildFrom(parent, id);
    destroyContent(id);
    childEls.delete(id);
    ensureExtend(pl);
    const obj = { id: child.id, type: child.type, props: child.props, ...pl.rect };
    st.sheet.objects.push(obj);
    st.selectedId = obj.id;
    renderContent(parent);
    relayout();
    markSelected();
    renderProps();
    scheduleSave();
    status(`«${def.label}» sacado del contenedor.`);
  }

  /** Arrastrar / redimensionar un hijo dentro de su contenedor, o sacarlo arrastrándolo fuera. */
  function onChildPointerDown(e, id) {
    if (!st.edit || e.button !== 0) return;
    if (e.target.closest(".ho-obj-tool, .ho-empty-add, input, select, textarea, .ho-obj-addtitle")) return;
    e.stopPropagation();
    select(id);
    const hit = findChild(st.sheet.objects, id);
    const el = childEls.get(id);
    const cont = els.get(hit?.parent.id)?.querySelector(".ho-cont");
    if (!hit || !el || !cont) return;
    const { parent, child } = hit;
    const free = parent.type === "layoutcontainer";
    const matrix = parent.type === "matrixcontainer";
    const handle = free ? e.target.closest(".ho-handle")?.dataset.h || null : null;
    const cr = cont.getBoundingClientRect();
    const er = el.getBoundingClientRect();
    const start = free ? { x: child.x, y: child.y, w: child.w, h: child.h } : null;
    const sx = e.clientX;
    const sy = e.clientY;
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const r1 = (v) => Math.round(v * 10) / 10;
    let moved = false;
    let cand = start ? { ...start } : null;
    let outPlace = null;
    let outTarget = null;   // otro contenedor bajo el puntero
    let cellIdx = null;
    let lastEv = e;
    const clearMarks = () => {
      hideGhost();
      grid.querySelectorAll(".drop-into, .drop-cell").forEach((x) => x.classList.remove("drop-into", "drop-cell"));
    };
    try { el.setPointerCapture(e.pointerId); } catch { /* sin captura */ }

    const move = (ev) => {
      lastEv = ev;
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      moved = true;
      el.classList.add("dragging");
      const outside = !handle && (ev.clientX < cr.left - 8 || ev.clientX > cr.right + 8 || ev.clientY < cr.top - 8 || ev.clientY > cr.bottom + 8);
      clearMarks();
      outPlace = null; outTarget = null; cellIdx = null;
      if (!free) el.style.transform = `translate(${dx}px, ${dy}px)`;
      if (outside) {
        const under = document.elementsFromPoint(ev.clientX, ev.clientY).map((x) => x.closest?.(".ho-obj:not(.ho-child)")).find((x) => x && x.dataset.id !== parent.id);
        const other = under && isContainer(objById(under.dataset.id)?.type) ? under : null;
        if (other) { outTarget = other.dataset.id; other.classList.add("drop-into"); return; }
        const g = grid.getBoundingClientRect();
        if (ev.clientX < g.left || ev.clientX > g.right || ev.clientY < g.top || ev.clientY > g.bottom) return;
        const { cx, cy, colW } = cellFromEvent(ev);
        outPlace = placeNew({ x: cx, y: cy, w: Math.max(MIN_W, Math.round(er.width / colW)), h: Math.max(MIN_H, Math.round(er.height / rowH)) });
        if (outPlace) showGhost(outPlace.rect, true, getType(child.type).label, placeNote(outPlace), "Sacar del contenedor");
        return;
      }
      if (free) {
        const pdx = (dx / cr.width) * 100;
        const pdy = (dy / cr.height) * 100;
        const MINP = 8;
        const r = { ...start };
        if (!handle) { r.x = clamp(start.x + pdx, 0, 100 - start.w); r.y = clamp(start.y + pdy, 0, 100 - start.h); }
        else {
          if (handle.includes("e")) r.w = clamp(start.w + pdx, MINP, 100 - start.x);
          if (handle.includes("s")) r.h = clamp(start.h + pdy, MINP, 100 - start.y);
          if (handle.includes("w")) { const nx = clamp(start.x + pdx, 0, start.x + start.w - MINP); r.w = start.w + (start.x - nx); r.x = nx; }
          if (handle.includes("n")) { const ny = clamp(start.y + pdy, 0, start.y + start.h - MINP); r.h = start.h + (start.y - ny); r.y = ny; }
        }
        cand = { x: r1(r.x), y: r1(r.y), w: r1(r.w), h: r1(r.h) };
        el.style.left = `${cand.x}%`; el.style.top = `${cand.y}%`; el.style.width = `${cand.w}%`; el.style.height = `${cand.h}%`;
      } else if (matrix) {
        const cell = document.elementsFromPoint(ev.clientX, ev.clientY).find((x) => x.classList?.contains("ho-mx-cell") && cont.contains(x));
        if (cell) { cellIdx = Number(cell.dataset.cell); cell.classList.add("drop-cell"); }
      }
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.classList.remove("dragging");
      el.style.transform = "";
      const target = outTarget;
      const place = outPlace;
      const idx = cellIdx;
      clearMarks();
      if (!moved) return;
      if (target) { transferChild(id, target, containerAt(els.get(target), objById(target), lastEv.clientX, lastEv.clientY, null)); return; }
      if (place) { extractChild(id, place); return; }
      if (free && cand && (cand.x !== start.x || cand.y !== start.y || cand.w !== start.w || cand.h !== start.h)) {
        pushHistory();
        Object.assign(child, cand);
        renderContent(parent);
        scheduleSave();
      } else if (matrix && idx != null) {
        const kids = ensureContainer(parent);
        const from = kids.findIndex((c) => c.id === id);
        const to = Math.min(idx, kids.length - 1);
        if (from >= 0 && to !== from) {
          pushHistory();
          const [c] = kids.splice(from, 1);
          kids.splice(to, 0, c);
          renderContent(parent);
          scheduleSave();
        }
      } else if (free) placeLayoutChildEl(el, child);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  function placeLayoutChildEl(el, c) {
    el.style.left = `${c.x}%`; el.style.top = `${c.y}%`; el.style.width = `${c.w}%`; el.style.height = `${c.h}%`;
  }

  /* ---------------- Selección del objeto, mover y redimensionar ---------------- */
  const EDGE = 8;
  const EDGE_CURSOR = { n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize", ne: "nesw-resize", sw: "nesw-resize", nw: "nwse-resize", se: "nwse-resize" };
  /** Asa de redimensionar según la posición del puntero respecto al borde del objeto («se», «n»…), o null en el centro. */
  function edgeHandle(el, x, y) {
    const r = el.getBoundingClientRect();
    if (x < r.left - 2 || x > r.right + 2 || y < r.top - 2 || y > r.bottom + 2) return null;
    const v = y - r.top <= EDGE ? "n" : r.bottom - y <= EDGE ? "s" : "";
    const h = x - r.left <= EDGE ? "w" : r.right - x <= EDGE ? "e" : "";
    return v + h || null;
  }
  function select(id) {
    if (!st.edit) return;
    if (st.selectedId === id) return;
    st.selectedId = id;
    markSelected();
    if (id) st.accordion = st.accordion || "datos";
    renderProps();
  }

  function onObjPointerDown(e, id) {
    if (!st.edit || e.button !== 0) return;
    if (e.target.closest(".ho-obj-tool, .ho-empty-add, input, select, textarea, .ho-obj-addtitle, [contenteditable=true]")) return;
    e.stopPropagation();
    // Sin esto el navegador empieza a seleccionar texto o arrastrar una imagen y el objeto no se mueve.
    e.preventDefault();
    select(id);
    const obj = objById(id);
    const el = els.get(id);
    if (!obj || !el) return;
    // Redimensionar desde un punto o desde cualquier parte del borde (franja de EDGE px), esté o no seleccionado.
    const handle = e.target.closest(".ho-handle")?.dataset.h || edgeHandle(el, e.clientX, e.clientY);
    const start = { x: obj.x, y: obj.y, w: obj.w, h: obj.h };
    const sx = e.clientX;
    const sy = e.clientY;
    const colW = grid.getBoundingClientRect().width / cols();
    const sn = snap();
    let moved = false;
    let cand = { ...start };
    let pushed = new Map();
    let intoId = null;
    let lastEv = e;

    try { el.setPointerCapture(e.pointerId); } catch { /* puntero no capturable: seguimos sin captura */ }
    const move = (ev) => {
      lastEv = ev;
      const dxPx = ev.clientX - sx;
      const dyPx = ev.clientY - sy;
      if (!moved && Math.abs(dxPx) < 4 && Math.abs(dyPx) < 4) return;
      moved = true;
      const dx = Math.round(dxPx / colW / sn) * sn;
      const dy = Math.round(dyPx / rowH / sn) * sn;
      let r = { ...start };
      if (!handle) { r.x = start.x + dx; r.y = start.y + dy; }
      else {
        if (handle.includes("e")) r.w = Math.max(MIN_W, start.w + dx);
        if (handle.includes("s")) r.h = Math.max(MIN_H, start.h + dy);
        if (handle.includes("w")) { const w = Math.max(MIN_W, start.w - dx); r.x = start.x + (start.w - w); r.w = w; }
        if (handle.includes("n")) { const h = Math.max(MIN_H, start.h - dy); r.y = start.y + (start.h - h); r.h = h; }
      }
      // Nunca se sale de la rejilla ni se rechaza: se ajusta al borde y los objetos que chocan bajan.
      const C = cols();
      r.w = Math.min(r.w, C);
      r.x = Math.max(0, Math.min(r.x, C - r.w));
      r.y = Math.max(0, Math.min(r.y, MAX_ROWS - r.h));
      cand = r;
      el.classList.add("dragging");
      grid.querySelectorAll(".ho-obj.drop-into").forEach((x) => x.classList.remove("drop-into"));
      // Un objeto (no contenedor) arrastrado sobre un contenedor se meterá dentro.
      intoId = null;
      if (!handle && !isContainer(obj.type)) {
        const under = document.elementsFromPoint(ev.clientX, ev.clientY).map((x) => x.closest?.(".ho-obj:not(.ho-child)")).find((x) => x && x.dataset.id !== id && isContainer(objById(x.dataset.id)?.type));
        if (under) { intoId = under.dataset.id; under.classList.add("drop-into"); }
      }
      // Los demas objetos nunca se mueven: si la posicion pedida choca, se marca como no valida y al soltar se descarta.
      pushed = new Map();
      const fits = !!intoId || isFree(r, st.sheet.objects, { cols: cols(), maxRows: MAX_ROWS, ignoreId: id });
      previewPush();
      placeEl(el, r);
      el.classList.toggle("pushing", false);
      el.classList.toggle("ho-no-fit", !fits);
      el.querySelector(".ho-obj-size").textContent = intoId ? "Soltar dentro del contenedor" : (fits ? `(${r.x},${r.y}) ${r.w} x ${r.h}` : "No cabe aqui (choca con otro objeto)");
    };
    // Vista previa de los objetos que bajan para dejar sitio.
    const previewPush = () => {
      st.sheet.objects.forEach((o) => {
        if (o.id === id) return;
        const p = pushed.get(o.id);
        const oel = els.get(o.id);
        if (oel) placeEl(oel, p ? { ...o, ...p } : o);
      });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.classList.remove("dragging", "pushing");
      grid.querySelectorAll(".ho-obj.drop-into").forEach((x) => x.classList.remove("drop-into"));
      if (!moved) return;
      if (intoId) {
        pushed = new Map(); previewPush(); placeEl(el, obj);
        moveIntoContainer(id, intoId, containerAt(els.get(intoId), objById(intoId), lastEv.clientX, lastEv.clientY, null));
        return;
      }
      const changed = cand.x !== start.x || cand.y !== start.y || cand.w !== start.w || cand.h !== start.h;
      const fitsFinal = isFree(cand, st.sheet.objects, { cols: cols(), maxRows: MAX_ROWS, ignoreId: id });
      if (changed && fitsFinal) {
        pushHistory();
        Object.assign(obj, cand);
        if (bottomOf(st.sheet.objects) > baseRows() && !st.sheet.props.extend) { st.sheet.props.extend = true; status("La hoja se amplio hacia abajo para dar sitio."); }
        relayout();
        scheduleSave();
      } else {
        // No cabe (choca con otro) o no hubo cambio: nada se mueve, el objeto vuelve a su sitio.
        if (changed && !fitsFinal) status("Ahi no cabe: choca con otro objeto. Hazlo mas pequeno o muevelo a un hueco libre.");
        el.classList.remove("ho-no-fit");
        placeEl(el, obj);
      }
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }

  // Clic en zona vacía de la rejilla: deselecciona (muestra Propiedades de hoja).
  grid.addEventListener("pointerdown", (e) => {
    if (e.target === grid || e.target.classList.contains("ho-extend-zone")) {
      if (st.selectedId) { st.selectedId = null; els.forEach((el) => el.classList.remove("selected")); renderProps(); }
    }
  });

  /* ---------------- Soltar gráficos desde el catálogo ---------------- */
  let ghost = null;
  function showGhost(rect, ok, label, note = "", title = "Crear nuevo gráfico") {
    if (!ghost) {
      ghost = document.createElement("div");
      ghost.className = "ho-ghost";
      grid.appendChild(ghost);
    }
    ghost.classList.toggle("bad", !ok);
    ghost.innerHTML = ok
      ? `<span>${svg("plus")}</span><strong>${esc(title)}</strong><em>${esc(label)} · ${rect.w}×${rect.h}</em>${note ? `<small>${esc(note)}</small>` : ""}`
      : `<strong>No hay espacio en la hoja</strong>`;
    placeEl(ghost, rect);
  }
  function hideGhost() { ghost?.remove(); ghost = null; }

  /** Colocación del objeto que se arrastra desde el panel: {rect, mode, extends} (ver hoja-layout.js) o null. */
  function dropRect(e) {
    if (!dragPayload) return null;
    const { cx, cy } = cellFromEvent(e);
    let w;
    let h;
    if (dragPayload.kind === "type") {
      const def = getType(dragPayload.type);
      ({ w, h } = def.size);
    } else if (isMeasureLike(dragPayload)) { w = 6; h = 4; }
    else { w = 4; h = 6; }
    let y = cy;
    if (st.sheet.props.extend && cy >= rowsShown()) y = maxBottom();
    return placeNew({ x: cx, y, w, h });
  }

  grid.addEventListener("dragover", (e) => {
    if (!st.edit || !st.sheet || !dragPayload) return;
    e.preventDefault();
    const pl = dropRect(e);
    const label = dragPayload.kind === "type" ? getType(dragPayload.type).label : dragPayload.label;
    if (pl) showGhost(pl.rect, true, label, placeNote(pl)); else showGhost({ x: 0, y: 0, w: cols(), h: 2 }, false, label);
  });
  grid.addEventListener("dragleave", (e) => { if (e.target === grid) hideGhost(); });
  grid.addEventListener("drop", (e) => {
    if (!st.edit || !st.sheet || !dragPayload) return;
    e.preventDefault();
    const pl = dropRect(e);
    hideGhost();
    const payload = dragPayload;
    dragPayload = null;
    if (!pl) { status("La hoja ha llegado a su límite de filas; no se puede añadir más.", true); return; }
    const r = pl.rect;
    ensureExtend(pl);
    if (pl.mode !== "exact") status(pl.mode === "shrunk" ? `Colocado en el hueco libre (${r.w}×${r.h}).` : pl.extends ? "La hoja se amplió hacia abajo para colocar el objeto." : "Colocado en el hueco libre más cercano.");
    let obj;
    if (payload.kind === "type") {
      obj = { id: uid(), type: payload.type, x: r.x, y: r.y, w: r.w, h: r.h, props: defaultProps(payload.type) };
      pushHistory();
      st.sheet.objects.push(obj);
      if (isMlType(obj.type)) assignMlDefault(obj);
    } else {
      // Campo o elemento maestro sobre la rejilla: panel de filtrado (dimensión) o KPI (medida).
      const type = isMeasureLike(payload) ? "kpi" : "filterpane";
      obj = { id: uid(), type, x: r.x, y: r.y, w: r.w, h: r.h, props: defaultProps(type) };
      pushHistory();
      st.sheet.objects.push(obj);
      addFromPayload(obj, payload, { noHistory: true });
    }
    relayout();
    st.selectedId = obj.id;
    st.accordion = "datos";
    relayout();
    renderProps();
    scheduleSave();
  });
  on(document, "dragend", () => { hideGhost(); dragPayload = null; });

  function isMeasureLike(p) {
    if (p.kind === "master") return p.masterKind === "measure";
    return p.type === "number";
  }

  /* ---------------- Añadir dimensiones / medidas ---------------- */
  function addFromPayload(obj, payload, { noHistory = false } = {}) {
    const def = getType(obj.type);
    if (!def || def.noData) return;
    let kind;
    if (payload.kind === "master") kind = payload.masterKind === "measure" ? "measure" : "dimension";
    else kind = payload.type === "number" && def.roles.measures.max > 0 ? "measure" : "dimension";
    if (kind === "measure" && def.roles.measures.max === 0) kind = "dimension";
    if (kind === "dimension" && def.roles.dims.max === 0) kind = "measure";
    const item = payload.kind === "master"
      ? { id: uid(), source: "master", masterId: payload.masterId }
      : kind === "measure"
        ? { id: uid(), source: "field", table: payload.table, field: payload.field, agg: payload.type === "number" ? "sum" : "count" }
        : { id: uid(), source: "field", table: payload.table, field: payload.field };
    addItem(obj, kind, item, { noHistory });
  }

  function addItem(obj, kind, item, { noHistory = false } = {}) {
    const def = getType(obj.type);
    const list = kind === "measure" ? obj.props.measures : obj.props.dims;
    const max = def.roles[kind === "measure" ? "measures" : "dims"].max;
    if (list.length >= max) {
      status(`Este gráfico admite como máximo ${max} ${kind === "measure" ? "medida(s)" : "dimensión(es)"}.`, true);
      return false;
    }
    if (!noHistory) pushHistory();
    list.push(item);
    renderContent(obj);
    if (st.selectedId === obj.id) renderProps();
    scheduleSave();
    return true;
  }

  /* ---------------- Ejecutar plan del asistente (FEAT-002) ---------------- */
  /**
   * EJECUTA el plan de acciones que devuelve el diseñador (backend FEAT-001):
   * crea objetos reales en la hoja a partir de action.objects[], usando campos
   * reales y colocándolos sin solapes. Devuelve un string de feedback para que
   * la estrellita lo muestre en el hilo.
   * @param {{kind:string, objects?:Array}} action
   * @returns {Promise<string>}
   */
  async function applyPlan(action) {
    if (!action || typeof action !== "object") return "No había un plan que aplicar.";
    // El script de carga es cosa del editor, no de la hoja.
    if (action.kind === "apply-script") return "Ese plan es para Carga de datos, no para la hoja.";

    const prefix = [];

    // Asegurar que existe una hoja abierta.
    if (!st.sheet) {
      await createSheet();
      if (!st.sheet) return "No se pudo crear una hoja para aplicar el plan.";
      prefix.push("Creé una hoja nueva");
    }
    // Asegurar modo edición.
    if (!st.edit) {
      setEdit(true);
      prefix.push("activé el modo edición");
    }

    const objects = Array.isArray(action.objects) ? action.objects : [];
    if (!objects.length) {
      return prefix.length ? `${capitalize(prefix.join(" y "))}.` : "El plan no traía objetos que crear.";
    }

    // Si la hoja ya tenía objetos, preguntar reemplazar vs añadir (solo build-sheet).
    if (action.kind === "build-sheet" && st.sheet.objects.length > 0) {
      const replace = confirm("La hoja ya tiene objetos. ¿Reemplazarlos por el nuevo dashboard?\n\nAceptar = Reemplazar · Cancelar = Añadir");
      if (replace) {
        st.sheet.objects.forEach((o) => { destroyContent(o.id); const el = els.get(o.id); if (el) { el.remove(); els.delete(o.id); } });
        st.sheet.objects = [];
      }
    }

    pushHistory();

    let created = 0;
    for (const spec of objects) {
      const def = getType(spec.type);
      if (!def || !def.available) continue; // tipo desconocido o no disponible → descartar

      // Posición: respetar x/y/w/h del plan si caben; si no, buscar hueco.
      const w = Math.max(1, Number(spec.w) || def.size.w);
      const h = Math.max(1, Number(spec.h) || def.size.h);
      let rect = { x: Number(spec.x) || 0, y: Number(spec.y) || 0, w, h };
      if (!fits(rect)) {
        rect = findFreeSlot(w, h);
        if (!rect) continue; // sin espacio → descartar este objeto
      }

      const obj = { id: uid(), type: def.type, x: rect.x, y: rect.y, w: rect.w, h: rect.h, props: defaultProps(def.type) };
      st.sheet.objects.push(obj);

      // Dimensión: resolver el campo real en st.fields (match por nombre).
      if (spec.dimension && def.roles.dims.max > 0) {
        const f = fieldByName(spec.dimension);
        if (f) addItem(obj, "dimension", { id: uid(), source: "field", table: f.tables[0], field: f.field }, { noHistory: true });
      }
      // Medida: measure.field existente.
      const measure = spec.measure && typeof spec.measure === "object" ? spec.measure : null;
      if (measure && measure.field && def.roles.measures.max > 0) {
        const f = fieldByName(measure.field);
        if (f) {
          const agg = ["sum", "count", "avg", "min", "max"].includes(measure.agg) ? measure.agg : "sum";
          addItem(obj, "measure", { id: uid(), source: "field", table: f.tables[0], field: f.field, agg }, { noHistory: true });
        }
      }
      created += 1;
    }

    relayout();
    scheduleSave();

    if (!created) {
      return prefix.length
        ? `${capitalize(prefix.join(" y "))}, pero no pude colocar ningún objeto del plan.`
        : "No pude colocar ningún objeto del plan (campos o tipos no válidos).";
    }
    const head = prefix.length ? `${capitalize(prefix.join(" y "))} y creé` : "Creé";
    return `${head} ${created} objeto${created === 1 ? "" : "s"} en la hoja.`;
  }

  function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  function fieldByName(name) {
    const n = String(name || "").trim().toLowerCase();
    if (!n) return null;
    return (st.fields || []).find((f) => String(f.field).toLowerCase() === n) || null;
  }

  /** Objeto ML recién creado: título por defecto y la ejecución más adecuada. */
  async function assignMlDefault(obj) {
    const def = getType(obj.type);
    if (!obj.props.title) obj.props.title = def.label;
    const ref = await mlDefaultRef(obj.type);
    if (!st.sheet?.objects.includes(obj)) return;
    if (ref) obj.props.ml = ref;
    renderContent(obj);
    if (st.selectedId === obj.id) renderProps();
    scheduleSave();
  }

  /** Clic en un gráfico del panel (Gráficos u Objetos personalizados): lo coloca en el primer hueco libre. */
  function addTypeObject(type) {
    const def = getType(type);
    if (!def || !def.available || !st.sheet || !st.edit) return;
    let slot = findFreeSlot(def.size.w, def.size.h);
    if (!slot && !st.sheet.props.extend) {
      // Sin hueco en la hoja fija: se amplía la hoja (como al soltar debajo del borde).
      st.sheet.props.extend = true;
      slot = findFreeSlot(def.size.w, def.size.h);
    }
    if (!slot) { status("No hay espacio libre en la hoja. Reduzca o mueva otros objetos.", true); return; }
    const obj = { id: uid(), type, ...slot, props: defaultProps(type) };
    pushHistory();
    st.sheet.objects.push(obj);
    if (isMlType(type)) assignMlDefault(obj);
    st.selectedId = obj.id;
    st.accordion = "datos";
    relayout();
    renderProps();
    scheduleSave();
    els.get(obj.id)?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  /** Recorre la rejilla de 24 columnas buscando el primer hueco donde cabe w×h. */
  function findFreeSlot(w, h) {
    const C = cols();
    const ww = Math.min(w, C);
    const limit = st.sheet.props.extend ? MAX_ROWS : baseRows();
    for (let y = 0; y <= limit - h; y++) {
      for (let x = 0; x <= C - ww; x++) {
        const rect = { x, y, w: ww, h };
        if (fits(rect)) return rect;
      }
    }
    return null;
  }

  function updateObjProps(obj, fn, { history = true, rerender = true } = {}) {
    if (history) pushHistory();
    fn(obj.props);
    if (rerender) renderContent(obj);
    scheduleSave();
  }

  /**
   * Edición en línea del objeto Texto (doble clic en modo diseño): un área de texto sobre el objeto con el texto
   * original (con sus $(variable) sin sustituir). Intro o salir del área guarda (con historial); Mayús+Intro hace
   * un salto de línea; Escape cancela.
   */
  function startInlineText(o, body, p) {
    if (!st.edit || body.querySelector(".ho-text-edit")) return;
    const d = p.dash || {};
    const ta = document.createElement("textarea");
    ta.className = "ho-text-edit";
    ta.value = String(o.props.text ?? "");
    ta.placeholder = "Escribe el texto… Puedes usar $(variable). Intro guarda · Mayús+Intro salto de línea · Esc cancela";
    ta.setAttribute("aria-label", "Texto del objeto");
    ta.spellcheck = true;
    ta.style.textAlign = p.look?.textAlign || "left";
    if (Number(d.fontSize) > 0) ta.style.fontSize = `${Number(d.fontSize)}px`;
    if (d.bold) ta.style.fontWeight = "700";
    if (d.italic) ta.style.fontStyle = "italic";
    if (d.color) ta.style.color = d.color;
    body.innerHTML = "";
    body.appendChild(ta);
    body.classList.add("editing-text");
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      body.classList.remove("editing-text");
      const v = ta.value;
      if (save && v !== String(o.props.text ?? "")) {
        updateObjProps(o, (pp) => { pp.text = v; });
        if (st.selectedId === o.id) renderProps();
        status("Texto actualizado.");
      } else renderContent(o);
    };
    ["pointerdown", "mousedown", "click", "dblclick", "contextmenu"].forEach((ev) => ta.addEventListener(ev, (e) => e.stopPropagation()));
    ta.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); finish(true); }
    });
    ta.addEventListener("blur", () => finish(true));
    ta.focus();
    ta.selectionStart = ta.selectionEnd = ta.value.length;
  }

  /**
   * Añade una dimensión/medida ALTERNATIVA (para intercambio en vivo). No afecta
   * la consulta: solo queda disponible para que el usuario la active al analizar.
   * @param {object} obj
   * @param {"measure"|"dimension"} baseKind
   * @param {object} item
   */
  function addAlt(obj, baseKind, item) {
    const altKey = baseKind === "measure" ? "altMeasures" : "altDims";
    pushHistory();
    if (!obj.props[altKey]) obj.props[altKey] = [];
    obj.props[altKey].push(item);
    scheduleSave();
    if (st.selectedId === obj.id) renderProps();
  }

  /**
   * Traduce el "Ordenar por este ítem" (por dimensión/medida i) al orden global
   * del objeto, que es el que consume el motor al construir la consulta. Solo la
   * primera dimensión/medida define el orden efectivo del gráfico (como Qlik).
   * @param {object} obj  objeto de la hoja
   * @param {"dimension"|"measure"} kind
   * @param {number} i  índice del ítem dentro de su lista
   */
  function applyItemSortToGlobal(obj, kind, i) {
    const list = kind === "measure" ? obj.props.measures : obj.props.dims;
    const spec = list[i]?.sort;
    if (!spec) return;
    const dir = spec.endsWith("desc") ? "desc" : "asc";
    const by = kind === "measure" ? "measure" : (spec.startsWith("num") ? "dim-num" : "dim");
    obj.props.sort = { by: by === "dim-num" ? "dim" : by, dir, numeric: spec.startsWith("num") };
    // Limpia el flag "ordenar por aquí" de los demás ítems del mismo tipo.
    list.forEach((it, j) => { if (j !== i) delete it.sort; });
  }

  /**
   * Reordena dimensiones/medidas arrastrando el "grip". Trabaja a nivel de DOM
   * para dar feedback inmediato y confirma el nuevo orden en el modelo al soltar.
   * @param {HTMLElement} grip  manija de arrastre
   * @param {HTMLElement} item  <details> del ítem
   * @param {object} obj
   * @param {"dimension"|"measure"} kind
   */
  function wireItemReorder(grip, item, obj, kind) {
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const block = item.parentElement; // .ho-role-block
      const items = () => [...block.querySelectorAll(".ho-item")];
      const startItems = items();
      const from = startItems.indexOf(item);
      item.classList.add("reordering");
      grip.setPointerCapture?.(e.pointerId);

      const onMove = (ev) => {
        const siblings = items().filter((el) => el !== item);
        let placed = false;
        for (const sib of siblings) {
          const r = sib.getBoundingClientRect();
          if (ev.clientY < r.top + r.height / 2) { block.insertBefore(item, sib); placed = true; break; }
        }
        if (!placed) {
          const addBtn = block.querySelector(".ho-add-btn, .ho-role-label");
          block.insertBefore(item, addBtn || null);
        }
      };
      const onUp = () => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        item.classList.remove("reordering");
        const to = items().indexOf(item);
        if (to >= 0 && to !== from) {
          updateObjProps(obj, () => {
            const list = kind === "measure" ? obj.props.measures : obj.props.dims;
            const [moved] = list.splice(from, 1);
            list.splice(to, 0, moved);
          });
        }
        renderProps();
      };
      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
    });
  }

  /* ---------------- Portapapeles ---------------- */
  function copySel() {
    const o = objById(st.selectedId);
    if (!o) return;
    st.clipboard = clone(o);
    if (findChild(st.sheet.objects, o.id)) {   // hijo de contenedor: al pegar será un objeto de la hoja
      const sz = getType(o.type)?.size || { w: 8, h: 6 };
      Object.assign(st.clipboard, { w: sz.w, h: sz.h });
      delete st.clipboard.x; delete st.clipboard.y; delete st.clipboard.tab;
    }
    status("Objeto copiado.");
    syncTools();
  }
  function cutSel() { copySel(); deleteSel(); }
  function deleteSel() {
    const o = objById(st.selectedId);
    if (!o) return;
    if (findChild(st.sheet.objects, o.id)) { removeChildById(o.id); return; }
    pushHistory();
    st.sheet.objects = st.sheet.objects.filter((x) => x.id !== o.id);
    st.selectedId = null;
    relayout();
    renderProps();
    scheduleSave();
  }
  function paste() {
    if (!st.clipboard || !st.sheet) return;
    const c = st.clipboard;
    const pl = placeNew({ x: 0, y: 0, w: c.w, h: c.h });
    if (!pl) { status("La hoja ha llegado a su límite de filas; no se puede pegar.", true); return; }
    ensureExtend(pl);
    pushHistory();
    const obj = { ...clone(c), id: uid(), ...pl.rect };
    // Los hijos de un contenedor copiado necesitan ids propios.
    if (Array.isArray(obj.props?.children)) obj.props.children.forEach((k) => { k.id = uid(); });
    st.sheet.objects.push(obj);
    st.selectedId = obj.id;
    relayout();
    renderProps();
    scheduleSave();
  }

  /* ======================================================================
     Panel de activos (izquierda)
     ====================================================================== */
  function renderAssets() {
    const a = $("#hoAssets");
    const key = st.rail;
    const head = (title, extra = "") => `<div class="ho-as-head"><span>${esc(title)}</span>${extra}</div>`;
    const search = (ph = "Buscar") => `<div class="ho-as-search"><input type="search" placeholder="${ph}" data-search /></div>`;
    let html = "";

    if (key === "hojas") {
      html = head("Hojas") + search() + `
        <div class="ho-as-group">Privado (${st.sheets.length})</div>
        <div class="ho-sheet-list">
          ${st.sheets.map((s) => `
            <div class="ho-sheet-card ${st.sheet?.id === s.id ? "active" : ""}" data-sheet="${s.id}" data-filter="${esc(s.title.toLowerCase())}">
              ${layoutThumb(s.id === st.sheet?.id ? st.sheet.objects : s.objects)}
              <div class="ho-sheet-card-foot">
                <span class="ho-sheet-card-title">${esc(s.title)}</span>
                ${canEdit ? `<button class="ho-mini" data-sheet-menu="${s.id}" title="Más acciones">⋯</button>` : ""}
              </div>
            </div>`).join("")}
          ${canEdit ? `<button class="ho-sheet-new" id="hoNewSheet"><span>+</span>Crear nueva hoja</button>` : ""}
        </div>`;
    } else if (key === "campos") {
      const tables = [...new Set(st.fields.flatMap((f) => f.tables))].sort();
      const shown = st.tableFilter ? st.fields.filter((f) => f.tables.includes(st.tableFilter)) : st.fields;
      html = head("Campos") + search() + `
        <div class="ho-as-sub">Mostrar por tabla</div>
        <select class="ho-as-select" id="hoTableFilter">
          <option value="">Todas las tablas</option>
          ${tables.map((t) => `<option value="${esc(t)}" ${st.tableFilter === t ? "selected" : ""}>${esc(t)}</option>`).join("")}
        </select>
        <div class="ho-field-list">
          ${shown.length ? shown.map((f) => `
            <div class="ho-field" draggable="true" data-field="${esc(f.field)}" data-filter="${esc((f.display || f.field).toLowerCase())} ${esc(f.field.toLowerCase())}" title="${esc(f.display || f.field)} · ${esc(f.tables.join(", "))}">
              <span class="ho-ftype t-${f.type}">${f.type === "number" ? "#" : f.type === "date" ? "📅" : "Abc"}</span>
              <span class="ho-field-name">${esc(f.display || f.field)}</span>
            </div>`).join("") : `<div class="ho-as-empty"><strong>No hay campos.</strong><span>Carga datos desde Carga de datos.</span></div>`}
        </div>`;
    } else if (key === "maestros") {
      const dims = st.masters.filter((m) => m.kind === "dimension");
      const meas = st.masters.filter((m) => m.kind === "measure");
      const list = (items) => items.map((m) => `
        <div class="ho-master${isHierarchy(m) ? " is-hier" : ""}" draggable="true" data-master="${m.id}" data-filter="${esc(m.name.toLowerCase())}" title="${isHierarchy(m) ? "Dimensión jerárquica: " : ""}${esc(m.expression)}${m.description ? " · " + esc(m.description) : ""}">
          ${isHierarchy(m) ? `<span class="ho-hier-ico" aria-hidden="true">${HIERARCHY_ICON}</span>` : ""}
          <span class="ho-master-name">${esc(m.name)}</span>
          ${m.certified ? `<span class="ho-cert" title="Métrica certificada${m.certified_by ? " por " + esc(m.certified_by) : ""}${m.certified_note ? " · " + esc(m.certified_note) : ""}">✓ Certificada</span>` : ""}
          ${canEdit ? `<button class="ho-mini" data-master-edit="${m.id}" title="Editar">✎</button>` : ""}
        </div>`).join("") || `<div class="ho-as-none">Sin elementos.</div>`;
      html = head("Medidas y dimensiones") + search() + `
        <details open class="ho-as-sec"><summary>Dimensiones ${canEdit ? `<button class="ho-mini" data-master-new="dimension" title="Crear dimensión">+</button>` : ""}</summary>${list(dims)}</details>
        <details open class="ho-as-sec"><summary>Medidas ${canEdit ? `<button class="ho-mini" data-master-new="measure" title="Crear medida">+</button>` : ""}</summary>${list(meas)}</details>`;
    } else if (key === "personalizadas") {
      html = head("Gráficas personalizadas") + search() + (EXT_TYPES.length ? `
        <div class="ho-as-group">Extensiones instaladas (${EXT_TYPES.length})</div>
        ${EXT_TYPES.map((t) => `
          <div class="ho-chart-item" draggable="true" data-add-type="${esc(t.type)}" data-type="${esc(t.type)}"
               data-filter="${esc((t.label + " " + (t.desc || "")).toLowerCase())}"
               title="${esc((t.desc ? t.desc + " · " : "") + (t.loadError ? "Error: " + t.loadError : "Haz clic para añadirla o arrástrala a la hoja"))}">
            <span class="ho-chart-ico">${svg("puzzle")}</span>
            <span>${esc(t.label)}${t.ext.version ? ` <small class="ho-ext-ver">v${esc(t.ext.version)}</small>` : ""}</span>
            <span class="ho-grip">⋮⋮</span>
          </div>`).join("")}` : `
        <div class="ho-as-empty">
          <p>Aún no hay gráficas personalizadas.</p>
          <p class="ho-p-hint">Un administrador las instala en <strong>Configuración → Extensiones</strong> subiendo el .zip de una extensión de Qlik Sense.</p>
        </div>`);
    } else if (key === "graficos") {
      const item = (t, extra = "") => !t.available ? "" : `
            <div class="ho-chart-item ${t.available ? "" : "soon"}" ${t.available ? `draggable="true" data-add-type="${t.type}"` : ""} data-type="${t.type}" data-filter="${esc((t.label + " " + extra + " " + (t.desc || "")).toLowerCase())}"
                 title="${t.available ? (t.desc ? esc(t.desc) + " · " : "") + "Haz clic para añadirlo o arrástralo a la hoja" : SOON}">
              <span class="ho-chart-ico">${typeIcon(t.icon)}</span>
              <span>${esc(t.label)}</span>
              ${t.available ? `<span class="ho-grip">⋮⋮</span>` : `<span class="ho-soon-tag">${SOON}</span>`}
            </div>`;
      html = head("Gráficos") + search() + GROUPS.map((g) => {
        if (g.key === "ml") {
          return `<details open class="ho-as-sec"><summary>${esc(g.label)}</summary>
            ${ML_FAMILIES.map((fam) => {
              const items = CHART_TYPES.filter((t) => t.group === "ml" && t.mlFamily === fam.key);
              return items.length ? `<div class="ho-as-sub mlv-fam" data-filter="${esc(fam.label.toLowerCase())} ${items.map((t) => esc(t.label.toLowerCase())).join(" ")}">${esc(fam.label)}</div>${items.map((t) => item(t, "machine learning ml " + fam.label)).join("")}` : "";
            }).join("")}
          </details>`;
        }
        return `<details open class="ho-as-sec"><summary>${esc(g.label)}</summary>
          ${CHART_TYPES.filter((t) => t.group === g.key).map((t) => item(t)).join("")}
        </details>`;
      }).join("");
    } else if (key === "objetos") {
      // Stack de gráficos de Machine Learning: dibujan una ejecución guardada de Experimentos de ML.
      const sm = st.sheet?.props?.ml;
      html = head("Modelos de ML") + search() + `
        <div class="ho-as-note mlv-as-note">Gráficos de <strong>Machine Learning</strong>. Arrástralos a la hoja o haz clic para añadirlos; dibujan una ejecución de Experimentos de ML${sm ? ` (por defecto: <strong>${esc(sm.algoritmo || "")}</strong> de «${esc(sm.experimento || "")}»)` : ""}.</div>` +
        ML_FAMILIES.map((fam) => {
          const items = CHART_TYPES.filter((t) => t.group === "ml" && t.mlFamily === fam.key);
          if (!items.length) return "";
          return `<details open class="ho-as-sec"><summary>${esc(fam.label)}</summary>
            ${items.map((t) => `
              <div class="ho-chart-item mlv-item" draggable="true" data-type="${t.type}" data-ml-add="${t.type}" data-filter="${esc((t.label + " " + fam.label + " " + (t.desc || "")).toLowerCase())}" title="${esc(t.desc || "")}">
                <span class="ho-chart-ico">${typeIcon(t.icon)}</span>
                <span class="mlv-item-t"><span>${esc(t.label)}</span><em>${esc(t.desc || "")}</em></span>
                <span class="ho-grip">⋮⋮</span>
              </div>`).join("")}
          </details>`;
        }).join("");
    }
    a.innerHTML = html;
    wireAssets(a);
  }

  function wireAssets(a) {
    a.querySelector("[data-search]")?.addEventListener("input", (e) => {
      const q = e.target.value.trim().toLowerCase();
      a.querySelectorAll("[data-filter]").forEach((el) => { el.hidden = !!q && !el.dataset.filter.includes(q); });
    });
    a.querySelector("#hoTableFilter")?.addEventListener("change", (e) => { st.tableFilter = e.target.value; renderAssets(); });

    a.querySelectorAll("[data-sheet]").forEach((card) => card.addEventListener("click", async (e) => {
      if (e.target.closest("[data-sheet-menu]")) return;
      if (saveTimer) await saveNow();
      const s = st.sheets.find((x) => x.id === card.dataset.sheet);
      const keep = st.edit;
      if (s) { openSheet(s); if (keep) setEdit(true); }
    }));
    a.querySelectorAll("[data-sheet-menu]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const s = st.sheets.find((x) => x.id === b.dataset.sheetMenu);
      openMenu(b, [
        { label: "Cambiar título", fn: () => renameSheet(s) },
        { label: "Duplicar", fn: () => duplicateSheet(s) },
        { label: "Eliminar", danger: true, fn: () => removeSheet(s) },
      ]);
    }));
    a.querySelector("#hoNewSheet")?.addEventListener("click", () => openTemplates());

    a.querySelectorAll("[data-ml-add]").forEach((it) => it.addEventListener("click", () => addTypeObject(it.dataset.mlAdd)));
    a.querySelectorAll("[data-add-type]").forEach((it) => it.addEventListener("click", () => addTypeObject(it.dataset.addType)));
    a.querySelectorAll(".ho-chart-item[draggable='true']").forEach((it) => {
      it.addEventListener("dragstart", (e) => {
        dragPayload = { kind: "type", type: it.dataset.type };
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("text/plain", it.dataset.type);
      });
    });
    a.querySelectorAll(".ho-field[draggable='true']").forEach((it) => {
      it.addEventListener("dragstart", (e) => {
        const f = st.fields.find((x) => x.field === it.dataset.field);
        dragPayload = { kind: "field", field: f.field, table: f.tables[0], type: f.type, label: f.display || f.field };
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("text/plain", f.field);
      });
    });
    a.querySelectorAll(".ho-master[draggable='true']").forEach((it) => {
      it.addEventListener("dragstart", (e) => {
        const m = st.masters.find((x) => x.id === it.dataset.master);
        dragPayload = { kind: "master", masterId: m.id, masterKind: m.kind, label: m.name };
        e.dataTransfer.effectAllowed = "copy";
        e.dataTransfer.setData("text/plain", m.name);
      });
    });
    a.querySelectorAll("[data-master-new]").forEach((b) => b.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      if (b.dataset.masterNew === "dimension") openDimensionKindMenu(b);   // Única o Jerárquica (como en Qlik)
      else openMasterModal(b.dataset.masterNew, null);
    }));
    a.querySelectorAll("[data-master-edit]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const m = st.masters.find((x) => x.id === b.dataset.masterEdit);
      if (isHierarchy(m)) openHierarchyModal(m); else openMasterModal(m.kind, m);
    }));
  }

  /** «+» de Dimensiones: elegir entre dimensión única (campo o calculada) y jerárquica (drill-down). */
  function openDimensionKindMenu(anchor) {
    pop.innerHTML = `
      <div class="ho-cat"><div class="ho-cat-list">
        <button class="ho-cat-item" data-dim-kind="single"><strong>Única</strong><span class="ho-cat-sub">Un campo o una expresión</span></button>
        <button class="ho-cat-item" data-dim-kind="hierarchy"><span class="ho-hier-ico" aria-hidden="true">${HIERARCHY_ICON}</span><strong>Jerárquica</strong><span class="ho-cat-sub">Varios niveles para bajar de uno en uno</span></button>
      </div></div>`;
    placePop(anchor);
    pop.querySelectorAll("[data-dim-kind]").forEach((b) => b.addEventListener("click", () => {
      closePop();
      if (b.dataset.dimKind === "hierarchy") openHierarchyModal(null); else openMasterModal("dimension", null);
    }));
  }

  /** Dimensión maestra jerárquica: crear o editar (la misma que se ve en la Capa de negocio). */
  function openHierarchyModal(item) {
    const refresh = async () => { await loadMasters(); renderAssets(); rerenderAllContent(); renderProps(); };
    openHierarchyEditor({
      fields: st.fields.map((f) => ({ field: f.field, label: f.display || f.field })),
      item: item ? { name: item.name, description: item.description, levels: levelNames(item) } : null,
      onSave: async ({ name, description, levels }) => {
        if (item?.id) await api.updateMasterItem(ctx.appId, item.id, { kind: "dimension", name, description, levels });
        else await api.createMasterItem(ctx.appId, { kind: "dimension", name, description, levels });
        await refresh();
      },
      onDelete: item?.id ? async () => { await api.deleteMasterItem(ctx.appId, item.id); await refresh(); } : null,
    });
  }

  /* ======================================================================
     Panel de propiedades (derecha)
     ====================================================================== */
  function renderProps() {
    const pane = $("#hoProps");
    syncTools();
    if (!st.edit || !st.sheet) { pane.innerHTML = ""; return; }
    const obj = objById(st.selectedId);
    if (!obj) { renderSheetProps(pane); return; }
    renderObjectProps(pane, obj);
  }

  const toggle = (id, label, checked, hint = "") => `
    <label class="ho-switch-row" for="${id}">
      <span><span class="ho-p-label">${esc(label)}</span><span class="ho-p-state">${checked ? "Activado" : "Desactivado"}</span></span>
      <input type="checkbox" id="${id}" ${checked ? "checked" : ""} /><span class="ho-switch"></span>
    </label>${hint ? `<p class="ho-p-hint">${esc(hint)}</p>` : ""}`;

  const fxInput = (id, label, value, { disabled = false, ph = "", styleLink = "" } = {}) => `
    <div class="ho-p-field">
      <label class="ho-p-label" for="${id}">${esc(label)}${styleLink ? `<button type="button" class="ho-style-link" data-open-styles="${esc(styleLink)}" title="Abrir Aspecto → Estilos para cambiar el tipo de letra, tamaño, color y alineación">Aa · Estilo ${styleLink === "subtitle" ? "del subtítulo" : "del título"}</button>` : ""}</label>
      <div class="ho-fx-input">
        <input id="${id}" value="${esc(value || "")}" placeholder="${esc(ph)}" />
        <button class="ho-fx" type="button" data-fx-for="${id}" ${disabled ? "disabled" : ""} title="${disabled ? "No disponible para este campo" : "Escribir una expresión (=…) en este campo"}">f<sub>x</sub></button>
      </div>
    </div>`;

  /**
   * Panel «Propiedades de hoja»: controles del lienzo (espaciado de cuadrícula,
   * tamaño de hoja, ampliar) que redimensionan de verdad las celdas. Al cambiar
   * cualquiera se llama a relayout(), que recoloca los objetos; los gráficos
   * (Chart.js responsive) se reajustan solos al nuevo tamaño de su celda.
   * @param {HTMLElement} pane
   */
  function renderSheetProps(pane) {
    const s = st.sheet;
    const p = s.props;
    const custom = p.size === "personalizado";
    const gridCustom = p.grid === "personalizado";
    pane.innerHTML = `
      <div class="ho-p-head">${svg("pages")}<span>${esc(s.title)}</span></div>
      <div class="ho-p-sec-title">Propiedades de hoja</div>
      <div class="ho-p-body">
        <div class="ho-p-field"><label class="ho-p-label" for="sTitle">Título</label><input id="sTitle" value="${esc(s.title)}" /></div>
        <div class="ho-p-field"><label class="ho-p-label" for="sDesc">Descripción</label><textarea id="sDesc" rows="3">${esc(s.description || "")}</textarea></div>
        <div class="ho-p-thumb">${layoutThumb(s.objects)}</div>

        <div class="ho-p-field"><label class="ho-p-label" for="sGrid">Espaciado de líneas de cuadrícula</label>
          <select id="sGrid">
            <option value="estrecho" ${p.grid === "estrecho" ? "selected" : ""}>Estrecho</option>
            <option value="medio" ${p.grid === "medio" ? "selected" : ""}>Medio</option>
            <option value="ancho" ${p.grid === "ancho" ? "selected" : ""}>Ancho</option>
            <option value="personalizado" ${gridCustom ? "selected" : ""}>Personalizado</option>
          </select></div>
        ${gridCustom ? `
        <div class="ho-p-field"><label class="ho-p-label" for="sGutter">Separación entre celdas (px): <b>${gutter()}</b></label>
          <input type="range" id="sGutter" min="0" max="24" step="1" value="${gutter()}" /></div>` : ""}

        <div class="ho-p-field"><label class="ho-p-label" for="sSize">Tamaño de hoja</label>
          <select id="sSize">
            <option value="adaptable" ${!custom ? "selected" : ""}>Adaptable</option>
            <option value="personalizado" ${custom ? "selected" : ""}>Personalizado</option>
          </select></div>
        ${custom ? `
        <div class="ho-p-field"><label class="ho-p-label" for="sCols">Columnas: <b>${cols()}</b></label>
          <input type="range" id="sCols" min="${CUSTOM_COLS_MIN}" max="${CUSTOM_COLS_MAX}" step="1" value="${cols()}" /></div>
        <div class="ho-p-field"><label class="ho-p-label" for="sCellH">Alto de fila (px): <b>${Math.max(CELLH_MIN, Math.min(CELLH_MAX, p.cellH | 0 || 40))}</b></label>
          <input type="range" id="sCellH" min="${CELLH_MIN}" max="${CELLH_MAX}" step="2" value="${Math.max(CELLH_MIN, Math.min(CELLH_MAX, p.cellH | 0 || 40))}" /></div>
        <p class="ho-p-hint">En tamaño personalizado el lienzo es fijo y desplazable; en «Adaptable» se ajusta al tamaño de la ventana.</p>` : ""}

        <div class="ho-p-field"><label class="ho-p-label" for="sSmall">Formato de pequeña pantalla</label>
          <select id="sSmall">
            <option value="lista" ${p.small !== "cuadricula" ? "selected" : ""}>Vista de lista</option>
            <option value="cuadricula" ${p.small === "cuadricula" ? "selected" : ""}>Vista de cuadrícula</option>
          </select></div>
        ${toggle("sExtend", "Ampliar hoja", !!p.extend)}
        <div class="ho-p-field"><label class="ho-p-label" for="sBg">Color de fondo de la hoja</label>
          <input type="color" id="sBg" value="${esc(p.bg || "#eef2f8")}" />
          ${p.bg ? `<button type="button" class="ho-btn small" id="sBgReset" title="Quitar el color propio y volver al fondo del tema">Usar el fondo del tema</button>` : `<p class="ho-p-hint">Sin color propio: se usa el fondo del tema.</p>`}</div>
      </div>`;
    enhanceColorInputs(pane, PALETTE);
    pane.querySelector("#sBg").addEventListener("change", (e) => { pushHistory(); p.bg = e.target.value; relayout(); renderSheetProps(pane); scheduleSave(); });
    pane.querySelector("#sBgReset")?.addEventListener("click", () => { pushHistory(); delete p.bg; relayout(); renderSheetProps(pane); scheduleSave(); });

    const title = pane.querySelector("#sTitle");
    title.addEventListener("change", () => {
      const v = title.value.trim();
      if (!v) { title.value = s.title; return; }
      pushHistory(); s.title = v; renderTitle(); renderAssets(); scheduleSave();
      pane.querySelector(".ho-p-head span").textContent = v;
    });
    pane.querySelector("#sDesc").addEventListener("change", (e) => { pushHistory(); s.description = e.target.value; scheduleSave(); });

    // Espaciado de cuadrícula → gutter real entre celdas.
    pane.querySelector("#sGrid").addEventListener("change", (e) => {
      pushHistory();
      p.grid = e.target.value;
      if (p.grid === "personalizado" && !p.gutterPx) p.gutterPx = 4;
      relayout(); renderSheetProps(pane); scheduleSave();
    });
    pane.querySelector("#sGutter")?.addEventListener("input", (e) => {
      p.gutterPx = Number(e.target.value);
      e.target.previousElementSibling.querySelector("b").textContent = p.gutterPx;
      relayout();
    });
    pane.querySelector("#sGutter")?.addEventListener("change", () => { pushHistory(); scheduleSave(); });

    // Tamaño de hoja → adaptable (responsive) vs personalizado (lienzo fijo).
    pane.querySelector("#sSize").addEventListener("change", (e) => {
      pushHistory();
      p.size = e.target.value;
      if (p.size === "personalizado") { if (!p.cellH) p.cellH = 40; if (!p.cols) p.cols = GRID_COLS; }
      relayout(); renderSheetProps(pane); scheduleSave();
    });
    pane.querySelector("#sCols")?.addEventListener("input", (e) => {
      const next = Number(e.target.value);
      // No reducir columnas por debajo del borde derecho de algún objeto.
      const minNeeded = Math.max(CUSTOM_COLS_MIN, ...(s.objects.map((o) => o.x + o.w)));
      p.cols = Math.max(minNeeded, next);
      if (p.cols !== next) e.target.value = p.cols;
      e.target.previousElementSibling.querySelector("b").textContent = p.cols;
      relayout();
    });
    pane.querySelector("#sCols")?.addEventListener("change", () => { pushHistory(); scheduleSave(); });
    pane.querySelector("#sCellH")?.addEventListener("input", (e) => {
      p.cellH = Number(e.target.value);
      e.target.previousElementSibling.querySelector("b").textContent = p.cellH;
      relayout();
    });
    pane.querySelector("#sCellH")?.addEventListener("change", () => { pushHistory(); scheduleSave(); });

    pane.querySelector("#sSmall").addEventListener("change", (e) => { pushHistory(); p.small = e.target.value; relayout(); scheduleSave(); });

    pane.querySelector("#sExtend").addEventListener("change", (e) => {
      if (!e.target.checked && maxBottom() > GRID_ROWS) {
        e.target.checked = true;
        alert(`Hay objetos por debajo de la fila ${GRID_ROWS}. Muévalos hacia arriba antes de desactivar «Ampliar hoja».`);
        return;
      }
      pushHistory(); p.extend = e.target.checked; relayout(); renderSheetProps(pane); scheduleSave();
    });
  }

  /** «Colores»: tarta, bloques y embudo van por dimensión salvo que se elija «Un solo color»; el resto, al revés (como en Qlik). */
  const byDimOf = (o) => (["pie", "block", "funnel", "wordcloud"].includes(o.type) ? o.props.look?.byDimension !== false : !!o.props.look?.byDimension);

  function renderObjectProps(pane, obj) {
    const def = getType(obj.type);
    // Ejes, líneas de referencia, formas y barra de desplazamiento los dibuja Chart.js: los gráficos HTML
    // (cascada, histograma, caja, distribución…) no los ofrecen para no mostrar opciones sin efecto.
    const cjsAxes = !!def.axes && def.render === "chartjs";
    const p = obj.props;
    const complete = isComplete(def, p);
    const sec = (key, label, content) => `
      <div class="ho-acc ${st.accordion === key ? "open" : ""}">
        <button class="ho-acc-head" data-acc="${key}">${esc(label)}</button>
        ${st.accordion === key ? `<div class="ho-acc-body">${content}</div>` : ""}
      </div>`;
    const sub = (key, label, content) => `
      <div class="ho-sub ${st.sub[key] ? "open" : ""}">
        <button class="ho-sub-head" data-sub="${key}"><span class="ho-caret">${st.sub[key] ? "▾" : "▸"}</span>${esc(label)}</button>
        ${st.sub[key] ? `<div class="ho-sub-body">${content}</div>` : ""}
      </div>`;

    // ---------- Datos ----------
    const itemRow = (kind, item, i) => {
      const r = resolveItem(item);
      const isMeasure = kind === "measure";
      // Tabla dinámica: cada dimensión va en Filas o en Columnas (item.pivot); el rótulo dice dónde.
      const pvDim = def.type === "pivot" && !isMeasure;
      const role = pvDim ? (pivotPlace(item, i) === "col" ? "Columna" : "Fila") : roleLabel(def, isMeasure ? "measures" : "dims", i);
      const mv = (def.type === "table" || def.type === "pivot") && !isMeasure && p.dims.length > 1;
      return `
        <details class="ho-item" data-kind="${kind}" data-i="${i}">
          <summary><span class="ho-item-grip" data-grip title="Arrastrar para reordenar">⋮⋮</span><span class="ho-item-role">${esc(role)}</span><span class="ho-item-name ${r ? "" : "err"}">${esc(itemLabel(item))}</span>${mv ? `<span class="ho-item-mv"><button type="button" class="ho-mini" data-item-up title="${pvDim ? "Subir (nivel exterior)" : "Subir (columna a la izquierda)"}" ${i === 0 ? "disabled" : ""}>▲</button><button type="button" class="ho-mini" data-item-down title="${pvDim ? "Bajar (nivel interior)" : "Bajar (columna a la derecha)"}" ${i === p.dims.length - 1 ? "disabled" : ""}>▼</button></span>` : ""}</summary>
          <div class="ho-item-body">
            ${item.source === "master" ? `<p class="ho-p-hint">Guardada en Medidas y dimensiones${r ? "" : " · eliminada: quítela o reemplácela"}.</p>` : ""}
            ${item.source === "expr" ? `<p class="ho-p-hint">Expresión: <code>${esc(item.expression)}</code></p>` : ""}
            <div class="ho-p-field"><label class="ho-p-label">Etiqueta</label><input data-item-label value="${esc(item.label || "")}" placeholder="${esc(defaultLabel(item))}" /></div>
            ${pvDim ? `<div class="ho-p-field"><label class="ho-p-label">Ubicación</label>
              <select data-item-pivot><option value="row" ${pivotPlace(item, i) === "row" ? "selected" : ""}>Filas</option><option value="col" ${pivotPlace(item, i) === "col" ? "selected" : ""}>Columnas</option></select></div>` : ""}
            ${isMeasure && (item.source === "field" || simpleAggExpr(item)) ? `
              <div class="ho-p-field"><label class="ho-p-label">Agregación</label>
                <select data-item-agg>${Object.entries(AGG_NAME).map(([k, v]) => `<option value="${k}" ${(item.agg || simpleAggExpr(item)?.agg || "sum") === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>` : ""}
            ${isMeasure ? `
              <div class="ho-p-field"><label class="ho-p-label">Modificador</label>
                <select data-item-mod>
                  <option value="" ${!item.modifier ? "selected" : ""}>Ninguno</option>
                  <option value="acc" ${item.modifier === "acc" ? "selected" : ""}>Acumulado</option>
                  <option value="diff" ${item.modifier === "diff" ? "selected" : ""}>Diferencia</option>
                  <option value="movavg" ${item.modifier === "movavg" ? "selected" : ""}>Media móvil</option>
                </select></div>
              ${fmtField(item, "measure")}
              <div class="ho-p-field"><label class="ho-p-label">Mostrar medida si (expresión)</label>
                <div class="ho-fx-input"><input data-item-showif value="${esc(item.showIf || "")}" placeholder="p. ej. Sum(Ventas) > 0" /></div></div>
              <label class="ho-check"><input type="checkbox" data-item-trend ${item.trend ? "checked" : ""}/> Mostrar línea de tendencia</label>
              ${item.trend ? `<div class="ho-p-field"><label class="ho-p-label">Tipo de tendencia</label>
                <select data-item-trendtype>
                  <option value="linear" ${!item.trendType || item.trendType === "linear" ? "selected" : ""}>Lineal</option>
                  <option value="avg" ${item.trendType === "avg" ? "selected" : ""}>Media</option>
                </select></div>` : ""}` : ""}
            ${!isMeasure ? fmtField(item, "dimension") : ""}
            ${!isMeasure && i === 0 && p.measures?.length && def.type !== "pivot" ? limitField(item, p) : ""}
            ${item.source === "field" ? `<p class="ho-p-hint">Campo: <code>${esc(item.field)}</code> · tabla <code>${esc(item.table)}</code></p>` : ""}
            <button class="ho-btn danger small" data-item-del>Eliminar</button>
          </div>
        </details>`;
    };
    // Fila de un ítem alternativo (más simple: etiqueta + quitar + promover).
    const altRow = (kind, item, i) => `
      <div class="ho-alt" data-alt-kind="${kind}" data-alt-i="${i}">
        <span class="ho-alt-name ${resolveItem(item) ? "" : "err"}">${esc(itemLabel(item))}</span>
        ${def.type === "table" && kind === "dimension" && p.dims.length < def.roles.dims.max ? `<button class="ho-mini" data-alt-col title="Convertir en columna de la tabla">＋ columna</button>` : ""}
        <button class="ho-mini" data-alt-use title="Usar ahora (intercambiar con la principal)">⇄</button>
        <button class="ho-mini" data-alt-del title="Quitar alternativa">✕</button>
      </div>`;

    const roleBlock = (kind, title) => {
      const key = kind === "measure" ? "measures" : "dims";
      const altKey = kind === "measure" ? "altMeasures" : "altDims";
      const r = def.roles[key];
      if (!r || r.max === 0) return "";
      const list = p[key];
      const alts = p[altKey] || [];
      // Las alternativas permiten que quien analiza intercambie dimensión/medida
      // en vivo sin editar la hoja (igual que Qlik). Disponibles cuando el rol
      // ya tiene al menos un ítem principal.
      const canAlt = !def.noData && list.length > 0;
      return `
        <div class="ho-role-block">
          <div class="ho-role-title">${title}</div>
          ${list.map((it, i) => itemRow(kind, it, i)).join("")}
          ${list.length < r.max ? `<div class="ho-role-label">${esc(roleLabel(def, key, list.length))}</div><button class="ho-add-btn" data-add-kind="${kind}">Añadir</button>` : ""}
          ${def.type === "table" && kind === "measure" && !list.length ? `<p class="ho-p-hint">Opcional. Sin medidas, la tabla muestra las combinaciones distintas de las dimensiones.</p>` : ""}
          ${canAlt ? `
            <div class="ho-alt-block">
              <div class="ho-role-sublabel">${kind === "measure" ? "Medidas alternativas" : "Dimensiones alternativas"}</div>
              ${alts.map((it, i) => altRow(kind, it, i)).join("")}
              <button class="ho-add-btn ghost" data-add-alt="${kind}">Añadir alternativa</button>
              <p class="ho-p-hint">${def.type === "table" && kind === "dimension" ? "Opcional. No son columnas: para mostrar más dimensiones a la vez use «Añadir» en Dimensiones. " : ""}Quien analice la hoja podrá intercambiarlas desde el menú del objeto.</p>
            </div>` : ""}
        </div>`;
    };
    const filtersBlock = def.noData ? "" : `
      <div class="ho-role-block">
        <div class="ho-role-title">Filtros</div>
        ${(p.filters || []).map((f, i) => `
          <div class="ho-filter-chip"><span><strong>${esc(f.field)}</strong>: ${esc(f.values.slice(0, 3).map(fmt).join(", "))}${f.values.length > 3 ? ` +${f.values.length - 3}` : ""}</span>
            <button class="ho-mini" data-filter-edit="${i}" title="Editar">✎</button><button class="ho-mini" data-filter-del="${i}" title="Quitar">✕</button></div>`).join("")}
        <button class="ho-add-btn" data-add-filter ${complete ? "" : "disabled"}>Añadir</button>
      </div>`;
    const datos = def.ml ? `<div id="mlDatos"><p class="ho-p-hint">Cargando experimentos de ML…</p></div>`
      : isContainer(obj.type) ? containerPropsHtml(obj, containerHelpers(obj))
      : def.noData ? `<p class="ho-p-hint">Este objeto no usa datos.</p>` : `${roleBlock("dimension", "Dimensiones")}${roleBlock("measure", "Medidas")}${filtersBlock}${directNoteHtml(obj)}`;

    // ---------- Ordenar ----------
    const sort = p.sort || { by: "auto", dir: "asc" };
    const ordenar = !complete || def.noData || obj.type === "kpi" || obj.type === "filterpane"
      ? `<p class="ho-p-none">No hay datos</p>`
      : `
        <div class="ho-p-field"><label class="ho-p-label">Ordenar por</label>
          <select id="pSortBy">
            <option value="auto" ${sort.by === "auto" ? "selected" : ""}>Automático (fechas y números de menor a mayor)</option>
            <option value="dim" ${sort.by === "dim" ? "selected" : ""}>${esc(itemLabel(p.dims[0] || {}))} (dimensión)</option>
            ${p.measures.length || obj.type !== "table" ? `<option value="measure" ${sort.by === "measure" ? "selected" : ""}>${esc(itemLabel(p.measures[0] || {}))} (medida)</option>` : ""}
          </select></div>
        ${sort.by !== "auto" ? `<div class="ho-seg">
          <button class="${sort.dir === "asc" ? "on" : ""}" data-sort-dir="asc">${sort.by === "dim" ? "A → Z" : "Ascendente"}</button>
          <button class="${sort.dir === "desc" ? "on" : ""}" data-sort-dir="desc">${sort.by === "dim" ? "Z → A" : "Descendente"}</button></div>` : ""}`;

    // ---------- Módulos adicionales ----------
    const refs = p.addons?.refLines || [];
    const modulos = def.noData || obj.type === "filterpane" || obj.type === "kpi"
      ? `<p class="ho-p-none">Este objeto no admite módulos adicionales.</p>`
      : sub("manejo", "Manejo de datos", `
          <p class="ho-p-hint">Para mostrar solo el Top N o los valores mayores o menores que un número, abre la dimensión en «Datos» → «Limitación».</p>
          <label class="ho-check"><input type="checkbox" id="pIncludeZero" ${p.addons?.includeZero !== false ? "checked" : ""}/> Incluir valores cero</label>
          <p class="ho-p-hint">Si lo desactivas, se ocultan las dimensiones cuyo valor de medida es 0 o nulo.</p>
          <div class="ho-p-field"><label class="ho-p-label" for="pCalcCond">Condición de cálculo (expresión)</label>
            <div class="ho-fx-input"><input id="pCalcCond" value="${esc(p.addons?.calcCond || "")}" placeholder="p. ej. Count(Pedido) > 10" /></div></div>
          <div class="ho-p-field"><label class="ho-p-label" for="pCalcMsg">Mensaje mostrado</label>
            <input id="pCalcMsg" value="${esc(p.addons?.calcMsg || "")}" placeholder="Condición de cálculo no cumplida" /></div>
          <p class="ho-p-hint">Si la condición no se cumple, el objeto muestra el mensaje en vez de los datos.</p>`) +
        (cjsAxes ? sub("reflines", "Líneas de referencia", `
          <div class="ho-role-sublabel">Líneas de referencia (valor)</div>
          ${refs.map((r, i) => `
            <div class="ho-ref"><input type="color" value="${esc(r.color || "#A12D36")}" data-ref-color="${i}" title="Color" />
              <input data-ref-label="${i}" value="${esc(r.label || "")}" placeholder="Etiqueta" />
              <input data-ref-value="${i}" type="number" value="${esc(r.value)}" placeholder="Valor" />
              <select data-ref-show="${i}" title="Texto de la línea" aria-label="Texto de la línea">
                <option value="both" ${!r.show || r.show === "both" ? "selected" : ""}>Etiqueta y valor</option>
                <option value="label" ${r.show === "label" ? "selected" : ""}>Solo etiqueta</option>
                <option value="value" ${r.show === "value" ? "selected" : ""}>Solo valor</option></select>
              <button class="ho-mini" data-ref-del="${i}" title="Quitar">✕</button></div>`).join("")}
          <button class="ho-add-btn" data-ref-add>Añadir línea de referencia</button>
          <div class="ho-role-sublabel">Líneas de referencia por dimensión</div>
          ${(p.addons?.dimRefLines || []).map((r, i) => `
            <div class="ho-ref"><input type="color" value="${esc(r.color || "#216477")}" data-dimref-color="${i}" title="Color" />
              <input data-dimref-label="${i}" value="${esc(r.label || "")}" placeholder="Etiqueta" />
              <input data-dimref-value="${i}" value="${esc(r.value || "")}" placeholder="Valor de dimensión" />
              <button class="ho-mini" data-dimref-del="${i}" title="Quitar">✕</button></div>`).join("")}
          <button class="ho-add-btn" data-dimref-add>Añadir línea por dimensión</button>`) : "") +
        (!cjsAxes ? "" : sub("formas", "Formas", `
          ${(p.addons?.shapes || []).map((s, i) => `
            <div class="ho-ref"><select data-shape-kind="${i}">
                <option value="rect" ${s.kind === "rect" ? "selected" : ""}>Rectángulo</option>
                <option value="band" ${s.kind === "band" ? "selected" : ""}>Banda</option></select>
              <input type="color" value="${esc(s.color || "#E2C36E")}" data-shape-color="${i}" title="Color" />
              <input data-shape-from="${i}" type="number" value="${esc(s.from ?? "")}" placeholder="Desde" />
              <input data-shape-to="${i}" type="number" value="${esc(s.to ?? "")}" placeholder="Hasta" />
              <button class="ho-mini" data-shape-del="${i}" title="Quitar">✕</button></div>`).join("")}
          <button class="ho-add-btn" data-shape-add>Añadir forma</button>
          <p class="ho-p-hint">Resalta un rango de valores con una banda o rectángulo de color.</p>`));

    // ---------- Aspecto ----------
    const look = p.look;
    const seg = (key, opts) => `<div class="ho-seg">${opts.map(([v, l]) => `<button class="${String(look[key]) === String(v) ? "on" : ""}" data-look="${key}" data-val="${v}">${l}</button>`).join("")}</div>`;
    const pres = [];
    (def.presentation || []).forEach((k) => {
      if (k === "barMode") pres.push(seg("barMode", [["grouped", "Agrupado"], ["stacked", "Apilado"]]));
      if (k === "orientation") pres.push(seg("orientation", [["vertical", "Vertical"], ["horizontal", "Horizontal"]]));
      if (k === "lineStyle") pres.push(seg("lineStyle", [["line", "Línea"], ["area", "Área"]]));
      if (k === "donut") pres.push(seg("donut", [["false", "Tarta"], ["true", "Dona"]]));
      if (k === "kpiAlign") pres.push(`<div class="ho-p-label">Alineación</div>` + seg("kpiAlign", [["left", "Izquierda"], ["center", "Centro"], ["right", "Derecha"]]));
      if (k === "textAlign") pres.push(`<div class="ho-p-label">Alineación</div>` + seg("textAlign", [["left", "Izquierda"], ["center", "Centro"], ["right", "Derecha"]]));
      if (k === "missing") pres.push(`<div class="ho-p-field"><label class="ho-p-label">Valores perdidos</label><select data-look-sel="missing">
          <option value="gaps" ${look.missing === "gaps" ? "selected" : ""}>Mostrar como huecos</option>
          <option value="connect" ${look.missing === "connect" ? "selected" : ""}>Mostrar como conexiones</option>
          <option value="zero" ${look.missing === "zero" ? "selected" : ""}>Mostrar como ceros</option></select></div>`);
      if (k === "points") pres.push(`<label class="ho-check"><input type="checkbox" data-look-chk="points" ${look.points ? "checked" : ""}/> Mostrar puntos de datos</label>`);
      if (k === "mlLegend") pres.push(`<label class="ho-check"><input type="checkbox" data-look-chk="legend" ${look.legend !== false ? "checked" : ""}/> Mostrar leyenda</label>
        <label class="ho-check"><input type="checkbox" data-look-chk="tooltip" ${look.tooltip !== false ? "checked" : ""}/> Mostrar información al pasar el cursor</label>`);
      if (k === "mlPalette") pres.push(`<div class="ho-p-field"><label class="ho-p-label">Paleta de colores</label><select data-look-sel="mlPalette">
          <option value="datasense" ${look.mlPalette !== "sense" ? "selected" : ""}>ZENTRA (azul, verde, ocre…)</option>
          <option value="sense" ${look.mlPalette === "sense" ? "selected" : ""}>Sense (verde, azul, naranja…)</option></select></div>`);
      if (k === "waterfall") {
        // Como el Waterfall de Qlik: colores de subida / bajada / total, subtotales intermedios y barra de total final.
        const wc = (key, label, d0) => `<div class="ho-st-cell"><label class="ho-p-label">${label}</label><div class="ho-st-color">
          <input type="color" data-look-txt="${key}" value="${esc(normHex(look[key]) || d0)}" title="${label}" />
          ${look[key] ? `<button class="ho-mini" data-look-reset="${key}" title="Volver al color automático">↺</button>` : ""}</div></div>`;
        pres.push(`<div class="ho-p-label">Colores de las barras</div><div class="ho-st-row">${wc("wfUp", "Subida", "#3d9a6b")}${wc("wfDown", "Bajada", "#c0504d")}${wc("wfTotalColor", "Total", normHex(themeColor(look.color)) || "#123B4A")}</div>
          <label class="ho-check"><input type="checkbox" data-look-chk="wfTotal" ${look.wfTotal !== false ? "checked" : ""}/> Mostrar barra de total final</label>
          <div class="ho-p-field"><label class="ho-p-label" for="pWfSub">Subtotales después de (valores separados por coma)</label>
            <input id="pWfSub" data-look-txt="wfSubtotals" value="${esc(look.wfSubtotals || "")}" placeholder="p. ej. Norte, Sur" /></div>
          <div class="ho-p-field"><label class="ho-p-label">Título del eje X</label><input data-look-txt="xTitle" value="${esc(look.xTitle || "")}" /></div>
          <div class="ho-p-field"><label class="ho-p-label">Título del eje Y</label><input data-look-txt="yTitle" value="${esc(look.yTitle || "")}" /></div>`);
      }
      if (k === "mekko") pres.push(`<div class="ho-p-field"><label class="ho-p-label">Título del eje X</label><input data-look-txt="xTitle" value="${esc(look.xTitle || "")}" /></div>
          <p class="ho-p-hint">Ancho de cada columna: la segunda medida o, si no hay, el total de la columna. Cada columna se apila al 100 % por la segunda dimensión.</p>`);
      if (k === "totals") pres.push(`<label class="ho-check"><input type="checkbox" data-look-chk="totals" ${look.totals !== false ? "checked" : ""}/> Mostrar totales (calculados por el motor)</label>`);
    });
    // Presentación común a los gráficos con datos (etiquetas de valores, barra
    // de desplazamiento y espaciado), independientes del tipo concreto.
    if (!def.noData && obj.type !== "filterpane" && obj.type !== "kpi") {
      // Etiquetas de valores: Chart.js (apagadas por defecto) y bloques/embudo (encendidas por defecto).
      const vlDefOn = ["block", "funnel", "waterfall", "variance", "mekko"].includes(obj.type);
      if (def.render === "chartjs" || vlDefOn) {
        pres.push(`<label class="ho-check"><input type="checkbox" data-look-chk="valueLabels" ${(vlDefOn ? look.valueLabels !== false : look.valueLabels) ? "checked" : ""}/> Mostrar etiquetas de valores</label>`);
      }
      if (cjsAxes) {
        pres.push(`<label class="ho-check"><input type="checkbox" data-look-chk="scrollbar" ${look.scrollbar ? "checked" : ""}/> Barra de desplazamiento</label>`);
      }
      pres.push(`<div class="ho-p-field"><label class="ho-p-label">Tamaño de letra</label>
        <select data-look-sel="fontSize">
          <option value="small" ${look.fontSize === "small" ? "selected" : ""}>Pequeña</option>
          <option value="normal" ${!look.fontSize || look.fontSize === "normal" ? "selected" : ""}>Normal</option>
          <option value="large" ${look.fontSize === "large" ? "selected" : ""}>Grande</option>
        </select></div>`);
      pres.push(`<div class="ho-p-field"><label class="ho-p-label">Espaciado y relleno</label>
        <select data-look-sel="padding">
          <option value="normal" ${!look.padding || look.padding === "normal" ? "selected" : ""}>Normal</option>
          <option value="compact" ${look.padding === "compact" ? "selected" : ""}>Compacto</option>
          <option value="spacious" ${look.padding === "spacious" ? "selected" : ""}>Amplio</option>
        </select></div>`);
    }
    const aspecto =
      sub("general", "General", `
        ${toggle("pShowTitles", "Mostrar títulos", p.showTitles !== false)}
        ${fxInput("pTitle", "Título", p.title, { styleLink: def.noData ? "" : "title" })}
        ${fxInput("pSubtitle", "Subtítulo", p.subtitle, { styleLink: def.noData ? "" : "subtitle" })}
        ${fxInput("pFootnote", "Nota a pie de página", p.footnote)}
        ${obj.type === "text" ? `<div class="ho-p-field"><label class="ho-p-label" for="pText">Texto</label><textarea id="pText" rows="5">${esc(p.text || "")}</textarea></div>` : ""}
        ${toggle("pShowDetails", "Mostrar detalles", p.showDetails !== false, "Permite a los usuarios ver las dimensiones y medidas del objeto.")}
        ${def.noData ? "" : toggle("pHoverMenu", "Menú activable", p.hoverMenu !== false, "Muestra el menú de acciones del objeto al pasar el cursor.")}
        ${def.noData ? "" : toggle("pDisclaimerOn", "Mostrar exención de responsabilidad", !!p.disclaimerOn)}
        ${!def.noData && p.disclaimerOn ? `<div class="ho-p-field"><label class="ho-p-label" for="pDisclaimer">Texto de exención</label><textarea id="pDisclaimer" rows="2">${esc(p.disclaimer || "")}</textarea></div>` : ""}`) +
      (pres.length ? sub("presentacion", "Presentación", pres.join("")) : "") +
      // Las tablas y el organigrama no usan el color del objeto ni leyenda: sin esta sección.
      (def.noData || ["table", "pivot", "annotationtable", "orgchart"].includes(obj.type) ? "" : sub("colores", "Colores y leyenda", `
        ${def.palette ? `<div class="ho-p-field"><label class="ho-p-label" for="pColorBy">Colores</label><select id="pColorBy">
          <option value="single" ${!byDimOf(obj) ? "selected" : ""}>Un solo color</option>
          <option value="dimension" ${byDimOf(obj) ? "selected" : ""}>Por dimensión</option></select></div>` : ""}
        ${!def.palette || !byDimOf(obj) ? `<div class="ho-p-field"><label class="ho-p-label">Color</label>
          <input type="color" id="pColor" value="${esc(normHex(themeColor(look.color)) || PALETTE[0])}" title="Color" /></div>` : ""}
        ${def.palette || def.legend ? `<div class="ho-p-field"><label class="ho-p-label">${def.palette && byDimOf(obj) ? "Paleta" : "Paleta (cuando hay varias medidas)"}</label><select data-look-sel="palette">
          ${Object.entries(PALETTES).map(([k, v]) => `<option value="${k}" ${(look.palette || "protheo") === k ? "selected" : ""}>${esc(v.label)}</option>`).join("")}</select>
          <div class="ho-colors">${PALETTES[look.palette || "protheo"]?.colors.slice(0, 10).map((c) => `<span class="ho-swatch" style="background:${c};cursor:default" title="${c}"></span>`).join("") || ""}</div></div>` : ""}
        ${def.legend ? `${toggle("pLegend", "Mostrar leyenda", look.legend !== false)}
          <div class="ho-p-field"><label class="ho-p-label">Posición de la leyenda</label><select data-look-sel="legendPos">
            ${[["auto", "Automático"], ["right", "Derecha"], ["bottom", "Abajo"], ["left", "Izquierda"], ["top", "Arriba"]].map(([v, l]) => `<option value="${v}" ${(look.legendPos || "auto") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>` : ""}`)) +
      (def.noData ? "" : sub("estilos", "Estilos", stylesPane(look, obj, def))) +
      (cjsAxes ? sub("ejex", "Eje X", `
          <label class="ho-check"><input type="checkbox" data-look-chk="xLabels" ${look.xLabels !== false ? "checked" : ""}/> Mostrar etiquetas</label>
          <label class="ho-check"><input type="checkbox" data-look-chk="xGrid" ${look.xGrid === true ? "checked" : ""}/> Mostrar cuadrícula</label>
          <div class="ho-p-field"><label class="ho-p-label">Título del eje</label><input data-look-txt="xTitle" value="${esc(look.xTitle || "")}" /></div>`) +
        sub("ejey", "Eje Y", `
          <label class="ho-check"><input type="checkbox" data-look-chk="yLabels" ${look.yLabels !== false ? "checked" : ""}/> Mostrar etiquetas</label>
          <label class="ho-check"><input type="checkbox" data-look-chk="yGrid" ${look.yGrid !== false ? "checked" : ""}/> Mostrar cuadrícula</label>
          <div class="ho-p-field"><label class="ho-p-label">Título del eje</label><input data-look-txt="yTitle" value="${esc(look.yTitle || "")}" /></div>
          <div class="ho-st-row"><div class="ho-st-cell"><label class="ho-p-label">Mínimo</label><input type="number" data-look-txt="yMin" value="${esc(look.yMin ?? "")}" placeholder="Auto" /></div>
            <div class="ho-st-cell"><label class="ho-p-label">Máximo</label><input type="number" data-look-txt="yMax" value="${esc(look.yMax ?? "")}" placeholder="Auto" /></div></div>
          <p class="ho-p-hint">Rango del eje de valores. Déjalo vacío para que sea automático.</p>`) : "") +
      // Solo Chart.js tiene tooltip configurable; los gráficos HTML muestran siempre el valor en el title del elemento.
      (def.noData || def.render !== "chartjs" ? "" : sub("tooltip", "Información sobre herramientas", `
        <label class="ho-check"><input type="checkbox" data-look-chk="tooltip" ${look.tooltip !== false ? "checked" : ""}/> Mostrar información al pasar el cursor</label>`));

    // Objetos interactivos del cuadro de mando: su configuración propia va primero y abierta al seleccionarlos.
    const isDash = DASH_TYPES.has(obj.type);
    if (isDash && st.dashAccFor !== obj.id) { st.dashAccFor = obj.id; st.accordion = "objeto"; }
    pane.innerHTML = `
      <div class="ho-p-head">${typeIcon(def.icon)}<span>${esc(def.label)}</span></div>
      ${(() => { const up = findChild(st.sheet.objects, obj.id); return up ? `<button type="button" class="ho-add-btn ghost ho-up-parent" data-up-parent="${esc(up.parent.id)}">◂ Volver a «${esc(getType(up.parent.type)?.label || "contenedor")}»</button>` : ""; })()}
      ${DASH_TYPES.has(obj.type) ? sec("objeto", "Configuración", dashPanel(obj, def, dashHost)) : ""}
      ${sec("datos", "Datos", datos)}
      ${sec("ordenar", "Ordenar", ordenar)}
      ${sec("modulos", "Módulos adicionales", modulos)}
      ${def.render === "extension" ? sec("extprops", "Opciones de la extensión", `<div id="hoExtProps"><p class="ho-p-hint">Cargando opciones…</p></div>`) : ""}
      ${sec("aspecto", "Aspecto", aspecto)}`;

    wireObjectProps(pane, obj, def);
  }

  /** Aspecto → Estilos (como en Qlik): fuente, fondo y tamaño/color de cada texto del objeto. */
  function stylesPane(look, obj, def) {
    const FONTS = [["auto", "Predeterminada"], ["Segoe UI", "Segoe UI"], ["Arial", "Arial"], ["Verdana", "Verdana"], ["Tahoma", "Tahoma"],
      ["Trebuchet MS", "Trebuchet MS"], ["Calibri", "Calibri"], ["Georgia", "Georgia"], ["Times New Roman", "Times New Roman"], ["Courier New", "Courier New"]];
    const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32];
    const size = (key, label, sizes = SIZES) => `<div class="ho-st-cell"><label class="ho-p-label">${label}</label><select data-look-sel="${key}">
      <option value="" ${!look[key] ? "selected" : ""}>Auto</option>${sizes.map((n) => `<option value="${n}" ${Number(look[key]) === n ? "selected" : ""}>${n} px</option>`).join("")}</select></div>`;
    const color = (key, label, def0) => `<div class="ho-st-cell"><label class="ho-p-label">${label}</label><div class="ho-st-color">
      <input type="color" data-look-txt="${key}" value="${esc(normHex(look[key]) || def0)}" title="${label}" />
      ${look[key] ? `<button class="ho-mini" data-look-reset="${key}" title="Volver al color automático">↺</button>` : ""}</div></div>`;
    const row = (title, inner) => `<div class="ho-st-group"><div class="ho-st-title">${title}</div><div class="ho-st-row">${inner}</div></div>`;
    const isKpi = obj.type === "kpi", isTable = obj.type === "table" || obj.type === "pivot";
    // Solo los estilos que el render aplica: ejes, etiquetas de valores y leyenda son de Chart.js; la tabla simple usa
    // «Texto de las celdas» y «Cabecera». El resto de gráficos HTML escala con Presentación → Tamaño de letra.
    const cjs = def.render === "chartjs";
    const svgAx = ["waterfall", "variance", "mekko"].includes(obj.type);   // dibujan sus ejes en SVG con estos mismos estilos
    return `
      <div class="ho-p-field"><label class="ho-p-label">Tipo de letra</label><select data-look-sel="fontFamily">
        ${FONTS.map(([v, l]) => `<option value="${v}" ${(look.fontFamily || "auto") === v ? "selected" : ""} style="font-family:${v === "auto" ? "inherit" : v}">${l}</option>`).join("")}</select></div>
      ${row("Título", size("titleSize", "Tamaño") + color("titleColor", "Color", "#10253B") + `<div class="ho-st-cell"><label class="ho-p-label">Estilo</label><select data-look-sel="titleWeight">
        <option value="" ${!look.titleWeight ? "selected" : ""}>Auto</option><option value="400" ${look.titleWeight === "400" ? "selected" : ""}>Normal</option><option value="700" ${look.titleWeight === "700" ? "selected" : ""}>Negrita</option></select></div>`
        + `<div class="ho-st-cell"><label class="ho-p-label">Alineación</label><select data-look-sel="titleAlign">
        ${[["", "Auto"], ["left", "Izquierda"], ["center", "Centro"], ["right", "Derecha"]].map(([v, l]) => `<option value="${v}" ${(look.titleAlign || "") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>`)}
      ${row("Subtítulo y nota al pie", size("subtitleSize", "Tamaño") + color("subtitleColor", "Color", "#536C78"))}
      ${isKpi ? row("Valor del KPI", size("kpiSize", "Tamaño", [16, 20, 24, 28, 32, 36, 40, 48, 56, 64, 72])) : ""}
      ${(cjs && (def.axes || obj.type === "radar")) || svgAx || isKpi || obj.type === "table" ? row(isTable ? "Texto de las celdas" : isKpi ? "Etiqueta de la medida" : "Etiquetas de los ejes", size("axisLabelSize", "Tamaño") + color("axisLabelColor", "Color", "#334155")) : ""}
      ${(def.axes && cjs) || svgAx || obj.type === "table" ? row(isTable ? "Cabecera" : "Títulos de los ejes", size("axisTitleSize", "Tamaño") + color("axisTitleColor", "Color", "#334155")) : ""}
      ${cjs || svgAx ? row("Etiquetas de valores", size("valueLabelSize", "Tamaño") + color("valueLabelColor", "Color", "#334155")) : ""}
      ${def.legend && cjs ? row("Leyenda", size("legendSize", "Tamaño") + color("legendColor", "Color", "#334155")) : ""}
      ${row("Fondo del objeto", color("bgColor", "Color", "#ffffff"))}`;
  }

  /** Datos de un gráfico ML: tipo de gráfico, experimento y ejecución (filtrados por compatibilidad). */
  async function wireMlDatos(pane, obj) {
    const box = pane.querySelector("#mlDatos");
    if (!box) return;
    let exps;
    try { exps = await mlExperiments(); } catch (e) { box.innerHTML = `<p class="ho-p-hint">No se pudieron cargar los experimentos: ${esc(e.message)}</p>`; return; }
    if (!pane.contains(box) || st.selectedId !== obj.id) return;
    const ref = obj.props.ml || {};
    const fitting = (e) => e.runs.filter((r) => runMatches(obj.type, r) || r.id === ref.runId);
    const expOpts = exps.filter((e) => fitting(e).length || e.id === ref.experimentId);
    const cur = exps.find((e) => e.id === ref.experimentId) || expOpts[0];
    const runs = cur ? fitting(cur) : [];
    const nf = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 });
    const runLabel = (r) => `${algoName(r.algorithm)}${r.label ? " · " + r.label : ""}${r.metric_name && r.metric_value != null ? ` — ${r.metric_name} ${nf.format(r.metric_value)}` : ""}`;
    box.innerHTML = `
      <div class="ho-p-field"><label class="ho-p-label" for="mlType">Gráfico de ML</label>
        <select id="mlType">${ML_FAMILIES.map((f) => {
          const vs = ML_VIEWS.filter((v) => v.fam === f.key);
          return vs.length ? `<optgroup label="${esc(f.label)}">${vs.map((v) => `<option value="${v.type}" ${v.type === obj.type ? "selected" : ""}>${esc(v.label)}</option>`).join("")}</optgroup>` : "";
        }).join("")}</select></div>
      <div class="ho-p-field"><label class="ho-p-label" for="mlExp">Experimento</label>
        <select id="mlExp" ${expOpts.length ? "" : "disabled"}>${expOpts.length ? expOpts.map((e) => `<option value="${esc(e.id)}" ${cur && e.id === cur.id ? "selected" : ""}>${esc(e.name)}${e.app_id !== ctx.appId ? ` · ${esc(e.app_name || "otra app")}` : ""}</option>`).join("") : `<option value="">Sin experimentos compatibles</option>`}</select></div>
      <div class="ho-p-field"><label class="ho-p-label" for="mlRunSel">Ejecución</label>
        <select id="mlRunSel" ${runs.length ? "" : "disabled"}>${runs.length ? `${ref.runId && runs.some((r) => r.id === ref.runId) ? "" : `<option value="">Elegir ejecución…</option>`}${runs.map((r) => `<option value="${esc(r.id)}" ${r.id === ref.runId ? "selected" : ""}>${esc(runLabel(r))}</option>`).join("")}` : `<option value="">—</option>`}</select></div>
      ${expOpts.length ? "" : `<p class="ho-p-hint">No hay ejecuciones guardadas que sirvan para este gráfico. Entrena un modelo en <a href="experimentos.html" target="_blank" rel="noopener">Experimentos de ML</a>.</p>`}
      <p class="ho-p-hint">${esc(getMlView(obj.type)?.desc || "")}</p>
      <div class="mlv-p-actions">
        ${ref.experimentId ? `<a class="ho-add-btn mlv-open" href="experimento.html?id=${encodeURIComponent(ref.experimentId)}" target="_blank" rel="noopener">Abrir experimento ↗</a>` : ""}
        <button class="ho-add-btn" id="mlRefresh" type="button" title="Vuelve a leer experimentos y resultados">Recargar</button>
      </div>`;

    const setRef = (experimentId, runId) => { updateObjProps(obj, (p) => { p.ml = runId ? { experimentId, runId } : null; }); renderProps(); };
    box.querySelector("#mlType").addEventListener("change", async (e) => {
      const oldDef = getType(obj.type), nt = e.target.value;
      pushHistory();
      obj.type = nt;
      if (!obj.props.title || obj.props.title === oldDef?.label) obj.props.title = getType(nt).label;
      const curRun = cur?.runs.find((r) => r.id === obj.props.ml?.runId);
      if (!curRun || !runMatches(nt, curRun)) obj.props.ml = await mlDefaultRef(nt);
      renderContent(obj); renderProps(); scheduleSave();
    });
    box.querySelector("#mlExp")?.addEventListener("change", (e) => {
      const ex = exps.find((x) => x.id === e.target.value);
      const run = ex?.runs.find((r) => runMatches(obj.type, r));
      setRef(ex?.id, run?.id);
    });
    box.querySelector("#mlRunSel")?.addEventListener("change", (e) => setRef(cur?.id, e.target.value));
    box.querySelector("#mlRefresh").addEventListener("click", () => {
      mlCache.clear(); mlExpsP = null;
      st.sheet.objects.filter((o) => isMlType(o.type)).forEach((o) => renderContent(o));
      renderProps();
    });
  }

  function wireObjectProps(pane, obj, def) {
    const p = obj.props;
    const rerenderPane = () => renderProps();
    pane.querySelectorAll("[data-acc]").forEach((b) => b.addEventListener("click", () => {
      st.accordion = st.accordion === b.dataset.acc ? "" : b.dataset.acc;
      rerenderPane();
    }));
    pane.querySelectorAll("[data-sub]").forEach((b) => b.addEventListener("click", () => {
      st.sub[b.dataset.sub] = !st.sub[b.dataset.sub];
      rerenderPane();
    }));
    if (def.ml) wireMlDatos(pane, obj);
    if (DASH_TYPES.has(obj.type)) wireDashPanel(pane, obj, def, dashHost);
    if (isContainer(obj.type)) wireContainerProps(pane, obj, containerHelpers(obj));
    // Extensiones: su panel de propiedades (definition) se interpreta y se muestra en «Opciones de la extensión».
    // Cada cambio se guarda en props.extProps (por ref) y repinta el objeto, sin tocar el resto del panel.
    if (def.render === "extension" && def.ext) {
      const host = pane.querySelector("#hoExtProps");
      if (host) {
        loadModule(def.ext).then((mod) => {
          if (!pane.isConnected) return;
          renderExtensionProps(host, mod, obj.props, () => {
            updateObjProps(obj, () => {}, { rerender: false, history: true });
            clearTimeout(host._extT); host._extT = setTimeout(() => renderContent(obj), 200);
          });
        }).catch((e) => { host.innerHTML = `<p class="ho-p-hint err">No se pudieron cargar las opciones: ${esc(e.message)}</p>`; });
      }
    }
    pane.querySelector("[data-up-parent]")?.addEventListener("click", (e) => select(e.currentTarget.dataset.upParent));

    // Datos
    pane.querySelectorAll("[data-add-kind]").forEach((b) => b.addEventListener("click", () => openCatalog(b, obj.id, b.dataset.addKind)));
    pane.querySelectorAll(".ho-item").forEach((d) => {
      const kind = d.dataset.kind;
      const i = Number(d.dataset.i);
      const list = kind === "measure" ? p.measures : p.dims;
      d.querySelector("[data-item-label]")?.addEventListener("change", (e) => {
        updateObjProps(obj, () => { list[i].label = e.target.value.trim(); });
        rerenderPane();
      });
      d.querySelector("[data-item-agg]")?.addEventListener("change", (e) => {
        updateObjProps(obj, () => {
          const it = list[i], agg = e.target.value;
          // Expresión simple Sum([campo]): se reescribe la función para que la expresión y el cálculo coincidan.
          const sx = simpleAggExpr(it);
          if (sx) it.expression = `${AGG_LABEL[agg]}(${sx.arg})`;
          it.agg = agg;
        });
        rerenderPane();
      });
      // Módulo de formato: se despliega bajo el botón; cada cambio se aplica al gráfico en vivo.
      d.querySelector("[data-item-fmtbtn]")?.addEventListener("click", (e) => {
        const box = d.querySelector("[data-item-fmtbox]");
        if (!box.hidden) { box.hidden = true; return; }
        box.hidden = false;
        mountFormatPanel(box, {
          kind, value: list[i].fmt,
          onChange: (f) => {
            updateObjProps(obj, () => { list[i].fmt = f || "auto"; }, { rerender: false, history: false });
            clearTimeout(d._fmtT); d._fmtT = setTimeout(() => renderContent(obj), 250);
            e.target.closest(".ho-p-field").querySelector("[data-item-fmtlbl]").textContent = describeFormat(f, kind);
          },
        });
      });
      // Tabla dinámica: Filas / Columnas. Se fija la ubicación de todas para que reordenar no la cambie.
      d.querySelector("[data-item-pivot]")?.addEventListener("change", (e) => {
        updateObjProps(obj, () => {
          list.forEach((it, k) => { it.pivot = pivotPlace(it, k); });
          list[i].pivot = e.target.value === "col" ? "col" : "row";
        });
        rerenderPane();
      });
      d.querySelector("[data-item-mod]")?.addEventListener("change", (e) => {
        updateObjProps(obj, () => { list[i].modifier = e.target.value; });
      });
      d.querySelector("[data-item-showif]")?.addEventListener("change", (e) => {
        updateObjProps(obj, () => { list[i].showIf = e.target.value.trim(); }, { rerender: false });
      });
      d.querySelector("[data-item-trend]")?.addEventListener("change", (e) => {
        updateObjProps(obj, () => { list[i].trend = e.target.checked; });
        rerenderPane();
      });
      d.querySelector("[data-item-trendtype]")?.addEventListener("change", (e) => {
        updateObjProps(obj, () => { list[i].trendType = e.target.value; });
      });
      // Limitación de la dimensión (Top N, Bottom N, mayor / menor que). Reemplaza la Top N de Módulos adicionales.
      // Tras redibujar el panel la dimensión sigue abierta, para escribir el número sin volver a desplegarla.
      const keepOpen = () => {
        const { kind: k, i: n } = d.dataset;
        rerenderPane();
        const again = $("#hoProps").querySelector(`details.ho-item[data-kind="${k}"][data-i="${n}"]`);
        if (again) again.open = true;
      };
      d.querySelector("[data-item-limit]")?.addEventListener("change", (e) => {
        const mode = e.target.value;
        updateObjProps(obj, () => {
          const prev = list[i].limit || (Number(obj.props.addons?.limit) > 0 ? { n: Number(obj.props.addons.limit) } : {});
          list[i].limit = mode ? { mode, n: prev.n ?? 10, value: prev.value ?? 0 } : null;
          if (!list[i].limit) delete list[i].limit;
          if (obj.props.addons) obj.props.addons.limit = 0;
        });
        keepOpen();
      });
      d.querySelector("[data-item-limitval]")?.addEventListener("change", (e) => {
        const lim = list[i].limit;
        if (!lim) return;
        const n = Number(e.target.value);
        updateObjProps(obj, () => {
          if (lim.mode === "top" || lim.mode === "bottom") lim.n = Math.max(1, Math.min(1000, Math.round(n) || 10));
          else lim.value = Number.isFinite(n) ? n : 0;
        });
        keepOpen();
      });
      d.querySelector("[data-item-del]")?.addEventListener("click", () => {
        updateObjProps(obj, () => { list.splice(i, 1); });
        rerenderPane();
      });
      // Tabla: subir / bajar una dimensión (columna) con los botones; el orden de la lista es el de las columnas.
      [["[data-item-up]", -1], ["[data-item-down]", 1]].forEach(([sel, step]) => d.querySelector(sel)?.addEventListener("click", (e) => {
        e.preventDefault(); e.stopPropagation();
        const j = i + step;
        if (j < 0 || j >= list.length) return;
        updateObjProps(obj, () => {
          // Tabla dinámica: cada dimensión conserva su ubicación (Filas/Columnas) al cambiar de nivel.
          if (obj.type === "pivot") list.forEach((it, k) => { it.pivot = pivotPlace(it, k); });
          const [m] = list.splice(i, 1); list.splice(j, 0, m);
        });
        rerenderPane();
      }));
      // Reordenar arrastrando por el "grip".
      const grip = d.querySelector("[data-grip]");
      if (grip) wireItemReorder(grip, d, obj, kind);
    });
    // Alternativas: añadir, usar (intercambiar con la principal) y quitar.
    pane.querySelectorAll("[data-add-alt]").forEach((b) => b.addEventListener("click", (e) =>
      openCatalog(e.currentTarget, obj.id, b.dataset.addAlt === "measure" ? "alt-measure" : "alt-dimension")));
    pane.querySelectorAll(".ho-alt").forEach((row) => {
      const kind = row.dataset.altKind;
      const i = Number(row.dataset.altI);
      const altKey = kind === "measure" ? "altMeasures" : "altDims";
      const mainKey = kind === "measure" ? "measures" : "dims";
      row.querySelector("[data-alt-del]")?.addEventListener("click", () => {
        updateObjProps(obj, () => { (p[altKey] || []).splice(i, 1); }, { rerender: false });
        rerenderPane();
      });
      row.querySelector("[data-alt-col]")?.addEventListener("click", () => {
        updateObjProps(obj, () => {
          const [alt] = (p[altKey] || []).splice(i, 1);
          if (alt && p[mainKey].length < def.roles.dims.max) p[mainKey].push(alt);
        });
        rerenderPane();
      });
      row.querySelector("[data-alt-use]")?.addEventListener("click", () => {
        updateObjProps(obj, () => {
          const alt = (p[altKey] || [])[i];
          if (!alt || !p[mainKey].length) return;
          const main = p[mainKey][0];
          p[mainKey][0] = alt;
          p[altKey][i] = main; // la principal pasa a ser alternativa
        });
        rerenderPane();
      });
    });

    pane.querySelector("[data-add-filter]")?.addEventListener("click", (e) => openCatalog(e.currentTarget, obj.id, "filter"));
    pane.querySelectorAll("[data-filter-del]").forEach((b) => b.addEventListener("click", () => {
      updateObjProps(obj, () => { p.filters.splice(Number(b.dataset.filterDel), 1); });
      rerenderPane();
    }));
    pane.querySelectorAll("[data-filter-edit]").forEach((b) => b.addEventListener("click", () => {
      const i = Number(b.dataset.filterEdit);
      openFilterValues(obj, p.filters[i].field, i);
    }));

    // Ordenar
    pane.querySelector("#pSortBy")?.addEventListener("change", (e) => {
      updateObjProps(obj, () => { p.sort = { by: e.target.value, dir: e.target.value === "measure" ? "desc" : "asc" }; });
      rerenderPane();
    });
    pane.querySelectorAll("[data-sort-dir]").forEach((b) => b.addEventListener("click", () => {
      updateObjProps(obj, () => { p.sort.dir = b.dataset.sortDir; });
      rerenderPane();
    }));

    // Módulos adicionales
    pane.querySelector("[data-ref-add]")?.addEventListener("click", () => {
      updateObjProps(obj, () => { p.addons.refLines.push({ label: "Referencia", value: 0, color: "#A12D36" }); });
      rerenderPane();
    });
    pane.querySelectorAll("[data-ref-del]").forEach((b) => b.addEventListener("click", () => {
      updateObjProps(obj, () => { p.addons.refLines.splice(Number(b.dataset.refDel), 1); });
      rerenderPane();
    }));
    ["label", "value", "color", "show"].forEach((k) => pane.querySelectorAll(`[data-ref-${k}]`).forEach((inp) =>
      inp.addEventListener("change", () => {
        const i = Number(inp.getAttribute(`data-ref-${k}`));
        updateObjProps(obj, () => { p.addons.refLines[i][k] = k === "value" ? Number(inp.value) : inp.value; });
      })));

    // Manejo de datos extra: incluir valores cero, condición de cálculo.
    const ensureAddons = () => { if (!p.addons) p.addons = {}; };
    pane.querySelector("#pIncludeZero")?.addEventListener("change", (e) => {
      updateObjProps(obj, () => { ensureAddons(); p.addons.includeZero = e.target.checked; });
    });
    pane.querySelector("#pCalcCond")?.addEventListener("change", (e) => {
      updateObjProps(obj, () => { ensureAddons(); p.addons.calcCond = e.target.value.trim(); });
    });
    pane.querySelector("#pCalcMsg")?.addEventListener("change", (e) => {
      updateObjProps(obj, () => { ensureAddons(); p.addons.calcMsg = e.target.value; }, { rerender: false });
    });

    // Líneas de referencia por dimensión.
    pane.querySelector("[data-dimref-add]")?.addEventListener("click", () => {
      updateObjProps(obj, () => { ensureAddons(); (p.addons.dimRefLines = p.addons.dimRefLines || []).push({ label: "", value: "", color: "#216477" }); });
      rerenderPane();
    });
    pane.querySelectorAll("[data-dimref-del]").forEach((b) => b.addEventListener("click", () => {
      updateObjProps(obj, () => { p.addons.dimRefLines.splice(Number(b.dataset.dimrefDel), 1); });
      rerenderPane();
    }));
    ["label", "value", "color"].forEach((k) => pane.querySelectorAll(`[data-dimref-${k}]`).forEach((inp) =>
      inp.addEventListener("change", () => {
        const i = Number(inp.getAttribute(`data-dimref-${k}`));
        updateObjProps(obj, () => { p.addons.dimRefLines[i][k] = inp.value; });
      })));

    // Formas (bandas/rectángulos de color).
    pane.querySelector("[data-shape-add]")?.addEventListener("click", () => {
      updateObjProps(obj, () => { ensureAddons(); (p.addons.shapes = p.addons.shapes || []).push({ kind: "band", color: "#E2C36E", from: 0, to: 0 }); });
      rerenderPane();
    });
    pane.querySelectorAll("[data-shape-del]").forEach((b) => b.addEventListener("click", () => {
      updateObjProps(obj, () => { p.addons.shapes.splice(Number(b.dataset.shapeDel), 1); });
      rerenderPane();
    }));
    pane.querySelectorAll("[data-shape-kind]").forEach((s) => s.addEventListener("change", () =>
      updateObjProps(obj, () => { p.addons.shapes[Number(s.dataset.shapeKind)].kind = s.value; })));
    ["from", "to", "color"].forEach((k) => pane.querySelectorAll(`[data-shape-${k}]`).forEach((inp) =>
      inp.addEventListener("change", () => {
        const i = Number(inp.getAttribute(`data-shape-${k}`));
        updateObjProps(obj, () => { p.addons.shapes[i][k] = k === "color" ? inp.value : Number(inp.value); });
      })));

    // Aspecto
    const bindText = (id, key) => pane.querySelector(`#${id}`)?.addEventListener("change", (e) => updateObjProps(obj, () => { p[key] = e.target.value; }));
    bindText("pTitle", "title");
    bindText("pSubtitle", "subtitle");
    bindText("pFootnote", "footnote");
    bindText("pText", "text");
    // fx de Título / Subtítulo / Nota: editor de expresiones; al aceptar escribe «=expresión» en el campo.
    pane.querySelectorAll("[data-fx-for]").forEach((b) => b.addEventListener("click", () => {
      const input = pane.querySelector(`#${b.dataset.fxFor}`);
      if (!input) return;
      const cur = String(input.value || "").trim();
      // Modo TEXTO (como el fx de Título en Qlik): expresión de cadena, sin tipo ni formato numérico.
      // Un texto sin «=» se propone como literal entre comillas.
      const TXT_TITLES = { pTitle: "Expresión del título", pSubtitle: "Expresión del subtítulo", pFootnote: "Expresión de la nota a pie de página" };
      const initial = cur.startsWith("=") ? cur.slice(1).trim() : cur ? `'${cur.replace(/'/g, "''")}'` : "";
      openTextExpression(TXT_TITLES[b.dataset.fxFor] || "Expresión de texto", initial, async (expr) => {
        // Se escribe en las propiedades del objeto vigente (el panel pudo repintarse mientras el editor estaba abierto).
        const key = { pTitle: "title", pSubtitle: "subtitle", pFootnote: "footnote" }[b.dataset.fxFor];
        const cur = objById(obj.id) || obj;
        if (key) { updateObjProps(cur, (pp) => { pp[key] = `=${expr}`; }); renderProps(); return; }
        input.value = `=${expr}`;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }));
    // «Aa Estilo»: abre Aspecto → Estilos (como el acceso al panel de estilos de Qlik) y deja a la vista el grupo Título/Subtítulo.
    pane.querySelectorAll("[data-open-styles]").forEach((b) => b.addEventListener("click", (e) => {
      e.preventDefault();
      st.accordion = "aspecto"; st.sub.estilos = true;
      rerenderPane();
      const grp = pane.querySelectorAll(".ho-st-group")[b.dataset.openStyles === "subtitle" ? 1 : 0];
      grp?.scrollIntoView({ block: "center" });
      grp?.classList.add("flash");
      setTimeout(() => grp?.classList.remove("flash"), 1600);
    }));
    pane.querySelector("#pShowTitles")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.showTitles = e.target.checked; }); rerenderPane(); });
    pane.querySelector("#pShowDetails")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.showDetails = e.target.checked; }, { rerender: false }); rerenderPane(); });
    pane.querySelector("#pHoverMenu")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.hoverMenu = e.target.checked; }, { rerender: false }); rerenderPane(); });
    pane.querySelector("#pDisclaimerOn")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.disclaimerOn = e.target.checked; }); rerenderPane(); });
    pane.querySelector("#pDisclaimer")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.disclaimer = e.target.value; }); });
    pane.querySelector("#pLegend")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.look.legend = e.target.checked; }); rerenderPane(); });
    pane.querySelectorAll("[data-look]").forEach((b) => b.addEventListener("click", () => {
      const key = b.dataset.look;
      let v = b.dataset.val;
      if (v === "true" || v === "false") v = v === "true";
      updateObjProps(obj, () => { p.look[key] = v; });
      rerenderPane();
    }));
    pane.querySelectorAll("[data-look-sel]").forEach((s) => s.addEventListener("change", () => updateObjProps(obj, () => { p.look[s.dataset.lookSel] = s.value; })));
    pane.querySelectorAll("[data-look-chk]").forEach((c) => c.addEventListener("change", () => updateObjProps(obj, () => { p.look[c.dataset.lookChk] = c.checked; })));
    pane.querySelectorAll("[data-look-txt]").forEach((c) => c.addEventListener("change", () => { updateObjProps(obj, () => { p.look[c.dataset.lookTxt] = c.value; }); if (c.type === "color") rerenderPane(); }));
    pane.querySelectorAll("[data-look-reset]").forEach((b) => b.addEventListener("click", () => { updateObjProps(obj, () => { delete p.look[b.dataset.lookReset]; }); rerenderPane(); }));
    pane.querySelectorAll("[data-color]").forEach((b) => b.addEventListener("click", () => { updateObjProps(obj, () => { p.look.color = b.dataset.color; }); rerenderPane(); }));
    pane.querySelector("#pColor")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.look.color = e.target.value; }); rerenderPane(); });
    pane.querySelector("#pColorBy")?.addEventListener("change", (e) => { updateObjProps(obj, () => { p.look.byDimension = e.target.value === "dimension"; }); rerenderPane(); });
    // Todos los colores del panel (color del objeto, líneas de referencia, formas) usan el selector con paleta, tono y hex.
    enhanceColorInputs(pane, PALETTE);
  }

  /* ======================================================================
     Catálogo de "Añadir" (popover): buscador + fx + maestros + campos
     ====================================================================== */
  function openCatalog(anchor, objId, kind) {
    const obj = objById(objId);
    if (!obj) return;
    // "alt-measure"/"alt-dimension" comparten catálogo con measure/dimension.
    const isAlt = kind === "alt-measure" || kind === "alt-dimension";
    const baseKind = kind === "alt-measure" ? "measure" : kind === "alt-dimension" ? "dimension" : kind;
    const masters = kind === "filter" ? [] : st.masters.filter((m) => m.kind === (baseKind === "measure" ? "measure" : "dimension"));
    pop.innerHTML = `
      <div class="ho-cat">
        <div class="ho-cat-top">
          <input class="ho-cat-search" placeholder="Buscar" autofocus />
          ${kind === "filter" ? "" : `<button class="ho-fx" data-cat-fx title="Escribir una expresión">f<sub>x</sub></button>`}
        </div>
        <div class="ho-cat-list">
          ${masters.length ? `<div class="ho-cat-group">${baseKind === "measure" ? "Medidas" : "Dimensiones"}</div>
            ${[...masters].sort((a, b) => (b.certified ? 1 : 0) - (a.certified ? 1 : 0)).map((m) => `<button class="ho-cat-item" data-cat-master="${m.id}" data-filter="${esc(m.name.toLowerCase())}">${isHierarchy(m) ? `<span class="ho-hier-ico" aria-hidden="true">${HIERARCHY_ICON}</span>` : ""}${esc(m.name)}${m.certified ? ` <span class="ho-cert" title="Métrica certificada">✓</span>` : ""}</button>`).join("")}` : ""}
          <div class="ho-cat-group">Campos</div>
          ${st.fields.length ? st.fields.map((f) => `
            <button class="ho-cat-item" data-cat-field="${esc(f.field)}" data-filter="${esc((f.display || f.field).toLowerCase())} ${esc(f.field.toLowerCase())}">
              <span class="ho-ftype t-${f.type}">${f.type === "number" ? "#" : f.type === "date" ? "📅" : "Abc"}</span>${esc(f.display || f.field)}
            </button>`).join("") : `<div class="ho-cat-empty">No hay campos. Carga datos desde Carga de datos.</div>`}
        </div>
      </div>`;
    placePop(anchor);
    const search = pop.querySelector(".ho-cat-search");
    search.focus();
    search.addEventListener("input", () => {
      const q = search.value.trim().toLowerCase();
      pop.querySelectorAll("[data-filter]").forEach((el) => { el.hidden = !!q && !el.dataset.filter.includes(q); });
    });
    pop.querySelectorAll("[data-cat-master]").forEach((b) => b.addEventListener("click", () => {
      closePop();
      const it = { id: uid(), source: "master", masterId: b.dataset.catMaster };
      if (isAlt) addAlt(obj, baseKind, it); else addItem(obj, kind, it);
    }));
    pop.querySelectorAll("[data-cat-field]").forEach((b) => b.addEventListener("click", () => {
      const f = st.fields.find((x) => x.field === b.dataset.catField);
      closePop();
      if (kind === "filter") { openFilterValues(obj, f.field, -1); return; }
      const it = baseKind === "measure"
        ? { id: uid(), source: "field", table: f.tables[0], field: f.field, agg: f.type === "number" ? "sum" : "count" }
        : { id: uid(), source: "field", table: f.tables[0], field: f.field };
      if (isAlt) addAlt(obj, baseKind, it); else addItem(obj, baseKind, it);
    }));
    pop.querySelector("[data-cat-fx]")?.addEventListener("click", () => {
      closePop();
      openExpression(baseKind, "", async (expr, resolved, format) => {
        const it = {
          id: uid(), source: "expr", expression: expr, table: resolved.table, field: resolved.field, agg: resolved.agg,
          calc: resolved.expr || undefined, formula: resolved.formula || undefined, parts: resolved.parts || undefined,
          ...(format ? { fmt: format } : {}),
        };
        if (isAlt) addAlt(obj, baseKind, it); else addItem(obj, baseKind, it);
      });
    });
  }

  function placePop(anchor) {
    pop.hidden = false;
    const r = anchor.getBoundingClientRect();
    const rootR = root.getBoundingClientRect();
    const w = 280;
    let left = r.right - rootR.left + 6;
    if (left + w > rootR.width) left = Math.max(6, r.left - rootR.left - w - 6);
    let top = r.top - rootR.top;
    const maxTop = rootR.height - 340;
    if (top > maxTop) top = Math.max(6, maxTop);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    pop.style.width = `${w}px`;
  }
  function closePop() { pop.hidden = true; pop.innerHTML = ""; }
  on(document, "pointerdown", (e) => { if (!pop.hidden && !pop.contains(e.target)) closePop(); });

  function openMenu(anchor, items) {
    pop.innerHTML = `<div class="ho-menu">${items.map((it, i) => `<button class="ho-menu-item ${it.danger ? "danger" : ""}" data-mi="${i}" ${it.disabled ? `disabled title="${esc(it.title || "No disponible")}"` : ""}>${esc(it.label)}</button>`).join("")}</div>`;
    placePop(anchor);
    pop.style.width = "200px";
    pop.querySelectorAll("[data-mi]").forEach((b) => b.addEventListener("click", () => { closePop(); items[Number(b.dataset.mi)].fn(); }));
  }

  function openObjMenu(anchor, id) {
    const o = objById(id);
    if (!o) return;
    const def = getType(o.type);
    const details = () => {
      const lines = [
        ...o.props.dims.map((d) => `Dimensión: ${itemLabel(d)}`),
        ...o.props.measures.map((m) => `Medida: ${itemLabel(m)}`),
        ...(o.props.filters || []).map((f) => `Filtro: ${f.field} = ${f.values.join(", ")}`),
      ];
      openInfo(def.label, lines.length ? lines : ["Sin datos asignados."]);
    };
    const nCm = (st.comments || []).filter((c) => c.object_id === id && !c.resolved).length;
    // «Ver datos» y «Descargar» (como en Qlik): la misma consulta dimensión + medidas que dibuja el objeto.
    const hasData = !def.noData && def.render !== "filterpane" && !String(o.type).startsWith("ml-") && (o.props.measures.length > 0 || (o.type === "table" && o.props.dims.length > 0));
    const noDataWhy = "Este objeto no tiene medidas que mostrar como tabla";
    const fetchData = async () => {
      const spec = buildQuery(def, withFormats(drillProps(o.props, def)), resolveItem, st.selections);
      if (!spec) throw new Error("Completa las dimensiones y medidas del objeto.");
      return { spec, res: await api.query(ctx.appId, spec) };
    };
    const dimLabel = o.props.dims[0] ? itemLabel(drillProps(o.props, def).dims[0]) : "";
    const measureLabels = o.props.measures.map(itemLabel);
    const viewData = async () => {
      openModalHtml(`<div class="ho-modal-head"><h3>Datos · ${esc(o.props.title || def.label)}</h3><button class="ho-x" data-close>✕</button></div>
        <div class="ho-modal-body"><div id="vdHost" style="position:relative;flex:none;height:min(60vh,520px);min-height:220px">Cargando datos…</div></div>`, "wide");
      const host = modal.querySelector("#vdHost");
      try {
        const { res } = await fetchData();
        if (!host.isConnected) return;
        host.innerHTML = "";
        if (res.labels) renderTable(host, { ...o.props, look: { ...(o.props.look || {}), totals: false } }, res, null, { dimLabel, measureLabels, dimLabels: o.props.dims.map(itemLabel) });
        else host.innerHTML = `<table class="ho-table"><tr><th>${esc(measureLabels[0] || "Valor")}</th></tr><tr><td>${esc(fmt(res.value))}</td></tr></table>`;
      } catch (e) { host.innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    };
    const fileName = (ext) => `${String(o.props.title || def.label).replace(/^=/, "").replace(/[^\p{L}\p{N} _-]+/gu, "").trim() || "objeto"}.${ext}`;
    const download = (href, name) => { const a = document.createElement("a"); a.href = href; a.download = name; document.body.appendChild(a); a.click(); a.remove(); };
    const downloadCsv = async () => {
      try {
        const { res } = await fetchData();
        const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
        const dl = res.dimension_labels;
        const rows = dl && (dl.length >= 2 || !(res.series || []).length)
          ? [[...o.props.dims.slice(0, dl.length).map(itemLabel), ...measureLabels], ...dl[0].map((_, i) => [...dl.map((c) => c[i]), ...res.series.map((s) => s.values[i])])]
          : res.labels
          ? [[dimLabel, ...measureLabels], ...res.labels.map((l, i) => [l, ...res.series.map((s) => s.values[i])])]
          : [[measureLabels[0] || "Valor"], [res.value]];
        const csv = "\uFEFF" + rows.map((r) => r.map(q).join(";")).join("\r\n");
        const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
        download(url, fileName("csv"));
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        status("Datos descargados.");
      } catch (e) { status(e.message, true); }
    };
    const canvas = elFor(id)?.querySelector(".ho-obj-body canvas, canvas");
    const downloadPng = () => {
      const c = document.createElement("canvas");
      c.width = canvas.width; c.height = canvas.height;
      const g = c.getContext("2d");
      g.fillStyle = getComputedStyle(elFor(id)).backgroundColor || "#fff";
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(canvas, 0, 0);
      download(c.toDataURL("image/png"), fileName("png"));
      status("Imagen descargada.");
    };
    openMenu(anchor, [
      ...(o.props.showDetails !== false ? [{ label: "Ver detalles", fn: details }] : []),
      { label: "Pantalla completa", fn: () => expandObject(id) },
      { label: "Ver datos", fn: viewData, disabled: !hasData, title: noDataWhy },
      { label: "Descargar datos (CSV)", fn: downloadCsv, disabled: !hasData, title: noDataWhy },
      { label: "Descargar como imagen (PNG)", fn: downloadPng, disabled: !canvas, title: "Solo los gráficos dibujados en lienzo (barras, líneas, tarta, combinado, dispersión…) se descargan como imagen" },
      ...(!ctx.embed ? [{ label: nCm ? `Comentarios (${nCm})` : "Comentarios", fn: () => openComments(id) }] : []),
      ...(st.edit ? [
        { label: "Copiar", fn: () => { select(id); copySel(); } },
        { label: "Duplicar", fn: () => { select(id); copySel(); paste(); } },
        { label: "Eliminar", danger: true, fn: () => { select(id); deleteSel(); } },
      ] : []),
    ]);
  }

  /* ======================================================================
     Comentarios sobre objetos: el equipo conversa sobre un gráfico (o un punto
     concreto: la selección activa) sin salir del tablero.
     ====================================================================== */
  async function loadComments() {
    if (ctx.embed || !st.sheet) { st.comments = []; return; }
    const sid = st.sheet.id;
    try {
      const list = await api.listComments(ctx.appId, { sheetId: sid });
      if (st.sheet?.id !== sid) return;
      st.comments = list;
    } catch { st.comments = []; }
    els.forEach((el, id) => commentChip(el, id));
  }

  /** Chip «💬 N» sobre el objeto cuando tiene comentarios sin resolver. */
  function commentChip(el, id) {
    if (!el || String(id).endsWith("__full")) return;
    const open = (st.comments || []).filter((c) => c.object_id === id && !c.resolved).length;
    let chip = el.querySelector(":scope > .ho-obj-cmt");
    if (!open) { chip?.remove(); return; }
    if (!chip) {
      chip = document.createElement("button");
      chip.type = "button";
      chip.className = "ho-obj-cmt";
      chip.addEventListener("pointerdown", (e) => e.stopPropagation());
      chip.addEventListener("click", (e) => { e.stopPropagation(); openComments(id); });
      el.appendChild(chip);
    }
    chip.textContent = `💬 ${open}`;
    chip.title = `${open} comentario${open === 1 ? "" : "s"} sin resolver`;
    chip.setAttribute("aria-label", chip.title);
  }

  function selectionText() {
    return Object.entries(st.selections || {})
      .filter(([, v]) => Array.isArray(v) && v.length)
      .map(([f, v]) => `${displayOf(f)} = ${v.slice(0, 3).map(fmt).join(", ")}${v.length > 3 ? ` (+${v.length - 3})` : ""}`)
      .join(" · ");
  }

  function openComments(id) {
    const o = objById(id);
    if (!o) return;
    const def = getType(o.type);
    const me = ctx.me?.() || {};
    const canModerate = ctx.can("apps:publish");
    const selText = selectionText();
    let showResolved = false;
    openModalHtml(`
      <div class="ho-modal-head"><h3>Comentarios · ${esc(o.props.title || def.label)}</h3><button class="ho-x" data-close aria-label="Cerrar">✕</button></div>
      <div class="ho-modal-body">
        <div class="ho-cmts" id="cmList" aria-live="polite"></div>
        <div class="ho-cmt-new">
          <label class="ho-cmt-lbl" for="cmText">Nuevo comentario</label>
          <textarea id="cmText" maxlength="2000" rows="3" placeholder="Escribe un comentario para el equipo… (Ctrl+Enter para enviar)"></textarea>
          ${selText ? `<label class="ho-cmt-pt"><input type="checkbox" id="cmPoint" checked /> Anclar a la selección actual: <b>${esc(selText)}</b></label>` : ""}
          <div class="ho-cmt-err" id="cmErr" role="alert"></div>
        </div>
      </div>
      <div class="ho-modal-foot">
        <label class="ho-cmt-show"><input type="checkbox" id="cmShowRes" /> Mostrar resueltos</label>
        <button class="ho-btn" data-close>Cerrar</button>
        <button class="ho-btn primary" id="cmSend">Comentar</button>
      </div>`, "small comments");
    const $m = (s) => modal.querySelector(s);
    const when = (s) => { const d = new Date(s); return isNaN(d) ? "" : d.toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" }); };
    const paintList = () => {
      const all = (st.comments || []).filter((c) => c.object_id === id);
      const list = all.filter((c) => showResolved || !c.resolved);
      const nRes = all.filter((c) => c.resolved).length;
      $m("#cmList").innerHTML = list.length ? list.map((c) => `
        <div class="ho-cmt ${c.resolved ? "res" : ""}" data-cm="${c.id}">
          <span class="ho-cmt-av" aria-hidden="true">${esc((c.author_name || "?").trim().charAt(0).toUpperCase())}</span>
          <div class="ho-cmt-b">
            <div class="ho-cmt-h"><b>${esc(c.author_name || "Usuario")}</b><small>${esc(when(c.created_at))}</small>${c.resolved ? `<span class="ho-cmt-tag">Resuelto</span>` : ""}</div>
            ${c.point ? `<div class="ho-cmt-pt-tag" title="Selección a la que se refiere">📍 ${esc(c.point)}</div>` : ""}
            <div class="ho-cmt-t">${esc(c.text)}</div>
            <div class="ho-cmt-a">
              ${c.point ? `<button type="button" class="ho-link" data-cm-apply="${c.id}">Ver ese punto</button>` : ""}
              <button type="button" class="ho-link" data-cm-res="${c.id}">${c.resolved ? "Reabrir" : "Marcar resuelto"}</button>
              ${c.author_id === me.userId || canModerate ? `<button type="button" class="ho-link danger" data-cm-del="${c.id}">Borrar</button>` : ""}
            </div>
          </div>
        </div>`).join("")
        : `<div class="ho-cmt-empty">${all.length ? `Todos los comentarios están resueltos (${nRes}).` : "Aún no hay comentarios. Deja el primero: una duda, un hallazgo o una tarea para el equipo."}</div>`;
    };
    const refresh = async () => { await loadComments(); paintList(); };
    paintList();
    $m("#cmShowRes").addEventListener("change", (e) => { showResolved = e.target.checked; paintList(); });
    const send = async () => {
      const text = $m("#cmText").value.trim();
      const err = $m("#cmErr");
      if (!text) { err.textContent = "Escribe el comentario."; $m("#cmText").focus(); return; }
      err.textContent = "";
      $m("#cmSend").disabled = true;
      try {
        const point = $m("#cmPoint")?.checked ? selText : undefined;
        await api.createComment(ctx.appId, { sheetId: st.sheet.id, objectId: id, text, ...(point ? { point, selections: st.selections } : {}) });
        $m("#cmText").value = "";
        await refresh();
      } catch (e) { err.textContent = e.message; }
      finally { $m("#cmSend").disabled = false; }
    };
    $m("#cmSend").addEventListener("click", send);
    $m("#cmText").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } });
    $m("#cmList").addEventListener("click", async (e) => {
      const r = e.target.closest("[data-cm-res]"), d = e.target.closest("[data-cm-del]"), a = e.target.closest("[data-cm-apply]");
      try {
        if (r) { const c = st.comments.find((x) => x.id === r.dataset.cmRes); await api.resolveComment(ctx.appId, c.id, !c.resolved); await refresh(); }
        if (d) { if (!confirm("¿Borrar este comentario?")) return; await api.deleteComment(ctx.appId, d.dataset.cmDel); await refresh(); }
        if (a) {
          const c = st.comments.find((x) => x.id === a.dataset.cmApply);
          if (c?.selections) { setSelections(c.selections); closeModal(); }
          else status(`Este comentario se refiere a: ${c?.point}`);
        }
      } catch (ex) { $m("#cmErr").textContent = ex.message; }
    });
    setTimeout(() => $m("#cmText")?.focus(), 30);
  }

  /* ======================================================================
     Modales: expresión fx, valores de filtro, elementos maestros,
     variables, pantalla completa, plantillas
     ====================================================================== */
  const studioHost = { open: (html, cls) => { openModalHtml(html, cls); return modal; }, close: () => closeModal() };
  function openModalHtml(html, cls = "") {
    modal.innerHTML = `<div class="ho-modal ${cls}">${html}</div>`;
    modal.hidden = false;
    modal.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeModal));
    modal.addEventListener("pointerdown", (e) => { if (e.target === modal) closeModal(); }, { once: true });
  }
  function closeModal() {
    const fn = modal._cleanup;
    modal._cleanup = null;
    if (fn) { try { fn(); } catch {} }
    modal.hidden = true;
    modal.innerHTML = "";
  }

  function openInfo(title, lines) {
    openModalHtml(`
      <div class="ho-modal-head"><h3>${esc(title)}</h3><button class="ho-x" data-close>✕</button></div>
      <div class="ho-modal-body"><ul class="ho-info">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul></div>
      <div class="ho-modal-foot"><button class="ho-btn" data-close>Cerrar</button></div>`, "small");
  }

  /** fx de un gráfico: abre el Estudio de expresiones (solo la expresión). */
  function openExpression(kind, initial, onOk) {
    openExprStudio({
      host: studioHost, appId: ctx.appId, kind, mode: "expr", initial, fields: st.fields,
      onApply: async (expr, resolved, format) => { closeModal(); await onOk(expr, resolved, format); },
    });
  }

  /** fx de Título / Subtítulo / Nota: editor de expresiones en modo texto (se prueba con evalText). */
  function openTextExpression(title, initial, onOk) {
    openExprStudio({
      host: studioHost, appId: ctx.appId, kind: "measure", mode: "text", title, initial, fields: st.fields,
      evalText: (expr) => evalText(expr, { strict: true }),
      onApply: async (expr) => { closeModal(); await onOk(expr); },
    });
  }

  async function openFilterValues(obj, field, index) {
    openModalHtml(`
      <div class="ho-modal-head"><h3>Filtro del objeto · ${esc(field)}</h3><button class="ho-x" data-close>✕</button></div>
      <div class="ho-modal-body"><p class="ho-p-hint">Elige los valores que debe mostrar este objeto. El filtro se combina con las selecciones de la hoja.</p>
        <input class="ho-cat-search" id="fvSearch" placeholder="Buscar valores" />
        <div class="ho-fv-list" id="fvList">Cargando valores…</div></div>
      <div class="ho-modal-foot"><button class="ho-btn" data-close>Cancelar</button><button class="ho-btn primary" id="fvOk">Aplicar</button></div>`);
    const current = index >= 0 ? new Set(obj.props.filters[index].values) : new Set();
    let values = [];
    try {
      values = (await api.getFieldValues(ctx.appId, field, {})).values.map((v) => v.value);
    } catch (e) {
      modal.querySelector("#fvList").innerHTML = `<div class="err">${esc(e.message)}</div>`;
      return;
    }
    const list = modal.querySelector("#fvList");
    list.innerHTML = values.map((v, i) => `<label class="ho-check" data-filter="${esc(String(v).toLowerCase())}"><input type="checkbox" data-fv="${i}" ${current.has(v) ? "checked" : ""}/> ${esc(fmt(v))}</label>`).join("");
    modal.querySelector("#fvSearch").addEventListener("input", (e) => {
      const q = e.target.value.toLowerCase();
      list.querySelectorAll("[data-filter]").forEach((el) => { el.hidden = !!q && !el.dataset.filter.includes(q); });
    });
    modal.querySelector("#fvOk").addEventListener("click", () => {
      const chosen = [...list.querySelectorAll("[data-fv]:checked")].map((c) => values[Number(c.dataset.fv)]);
      closeModal();
      updateObjProps(obj, (p) => {
        if (index >= 0) { if (chosen.length) p.filters[index] = { field, values: chosen }; else p.filters.splice(index, 1); }
        else if (chosen.length) p.filters.push({ field, values: chosen });
      });
      renderProps();
    });
  }

  /** Elemento maestro (medida o dimensión, campo o calculada) en el Estudio de expresiones. */
  function openMasterModal(kind, item) {
    const refresh = async () => { closeModal(); await loadMasters(); renderAssets(); rerenderAllContent(); renderProps(); };
    openExprStudio({
      host: studioHost, appId: ctx.appId, kind, mode: "master", item, fields: st.fields,
      onSave: async ({ name, expression, description, format }) => {
        if (item?.id) await api.updateMasterItem(ctx.appId, item.id, { name, expression, description, format: format || null });
        else await api.createMasterItem(ctx.appId, { kind, name, expression, description, format: format || null });
        await refresh();
      },
      onDelete: async () => { await api.deleteMasterItem(ctx.appId, item.id); await refresh(); },
      // Gobierno: certificar (apps:publish) e historial de versiones de la definición.
      canCertify: ctx.can("apps:publish"),
      onCertify: async (on, note) => {
        const saved = await api.certifyMasterItem(ctx.appId, item.id, on, note);
        await loadMasters(); renderAssets(); rerenderAllContent();
        return saved;
      },
      onVersions: () => api.listMasterItemVersions(ctx.appId, item.id),
      onRestore: async (version) => {
        const saved = await api.restoreMasterItemVersion(ctx.appId, item.id, version);
        await loadMasters(); renderAssets(); rerenderAllContent(); renderProps();
        return saved;
      },
    });
  }

  let fullId = null; // objeto en pantalla completa
  function expandObject(id) {
    const o = objById(id);
    if (!o) return;
    const def = getType(o.type);
    // En Diseñar, como en Qlik, el panel de propiedades sigue visible a la derecha para editar el gráfico ampliado.
    const beside = st.edit;
    if (beside) {
      if (!st.propsOpen) { st.propsOpen = true; renderChrome(); }
      select(id);
    }
    openModalHtml(`
      <div class="ho-modal-head"><h3>${esc(o.props.title || def.label)}</h3><button class="ho-x" data-close>✕</button></div>
      <div class="ho-modal-body full"><div class="ho-full-host" id="fullHost"></div></div>`, beside ? "full beside" : "full");
    if (beside) {
      const pr = $("#hoProps").getBoundingClientRect(), rr = root.getBoundingClientRect();
      modal.style.right = `${Math.max(0, rr.right - pr.left)}px`;
    }
    // Reutiliza el render del objeto en un contenedor temporal.
    const host = modal.querySelector("#fullHost");
    const tmp = document.createElement("div");
    tmp.className = "ho-obj full";
    tmp.innerHTML = `<div class="ho-obj-inner"></div>`;
    host.appendChild(tmp);
    const fakeId = `${id}__full`;
    els.set(fakeId, tmp);
    fullId = id;
    renderContent({ ...o, id: fakeId });
    modal._cleanup = () => { fullId = null; modal.style.right = ""; destroyContent(fakeId); els.delete(fakeId); tokens.delete(fakeId); };
  }

  /* ---------------- Plantillas ---------------- */
  const prefs = () => { try { return JSON.parse(localStorage.getItem("ds.tpl.prefs") || "{}"); } catch { return {}; } };
  const setPrefs = (p) => localStorage.setItem("ds.tpl.prefs", JSON.stringify(p));
  function rememberTemplate(key) {
    const p = prefs();
    p.recent = [key, ...(p.recent || []).filter((k) => k !== key)].slice(0, 6);
    setPrefs(p);
  }

  function openTemplates() {
    const p = prefs();
    if (p.skip) { createSheet(null); return; }
    let view = "highlights";
    const draw = () => {
      const pr = prefs();
      const fav = new Set(pr.fav || []);
      let list = TEMPLATES;
      if (view === "highlights") list = TEMPLATES.filter((t) => t.highlight);
      else if (view === "recent") list = (pr.recent || []).map((k) => TEMPLATES.find((t) => t.key === k)).filter(Boolean);
      else if (view === "fav") list = TEMPLATES.filter((t) => fav.has(t.key));
      else if (view.startsWith("cat:")) list = TEMPLATES.filter((t) => t.category === view.slice(4));
      const q = (modal.querySelector("#tplSearch")?.value || "").toLowerCase();
      if (q) list = list.filter((t) => t.label.toLowerCase().includes(q));
      const catLabel = (k) => TEMPLATE_CATEGORIES.find((c) => c.key === k)?.label || "";
      const navBtn = (key, label) => `<button class="ho-tpl-nav ${view === key ? "on" : ""}" data-view="${key}">${esc(label)}</button>`;
      modal.querySelector(".ho-tpl-side").innerHTML = `
        ${navBtn("highlights", "Destacadas")}${navBtn("all", "Todas las plantillas")}${navBtn("recent", "Usadas recientemente")}${navBtn("fav", "Favoritas")}
        <div class="ho-tpl-cats">CATEGORÍAS</div>
        ${TEMPLATE_CATEGORIES.map((c) => navBtn(`cat:${c.key}`, c.label)).join("")}`;
      modal.querySelector(".ho-tpl-grid").innerHTML = list.length ? list.map((t) => `
        <div class="ho-tpl-card" data-tpl="${t.key}">
          ${layoutThumb(t.objects)}
          <div class="ho-tpl-info">
            <div class="ho-tpl-name">${esc(t.label)}<button class="ho-tpl-star ${fav.has(t.key) ? "on" : ""}" data-star="${t.key}" title="Favorita">★</button></div>
            <div class="ho-tpl-author">ZENTRA</div>
            ${t.category ? `<span class="ho-tpl-chip">${esc(catLabel(t.category))}</span>` : ""}
          </div>
        </div>`).join("") : `<div class="ho-tpl-empty">${view.startsWith("cat:") ? `No hay plantillas en esta categoría todavía. Las plantillas con menú de navegación llegarán cuando el objeto «Menú de navegación» esté disponible.` : "No hay plantillas para mostrar."}</div>`;
      modal.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { view = b.dataset.view; draw(); }));
      modal.querySelectorAll("[data-star]").forEach((b) => b.addEventListener("click", (e) => {
        e.stopPropagation();
        const pp = prefs();
        const s = new Set(pp.fav || []);
        s.has(b.dataset.star) ? s.delete(b.dataset.star) : s.add(b.dataset.star);
        pp.fav = [...s];
        setPrefs(pp);
        draw();
      }));
      modal.querySelectorAll("[data-tpl]").forEach((c) => c.addEventListener("click", () => {
        const t = TEMPLATES.find((x) => x.key === c.dataset.tpl);
        closeModal();
        createSheet(t.key === "empty" ? null : t);
      }));
    };
    openModalHtml(`
      <div class="ho-modal-head"><h3>Plantillas</h3><button class="ho-x" data-close>✕</button></div>
      <div class="ho-tpl">
        <div class="ho-tpl-side"></div>
        <div class="ho-tpl-main">
          <div class="ho-tpl-top">
            <input class="ho-cat-search" id="tplSearch" placeholder="Buscar plantillas" />
            <label class="ho-check"><input type="checkbox" id="tplShow" ${prefs().skip ? "" : "checked"} /> Mostrar al crear una hoja</label>
          </div>
          <div class="ho-tpl-grid"></div>
        </div>
      </div>
      <div class="ho-modal-foot left"><button class="ho-btn" id="tplNone">Crear sin plantilla</button></div>`, "tpl");
    modal.querySelector("#tplSearch").addEventListener("input", draw);
    modal.querySelector("#tplShow").addEventListener("change", (e) => { const pp = prefs(); pp.skip = !e.target.checked; setPrefs(pp); });
    modal.querySelector("#tplNone").addEventListener("click", () => { closeModal(); createSheet(null); });
    draw();
  }

  /* ======================================================================
     Selecciones asociativas (barra superior)
     ====================================================================== */
  function setSelections(next, { record = true } = {}) {
    if (record) { st.selBack.push(JSON.stringify(st.selections)); st.selFwd = []; }
    st.selections = next;
    saveSelections();
    renderSelbar();
    rerenderAllContent();
  }
  function toggleSelection(field, value) {
    if (!field) return;
    const next = clone(st.selections);
    const cur = new Set(next[field] || []);
    cur.has(value) ? cur.delete(value) : cur.add(value);
    if (cur.size) next[field] = [...cur]; else delete next[field];
    setSelections(next);
  }
  function renderSelbar() {
    const bar = $("#hoSelbar");
    const entries = Object.entries(st.selections).filter(([, v]) => v && v.length);
    bar.hidden = !st.sheet || (!entries.length && !st.selBack.length);
    bar.innerHTML = `
      <span class="ho-sel-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/></svg>Filtros</span>
      <div class="ho-sel-chips">
        ${entries.length ? entries.map(([f, v]) => `
          <span class="ho-sel-chip" data-sel-open="${esc(f)}" role="button" tabindex="0" aria-haspopup="listbox" title="${esc(fieldLabel(f))}: ${esc(v.map(fmt).join(", "))} · clic para cambiar la selección"><span class="ho-sel-field">${esc(fieldLabel(f))}</span><span class="ho-sel-vals">${esc(v.length > 2 ? `${v.length} valores` : v.map(fmt).join(", "))}</span>
            <button data-sel-clear="${esc(f)}" title="Quitar este filtro" aria-label="Quitar filtro ${esc(fieldLabel(f))}">✕</button></span>`).join("") : `<span class="ho-sel-none">Sin filtros: haz clic en un gráfico o en un filtro para explorar.</span>`}
      </div>
      <div class="ho-sel-hist">
        <button class="ho-sel-ico" data-sel="back" ${st.selBack.length ? "" : "disabled"} title="Deshacer filtro">↶</button>
        <button class="ho-sel-ico" data-sel="fwd" ${st.selFwd.length ? "" : "disabled"} title="Rehacer filtro">↷</button>
        <button class="ho-sel-clear" data-sel="clear" ${entries.length ? "" : "disabled"} title="Quitar todos los filtros">Limpiar</button>
      </div>`;
    bar.querySelector("[data-sel='back']").addEventListener("click", () => {
      if (!st.selBack.length) return;
      st.selFwd.push(JSON.stringify(st.selections));
      setSelections(JSON.parse(st.selBack.pop()), { record: false });
    });
    bar.querySelector("[data-sel='fwd']").addEventListener("click", () => {
      if (!st.selFwd.length) return;
      st.selBack.push(JSON.stringify(st.selections));
      setSelections(JSON.parse(st.selFwd.pop()), { record: false });
    });
    bar.querySelector("[data-sel='clear']").addEventListener("click", () => setSelections({}));
    bar.querySelectorAll("[data-sel-clear]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const next = clone(st.selections);
      delete next[b.dataset.selClear];
      setSelections(next);
    }));
    bar.querySelectorAll("[data-sel-open]").forEach((chip) => {
      const open = () => openSelPopover(chip.dataset.selOpen, chip);
      chip.addEventListener("click", open);
      chip.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
    });
    if (selPop) refreshSelPopover();
  }

  /* Desplegable de un filtro activo (como en Qlik): al hacer clic en la píldora
     se listan los valores del campo con su estado; un clic selecciona o quita. */
  let selPop = null;
  function closeSelPopover() {
    if (!selPop) return;
    selPop.el.remove();
    document.removeEventListener("mousedown", selPop.outside, true);
    document.removeEventListener("keydown", selPop.esc, true);
    selPop = null;
  }
  async function openSelPopover(field, anchor) {
    if (selPop && selPop.field === field) { closeSelPopover(); return; }
    closeSelPopover();
    const el = document.createElement("div");
    el.className = "ho-selpop";
    el.setAttribute("role", "listbox");
    el.innerHTML = `
      <div class="ho-selpop-head"><span class="ho-selpop-title">${esc(fieldLabel(field))}</span>
        <button class="ho-selpop-x" data-pop="clear" title="Quitar este filtro">Quitar</button></div>
      <input class="ho-selpop-search" placeholder="Buscar" aria-label="Buscar en ${esc(fieldLabel(field))}" />
      <div class="ho-selpop-list"><div class="ho-selpop-empty">Cargando…</div></div>`;
    document.body.appendChild(el);
    const r = anchor.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 268))}px`;
    el.style.top = `${r.bottom + 6}px`;
    const outside = (e) => { if (!el.contains(e.target) && !e.target.closest?.("[data-sel-open]")) closeSelPopover(); };
    const escKey = (e) => { if (e.key === "Escape") closeSelPopover(); };
    document.addEventListener("mousedown", outside, true);
    document.addEventListener("keydown", escKey, true);
    selPop = { field, el, outside, esc: escKey };
    el.querySelector("[data-pop=clear]").addEventListener("click", () => {
      const next = clone(st.selections); delete next[field]; setSelections(next); closeSelPopover();
    });
    const search = el.querySelector(".ho-selpop-search");
    search.addEventListener("input", () => filterSelPopover());
    search.focus();
    await refreshSelPopover();
  }
  function filterSelPopover() {
    if (!selPop) return;
    const q = selPop.el.querySelector(".ho-selpop-search").value.toLowerCase();
    selPop.el.querySelectorAll(".ho-selpop-val").forEach((v) => { v.hidden = !!q && !v.textContent.toLowerCase().includes(q); });
  }
  async function refreshSelPopover() {
    if (!selPop) return;
    const { field, el } = selPop;
    const list = el.querySelector(".ho-selpop-list");
    let values;
    try { values = (await api.getFieldValues(ctx.appId, field, st.selections)).values || []; }
    catch (e) { if (selPop?.el === el) list.innerHTML = `<div class="ho-selpop-empty">${esc(e.message)}</div>`; return; }
    if (selPop?.el !== el) return;
    const chosen = new Set(st.selections[field] || []);
    // Primero lo seleccionado, después lo posible y al final lo excluido.
    const rank = (v) => (chosen.has(v.value) ? 0 : v.state === "possible" || v.state === "optional" ? 1 : v.state === "alternative" ? 2 : 3);
    values = [...values].sort((a, b) => rank(a) - rank(b));
    list.innerHTML = values.length ? values.map((v, i) => {
      const on = chosen.has(v.value);
      return `<div class="ho-selpop-val st-${on ? "selected" : esc(v.state || "possible")}" data-i="${i}" role="option" aria-selected="${on}" title="${esc(fmt(v.value))}">
        <span class="ho-selpop-check">${on ? "✓" : ""}</span><span>${esc(fmt(v.value))}</span></div>`;
    }).join("") : `<div class="ho-selpop-empty">Sin valores.</div>`;
    list.querySelectorAll(".ho-selpop-val").forEach((row) => row.addEventListener("click", () => toggleSelection(field, values[Number(row.dataset.i)].value)));
    filterSelPopover();
  }

  /* ======================================================================
     Barra de herramientas, teclado y tamaño
     ====================================================================== */
  mount.querySelector(".ho-toolbar").addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || b.disabled) return;
    const act = b.dataset.act;
    if (act === "toggleEdit") { if (st.edit && saveTimer) saveNow(); setEdit(!st.edit); return; }
    if (act === "activos") { st.assetsOpen = !st.assetsOpen; renderChrome(); relayout(); return; }
    if (act === "props") { st.propsOpen = !st.propsOpen; renderChrome(); relayout(); return; }
    if (act === "hojas") {
      if (!st.edit) return;
      if (st.rail === act && st.assetsOpen) st.assetsOpen = false;
      else { st.rail = act; st.assetsOpen = true; }
      renderChrome();
      relayout();
      return;
    }
    if (act === "cut") cutSel();
    if (act === "copy") copySel();
    if (act === "paste") paste();
    if (act === "delete") deleteSel();
    if (act === "undo") undo();
    if (act === "redo") redo();
  });

  on(document, "keydown", (e) => {
    if (!mount.isConnected) return;
    if (e.key === "Escape") { if (!modal.hidden) closeModal(); else if (!pop.hidden) closePop(); else if (st.selectedId) { st.selectedId = null; relayout(); renderProps(); } return; }
    if (!st.edit || !modal.hidden) return;
    if (e.target.closest && e.target.closest("input, textarea, select, .CodeMirror")) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === "z") { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && k === "y") { e.preventDefault(); redo(); }
    else if ((e.ctrlKey || e.metaKey) && k === "c") copySel();
    else if ((e.ctrlKey || e.metaKey) && k === "x") cutSel();
    else if ((e.ctrlKey || e.metaKey) && k === "v") paste();
    else if (e.key === "Delete" || e.key === "Backspace") { if (st.selectedId) { e.preventDefault(); deleteSel(); } }
  });

  // Recalcula la rejilla solo si cambió el tamaño visible, en el siguiente frame
  // (evita el bucle "ResizeObserver loop" al cambiar la altura de la rejilla).
  let lastSize = "";
  let rafId = 0;
  /* ======================================================================
     Menú "···" de la hoja (montado por el shell, opera sobre esta vista)
     ====================================================================== */
  function registerSheetMenu() {
    if (typeof window.__dsRegisterSheetMenu !== "function") return;
    window.__dsRegisterSheetMenu({
      appId: () => ctx.appId,
      can: (perm) => ctx.can(perm),
      getSheet: () => (st.sheet ? { id: st.sheet.id, title: st.sheet.title, description: st.sheet.description, visibility: st.sheet.visibility } : null),
      toast: (msg, kind) => status(msg, kind === "error" || kind === "warn"),
      duplicateSheet: () => { if (st.sheet) return duplicateSheet(st.sheets.find((s) => s.id === st.sheet.id)); },
      deleteSheet: () => { if (st.sheet) return removeSheet(st.sheets.find((s) => s.id === st.sheet.id)); },
      setVisibility: async (v) => {
        if (!st.sheet) return;
        try {
          const saved = await api.setSheetVisibility(ctx.appId, st.sheet.id, v);
          st.sheet.visibility = saved.visibility;
          const i = st.sheets.findIndex((s) => s.id === st.sheet.id);
          if (i >= 0) st.sheets[i] = saved;
          status(v === "publica" ? "Hoja publicada: los visualizadores la verán cuando la app esté en Producción." : "Hoja devuelta a borrador.");
        } catch (e) { status("No se pudo cambiar la visibilidad: " + e.message, true); }
      },
      openDetails: () => openSheetDetails(),
      openEmbed: () => openEmbed(),
      openConfig: () => openSheetConfig(),
      setTouchMode: (on) => { st.touch = on; root.classList.toggle("touch", on); localStorage.setItem(LS("touch"), on ? "1" : "0"); },
      touchMode: () => !!st.touch,
    });
  }

  function openSheetDetails() {
    const s = st.sheet;
    if (!s) return;
    openModalHtml(`
      <div class="ho-modal-head"><h3>Detalles de la hoja</h3><button class="ho-x" data-close>✕</button></div>
      <div class="ho-modal-body">
        <dl class="ho-details">
          <dt>Título</dt><dd>${esc(s.title)}</dd>
          <dt>Descripción</dt><dd>${esc(s.description || "—")}</dd>
          <dt>Estado</dt><dd>${s.visibility === "publica" ? "Publicada" : "Borrador"}</dd>
          <dt>Objetos</dt><dd>${s.objects.length}</dd>
          <dt>Aplicación</dt><dd>${esc(ctx.app?.name || ctx.appId)}</dd>
        </dl>
      </div>
      <div class="ho-modal-foot"><button class="ho-btn" data-close>Cerrar</button></div>`, "small");
  }

  function openEmbed() {
    // Incrustar de verdad = un embed con token (módulo Embedding). Se abre con esta app y hoja ya elegidas.
    const s = st.sheet;
    if (!s) return;
    if (ctx.can("embed:manage")) {
      location.href = `embedding.html?new=1&app=${encodeURIComponent(ctx.appId)}&sheet=${encodeURIComponent(s.id)}`;
      return;
    }
    openInfo("Incluir hoja", [
      "Para mostrar esta hoja en otra página web se crea un embed (ID + token de solo lectura) en el módulo Embedding.",
      "Tu usuario no tiene el permiso «Gestionar embedding»: pídele a un administrador que lo cree o que te dé el permiso.",
    ]);
  }

  function openSheetConfig() {
    const s = st.sheet;
    if (!s) return;
    const p = s.props;
    openModalHtml(`
      <div class="ho-modal-head"><h3>Configurar hoja</h3><button class="ho-x" data-close>✕</button></div>
      <div class="ho-modal-body">
        <label class="ho-check"><input type="checkbox" id="cfgTouch" ${st.touch ? "checked" : ""}/> Modo pantalla táctil</label>
        <div class="ho-p-field"><label class="ho-p-label">Formato de pequeña pantalla</label>
          <select id="cfgSmall"><option value="lista" ${p.small !== "cuadricula" ? "selected" : ""}>Vista de lista</option><option value="cuadricula" ${p.small === "cuadricula" ? "selected" : ""}>Vista de cuadrícula</option></select></div>
        <p class="ho-p-hint">Más opciones de configuración llegarán en próximas versiones.</p>
      </div>
      <div class="ho-modal-foot"><button class="ho-btn" data-close>Cerrar</button><button class="ho-btn primary" id="cfgOk">Aplicar</button></div>`, "small");
    modal.querySelector("#cfgOk").addEventListener("click", () => {
      st.touch = modal.querySelector("#cfgTouch").checked;
      root.classList.toggle("touch", st.touch);
      pushHistory();
      p.small = modal.querySelector("#cfgSmall").value;
      closeModal();
      relayout();
      scheduleSave();
    });
  }

  const ro = new ResizeObserver(() => {
    const size = `${scroll.clientWidth}x${scroll.clientHeight}`;
    if (size === lastSize) return;
    lastSize = size;
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => { if (st.sheet) relayout(); });
  });
  ro.observe(scroll);

  /* ======================================================================
     Carga inicial (al final: todas las funciones y constantes ya existen)
     ====================================================================== */
  await Promise.all([loadFields(), loadMasters(), loadVariables()]);
  try { st.sheets = await api.listSheets(ctx.appId); } catch (e) { st.sheets = []; status(`No se pudieron cargar las hojas: ${e.message}`, true); }
  // ?sheet=<id> (p. ej. al venir de "Asociar a" en Experimentos de ML) gana sobre la última abierta.
  const wanted = ctx.sheetId || new URLSearchParams(location.search).get("sheet");
  const lastId = localStorage.getItem(LS("last"));
  // Embedding de varias hojas: el visor recibe la lista y una forma de cambiar de hoja sin perder los filtros.
  if (typeof ctx.onSheets === "function") ctx.onSheets({
    sheets: st.sheets.map((s) => ({ id: s.id, title: s.title })),
    open: (id) => { const s = st.sheets.find((x) => x.id === id); if (s && s.id !== st.sheet?.id) openSheet(s); },
  });
  openSheet(st.sheets.find((s) => s.id === wanted) || st.sheets.find((s) => s.id === lastId) || st.sheets[0] || null, { quiet: true });

  // Registrar el menú "···" del crumb (acciones de la hoja activa).
  if (!ctx.embed) registerSheetMenu();

  // Estrellita: una sola instancia; su personalidad depende de st.edit. (Sin ella en embedding.)
  if (!ctx.embed) unmountStar = mountEstrellita({
    appId: ctx.appId,
    persona: "analista de datos",
    title: "Analista",
    greeting: "Soy tu analista. Pregúntame sobre el tablero, los KPIs, los gráficos o las selecciones activas.",
    sendFn: api.aiAnalizar,
    buildContext: buildAnalistaContext,
  });
  syncEstrellita();

  /* ======================================================================
     Limpieza al salir de la vista
     ====================================================================== */
  // Aplica el modo táctil guardado.
  root.classList.toggle("touch", !!st.touch);

  return () => {
    if (st.edit) designSpace(false);
    if (saveTimer) saveNow();
    cancelAnimationFrame(rafId);
    ro.disconnect();
    destroyAllContent();
    if (typeof window.__dsRegisterSheetMenu === "function") window.__dsRegisterSheetMenu(null);
    if (unmountStar) { try { unmountStar(); } catch {} }
    listeners.forEach(([t, ev, fn, opts]) => t.removeEventListener(ev, fn, opts));
  };
}
