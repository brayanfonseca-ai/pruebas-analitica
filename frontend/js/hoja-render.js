// hoja-render.js — dibuja el contenido de un objeto de la Hoja a partir de lo
// que devuelve el motor Python. No calcula agregaciones: solo ordena/limita la
// PRESENTACIÓN del resultado (orden, Top N) y pinta con Chart.js o HTML.

import { PALETTE, themeColor, paletteOf } from "./chart-types.js";
import { formatValue } from "./num-format.js";
import { subst, substDeep } from "./hoja-vars.js";

const NF = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 });
export const fmt = (v) =>
  v === null || v === undefined || Number.isNaN(v) ? "-" : typeof v === "number" ? NF.format(v) : String(v);

const NF_INT = new Intl.NumberFormat("es-CO", { maximumFractionDigits: 0 });
const NF_PCT = new Intl.NumberFormat("es-CO", { style: "percent", maximumFractionDigits: 1 });
const NF_MONEY = new Intl.NumberFormat("es-CO", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

/**
 * Formatea un valor de medida según el "Formato numérico" del ítem.
 * @param {*} v
 * @param {"auto"|"number"|"integer"|"percent"|"money"} [mode]
 * @returns {string}
 */
export function fmtAs(v, mode) {
  if (v === null || v === undefined || Number.isNaN(v)) return "-";
  if (typeof v !== "number") return String(v);
  if (mode && typeof mode === "object") return formatValue(v, mode);   // módulo de formato (moneda, millones, kg…)
  switch (mode) {
    case "integer": return NF_INT.format(v);
    case "percent": return NF_PCT.format(v > 1.5 ? v / 100 : v);
    case "money": return NF_MONEY.format(v);
    case "number": return NF.format(v);
    default: return NF.format(v);
  }
}

const NF_COMPACT = new Intl.NumberFormat("es-CO", { notation: "compact", maximumFractionDigits: 1 });

/**
 * Versión corta de un valor para ejes y etiquetas de datos: respeta el formato
 * elegido en la medida; en automático abrevia (111,5 mil · 2,3 M) y evita decimales largos.
 */
export function fmtShort(v, mode) {
  if (v === null || v === undefined || Number.isNaN(v)) return "-";
  if (typeof v !== "number") return String(v);
  if (mode && mode !== "auto") return fmtAs(v, mode);
  const a = Math.abs(v);
  if (a >= 10000) return NF_COMPACT.format(v);
  if (a >= 100) return NF_INT.format(v);
  return NF.format(v);
}

const NF_COMPACT2 = new Intl.NumberFormat("es-CO", { notation: "compact", maximumFractionDigits: 2 });
/** KPI: como fmtShort, pero con dos decimales al abreviar (2,23 M): es la cifra principal del tablero. */
function fmtKpi(v, mode) {
  if (typeof v === "number" && (!mode || mode === "auto") && Math.abs(v) >= 10000) return NF_COMPACT2.format(v);
  return fmtShort(v, mode);
}

/** Etiqueta de una dimensión con su formato (fechas, números sin decimales, MAYÚSCULAS…). */
export function fmtDim(v, f) {
  if (!f || f === "auto") return fmt(v);
  return formatValue(v, f);
}

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* --------------------------------------------------------------------------
   Consulta: traduce los props del objeto a la especificación del motor.
   resolve(item) -> {table, field, agg?} | null (null = no resuelto todavía).
   -------------------------------------------------------------------------- */
export function buildQuery(def, props, resolve, selections) {
  const dims = props.dims.map(resolve).filter(Boolean);
  const measures = props.measures
    .map((m) => {
      const r = resolve(m);
      if (!r) return null;
      const spec = { table: r.table, field: r.field, agg: r.agg || "sum", label: m.label || r.label || r.field };
      // Medida compuesta (aritmética entre agregaciones, Count DISTINCT…): el motor necesita la fórmula y sus partes.
      if (r.formula && r.parts) { spec.formula = substDeep(r.formula); spec.parts = substDeep(r.parts); } // $(variable)
      return spec;
    })
    .filter(Boolean);
  // Tabla simple: la medida es opcional (solo dimensiones = combinaciones distintas); necesita 1 dimensión O 1 medida.
  const isTable = def.type === "table";
  if (!measures.length && !(isTable && dims.length)) return null;
  const spec = { measures, chart_type: def.type, selections: mergeSelections(selections, props.filters) };
  if (def.roles.dims.max > 0 && dims[0]) {
    spec.dimension = { table: dims[0].table, field: dims[0].field };
    if (dims[0].expr) spec.dimension.expr = dims[0].expr; // dimensión calculada: el motor la evalúa por fila
    // Tabla simple con varias dimensiones (o sin medidas): todas son columnas (una fila por combinación) en todos los
    // motores (memoria, big data y consulta directa). `dimension` queda como la 1.ª por compatibilidad.
    if (isTable && (dims.length >= 2 || !measures.length)) {
      spec.dimensions = dims.map((d) => (d.expr ? { table: d.table, field: d.field, expr: d.expr } : { table: d.table, field: d.field }));
    }
  }
  return spec;
}

/** Une selecciones globales con los filtros propios del objeto (intersección por campo). */
export function mergeSelections(global, filters) {
  const out = {};
  Object.entries(global || {}).forEach(([k, v]) => { if (v && v.length) out[k] = [...v]; });
  (filters || []).forEach((f) => {
    if (!f.field || !f.values || !f.values.length) return;
    out[f.field] = out[f.field] ? out[f.field].filter((v) => f.values.includes(v)) : [...f.values];
  });
  return out;
}

/* --------------------------------------------------------------------------
   Orden y límite (presentación)
   -------------------------------------------------------------------------- */
function shape(result) {
  const labels = result.labels || [];
  const series = result.series
    ? result.series.map((s) => ({ label: s.label, values: s.values }))
    : [{ label: "", values: result.values || [] }];
  return { labels, series };
}

/**
 * Índice de color estable de un valor de dimensión: la primera vez que se ve un campo, sus valores reciben índices en
 * orden alfabético; los valores nuevos toman el siguiente libre. Así un valor mantiene su color al filtrar u ordenar,
 * y dos gráficos con la misma dimensión usan los mismos colores.
 */
const VALUE_COLORS = new Map();
function valueColorIndex(key, allLabels, value) {
  let m = VALUE_COLORS.get(key);
  if (!m) {
    m = new Map();
    [...allLabels].map(String).sort((a, b) => a.localeCompare(b, "es", { numeric: true })).forEach((l) => { if (!m.has(l)) m.set(l, m.size); });
    VALUE_COLORS.set(key, m);
  }
  const k = String(value);
  if (!m.has(k)) m.set(k, m.size);
  return m.get(k);
}

/**
 * Limitación de la dimensión, como en Qlik (Datos → dimensión → Limitación): según la PRIMERA medida,
 *  · top / bottom: solo los N valores mayores / menores;
 *  · gt / ge / lt / le: solo los valores cuya medida es >, ≥, <, ≤ que un número.
 * Se aplica sobre `idx` (ya ordenado) y conserva ese orden. Sin limitación en la dimensión se usa la antigua de
 * Módulos adicionales (addons.limit: los N primeros del orden elegido).
 */
export function limitIdx(idx, series, props) {
  const lim = props.dims?.[0]?.limit;
  const vals = series?.[0]?.values || [];
  const v = (i) => Number(vals[i] ?? 0);
  if (lim && lim.mode && series?.length) {
    const n = Math.max(1, Math.round(Number(lim.n) || 10));
    const x = Number(lim.value) || 0;
    if (lim.mode === "top" || lim.mode === "bottom") {
      const keep = new Set([...idx].sort((a, b) => (lim.mode === "top" ? v(b) - v(a) : v(a) - v(b))).slice(0, n));
      return idx.filter((i) => keep.has(i));
    }
    const test = { gt: (a) => a > x, ge: (a) => a >= x, lt: (a) => a < x, le: (a) => a <= x }[lim.mode];
    return test ? idx.filter((i) => test(v(i))) : idx;
  }
  const legacy = Number(props.addons?.limit) || 0;
  return legacy > 0 ? idx.slice(0, legacy) : idx;
}

export function applySortLimit(result, props) {
  const { labels, series } = shape(result);
  let idx = labels.map((_, i) => i);
  // «Incluir valores cero» desactivado: se ocultan las dimensiones cuyas medidas son todas 0 o nulas.
  if (props.addons?.includeZero === false) idx = idx.filter((i) => series.some((s) => Number(s.values[i]) !== 0 && s.values[i] != null));
  const { by, dir } = props.sort || {};
  const sign = dir === "desc" ? -1 : 1;
  if (by === "dim") {
    if (props.sort?.numeric) {
      idx.sort((a, b) => sign * ((Number(labels[a]) || 0) - (Number(labels[b]) || 0)));
    } else {
      idx.sort((a, b) => sign * String(labels[a]).localeCompare(String(labels[b]), "es", { numeric: true }));
    }
  } else if (by === "measure") {
    idx.sort((a, b) => sign * ((series[0].values[a] ?? 0) - (series[0].values[b] ?? 0)));
  } else if ((!by || by === "auto") && labels.length > 1) {
    // Sin orden elegido, como en Qlik: una dimensión de fechas (AAAA-MM-DD…) o de números va en orden ascendente
    // (antes quedaba en el orden de carga y la línea de tiempo saltaba de un mes a otro). En barras y tarta, una
    // dimensión de texto va por la medida de mayor a menor (_autoSortMeasure).
    const iso = labels.every((l) => l == null || /^\d{4}-\d{2}(-\d{2})?/.test(String(l)));
    const num = !iso && labels.every((l) => l == null || (String(l).trim() !== "" && Number.isFinite(Number(l))));
    if (iso) idx.sort((a, b) => String(labels[a] ?? "").localeCompare(String(labels[b] ?? "")));
    else if (num) idx.sort((a, b) => Number(labels[a]) - Number(labels[b]));
    else if (props._autoSortMeasure && series.length) idx.sort((a, b) => (series[0].values[b] ?? 0) - (series[0].values[a] ?? 0));
  }
  idx = limitIdx(idx, series, props);
  return {
    labels: idx.map((i) => labels[i]),
    series: series.map((s) => ({ label: s.label, values: idx.map((i) => s.values[i]) })),
  };
}

/* --------------------------------------------------------------------------
   Plugin de líneas de referencia (Módulos adicionales)
   -------------------------------------------------------------------------- */
function refLinesPlugin(lines, horizontal, measureFmt) {
  return {
    id: "dsRefLines",
    afterDatasetsDraw(chart) {
      if (!lines || !lines.length) return;
      const { ctx, chartArea } = chart;
      const scale = horizontal ? chart.scales.x : chart.scales.y;
      if (!scale) return;
      chart._dsRefBoxes = [];   // cajas de texto de las líneas: las etiquetas de valor de las barras las esquivan
      lines.forEach((l) => {
        const v = Number(l.value);
        if (!Number.isFinite(v)) return;
        const pos = scale.getPixelForValue(v);
        ctx.save();
        ctx.strokeStyle = l.color || "#c0392b";
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (horizontal) { ctx.moveTo(pos, chartArea.top); ctx.lineTo(pos, chartArea.bottom); }
        else { ctx.moveTo(chartArea.left, pos); ctx.lineTo(chartArea.right, pos); }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = l.color || "#c0392b";
        ctx.font = "600 11px Segoe UI, sans-serif";
        // «Mostrar»: etiqueta, valor o ambos (por defecto, ambos). Sin etiqueta escrita se cae al valor.
        const show = l.show === "label" || l.show === "value" ? l.show : "both";
        const valTxt = fmtShort(v, measureFmt);
        const parts = [];
        if (show !== "value" && l.label) parts.push(l.label);
        if (show !== "label" || !l.label) parts.push(valTxt);
        const text = parts.join(": ");
        const w = ctx.measureText(text).width, h = 13;
        const box = horizontal
          ? { x: pos + 4, y: chartArea.top + 2, w, h }
          : { x: chartArea.right - w - 6, y: pos - h - 3, w, h };
        // Sobre el borde superior no cabe: se pone debajo de la línea.
        if (box.y < chartArea.top) box.y = pos + 3;
        const dark = document.documentElement.getAttribute("data-theme") === "dark";
        ctx.fillStyle = dark ? "rgba(11,16,34,.85)" : "rgba(255,255,255,.88)";
        ctx.fillRect(box.x - 2, box.y - 1, box.w + 4, box.h + 2);
        ctx.fillStyle = l.color || "#c0392b";
        ctx.textBaseline = "top";
        ctx.fillText(text, box.x, box.y);
        chart._dsRefBoxes.push({ x: box.x - 2, y: box.y - 1, w: box.w + 4, h: box.h + 2 });
        ctx.restore();
      });
    },
  };
}

/** Líneas de referencia por dimensión (sobre la categoría con ese valor) y formas (banda/rectángulo sobre un rango de valores). */
function shapesPlugin(addons, horizontal) {
  return {
    id: "dsShapes",
    beforeDatasetsDraw(chart) {
      const shapes = addons?.shapes || [];
      const vs = horizontal ? chart.scales.x : chart.scales.y;
      if (!shapes.length || !vs) return;
      const { ctx, chartArea: a } = chart;
      shapes.forEach((s) => {
        const from = Number(s.from), to = Number(s.to);
        if (!Number.isFinite(from) || !Number.isFinite(to) || from === to) return;
        const p1 = vs.getPixelForValue(Math.min(from, to)), p2 = vs.getPixelForValue(Math.max(from, to));
        const x = horizontal ? Math.min(p1, p2) : a.left, y = horizontal ? a.top : Math.min(p1, p2);
        const w = horizontal ? Math.abs(p2 - p1) : a.right - a.left, h = horizontal ? a.bottom - a.top : Math.abs(p2 - p1);
        ctx.save();
        ctx.fillStyle = s.color || "#E2C36E";
        if (s.kind === "rect") { ctx.strokeStyle = s.color || "#E2C36E"; ctx.lineWidth = 1.5; ctx.strokeRect(x, y, w, h); ctx.globalAlpha = 0.12; }
        else ctx.globalAlpha = 0.28;
        ctx.fillRect(x, y, w, h);
        ctx.restore();
      });
    },
    afterDatasetsDraw(chart) {
      const lines = addons?.dimRefLines || [];
      const cs = horizontal ? chart.scales.y : chart.scales.x;
      if (!lines.length || !cs) return;
      const { ctx, chartArea: a } = chart;
      const labels = chart.data.labels || [];
      lines.forEach((l) => {
        const i = labels.findIndex((x) => String(x) === String(l.value));
        if (i < 0) return;
        const pos = cs.getPixelForValue(i);
        ctx.save();
        ctx.strokeStyle = l.color || "#216477"; ctx.fillStyle = l.color || "#216477";
        ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5; ctx.beginPath();
        if (horizontal) { ctx.moveTo(a.left, pos); ctx.lineTo(a.right, pos); } else { ctx.moveTo(pos, a.top); ctx.lineTo(pos, a.bottom); }
        ctx.stroke(); ctx.setLineDash([]); ctx.font = "11px Segoe UI, sans-serif";
        const text = l.label || String(l.value);
        if (horizontal) ctx.fillText(text, a.right - ctx.measureText(text).width - 4, pos - 4); else ctx.fillText(text, pos + 4, a.top + 12);
        ctx.restore();
      });
    },
  };
}

/* --------------------------------------------------------------------------
   Gráficos Chart.js
   -------------------------------------------------------------------------- */
export function renderChart(host, def, props, rawResult, { onSelect, selectedValues = [] } = {}) {
  // Barras y tarta sin orden elegido: por la medida, de mayor a menor (como en Qlik).
  const autoMeasure = (def.type === "bar" || def.type === "pie") && (!props.sort?.by || props.sort.by === "auto");
  const data = applySortLimit(rawResult, autoMeasure ? { ...props, _autoSortMeasure: true } : props);
  const look = props.look || {};
  const canvas = document.createElement("canvas");
  host.innerHTML = "";
  const wrap = document.createElement("div");
  wrap.className = "ho-canvas-wrap";
  wrap.appendChild(canvas);
  host.appendChild(wrap);

  const horizontal = look.orientation === "horizontal" && def.type !== "pie";
  const pal = paletteOf(look.palette);
  const dimColor = (i) => pal[i % pal.length];
  // Color por VALOR de la dimensión (como en Qlik): cada valor conserva su color al seleccionar u ordenar.
  const colorKey = props.dims?.[0] ? `${props.dims[0].table || ""}|${props.dims[0].field || props.dims[0].masterId || ""}` : "";
  const valColor = (i) => pal[valueColorIndex(colorKey, rawResult.labels || [], data.labels[i]) % pal.length];
  const fs = { small: 10, normal: 11, large: 13 }[look.fontSize] || 11;   // «Tamaño de letra»
  // Estilos de texto (Aspecto → Estilos): cada uno sobrescribe el tamaño general si está definido.
  const ff = look.fontFamily && look.fontFamily !== "auto" ? look.fontFamily : undefined;
  const fnt = (size) => ({ size, ...(ff ? { family: ff } : {}) });
  const axFs = Number(look.axisLabelSize) || fs, axTitleFs = Number(look.axisTitleSize) || fs + 1, legFs = Number(look.legendSize) || fs;
  const tx = { ax: look.axisLabelColor || undefined, axTitle: look.axisTitleColor || undefined, leg: look.legendColor || undefined };
  const vl = { size: Number(look.valueLabelSize) || fs, color: look.valueLabelColor || "", family: ff };
  // «Barra de desplazamiento»: con muchas categorías el lienzo crece y el objeto se desplaza.
  if (look.scrollbar && def.axes && def.type !== "pie") {
    const n = (rawResult.labels || []).length;
    const need = n * (horizontal ? 26 : 56);
    host.style.overflow = "auto";
    Object.assign(wrap.style, horizontal
      ? { inset: "auto", left: "0", top: "0", width: "100%", height: `max(100%, ${need}px)` }
      : { inset: "auto", left: "0", top: "0", height: "100%", width: `max(100%, ${need}px)` });
  } else {
    host.style.overflow = "";
  }
  const dim = (i) => (selectedValues.length && !selectedValues.includes(data.labels[i]) ? 0.35 : 1);

  let type = def.type;
  let datasets;

  if (def.type === "radar") {
    type = "radar";
    datasets = data.series.map((s, si) => {
      const base = dimColor(si);
      return {
        label: s.label, data: s.values,
        backgroundColor: withAlpha(base, 0.2), borderColor: base, borderWidth: 2,
        pointBackgroundColor: data.labels.map((_, i) => withAlpha(base, dim(i))), pointRadius: 4, pointHoverRadius: 6,
      };
    });
  } else if (def.type === "mekko") {
    type = "bar";
    datasets = data.series.map((s, si) => ({
      label: s.label, data: s.values,
      backgroundColor: withAlpha(dimColor(si), 0.85), borderWidth: 0,
    }));
  } else if (def.type === "pie") {
    datasets = [{
      data: data.series[0].values,
      // Por defecto, por dimensión (como en Qlik); «Un solo color» (byDimension === false) pinta todos los sectores igual.
      backgroundColor: data.labels.map((_, i) => withAlpha(look.byDimension === false ? themeColor(look.color) : valColor(i), dim(i))),
      borderColor: "#fff",
      borderWidth: 1,
    }];
  } else if (def.type === "scatter") {
    const xs = data.series[0]?.values || [];
    const ys = data.series[1]?.values || [];
    datasets = [{
      label: props.dims[0]?.label || "",
      data: data.labels.map((l, i) => ({ x: xs[i], y: ys[i], label: l })),
      backgroundColor: data.labels.map((_, i) => withAlpha(themeColor(look.color), dim(i))),
      pointRadius: 5,
    }];
  } else if (def.type === "combo") {
    type = "bar";
    datasets = data.series.map((s, i) => ({
      type: i === 0 ? "bar" : "line",
      label: s.label,
      data: s.values,
      backgroundColor: i === 0 ? withAlpha(themeColor(look.color), 0.85) : pal[i % pal.length],
      borderColor: i === 0 ? themeColor(look.color) : pal[i % pal.length],
      borderWidth: i === 0 ? 0 : 2,
      tension: 0.25,
      order: i === 0 ? 2 : 1,
      // Las líneas van en un eje secundario (derecha): un % junto a millones quedaría aplastado contra el cero.
      yAxisID: i === 0 ? "y" : "y2",
    }));
  } else {
    const isLine = def.type === "line";
    datasets = data.series.map((s, si) => {
      const base = data.series.length > 1 ? pal[si % pal.length] : themeColor(look.color);
      const values = isLine && look.missing === "zero" ? s.values.map((v) => v ?? 0) : s.values;
      return {
        label: s.label,
        data: values,
        backgroundColor: isLine
          ? withAlpha(base, look.lineStyle === "area" ? 0.25 : 1)
          : data.labels.map((_, i) => withAlpha(look.byDimension && data.series.length === 1 ? valColor(i) : base, dim(i))),
        borderColor: base,
        borderWidth: isLine ? 2 : 0,
        fill: isLine && look.lineStyle === "area",
        // Con un solo valor (p. ej. una fecha seleccionada) no hay línea que trazar: se dibuja el punto.
        pointRadius: isLine ? (look.points || data.labels.length === 1 ? 3 : 0) : undefined,
        pointHoverRadius: isLine ? 4 : undefined,
        spanGaps: isLine && look.missing === "connect",
        tension: 0.3,
        // Suavizado monótono: la curva no baja del mínimo ni sube del máximo reales entre dos puntos.
        cubicInterpolationMode: isLine ? "monotone" : undefined,
        borderRadius: isLine ? 0 : 3,
        maxBarThickness: isLine ? undefined : 48,
      };
    });
  }

  const showLegend = def.legend && look.legend !== false && (def.type === "pie" || def.type === "radar" || data.series.length > 1 || def.type === "combo");
  // Formato de presentación: etiquetas de la dimensión y valores de la medida (ejes y tooltips).
  const dimF = props.dims?.[0]?.fmt;
  const viewLabels = dimF && dimF !== "auto" ? data.labels.map((l) => fmtDim(l, dimF)) : data.labels;
  const mF = (i) => props.measures?.[i]?.fmt;
  const valTick = (v) => (typeof v === "number" ? fmtShort(v, mF(0)) : v);
  // Eje de categorías: sin girar el texto; Chart.js salta etiquetas cuando no caben.
  // autoSkipPadding 20: con 12 las fechas largas (AAAA-MM-DD) quedaban pegadas sin espacio entre ellas.
  const catTicks = { autoSkip: true, autoSkipPadding: 20, maxRotation: 0, minRotation: 0 };
  if (def.type === "radar") {
    return _finishChart(canvas, { type: "radar", data: { labels: viewLabels, datasets },
      options: { responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: showLegend, labels: { boxWidth: 10, font: fnt(legFs), color: tx.leg } } },
        // Eje radial desde 0 (como en Qlik): si no, una serie pequeña se ve diminuta junto a otra grande.
        scales: { r: { beginAtZero: true, ticks: { font: fnt(axFs - 1), color: tx.ax, backdropColor: "rgba(255,255,255,.75)", callback: (v) => fmtShort(v, mF(0)) }, pointLabels: { font: fnt(axFs), color: tx.ax } } },
        // Clic en un vértice: selecciona ese valor de la dimensión (selección asociativa).
        onClick: (evt, elements) => {
          if (!onSelect || !elements.length) return;
          const v = data.labels[elements[0].index];
          setTimeout(() => onSelect(v), 0);
        } } });
  }
  // Rango del eje de valores (Eje Y → Rango): mínimo y máximo personalizados.
  const valueRange = {};
  if (look.yMin !== undefined && look.yMin !== "" && Number.isFinite(Number(look.yMin))) { valueRange.min = Number(look.yMin); valueRange.beginAtZero = false; }
  if (look.yMax !== undefined && look.yMax !== "" && Number.isFinite(Number(look.yMax))) valueRange.max = Number(look.yMax);
  const axisScales = def.axes
    ? {
        x: {
          stacked: look.barMode === "stacked",
          ticks: { display: look.xLabels !== false, font: fnt(axFs), color: tx.ax, ...(horizontal ? { callback: valTick, maxTicksLimit: 6 } : catTicks) },
          title: { display: !!look.xTitle, text: look.xTitle, font: fnt(axTitleFs), color: tx.axTitle },
          grid: { display: look.xGrid === true },
          ...(horizontal ? valueRange : {}),
        },
        y: {
          stacked: look.barMode === "stacked",
          beginAtZero: true,
          grid: { display: look.yGrid !== false },
          ...(!horizontal ? valueRange : {}),
          ticks: { display: look.yLabels !== false, font: fnt(axFs), color: tx.ax, ...(!horizontal ? { callback: valTick, maxTicksLimit: 6 } : { autoSkip: true }) },
          title: { display: !!look.yTitle, text: look.yTitle, font: fnt(axTitleFs), color: tx.axTitle },
        },
        ...(def.type === "combo" && data.series.length > 1 ? {
          y2: {
            position: "right",
            beginAtZero: true,
            grid: { drawOnChartArea: false },
            ticks: { display: look.yLabels !== false, font: fnt(axFs), color: tx.ax, maxTicksLimit: 6, callback: (v) => (typeof v === "number" ? fmtShort(v, mF(1)) : v) },
          },
        } : {}),
      }
    : undefined;

  const chart = new window.Chart(canvas, {
    type,
    data: { labels: def.type === "scatter" ? undefined : viewLabels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 250 },
      // «Espaciado y relleno»; con etiquetas de valor se deja aire arriba para el número del punto más alto.
      layout: { padding: (() => { const p = { compact: 2, spacious: 20 }[look.padding] ?? 8; return { top: p + (look.valueLabels ? 12 : 0), right: p, bottom: p, left: p }; })() },
      indexAxis: horizontal ? "y" : "x",
      cutout: def.type === "pie" && look.donut ? "55%" : undefined,
      scales: axisScales,
      plugins: {
        // La leyenda sigue el orden de las medidas del panel (en el combinado, `order` invertía barra y línea).
        legend: { display: !!showLegend, position: ["bottom", "right", "left", "top"].includes(look.legendPos) ? look.legendPos : "top", labels: { boxWidth: 10, font: fnt(legFs), color: tx.leg, sort: (a, b) => a.datasetIndex - b.datasetIndex } },
        tooltip: {
          enabled: look.tooltip !== false,
          ...(def.type === "line" || def.type === "combo" ? { mode: "index", intersect: false } : {}),
          callbacks: def.type === "scatter"
            ? { label: (c) => `${c.raw.label}: (${fmt(c.raw.x)}, ${fmt(c.raw.y)})` }
            : {
                label: (c) => {
                  const p = c.parsed;
                  const v = typeof p === "number" ? p : horizontal ? p.x : p.y;
                  const f = mF(def.type === "pie" ? 0 : c.datasetIndex);
                  return `${c.dataset.label ? c.dataset.label + ": " : ""}${f && f !== "auto" ? fmtAs(v, f) : fmt(v)}`;
                },
              },
        },
      },
      onClick: (evt, elements) => {
        if (!onSelect || !elements.length) return;
        const i = elements[0].index;
        // Diferido: la selección redibuja (y destruye) este gráfico; hacerlo dentro del evento de Chart.js lanza
        // «Cannot read properties of undefined (reading 'handleEvent')».
        const v = data.labels[i];
        setTimeout(() => onSelect(v), 0);
      },
    },
    plugins: [
      refLinesPlugin(props.addons?.refLines, horizontal, props.measures?.[0]?.fmt),
      shapesPlugin(props.addons, horizontal),
      trendPlugin(props.measures, horizontal),
      valueLabelsPlugin(look.valueLabels && !isLineArea(def, look), props.measures, vl),
    ],
  });
  return () => chart.destroy();
}

function isLineArea(def, look) { return def.type === "line" && look.lineStyle === "area"; }

/**
 * Dibuja líneas de tendencia por medida (measure.trend). "linear" = regresión
 * por mínimos cuadrados; "avg" = media horizontal.
 */
function trendPlugin(measures, horizontal) {
  return {
    id: "dsTrend",
    afterDatasetsDraw(chart) {
      (measures || []).forEach((m, si) => {
        if (!m?.trend) return;
        const ds = chart.data.datasets[si];
        const meta = chart.getDatasetMeta(si);
        if (!ds || !meta || meta.hidden) return;
        const pts = (ds.data || []).map((v, i) => ({ x: i, y: Number(v) })).filter((p) => Number.isFinite(p.y));
        if (pts.length < 2) return;
        let fn;
        if (m.trendType === "avg") {
          const mean = pts.reduce((a, p) => a + p.y, 0) / pts.length;
          fn = () => mean;
        } else {
          const n = pts.length;
          const sx = pts.reduce((a, p) => a + p.x, 0);
          const sy = pts.reduce((a, p) => a + p.y, 0);
          const sxx = pts.reduce((a, p) => a + p.x * p.x, 0);
          const sxy = pts.reduce((a, p) => a + p.x * p.y, 0);
          const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1);
          const intercept = (sy - slope * sx) / n;
          fn = (x) => slope * x + intercept;
        }
        const { ctx, scales } = chart;
        const xScale = horizontal ? scales.y : scales.x;
        const yScale = horizontal ? scales.x : scales.y;
        if (!xScale || !yScale) return;
        const x0 = 0, x1 = pts.length - 1;
        const p0 = { px: xScale.getPixelForValue(x0), py: yScale.getPixelForValue(fn(x0)) };
        const p1 = { px: xScale.getPixelForValue(x1), py: yScale.getPixelForValue(fn(x1)) };
        ctx.save();
        ctx.strokeStyle = ds.borderColor || "#555";
        ctx.setLineDash([5, 4]);
        ctx.lineWidth = 1.5;
        ctx.globalAlpha = 0.8;
        ctx.beginPath();
        if (horizontal) { ctx.moveTo(p0.py, p0.px); ctx.lineTo(p1.py, p1.px); }
        else { ctx.moveTo(p0.px, p0.py); ctx.lineTo(p1.px, p1.py); }
        ctx.stroke();
        ctx.restore();
      });
    },
  };
}

/** Dibuja etiquetas de valores sobre cada punto de dato (barras/líneas). */
function valueLabelsPlugin(on, measures, vl = {}) {
  const fs = vl.size || 11, fam = vl.family ? `"${vl.family}", Segoe UI, sans-serif` : "Segoe UI, sans-serif";
  return {
    id: "dsValueLabels",
    afterDatasetsDraw(chart) {
      if (!on) return;
      const { ctx } = chart;
      const area = chart.chartArea || { top: 0, bottom: 0, left: 0, right: 0 };
      const horiz = chart.options.indexAxis === "y";
      const drawn = [...(chart._dsRefBoxes || [])];   // cajas ya pintadas (incluidas las de líneas de referencia): una etiqueta que pisa a otra no se dibuja
      const fits = (b) => !drawn.some((d) => b.x < d.x + d.w && b.x + b.w > d.x && b.y < d.y + d.h && b.y + b.h > d.y);
      chart.data.datasets.forEach((ds, si) => {
        const meta = chart.getDatasetMeta(si);
        if (!meta || meta.hidden) return;
        const mode = measures?.[si]?.fmt;
        // Dispersión: cada punto es {x, y, label}; como en Qlik, la etiqueta es el valor de la dimensión (burbuja).
        const label = (x) => (x && typeof x === "object" ? String(x.label ?? fmtShort(x.y, mode)) : fmtShort(x, mode));
        ctx.save();
        // El color se lee en cada pintado: al cambiar de tema, theme.js repinta y las etiquetas lo siguen.
        const dark = document.documentElement.getAttribute("data-theme") === "dark";
        ctx.font = `600 ${fs - 0.5}px ${fam}`;
        ctx.fillStyle = vl.color || (dark ? "#e2e8f0" : "#334155");
        // Halo del color del fondo para que el número se lea encima de líneas, rejilla y barras.
        ctx.strokeStyle = dark ? "rgba(11,16,34,.9)" : "rgba(255,255,255,.9)";
        ctx.lineWidth = 3;
        ctx.lineJoin = "round";
        ctx.textAlign = "center";
        // Torta: x/y del sector es el centro del círculo; tooltipPosition() da el punto medio de cada sector.
        const isArc = meta.type === "pie" || meta.type === "doughnut";
        const total = isArc ? ds.data.reduce((a, b) => a + (Number(b) || 0), 0) || 1 : 0;
        if (isArc) { ctx.font = `600 ${fs}px ${fam}`; ctx.fillStyle = vl.color || "#fff"; ctx.textBaseline = "middle"; }
        // Con poco espacio por punto, solo máximo, mínimo y último: las etiquetas no se pisan en pantallas pequeñas.
        let keep = null;
        if (!isArc && meta.data.length > 1) {
          const room = (chart.chartArea?.width || 0) / meta.data.length;
          // Espacio que necesita la etiqueta más ancha (p. ej. «$ 9.522,5 M»), no un número fijo.
          const need = Math.max(30, ...ds.data.map((x) => (x == null ? 0 : ctx.measureText(label(x)).width))) + 10;
          if (room < need) {
            const nums = ds.data.map((x) => (x == null ? null : Number(x)));
            const valid = nums.map((x, k) => [x, k]).filter(([x]) => x != null && !Number.isNaN(x));
            if (valid.length) {
              const mx = valid.reduce((a, b) => (b[0] > a[0] ? b : a)), mn = valid.reduce((a, b) => (b[0] < a[0] ? b : a));
              keep = new Set([mx[1], mn[1], valid.at(-1)[1]]);
            }
          }
        }
        meta.data.forEach((el, i) => {
          const v = ds.data[i];
          if (v == null) return;
          if (keep && !keep.has(i)) return;
          if (isArc) {
            const share = (Number(v) || 0) / total;
            if (share < 0.04) return;   // sectores muy pequeños: sin etiqueta (se lee en el tooltip)
            const p = el.tooltipPosition();
            ctx.fillText(label(v), p.x, p.y - 7);
            ctx.fillText(`${(share * 100).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %`, p.x, p.y + 7);
            return;
          }
          const txt = label(v);
          const w = ctx.measureText(txt).width, h = 12;
          let x, y;
          if (horiz) {
            ctx.textAlign = "left"; ctx.textBaseline = "middle";
            x = Math.min(el.x + 5, area.right - w - 2); y = el.y;
            if (!fits({ x, y: y - h / 2, w, h })) return;
            drawn.push({ x, y: y - h / 2, w, h });
          } else {
            ctx.textAlign = "center"; ctx.textBaseline = "alphabetic";
            x = Math.max(area.left + w / 2 + 2, Math.min(el.x, area.right - w / 2 - 2));
            y = el.y - 6;
            if (y - h < area.top) y = el.y + h + 6;   // sin espacio arriba: debajo del punto
            let box = { x: x - w / 2 - 2, y: y - h, w: w + 4, h: h + 2 };
            if (!fits(box)) {   // segunda opción: debajo del punto
              y = el.y + h + 6; box = { x: x - w / 2 - 2, y: y - h, w: w + 4, h: h + 2 };
              if (!fits(box)) return;
            }
            drawn.push(box);
          }
          // Dentro de una barra (p. ej. desplazada por la etiqueta de una línea de referencia): texto blanco sin halo.
          if (meta.type === "bar" && !horiz && y > el.y && el.base > y && !vl.color) {
            ctx.save(); ctx.fillStyle = "#fff"; ctx.fillText(txt, x, y); ctx.restore();
            return;
          }
          ctx.strokeText(txt, x, y);
          ctx.fillText(txt, x, y);
        });
        ctx.restore();
      });
    },
  };
}

function _finishChart(canvas, config) {
  const chart = new window.Chart(canvas, config);
  return () => chart.destroy();
}

function withAlpha(hex, a) {
  if (a >= 1 || !/^#([0-9a-f]{6})$/i.test(hex)) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/* --------------------------------------------------------------------------
   KPI
   -------------------------------------------------------------------------- */
export function renderKpi(host, props, result) {
  const look = props.look || {};
  const m0 = props.measures[0];
  const label = m0?.label || result.label || "";
  const mode = m0?.fmt;
  let cmp = "";
  if (result.compare != null && Number(result.compare)) {
    const delta = (Number(result.value) - Number(result.compare)) / Number(result.compare) * 100;
    const up = delta >= 0;
    cmp = `<div class="ho-kpi-cmp ${up ? "up" : "down"}">${up ? "▲" : "▼"} ${fmt(Math.abs(delta))}%</div>`;
  }
  // Si el título visible del objeto ya dice lo mismo, no se repite la etiqueta («Ventas netas / Ventas netas»).
  const norm = (s) => String(s || "").trim().toLowerCase();
  const repeated = props.showTitles !== false && norm(props.title) && norm(props.title) === norm(label);
  host.innerHTML = `
    <div class="ho-kpi" style="text-align:${esc(look.kpiAlign || "center")};">
      ${repeated ? "" : `<div class="ho-kpi-label" style="${look.axisLabelSize ? `font-size:${Number(look.axisLabelSize)}px;` : ""}${look.axisLabelColor ? `color:${esc(look.axisLabelColor)};` : ""}">${esc(label)}</div>`}
      <div class="ho-kpi-value" style="${look.kpiSize ? `font-size:${Number(look.kpiSize)}px;` : ""}color:${esc(themeColor(look.color))};--kpi-c:${esc(themeColor(look.color))};" title="${esc(fmtAs(result.value, mode))}">${esc(fmtKpi(result.value, mode))}</div>
      ${cmp}
    </div>`;
  return null;
}

/* --------------------------------------------------------------------------
   Tabla simple. totals: [valor por medida] calculados por el motor (KPI).
   -------------------------------------------------------------------------- */
export function renderTable(host, props, result, totals, { onSelect, selectedValues = [], dimLabel: dimName, measureLabels = [], dimLabels = [], onSelectDim, selectedByDim = [], note = "" } = {}) {
  // Varias dimensiones, o una sola sin medidas (combinaciones distintas): tabla encadenada.
  if (result.dimension_labels && (result.dimension_labels.length >= 2 || !(result.series || []).length)) {
    return renderChainedTable(host, props, result, totals, { dimLabels, measureLabels, onSelectDim, selectedByDim, note });
  }
  // Solo medidas (sin dimensiones): una fila con el valor de cada medida.
  if (!result.dimension_labels && !(props.dims || []).length && (result.values || []).length) {
    const heads = result.values.map((_, i) => measureLabels[i] || props.measures[i]?.label || `Medida ${i + 1}`);
    const fm = result.values.map((_, i) => props.measures[i]?.fmt);
    const c1 = (v, f) => (typeof v === "number" && (!f || f === "auto") && Math.abs(v) >= 100 && Number.isInteger(v) ? NF_INT.format(v) : fmtAs(v, f));
    host.innerHTML = `
      <div class="ho-table-wrap">
        <table class="ho-table"><thead><tr>${heads.map((h) => `<th class="num">${esc(h)}</th>`).join("")}</tr></thead>
        <tbody><tr>${result.values.map((v, i) => `<td class="num">${esc(c1(v, fm[i]))}</td>`).join("")}</tr></tbody></table>
      </div>`;
    return null;
  }
  const data = applySortLimit(result, props);
  const dimLabel = dimName || props.dims[0]?.label || "Dimensión";
  const heads = data.series.map((s, i) => measureLabels[i] || props.measures[i]?.label || s.label || `Medida ${i + 1}`);
  const mFmt = data.series.map((_, i) => props.measures[i]?.fmt); // formato por medida
  // Automático: enteros sin decimales a partir de 100; los demás con 2 como máximo.
  const cell = (v, f) => (typeof v === "number" && (!f || f === "auto") && Math.abs(v) >= 100 && Number.isInteger(v) ? NF_INT.format(v) : fmtAs(v, f));
  const showTotals = props.look?.totals !== false && totals;
  host.innerHTML = `
    <div class="ho-table-wrap">
      <table class="ho-table" style="${props.look?.axisLabelSize ? `font-size:${Number(props.look.axisLabelSize)}px;` : ""}${props.look?.axisLabelColor ? `color:${esc(props.look.axisLabelColor)};` : ""}">
        <thead style="${props.look?.axisTitleColor ? `color:${esc(props.look.axisTitleColor)};` : ""}${props.look?.axisTitleSize ? `font-size:${Number(props.look.axisTitleSize)}px;` : ""}"><tr><th>${esc(dimLabel)}</th>${heads.map((h) => `<th class="num">${esc(h)}</th>`).join("")}</tr></thead>
        <tbody>
          ${showTotals ? `<tr class="ho-total"><td>Totales</td>${totals.map((t, mi) => `<td class="num">${esc(cell(t, mFmt[mi]))}</td>`).join("")}</tr>` : ""}
          ${data.labels.map((l, i) => `
            <tr data-i="${i}" class="${selectedValues.includes(l) ? "sel" : ""}">
              <td>${esc(fmtDim(l, props.dims?.[0]?.fmt))}</td>
              ${data.series.map((s, mi) => `<td class="num" data-v="${esc(s.values[i] ?? "")}">${esc(cell(s.values[i], mFmt[mi]))}</td>`).join("")}
            </tr>`).join("")}
        </tbody>
      </table>
    </div>`;
  if (onSelect) {
    host.querySelectorAll("tbody tr[data-i]").forEach((tr) =>
      tr.addEventListener("click", () => onSelect(data.labels[Number(tr.dataset.i)])));
  }
  wireHeaderSort(host);
  return null;
}

/**
 * Tabla simple con dimensiones encadenadas: una columna por dimensión (en el orden del panel) y una fila por combinación.
 * `result.dimension_labels[k][fila]` es el valor de la dimensión k. Se ordena por la 1.ª dimensión, luego la 2.ª…
 * (o por la medida si el orden del objeto lo pide). Clic en una celda de dimensión: selecciona ese valor (onSelectDim(k, valor)).
 */
function renderChainedTable(host, props, result, totals, { dimLabels, measureLabels, onSelectDim, selectedByDim, note }) {
  const cols = result.dimension_labels;
  const n = cols.length, rowsN = cols[0].length;
  const series = result.series || [{ label: "", values: result.values || [] }];
  const { by, dir } = props.sort || {};
  const sign = dir === "desc" ? -1 : 1;
  let idx = Array.from({ length: rowsN }, (_, i) => i);
  if (props.addons?.includeZero === false) idx = idx.filter((i) => series.some((s) => Number(s.values[i]) !== 0 && s.values[i] != null));
  const cmpTxt = (a, b) => String(a ?? "").localeCompare(String(b ?? ""), "es", { numeric: true });
  if (by === "measure" && series.length) idx.sort((a, b) => sign * ((series[0].values[a] ?? 0) - (series[0].values[b] ?? 0)));
  else if (by === "auto" && props._autoSortMeasure && series.length) idx.sort((a, b) => (series[0].values[b] ?? 0) - (series[0].values[a] ?? 0));
  else idx.sort((a, b) => { for (let k = 0; k < n; k++) { const c = cmpTxt(cols[k][a], cols[k][b]); if (c) return (by === "dim" ? sign : 1) * c; } return 0; });
  idx = limitIdx(idx, series, props);

  const heads = series.map((s, i) => measureLabels[i] || props.measures[i]?.label || s.label || `Medida ${i + 1}`);
  const mFmt = series.map((_, i) => props.measures[i]?.fmt);
  // Enteros grandes con separador de miles; un promedio con decimales los conserva (antes 114,70 se veía «115»).
  const cell = (v, f) => (typeof v === "number" && (!f || f === "auto") && Math.abs(v) >= 100 && Number.isInteger(v) ? NF_INT.format(v) : fmtAs(v, f));
  const showTotals = props.look?.totals !== false && totals && series.length > 0; // sin medidas no hay fila de totales
  const dimHeads = cols.map((_, k) => dimLabels[k] || props.dims[k]?.label || `Dimensión ${k + 1}`);
  const clickable = !!onSelectDim;
  host.innerHTML = `
    <div class="ho-table-wrap">
      ${note ? `<div class="ho-table-note">${esc(note)}</div>` : ""}
      <table class="ho-table ho-table-chain" style="${props.look?.axisLabelSize ? `font-size:${Number(props.look.axisLabelSize)}px;` : ""}${props.look?.axisLabelColor ? `color:${esc(props.look.axisLabelColor)};` : ""}">
        <thead style="${props.look?.axisTitleColor ? `color:${esc(props.look.axisTitleColor)};` : ""}${props.look?.axisTitleSize ? `font-size:${Number(props.look.axisTitleSize)}px;` : ""}"><tr>${dimHeads.map((h) => `<th>${esc(h)}</th>`).join("")}${heads.map((h) => `<th class="num">${esc(h)}</th>`).join("")}</tr></thead>
        <tbody>
          ${showTotals ? `<tr class="ho-total"><td colspan="${n}">Totales</td>${totals.map((t, mi) => `<td class="num">${esc(cell(t, mFmt[mi]))}</td>`).join("")}</tr>` : ""}
          ${idx.map((i) => `
            <tr>
              ${cols.map((c, k) => `<td data-dk="${k}" data-i="${i}" class="${clickable ? "ho-pick" : ""} ${(selectedByDim[k] || []).includes(c[i]) ? "sel" : ""}">${esc(fmtDim(c[i], props.dims?.[k]?.fmt))}</td>`).join("")}
              ${series.map((s, mi) => `<td class="num" data-v="${esc(s.values[i] ?? "")}">${esc(cell(s.values[i], mFmt[mi]))}</td>`).join("")}
            </tr>`).join("")}
        </tbody>
      </table>
    </div>`;
  if (clickable) {
    host.querySelectorAll("td[data-dk]").forEach((td) =>
      td.addEventListener("click", () => { const k = Number(td.dataset.dk); onSelectDim(k, cols[k][Number(td.dataset.i)]); }));
  }
  wireHeaderSort(host);
  return null;
}

/**
 * Orden por columna al hacer clic en el encabezado (como en Qlik): 1.º clic descendente en medidas y ascendente en
 * dimensiones, 2.º clic al revés. Ordena las filas ya dibujadas; la fila de totales queda arriba.
 */
function wireHeaderSort(host) {
  const table = host.querySelector("table.ho-table");
  if (!table) return;
  const ths = [...table.querySelectorAll("thead th")];
  ths.forEach((th, ci) => {
    th.classList.add("ho-sortable");
    th.title = "Ordenar por esta columna";
    th.addEventListener("click", () => {
      const num = th.classList.contains("num");
      const prev = th.dataset.dir;
      const dir = prev ? (prev === "asc" ? "desc" : "asc") : num ? "desc" : "asc";
      ths.forEach((t) => { delete t.dataset.dir; t.classList.remove("asc", "desc"); });
      th.dataset.dir = dir; th.classList.add(dir);
      const body = table.querySelector("tbody");
      const rows = [...body.querySelectorAll("tr")].filter((r) => !r.classList.contains("ho-total"));
      const key = (r) => { const td = r.children[ci]; if (!td) return ""; if (num) { const v = Number(td.dataset.v ?? String(td.textContent).replace(/\./g, "").replace(",", ".")); return Number.isFinite(v) ? v : -Infinity; } return td.textContent; };
      const sgn = dir === "asc" ? 1 : -1;
      rows.sort((a, b) => { const x = key(a), y = key(b); return sgn * (num ? x - y : String(x).localeCompare(String(y), "es", { numeric: true })); });
      rows.forEach((r) => body.appendChild(r));
    });
  });
}

/* --------------------------------------------------------------------------
   Panel de filtrado. lists: [{label, field, values:[{value, state}]}]
   -------------------------------------------------------------------------- */
export function renderFilterPane(host, lists, { onToggle, interactive, onSearch }) {
  host.innerHTML = `<div class="ho-fp">${lists.map((l, li) => `
    <div class="ho-fp-list" data-li="${li}">
      <div class="ho-fp-head">
        <span class="ho-fp-title" title="${esc(l.label)}">${esc(l.label)}</span>
        <span class="ho-fp-count">${(() => { const n = (l.values || []).filter((v) => v.state === "selected").length; return n ? `${n} sel.` : ""; })()}</span>
        <input class="ho-fp-search" placeholder="Buscar" aria-label="Buscar en ${esc(l.label)}" />
      </div>
      <div class="ho-fp-values">
        ${l.error ? `<div class="ho-fp-err">${esc(l.error)}</div>` : l.values.map((v, vi) => `
          <div class="ho-fp-val st-${esc(v.state)}" data-vi="${vi}" title="${esc(fmt(v.value))}">${esc(fmt(v.value))}</div>`).join("")}
      </div>
    </div>`).join("")}</div>`;

  host.querySelectorAll(".ho-fp-list").forEach((listEl) => {
    const l = lists[Number(listEl.dataset.li)];
    const search = listEl.querySelector(".ho-fp-search");
    // Consulta directa con más valores que el tope: la búsqueda se resuelve en el origen (SELECT DISTINCT … LIKE).
    const paint = () => {
      const box = listEl.querySelector(".ho-fp-values");
      box.innerHTML = l.values.length ? l.values.map((v, vi) => `
          <div class="ho-fp-val st-${esc(v.state)}" data-vi="${vi}" title="${esc(fmt(v.value))}">${esc(fmt(v.value))}</div>`).join("")
        : `<div class="ho-fp-err">Sin coincidencias.</div>`;
      if (interactive) box.querySelectorAll(".ho-fp-val").forEach((el) =>
        el.addEventListener("click", () => onToggle(l.field, l.values[Number(el.dataset.vi)].value)));
    };
    let searchTimer = null;
    search.addEventListener("input", () => {
      if (l.truncated && onSearch) {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(async () => {
          try { l.values = await onSearch(l, search.value.trim()); } catch { /* se conserva la lista actual */ }
          paint();
        }, 350);
        return;
      }
      const q = search.value.toLowerCase();
      listEl.querySelectorAll(".ho-fp-val").forEach((el) => {
        el.hidden = q && !el.textContent.toLowerCase().includes(q);
      });
    });
    search.addEventListener("mousedown", (e) => e.stopPropagation());
    // Enter: selecciona los valores que coinciden con la búsqueda (como en Qlik).
    search.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || !interactive) return;
      e.preventDefault();
      const q = search.value.trim().toLowerCase();
      if (!q) return;
      const hits = l.values.filter((v) => v.state !== "selected" && String(fmt(v.value)).toLowerCase().includes(q));
      hits.forEach((v) => onToggle(l.field, v.value));
    });
    // En modo compacto, el encabezado despliega/oculta la lista (como en Qlik con poco ancho).
    listEl.querySelector(".ho-fp-head").addEventListener("click", (e) => {
      if (!root.classList.contains("compact") || e.target.closest(".ho-fp-search")) return;
      const open = !listEl.classList.contains("open");
      root.querySelectorAll(".ho-fp-list.open").forEach((x) => x.classList.remove("open"));
      listEl.classList.toggle("open", open);
    });
    if (!interactive) return;
    listEl.querySelectorAll(".ho-fp-val").forEach((el) =>
      el.addEventListener("click", () => onToggle(l.field, l.values[Number(el.dataset.vi)].value)));
  });

  // Ancho reducido: con varias listas se colapsan a encabezados desplegables (una abierta a la vez) y los valores
  // largos se ajustan en varias líneas en vez de cortarse («Cen…»). El texto completo sigue en el tooltip.
  const root = host.querySelector(".ho-fp");
  const apply = () => {
    const w = host.clientWidth, n = lists.length;
    const narrow = w / n < 210;
    root.classList.toggle("wrap", narrow || w < 260);
    const compact = narrow && n > 1;
    if (compact !== root.classList.contains("compact")) {
      root.classList.toggle("compact", compact);
      if (compact && !root.querySelector(".ho-fp-list.open")) root.querySelector(".ho-fp-list")?.classList.add("open");
    }
  };
  apply();
  let ro = null;
  if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(apply); ro.observe(host); }
  return () => ro?.disconnect();
}

/* --------------------------------------------------------------------------
   Texto
   -------------------------------------------------------------------------- */
export function renderText(host, props) {
  const d = props.dash || {};
  const css = [`text-align:${esc(props.look?.textAlign || "left")}`];
  if (Number(d.fontSize) > 0) css.push(`font-size:${Number(d.fontSize)}px`);
  if (d.bold) css.push("font-weight:700");
  if (d.italic) css.push("font-style:italic");
  if (d.color) css.push(`color:${esc(d.color)}`);
  const txt = String(props.text ?? "");
  host.innerHTML = txt.trim()
    ? `<div class="ho-text" style="${css.join(";")}">${esc(subst(txt)).replace(/\n/g, "<br>")}</div>`
    : `<div class="ho-placeholder"><strong>Texto vacío</strong><span>Escribe el texto en Propiedades › Aspecto › General. Puedes usar $(variable).</span></div>`;
  return null;
}


/* ==========================================================================
   Tipos adicionales de gráfico. Todos dibujan con lo que devuelve el motor.
   Firma común: (host, def, props, payload, opts) -> cleanup|null.
   payload según el tipo: result de /query, {rows}, {scalar}, etc.
   ========================================================================== */
import { PALETTE as _PAL } from "./chart-types.js";

function _c(i) { return _PAL[i % _PAL.length]; }
/** Colores de bloques y embudo según Aspecto → Colores: por dimensión con la paleta elegida (por defecto) o un solo color. */
function _cOf(props) {
  const look = props?.look || {};
  if (look.byDimension === false) { const c = themeColor(look.color); return () => c; }
  const pal = paletteOf(look.palette);
  return (i) => pal[i % pal.length];
}

/**
 * Squarified treemap: reparte áreas (ya escaladas a w·h, ordenadas de mayor a menor) en el rectángulo
 * (x, y, w, h) buscando bloques lo más cuadrados posible. Devuelve [{x, y, w, h}] en el mismo orden.
 */
function squarify(areas, x, y, w, h) {
  const out = [];
  const worst = (row, side) => {
    const s = row.reduce((a, b) => a + b, 0), mx = Math.max(...row), mn = Math.min(...row);
    return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn));
  };
  let i = 0;
  while (i < areas.length) {
    const side = Math.min(w, h);
    const row = [areas[i]];
    let j = i + 1;
    while (j < areas.length && worst([...row, areas[j]], side) <= worst(row, side)) row.push(areas[j++]);
    const s = row.reduce((a, b) => a + b, 0);
    if (w >= h) {               // fila vertical a la izquierda
      const cw = s / h; let cy = y;
      for (const a of row) { const ch = a / cw; out.push({ x, y: cy, w: cw, h: ch }); cy += ch; }
      x += cw; w -= cw;
    } else {                    // fila horizontal arriba
      const chh = s / w; let cx = x;
      for (const a of row) { const cww = a / chh; out.push({ x: cx, y, w: cww, h: chh }); cx += cww; }
      y += chh; h -= chh;
    }
    i = j;
  }
  return out;
}

/**
 * Selección asociativa en los gráficos HTML/SVG: cada elemento con `data-selv` selecciona ese valor al hacer clic
 * (como en Qlik) y, si hay valores seleccionados en ese campo, los demás se atenúan.
 */
function wireSel(host, selector, { onSelect, selectedValues = [] } = {}) {
  const sel = (selectedValues || []).map(String);
  host.querySelectorAll(selector).forEach((el) => {
    const v = el.dataset.selv;
    if (v == null) return;
    if (sel.length && !sel.includes(v)) el.classList.add("ho-sel-off");
    if (!onSelect) return;
    el.classList.add("ho-sel-on");
    el.addEventListener("click", (e) => { e.stopPropagation(); onSelect(v); });
  });
}

/* --- Treemap / bloques --- */
export function renderTreemap(host, props, result, opts = {}) {
  const d = applySortLimit(result, props);
  const vals = d.series[0].values.map((v) => Math.max(0, Number(v) || 0));
  const total = vals.reduce((a, b) => a + b, 0) || 1;
  // Squarified simple por filas.
  const items = d.labels.map((l, i) => ({ l, v: vals[i], i })).filter((x) => x.v > 0).sort((a, b) => b.v - a.v);
  host.innerHTML = `<div class="ho-treemap sq" style="position:relative;width:100%;height:100%"></div>`;
  const box = host.querySelector(".ho-treemap");
  // Mismo formato que el resto de gráficos: el de la medida (moneda, millones, %…) si lo tiene.
  const mf = props.measures?.[0]?.fmt;
  const show = (v) => (mf && mf !== "auto" ? fmtAs(v, mf) : fmt(v));
  const pctTxt = (p) => `${p.toLocaleString("es-CO", { maximumFractionDigits: 1 })} %`;
  // Treemap «squarified» (Bruls et al.): el área de cada bloque es proporcional a su valor, en % del contenedor.
  const rects = squarify(items.map((it) => it.v / total * 10000), 0, 0, 100, 100);
  const col = _cOf(props);
  box.innerHTML = items.map((it, k) => {
    const pct = (it.v / total) * 100, r = rects[k];
    const small = r.w < 9 || r.h < 9;
    return `<div class="ho-tm-cell" data-selv="${esc(it.l)}" style="position:absolute;left:${r.x}%;top:${r.y}%;width:${r.w}%;height:${r.h}%;box-sizing:border-box;border:1px solid rgba(255,255,255,.65);background:${col(it.i)}" title="${esc(it.l)}: ${esc(show(it.v))} (${pctTxt(pct)})">
      ${small ? "" : `<span>${esc(it.l)}</span><small>${props.look?.valueLabels !== false ? `${esc(show(it.v))} · ${pctTxt(pct)}` : pctTxt(pct)}</small>`}</div>`;
  }).join("");
  wireSel(box, ".ho-tm-cell", opts);
  return null;
}

/* --- Heatmap / cuadrícula (2 dimensiones + 1 medida) --- */
export function renderHeatmap(host, matrix, opts = {}) {
  // matrix: {xs, ys, grid: {`y|x`: value}, max}
  const { xs, ys, grid, max } = matrix;
  // Aspecto → Color del objeto: la intensidad de cada celda es ese color con más o menos opacidad (antes, verde fijo).
  const base = matrix.color ? themeColor(matrix.color) : "#0a8f3c";
  // Escala de color entre el mínimo y el máximo (como en Qlik): con valores parecidos, desde 0 todo salía del mismo tono.
  const vals = Object.values(grid).filter((v) => v != null).map(Number);
  const min = vals.length ? Math.min(...vals) : 0;
  const span = (max - min) || 1;
  const selX = (opts.selectedX || []).map(String), selY = (opts.selectedY || []).map(String);
  const off = (x, y) => (selX.length && !selX.includes(x)) || (selY.length && !selY.includes(y));
  host.innerHTML = `<div class="ho-heatmap"><table><thead><tr><th></th>${xs.map((x) => `<th class="ho-hm-x" data-selv="${esc(x)}">${esc(x)}</th>`).join("")}</tr></thead>
    <tbody>${ys.map((y) => `<tr><th class="ho-hm-y" data-selv="${esc(y)}">${esc(y)}</th>${xs.map((x) => {
      const v = grid[`${y}|${x}`];
      const t = v == null ? 0 : (v - min) / span;
      const a = v == null ? 0 : 0.12 + 0.88 * t;
      const ink = t > 0.55 ? "#fff" : "inherit";   // texto legible sobre el color intenso
      return `<td class="ho-hm-c" data-x="${esc(x)}" data-y="${esc(y)}" style="background:${v == null ? "transparent" : withAlpha(base, a)};color:${ink};${off(x, y) ? "opacity:.35;" : ""}" title="${esc(y)} · ${esc(x)}: ${fmt(v)}">${v == null ? "" : fmt(v)}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>`;
  wireSel(host, ".ho-hm-x", { onSelect: opts.onSelectX, selectedValues: opts.selectedX });
  wireSel(host, ".ho-hm-y", { onSelect: opts.onSelectY, selectedValues: opts.selectedY });
  // Clic en una celda: selecciona su valor en las dos dimensiones.
  if (opts.onSelectX && opts.onSelectY) host.querySelectorAll(".ho-hm-c").forEach((td) => {
    td.classList.add("ho-sel-on");
    td.addEventListener("click", () => { opts.onSelectX(td.dataset.x); opts.onSelectY(td.dataset.y); });
  });
  return null;
}

/* --- Funnel / embudo --- */
/** Props con orden automático por la medida (mayor primero) cuando el objeto no tiene un orden elegido (como en Qlik). */
const autoByMeasure = (props) => (!props.sort?.by || props.sort.by === "auto" ? { ...props, _autoSortMeasure: true } : props);

export function renderFunnel(host, props, result, opts = {}) {
  const d = applySortLimit(result, autoByMeasure(props));
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals, 1);
  const col = _cOf(props);
  host.innerHTML = `<div class="ho-funnel">${d.labels.map((l, i) => `
    <div class="ho-funnel-row" data-selv="${esc(l)}"><span class="ho-funnel-label">${esc(l)}</span>
      <span class="ho-funnel-bar" style="width:${(vals[i] / max) * 100}%; background:${col(i)}">${props.look?.valueLabels !== false ? esc(fmtAs(vals[i], props.measures?.[0]?.fmt)) : ""}</span></div>`).join("")}</div>`;
  wireSel(host, ".ho-funnel-row", opts);
  return null;
}

/* --- Waterfall / cascada --- */
/** Marcas «redondas» del eje de valores entre lo y hi (≈ n marcas). */
function niceTicks(lo, hi, n = 5) {
  const span = (hi - lo) || 1;
  const raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || mag * 10;
  const out = [];
  const top = Math.ceil(hi / step - 1e-9) * step;   // la última marca cubre el valor más alto
  for (let t = Math.floor(lo / step) * step; t <= top + step * 0.001; t += step) out.push(Math.abs(t) < step * 1e-9 ? 0 : t);
  return out;
}

/**
 * Cascada (Waterfall de Qlik): cada paso de la dimensión suma o resta al acumulado; con «Subtotales» se intercala
 * una barra con el acumulado tras los pasos indicados y, con «Total», una barra final. Dibuja ejes, rejilla,
 * etiquetas de valor y conectores en SVG; sube/baja/total tienen color propio (look.wfUp / wfDown / wfTotalColor).
 */
export function renderWaterfall(host, props, result, { onSelect, selectedValues = [] } = {}) {
  const d = applySortLimit(result, props);
  const look = props.look || {};
  const mf = props.measures?.[0]?.fmt;
  const cUp = themeColor(look.wfUp || "#3d9a6b"), cDown = themeColor(look.wfDown || "#c0504d");
  const cTot = themeColor(look.wfTotalColor || look.color || "#123B4A");
  const subSet = new Set(String(look.wfSubtotals || "").split(",").map((s) => s.trim()).filter(Boolean));
  const bars = [];
  let run = 0;
  d.series[0].values.forEach((raw, i) => {
    const v = Number(raw) || 0, start = run; run += v;
    bars.push({ l: String(d.labels[i]), key: d.labels[i], v, start, end: run, kind: v >= 0 ? "up" : "down" });
    if (subSet.has(String(d.labels[i])) && i < d.labels.length - 1) bars.push({ l: `Subtotal ${d.labels[i]}`, v: run, start: 0, end: run, kind: "sub" });
  });
  if (look.wfTotal !== false && bars.length) bars.push({ l: "Total", v: run, start: 0, end: run, kind: "total" });
  if (!bars.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos.</div>`; return null; }

  const draw = () => {
    const W = Math.max(160, host.clientWidth), H = Math.max(120, host.clientHeight);
    const fs = { small: 10, large: 13 }[look.fontSize] || 11;
    const lo0 = Math.min(0, ...bars.map((b) => Math.min(b.start, b.end))), hi0 = Math.max(0, ...bars.map((b) => Math.max(b.start, b.end)));
    const ticks = niceTicks(lo0, hi0, H < 220 ? 3 : 5);
    const lo = Math.min(lo0, ticks[0]), hi = Math.max(hi0, ticks[ticks.length - 1]);
    const tickTxt = ticks.map((t) => fmtShort(t, mf));
    const padL = Math.min(110, Math.max(36, Math.max(...tickTxt.map((t) => t.length)) * (fs * 0.62) + 12)) + (look.yTitle ? 16 : 0);
    const slot0 = (W - padL - 8) / bars.length;
    const rotate = slot0 < Math.max(...bars.map((b) => b.l.length)) * fs * 0.58 && slot0 < 90;
    const maxLab = Math.max(...bars.map((b) => b.l.length));
    const padB = (rotate ? Math.min(70, 14 + maxLab * fs * 0.42) : 22) + (look.xTitle ? 16 : 0);
    const padT = 16, x0 = padL, x1 = W - 8, y0 = padT, y1 = H - padB;
    const slot = (x1 - x0) / bars.length, bw = Math.min(64, slot * 0.7);
    const Y = (v) => y1 - ((v - lo) / ((hi - lo) || 1)) * (y1 - y0);
    const showVals = look.valueLabels !== false;
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    const ink = look.axisLabelColor || (dark ? "#cbd5e1" : "#475569"), grid = dark ? "rgba(148,163,184,.22)" : "#e5e7eb";
    const font = `font-size:${Number(look.axisLabelSize) || fs}px;${look.fontFamily && look.fontFamily !== "auto" ? `font-family:${esc(look.fontFamily)};` : ""}`;
    const colOf = (b) => (b.kind === "up" ? cUp : b.kind === "down" ? cDown : cTot);
    const rows = [];
    ticks.forEach((t, k) => rows.push(`<line x1="${x0}" x2="${x1}" y1="${Y(t)}" y2="${Y(t)}" stroke="${t === 0 ? ink : grid}" stroke-width="${t === 0 ? 1 : 1}" ${t === 0 ? "" : 'stroke-dasharray="0"'}/>
      <text x="${x0 - 6}" y="${Y(t) + 3.5}" text-anchor="end" fill="${ink}" style="${font}">${esc(tickTxt[k])}</text>`));
    bars.forEach((b, i) => {
      const cx = x0 + slot * i + slot / 2, top = Y(Math.max(b.start, b.end)), bot = Y(Math.min(b.start, b.end));
      const h = Math.max(1, bot - top);
      const next = bars[i + 1];
      const dim = selectedValues.length && b.key !== undefined && !selectedValues.includes(b.key) ? ' opacity=".35"' : "";
      const tip = `${b.l}: ${fmtAs(b.kind === "up" || b.kind === "down" ? b.v : b.end, mf)}${b.kind === "up" || b.kind === "down" ? ` (acumulado ${fmtAs(b.end, mf)})` : ""}`;
      rows.push(`<g class="ho-wf-bar ${b.kind}" data-i="${i}"${dim} style="${onSelect && b.key !== undefined ? "cursor:pointer" : ""}"><title>${esc(tip)}</title>
        <rect x="${cx - bw / 2}" y="${top}" width="${bw}" height="${h}" rx="2" fill="${colOf(b)}"/></g>`);
      if (next) rows.push(`<line x1="${cx + bw / 2}" x2="${x0 + slot * (i + 1) + slot / 2 - Math.min(64, slot * 0.7) / 2}" y1="${Y(b.end)}" y2="${Y(b.end)}" stroke="${ink}" stroke-opacity=".55" stroke-dasharray="3 3"/>`);
      if (showVals) {
        const txt = (b.kind === "down" ? "" : b.kind === "up" ? "+" : "") + fmtShort(b.kind === "sub" || b.kind === "total" ? b.end : b.v, mf);
        // Subidas y totales encima de la barra, bajadas debajo; sin sitio fuera, dentro de la barra en blanco.
        const vfs = Number(look.valueLabelSize) || fs;
        let ty = b.kind === "down" ? bot + vfs + 2 : top - 4, fill = look.valueLabelColor || ink;
        if ((b.kind !== "down" && ty - vfs < 0) || (b.kind === "down" && ty > y1 - 1)) {
          ty = b.kind === "down" ? bot - 4 : top + vfs + 2;
          if (h > vfs + 4) fill = "#fff";
        }
        rows.push(`<text x="${cx}" y="${ty}" text-anchor="middle" fill="${fill}" style="font-size:${vfs}px;font-weight:600">${esc(txt)}</text>`);
      }
      const lab = b.l.length > 18 && !rotate ? `${b.l.slice(0, 17)}…` : b.l;
      rows.push(rotate
        ? `<text transform="translate(${cx + 3},${y1 + 10}) rotate(-40)" text-anchor="end" fill="${ink}" style="${font}"><title>${esc(b.l)}</title>${esc(b.l.length > 22 ? `${b.l.slice(0, 21)}…` : b.l)}</text>`
        : `<text x="${cx}" y="${y1 + 14}" text-anchor="middle" fill="${ink}" style="${font}"><title>${esc(b.l)}</title>${esc(lab)}</text>`);
    });
    if (look.xTitle) rows.push(`<text x="${(x0 + x1) / 2}" y="${H - 4}" text-anchor="middle" fill="${look.axisTitleColor || ink}" style="font-size:${Number(look.axisTitleSize) || fs + 1}px;font-weight:600">${esc(look.xTitle)}</text>`);
    if (look.yTitle) rows.push(`<text transform="translate(11,${(y0 + y1) / 2}) rotate(-90)" text-anchor="middle" fill="${look.axisTitleColor || ink}" style="font-size:${Number(look.axisTitleSize) || fs + 1}px;font-weight:600">${esc(look.yTitle)}</text>`);
    host.innerHTML = `<div class="ho-waterfall"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Gráfico en cascada">${rows.join("")}</svg></div>`;
    if (onSelect) host.querySelectorAll(".ho-wf-bar").forEach((g) => g.addEventListener("click", () => {
      const b = bars[Number(g.dataset.i)];
      if (b && b.key !== undefined) onSelect(b.key);
    }));
  };
  draw();
  let ro = null, lastW = host.clientWidth, lastH = host.clientHeight;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => { if (host.clientWidth !== lastW || host.clientHeight !== lastH) { lastW = host.clientWidth; lastH = host.clientHeight; draw(); } });
    ro.observe(host);
  }
  return () => ro?.disconnect();
}

/**
 * Mekko / Marimekko (Qlik): columnas de ANCHO VARIABLE (proporcional a la medida de ancho, o al total de la columna)
 * y cada columna apilada al 100 % por la segunda dimensión.
 * data = {cols: [{label, key, width, segs: [{name, v}]}], segNames: [...], widthLabel, valueLabel}
 */
export function renderMekko(host, props, data, { onSelect, selectedValues = [] } = {}) {
  const look = props.look || {};
  const mf = props.measures?.[0]?.fmt, wf = props.measures?.[1]?.fmt || mf;
  const pal = paletteOf(look.palette);
  const single = data.segNames.length <= 1;
  const segColor = (i) => (single ? themeColor(look.color) : pal[i % pal.length]);
  const cols = data.cols.filter((c) => c.width > 0);
  if (!cols.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos.</div>`; return null; }
  const totalW = cols.reduce((a, c) => a + c.width, 0) || 1;
  const showLegend = !single && look.legend !== false;

  const draw = () => {
    const W = Math.max(200, host.clientWidth), fs = { small: 10, large: 13 }[look.fontSize] || 11;
    const legH = showLegend ? 24 : 0;
    const H = Math.max(120, host.clientHeight - legH);
    const dark = document.documentElement.getAttribute("data-theme") === "dark";
    const ink = look.axisLabelColor || (dark ? "#cbd5e1" : "#475569");
    const padL = 38, padR = 8, padT = 8, padB = 34 + (look.xTitle ? 14 : 0);
    const x0 = padL, x1 = W - padR, y0 = padT, y1 = H - padB, gap = 2;
    const usable = x1 - x0 - gap * (cols.length - 1);
    const Y = (pct) => y1 - (pct / 100) * (y1 - y0);
    const font = `font-size:${Number(look.axisLabelSize) || fs}px;`;
    const out = [];
    [0, 25, 50, 75, 100].forEach((t) => out.push(`<line x1="${x0}" x2="${x1}" y1="${Y(t)}" y2="${Y(t)}" stroke="${dark ? "rgba(148,163,184,.2)" : "#e5e7eb"}"/><text x="${x0 - 5}" y="${Y(t) + 3.5}" text-anchor="end" fill="${ink}" style="${font}">${t} %</text>`));
    let cx = x0;
    cols.forEach((c) => {
      const w = Math.max(2, (c.width / totalW) * usable);
      const sum = c.segs.reduce((a, s) => a + Math.max(0, s.v), 0) || 1;
      let acc = 0;
      const dim = selectedValues.length && !selectedValues.includes(c.key) ? ' opacity=".35"' : "";
      out.push(`<g class="ho-mekko-col" data-key="${esc(c.key)}"${dim} style="${onSelect ? "cursor:pointer" : ""}">`);
      c.segs.forEach((s) => {
        const pct = (Math.max(0, s.v) / sum) * 100, top = Y(acc + pct), h = Math.max(0, Y(acc) - top);
        acc += pct;
        if (h <= 0) return;
        const si = data.segNames.indexOf(s.name);
        const tip = `${c.label}${single ? "" : ` · ${s.name}`}: ${fmtAs(s.v, mf)} (${pct.toLocaleString("es-CO", { maximumFractionDigits: 1 })} % de la columna; ancho ${fmtAs(c.width, wf)})`;
        out.push(`<rect class="ho-mekko-seg" x="${cx}" y="${top}" width="${w}" height="${h}" fill="${segColor(si < 0 ? 0 : si)}" stroke="${dark ? "#0b1022" : "#fff"}" stroke-width="1"><title>${esc(tip)}</title></rect>`);
        if (look.valueLabels !== false && w > 38 && h > 15) {
          out.push(`<text x="${cx + w / 2}" y="${top + h / 2 + 4}" text-anchor="middle" fill="#fff" style="font-size:${Number(look.valueLabelSize) || fs}px;font-weight:600;pointer-events:none">${pct.toLocaleString("es-CO", { maximumFractionDigits: 0 })} %</text>`);
        }
      });
      const maxCh = Math.max(3, Math.floor(w / (fs * 0.58)));
      const lab = c.label.length > maxCh ? `${c.label.slice(0, Math.max(1, maxCh - 1))}…` : c.label;
      out.push(`<text x="${cx + w / 2}" y="${y1 + 14}" text-anchor="middle" fill="${ink}" style="${font}"><title>${esc(c.label)}</title>${esc(lab)}</text>`);
      const share = `${((c.width / totalW) * 100).toLocaleString("es-CO", { maximumFractionDigits: 0 })} %`;
      if (w > 30) out.push(`<text x="${cx + w / 2}" y="${y1 + 27}" text-anchor="middle" fill="${ink}" fill-opacity=".7" style="font-size:${fs - 1}px">${share}</text>`);
      out.push(`</g>`);
      cx += w + gap;
    });
    if (look.xTitle) out.push(`<text x="${(x0 + x1) / 2}" y="${H - 3}" text-anchor="middle" fill="${look.axisTitleColor || ink}" style="font-size:${Number(look.axisTitleSize) || fs + 1}px;font-weight:600">${esc(look.xTitle)}</text>`);
    host.innerHTML = `<div class="ho-mekko"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Gráfico mekko">${out.join("")}</svg>
      ${showLegend ? `<div class="ho-mekko-legend">${data.segNames.map((n, i) => `<span><i style="background:${segColor(i)}"></i>${esc(n)}</span>`).join("")}</div>` : ""}</div>`;
    if (onSelect) host.querySelectorAll(".ho-mekko-col").forEach((g) => g.addEventListener("click", () => onSelect(g.dataset.key)));
  };
  draw();
  let ro = null, lw = host.clientWidth, lh = host.clientHeight;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => { if (host.clientWidth !== lw || host.clientHeight !== lh) { lw = host.clientWidth; lh = host.clientHeight; draw(); } });
    ro.observe(host);
  }
  return () => ro?.disconnect();
}

/* --- Boxplot (resumen por grupo calculado por el motor: min/q1/med/q3/max) --- */
export function renderBoxplot(host, stats, opts = {}) {
  // stats: items [{label, count, min, q1, med, q3, max, wl, wh, outliers[]}] (cuartiles reales del servidor), {lo, hi, fmt}
  const { items, lo, hi, fmt: mode } = stats;
  if (!items.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos.</div>`; return null; }
  const span = (hi - lo) || 1;
  const pos = (v) => ((v - lo) / span) * 100;
  const show = (v) => fmtAs(v, mode);
  // Los bigotes llegan hasta el dato más lejano dentro de 1,5×IQR; lo que queda fuera se dibuja como punto (atípico).
  // Eje con marcas intermedias «redondas» (antes solo el máximo y el mínimo).
  const ticks = niceTicks(lo, hi, 6).filter((t) => t >= lo - span * 1e-9 && t <= hi + span * 1e-9);
  host.innerHTML = `<div class="ho-box-wrap"><div class="ho-box-axis" style="position:relative">${ticks.map((t) => `<span style="position:absolute;right:4px;bottom:calc(20px + ${pos(t) / 100} * (100% - 20px));transform:translateY(50%)">${esc(fmtShort(t, mode))}</span>`).join("")}</div>
    <div class="ho-box">${items.map((b) => {
      const wl = b.wl ?? b.min, wh = b.wh ?? b.max;
      return `
    <div class="ho-box-col" data-selv="${esc(b.label)}" title="${esc(b.label)} (${esc(fmt(b.count))} valores)  min ${esc(show(b.min))} · Q1 ${esc(show(b.q1))} · mediana ${esc(show(b.med))} · Q3 ${esc(show(b.q3))} · max ${esc(show(b.max))}${b.outliers.length ? ` · ${b.outliers.length} atípicos` : ""}">
      <div class="ho-box-plot">
        <div class="ho-box-whisker" style="bottom:${pos(wl)}%; height:${pos(wh) - pos(wl)}%"></div>
        <div class="ho-box-iqr" style="bottom:${pos(b.q1)}%; height:${Math.max(1, pos(b.q3) - pos(b.q1))}%"></div>
        <div class="ho-box-med" style="bottom:${pos(b.med)}%"></div>
        ${b.outliers.map((v) => `<div class="ho-box-out" style="bottom:${pos(v)}%" title="${esc(show(v))}"></div>`).join("")}
      </div><span>${esc(b.label)}</span></div>`;
    }).join("")}</div></div>`;
  wireSel(host, ".ho-box-col", opts);
  return null;
}

/* --- Distribución (como el Distribution plot de Qlik): un punto por valor dentro de cada grupo, sobre un eje común --- */
export function renderDistribution(host, data, opts = {}) {
  // data: {groups:[{label, count, min, med, max, points[]}], color, fmt}
  const { groups, color, fmt: mode } = data;
  const all = groups.flatMap((g) => g.points);
  if (!all.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos.</div>`; return null; }
  const lo = Math.min(...all), hi = Math.max(...all);
  const span = (hi - lo) || 1;
  const pos = (v) => 2 + ((v - lo) / span) * 96;
  const show = (v) => fmtAs(v, mode);
  const base = color ? themeColor(color) : "";
  const style = base ? ` style="--ds-accent:${esc(base)}"` : "";
  // Jitter vertical determinista (no aleatorio: el dibujo no cambia entre repintados).
  const jit = (i) => ((i * 37) % 17) / 17;
  host.innerHTML = `<div class="ho-dist"${style}>${groups.map((g) => `
    <div class="ho-dist-row" data-selv="${esc(g.label)}" title="${esc(g.label)}: ${esc(fmt(g.count))} valores · min ${esc(show(g.min))} · mediana ${esc(show(g.med))} · max ${esc(show(g.max))}">
      <span class="ho-dist-label">${esc(g.label)}</span>
      <div class="ho-dist-track"><div class="ho-dist-med" style="left:${pos(g.med)}%"></div>${g.points.map((v, i) =>
        `<i class="ho-dist-dot" style="left:${pos(v)}%;top:${12 + jit(i) * 76}%" title="${esc(show(v))}"></i>`).join("")}</div>
    </div>`).join("")}
    <div class="ho-dist-axis"><span></span><div><em>${esc(show(lo))}</em><em>${esc(show(hi))}</em></div></div></div>`;
  wireSel(host, ".ho-dist-row", opts);
  return null;
}

/* --- Histograma (bins calculados en cliente a partir de valores crudos) --- */
export function renderHistogram(host, values) {
  const nums = values.map(Number).filter((v) => isFinite(v));
  if (!nums.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos numéricos.</div>`; return null; }
  const lo = Math.min(...nums), hi = Math.max(...nums);
  const bins = Math.min(12, Math.max(4, Math.round(Math.sqrt(nums.length))));
  const w = (hi - lo) / bins || 1;
  const counts = new Array(bins).fill(0);
  nums.forEach((v) => { const i = Math.min(bins - 1, Math.floor((v - lo) / w)); counts[i]++; });
  const max = Math.max(...counts, 1);
  // Recuento encima de cada barra y, debajo, el límite inferior de cada intervalo (antes solo el mínimo y el máximo).
  host.innerHTML = `<div class="ho-hist-wrap"><div class="ho-hist">${counts.map((c, i) => `
    <div class="ho-hist-col" title="[${fmt(lo + i * w)}, ${fmt(lo + (i + 1) * w)}): ${c}"><small class="ho-hist-n">${c || ""}</small><div class="ho-hist-bar" style="height:calc(${c / max} * (100% - 14px))"></div></div>`).join("")}</div>
    <div class="ho-hist-axis">${counts.map((_, i) => `<span>${i % Math.ceil(bins / 6) === 0 ? esc(fmtShort(lo + i * w)) : ""}</span>`).join("")}<span>${esc(fmtShort(hi))}</span></div></div>`;
  return null;
}

/* --- Gauge / indicador (escalar) --- */
export function renderGauge(host, props, scalar) {
  const val = Number(scalar) || 0;
  const mode = props.measures?.[0]?.fmt;
  // Una medida en % (ratio 0–1) no debe medirse contra 100: el máximo por defecto es 100 % (=1).
  const isPct = mode === "percent" || (mode && typeof mode === "object" && mode.type === "percent");
  const min = Number(props.look?.gaugeMin) || 0;
  const max = Number(props.look?.gaugeMax) || Math.max(val * 1.25, isPct && Math.abs(val) <= 1.5 ? 1 : 100);
  const frac = Math.max(0, Math.min(1, (val - min) / ((max - min) || 1)));
  // La aguja recorre el arco de izquierda (180°) a derecha (360°), igual que el relleno.
  const ang = -180 + frac * 180;
  host.innerHTML = `<div class="ho-gauge">
    <svg viewBox="0 0 120 70"><path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="#e3e6ea" stroke-width="12"/>
      <path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="${esc(props.look?.color || _PAL[0])}" stroke-width="12" stroke-dasharray="${frac * 157} 999"/>
      <line x1="60" y1="60" x2="${60 + 42 * Math.cos((ang) * Math.PI / 180)}" y2="${60 + 42 * Math.sin((ang) * Math.PI / 180)}" stroke="#333" stroke-width="2"/></svg>
    <div class="ho-gauge-val">${esc(fmtAs(val, mode))}</div></div>`;
  return null;
}

/* --- Bullet --- */
export function renderBullet(host, props, result, opts = {}) {
  const d = applySortLimit(result, autoByMeasure(props));
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals, 1);
  host.innerHTML = `<div class="ho-bullet">${d.labels.map((l, i) => `
    <div class="ho-bullet-row" data-selv="${esc(l)}"><span class="ho-bullet-label">${esc(l)}</span>
      <div class="ho-bullet-track"><div class="ho-bullet-fill" style="width:${(vals[i] / max) * 100}%; background:${esc(props.look?.color || _PAL[0])}"></div></div>
      <span class="ho-bullet-val">${esc(fmtAs(vals[i], props.measures?.[0]?.fmt))}</span></div>`).join("")}</div>`;
  wireSel(host, ".ho-bullet-row", opts);
  return null;
}

/* --- Sankey (2 dims + medida): origen -> destino --- */
/**
 * Sankey (como el de Qlik): columna de nodos de origen a la izquierda y de destino a la derecha, cada nodo con altura
 * proporcional a su flujo total, unidos por bandas cuyo grosor es el flujo. Clic en un nodo de origen o de destino:
 * selecciona ese valor en su campo (opts.onSelectFrom / onSelectTo).
 */
export function renderSankey(host, flows, opts = {}) {
  // flows: [{from, to, value}]
  const fl = flows.filter((f) => f.from !== "" && f.to !== "" && Number(f.value) > 0);
  if (!fl.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos.</div>`; return null; }
  const sum = (arr, key) => { const m = new Map(); arr.forEach((f) => m.set(f[key], (m.get(f[key]) || 0) + Number(f.value))); return [...m.entries()].sort((a, b) => b[1] - a[1]); };
  const left = sum(fl, "from"), right = sum(fl, "to");
  const total = fl.reduce((a, f) => a + Number(f.value), 0) || 1;
  const pal = _PAL;
  host.innerHTML = `<div class="ho-sankey2"></div>`;
  const box = host.firstElementChild;
  const draw = () => {
    // Se mide el contenedor real del dibujo (no el cuerpo del objeto, que incluye relleno): así nada se sale.
    const W = Math.max(200, box.clientWidth), H = Math.max(120, box.clientHeight);
    const pad = 6, nodeW = 12, gap = 6, labW = Math.min(140, W * 0.22);
    const x0 = labW, x1 = W - labW - nodeW;
    const place = (list) => {
      const free = H - pad * 2 - gap * (list.length - 1);
      let y = pad; const pos = new Map();
      list.forEach(([k, v]) => { const h = Math.max(2, (v / total) * free); pos.set(k, { y, h, off: 0 }); y += h + gap; });
      return { pos, scale: free / total };
    };
    const L = place(left), R = place(right);
    const colorOf = new Map(left.map(([k], i) => [k, pal[i % pal.length]]));
    const selFrom = (opts.selectedFrom || []).map(String), selTo = (opts.selectedTo || []).map(String);
    const off = (on, k) => on.length && !on.includes(k);
    const out = [];
    // Bandas: de mayor a menor dentro de cada nodo para que no se crucen de más.
    [...fl].sort((a, b) => b.value - a.value).forEach((f) => {
      const a = L.pos.get(f.from), b = R.pos.get(f.to);
      const th = Math.max(1, Number(f.value) * L.scale), thR = Math.max(1, Number(f.value) * R.scale);
      const ya = a.y + a.off + th / 2, yb = b.y + b.off + thR / 2; a.off += th; b.off += thR;
      const mx = (x0 + nodeW + x1) / 2;
      const dimmed = off(selFrom, f.from) || off(selTo, f.to);
      out.push(`<path d="M${x0 + nodeW},${ya} C${mx},${ya} ${mx},${yb} ${x1},${yb}" fill="none" stroke="${colorOf.get(f.from)}" stroke-opacity="${dimmed ? 0.12 : 0.4}" stroke-width="${Math.max(th, thR)}"><title>${esc(f.from)} → ${esc(f.to)}: ${esc(fmt(f.value))}</title></path>`);
    });
    const nodes = (list, P, x, side) => list.map(([k, v]) => {
      const p = P.pos.get(k), dimmed = off(side === "from" ? selFrom : selTo, k);
      const tx = side === "from" ? x - 6 : x + nodeW + 6, anchor = side === "from" ? "end" : "start";
      return `<g class="ho-sk-n" data-side="${side}" data-selv="${esc(k)}" opacity="${dimmed ? 0.35 : 1}">
        <rect x="${x}" y="${p.y}" width="${nodeW}" height="${p.h}" fill="${side === "from" ? colorOf.get(k) : "#536C78"}"><title>${esc(k)}: ${esc(fmt(v))}</title></rect>
        <text x="${tx}" y="${p.y + p.h / 2 + 4}" text-anchor="${anchor}" style="font-size:11px" fill="currentColor">${esc(k)} <tspan fill-opacity=".6">${esc(fmtShort(v))}</tspan></text></g>`;
    }).join("");
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Diagrama de Sankey">${out.join("")}${nodes(left, L, x0, "from")}${nodes(right, R, x1, "to")}</svg>`;
    host.querySelectorAll(".ho-sk-n").forEach((g) => {
      const cb = g.dataset.side === "from" ? opts.onSelectFrom : opts.onSelectTo;
      if (!cb) return;
      g.style.cursor = "pointer";
      g.addEventListener("click", () => cb(g.dataset.selv));
    });
  };
  draw();
  let ro = null, lw = host.clientWidth, lh = host.clientHeight;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => { if (host.clientWidth !== lw || host.clientHeight !== lh) { lw = host.clientWidth; lh = host.clientHeight; draw(); } });
    ro.observe(host);
  }
  return () => ro?.disconnect();
}

/* --- Tabla dinámica (como Excel / Qlik): dimensiones anidadas en filas y en columnas, varias medidas --- */

/** Ubicación de una dimensión de la tabla dinámica: item.pivot o, por defecto, la 2.ª en columnas y el resto en filas. */
export function pivotPlace(item, i) {
  return item?.pivot === "col" || item?.pivot === "row" ? item.pivot : i === 1 ? "col" : "row";
}

const PV_SEP = "\u0001", PV_TOT = "\u0003T";
const pvKey = (n, rk, ck) => `${n}\u0002${rk.join(PV_SEP)}\u0002${ck}`;
/** Máximo de filas visibles y de columnas hoja (combinaciones de las dimensiones de columna). */
export const PIVOT_MAX_ROWS = 2000;
export const PIVOT_MAX_COLS = 150;

/**
 * Junta las consultas de la tabla dinámica en un mapa de celdas.
 * - jobs[0] es la consulta hoja: GROUP BY todas las dimensiones de fila y de columna, todas las medidas.
 * - Las medidas aditivas (Suma, Recuento) se suman desde las hojas para cada subtotal y total.
 * - Las demás (Promedio, Mín., Máx., compuestas) llegan de consultas propias: jobs[q] = {n, leaf, idx, rows}, agrupadas
 *   por las n primeras dimensiones de fila y, si leaf, por todas las de columna (si no, total de columnas).
 * Clave de celda: (n = nivel de fila 0..nR, prefijo de fila, clave de columna | total).
 */
export function assemblePivot({ nR, nC, M, additive, jobs }) {
  const cells = new Map(), rowT = new Map(), colT = new Map();
  for (const row of jobs[0]?.rows || []) {
    const rk = row.keys.slice(0, nR), ck = row.keys.slice(nR);
    const leafCol = nC ? ck.join(PV_SEP) : "";
    rowT.set(rk.join(PV_SEP), rk);
    if (nC) colT.set(leafCol, ck);
    cells.set(pvKey(nR, rk, leafCol), row.vals.slice());
    for (let n = 0; n <= nR; n++) for (const c of nC ? [leafCol, PV_TOT] : [""]) {
      if (n === nR && c === leafCol) continue;
      const key = pvKey(n, rk.slice(0, n), c);
      let a = cells.get(key);
      if (!a) { a = new Array(M).fill(null); cells.set(key, a); }
      for (let m = 0; m < M; m++) if (additive[m] && row.vals[m] != null) a[m] = (a[m] ?? 0) + Number(row.vals[m]);
    }
  }
  for (const j of jobs.slice(1)) for (const row of j.rows || []) {
    const c = !nC ? "" : j.leaf ? row.keys.slice(j.n).join(PV_SEP) : PV_TOT;
    const key = pvKey(j.n, row.keys.slice(0, j.n), c);
    const a = cells.get(key) || new Array(M).fill(null);
    for (const m of j.idx) a[m] = row.vals[m] ?? null;
    cells.set(key, a);
  }
  return { nR, nC, M, cells, rows: [...rowT.values()], cols: [...colT.values()] };
}

/** Comparador de miembros según el orden del ítem: alfabético (por defecto, A → Z) o numérico, ascendente o descendente. */
function pvCmp(mode) {
  const desc = /desc$/.test(mode || ""), num = /^num/.test(mode || "");
  return (a, b) => {
    let r;
    if (num) { const x = Number(a), y = Number(b); r = Number.isFinite(x) && Number.isFinite(y) ? x - y : String(a).localeCompare(String(b), "es", { numeric: true }); }
    else r = String(a).localeCompare(String(b), "es", { numeric: true });
    return desc ? -r : r;
  };
}
const pvSortTuples = (tuples, dims) => {
  const cmps = dims.map((d) => pvCmp(d.sort));
  return [...tuples].sort((a, b) => { for (let k = 0; k < cmps.length; k++) { const r = cmps[k](a[k], b[k]); if (r) return r; } return 0; });
};

/**
 * Dibuja la tabla dinámica. model = assemblePivot(…). opts:
 * rowDims / colDims: [{label, fmt, field, sort, selected}], measures: [{label, fmt}], totals (bool),
 * state: {mode:"open"|"closed", ex:Set} (expandido/contraído por grupo, en memoria por objeto),
 * onSelect(field, value) | null, note (aviso extra del motor).
 */
export function renderPivot(host, model, opts = {}) {
  const { nR, nC, M, cells } = model;
  const { rowDims = [], colDims = [], measures = [], totals = true, onSelect = null, note = "" } = opts;
  const state = opts.state || { mode: "open", ex: new Set() };
  if (!model.rows.length && !(nR === 0 && model.cols.length)) {
    host.innerHTML = `<div class="ho-obj-msg">No hay datos para la selección actual.</div>`;
    return null;
  }
  const rows = pvSortTuples(model.rows, rowDims);
  const allCols = pvSortTuples(model.cols, colDims);
  const cols = allCols.slice(0, PIVOT_MAX_COLS);
  const colKeys = nC ? cols.map((c) => c.join(PV_SEP)) : [""];
  const showTotCol = totals && nC > 0;
  const showTotRow = totals || nR === 0;
  const val = (n, rk, ck, m) => cells.get(pvKey(n, rk, ck))?.[m];
  const isOpen = (key) => (state.mode === "open") !== state.ex.has(key);
  const dimTxt = (v, d) => (v === "" || v == null ? "-" : fmtDim(v, d?.fmt));
  const selOff = (d, v) => { const s = (d?.selected || []).map(String); return s.length && !s.includes(String(v)); };

  // Árbol de filas: cada nivel agrupa por su miembro (orden ya aplicado).
  const tree = (list, depth) => {
    if (depth >= nR) return [];
    const groups = new Map();
    for (const t of list) { const v = t[depth]; if (!groups.has(v)) groups.set(v, []); groups.get(v).push(t); }
    return [...groups].map(([v, ts]) => ({ v, depth, prefix: ts[0].slice(0, depth + 1), kids: depth < nR - 1 ? tree(ts, depth + 1) : [] }));
  };
  const roots = tree(rows, 0);

  const valueCells = (n, rk, cls = "") => {
    let h = "";
    for (const ck of colKeys) for (let m = 0; m < M; m++) h += `<td class="num${cls}">${esc(fmtAs(val(n, rk, ck, m), measures[m]?.fmt))}</td>`;
    if (showTotCol) for (let m = 0; m < M; m++) h += `<td class="num ho-pv-tc${cls}">${esc(fmtAs(val(n, rk, PV_TOT, m), measures[m]?.fmt))}</td>`;
    return h;
  };

  const draw = () => {
    // ---------- Cabecera en varios niveles ----------
    const measureRow = M > 1 || nC === 0;
    const rowLbl = rowDims.map((d) => d.label).join(" › ");
    const head = [];
    for (let k = 0; k < nC; k++) {
      const last = k === nC - 1 && !measureRow;
      let h = `<th class="ho-pv-corner">${last && rowLbl ? `<span class="ho-pv-cl">${esc(rowLbl)}</span>` : ""}<span class="ho-pv-cd">${esc(colDims[k].label)}</span></th>`;
      for (let i = 0; i < cols.length;) {
        let j = i + 1;
        while (j < cols.length && cols[j].slice(0, k + 1).join(PV_SEP) === cols[i].slice(0, k + 1).join(PV_SEP)) j++;
        const v = cols[i][k];
        h += `<th class="ho-pv-ch${k < nC - 1 ? " ho-pv-grp" : ""}${selOff(colDims[k], v) ? " ho-sel-off" : ""}${onSelect ? " ho-sel-on" : ""}" colspan="${(j - i) * M}" data-pvf="c${k}" data-selv="${esc(v)}" title="${esc(colDims[k].label)}: ${esc(dimTxt(v, colDims[k]))}">${esc(dimTxt(v, colDims[k]))}</th>`;
        i = j;
      }
      if (k === 0 && showTotCol) h += `<th class="ho-pv-ch ho-pv-tc" colspan="${M}" rowspan="${nC}">Total</th>`;
      head.push(`<tr>${h}</tr>`);
    }
    if (measureRow) {
      let h = `<th class="ho-pv-corner"><span class="ho-pv-cl">${esc(rowLbl)}</span></th>`;
      for (let c = 0; c < colKeys.length; c++) for (let m = 0; m < M; m++) h += `<th class="num ho-pv-mh">${esc(measures[m]?.label || "")}</th>`;
      if (showTotCol) for (let m = 0; m < M; m++) h += `<th class="num ho-pv-mh ho-pv-tc">${esc(measures[m]?.label || "")}</th>`;
      head.push(`<tr>${h}</tr>`);
    }

    // ---------- Filas (grupos expandibles con su subtotal) ----------
    const body = [];
    let shown = 0, total = 0;
    const walk = (nodes) => {
      for (const nd of nodes) {
        total++;
        const hasKids = nd.kids.length > 0;
        const key = nd.prefix.join(PV_SEP);
        const open = hasKids && isOpen(key);
        if (shown < PIVOT_MAX_ROWS) {
          shown++;
          const d = rowDims[nd.depth];
          const tg = hasKids ? `<button type="button" class="ho-pv-tg" data-pvt="${esc(key)}" title="${open ? "Contraer" : "Expandir"}" aria-expanded="${open}">${open ? "−" : "+"}</button>` : nR > 1 ? `<span class="ho-pv-tg-sp"></span>` : "";
          body.push(`<tr class="${hasKids ? "ho-pv-grp" : "ho-pv-leaf"}"><td class="ho-pv-h" style="padding-left:${8 + nd.depth * 18}px">${tg}<span class="ho-pv-m${selOff(d, nd.v) ? " ho-sel-off" : ""}${onSelect ? " ho-sel-on" : ""}" data-pvf="r${nd.depth}" data-selv="${esc(nd.v)}" title="${esc(d?.label)}: ${esc(dimTxt(nd.v, d))}">${esc(dimTxt(nd.v, d))}</span></td>${valueCells(nd.depth + 1, nd.prefix)}</tr>`);
        }
        if (open) walk(nd.kids);
      }
    };
    walk(roots);
    if (showTotRow) body.push(`<tr class="ho-total ho-pv-tot"><td class="ho-pv-h">Total</td>${valueCells(0, [])}</tr>`);

    const notes = [];
    if (total > PIVOT_MAX_ROWS) notes.push(`Se muestran ${PIVOT_MAX_ROWS} de ${total} filas. Contrae grupos o filtra con una selección para ver el resto.`);
    if (allCols.length > PIVOT_MAX_COLS) notes.push(`Se muestran ${PIVOT_MAX_COLS} de ${allCols.length} columnas. Filtra con una selección para ver el resto.`);
    if (note) notes.push(note);
    const bar = nR > 1 ? `<div class="ho-pv-bar"><button type="button" class="ho-pv-btn" data-pva="open">Expandir todo</button><button type="button" class="ho-pv-btn" data-pva="closed">Contraer todo</button></div>` : "";
    const scroll = host.querySelector(".ho-pv-scroll");
    const keep = scroll ? [scroll.scrollLeft, scroll.scrollTop] : null;
    host.innerHTML = `<div class="ho-pv">${bar}${notes.map((t) => `<div class="ho-table-note">${esc(t)}</div>`).join("")}
      <div class="ho-pv-scroll"><table class="ho-table ho-pv-table"><thead>${head.join("")}</thead><tbody>${body.join("")}</tbody></table></div></div>`;
    // Cabecera fija en varios niveles: cada fila se pega bajo la anterior.
    host.querySelectorAll(".ho-pv-table thead tr").forEach((tr) => tr.querySelectorAll("th").forEach((th) => { th.style.top = `${tr.offsetTop}px`; }));
    const sc = host.querySelector(".ho-pv-scroll");
    if (keep) { sc.scrollLeft = keep[0]; sc.scrollTop = keep[1]; }
  };

  draw();
  // Delegación: +/− (en edición también), expandir/contraer todo y selección asociativa de un miembro.
  host.onpointerdown = (e) => { if (e.target.closest("[data-pvt],[data-pva]")) e.stopPropagation(); };
  host.onclick = (e) => {
    const t = e.target.closest("[data-pvt]");
    if (t) { e.stopPropagation(); const k = t.dataset.pvt; state.ex.has(k) ? state.ex.delete(k) : state.ex.add(k); draw(); return; }
    const a = e.target.closest("[data-pva]");
    if (a) { e.stopPropagation(); state.mode = a.dataset.pva; state.ex.clear(); draw(); return; }
    const s = e.target.closest("[data-pvf]");
    if (s && onSelect) {
      e.stopPropagation();
      const f = s.dataset.pvf, d = (f[0] === "r" ? rowDims : colDims)[Number(f.slice(1))];
      if (d?.field) onSelect(d.field, s.dataset.selv);
    }
  };
  return () => { host.onclick = null; host.onpointerdown = null; };
}

/* --- Orgchart / red (2 dims: nodo, padre) --- */
export function renderOrg(host, pairs0, opts = {}) {
  // Agrupa hijos por padre y pinta niveles simples. Un nodo vacío (nulo) no se dibuja.
  const pairs = pairs0.filter(([n, p]) => n !== "" && n != null && n !== p);
  if (!pairs.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos.</div>`; return null; }
  const children = {};
  const all = new Set();
  pairs.forEach(([node, parent]) => { all.add(node); (children[parent] = children[parent] || []).push(node); });
  // Raíces: los padres que no son nodos (p. ej. la región de cada vendedor) y los nodos sin padre.
  const extParents = [...new Set(pairs.map(([, p]) => p).filter((p) => p != null && p !== "" && !all.has(p)))];
  const orphans = [...new Set(pairs.filter(([, p]) => p == null || p === "").map(([n]) => n))];
  const seedRoots = extParents.length || orphans.length ? [...extParents, ...orphans] : [...new Set(pairs.map(([, p]) => p))].slice(0, 1);
  // Las raíces externas (padres que no son nodos) se seleccionan en el campo padre; los nodos, en el campo nodo.
  const ext = new Set(extParents);
  const seen = new Set();
  const node = (n, depth) => {
    if (seen.has(n) || depth > 12) return "";   // ciclo o jerarquía demasiado profunda
    seen.add(n);
    return `<div class="ho-org-node" data-side="${ext.has(n) ? "parent" : "node"}" data-selv="${esc(n)}" style="margin-left:${depth * 18}px">${esc(n)}</div>${(children[n] || []).map((c) => node(c, depth + 1)).join("")}`;
  };
  host.innerHTML = `<div class="ho-org">${seedRoots.map((r) => node(r, 0)).join("")}</div>`;
  wireSel(host, '.ho-org-node[data-side="node"]', { onSelect: opts.onSelect, selectedValues: opts.selectedValues });
  wireSel(host, '.ho-org-node[data-side="parent"]', { onSelect: opts.onSelectParent, selectedValues: opts.selectedParents });
  return null;
}

/**
 * Gráfico de red (como el de Qlik): un nodo por valor de origen o destino y una arista por cada par con datos, con
 * grosor según la medida. Disposición en círculo (determinista). Clic en un nodo: selecciona ese valor en el campo
 * donde aparece (origen si está en él; si no, destino).
 */
export function renderNetwork(host, edges0, opts = {}) {
  const edges = edges0.filter((e) => e.from !== "" && e.to !== "" && e.from != null && e.to != null);
  if (!edges.length) { host.innerHTML = `<div class="ho-obj-msg">Sin datos.</div>`; return null; }
  const fromSet = new Set(edges.map((e) => e.from));
  const names = [...new Set(edges.flatMap((e) => [e.from, e.to]))].slice(0, 80);
  const maxW = Math.max(...edges.map((e) => Math.abs(Number(e.value) || 0)), 1);
  const deg = new Map(); edges.forEach((e) => { deg.set(e.from, (deg.get(e.from) || 0) + 1); deg.set(e.to, (deg.get(e.to) || 0) + 1); });
  const selF = (opts.selectedFrom || []).map(String), selT = (opts.selectedTo || []).map(String);
  host.innerHTML = `<div class="ho-network"></div>`;
  const box = host.firstElementChild;
  const draw = () => {
    const W = Math.max(200, box.clientWidth), H = Math.max(140, box.clientHeight);
    const cx = W / 2, cy = H / 2, r = Math.max(30, Math.min(W, H) / 2 - 40);
    const P = new Map(names.map((n, i) => { const a = (i / names.length) * Math.PI * 2 - Math.PI / 2; return [n, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), a }]; }));
    const lines = edges.filter((e) => P.has(e.from) && P.has(e.to)).map((e) => {
      const a = P.get(e.from), b = P.get(e.to);
      return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#7d8ea3" stroke-opacity=".55" stroke-width="${1 + 5 * Math.abs(Number(e.value) || 0) / maxW}"><title>${esc(e.from)} → ${esc(e.to)}: ${esc(fmt(e.value))}</title></line>`;
    }).join("");
    const nodes = names.map((n) => {
      const p = P.get(n), side = fromSet.has(n) ? "from" : "to";
      const sel = side === "from" ? selF : selT, other = side === "from" ? selT : selF;
      const dimmed = (sel.length && !sel.includes(n)) || (!sel.length && other.length && !other.includes(n) && !edges.some((e) => (other.includes(e.from) && e.to === n) || (other.includes(e.to) && e.from === n)));
      const rr = 5 + Math.min(8, (deg.get(n) || 1) * 1.5);
      const right = Math.cos(p.a) >= 0;
      return `<g class="ho-net-n" data-side="${side}" data-selv="${esc(n)}" opacity="${dimmed ? 0.35 : 1}">
        <circle cx="${p.x}" cy="${p.y}" r="${rr}" fill="${side === "from" ? _PAL[0] : _PAL[1]}" stroke="#fff" stroke-width="1.5"><title>${esc(n)}</title></circle>
        <text x="${p.x + (right ? rr + 4 : -rr - 4)}" y="${p.y + 4}" text-anchor="${right ? "start" : "end"}" style="font-size:11px" fill="currentColor">${esc(n)}</text></g>`;
    }).join("");
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Gráfico de red">${lines}${nodes}</svg>`;
    host.querySelectorAll(".ho-net-n").forEach((g) => {
      const cb = g.dataset.side === "from" ? opts.onSelectFrom : opts.onSelectTo;
      if (!cb) return;
      g.style.cursor = "pointer";
      g.addEventListener("click", () => cb(g.dataset.selv));
    });
  };
  draw();
  let ro = null, lw = host.clientWidth, lh = host.clientHeight;
  if (typeof ResizeObserver !== "undefined") {
    ro = new ResizeObserver(() => { if (host.clientWidth !== lw || host.clientHeight !== lh) { lw = host.clientWidth; lh = host.clientHeight; draw(); } });
    ro.observe(host);
  }
  return () => ro?.disconnect();
}

/* --- Mapa: Leaflet (CDN, como Chart.js) con burbujas por ubicación + leyenda + lista con barras --- */
let _leafletP = null;
function loadLeaflet() {
  if (window.L && window.L.map) return Promise.resolve(window.L);
  if (_leafletP) return _leafletP;
  _leafletP = new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet"; css.href = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css";
    document.head.appendChild(css);
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js";
    s.onload = () => resolve(window.L);
    s.onerror = () => { _leafletP = null; reject(new Error("No se pudo cargar la biblioteca del mapa (Leaflet).")); };
    document.head.appendChild(s);
  });
  return _leafletP;
}

/**
 * Mapa de burbujas: la dimensión es la ubicación (ciudad o departamento de Colombia, país, o «lat, lng»), el tamaño de
 * la burbuja es la medida. Las coordenadas salen de la tabla embebida de map-geo.js; las ubicaciones que no se
 * reconocen se listan aparte (sin coordenadas). Devuelve la función que destruye el mapa.
 */
export function renderMap(host, props, result, { onSelect, selectedValues = [] } = {}) {
  const d = applySortLimit(result, props);
  const look = props.look || {};
  const mf = props.measures?.[0]?.fmt;
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals.map(Math.abs), 1);
  const color = themeColor(look.color);
  const rows = d.labels.map((l, i) => ({ label: String(l), v: vals[i], geo: null }));
  host.innerHTML = `<div class="ho-map2"><div class="ho-map-stage"><div class="ho-map-canvas"><div class="ho-obj-loading">Cargando el mapa…</div></div></div>
    <div class="ho-map-side"></div></div>`;
  const root = host.querySelector(".ho-map2");
  const side = host.querySelector(".ho-map-side");
  let map = null, ro = null, dead = false;

  import("./map-geo.js").then(({ locate }) => {
    rows.forEach((r) => { r.geo = locate(r.label); });
    const miss = rows.filter((r) => !r.geo);
    side.innerHTML = `<div class="ho-map-sidehead">Ubicaciones${miss.length ? ` <small>${miss.length} sin coordenadas</small>` : ""}</div>` +
      rows.map((r, i) => `<div class="ho-map-row${r.geo ? "" : " nogeo"}${selectedValues.length && !selectedValues.includes(r.label) ? " dim" : ""}" data-i="${i}" title="${esc(r.label)}: ${esc(fmtAs(r.v, mf))}${r.geo ? "" : " (sin coordenadas conocidas)"}">
        <span>${esc(r.label)}</span><span class="ho-map-bar" style="width:${(Math.abs(r.v) / max) * 100}%${look.color ? `;background:${esc(color)}` : ""}"></span><em>${esc(fmtShort(r.v, mf))}</em></div>`).join("");
    if (onSelect) side.querySelectorAll(".ho-map-row").forEach((el) => el.addEventListener("click", () => onSelect(rows[Number(el.dataset.i)].label)));
    return loadLeaflet();
  }).then((L) => {
    if (dead || !L) return;
    const canvas = host.querySelector(".ho-map-canvas");
    canvas.innerHTML = "";
    map = L.map(canvas, { zoomControl: true, worldCopyJump: true, minZoom: 2 }).setView([4.6, -74.1], 5);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "© OpenStreetMap" }).addTo(map);
    const pts = [];
    rows.filter((r) => r.geo).forEach((r) => {
      const rad = 6 + Math.sqrt(Math.abs(r.v) / max) * 24;
      const dim = selectedValues.length && !selectedValues.includes(r.label);
      const m = L.circleMarker([r.geo.lat, r.geo.lng], { radius: rad, color: "#ffffff", weight: 1.5, fillColor: color, fillOpacity: dim ? 0.2 : 0.62 }).addTo(map);
      m.bindTooltip(`<strong>${esc(r.label)}</strong><br>${esc(d.series[0].label || "Valor")}: ${esc(fmtAs(r.v, mf))}`, { direction: "top", offset: [0, -rad * 0.6] });
      if (onSelect) m.on("click", () => onSelect(r.label));
      pts.push([r.geo.lat, r.geo.lng]);
    });
    if (pts.length === 1) map.setView(pts[0], 6);
    // Margen inferior extra: la leyenda (abajo a la izquierda) no debe tapar ninguna burbuja.
    else if (pts.length) map.fitBounds(pts, { paddingTopLeft: [40, 36], paddingBottomRight: [36, 120], maxZoom: 8 });
    // Leyenda: color y escala de tamaños (mínimo, intermedio y máximo de la medida).
    const legend = document.createElement("div");
    legend.className = "ho-map-legend";
    const steps = [max, max / 2, max / 8].map((v) => ({ v, r: 6 + Math.sqrt(v / max) * 24 }));
    legend.innerHTML = `<div class="ho-map-legt">${esc(d.series[0].label || "Medida")}</div>
      <div class="ho-map-legbub">${steps.map((s) => `<span><i style="width:${s.r * 2}px;height:${s.r * 2}px;background:${esc(color)}"></i><small>${esc(fmtShort(s.v, mf))}</small></span>`).join("")}</div>
      ${pts.length ? "" : `<div class="ho-map-legnote">Ninguna ubicación tiene coordenadas conocidas.</div>`}`;
    canvas.appendChild(legend);
    ["mousedown", "dblclick", "wheel", "pointerdown"].forEach((ev) => legend.addEventListener(ev, (e) => e.stopPropagation()));
    const fit = () => { root.classList.toggle("narrow", root.clientWidth < 560); map.invalidateSize(); };
    fit();
    if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(fit); ro.observe(root); }
  }).catch((e) => {
    if (dead) return;
    const c = host.querySelector(".ho-map-canvas");
    if (c) c.innerHTML = `<div class="ho-obj-msg err">${esc(e.message)}</div>`;
  });

  return () => { dead = true; ro?.disconnect(); try { map?.remove(); } catch { /* ya destruido */ } };
}

/* --- Nube de palabras --- */
export function renderWordcloud(host, result, props, opts = {}) {
  const d = applySortLimit(result, { sort: { by: "measure", dir: "desc" }, look: {} });
  const _c = _cOf(props);   // Aspecto → Colores / Paleta (sin props: paleta base)
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals, 1);
  // El valor nulo de la dimensión (etiqueta vacía) no es una palabra.
  const words = d.labels.map((l, i) => ({ l, v: vals[i], i })).filter((w) => w.l != null && String(w.l).trim() !== "");
  host.innerHTML = `<div class="ho-cloud">${words.map(({ l, v, i }) => `
    <span class="ho-cloud-word" data-selv="${esc(l)}" style="font-size:calc(${12 + (v / max) * 30}px * var(--ho-fs, 1)); color:${_c(i)}" title="${esc(l)}: ${fmt(v)}">${esc(l)}</span>`).join(" ")}</div>`;
  wireSel(host, ".ho-cloud-word", opts);
  return null;
}

/* --- Objetos del cuadro de mando (sin datos) --- */
export function renderNote(host, props, def) {
  host.innerHTML = `<div class="ho-placeholder"><strong>${esc(def.label)}</strong><span>${esc(props.text || "Objeto de interacción. Configúralo en Propiedades.")}</span></div>`;
  return null;
}
export function renderButton(host, props) {
  host.innerHTML = `<div class="ho-btnobj"><button type="button">${esc(props.title || props.text || "Botón")}</button></div>`;
  return null;
}
export function renderDivider(host) { host.innerHTML = `<div class="ho-divider"></div>`; return null; }
export function renderContainer(host, def) {
  host.innerHTML = `<div class="ho-container"><span>${esc(def.label)}</span><small>Arrastra objetos dentro (contenedor)</small></div>`;
  return null;
}
export function renderImage(host, props) {
  const url = props.imageUrl || "";
  host.innerHTML = url ? `<img class="ho-image" src="${esc(url)}" alt="${esc(props.title || "imagen")}" />`
    : `<div class="ho-placeholder"><strong>Imagen</strong><span>Define la URL en Propiedades → General.</span></div>`;
  return null;
}
export function renderVideo(host, props) {
  const url = props.videoUrl || "";
  host.innerHTML = url ? `<video class="ho-video" src="${esc(url)}" controls></video>`
    : `<div class="ho-placeholder"><strong>Reproductor de vídeo</strong><span>Define la URL en Propiedades → General.</span></div>`;
  return null;
}
export function renderNavMenu(host, sheets, onGo, currentId) {
  host.innerHTML = `<div class="ho-navmenu">${(sheets || []).map((s) => `<button type="button" data-go="${s.id}" class="${s.id === currentId ? "active" : ""}">${esc(s.title)}</button>`).join("")}</div>`;
  if (onGo) host.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => onGo(b.dataset.go)));
  return null;
}
