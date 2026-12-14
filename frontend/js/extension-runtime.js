// extension-runtime.js — «Gráficas personalizadas»: ejecuta extensiones de visualización de Qlik Sense (.qext +
// módulo AMD) dentro de las hojas de PROTHEO.
//
// · Cargador AMD mínimo por extensión: define/require, rutas relativas a sus archivos, «text!» y «css!».
// · Módulos simulados: «qlik» (Promise, navigation, currApp con campos y variables básicos), «jquery» (se descarga
//   solo si la extensión lo pide) y «angular» (vacío).
// · Los datos salen del motor de PROTHEO (/apps/{id}/query) y se entregan como un hipercubo de Qlik
//   (layout.qHyperCube con qDimensionInfo, qMeasureInfo, qDataPages, qGrandTotalRow…).
// · backendApi.getData / selectValues: las selecciones usan el mismo mecanismo que los gráficos nativos.
//
// Las extensiones las instala un administrador (Configuración → Extensiones): su código se ejecuta en la página,
// igual que en Qlik Sense.

import * as api from "./api.js";
import { formatValue, normFormat } from "./num-format.js";

/** Tipos de objeto de las extensiones activas (se suman a los gráficos nativos). */
export const EXT_TYPES = [];

const MAX_ROWS = 2000;     // filas máximas del hipercubo
const MAX_DIM2 = 60;       // valores máximos de la 2.ª dimensión
const modules = new Map(); // id@updated_at -> Promise<module>
let jqueryPromise = null;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* =========================== Catálogo =========================== */

/** Lee las extensiones activas y registra un tipo de objeto por cada una. */
export async function loadExtensionTypes() {
  let list = [];
  try { list = await api.listExtensions(); } catch { list = []; }
  EXT_TYPES.length = 0;
  for (const ext of list.filter((x) => x.enabled)) {
    EXT_TYPES.push({
      type: `ext:${ext.name}`, label: ext.title || ext.name, icon: "kpi", group: "ext", available: true,
      render: "extension", desc: ext.description || "", ext,
      roles: { dims: { min: 0, max: 2, labels: ["Dimensión"] }, measures: { min: 1, max: 6, labels: ["Medida"] } },
      size: { w: 6, h: 5 }, axes: false, legend: false, presentation: [],
    });
  }
  // Los límites de dimensiones y medidas los declara la propia extensión (definition.items.*.uses).
  await Promise.all(EXT_TYPES.map(async (def) => {
    try {
      const mod = await loadModule(def.ext);
      applyLimits(def, mod);
    } catch (e) { def.loadError = e.message; }
  }));
  return EXT_TYPES;
}

function applyLimits(def, mod) {
  const items = mod?.definition?.items || {};
  for (const it of Object.values(items)) {
    if (!it || typeof it !== "object") continue;
    const lim = { min: Number.isFinite(+it.min) ? +it.min : undefined, max: Number.isFinite(+it.max) ? +it.max : undefined };
    if (it.uses === "dimensions") {
      def.roles.dims.min = lim.min ?? 0;
      def.roles.dims.max = Math.min(lim.max ?? 2, 2);
    }
    if (it.uses === "measures") {
      def.roles.measures.min = lim.min ?? 0;
      def.roles.measures.max = lim.max ?? 6;
    }
  }
}

/* =========================== Cargador AMD =========================== */

async function fetchText(ext, rel) {
  const r = await fetch(ext.base_url + rel.split("/").map(encodeURIComponent).join("/"), { headers: { ...api.authHeader() } });
  if (!r.ok) throw new Error(`No se encontró «${rel}» en la extensión ${ext.title || ext.name}.`);
  return r.text();
}

function resolvePath(from, dep) {
  const base = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
  const parts = (dep.startsWith(".") ? base + dep : dep).split("/");
  const out = [];
  for (const p of parts) { if (p === "..") out.pop(); else if (p && p !== ".") out.push(p); }
  return out.join("/");
}

function injectCss(ext, text) {
  const id = `ds-ext-css-${ext.id}-${btoa(unescape(encodeURIComponent(text.length + ":" + text.slice(0, 40)))).replace(/[^a-z0-9]/gi, "")}`;
  if (document.getElementById(id)) return;
  const s = document.createElement("style");
  s.id = id;
  s.textContent = text;
  document.head.appendChild(s);
}

function loadJquery() {
  if (window.jQuery) return Promise.resolve(window.jQuery);
  jqueryPromise ||= new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = "https://code.jquery.com/jquery-3.7.1.min.js";
    s.onload = () => ok(window.jQuery);
    s.onerror = () => fail(new Error("No se pudo cargar jQuery, que la extensión necesita."));
    document.head.appendChild(s);
  });
  return jqueryPromise;
}

/** Carga (una vez por versión) el módulo principal de una extensión. */
export function loadModule(ext) {
  const key = `${ext.id}@${ext.updated_at}`;
  if (!modules.has(key)) {
    const p = createLoader(ext)(ext.entry).catch((e) => { modules.delete(key); throw e; });
    modules.set(key, p);
  }
  return modules.get(key);
}

function createLoader(ext) {
  const registry = new Map();
  async function dependency(dep, from) {
    if (dep === "qlik" || dep === "js/qlik") return QLIK;
    if (dep === "jquery" || dep === "jQuery") return loadJquery();
    if (dep === "angular") return { module: () => ({}), element: (x) => x };
    if (dep === "underscore" || dep === "lodash") return window._ || {};
    if (dep.startsWith("text!")) return fetchText(ext, resolvePath(from, dep.slice(5)));
    if (dep.startsWith("css!")) {
      let path = resolvePath(from, dep.slice(4));
      if (!/\.css$/i.test(path)) path += ".css";
      injectCss(ext, await fetchText(ext, path));
      return {};
    }
    if (/^(https?:)?\/\//.test(dep) || dep.startsWith("general.")) throw new Error(`La extensión pide un recurso externo no disponible: ${dep}`);
    let path = resolvePath(from, dep);
    if (!/\.js$/i.test(path)) path += ".js";
    return evaluate(path);
  }
  function evaluate(path) {
    if (registry.has(path)) return registry.get(path);
    const p = (async () => {
      const code = await fetchText(ext, path);
      const defs = [];
      const define = (...args) => { defs.push(args); };
      define.amd = { jQuery: true };
      const localRequire = (deps, cb) => {
        if (typeof deps === "string") throw new Error(`require síncrono no soportado: ${deps}`);
        Promise.all(deps.map((d) => dependency(d, path))).then((vals) => cb && cb(...vals));
      };
      localRequire.toUrl = (u) => ext.base_url + resolvePath(path, u);
      // eslint-disable-next-line no-new-func
      new Function("define", "require", "requirejs", `${code}\n//# sourceURL=protheo-ext/${ext.name}/${path}`)(define, localRequire, localRequire);
      if (!defs.length) return {};
      const args = defs[defs.length - 1].slice();
      if (typeof args[0] === "string") args.shift();
      let deps = Array.isArray(args[0]) ? args.shift() : null;
      const factory = args[0];
      if (typeof factory !== "function") return factory;
      if (!deps) deps = factory.length ? ["require", "exports", "module"].slice(0, factory.length) : [];
      const exportsObj = {};
      const moduleObj = { exports: exportsObj, id: path };
      const vals = await Promise.all(deps.map((d) => d === "exports" ? exportsObj : d === "module" ? moduleObj
        : d === "require" ? localRequire : dependency(d, path)));
      const ret = factory(...vals);
      return ret !== undefined ? ret : moduleObj.exports;
    })();
    registry.set(path, p);
    return p;
  }
  return evaluate;
}

/* =========================== Módulo «qlik» simulado =========================== */

let current = null; // contexto del objeto que se está pintando (para selecciones desde qlik.currApp)
const QLIK = {
  Promise,
  navigation: {
    getMode: () => (current && !current.interactive ? "edit" : "analysis"),
    gotoSheet: (id) => window.dispatchEvent(new CustomEvent("ds:goto-sheet", { detail: { id } })),
    setMode: () => true,
    isModeAllowed: () => false,
  },
  currApp: () => APP,
  openApp: () => APP,
  table: () => ({ rows: [], headers: [] }),
  theme: { getApplied: () => Promise.resolve({ properties: { palettes: { data: [] } }, getStyle: () => undefined }) },
  setOnError: () => {},
  resize: () => window.dispatchEvent(new Event("resize")),
  getGlobal: () => ({}),
};
const APP = {
  id: "",
  field: (name) => ({
    selectValues: (values, toggle) => {
      if (!current?.interactive) return Promise.resolve();
      (values || []).forEach((v) => current.onSelect(name, typeof v === "object" ? (v.qText ?? v.qNum) : v, toggle));
      return Promise.resolve(true);
    },
    clear: () => Promise.resolve(true),
    selectMatch: () => Promise.resolve(true),
    getData: () => ({ rows: [], OnData: { bind: () => {} } }),
  }),
  clearAll: () => Promise.resolve(true),
  variable: {
    getContent: (n, cb) => { const r = { qContent: { qString: "", qIsNum: false } }; if (cb) cb(r); return Promise.resolve(r); },
    getByName: () => Promise.resolve({ getContent: () => Promise.resolve({ qContent: { qString: "" } }) }),
    setStringValue: () => Promise.resolve(),
    setNumValue: () => Promise.resolve(),
  },
  getObject: () => Promise.resolve(),
  getAppLayout: (cb) => { const l = { qTitle: "" }; if (cb) cb(l); return Promise.resolve({ layout: l }); },
  visualization: { create: () => Promise.resolve({ show: () => {}, close: () => {} }) },
  createCube: () => Promise.resolve(),
  createGenericObject: () => Promise.resolve(),
  destroySessionObject: () => Promise.resolve(),
  getList: () => Promise.resolve(),
  model: { enigmaModel: null },
};

/* =========================== Propiedades por defecto =========================== */

function setPath(obj, path, value) {
  const parts = String(path).split(".");
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof o[parts[i]] !== "object" || o[parts[i]] === null) o[parts[i]] = {};
    o = o[parts[i]];
  }
  if (!(parts[parts.length - 1] in o)) o[parts[parts.length - 1]] = value;
}

/** Recorre la definición y reúne los valores por defecto: generales y por medida/dimensión (refs «qDef.…»). */
function collectDefaults(node, out, scope = "root") {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { node.forEach((n) => collectDefaults(n, out, scope)); return; }
  let next = scope;
  if (node.uses === "measures") next = "measure";
  else if (node.uses === "dimensions") next = "dimension";
  if (node.ref && "defaultValue" in node && typeof node.defaultValue !== "function") {
    const target = next === "measure" ? out.measure : next === "dimension" ? out.dimension : out.root;
    target.push([node.ref, node.defaultValue]);
  }
  if (node.items) collectDefaults(Object.values(node.items), out, next);
}

function defaultsOf(mod) {
  const out = { root: [], measure: [], dimension: [] };
  collectDefaults(mod?.definition || {}, out);
  return out;
}

function deepClone(x) { try { return JSON.parse(JSON.stringify(x ?? {})); } catch { return {}; } }

/* =========================== Datos → hipercubo =========================== */

const numFmt = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
const isNum = (v) => v !== null && v !== "" && Number.isFinite(Number(v));

function dimCell(value, elem, fmt) {
  const isNull = value === null || value === undefined || value === "";
  return { qText: isNull ? "-" : normFormat(fmt) ? String(formatValue(isNum(value) ? Number(value) : value, fmt)) : String(value), qNum: isNum(value) ? Number(value) : "NaN", qElemNumber: isNull ? -2 : elem, qState: "O", qIsNull: isNull };
}
/** Celda de medida: qText sale con el formato numérico del elemento (propio o de la maestra); qNum conserva el número. */
function measCell(v, fmt) {
  const isNull = v === null || v === undefined || Number.isNaN(Number(v));
  return isNull ? { qText: "-", qNum: "NaN", qElemNumber: 0, qState: "L", qIsNull: true }
    : { qText: normFormat(fmt) ? String(formatValue(Number(v), fmt)) : numFmt.format(Number(v)), qNum: Number(v), qElemNumber: 0, qState: "L" };
}

/** Consulta PROTHEO y arma el hipercubo de Qlik (hasta 2 dimensiones y las medidas pedidas). */
async function buildCube(ctx) {
  const { appId, dims, measures, measureSpec, selections } = ctx;
  const specs = measures.map((m) => measureSpec(m, { label: m.label }));
  const mf = ctx.measureFmts || [], df = ctx.dimFmts || [];   // formato numérico efectivo (propio o de la maestra)
  const nd = Math.min(dims.length, 2), nm = specs.length;
  const elems = Array.from({ length: nd }, () => new Map()); // valor -> elemNumber
  const values = Array.from({ length: nd }, () => []);       // elemNumber -> valor
  const elemOf = (i, v) => {
    const k = v === null || v === undefined ? "" : String(v);
    if (!elems[i].has(k)) { elems[i].set(k, values[i].length); values[i].push(v); }
    return elems[i].get(k);
  };
  const dimSpec = (d) => ({ table: d.table, field: d.field, ...(d.expr ? { expr: d.expr } : {}) });
  let rows = [];
  let totals = null;
  if (!nm) return { rows: [], totals: [], nd, nm, values };
  if (nd === 0) {
    const r = await api.query(appId, { measures: specs, selections });
    rows = [specs.map((_, i) => measCell((r.values || [])[i] ?? (i === 0 ? r.value : null), mf[i]))];
    totals = rows[0];
  } else {
    const t = await api.query(appId, { measures: specs, selections });
    totals = specs.map((_, i) => measCell((t.values || [])[i] ?? (i === 0 ? t.value : null), mf[i]));
    const one = async (sel) => {
      const r = await api.query(appId, { dimension: dimSpec(dims[0]), measures: specs, selections: sel });
      const series = r.series && r.series.length ? r.series : [{ values: r.values || [] }];
      return (r.labels || []).map((lab, k) => ({ lab, vals: specs.map((_, i) => series[i]?.values?.[k]) }));
    };
    if (nd === 1) {
      rows = (await one(selections)).map(({ lab, vals }) => [dimCell(lab, elemOf(0, lab), df[0]), ...vals.map((x, i) => measCell(x, mf[i]))]);
    } else {
      const second = (await api.getFieldValues(appId, dims[1].field, selections, MAX_DIM2)).values || [];
      for (const v of second.slice(0, MAX_DIM2)) {
        const val = v.value ?? v;
        const part = await one({ ...selections, [dims[1].field]: [val] });
        part.forEach(({ lab, vals }) => rows.push([dimCell(lab, elemOf(0, lab), df[0]), dimCell(val, elemOf(1, val), df[1]), ...vals.map((x, i) => measCell(x, mf[i]))]));
        if (rows.length >= MAX_ROWS) break;
      }
    }
  }
  return { rows: rows.slice(0, MAX_ROWS), totals: totals || [], nd, nm, values };
}

function buildLayout(def, mod, ctx, cube) {
  const d = defaultsOf(mod);
  const init = deepClone(mod?.initialProperties || {});
  delete init.qHyperCubeDef;
  const layout = { ...init };
  const saved = deepClone(ctx.props.extProps || {});
  Object.assign(layout, saved);
  d.root.forEach(([ref, v]) => setPath(layout, ref, deepClone(v)));
  layout.qInfo = { qId: ctx.objId, qType: def.ext.name };
  layout.visualization = def.ext.name;
  layout.title = ctx.props.extTitle || "";
  layout.subtitle = "";
  layout.footnote = "";
  layout.showTitles = false;
  layout.qSelectionInfo = {};
  const colVals = (c) => cube.rows.map((r) => r[c]).filter((x) => x && typeof x.qNum === "number");
  const minMax = (c) => { const v = colVals(c).map((x) => x.qNum); return v.length ? [Math.min(...v), Math.max(...v)] : [0, 0]; };
  const perItem = (list, i) => { const o = {}; list.forEach(([ref, v]) => { if (ref.startsWith("qDef.")) setPath(o, ref.slice(5), deepClone(v)); }); return Object.assign(o, deepClone((ctx.props.extItems || {})[i] || {})); };
  const qDimensionInfo = ctx.dims.slice(0, cube.nd).map((dm, i) => {
    const [mn, mx] = minMax(i);
    return { qFallbackTitle: dm.label || dm.field, qGroupFieldDefs: [dm.field], qCardinal: cube.values[i].length, qSortIndicator: "A",
      qApprMaxGlyphCount: 20, qIsAutoFormat: true, qNumFormat: { qType: "U", qnDec: 10, qUseThou: 0 }, qMin: mn, qMax: mx,
      qTags: [], qStateCounts: {}, qGroupFallbackTitles: [dm.label || dm.field], qGroupPos: 0, cId: `d${i}`, ...perItem(d.dimension, `d${i}`) };
  });
  const qMeasureInfo = ctx.measures.map((m, i) => {
    const [mn, mx] = minMax(cube.nd + i);
    return { qFallbackTitle: m.label || m.field, qApprMaxGlyphCount: 12, qCardinal: 0, qSortIndicator: "D", qIsAutoFormat: !normFormat((ctx.measureFmts || [])[i]),
      qNumFormat: { qType: "U", qnDec: 10, qUseThou: 0, qFmt: "", qDec: ",", qThou: "." }, qMin: mn, qMax: mx,
      qAttrExprInfo: [], qAttrDimInfo: [], cId: `m${i}`, ...perItem(d.measure, `m${i}`) };
  });
  const width = cube.nd + cube.nm;
  layout.qHyperCube = {
    qSize: { qcx: width, qcy: cube.rows.length },
    qDimensionInfo, qMeasureInfo,
    qEffectiveInterColumnSortOrder: Array.from({ length: width }, (_, i) => i),
    qGrandTotalRow: cube.totals,
    qDataPages: [{ qMatrix: cube.rows, qArea: { qLeft: 0, qTop: 0, qWidth: width, qHeight: cube.rows.length }, qTails: [] }],
    qPivotDataPages: [], qStackedDataPages: [], qMode: "S", qNoOfLeftDims: -1, qTreeNodesOnDim: [], qColumnOrder: [],
  };
  return layout;
}

/* =========================== $element =========================== */

function wrap(el) {
  if (window.jQuery) return window.jQuery(el);
  const w = [el];
  Object.assign(w, {
    length: 1,
    html(h) { if (h === undefined) return el.innerHTML; el.innerHTML = h; return w; },
    empty() { el.innerHTML = ""; return w; },
    append(c) { if (typeof c === "string") el.insertAdjacentHTML("beforeend", c); else el.appendChild(c[0] || c); return w; },
    find(s) { return wrapList([...el.querySelectorAll(s)]); },
    width() { return el.clientWidth; },
    height() { return el.clientHeight; },
    css(k, v) { if (typeof k === "object") Object.assign(el.style, k); else if (v === undefined) return getComputedStyle(el)[k]; else el.style[k] = v; return w; },
    on(ev, fn) { ev.split(" ").forEach((e) => el.addEventListener(e.split(".")[0], fn)); return w; },
    off() { return w; },
    addClass(c) { el.classList.add(...c.split(" ").filter(Boolean)); return w; },
    removeClass(c) { el.classList.remove(...c.split(" ").filter(Boolean)); return w; },
    attr(k, v) { if (v === undefined) return el.getAttribute(k); el.setAttribute(k, v); return w; },
    each(fn) { fn.call(el, 0, el); return w; },
    get(i) { return i === undefined ? [el] : el; },
    scope: () => ({}),
  });
  return w;
}
function wrapList(list) {
  const w = list.slice();
  w.each = (fn) => { list.forEach((e, i) => fn.call(e, i, e)); return w; };
  w.on = (ev, fn) => { list.forEach((e) => ev.split(" ").forEach((x) => e.addEventListener(x.split(".")[0], fn))); return w; };
  w.html = (h) => { list.forEach((e) => { e.innerHTML = h; }); return w; };
  w.css = (k, v) => { list.forEach((e) => { if (typeof k === "object") Object.assign(e.style, k); else e.style[k] = v; }); return w; };
  return w;
}

/* =========================== Pintar =========================== */

/**
 * Dibuja una extensión dentro del cuerpo de un objeto de la hoja. Devuelve la función de limpieza.
 * ctx: {appId, objId, props, dims[], measures[], measureSpec, selections, interactive, onSelect, isStale}
 */
export async function renderExtension(body, def, ctx) {
  const fail = (msg) => {
    body.innerHTML = `<div class="ho-obj-msg err"><strong>${esc(def.label)}</strong><br>${esc(msg)}</div>`;
  };
  let mod;
  try { mod = await loadModule(def.ext); } catch (e) { fail(`No se pudo cargar la extensión: ${e.message}`); return null; }
  if (ctx.isStale()) return null;
  if (!mod || typeof mod.paint !== "function") { fail("La extensión no tiene función paint()."); return null; }
  let cube;
  try { cube = await buildCube(ctx); } catch (e) { fail(e.message); return null; }
  if (ctx.isStale()) return null;

  body.innerHTML = "";
  const host = document.createElement("div");
  host.className = "ds-ext-host qv-object-content-container";
  host.style.cssText = "position:relative;width:100%;height:100%;overflow:hidden";
  body.appendChild(host);
  const layout = buildLayout(def, mod, ctx, cube);
  const $el = wrap(host);
  const inst = Object.create(mod);
  Object.assign(inst, {
    $element: $el,
    $scope: { layout, options: {}, $on: () => () => {}, $watch: () => () => {}, $apply: (f) => f && f() },
    options: { interactionState: ctx.interactive ? 1 : 2, noInteraction: !ctx.interactive, noSelections: !ctx.interactive },
    layout,
    backendApi: {
      model: { layout, id: ctx.objId },
      isSnapshot: false,
      getRowCount: () => cube.rows.length,
      getData: (pages) => Promise.resolve((pages || []).map((pg) => {
        const top = pg.qTop || 0, h = pg.qHeight || cube.rows.length;
        return { qMatrix: cube.rows.slice(top, top + h), qArea: { qLeft: 0, qTop: top, qWidth: layout.qHyperCube.qSize.qcx, qHeight: Math.min(h, cube.rows.length - top) }, qTails: [] };
      })),
      eachDataRow: (fn) => cube.rows.forEach((r, i) => fn(i, r)),
      getDimensionInfos: () => layout.qHyperCube.qDimensionInfo,
      getMeasureInfos: () => layout.qHyperCube.qMeasureInfo,
      selectValues: (dimNo, elemNumbers, toggle) => {
        if (!ctx.interactive) return Promise.resolve(false);
        const dm = ctx.dims[dimNo];
        if (!dm) return Promise.resolve(false);
        (elemNumbers || []).forEach((n) => { if (n >= 0 && n < cube.values[dimNo].length) ctx.onSelect(dm.field, cube.values[dimNo][n], toggle); });
        return Promise.resolve(true);
      },
      clearSelections: () => Promise.resolve(true),
      getProperties: () => Promise.resolve(deepClone(layout)),
      setProperties: () => Promise.resolve(),
      applyPatches: () => Promise.resolve(),
      abortSearch: () => {},
      search: () => Promise.resolve(),
    },
    selectValues: (dimNo, elemNumbers, toggle) => inst.backendApi.selectValues(dimNo, elemNumbers, toggle),
  });

  const paint = () => {
    current = ctx;
    try {
      const r = inst.paint($el, layout);
      if (r && typeof r.catch === "function") r.catch((e) => fail(`Error de la extensión: ${e?.message || e}`));
    } catch (e) {
      fail(`Error de la extensión: ${e?.message || e}`);
    }
  };
  paint();

  let t = null;
  let lastW = host.clientWidth, lastH = host.clientHeight;
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
    if (host.clientWidth === lastW && host.clientHeight === lastH) return;
    lastW = host.clientWidth; lastH = host.clientHeight;
    clearTimeout(t);
    t = setTimeout(() => {
      current = ctx;
      try { (typeof inst.resize === "function" ? inst.resize($el, layout) : inst.paint($el, layout)); } catch (e) { fail(`Error de la extensión: ${e?.message || e}`); }
    }, 120);
  }) : null;
  ro?.observe(host);
  return () => {
    clearTimeout(t);
    ro?.disconnect();
    try { if (typeof inst.destroy === "function") inst.destroy(); } catch { /* sin limpieza propia */ }
    host.remove();
  };
}
