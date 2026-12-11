// hoja-render.js — dibuja el contenido de un objeto de la Hoja a partir de lo
// que devuelve el motor Python. No calcula agregaciones: solo ordena/limita la
// PRESENTACIÓN del resultado (orden, Top N) y pinta con Chart.js o HTML.

import { PALETTE, themeColor, paletteOf } from "./chart-types.js";
import { formatValue } from "./num-format.js";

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
      if (r.formula && r.parts) { spec.formula = r.formula; spec.parts = r.parts; }
      return spec;
    })
    .filter(Boolean);
  if (!measures.length) return null;
  const spec = { measures, chart_type: def.type, selections: mergeSelections(selections, props.filters) };
  if (def.roles.dims.max > 0 && dims[0]) {
    spec.dimension = { table: dims[0].table, field: dims[0].field };
    if (dims[0].expr) spec.dimension.expr = dims[0].expr; // dimensión calculada: el motor la evalúa por fila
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

export function applySortLimit(result, props) {
  const { labels, series } = shape(result);
  let idx = labels.map((_, i) => i);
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
  } else if (by === "auto" && props._autoSortMeasure) {
    idx.sort((a, b) => (series[0].values[b] ?? 0) - (series[0].values[a] ?? 0));
  }
  const limit = Number(props.addons?.limit) || 0;
  if (limit > 0) idx = idx.slice(0, limit);
  return {
    labels: idx.map((i) => labels[i]),
    series: series.map((s) => ({ label: s.label, values: idx.map((i) => s.values[i]) })),
  };
}

/* --------------------------------------------------------------------------
   Plugin de líneas de referencia (Módulos adicionales)
   -------------------------------------------------------------------------- */
function refLinesPlugin(lines, horizontal) {
  return {
    id: "dsRefLines",
    afterDatasetsDraw(chart) {
      if (!lines || !lines.length) return;
      const { ctx, chartArea } = chart;
      const scale = horizontal ? chart.scales.x : chart.scales.y;
      if (!scale) return;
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
        ctx.font = "11px Segoe UI, sans-serif";
        const text = `${l.label ? l.label + ": " : ""}${fmt(v)}`;
        if (horizontal) ctx.fillText(text, pos + 4, chartArea.top + 12);
        else ctx.fillText(text, chartArea.right - ctx.measureText(text).width - 4, pos - 4);
        ctx.restore();
      });
    },
  };
}

/* --------------------------------------------------------------------------
   Gráficos Chart.js
   -------------------------------------------------------------------------- */
export function renderChart(host, def, props, rawResult, { onSelect, selectedValues = [] } = {}) {
  const data = applySortLimit(rawResult, props);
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
        backgroundColor: withAlpha(base, 0.2), borderColor: base, borderWidth: 2, pointBackgroundColor: base,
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
      backgroundColor: data.labels.map((_, i) => withAlpha(dimColor(i), dim(i))),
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
          : data.labels.map((_, i) => withAlpha(look.byDimension && data.series.length === 1 ? dimColor(i) : base, dim(i))),
        borderColor: base,
        borderWidth: isLine ? 2 : 0,
        fill: isLine && look.lineStyle === "area",
        pointRadius: isLine ? (look.points ? 3 : 0) : undefined,
        pointHoverRadius: isLine ? 4 : undefined,
        spanGaps: isLine && look.missing === "connect",
        tension: 0.3,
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
  const catTicks = { autoSkip: true, autoSkipPadding: 12, maxRotation: 0, minRotation: 0 };
  if (def.type === "radar") {
    return _finishChart(canvas, { type: "radar", data: { labels: viewLabels, datasets },
      options: { responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: showLegend, labels: { boxWidth: 10, font: fnt(legFs), color: tx.leg } } },
        scales: { r: { ticks: { font: fnt(axFs - 1), color: tx.ax }, pointLabels: { font: fnt(axFs), color: tx.ax } } } } });
  }
  const axisScales = def.axes
    ? {
        x: {
          stacked: look.barMode === "stacked",
          ticks: { display: look.xLabels !== false, font: fnt(axFs), color: tx.ax, ...(horizontal ? { callback: valTick, maxTicksLimit: 6 } : catTicks) },
          title: { display: !!look.xTitle, text: look.xTitle, font: fnt(axTitleFs), color: tx.axTitle },
          grid: { display: false },
        },
        y: {
          stacked: look.barMode === "stacked",
          beginAtZero: true,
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
        legend: { display: !!showLegend, position: ["bottom", "right", "left", "top"].includes(look.legendPos) ? look.legendPos : "top", labels: { boxWidth: 10, font: fnt(legFs), color: tx.leg } },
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
        onSelect(data.labels[i]);
      },
    },
    plugins: [
      refLinesPlugin(props.addons?.refLines, horizontal),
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
      const drawn = [];   // cajas ya pintadas: una etiqueta que pisa a otra no se dibuja
      const fits = (b) => !drawn.some((d) => b.x < d.x + d.w && b.x + b.w > d.x && b.y < d.y + d.h && b.y + b.h > d.y);
      chart.data.datasets.forEach((ds, si) => {
        const meta = chart.getDatasetMeta(si);
        if (!meta || meta.hidden) return;
        const mode = measures?.[si]?.fmt;
        const label = (x) => fmtShort(x, mode);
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
export function renderTable(host, props, result, totals, { onSelect, selectedValues = [], dimLabel: dimName, measureLabels = [] } = {}) {
  const data = applySortLimit(result, props);
  const dimLabel = dimName || props.dims[0]?.label || "Dimensión";
  const heads = data.series.map((s, i) => measureLabels[i] || props.measures[i]?.label || s.label || `Medida ${i + 1}`);
  const mFmt = data.series.map((_, i) => props.measures[i]?.fmt); // formato por medida
  // Automático: enteros sin decimales a partir de 100; los demás con 2 como máximo.
  const cell = (v, f) => (typeof v === "number" && (!f || f === "auto") && Math.abs(v) >= 100 ? NF_INT.format(v) : fmtAs(v, f));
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
              ${data.series.map((s, mi) => `<td class="num">${esc(cell(s.values[i], mFmt[mi]))}</td>`).join("")}
            </tr>`).join("")}
        </tbody>
      </table>
    </div>`;
  if (onSelect) {
    host.querySelectorAll("tbody tr[data-i]").forEach((tr) =>
      tr.addEventListener("click", () => onSelect(data.labels[Number(tr.dataset.i)])));
  }
  return null;
}

/* --------------------------------------------------------------------------
   Panel de filtrado. lists: [{label, field, values:[{value, state}]}]
   -------------------------------------------------------------------------- */
export function renderFilterPane(host, lists, { onToggle, interactive }) {
  host.innerHTML = `<div class="ho-fp">${lists.map((l, li) => `
    <div class="ho-fp-list" data-li="${li}">
      <div class="ho-fp-head">
        <span class="ho-fp-title">${esc(l.label)}</span>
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
    search.addEventListener("input", () => {
      const q = search.value.toLowerCase();
      listEl.querySelectorAll(".ho-fp-val").forEach((el) => {
        el.hidden = q && !el.textContent.toLowerCase().includes(q);
      });
    });
    search.addEventListener("mousedown", (e) => e.stopPropagation());
    if (!interactive) return;
    listEl.querySelectorAll(".ho-fp-val").forEach((el) =>
      el.addEventListener("click", () => onToggle(l.field, l.values[Number(el.dataset.vi)].value)));
  });
  return null;
}

/* --------------------------------------------------------------------------
   Texto
   -------------------------------------------------------------------------- */
export function renderText(host, props) {
  host.innerHTML = `<div class="ho-text" style="text-align:${esc(props.look?.textAlign || "left")};">${esc(props.text || "").replace(/\n/g, "<br>")}</div>`;
  return null;
}


/* ==========================================================================
   Tipos adicionales de gráfico. Todos dibujan con lo que devuelve el motor.
   Firma común: (host, def, props, payload, opts) -> cleanup|null.
   payload según el tipo: result de /query, {rows}, {scalar}, etc.
   ========================================================================== */
import { PALETTE as _PAL } from "./chart-types.js";

function _c(i) { return _PAL[i % _PAL.length]; }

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

/* --- Treemap / bloques --- */
export function renderTreemap(host, props, result) {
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
  box.innerHTML = items.map((it, k) => {
    const pct = (it.v / total) * 100, r = rects[k];
    const small = r.w < 9 || r.h < 9;
    return `<div class="ho-tm-cell" style="position:absolute;left:${r.x}%;top:${r.y}%;width:${r.w}%;height:${r.h}%;box-sizing:border-box;border:1px solid rgba(255,255,255,.65);background:${_c(it.i)}" title="${esc(it.l)}: ${esc(show(it.v))} (${pctTxt(pct)})">
      ${small ? "" : `<span>${esc(it.l)}</span><small>${props.look?.valueLabels !== false ? `${esc(show(it.v))} · ${pctTxt(pct)}` : pctTxt(pct)}</small>`}</div>`;
  }).join("");
  return null;
}

/* --- Heatmap / cuadrícula (2 dimensiones + 1 medida) --- */
export function renderHeatmap(host, matrix) {
  // matrix: {xs, ys, grid: {`y|x`: value}, max}
  const { xs, ys, grid, max } = matrix;
  host.innerHTML = `<div class="ho-heatmap"><table><thead><tr><th></th>${xs.map((x) => `<th>${esc(x)}</th>`).join("")}</tr></thead>
    <tbody>${ys.map((y) => `<tr><th>${esc(y)}</th>${xs.map((x) => {
      const v = grid[`${y}|${x}`];
      const a = v == null ? 0 : 0.15 + 0.85 * (v / (max || 1));
      return `<td style="background:rgba(10,143,60,${v == null ? 0 : a})" title="${esc(y)} · ${esc(x)}: ${fmt(v)}">${v == null ? "" : fmt(v)}</td>`;
    }).join("")}</tr>`).join("")}</tbody></table></div>`;
  return null;
}

/* --- Funnel / embudo --- */
export function renderFunnel(host, props, result) {
  const d = applySortLimit(result, props);
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals, 1);
  host.innerHTML = `<div class="ho-funnel">${d.labels.map((l, i) => `
    <div class="ho-funnel-row"><span class="ho-funnel-label">${esc(l)}</span>
      <span class="ho-funnel-bar" style="width:${(vals[i] / max) * 100}%; background:${_c(i)}">${props.look?.valueLabels !== false ? fmt(vals[i]) : ""}</span></div>`).join("")}</div>`;
  return null;
}

/* --- Waterfall / cascada --- */
export function renderWaterfall(host, props, result) {
  const d = applySortLimit(result, props);
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  let run = 0;
  const steps = vals.map((v, i) => { const start = run; run += v; return { l: d.labels[i], v, start, end: run }; });
  const lo = Math.min(0, ...steps.map((s) => Math.min(s.start, s.end)));
  const hi = Math.max(0, ...steps.map((s) => Math.max(s.start, s.end)));
  const span = (hi - lo) || 1;
  host.innerHTML = `<div class="ho-waterfall">${steps.map((s) => {
    const bottom = ((Math.min(s.start, s.end) - lo) / span) * 100;
    const h = (Math.abs(s.v) / span) * 100;
    return `<div class="ho-wf-col"><div class="ho-wf-bar ${s.v >= 0 ? "up" : "down"}" style="bottom:${bottom}%; height:${h}%" title="${esc(s.l)}: ${fmt(s.v)}"></div><span>${esc(s.l)}</span></div>`;
  }).join("")}</div>`;
  return null;
}

/* --- Boxplot (resumen por grupo calculado por el motor: min/q1/med/q3/max) --- */
export function renderBoxplot(host, stats) {
  // stats: [{label, min, q1, med, q3, max}], global {lo, hi}
  const { items, lo, hi } = stats;
  const span = (hi - lo) || 1;
  const pos = (v) => ((v - lo) / span) * 100;
  host.innerHTML = `<div class="ho-box">${items.map((b) => `
    <div class="ho-box-col" title="${esc(b.label)}  min ${fmt(b.min)} · Q1 ${fmt(b.q1)} · mediana ${fmt(b.med)} · Q3 ${fmt(b.q3)} · max ${fmt(b.max)}">
      <div class="ho-box-plot">
        <div class="ho-box-whisker" style="bottom:${pos(b.min)}%; height:${pos(b.max) - pos(b.min)}%"></div>
        <div class="ho-box-iqr" style="bottom:${pos(b.q1)}%; height:${Math.max(1, pos(b.q3) - pos(b.q1))}%"></div>
        <div class="ho-box-med" style="bottom:${pos(b.med)}%"></div>
      </div><span>${esc(b.label)}</span></div>`).join("")}</div>`;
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
  host.innerHTML = `<div class="ho-hist">${counts.map((c, i) => `
    <div class="ho-hist-col" title="[${fmt(lo + i * w)}, ${fmt(lo + (i + 1) * w)}): ${c}"><div class="ho-hist-bar" style="height:${(c / max) * 100}%"></div></div>`).join("")}</div>
    <div class="ho-hist-axis"><span>${fmt(lo)}</span><span>${fmt(hi)}</span></div>`;
  return null;
}

/* --- Gauge / indicador (escalar) --- */
export function renderGauge(host, props, scalar) {
  const val = Number(scalar) || 0;
  const min = Number(props.look?.gaugeMin) || 0;
  const max = Number(props.look?.gaugeMax) || Math.max(val * 1.25, 100);
  const frac = Math.max(0, Math.min(1, (val - min) / ((max - min) || 1)));
  const ang = -90 + frac * 180;
  host.innerHTML = `<div class="ho-gauge">
    <svg viewBox="0 0 120 70"><path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="#e3e6ea" stroke-width="12"/>
      <path d="M10 60 A50 50 0 0 1 110 60" fill="none" stroke="${esc(props.look?.color || _PAL[0])}" stroke-width="12" stroke-dasharray="${frac * 157} 999"/>
      <line x1="60" y1="60" x2="${60 + 42 * Math.cos((ang) * Math.PI / 180)}" y2="${60 + 42 * Math.sin((ang) * Math.PI / 180)}" stroke="#333" stroke-width="2"/></svg>
    <div class="ho-gauge-val">${fmt(val)}</div></div>`;
  return null;
}

/* --- Bullet --- */
export function renderBullet(host, props, result) {
  const d = applySortLimit(result, props);
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals, 1);
  host.innerHTML = `<div class="ho-bullet">${d.labels.map((l, i) => `
    <div class="ho-bullet-row"><span class="ho-bullet-label">${esc(l)}</span>
      <div class="ho-bullet-track"><div class="ho-bullet-fill" style="width:${(vals[i] / max) * 100}%; background:${esc(props.look?.color || _PAL[0])}"></div></div>
      <span class="ho-bullet-val">${fmt(vals[i])}</span></div>`).join("")}</div>`;
  return null;
}

/* --- Sankey (2 dims + medida): origen -> destino --- */
export function renderSankey(host, flows) {
  // flows: [{from, to, value}]
  const nodes = [...new Set(flows.flatMap((f) => [f.from, f.to]))];
  host.innerHTML = `<div class="ho-sankey">${flows.map((f) => {
    const w = Math.max(2, Math.min(28, f.value / (flows[0]?.value || 1) * 10));
    return `<div class="ho-sankey-row" title="${esc(f.from)} → ${esc(f.to)}: ${fmt(f.value)}">
      <span class="ho-sk-node">${esc(f.from)}</span><span class="ho-sk-link" style="height:${w}px"></span><span class="ho-sk-node">${esc(f.to)}</span><em>${fmt(f.value)}</em></div>`;
  }).join("")}</div>`;
  return null;
}

/* --- Pivot (2 dims + medida) --- */
export function renderPivot(host, pivot) {
  const { rows, cols, grid, rowLabel } = pivot;
  host.innerHTML = `<div class="ho-table-wrap"><table class="ho-table"><thead><tr><th>${esc(rowLabel)}</th>${cols.map((c) => `<th class="num">${esc(c)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${esc(r)}</td>${cols.map((c) => `<td class="num">${fmt(grid[`${r}|${c}`])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  return null;
}

/* --- Orgchart / red (2 dims: nodo, padre) --- */
export function renderOrg(host, pairs) {
  // Agrupa hijos por padre y pinta niveles simples.
  const children = {};
  const all = new Set();
  pairs.forEach(([node, parent]) => { all.add(node); (children[parent] = children[parent] || []).push(node); });
  const roots = [...all].filter((n) => !pairs.some(([c]) => c === n && pairs.find(([x, p]) => x === n && p))) ;
  const top = pairs.filter(([, p]) => !all.has(p) || p == null || p === "").map(([n]) => n);
  const seedRoots = top.length ? [...new Set(top)] : [...new Set(pairs.map(([, p]) => p))].slice(0, 1);
  const node = (n, depth) => `<div class="ho-org-node" style="margin-left:${depth * 18}px">${esc(n)}</div>${(children[n] || []).map((c) => node(c, depth + 1)).join("")}`;
  host.innerHTML = `<div class="ho-org">${seedRoots.map((r) => node(r, 0)).join("")}</div>`;
  return null;
}

/* --- Mapa (sin tiles: lista de ubicaciones con barra proporcional) --- */
export function renderMap(host, props, result) {
  const d = applySortLimit(result, props);
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals, 1);
  host.innerHTML = `<div class="ho-map"><div class="ho-map-note">🗺 Mapa (vista de lista; los tiles geográficos llegan después)</div>
    ${d.labels.map((l, i) => `<div class="ho-map-row"><span>${esc(l)}</span><span class="ho-map-bar" style="width:${(vals[i] / max) * 100}%"></span><em>${fmt(vals[i])}</em></div>`).join("")}</div>`;
  return null;
}

/* --- Nube de palabras --- */
export function renderWordcloud(host, result) {
  const d = applySortLimit(result, { sort: { by: "measure", dir: "desc" }, look: {} });
  const vals = d.series[0].values.map((v) => Number(v) || 0);
  const max = Math.max(...vals, 1);
  host.innerHTML = `<div class="ho-cloud">${d.labels.map((l, i) => `
    <span class="ho-cloud-word" style="font-size:${12 + (vals[i] / max) * 30}px; color:${_c(i)}" title="${esc(l)}: ${fmt(vals[i])}">${esc(l)}</span>`).join(" ")}</div>`;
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
