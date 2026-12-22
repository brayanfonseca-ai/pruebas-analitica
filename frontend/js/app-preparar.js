// app-preparar.js — «Preparar datos»: transformación de cada tabla con pasos aplicados, al estilo de Power Query
// (Power BI) y del Gestor de datos de Qlik. Cascada: Carga de datos → Preparar datos → Modelado de datos.
// La cuadrícula muestra TODAS las filas de la tabla, paginadas desde el servidor (POST /prepare/{id}/preview con offset).
//
//   · Izquierda: tablas de la app (filas, nº de pasos y aviso «sin aplicar» si hay pasos que aún no llegaron a los datos).
//     Su menú «⋮» (como el de las consultas de Power Query): duplicar, referenciar, cambiar nombre, combinar, anexar,
//     aplicar mapeo y eliminar.
//   · Centro: cinta (Transformar · Agregar columna · Combinar · Filas) y la muestra de datos con el perfil de cada columna
//     (tipo, barra de válidos/vacíos/errores, nº de distintos y los valores más frecuentes) y su menú de columna.
//   · Derecha: «Pasos aplicados». Clic en un paso = vista previa hasta ese paso; editar, activar/desactivar, arrastrar
//     para reordenar, borrar, deshacer/rehacer. «Aplicar a los datos» reescribe la tabla; «Restablecer» vuelve al origen.
//   · «Unificar tablas relacionadas» (como «Combinar consultas»): con las relaciones del Modelado deja UNA tabla.
// El motor vive en el backend (/apps/{id}/prepare): aquí solo se editan los pasos y se pinta lo que devuelve.

import {
  listPrepare, getPrepare, savePrepareSteps, previewPrepare, applyPrepare, resetPrepare, unifyPrepare, getDataModel,
  derivePrepare, renamePrepareTable, deletePrepareTable,
} from "./api.js";
import { svg } from "./hub-nav.js";
import { esc, toast, modal } from "./ui-kit.js";
import { openExprStudio } from "./expr-studio.js";

const PAGE = 500; // filas por página de la vista completa (el servidor recorre TODAS las filas de la tabla)
const num = (v) => Number(v ?? 0).toLocaleString("es-CO");
const pct = (v) => `${Number(v ?? 0).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %`;
const newId = () => `s_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const clone = (x) => JSON.parse(JSON.stringify(x));

/* ------------------------------ Catálogo de pasos ------------------------------ */
const TYPES = [["text", "Texto"], ["integer", "Número entero"], ["decimal", "Número decimal"], ["date", "Fecha"], ["datetime", "Fecha y hora"], ["boolean", "Verdadero / falso"]];
const TYPE_LABEL = Object.fromEntries(TYPES);
const FNS = [["sum", "Suma"], ["avg", "Promedio"], ["min", "Mínimo"], ["max", "Máximo"], ["count", "Recuento"], ["count_distinct", "Recuento de distintos"]];
const JOINS = [["left", "Externa izquierda (todas las filas de esta tabla)"], ["inner", "Interna (solo las que coinciden)"], ["full", "Externa completa (todas las filas de ambas)"], ["right", "Externa derecha (todas las filas de la otra)"], ["anti", "Anti izquierda (las de esta tabla sin coincidencia)"]];
const OPS = [["=", "es igual a"], ["<>", "no es igual a"], [">", "mayor que"], [">=", "mayor o igual que"], ["<", "menor que"], ["<=", "menor o igual que"], ["contains", "contiene"], ["starts", "empieza por"], ["ends", "termina en"], ["empty", "está vacío"], ["not_empty", "no está vacío"], ["in", "es uno de (separados por coma)"]];
const PARTS = [["year", "Año"], ["quarter", "Trimestre"], ["month", "Mes"], ["month_name", "Nombre del mes"], ["day", "Día"], ["weekday", "Día de la semana"]];
const lab = (list, v) => (list.find((x) => x[0] === v) || [v, v])[1];
const L = (cols) => (cols || []).map((c) => `«${c}»`).join(", ");

// f: campos del diálogo {k, l (etiqueta), t (tipo de control), o (opciones), opt (opcional), ph}.
const JOIN_HELP = {
  left: "Conserva todas las filas de esta tabla y trae los datos de la otra donde coincide la clave; sin coincidencia las columnas traídas quedan vacías.",
  inner: "Conserva solo las filas cuya clave existe en las dos tablas.",
  full: "Conserva todas las filas de las dos tablas; donde no coinciden, lo que falta queda vacío.",
  right: "Conserva todas las filas de la otra tabla y trae los datos de esta donde coincide la clave.",
  anti: "Conserva solo las filas de esta tabla cuya clave no existe en la otra (no trae columnas).",
};
const STEP = {
  set_type: { label: "Cambiar tipo", ico: "type", f: [{ k: "column", l: "Columna", t: "col" }, { k: "type", l: "Tipo de dato", t: "sel", o: TYPES },
    { k: "format", l: "Formato de origen", t: "text", opt: true, ph: "Opcional. Ej.: DD/MM/YYYY o YYYY-MM-DD" },
    { k: "locale", l: "Configuración regional", t: "sel", opt: true, o: [["", "Automática"], ["es-CO", "Español (1.234,5 · DD/MM/AAAA)"], ["en-US", "Inglés (1,234.5 · MM/DD/AAAA)"]] }],
    sum: (p) => `«${p.column}» → ${TYPE_LABEL[p.type] || p.type}${p.format ? ` (${p.format})` : ""}` },
  rename: { label: "Renombrar columna", ico: "rename", f: [{ k: "column", l: "Columna", t: "col" }, { k: "to", l: "Nuevo nombre", t: "text" }], sum: (p) => `«${p.column}» → «${p.to}»` },
  drop: { label: "Quitar columnas", ico: "drop", f: [{ k: "columns", l: "Columnas que se quitan", t: "cols" }], sum: (p) => L(p.columns) },
  keep: { label: "Conservar columnas", ico: "keep", f: [{ k: "columns", l: "Columnas que se conservan (el resto se quita)", t: "cols" }], sum: (p) => L(p.columns) },
  reorder: { label: "Reordenar columnas", ico: "reorder", f: [{ k: "columns", l: "Orden de las columnas", t: "order" }], sum: (p) => L(p.columns) },
  trim: { label: "Recortar espacios", ico: "clean", f: [{ k: "columns", l: "Columnas", t: "cols" }], sum: (p) => L(p.columns) },
  case: { label: "Mayúsculas y minúsculas", ico: "case", f: [{ k: "columns", l: "Columnas", t: "cols" }, { k: "mode", l: "Formato", t: "sel", o: [["upper", "MAYÚSCULAS"], ["lower", "minúsculas"], ["title", "Cada Palabra En Mayúscula"]] }],
    sum: (p) => `${L(p.columns)} en ${({ upper: "mayúsculas", lower: "minúsculas", title: "tipo título" })[p.mode] || p.mode}` },
  replace: { label: "Reemplazar valores", ico: "replace", f: [{ k: "columns", l: "Columnas", t: "cols" }, { k: "find", l: "Valor que se busca", t: "text" },
    { k: "with", l: "Reemplazar con", t: "text", opt: true, ph: "Vacío = quitar el valor" },
    { k: "mode", l: "Coincidencia", t: "sel", o: [["exact", "Celda completa"], ["contains", "Parte del texto"], ["regex", "Expresión regular"]] }],
    sum: (p) => `«${p.find}» → «${p.with ?? ""}» en ${L(p.columns)}` },
  fill: { label: "Rellenar vacíos", ico: "fill", f: [{ k: "columns", l: "Columnas", t: "cols" },
    { k: "mode", l: "Cómo se rellenan", t: "sel", o: [["constant", "Con un valor fijo"], ["previous", "Hacia abajo (valor anterior)"], ["next", "Hacia arriba (valor siguiente)"], ["mean", "Con la media"], ["median", "Con la mediana"]] },
    { k: "value", l: "Valor fijo", t: "text", opt: true, ph: "Solo si eliges «Con un valor fijo»" }],
    sum: (p) => `${L(p.columns)}: ${p.mode === "constant" ? `«${p.value ?? ""}»` : ({ previous: "hacia abajo", next: "hacia arriba", mean: "media", median: "mediana" })[p.mode] || p.mode}` },
  drop_nulls: { label: "Quitar filas vacías", ico: "rows", f: [{ k: "columns", l: "Quitar la fila si está vacía en", t: "cols" }], sum: (p) => L(p.columns) },
  dedupe: { label: "Quitar duplicados", ico: "dedupe", f: [{ k: "columns", l: "Según las columnas (ninguna = fila completa)", t: "cols", opt: true }], sum: (p) => (p.columns?.length ? L(p.columns) : "fila completa") },
  filter: { label: "Filtrar filas", ico: "filter", f: [{ k: "conditions", l: "Condiciones", t: "conds" }, { k: "combine", l: "Se cumplen", t: "sel", o: [["and", "Todas las condiciones (Y)"], ["or", "Alguna condición (O)"]] }],
    sum: (p) => (p.conditions || []).map((c) => `«${c.column}» ${lab(OPS, c.op)}${/empty/.test(c.op) ? "" : ` «${c.value ?? ""}»`}`).join(p.combine === "or" ? " o " : " y ") },
  split: { label: "Dividir columna", ico: "split", f: [{ k: "column", l: "Columna", t: "col" }, { k: "delimiter", l: "Delimitador", t: "text", ph: "Ej.: -  ,  /  o un espacio" },
    { k: "names", l: "Nombres de las columnas nuevas (separados por coma)", t: "names", ph: "Ej.: nombre, apellido" }],
    sum: (p) => `«${p.column}» por «${p.delimiter}» → ${L(p.names)}` },
  concat: { label: "Combinar columnas", ico: "concat", f: [{ k: "columns", l: "Columnas (en el orden en que se marcan)", t: "cols" }, { k: "separator", l: "Separador", t: "text", opt: true, ph: "Ej.: un espacio o « - »" },
    { k: "name", l: "Nombre de la columna nueva", t: "text" }], sum: (p) => `${L(p.columns)} → «${p.name}»` },
  calc: { label: "Columna personalizada", ico: "calc", studio: true, sum: (p) => `«${p.name}» = ${p.expr}` },
  date_parts: { label: "Partes de fecha", ico: "date", f: [{ k: "column", l: "Columna de fecha", t: "col" }, { k: "parts", l: "Partes", t: "multi", o: PARTS },
    { k: "prefix", l: "Prefijo de las columnas nuevas", t: "text", opt: true, ph: "Opcional. Ej.: fecha_" }],
    sum: (p) => `«${p.column}»: ${(p.parts || []).map((x) => lab(PARTS, x).toLowerCase()).join(", ")}` },
  sort: { label: "Ordenar filas", ico: "sort", f: [{ k: "keys", l: "Ordenar por", t: "keys" }], sum: (p) => (p.keys || []).map((k) => `«${k.column}» ${k.desc ? "↓" : "↑"}`).join(", ") },
  group: { label: "Agrupar por", ico: "group", f: [{ k: "by", l: "Agrupar por", t: "cols" }, { k: "aggs", l: "Agregaciones", t: "aggs" }],
    sum: (p) => `${L(p.by)}: ${(p.aggs || []).map((a) => `${lab(FNS, a.fn).toLowerCase()} de «${a.column}»`).join(", ")}` },
  unpivot: { label: "Anular dinamización", ico: "unpivot", f: [{ k: "columns", l: "Columnas que pasan a filas", t: "cols" }, { k: "name_col", l: "Columna de atributo", t: "text", ph: "Atributo" }, { k: "value_col", l: "Columna de valor", t: "text", ph: "Valor" }],
    sum: (p) => `${L(p.columns)} → «${p.name_col}» / «${p.value_col}»` },
  pivot: { label: "Dinamizar columna", ico: "pivot", f: [{ k: "column", l: "Columna cuyos valores pasan a columnas", t: "col" }, { k: "values_column", l: "Columna de valores", t: "col" }, { k: "fn", l: "Agregación", t: "sel", o: FNS }],
    sum: (p) => `«${p.column}» con ${lab(FNS, p.fn).toLowerCase()} de «${p.values_column}»` },
  merge: { label: "Combinar consultas", ico: "merge", f: [{ k: "with_table", l: "Tabla con la que se combina", t: "table" }, { k: "kind", l: "Tipo de combinación", t: "sel", o: JOINS, help: (v) => JOIN_HELP[v] },
    { k: "pairs", l: "Columnas que coinciden", t: "pairs" }, { k: "columns", l: "Columnas que se traen de la otra tabla", t: "rcols" }, { k: "prefix", l: "Prefijo de las columnas traídas", t: "text", opt: true, ph: "Opcional. Ej.: cliente_" }],
    sum: (p, nameOf) => `con «${nameOf(p.with_table)}» (${(p.left_keys || []).map((k, i) => `${k} = ${p.right_keys?.[i]}`).join(", ")}) · ${p.kind}` },
  map: { label: "Mapear valores", ico: "map", f: [{ k: "column", l: "Columna clave de esta tabla", t: "col" }, { k: "with_table", l: "Tabla de mapeo", t: "table" },
    { k: "key", l: "Columna clave del mapa", t: "rcol" }, { k: "value", l: "Columna de valor del mapa", t: "rcol" },
    { k: "as", l: "Nombre de la columna nueva", t: "text", opt: true, ph: "Ej.: descripcion" },
    { k: "replace", l: "Reemplazar la columna clave por el valor mapeado", t: "bool" },
    { k: "default", l: "Valor si no hay coincidencia", t: "text", opt: true, ph: "Vacío = la fila queda vacía" }],
    sum: (p, nameOf) => `«${p.column}» → «${nameOf(p.with_table)}» (${p.key} → ${p.value}) en ${p.replace ? "la misma columna" : `«${p.as}»`}${p.default ? ` · sin coincidencia: «${p.default}»` : ""}` },
  append: { label: "Anexar consultas", ico: "append", f: [{ k: "with_table", l: "Tabla que se anexa debajo", t: "table" }], sum: (p, nameOf) => `filas de «${nameOf(p.with_table)}»` },
};
const DEFAULTS = { set_type: { type: "text" }, case: { mode: "upper" }, replace: { mode: "exact" }, fill: { mode: "constant" }, filter: { combine: "and", conditions: [] },
  merge: { kind: "left" }, map: {}, pivot: { fn: "sum" }, unpivot: { name_col: "Atributo", value_col: "Valor" }, date_parts: { parts: ["year", "month"] }, concat: { separator: " " } };

// Cinta: grupos como las pestañas de Power Query.
const RIBBON = [
  { k: "t", label: "Transformar", items: ["set_type", "rename", "drop", "keep", "reorder", "trim", "case", "replace", "fill", "split"] },
  { k: "a", label: "Agregar columna", items: ["calc", "concat", "date_parts"] },
  { k: "c", label: "Combinar", items: ["merge", "map", "append", "unify"] },
  { k: "f", label: "Filas", items: ["filter", "drop_nulls", "dedupe", "sort", "group", "unpivot", "pivot"] },
];

/* ------------------------------ Iconos ------------------------------ */
const P = {
  type: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 15V9.5L9 9M12.5 9.5h2.5l-2.5 5.5h2.5M18 9h-1.3v6"/>',
  rename: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/><path d="M14 8l3 3"/>',
  drop: '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 4v16M15 10l4 4M19 10l-4 4"/>',
  keep: '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M12 4v16M14.5 12.5l2 2 3.5-4"/>',
  reorder: '<path d="M7 4v16M4 7l3-3 3 3M17 20V4M14 17l3 3 3-3"/>',
  clean: '<path d="M4 20h16M7 16l9-9 3 3-9 9H7z"/><path d="M13.5 9.5l3 3"/>',
  case: '<path d="M3 18 7 6l4 12M4.4 14h5.2M14 12.5a3 3 0 1 1 0 .1zM20 9v9"/>',
  replace: '<path d="M4 8h11l-3-3M20 16H9l3 3"/>',
  fill: '<path d="M6 12 12 6l6 6-6 6z"/><path d="M19 15s2 2.3 2 3.5a2 2 0 0 1-4 0c0-1.2 2-3.5 2-3.5z"/>',
  rows: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 9.5h18M3 14.5h18M14 17l3 3M17 17l-3 3"/>',
  dedupe: '<rect x="7.5" y="7.5" width="12" height="12" rx="2"/><path d="M15.5 7.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h1.5"/>',
  filter: '<path d="M4 5h16l-6 7.5V19l-4 1.5v-8z"/>',
  split: '<path d="M12 3v18M4 8h5M4 12h5M4 16h5M15 8h5M15 12h5M15 16h5"/>',
  concat: '<path d="M4 8h6M4 16h6M10 8c3 0 3 4 6 4M10 16c3 0 3-4 6-4h4"/>',
  calc: '<rect x="4" y="3" width="16" height="18" rx="2.5"/><path d="M8 7.5h8M8.5 12h1M12 12h1M15.5 12h0M8.5 16h1M12 16h1M15.5 15v2"/>',
  date: '<rect x="3.5" y="5" width="17" height="15" rx="2.5"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  sort: '<path d="M7 4v16M4 17l3 3 3-3M13 6h7M13 11h5M13 16h3"/>',
  group: '<rect x="3" y="4" width="7" height="7" rx="1.5"/><rect x="3" y="13" width="7" height="7" rx="1.5"/><path d="M10 7.5h4.5v9H10M14.5 12H21"/>',
  unpivot: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><path d="M15 6h6M15 10h6M7 15v6M3 18h8M17 14v7M14 17.5l3 3.5 3-3.5"/>',
  pivot: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><path d="M6 14v7M10 14v7M14 6h7M14 10h7M17 14l3.5 3.5L17 21"/>',
  merge: '<circle cx="9" cy="12" r="5.5"/><circle cx="15" cy="12" r="5.5"/>',
  map: '<rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="14" y="4" width="7" height="16" rx="1.5"/><path d="M10.5 12h3M12 10.4l1.6 1.6-1.6 1.6"/>',
  append: '<rect x="4" y="3" width="16" height="7" rx="1.5"/><rect x="4" y="14" width="16" height="7" rx="1.5"/><path d="M12 10v4"/>',
  unify: '<rect x="2.5" y="4" width="7" height="7" rx="1.5"/><rect x="2.5" y="13" width="7" height="7" rx="1.5"/><rect x="14.5" y="6" width="7" height="12" rx="1.5"/><path d="M9.5 7.5h2.5V12h2.5M9.5 16.5h2.5V12"/>',
  source: '<ellipse cx="12" cy="6" rx="7.5" ry="3"/><path d="M4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeOff: '<path d="M3 3l18 18M10.6 6a9.6 9.6 0 0 1 1.4-.1c6 0 9.5 6.1 9.5 6.1a16 16 0 0 1-3 3.6M6.4 7.2A15.6 15.6 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4.4-1.1M9.9 10a2.8 2.8 0 0 0 4 4"/>',
  trash: '<path d="M6 7h12l-1 12.2a1.6 1.6 0 0 1-1.6 1.4H8.6A1.6 1.6 0 0 1 7 19.2z"/><path d="M4 7h16M9.5 7V4.8A.8.8 0 0 1 10.3 4h3.4a.8.8 0 0 1 .8.8V7"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13"/>',
  chev: '<path d="m7 10 5 5 5-5"/>',
  grip: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
  play: '<path d="M7 4.5v15l12-7.5z"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.6-5.9M4 4v4.5h4.5"/>',
  warn: '<path d="M12 3.5 2.5 20h19z"/><path d="M12 10v4.5M12 17.3v.2"/>',
  more: '<circle cx="12" cy="5.5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="18.5" r="1.4" fill="currentColor"/>',
  ref: '<rect x="3" y="3.5" width="8" height="8" rx="1.5"/><rect x="13" y="12.5" width="8" height="8" rx="1.5"/><path d="M7 11.5v5h4.5M10 14.5l2 2-2 2"/>',
};
const ico = (n, cls = "") => `<svg class="pp-ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ""}</svg>`;
const normType = (t) => ({ number: "decimal", int: "integer", float: "decimal", double: "decimal", bool: "boolean", string: "text" })[t] || t || "text";
function typeBadge(t) {
  const k = normType(t);
  const txt = { text: "ABC", integer: "123", decimal: "1.2", boolean: "S/N" }[k];
  const title = TYPE_LABEL[k] || t;
  return `<span class="pp-tico t-${esc(k)}" title="${esc(title)}">${txt || ico(k === "datetime" ? "date" : "date")}${k === "datetime" ? "<i>h</i>" : ""}</span>`;
}

/* =================================== Vista =================================== */
export async function render(mount, ctx) {
  const appId = ctx.appId;
  const canEdit = ctx.can("data:import") && !ctx.readOnly;
  const st = { list: null, tid: null, cur: null, steps: [], hist: [], hi: -1, sel: null, prev: null, prevErr: "", busy: false, errs: {}, rels: [], group: "t", seq: 0 };
  const offs = [];
  const on = (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); offs.push(() => el.removeEventListener(ev, fn, opt)); };
  const memKey = `ds.prep.${appId}`;

  mount.innerHTML = `
    <div class="q-subtoolbar pp-toolbar">
      <span class="q-sub-title">Preparar datos</span>
      <p class="mdl-sub">Aquí se transforman los datos antes de analizarlos: tipos de dato, limpieza, columnas nuevas y combinación de tablas.
        Cada cambio queda como un paso aplicado que puedes revisar, mover o deshacer; nada cambia en los datos hasta que pulses <strong>Aplicar a los datos</strong>. Al aplicar, los pasos se escriben como SQL en el bloque de la tabla en el script de Carga de datos.</p>
    </div>
    <div class="pp-shell">
      <aside class="pp-tables" aria-label="Tablas"><div class="pp-side-h">Tablas</div><div id="ppList" class="pp-list"><p class="pp-muted pp-pad">Cargando tablas…</p></div></aside>
      <section class="pp-center" aria-label="Datos">
        <div class="pp-ribbon" id="ppRibbon"></div>
        <div class="pp-banner" id="ppBanner" hidden></div>
        <div class="pp-grid-wrap" id="ppGridWrap"><div class="pp-grid" id="ppGrid"></div><div class="pp-loading" id="ppLoading" hidden><span class="pp-spin"></span>Procesando todas las filas…</div></div>
        <div class="pp-foot" id="ppFoot"></div>
      </section>
      <aside class="pp-steps" aria-label="Pasos aplicados" id="ppSteps"></aside>
    </div>
    <div class="ho-modal-backdrop dm-studio-back" id="ppStudio" hidden></div>`;

  const $ = (s) => mount.querySelector(s);
  const nameOf = (id) => (st.list || []).find((t) => t.table_id === id)?.name || id || "?";

  /* ------------------------------ Datos ------------------------------ */
  async function loadList() {
    try { st.list = await listPrepare(appId); }
    catch (e) { $("#ppList").innerHTML = `<p class="cfg-err">${esc(e.message)}</p>`; st.list = []; renderAll(); return; }
    try { const m = await getDataModel(appId); st.rels = (m?.relations || []).filter((r) => r.state !== "deleted" && r.active !== false); } catch { st.rels = []; }
    renderList();
    const saved = sessionStorage.getItem(memKey);
    const pick = st.list.find((t) => t.table_id === st.tid) || st.list.find((t) => t.table_id === saved) || st.list[0];
    if (pick) await openTable(pick.table_id); else renderAll();
  }

  async function openTable(id) {
    st.tid = id; sessionStorage.setItem(memKey, id);
    st.cur = null; st.prev = null; st.sel = null; st.errs = {}; st.prevErr = ""; st.off = 0;
    renderList(); renderAll(); setLoading(true);
    try {
      st.cur = await getPrepare(appId, id);
    } catch (e) { setLoading(false); $("#ppGrid").innerHTML = `<div class="pp-empty"><p class="cfg-err">No se pudo abrir la tabla: ${esc(e.message)}</p></div>`; return; }
    st.steps = clone(st.cur.steps || []);
    st.hist = [clone(st.steps)]; st.hi = 0;
    renderAll();
    await preview();
  }

  const shownSteps = () => (st.sel == null ? st.steps : st.steps.slice(0, st.sel + 1));
  async function preview() {
    if (!st.tid) return;
    const seq = ++st.seq;
    setLoading(true);
    try {
      const r = await previewPrepare(appId, st.tid, { steps: shownSteps(), offset: st.off || 0, limit: PAGE });
      if (seq !== st.seq) return;
      st.prev = r; st.prevErr = "";
      st.errs = {};
      (r.errors || []).forEach((x) => { st.errs[x.step_id] = x.message; });
    } catch (e) {
      if (seq !== st.seq) return;
      st.prev = null; st.prevErr = e.message;
    }
    setLoading(false);
    renderGrid(); renderSteps();
  }
  function setLoading(v) { const el = $("#ppLoading"); if (el) el.hidden = !v; }

  /** Columnas que existen justo antes del paso i (para los selectores del diálogo). */
  async function columnsBefore(i) {
    if (i >= st.steps.length && st.sel == null && st.prev) return st.prev.columns || [];
    try { const r = await previewPrepare(appId, st.tid, { steps: st.steps.slice(0, i), limit: 1 }); return r.columns || []; }
    catch { return st.cur?.source?.columns || []; }
  }

  /** Guarda la lista de pasos; si el servidor la rechaza (400) se queda la anterior y se muestra el motivo. */
  async function commit(steps, { sel = st.sel, history = true } = {}) {
    try {
      await savePrepareSteps(appId, st.tid, steps);
    } catch (e) { toast(e.message, "err"); return false; }
    st.steps = clone(steps); st.sel = sel != null && sel >= st.steps.length - 1 ? null : sel;
    if (history) { st.hist = st.hist.slice(0, st.hi + 1); st.hist.push(clone(st.steps)); st.hi = st.hist.length - 1; }
    if (st.cur) st.cur.dirty = true;
    const li = (st.list || []).find((t) => t.table_id === st.tid);
    if (li) { li.dirty = true; li.steps_count = st.steps.length; }
    renderList(); renderSteps();
    st.off = 0;
    await preview();
    return true;
  }

  /** Inserta un paso nuevo tras el paso seleccionado (o al final, como Power Query). */
  function addStep(step) {
    const at = st.sel == null ? st.steps.length : st.sel + 1;
    const steps = [...st.steps]; steps.splice(at, 0, step);
    return commit(steps, { sel: st.sel == null ? null : at });
  }

  async function undoRedo(d) {
    const to = st.hi + d;
    if (to < 0 || to >= st.hist.length) return;
    const ok = await commit(clone(st.hist[to]), { sel: null, history: false });
    if (ok) { st.hi = to; renderSteps(); }
  }

  /* ------------------------------ Pintado ------------------------------ */
  function renderAll() { renderRibbon(); renderGrid(); renderSteps(); }

  function renderList() {
    const el = $("#ppList");
    if (!st.list) return;
    if (!st.list.length) {
      el.innerHTML = `<div class="pp-empty sm"><p>Aún no hay tablas en esta app.</p><a class="q-btn sm2" href="#editor">Ir a Carga de datos</a></div>`;
      return;
    }
    el.innerHTML = st.list.map((t) => `
      <div class="pp-tbl ${t.table_id === st.tid ? "on" : ""}" data-t="${esc(t.table_id)}" role="button" tabindex="0" aria-current="${t.table_id === st.tid}" title="${esc(t.name)}">
        <span class="pp-tbl-n">${esc(t.name)}</span>
        <span class="pp-tbl-m">${num(t.rows)} filas · ${num(Array.isArray(t.columns) ? t.columns.length : t.columns)} col. · ${t.steps_count ? `${t.steps_count} paso${t.steps_count === 1 ? "" : "s"}` : "sin pasos"}</span>
        ${t.dirty ? `<span class="cfg-chip pp-dirty" title="Hay pasos que aún no se aplicaron a los datos">sin aplicar</span>` : ""}
        <button type="button" class="cfg-icon pp-tbl-more" data-tm="${esc(t.table_id)}" aria-haspopup="menu" aria-label="Más acciones de «${esc(t.name)}»" title="Más acciones">${ico("more")}</button>
      </div>`).join("");
    el.querySelectorAll("[data-t]").forEach((b) => {
      const go = () => { if (b.dataset.t !== st.tid) openTable(b.dataset.t); };
      b.addEventListener("click", (e) => { if (!e.target.closest("[data-tm]")) go(); });
      b.addEventListener("keydown", (e) => { if ((e.key === "Enter" || e.key === " ") && e.target === b) { e.preventDefault(); go(); } });
    });
    el.querySelectorAll("[data-tm]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (pop && pop.dataset.for === b.dataset.tm) { closePop(); return; }
      tableMenu(b, st.list.find((t) => t.table_id === b.dataset.tm));
    }));
  }

  function related() {
    // Tablas (por nombre) que el Modelado relaciona con otra.
    const s = new Set();
    st.rels.forEach((r) => { if (r.from_table && r.to_table && r.from_table !== r.to_table) { s.add(r.from_table); s.add(r.to_table); } });
    return s;
  }

  function renderRibbon() {
    const el = $("#ppRibbon");
    const g = RIBBON.find((x) => x.k === st.group) || RIBBON[0];
    const noTable = !st.cur || !canEdit;
    const rel = related();
    const btn = (k) => {
      if (k === "unify") {
        const ok = rel.size >= 2;
        return `<button type="button" class="q-btn sm2 pp-rb" data-unify ${noTable || !ok ? "disabled" : ""}
          title="${ok ? "Une las tablas relacionadas en el Modelado en una sola tabla con los datos asociados" : "Las tablas no están relacionadas: relaciónalas primero en «Modelado de datos»"}">${ico("unify")}<span>Unificar tablas relacionadas</span></button>
          ${ok ? "" : `<a class="pp-link" href="#modelo" title="Abrir Modelado de datos para relacionar las tablas">Relacionar en Modelado de datos</a>`}`;
      }
      const s = STEP[k];
      const needOther = (k === "merge" || k === "map" || k === "append") && (st.list || []).length < 2;
      return `<button type="button" class="q-btn sm2 pp-rb" data-add="${k}" ${noTable || needOther ? "disabled" : ""} title="${needOther ? "Hace falta otra tabla en la app" : esc(s.label)}">${ico(s.ico)}<span>${esc(s.label)}</span></button>`;
    };
    el.innerHTML = `
      <div class="cfg-tabs sm pp-tabs" role="tablist">${RIBBON.map((x) => `<button type="button" role="tab" class="cfg-tab ${x.k === g.k ? "on" : ""}" data-g="${x.k}" aria-selected="${x.k === g.k}">${esc(x.label)}</button>`).join("")}</div>
      <div class="cfg-bar pp-bar">${g.items.map(btn).join("")}</div>`;
    el.querySelectorAll("[data-g]").forEach((b) => b.addEventListener("click", () => { st.group = b.dataset.g; renderRibbon(); }));
    el.querySelectorAll("[data-add]").forEach((b) => b.addEventListener("click", () => openStep(b.dataset.add)));
    el.querySelector("[data-unify]")?.addEventListener("click", openUnify);
  }

  function renderGrid() {
    const grid = $("#ppGrid"), foot = $("#ppFoot"), ban = $("#ppBanner");
    if (st.list && !st.list.length) { grid.innerHTML = `<div class="pp-empty"><h3>Sin tablas que preparar</h3><p>Carga datos primero; luego aquí podrás cambiar tipos, limpiar y crear columnas.</p><a class="q-btn primary" href="#editor">Ir a Carga de datos</a></div>`; foot.textContent = ""; ban.hidden = true; return; }
    if (st.sel != null) {
      ban.hidden = false;
      ban.innerHTML = `<span>${ico("eye")} Vista previa ${st.sel < 0 ? "del <strong>origen</strong> (sin pasos)" : `hasta el paso <strong>${st.sel + 1}. ${esc(STEP[st.steps[st.sel]?.type]?.label || "")}</strong>`}. Los pasos nuevos se insertan aquí.</span><button type="button" class="cfg-link" id="ppAll">Ver todos los pasos</button>`;
      ban.querySelector("#ppAll").addEventListener("click", () => { st.sel = null; st.off = 0; preview(); renderGrid(); });
    } else ban.hidden = true;
    if (st.prevErr) { grid.innerHTML = `<div class="pp-empty"><p class="cfg-err">No se pudo calcular la vista previa: ${esc(st.prevErr)}</p><button type="button" class="q-btn" id="ppRetry">Reintentar</button></div>`; grid.querySelector("#ppRetry").addEventListener("click", preview); foot.textContent = ""; return; }
    const p = st.prev;
    if (!p) { if (!grid.querySelector("table")) grid.innerHTML = ""; foot.textContent = ""; return; }
    const cols = p.columns || [];
    if (!cols.length) { grid.innerHTML = `<div class="pp-empty"><p>El resultado no tiene columnas. Revisa el último paso.</p></div>`; foot.textContent = ""; return; }
    const head = cols.map((c, i) => {
      const v = +c.valid_pct || 0, e = +c.empty_pct || 0, x = +c.error_pct || 0;
      const top = (c.top || []).slice(0, 3), max = Math.max(1, ...top.map((t) => +t.count || 0));
      return `<th data-c="${i}"><div class="pp-th">${typeBadge(c.type)}<span class="pp-cn" title="${esc(c.name)}">${esc(c.name)}</span>
          ${canEdit ? `<button type="button" class="pp-cm" data-cm="${i}" aria-label="Opciones de la columna ${esc(c.name)}" title="Opciones de la columna">${ico("chev")}</button>` : ""}</div>
        <div class="pp-q" title="Válidos ${pct(v)} · Vacíos ${pct(e)} · Errores ${pct(x)}"><i class="v" style="width:${v}%"></i><i class="e" style="width:${e}%"></i><i class="x" style="width:${x}%"></i></div>
        <div class="pp-qt"><span class="v">${pct(v)}</span>${e ? `<span class="e">${pct(e)} vacíos</span>` : ""}${x ? `<span class="x">${pct(x)} errores</span>` : ""}</div>
        <div class="pp-dist">${top.map((t) => `<div title="${esc(t.value)}: ${num(t.count)}"><i style="width:${Math.round((+t.count || 0) / max * 100)}%"></i><span>${t.value == null || t.value === "" ? "(vacío)" : esc(t.value)}</span><b>${num(t.count)}</b></div>`).join("")}</div>
        <div class="pp-dc">${num(c.distinct)}${c.distinct_capped ? "+" : ""} distintos</div></th>`;
    }).join("");
    const cell = (v) => {
      if (v == null || v === "") return `<td class="nil">null</td>`;
      if (typeof v === "object" && v.error) return `<td class="err" title="${esc(v.error)}">Error</td>`;
      return `<td>${esc(v)}</td>`;
    };
    const base = +p.offset || 0;
    const rows = (p.rows || []).map((r, ri) => `<tr><td class="rn">${num(base + ri + 1)}</td>${cols.map((_, i) => cell(r[i])).join("")}</tr>`).join("");
    grid.innerHTML = `<table class="pp-table"><thead><tr><th class="rn"></th>${head}</tr></thead><tbody>${rows || `<tr><td class="rn"></td><td colspan="${cols.length}" class="pp-muted pp-pad">Ninguna fila cumple los pasos.</td></tr>`}</tbody></table>`;
    grid.querySelectorAll("[data-cm]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); colMenu(b, cols[+b.dataset.cm]); }));
    const src = st.cur?.source;
    const total = +p.total || (p.rows || []).length, shown = (p.rows || []).length;
    const last = Math.max(0, Math.floor((total - 1) / PAGE) * PAGE);
    foot.innerHTML = `<span class="pp-pager">
        <button type="button" class="cfg-icon" data-pg="0" ${base <= 0 ? "disabled" : ""} title="Primera página" aria-label="Primera página">«</button>
        <button type="button" class="cfg-icon" data-pg="${Math.max(0, base - PAGE)}" ${base <= 0 ? "disabled" : ""} title="Página anterior" aria-label="Página anterior">‹</button>
        <b>Filas ${num(total ? base + 1 : 0)}–${num(base + shown)} de ${num(total)}</b>
        <button type="button" class="cfg-icon" data-pg="${base + PAGE}" ${base + PAGE >= total ? "disabled" : ""} title="Página siguiente" aria-label="Página siguiente">›</button>
        <button type="button" class="cfg-icon" data-pg="${last}" ${base + PAGE >= total ? "disabled" : ""} title="Última página" aria-label="Última página">»</button>
        <label class="pp-goto">Ir a fila <input type="number" min="1" max="${total}" id="ppGoto" /></label>
      </span>
      <span>${cols.length} columnas</span>
      <span>${st.cur?.mode === "script" ? "Tal como la produce el script" : st.cur?.applied_at ? `Aplicado: ${new Date(st.cur.applied_at).toLocaleString("es-CO", { dateStyle: "medium", timeStyle: "short" })}` : "Nunca aplicado"}</span>`;
    const goPage = (o) => { st.off = Math.max(0, Math.min(o, last)); preview(); $("#ppGridWrap").scrollTop = 0; };
    foot.querySelectorAll("[data-pg]").forEach((b) => b.addEventListener("click", () => goPage(+b.dataset.pg)));
    foot.querySelector("#ppGoto")?.addEventListener("keydown", (e) => {
      if (e.key !== "Enter") return;
      const n = Math.max(1, Math.min(total, +e.target.value || 1));
      goPage(Math.floor((n - 1) / PAGE) * PAGE);
    });
  }

  function renderSteps() {
    const el = $("#ppSteps");
    if (!st.cur) { el.innerHTML = `<div class="pp-side-h">Pasos aplicados</div><p class="pp-muted pp-pad">${st.list && !st.list.length ? "Sin tablas." : "Cargando…"}</p>`; return; }
    const dis = canEdit ? "" : "disabled";
    const item = (s, i) => {
      const d = STEP[s.type] || { label: s.type, ico: "gear", sum: () => "" };
      let sum = ""; try { sum = d.sum ? d.sum(s.params || {}, nameOf) : ""; } catch { sum = ""; }
      const err = st.errs[s.id];
      return `<li class="pp-step ${st.sel === i ? "sel" : ""} ${s.enabled === false ? "off" : ""} ${err ? "err" : ""}" data-i="${i}" ${canEdit ? 'draggable="true"' : ""}>
        ${canEdit ? `<span class="pp-grip" title="Arrastra para reordenar">${ico("grip")}</span>` : ""}
        <span class="pp-step-ic">${ico(err ? "warn" : d.ico)}</span>
        <span class="pp-step-t"><b>${i + 1}. ${esc(d.label)}</b><small title="${esc(sum)}">${esc(sum)}</small>${err ? `<em>${esc(err)}</em>` : ""}</span>
        <span class="pp-step-a">
          <button type="button" class="cfg-icon" data-edit="${i}" ${dis} title="Editar el paso" aria-label="Editar el paso ${i + 1}">${ico("gear")}</button>
          <button type="button" class="cfg-icon" data-tog="${i}" ${dis} title="${s.enabled === false ? "Activar el paso" : "Desactivar el paso"}" aria-label="${s.enabled === false ? "Activar" : "Desactivar"} el paso ${i + 1}">${ico(s.enabled === false ? "eyeOff" : "eye")}</button>
          <button type="button" class="cfg-icon danger" data-del="${i}" ${dis} title="Borrar el paso" aria-label="Borrar el paso ${i + 1}">${ico("trash")}</button>
        </span></li>`;
    };
    const scriptMode = st.cur.mode === "script";
    // Lo que el SELECT del script ya hace (se lee del bloque; se cambia editando el script).
    const ss = st.cur.script_steps || [];
    const scriptBlock = scriptMode
      ? `<div class="pp-sub-h">En el script<a class="pp-link" href="#editor" title="Abrir Carga de datos en el bloque de esta tabla">Ver en el script</a></div>
         ${ss.length ? `<ul class="pp-steplist pp-script">${ss.map((s) => `<li class="pp-step ro" title="Línea ${esc(s.line)} · pestaña ${esc(s.tab)}"><span class="pp-step-ic">${ico("source")}</span>
           <span class="pp-step-t"><b>${esc(s.label)}</b><small title="${esc(s.detail)}">${esc(s.detail)}</small></span></li>`).join("")}</ul>`
          : `<p class="pp-muted pp-hint">El bloque de la tabla en el script no hace más que traer sus campos.</p>`}`
      : `<p class="pp-muted pp-hint">${esc(st.cur.mode_reason || "")}</p>`;
    el.innerHTML = `
      <div class="pp-side-h">${scriptMode ? "Preparar datos" : "Pasos aplicados"}
        <span class="pp-undo">
          <button type="button" class="cfg-icon" id="ppUndo" ${!canEdit || st.hi <= 0 ? "disabled" : ""} title="Deshacer (Ctrl+Z)" aria-label="Deshacer">${ico("undo")}</button>
          <button type="button" class="cfg-icon" id="ppRedo" ${!canEdit || st.hi >= st.hist.length - 1 ? "disabled" : ""} title="Rehacer (Ctrl+Y)" aria-label="Rehacer">${ico("redo")}</button>
        </span></div>
      ${scriptBlock}
      ${scriptMode && st.steps.length ? `<div class="pp-sub-h">Por aplicar</div>` : ""}
      ${scriptMode && !st.steps.length ? "" : `<ol class="pp-steplist" id="ppStepList">
        <li class="pp-step src ${st.sel === -1 ? "sel" : ""}" data-i="-1"><span class="pp-step-ic">${ico("source")}</span><span class="pp-step-t"><b>${scriptMode ? "Tabla del script" : "Origen"}</b><small>${esc(st.cur.name)} · ${num(st.cur.source?.rows)} filas</small></span></li>
        ${st.steps.map(item).join("")}
      </ol>`}
      ${st.steps.length ? "" : `<p class="pp-muted pp-hint">${scriptMode ? "Sin pasos por aplicar." : "Sin pasos todavía."} Usa la cinta o el menú <b>▾</b> de cada columna; cada cambio aparece aquí${scriptMode ? " y se escribe como SQL en el script al aplicar" : ""}.</p>`}
      <div class="pp-steps-foot">
        <button type="button" class="q-btn primary" id="ppApply" ${!canEdit || !st.cur.dirty ? "disabled" : ""} title="${st.cur.dirty ? (scriptMode ? "Escribe los pasos como SQL en el bloque de esta tabla del script, guarda una versión y recarga la tabla" : "Reescribe la tabla con todos los pasos activos") : "No hay pasos pendientes de aplicar"}">${ico("play")}<span>Aplicar a los datos</span></button>
        <button type="button" class="q-btn" id="ppReset" ${!canEdit || (scriptMode ? !st.steps.length : (!st.steps.length && !st.cur.applied_at)) ? "disabled" : ""} title="${scriptMode ? "Descarta los pasos sin aplicar. Lo ya aplicado está en el script y se deshace desde su historial de versiones" : "Vuelve a los datos de origen"}">${ico("reset")}<span>${scriptMode ? "Descartar" : "Restablecer"}</span></button>
      </div>`;
    el.querySelectorAll(".pp-step").forEach((li) => li.addEventListener("click", (e) => {
      if (e.target.closest("button") || li.classList.contains("ro")) return;
      const i = +li.dataset.i;
      st.sel = i === st.steps.length - 1 ? null : i;
      renderSteps(); renderGrid(); preview();
    }));
    el.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => editStep(+b.dataset.edit)));
    el.querySelectorAll("[data-tog]").forEach((b) => b.addEventListener("click", () => {
      const steps = clone(st.steps); const s = steps[+b.dataset.tog]; s.enabled = s.enabled === false; commit(steps);
    }));
    el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
      const i = +b.dataset.del; const steps = clone(st.steps); steps.splice(i, 1);
      commit(steps, { sel: st.sel == null ? null : Math.min(st.sel, steps.length - 1) });
    }));
    el.querySelector("#ppUndo")?.addEventListener("click", () => undoRedo(-1));
    el.querySelector("#ppRedo")?.addEventListener("click", () => undoRedo(1));
    el.querySelector("#ppApply")?.addEventListener("click", apply);
    el.querySelector("#ppReset")?.addEventListener("click", reset);
    if (canEdit && el.querySelector("#ppStepList")) wireDrag(el.querySelector("#ppStepList"));
  }

  function wireDrag(list) {
    let from = null;
    list.querySelectorAll('.pp-step[draggable="true"]').forEach((li) => {
      li.addEventListener("dragstart", (e) => { from = +li.dataset.i; li.classList.add("drag"); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", String(from)); });
      li.addEventListener("dragend", () => { li.classList.remove("drag"); list.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); });
      li.addEventListener("dragover", (e) => { if (from == null) return; e.preventDefault(); li.classList.add("over"); });
      li.addEventListener("dragleave", () => li.classList.remove("over"));
      li.addEventListener("drop", (e) => {
        e.preventDefault();
        const to = +li.dataset.i;
        if (from == null || to === from) return;
        const steps = clone(st.steps); const [m] = steps.splice(from, 1); steps.splice(to, 0, m);
        from = null; commit(steps, { sel: null });
      });
    });
  }

  /* ------------------------------ Menú de columna ------------------------------ */
  let pop = null;
  const closePop = () => { pop?._btn?.removeAttribute("aria-expanded"); pop?.remove(); pop = null; };
  function colMenu(btn, col) {
    closePop();
    const c = col.name;
    const items = [
      ["type", "Cambiar tipo…", () => openStep("set_type", { column: c, type: normType(col.type) })],
      ["rename", "Renombrar…", () => openStep("rename", { column: c, to: c })],
      ["drop", "Quitar columna", () => addStep({ id: newId(), type: "drop", enabled: true, params: { columns: [c] } })],
      ["keep", "Quitar las demás columnas", () => addStep({ id: newId(), type: "keep", enabled: true, params: { columns: [c] } })],
      null,
      ["clean", "Recortar espacios", () => addStep({ id: newId(), type: "trim", enabled: true, params: { columns: [c] } })],
      ["case", "MAYÚSCULAS", () => addStep({ id: newId(), type: "case", enabled: true, params: { columns: [c], mode: "upper" } })],
      ["case", "minúsculas", () => addStep({ id: newId(), type: "case", enabled: true, params: { columns: [c], mode: "lower" } })],
      ["case", "Cada Palabra En Mayúscula", () => addStep({ id: newId(), type: "case", enabled: true, params: { columns: [c], mode: "title" } }),
        st.cur?.mode === "script" ? "No disponible: el script es SQL y el motor no tiene una función de mayúscula inicial" : ""],
      ["replace", "Reemplazar valores…", () => openStep("replace", { columns: [c] })],
      ["fill", "Rellenar vacíos…", () => openStep("fill", { columns: [c] })],
      null,
      ["split", "Dividir columna…", () => openStep("split", { column: c })],
      ["date", "Columna de fecha derivada…", () => openStep("date_parts", { column: c })],
      ["filter", "Filtrar por esta columna…", () => openStep("filter", { conditions: [{ column: c, op: "=", value: "" }] })],
      ["rows", "Quitar filas vacías", () => addStep({ id: newId(), type: "drop_nulls", enabled: true, params: { columns: [c] } })],
      ["dedupe", "Quitar duplicados", () => addStep({ id: newId(), type: "dedupe", enabled: true, params: { columns: [c] } })],
      ["sort", "Orden ascendente", () => addStep({ id: newId(), type: "sort", enabled: true, params: { keys: [{ column: c, desc: false }] } })],
      ["sort", "Orden descendente", () => addStep({ id: newId(), type: "sort", enabled: true, params: { keys: [{ column: c, desc: true }] } })],
    ];
    showPop(btn, c, items);
  }

  /** Menú emergente: items [icono, texto, acción, motivo si está deshabilitado, clase] o null (separador). */
  function showPop(btn, title, items, forId = "") {
    closePop();
    pop = document.createElement("div");
    pop.className = "ds-card-pop pp-pop";
    pop.setAttribute("role", "menu");
    pop.dataset.for = forId;
    pop.innerHTML = `<div class="ds-card-pop-h" title="${esc(title)}">${esc(title)}</div>` + items.map((it, i) => (it ? `<button type="button" role="menuitem" data-i="${i}" class="${it[4] || ""}" ${it[3] ? `disabled title="${esc(it[3])}"` : ""}>${ico(it[0])}<span>${esc(it[1])}</span>${it[5] ? `<em>${esc(it[5])}</em>` : ""}</button>` : `<div class="ds-card-pop-sep"></div>`)).join("");
    document.body.appendChild(pop);
    btn.setAttribute("aria-expanded", "true");
    pop._btn = btn;
    const r = btn.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(innerWidth - pop.offsetWidth - 8, r.left))}px`;
    pop.style.top = `${Math.max(8, Math.min(innerHeight - pop.offsetHeight - 8, r.bottom + 4))}px`;
    pop.addEventListener("click", (e) => { const b = e.target.closest("[data-i]"); if (!b || b.disabled) return; const it = items[+b.dataset.i]; closePop(); it[2](); });
    pop.querySelector("button:not([disabled])")?.focus();
  }

  /* ------------------------------ Menú «⋮» de la tabla (como el de las consultas de Power Query) ------------------------------ */
  function tableMenu(btn, t) {
    if (!t) return;
    const ro = canEdit ? "" : "Solo lectura: no tienes permiso para editar los datos de esta app";
    const own = ro || (t.own_block ? "" : "Esta tabla no tiene su propio bloque CREATE TABLE en el script (viene de una conexión, una cápsula, big data o consulta directa)");
    const two = ro || ((st.list || []).length >= 2 ? "" : "Hace falta otra tabla en la app");
    const items = [
      ["dedupe", "Duplicar…", () => openDerive(t, "duplicate"), own],
      ["ref", "Referenciar…", () => openDerive(t, "reference"), own],
      ["rename", "Cambiar nombre…", () => openRenameTable(t), own],
      null,
      ["merge", "Combinar consultas…", () => fromMenu(t, "merge"), two],
      ["append", "Anexar consultas…", () => fromMenu(t, "append"), two],
      ["map", "Aplicar mapeo (ApplyMap)…", () => fromMenu(t, "map"), two],
      null,
      ["trash", "Eliminar…", () => openDeleteTable(t), own || (t.used_by?.length ? `No se puede eliminar: la usan ${t.used_by.map((n) => `«${n}»`).join(", ")}` : ""), "danger",
        !own && t.used_by?.length ? "en uso" : ""],
    ];
    showPop(btn, t.name, items, t.table_id);
  }

  async function fromMenu(t, type) {
    if (t.table_id !== st.tid) await openTable(t.table_id);
    if (st.cur) openStep(type);
  }

  /** Nombre libre en la app: «base» o, si existe (o con always), «base_2», «base_3»… */
  function uniqueName(base, always = false) {
    const used = new Set((st.list || []).map((x) => String(x.name).toLowerCase()));
    if (!always && !used.has(base.toLowerCase())) return base;
    for (let k = 2; ; k++) if (!used.has(`${base}_${k}`.toLowerCase())) return `${base}_${k}`;
  }

  /** Diálogo con un campo de nombre (Duplicar, Referenciar, Cambiar nombre). Enter acepta; Escape cierra. */
  function nameDialog({ title, intro, label, value, ok, warn = "", run }) {
    const m = modal({
      title,
      body: `<form class="cfg-form pp-form" onsubmit="return false">
        <p class="pp-muted">${intro}</p>
        <label>${esc(label)}<input type="text" id="ppNm" value="${esc(value)}" maxlength="64" autocomplete="off" /></label>
        ${warn ? `<p class="pp-match warn">${warn}</p>` : ""}
        <p class="cfg-err" id="ppNe" hidden></p></form>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="ppNo">${esc(ok)}</button>`,
    });
    const inp = m.el.querySelector("#ppNm"), b = m.el.querySelector("#ppNo"), e = m.el.querySelector("#ppNe");
    inp.focus(); inp.select();
    const go = async () => {
      const name = inp.value.trim();
      if (!name) { e.textContent = "Escribe el nombre de la tabla."; e.hidden = false; return; }
      b.disabled = true; b.classList.add("busy"); e.hidden = true;
      try { await run(name); m.close(); }
      catch (err) { e.textContent = err.message; e.hidden = false; b.disabled = false; b.classList.remove("busy"); }
    };
    b.addEventListener("click", go);
    inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); go(); } });
  }

  function openDerive(t, mode) {
    const dup = mode === "duplicate";
    nameDialog({
      title: `${dup ? "Duplicar" : "Referenciar"} la tabla «${t.name}»`,
      intro: dup
        ? `Crea una tabla nueva con <strong>el mismo origen y los mismos pasos</strong> que «${esc(t.name)}»: se copia su bloque <code>CREATE TABLE</code> en el script. Las dos tablas quedan independientes.`
        : `Crea una tabla nueva que <strong>lee el resultado</strong> de «${esc(t.name)}» (<code>CREATE TABLE … AS SELECT … FROM ${esc(t.name)}</code>). Si cambias «${esc(t.name)}», la nueva lo recibe en cada carga.`,
      label: "Nombre de la tabla nueva",
      value: dup ? uniqueName(t.name, true) : uniqueName(`${t.name}_ref`),
      ok: dup ? "Duplicar" : "Referenciar",
      warn: t.dirty ? `«${esc(t.name)}» tiene pasos sin aplicar: no se incluyen en la tabla nueva.` : "",
      run: async (name) => {
        const r = await derivePrepare(appId, t.table_id, { mode, name });
        toast(`Tabla «${r.name}» creada: ${num(r.rows)} filas · ${num(r.columns)} columnas (script v${r.version}).`);
        await reloadAfter(r.table_id);
      },
    });
  }

  function openRenameTable(t) {
    nameDialog({
      title: `Cambiar el nombre de «${t.name}»`,
      intro: "Se cambia en su bloque del script, en las sentencias que la leen (FROM, JOIN, anexar, mapeo) y en el Modelado de datos.",
      label: "Nombre nuevo",
      value: t.name,
      ok: "Cambiar nombre",
      run: async (name) => {
        const r = await renamePrepareTable(appId, t.table_id, name);
        toast(r.changed ? `La tabla ahora se llama «${r.name}».` : "El nombre no cambió.");
        await reloadAfter(t.table_id);
      },
    });
  }

  function openDeleteTable(t) {
    const m = modal({
      title: `Eliminar la tabla «${t.name}»`,
      body: `<p class="cfg-confirm">Se quita su bloque del script y la tabla sale del modelo. Sus datos se guardan en un respaldo
        (<code>backups/tablas-retiradas</code>) y el cambio del script queda en su historial de versiones.
        Los gráficos que usen sus campos dejarán de mostrarlos.</p><p class="cfg-err" id="ppDe" hidden></p>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn danger" id="ppDo">Eliminar</button>`,
    });
    const b = m.el.querySelector("#ppDo"), e = m.el.querySelector("#ppDe");
    b.focus();
    b.addEventListener("click", async () => {
      b.disabled = true; b.classList.add("busy");
      try {
        await deletePrepareTable(appId, t.table_id);
        m.close();
        toast(`Tabla «${t.name}» eliminada (con respaldo).`);
        if (st.tid === t.table_id) { st.tid = null; sessionStorage.removeItem(memKey); }
        await reloadAfter(st.tid);
      } catch (err) { e.textContent = err.message; e.hidden = false; b.disabled = false; b.classList.remove("busy"); }
    });
  }
  on(document, "pointerdown", (e) => { if (pop && !pop.contains(e.target) && !e.target.closest("[data-cm],[data-tm]")) closePop(); }, true);
  on(window, "resize", closePop);
  on(document, "keydown", (e) => {
    if (e.key === "Escape") closePop();
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "") || document.activeElement?.isContentEditable;
    if (typing || !canEdit || !(e.ctrlKey || e.metaKey) || document.querySelector(".cfg-modal-bd") || !$("#ppStudio").hidden) return;
    if (e.key.toLowerCase() === "z" && !e.shiftKey) { e.preventDefault(); undoRedo(-1); }
    else if (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) { e.preventDefault(); undoRedo(1); }
  });
  on($("#ppGridWrap"), "scroll", closePop, true);
  on($("#ppList"), "scroll", closePop, true);

  /* ------------------------------ Diálogo de un paso ------------------------------ */
  function editStep(i) { const s = st.steps[i]; if (s) openStep(s.type, s.params || {}, i); }

  async function openStep(type, preset = {}, editIdx = null) {
    const def = STEP[type];
    if (!def) return;
    const at = editIdx ?? (st.sel == null ? st.steps.length : st.sel + 1);
    const cols = (await columnsBefore(at)).map((c) => c.name);
    if (def.studio) return openCalc(at, editIdx, cols, preset);
    const p = { ...(DEFAULTS[type] || {}), ...clone(preset) };
    if (type === "merge" && p.left_keys) p.pairs = p.left_keys.map((l, k) => ({ l, r: p.right_keys?.[k] || "" }));
    const others = (st.list || []).filter((t) => t.table_id !== st.tid);
    const dyn = {}; // estado de los controles compuestos
    let rightCols = [];

    const opts = (list, v) => list.map(([k, l]) => `<option value="${esc(k)}" ${String(v ?? "") === String(k) ? "selected" : ""}>${esc(l)}</option>`).join("");
    const colOpts = (v, list = cols) => `${list.includes(v) || !v ? "" : `<option value="${esc(v)}" selected>${esc(v)} (no existe)</option>`}<option value="" ${v ? "" : "selected"} disabled>Elige una columna</option>${list.map((c) => `<option value="${esc(c)}" ${c === v ? "selected" : ""}>${esc(c)}</option>`).join("")}`;
    const field = (f) => {
      const v = p[f.k];
      const label = `${esc(f.l)}${f.opt ? ' <small>(opcional)</small>' : ""}`;
      switch (f.t) {
        case "col": return `<label>${label}<select data-k="${f.k}">${colOpts(v)}</select></label>`;
        case "sel": return `<label>${label}<select data-k="${f.k}">${opts(f.o, v)}</select>${f.help ? `<small class="pp-muted" data-help="${f.k}">${esc(f.help(v ?? f.o[0][0]) || "")}</small>` : ""}</label>`;
        case "rcol": return `<label>${label}<select data-k="${f.k}"></select></label>`;
        case "bool": return `<label class="pp-inline"><input type="checkbox" data-k="${f.k}" ${v ? "checked" : ""} /> ${esc(f.l)}</label>`;
        case "text": return `<label>${label}<input type="text" data-k="${f.k}" value="${esc(v ?? "")}" placeholder="${esc(f.ph || "")}" /></label>`;
        case "names": return `<label>${label}<input type="text" data-k="${f.k}" value="${esc((v || []).join(", "))}" placeholder="${esc(f.ph || "")}" /></label>`;
        case "table": return `<label>${label}<select data-k="${f.k}"><option value="" disabled ${v ? "" : "selected"}>Elige una tabla</option>${others.map((t) => `<option value="${esc(t.table_id)}" ${t.table_id === v ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>`;
        case "cols": case "multi": case "rcols": case "order": case "conds": case "keys": case "aggs": case "pairs":
          return `<div class="pp-fld"><span class="pp-fl">${label}</span><div class="pp-dyn" data-dyn="${f.k}" data-t="${f.t}"></div></div>`;
        default: return "";
      }
    };
    // Combinar / anexar / mapear pueden dejar el resultado en esta tabla (un paso más) o en una tabla nueva, como
    // «Combinar consultas como nuevas» y «Anexar consultas como nuevas» de Power Query.
    const curItem = (st.list || []).find((t) => t.table_id === st.tid);
    const canNew = editIdx == null && ["merge", "append", "map"].includes(type) && st.cur?.mode === "script" && !!curItem?.own_block;
    const newBase = `${st.cur?.name || "tabla"}_${({ merge: "combinada", append: "anexada", map: "mapeada" })[type]}`;
    const destHtml = canNew ? `<div class="pp-dest">
        <label>Dónde queda el resultado<select data-dest>
          <option value="step">En «${esc(st.cur.name)}» (un paso más, por aplicar)</option>
          <option value="new">En una tabla nueva (se crea ya en el script)</option></select></label>
        <label data-destname hidden>Nombre de la tabla nueva<input type="text" data-destname-i value="${esc(uniqueName(newBase))}" maxlength="64" autocomplete="off" /></label>
      </div>` : "";
    const appendNote = type === "append" ? `<p class="pp-muted">Las filas de la otra tabla se agregan debajo. Las columnas se emparejan <strong>por nombre</strong>; las que solo están en una de las dos quedan vacías en las filas de la otra.</p>` : "";
    const m = modal({
      title: `${editIdx != null ? "Editar" : "Nuevo"} paso · ${def.label}`,
      wide: ["filter", "group", "merge", "sort"].includes(type),
      body: `<form class="cfg-form pp-form" onsubmit="return false">${destHtml}${def.f.map(field).join("")}${appendNote}${type === "merge" || type === "map" ? `<p class="pp-match" id="ppMatch" aria-live="polite" hidden></p>` : ""}<p class="cfg-err" id="ppErr" hidden></p></form>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="ppOk">${editIdx != null ? "Guardar paso" : "Agregar paso"}</button>`,
    });
    const box = m.el;
    const destSel = box.querySelector("[data-dest]");
    destSel?.addEventListener("change", () => {
      const isNew = destSel.value === "new";
      box.querySelector("[data-destname]").hidden = !isNew;
      box.querySelector("#ppOk").textContent = isNew ? "Crear tabla" : "Agregar paso";
    });

    // --- controles compuestos ---
    const chips = (k, list, multiSel) => {
      dyn[k] = dyn[k] || [...(p[k] || [])];
      const host = box.querySelector(`[data-dyn="${k}"]`);
      const draw = () => {
        const items = list();
        host.innerHTML = items.length ? `<div class="pp-chips">${items.map(([val, l]) => `<button type="button" class="pp-chip ${dyn[k].includes(val) ? "on" : ""}" data-v="${esc(val)}" aria-pressed="${dyn[k].includes(val)}">${esc(l)}${dyn[k].includes(val) && multiSel ? `<i>${dyn[k].indexOf(val) + 1}</i>` : ""}</button>`).join("")}</div>
          <div class="pp-chip-a"><button type="button" class="cfg-link" data-all>Todas</button><button type="button" class="cfg-link" data-none>Ninguna</button></div>` : `<p class="pp-muted">Elige primero la tabla.</p>`;
        host.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => {
          const val = b.dataset.v; const i = dyn[k].indexOf(val);
          if (i >= 0) dyn[k].splice(i, 1); else dyn[k].push(val);
          draw();
        }));
        host.querySelector("[data-all]")?.addEventListener("click", () => { dyn[k] = items.map((x) => x[0]); draw(); });
        host.querySelector("[data-none]")?.addEventListener("click", () => { dyn[k] = []; draw(); });
      };
      draw();
      return draw;
    };
    const rows = (k, blank, rowHtml) => {
      dyn[k] = dyn[k] || clone(p[k] || []);
      if (!dyn[k].length) dyn[k].push(blank());
      const host = box.querySelector(`[data-dyn="${k}"]`);
      const draw = () => {
        host.innerHTML = `${dyn[k].map((r, i) => `<div class="pp-row" data-r="${i}">${rowHtml(r, i)}<button type="button" class="cfg-icon danger" data-rm="${i}" aria-label="Quitar" title="Quitar">${ico("trash")}</button></div>`).join("")}
          <button type="button" class="cfg-link" data-plus>+ Agregar</button>`;
        host.querySelectorAll("[data-f]").forEach((inp) => inp.addEventListener(inp.type === "checkbox" ? "change" : "input", () => {
          const r = dyn[k][+inp.closest("[data-r]").dataset.r];
          r[inp.dataset.f] = inp.type === "checkbox" ? inp.checked : inp.value;
          if (inp.tagName === "SELECT") draw();
        }));
        host.querySelectorAll("[data-rm]").forEach((b) => b.addEventListener("click", () => { dyn[k].splice(+b.dataset.rm, 1); if (!dyn[k].length) dyn[k].push(blank()); draw(); }));
        host.querySelector("[data-plus]").addEventListener("click", () => { dyn[k].push(blank()); draw(); });
      };
      draw();
      return draw;
    };
    const sel = (f, list, v) => `<select data-f="${f}">${list}</select>`;
    let drawRight = null, drawPairs = null;
    for (const f of def.f) {
      if (f.t === "cols") chips(f.k, () => cols.map((c) => [c, c]), f.k === "columns" && (type === "concat" || type === "reorder"));
      if (f.t === "multi") chips(f.k, () => f.o, false);
      if (f.t === "rcols") drawRight = chips(f.k, () => rightCols.map((c) => [c, c]), false);
      if (f.t === "order") {
        dyn[f.k] = [...(p[f.k]?.length ? p[f.k] : cols), ...cols.filter((c) => !(p[f.k] || []).includes(c) && (p[f.k] || []).length)];
        const host = box.querySelector(`[data-dyn="${f.k}"]`);
        const draw = () => {
          host.innerHTML = `<ol class="pp-order">${dyn[f.k].map((c, i) => `<li><span>${esc(c)}</span><button type="button" class="cfg-icon" data-up="${i}" ${i ? "" : "disabled"} aria-label="Subir">↑</button><button type="button" class="cfg-icon" data-dn="${i}" ${i < dyn[f.k].length - 1 ? "" : "disabled"} aria-label="Bajar">↓</button></li>`).join("")}</ol>`;
          const sw = (a, b) => { const x = dyn[f.k]; [x[a], x[b]] = [x[b], x[a]]; draw(); };
          host.querySelectorAll("[data-up]").forEach((b) => b.addEventListener("click", () => sw(+b.dataset.up, +b.dataset.up - 1)));
          host.querySelectorAll("[data-dn]").forEach((b) => b.addEventListener("click", () => sw(+b.dataset.dn, +b.dataset.dn + 1)));
        };
        draw();
      }
      if (f.t === "conds") rows(f.k, () => ({ column: cols[0] || "", op: "=", value: "" }), (r) =>
        `${sel("column", colOpts(r.column))}${sel("op", opts(OPS, r.op))}${/empty/.test(r.op) ? "<span></span>" : `<input type="text" data-f="value" value="${esc(r.value ?? "")}" placeholder="Valor" />`}`);
      if (f.t === "keys") rows(f.k, () => ({ column: cols[0] || "", desc: false }), (r) =>
        `${sel("column", colOpts(r.column))}<label class="pp-inline"><input type="checkbox" data-f="desc" ${r.desc ? "checked" : ""} /> Descendente</label>`);
      if (f.t === "aggs") rows(f.k, () => ({ column: cols[0] || "", fn: "sum", as: "" }), (r) =>
        `${sel("fn", opts(FNS, r.fn))}${sel("column", colOpts(r.column))}<input type="text" data-f="as" value="${esc(r.as ?? "")}" placeholder="Nombre (opcional)" />`);
      if (f.t === "pairs") drawPairs = rows(f.k, () => ({ l: "", r: "" }), (r) =>
        `${sel("l", colOpts(r.l))}<span class="pp-eq">=</span>${sel("r", colOpts(r.r, rightCols))}`);
    }
    const loadRight = async (tid) => {
      rightCols = [];
      if (!tid) return;
      try { const d = await getPrepare(appId, tid); rightCols = (d.source?.columns || []).map((c) => c.name); } catch { rightCols = []; }
      // Sugerencia: las columnas que se llaman igual son las claves (como hace Power BI al resaltar coincidencias).
      if (drawPairs && dyn.pairs && dyn.pairs.length === 1 && !dyn.pairs[0].l) {
        const same = cols.filter((c) => rightCols.includes(c));
        const relHit = st.rels.find((r) => (r.from_table === st.cur.name && r.to_table === nameOf(tid)) || (r.to_table === st.cur.name && r.from_table === nameOf(tid)));
        if (relHit) {
          const mine = relHit.from_table === st.cur.name;
          const lf = (mine ? relHit.from_fields : relHit.to_fields) || [], rf = (mine ? relHit.to_fields : relHit.from_fields) || [];
          dyn.pairs = lf.map((l, i) => ({ l, r: rf[i] || "" }));
        } else if (same.length) dyn.pairs = [{ l: same[0], r: same[0] }];
      }
      if (dyn.columns && !dyn.columns.length && type === "merge") dyn.columns = rightCols.filter((c) => !(dyn.pairs || []).some((x) => x.r === c));
      drawPairs?.(); drawRight?.();
      if (type === "map") fillMap();
      scheduleMatch();
    };
    // «Mapear valores»: las columnas clave y valor salen de la tabla de mapeo elegida.
    const fillMap = () => {
      const kSel = box.querySelector('[data-k="key"]'), vSel = box.querySelector('[data-k="value"]'), cSel = box.querySelector('[data-k="column"]');
      if (!kSel || !vSel) return;
      const keep = { key: kSel.value || p.key, value: vSel.value || p.value };
      const o = (list, v) => (list.length ? `<option value="" disabled ${v && list.includes(v) ? "" : "selected"}>Elige una columna</option>${list.map((c) => `<option value="${esc(c)}" ${c === v ? "selected" : ""}>${esc(c)}</option>`).join("")}` : `<option value="" disabled selected>Elige primero la tabla de mapeo</option>`);
      let key = rightCols.includes(keep.key) ? keep.key : (cSel?.value && rightCols.includes(cSel.value) ? cSel.value : rightCols[0] || "");
      let value = rightCols.includes(keep.value) ? keep.value : (rightCols.find((c) => c !== key) || "");
      if (!rightCols.length) key = value = "";
      kSel.innerHTML = o(rightCols, key); vSel.innerHTML = o(rightCols, value);
      const asI = box.querySelector('[data-k="as"]');
      if (asI && !asI.value && value && !box.querySelector('[data-k="replace"]').checked) { let n = value, i = 2; while (cols.includes(n)) n = `${value}_${i++}`; asI.value = n; }
    };
    if (type === "map") {
      fillMap();
      const rep = box.querySelector('[data-k="replace"]'), asI = box.querySelector('[data-k="as"]');
      const syncRep = () => { asI.disabled = rep.checked; asI.closest("label").style.opacity = rep.checked ? ".5" : ""; };
      rep.addEventListener("change", syncRep); syncRep();
    }
    const tsel = box.querySelector('[data-k="with_table"]');
    if (tsel && (type === "merge" || type === "map")) {
      tsel.addEventListener("change", () => { if (type === "merge") { dyn.columns = []; dyn.pairs = [{ l: "", r: "" }]; } loadRight(tsel.value); });
      if (p.with_table) loadRight(p.with_table);
    }
    // Ayuda del tipo de unión.
    box.querySelectorAll("[data-help]").forEach((h) => {
      const f = def.f.find((x) => x.k === h.dataset.help), s = box.querySelector(`[data-k="${f.k}"]`);
      s.addEventListener("change", () => { h.textContent = f.help(s.value) || ""; });
    });

    // Aviso de coincidencias («X de Y filas coinciden»), como el resumen de la combinación de Power BI.
    let matchTimer = 0, matchSeq = 0;
    function scheduleMatch() { if (type !== "merge" && type !== "map") return; clearTimeout(matchTimer); matchTimer = setTimeout(checkMatches, 350); }
    async function checkMatches() {
      const el = box.querySelector("#ppMatch");
      if (!el) return;
      const o = read();
      const lk = type === "map" ? [o.column] : o.left_keys, rk = type === "map" ? [o.key] : o.right_keys;
      if (!o.with_table || !lk.length || lk.some((x) => !x) || rk.some((x) => !x)) { el.hidden = true; return; }
      const seq = ++matchSeq;
      el.hidden = false; el.className = "pp-match"; el.textContent = "Comprobando coincidencias…";
      try {
        const before = st.steps.slice(0, at);
        const [base, anti, real] = await Promise.all([
          previewPrepare(appId, st.tid, { steps: before, offset: 0, limit: 1 }),
          previewPrepare(appId, st.tid, { steps: [...before, { id: "__chk", type: "merge", enabled: true, params: { with_table: o.with_table, left_keys: lk, right_keys: rk, kind: "anti" } }], offset: 0, limit: 1 }),
          type === "merge" ? previewPrepare(appId, st.tid, { steps: [...before, { id: "__chk2", type: "merge", enabled: true, params: o }], offset: 0, limit: 1 }) : Promise.resolve(null),
        ]);
        if (seq !== matchSeq) return;
        const err = (anti.errors || [])[0] || (real?.errors || [])[0];
        if (err) { el.className = "pp-match warn"; el.textContent = err.message; return; }
        const total = +base.total || 0, miss = +anti.total || 0, hit = Math.max(0, total - miss);
        let t = `${num(hit)} de ${num(total)} filas de esta tabla coinciden con «${nameOf(o.with_table)}»${total ? ` (${Math.round(hit * 100 / total)} %)` : ""}.`;
        if (type === "merge" && real && ["left", "inner"].includes(o.kind) && (+real.total || 0) > total) t += ` El resultado tiene ${num(real.total)} filas (más que ${num(total)}): la clave se repite en la otra tabla.`;
        else if (type === "merge" && real) t += ` Resultado: ${num(real.total)} filas.`;
        if (type === "map") t += " El mapa nunca agrega filas; sin coincidencia queda el valor por defecto.";
        el.className = `pp-match${total && !hit ? " warn" : ""}`;
        el.textContent = t;
      } catch (e) { if (seq === matchSeq) { el.className = "pp-match warn"; el.textContent = `No se pudo comprobar: ${e.message}`; } }
    }
    box.addEventListener("change", scheduleMatch);
    // composedPath: el control compuesto se vuelve a pintar en su propio «input» y el elemento ya no tiene padre al llegar aquí.
    box.addEventListener("input", (e) => { if (e.composedPath().some((n) => n.dataset?.dyn)) scheduleMatch(); });
    box.addEventListener("click", (e) => { if (e.composedPath().some((n) => n.dataset?.dyn === "columns")) scheduleMatch(); });
    if (editIdx != null) scheduleMatch();

    const read = () => {
      const out = {};
      box.querySelectorAll("[data-k]").forEach((el) => {
        const f = def.f.find((x) => x.k === el.dataset.k);
        if (f.t === "bool") { out[f.k] = !!el.checked; return; }
        let v = el.value;
        if (f.t === "names") v = v.split(",").map((s) => s.trim()).filter(Boolean);
        if ((f.t === "text" || f.t === "sel") && f.opt && v === "") return;
        out[f.k] = v;
      });
      for (const f of def.f) if (dyn[f.k] && f.t !== "pairs") out[f.k] = clone(dyn[f.k]);
      if (type === "merge") {
        const pr = (dyn.pairs || []).filter((x) => x.l && x.r);
        out.left_keys = pr.map((x) => x.l); out.right_keys = pr.map((x) => x.r);
      }
      if (type === "filter") out.conditions = (out.conditions || []).filter((c) => c.column).map((c) => (/empty/.test(c.op) ? { column: c.column, op: c.op } : { column: c.column, op: c.op, value: c.value ?? "" }));
      if (type === "sort") out.keys = (out.keys || []).filter((x) => x.column).map((x) => ({ column: x.column, desc: !!x.desc }));
      if (type === "group") out.aggs = (out.aggs || []).filter((a) => a.column).map((a) => ({ column: a.column, fn: a.fn, as: a.as || `${a.fn}_${a.column}` }));
      if (type === "fill" && out.mode !== "constant") delete out.value;
      if (type === "map") { if (out.replace || !out.as?.trim()) delete out.as; else out.as = out.as.trim(); if (!out.replace) delete out.replace; }
      return out;
    };
    const check = (o) => {
      for (const f of def.f) {
        if (f.opt || f.t === "pairs" || f.t === "rcols" || f.t === "bool") continue;
        const v = o[f.k];
        if (v == null || v === "" || (Array.isArray(v) && !v.length)) return `Completa «${f.l}».`;
      }
      if (type === "merge" && !o.left_keys.length) return "Elige al menos una pareja de columnas que coincidan.";
      if (type === "map") {
        if (!o.replace && !o.as) return "Escribe el nombre de la columna nueva o marca «Reemplazar la columna clave».";
        if (!o.replace && cols.includes(o.as) && !(editIdx != null && st.steps[editIdx]?.params?.as === o.as)) return `Ya existe una columna llamada «${o.as}».`;
      }
      if (type === "fill" && o.mode === "constant" && (o.value == null || o.value === "")) return "Escribe el valor fijo.";
      if (type === "split" && o.names.length < 2) return "Escribe al menos dos nombres de columna.";
      return "";
    };
    box.querySelector("#ppOk").addEventListener("click", async () => {
      const o = read(), err = check(o), errEl = box.querySelector("#ppErr");
      if (err) { errEl.textContent = err; errEl.hidden = false; return; }
      const b = box.querySelector("#ppOk"); b.disabled = true;
      if (destSel?.value === "new") {
        const name = box.querySelector("[data-destname-i]").value.trim();
        if (!name) { errEl.textContent = "Escribe el nombre de la tabla nueva."; errEl.hidden = false; b.disabled = false; return; }
        b.classList.add("busy"); errEl.hidden = true;
        try {
          // La tabla nueva lee el resultado de esta (Referenciar) con los pasos anteriores y este encima.
          const r = await derivePrepare(appId, st.tid, { mode: "reference", name, steps: [...clone(st.steps.slice(0, at)), { id: newId(), type, enabled: true, params: o }] });
          m.close();
          toast(`Tabla «${r.name}» creada: ${num(r.rows)} filas · ${num(r.columns)} columnas (script v${r.version}).`);
          (r.warnings || []).forEach((w) => toast(w, "err"));
          await reloadAfter(r.table_id);
        } catch (e) { errEl.textContent = e.message; errEl.hidden = false; b.disabled = false; b.classList.remove("busy"); }
        return;
      }
      let ok;
      if (editIdx != null) { const steps = clone(st.steps); steps[editIdx] = { ...steps[editIdx], params: o }; ok = await commit(steps); }
      else ok = await addStep({ id: newId(), type, enabled: true, params: o });
      b.disabled = false;
      if (ok) m.close();
    });
  }

  /* ---- Columna personalizada: editor de expresiones por fila (el mismo de los campos calculados) ---- */
  const studioEl = $("#ppStudio");
  const closeStudio = () => { studioEl.hidden = true; studioEl.innerHTML = ""; };
  const studioHost = {
    open(html, cls) {
      studioEl.innerHTML = `<div class="ho-modal ${cls || ""}">${html}</div>`;
      studioEl.hidden = false;
      studioEl.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeStudio));
      studioEl.addEventListener("pointerdown", (e) => { if (e.target === studioEl) closeStudio(); }, { once: true });
      return studioEl;
    },
    close: closeStudio,
  };
  function openCalc(at, editIdx, cols, preset) {
    const step = editIdx != null ? st.steps[editIdx] : null;
    const types = new Map((st.prev?.columns || []).map((c) => [c.name, normType(c.type)]));
    const ft = (c) => ({ integer: "number", decimal: "number", date: "date", datetime: "date" })[types.get(c)] || "text";
    openExprStudio({
      host: studioHost, appId, kind: "dimension", mode: "master", noFormat: true, noGov: true,
      title: step ? "Editar columna personalizada" : "Nueva columna personalizada",
      subtitle: `Una fórmula por fila sobre «${st.cur.name}» (como «Columna personalizada» de Power Query). Se agrega como un paso aplicado.`,
      footNote: "Se guarda como paso «Columna personalizada»; los datos cambian al pulsar «Aplicar a los datos».",
      deleteConfirm: step ? `¿Borrar el paso «${preset.name}»?` : undefined,
      item: step || preset.name ? { id: step?.id || "nuevo", name: preset.name || "", expression: preset.expr || "" } : null,
      fields: cols.map((c) => ({ field: c, display: c, type: ft(c), tables: [st.cur.name] })),
      validate: async (expr, name) => {
        const tmp = { id: "__calc_preview", type: "calc", enabled: true, params: { name, expr } };
        const r = await previewPrepare(appId, st.tid, { steps: [...st.steps.slice(0, at), tmp], limit: 10 });
        const e = (r.errors || []).find((x) => x.step_id === tmp.id) || (r.errors || [])[0];
        if (e) throw new Error(e.message);
        const names = (r.columns || []).map((c) => c.name);
        const ri = names.lastIndexOf(name);
        const used = cols.filter((c) => new RegExp(`(^|[^\\p{L}\\p{N}_])${c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\p{L}\\p{N}_])`, "u").test(expr)).slice(0, 4);
        const show = used.length ? used : cols.slice(0, 2);
        const rowsOut = (r.rows || []).map((row) => { const o = {}; show.forEach((c) => { o[c] = row[names.indexOf(c)]; }); o.__result = ri >= 0 ? row[ri] : null; return o; });
        return { table: st.cur.name, field: name, calculated: true, fields: used, preview: { fields: show, rows: rowsOut, evaluated: rowsOut.length, empty: rowsOut.filter((x) => x.__result == null || x.__result === "").length } };
      },
      onSave: async ({ name, expression }) => {
        const params = { name, expr: expression };
        let ok;
        if (step) { const steps = clone(st.steps); steps[editIdx] = { ...steps[editIdx], params }; ok = await commit(steps); }
        else ok = await addStep({ id: newId(), type: "calc", enabled: true, params });
        if (ok) closeStudio(); else throw new Error("El servidor no aceptó el paso.");
      },
      onDelete: async () => {
        const steps = clone(st.steps); steps.splice(editIdx, 1);
        if (await commit(steps, { sel: null })) closeStudio();
      },
    });
  }

  /* ------------------------------ Aplicar · Restablecer · Unificar ------------------------------ */
  async function apply() {
    const b = $("#ppApply"); if (b) { b.disabled = true; b.classList.add("busy"); }
    try {
      const r = await applyPrepare(appId, st.tid);
      toast(r.script_changed ? `Script actualizado (v${r.version}): ${num(r.rows)} filas · ${num(r.columns)} columnas.` : `Datos preparados: ${num(r.rows)} filas · ${num(r.columns)} columnas (${num(r.duration_ms)} ms).`);
      (r.warnings || []).forEach((w) => toast(w, "err"));
      await reloadAfter(st.tid);
    } catch (e) { toast(e.message, "err"); if (b) { b.disabled = false; b.classList.remove("busy"); } }
  }

  function reset() {
    if (st.cur.mode === "script") {
      const d = modal({
        title: "Descartar los pasos sin aplicar",
        body: `<p class="cfg-confirm">Se descartan los ${st.steps.length} pasos de «${esc(st.cur.name)}» que aún no están en el script. Lo ya aplicado no cambia.</p>`,
        actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn danger" id="ppRd">Descartar</button>`,
      });
      d.el.querySelector("#ppRd").addEventListener("click", async () => {
        d.close();
        try { await resetPrepare(appId, st.tid, false); toast("Pasos descartados."); await reloadAfter(st.tid); }
        catch (e) { toast(e.message, "err"); }
      });
      return;
    }
    const m = modal({
      title: "Restablecer la tabla",
      body: `<p class="cfg-confirm">La tabla «${esc(st.cur.name)}» vuelve a los datos de origen. Elige qué pasa con los ${st.steps.length} pasos aplicados.</p>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button>
        <button type="button" class="q-btn" id="ppRk">Conservar los pasos</button>
        <button type="button" class="q-btn danger" id="ppRd">Borrar los pasos</button>`,
    });
    const go = async (keep) => {
      m.close();
      try { await resetPrepare(appId, st.tid, keep); toast(keep ? "Tabla restablecida; los pasos siguen sin aplicar." : "Tabla restablecida y pasos borrados."); await reloadAfter(st.tid); }
      catch (e) { toast(e.message, "err"); }
    };
    m.el.querySelector("#ppRk").addEventListener("click", () => go(true));
    m.el.querySelector("#ppRd").addEventListener("click", () => go(false));
  }

  async function reloadAfter(tid) {
    st.tid = tid;
    await loadList();
  }

  function openUnify() {
    const byName = new Map((st.list || []).map((t) => [t.name, t]));
    const rel = related();
    // Componente conectado de la tabla actual (por nombre) en el grafo de relaciones.
    const comp = new Set([st.cur?.name]);
    let grow = true;
    while (grow) { grow = false; st.rels.forEach((r) => { const a = comp.has(r.from_table), b = comp.has(r.to_table); if (a !== b) { comp.add(a ? r.to_table : r.from_table); grow = true; } }); }
    const cand = [...rel].filter((n) => byName.has(n));
    const pre = new Set(comp.size > 1 ? [...comp] : cand);
    const relTxt = st.rels.filter((r) => byName.has(r.from_table) && byName.has(r.to_table))
      .map((r) => `<li>${esc(r.from_table)}.${esc((r.from_fields || [r.from_field]).join(" + "))} → ${esc(r.to_table)}.${esc((r.to_fields || [r.to_field]).join(" + "))}</li>`).join("");
    const m = modal({
      title: "Unificar tablas relacionadas",
      wide: true,
      body: `<form class="cfg-form pp-form" onsubmit="return false">
        <p class="pp-muted">Como «Combinar consultas» de Power BI: une las tablas elegidas por sus relaciones del Modelado y deja <strong>una sola tabla</strong> con los datos asociados.</p>
        <div class="pp-fld"><span class="pp-fl">Tablas</span><div class="pp-chips">${cand.map((n) => `<button type="button" class="pp-chip ${pre.has(n) ? "on" : ""}" data-n="${esc(n)}" aria-pressed="${pre.has(n)}">${esc(n)} <small>${num(byName.get(n).rows)} filas</small></button>`).join("")}</div></div>
        ${relTxt ? `<div class="pp-fld"><span class="pp-fl">Relaciones que se usan</span><ul class="pp-rels">${relTxt}</ul></div>` : ""}
        <label>Tipo de unión<select id="ppUk">${JOINS.slice(0, 3).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select></label>
        <label>Nombre de la tabla nueva<input type="text" id="ppUn" value="${esc([...pre].slice(0, 2).join("_") || "tabla_unificada")}" /></label>
        <label class="cfg-switch-row"><span><b>Reemplazar las originales</b><small>Las tablas elegidas se retiran del modelo (con respaldo) y queda solo la unificada.</small></span><input type="checkbox" id="ppUr" /></label>
        <p class="cfg-err" id="ppUe" hidden></p></form>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="ppUo">Unificar</button>`,
    });
    const box = m.el, chosen = new Set(pre);
    box.querySelectorAll("[data-n]").forEach((b) => b.addEventListener("click", () => {
      const n = b.dataset.n; chosen.has(n) ? chosen.delete(n) : chosen.add(n);
      b.classList.toggle("on", chosen.has(n)); b.setAttribute("aria-pressed", chosen.has(n));
    }));
    box.querySelector("#ppUo").addEventListener("click", async () => {
      const e = box.querySelector("#ppUe"), name = box.querySelector("#ppUn").value.trim();
      if (chosen.size < 2) { e.textContent = "Elige al menos dos tablas relacionadas."; e.hidden = false; return; }
      if (!name) { e.textContent = "Escribe el nombre de la tabla nueva."; e.hidden = false; return; }
      const b = box.querySelector("#ppUo"); b.disabled = true; b.classList.add("busy");
      try {
        const r = await unifyPrepare(appId, { name, tables: [...chosen].map((n) => byName.get(n).table_id), kind: box.querySelector("#ppUk").value, replace: box.querySelector("#ppUr").checked });
        m.close();
        toast(`Tabla «${r.name}» creada: ${num(r.rows)} filas · ${num(r.columns)} columnas.`);
        await reloadAfter(r.table_id);
      } catch (err) { e.textContent = err.message; e.hidden = false; b.disabled = false; b.classList.remove("busy"); }
    });
  }

  renderAll();
  await loadList();
  return () => { closePop(); closeStudio(); offs.forEach((f) => f()); };
}
