/* Objetos interactivos del cuadro de mando: Botón, Entrada variable, Deslizador, Selector de fechas, Animador,
   Información en lenguaje natural, Imagen, Vídeo, Menú de navegación, Línea y Texto.
   Cada objeto guarda su configuración en props.dash. app-hoja.js le pasa un adaptador `h` con el estado de la hoja
   (selecciones, hojas, variables, consultas) para que este módulo no dependa de sus internos. */

import { esc } from "./hoja-render.js";
import { subst, getVar, varNames } from "./hoja-vars.js";

export const DASH_TYPES = new Set(["button", "variableinput", "slider", "datepicker", "animator", "nlinsights", "image", "video", "navmenu", "hline", "text"]);
const VAR_AWARE = new Set(["button", "variableinput", "slider", "text"]);

const nf = (v) => (Number.isFinite(Number(v)) ? Number(v).toLocaleString("es-CO", { maximumFractionDigits: 2 }) : String(v ?? "–"));

/* ---------------- Utilidades de valores ---------------- */
function toIso(s) {
  s = String(s ?? "").trim();
  let m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  m = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/.exec(s);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}
/** Ordena los valores de un campo si son numéricos o fechas; devuelve null si no se pueden ordenar. */
function sortedValues(values) {
  const vs = values.map(String).filter((v) => v !== "");
  if (!vs.length) return null;
  if (vs.every((v) => Number.isFinite(Number(v)))) return { kind: "num", list: [...new Set(vs)].sort((a, b) => Number(a) - Number(b)), key: (v) => Number(v) };
  if (vs.every((v) => toIso(v))) return { kind: "date", list: [...new Set(vs)].sort((a, b) => toIso(a).localeCompare(toIso(b))), key: (v) => toIso(v) };
  // Secuencia con prefijo común (M1, M2… o T1, T2…): se ordena por el número final.
  const ms = vs.map((v) => /^(\D+)(\d+)$/.exec(v));
  if (ms.every(Boolean) && new Set(ms.map((m) => m[1])).size === 1) return { kind: "seq", list: [...new Set(vs)].sort((a, b) => Number(/(\d+)$/.exec(a)[1]) - Number(/(\d+)$/.exec(b)[1])), key: (v) => Number(/(\d+)$/.exec(v)[1]) };
  return null;
}
const fieldInfo = (h, f) => h.fields().find((x) => x.field === f);
const fieldLabel = (h, f) => fieldInfo(h, f)?.display || f;
const withoutField = (sel, field) => { const n = { ...sel }; delete n[field]; return n; };
const empty = (title, text) => `<div class="dx-empty"><strong>${esc(title)}</strong><span>${esc(text)}</span></div>`;
const errBox = (e) => `<div class="dx-empty err"><strong>No se pudo cargar</strong><span>${esc(e?.message || String(e))}</span></div>`;

/* ---------------- Animador: el estado vive fuera del DOM (cada selección vuelve a pintar los objetos) ---------------- */
const anims = new Map(); // objId -> {idx, playing, timer, values}
export function stopAnimations() {
  anims.forEach((a) => clearInterval(a.timer));
  anims.clear();
}

/* ======================================================================
   Render
   ====================================================================== */
export async function renderDash(body, o, def, p, h, { stale }) {
  const d = p.dash || {};
  const t = o.type;
  if (t === "button") return renderButton(body, o, p, d, h);
  if (t === "variableinput") return renderVarInput(body, o, d, h);
  if (t === "slider") return renderSlider(body, o, d, h, stale);
  if (t === "datepicker") return renderDatePicker(body, o, d, h, stale);
  if (t === "animator") return renderAnimator(body, o, d, h, stale);
  if (t === "nlinsights") return renderInsights(body, d, h, stale);
  if (t === "image") return renderImage(body, p, d, h);
  if (t === "video") return renderVideo(body, p, d);
  if (t === "navmenu") return renderNav(body, d, h);
  if (t === "hline") return renderLine(body, d);
}

/* ---------------- Botón ---------------- */
const ACTION_TYPES = [
  ["goSheet", "Ir a una hoja"], ["clearAll", "Borrar todas las selecciones"], ["clearField", "Borrar selecciones de un campo"],
  ["selectValues", "Seleccionar valores en un campo"], ["selectAll", "Seleccionar todos los valores de un campo"],
  ["setVar", "Fijar el valor de una variable"], ["openUrl", "Abrir un sitio web"], ["reload", "Recargar los datos"],
];
const ICONS = { "": "", arrow: "→", reload: "↻", clear: "✕", check: "✓", play: "▶", star: "★", home: "⌂", plus: "＋" };
const SIZES = { s: "12px;padding:5px 12px", m: "14px;padding:8px 18px", l: "17px;padding:12px 26px" };

function renderButton(body, o, p, d, h) {
  const actions = d.actions || [];
  const label = subst(d.label || p.title || "Botón");
  const ico = ICONS[d.icon || ""] || "";
  body.innerHTML = `<div class="dx-btnwrap"><button type="button" class="dx-btn" ${!h.edit() && !actions.length ? "disabled" : ""}>${ico ? `<span class="dx-btn-ico">${ico}</span>` : ""}<span>${esc(label)}</span></button>
</div>`;
  const b = body.querySelector("button");
  if (h.edit()) b.title = actions.length ? `${actions.length} acción(es) · en modo diseño no se ejecutan` : "Sin acciones: añádelas en Propiedades";
  b.style.cssText += `;font-size:${SIZES[d.size || "m"]}`;
  if (d.bg) b.style.setProperty("background", d.bg, "important");
  if (d.color) b.style.setProperty("color", d.color, "important");
  if (!h.edit() && !actions.length) b.title = "Este botón no tiene acciones configuradas";
  b.addEventListener("click", async (e) => {
    if (h.edit()) { e.preventDefault(); return; }
    b.disabled = true;
    try { await runActions(actions, h); } catch (err) { h.toast(err.message || String(err), true); }
    b.disabled = false;
  });
}

export async function runActions(actions, h) {
  for (const a of actions) {
    const sel = h.selections();
    switch (a.type) {
      case "goSheet": {
        const sheets = h.sheets();
        const i = sheets.findIndex((s) => s.id === h.sheetId());
        const target = a.mode === "first" ? sheets[0] : a.mode === "next" ? sheets[i + 1] : a.mode === "prev" ? sheets[i - 1]
          : sheets.find((s) => s.id === a.sheetId);
        if (!target) throw new Error(a.mode === "id" ? "La hoja de destino ya no existe." : a.mode === "next" ? "No hay hoja siguiente." : a.mode === "prev" ? "No hay hoja anterior." : "No hay hojas.");
        h.openSheet(target.id);
        return; // cambiar de hoja corta la cadena (el botón deja de existir)
      }
      case "clearAll": h.setSelections({}); break;
      case "clearField": if (a.field) h.setSelections(withoutField(sel, a.field)); break;
      case "selectValues": {
        if (!a.field) throw new Error("Falta elegir el campo de la acción «Seleccionar valores».");
        const vals = subst(a.values || "").split(";").map((s) => s.trim()).filter(Boolean);
        if (!vals.length) throw new Error("Falta escribir los valores a seleccionar (separados por «;»).");
        const next = a.add ? [...new Set([...(sel[a.field] || []), ...vals])] : vals;
        h.setSelections({ ...sel, [a.field]: next });
        break;
      }
      case "selectAll": {
        if (!a.field) throw new Error("Falta elegir el campo de la acción «Seleccionar todos».");
        const r = await h.fieldValues(a.field, withoutField(sel, a.field));
        h.setSelections({ ...sel, [a.field]: r.map((x) => String(x.value)) });
        break;
      }
      case "setVar": if (!a.name) throw new Error("Falta elegir la variable."); h.setVar(a.name, subst(a.value ?? "")); break;
      case "openUrl": {
        const u = String(a.url || "").trim();
        if (!/^https?:\/\//i.test(u)) throw new Error("La dirección debe empezar por http:// o https://");
        window.open(u, a.newTab === false ? "_self" : "_blank", "noopener");
        break;
      }
      case "reload": await h.reload(); break;
      default: break;
    }
  }
}

/* ---------------- Entrada variable ---------------- */
function renderVarInput(body, o, d, h) {
  const name = d.variable;
  if (!name) { body.innerHTML = empty("Entrada variable", h.edit() ? "Elige la variable en Propiedades." : "Este objeto no tiene variable asignada."); return; }
  const cur = getVar(name);
  const mode = d.mode || "text";
  const opts = String(d.options || "").split(";").map((s) => s.trim()).filter(Boolean);
  const head = `<label class="dx-lbl">${esc(d.label || name)}</label>`;
  const dis = h.edit() ? "disabled" : "";
  if (mode === "select") {
    if (!opts.length) { body.innerHTML = empty("Sin opciones", "Escribe las opciones (separadas por «;») en Propiedades."); return; }
    body.innerHTML = `<div class="dx-col">${head}<select class="dx-input" ${dis}>${!opts.includes(cur) ? `<option value="" selected>Elige…</option>` : ""}${opts.map((x) => `<option ${x === cur ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></div>`;
    body.querySelector("select").addEventListener("change", (e) => h.setVar(name, e.target.value));
  } else if (mode === "buttons") {
    if (!opts.length) { body.innerHTML = empty("Sin opciones", "Escribe las opciones (separadas por «;») en Propiedades."); return; }
    body.innerHTML = `<div class="dx-col">${head}<div class="dx-seg">${opts.map((x) => `<button type="button" class="${x === cur ? "on" : ""}" data-v="${esc(x)}" ${dis}>${esc(x)}</button>`).join("")}</div></div>`;
    body.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => h.setVar(name, b.dataset.v)));
  } else if (mode === "slider") {
    const min = Number.isFinite(Number(d.min)) ? Number(d.min) : 0, max = Number.isFinite(Number(d.max)) && Number(d.max) > min ? Number(d.max) : min + 100;
    const step = Number(d.step) > 0 ? Number(d.step) : 1;
    const val = Math.min(max, Math.max(min, Number.isFinite(Number(cur)) && cur !== "" ? Number(cur) : min));
    body.innerHTML = `<div class="dx-col">${head}<div class="dx-row"><input type="range" class="dx-range" min="${min}" max="${max}" step="${step}" value="${val}" ${dis}/><b class="dx-val">${nf(val)}</b></div></div>`;
    const r = body.querySelector("input"), v = body.querySelector(".dx-val");
    r.addEventListener("input", () => { v.textContent = nf(r.value); });
    r.addEventListener("change", () => h.setVar(name, r.value));
  } else {
    body.innerHTML = `<div class="dx-col">${head}<input class="dx-input" value="${esc(cur)}" placeholder="Escribe un valor y pulsa Enter" ${dis}/></div>`;
    const i = body.querySelector("input");
    i.addEventListener("change", () => h.setVar(name, i.value));
  }
}

/* ---------------- Deslizador ---------------- */
async function renderSlider(body, o, d, h, stale) {
  if ((d.source || "field") === "variable") {
    const name = d.variable;
    if (!name) { body.innerHTML = empty("Deslizador", h.edit() ? "Elige la variable en Propiedades." : "Este deslizador no tiene variable."); return; }
    return renderVarInput(body, o, { variable: name, mode: "slider", min: d.min, max: d.max, step: d.step, label: d.label }, h);
  }
  if (!d.field) { body.innerHTML = empty("Deslizador", h.edit() ? "Elige un campo numérico o de fecha en Propiedades." : "Este deslizador no tiene campo."); return; }
  body.innerHTML = `<div class="ho-obj-loading">Cargando valores…</div>`;
  let vals;
  try { vals = await h.fieldValues(d.field, withoutField(h.selections(), d.field)); } catch (e) { if (!stale()) body.innerHTML = errBox(e); return; }
  if (stale()) return;
  const sv = sortedValues(vals.map((v) => v.value));
  if (!sv) { body.innerHTML = empty("Campo no válido", `«${fieldLabel(h, d.field)}» no es numérico ni de fecha: elige otro campo.`); return; }
  const list = sv.list, n = list.length, last = n - 1;
  if (n < 2) { body.innerHTML = empty("Pocos valores", "El campo necesita al menos dos valores distintos."); return; }
  const range = d.range !== false;
  const chosen = (h.selections()[d.field] || []).filter((x) => list.includes(String(x)));
  let lo = 0, hi = last;
  if (chosen.length) { const idx = chosen.map((x) => list.indexOf(String(x))); lo = Math.min(...idx); hi = Math.max(...idx); }
  const dis = h.edit() ? "disabled" : "";
  const head = `<label class="dx-lbl">${esc(d.label || fieldLabel(h, d.field))}</label>`;
  body.innerHTML = range
    ? `<div class="dx-col">${head}<div class="dx-row2">
        <div><small>Desde: <b data-lo>${esc(list[lo])}</b></small><input type="range" class="dx-range" min="0" max="${last}" value="${lo}" data-r="lo" ${dis}/></div>
        <div><small>Hasta: <b data-hi>${esc(list[hi])}</b></small><input type="range" class="dx-range" min="0" max="${last}" value="${hi}" data-r="hi" ${dis}/></div></div></div>`
    : `<div class="dx-col">${head}<div class="dx-row"><input type="range" class="dx-range" min="0" max="${last}" value="${lo}" data-r="lo" ${dis}/><b class="dx-val" data-lo>${esc(list[lo])}</b></div></div>`;
  const rl = body.querySelector("[data-r=lo]"), rh = body.querySelector("[data-r=hi]");
  const paint = () => {
    body.querySelector("[data-lo]").textContent = list[Number(rl.value)];
    if (rh) body.querySelector("[data-hi]").textContent = list[Number(rh.value)];
  };
  rl.addEventListener("input", () => { if (rh && Number(rl.value) > Number(rh.value)) rh.value = rl.value; paint(); });
  rh?.addEventListener("input", () => { if (Number(rh.value) < Number(rl.value)) rl.value = rh.value; paint(); });
  const apply = () => {
    const a = Number(rl.value), b = rh ? Number(rh.value) : a;
    const picked = list.slice(a, b + 1);
    // Rango completo = sin filtro, para no marcar miles de valores.
    h.setSelections(picked.length === n ? withoutField(h.selections(), d.field) : { ...h.selections(), [d.field]: picked });
  };
  rl.addEventListener("change", apply);
  rh?.addEventListener("change", apply);
}

/* ---------------- Selector de fechas ---------------- */
async function renderDatePicker(body, o, d, h, stale) {
  if (!d.field) { body.innerHTML = empty("Selector de fechas", h.edit() ? "Elige un campo de fecha en Propiedades." : "Este selector no tiene campo."); return; }
  body.innerHTML = `<div class="ho-obj-loading">Cargando fechas…</div>`;
  let vals;
  try { vals = await h.fieldValues(d.field, withoutField(h.selections(), d.field)); } catch (e) { if (!stale()) body.innerHTML = errBox(e); return; }
  if (stale()) return;
  const byIso = new Map();
  vals.forEach((v) => { const iso = toIso(v.value); if (iso) { if (!byIso.has(iso)) byIso.set(iso, []); byIso.get(iso).push(String(v.value)); } });
  if (!byIso.size) { body.innerHTML = empty("Sin fechas válidas", `«${fieldLabel(h, d.field)}» no contiene fechas (formato AAAA-MM-DD o DD/MM/AAAA).`); return; }
  const isos = [...byIso.keys()].sort();
  const min = isos[0], max = isos[isos.length - 1];
  const chosen = (h.selections()[d.field] || []).map(toIso).filter(Boolean).sort();
  const from = chosen[0] || "", to = chosen[chosen.length - 1] || "";
  const single = d.mode === "single";
  const dis = h.edit() ? "disabled" : "";
  body.innerHTML = `<div class="dx-col"><label class="dx-lbl">${esc(d.label || fieldLabel(h, d.field))}</label><div class="dx-row2">
      <div>${single ? "" : "<small>Desde</small>"}<input type="date" class="dx-input" data-f min="${min}" max="${max}" value="${esc(from)}" ${dis}/></div>
      ${single ? "" : `<div><small>Hasta</small><input type="date" class="dx-input" data-t min="${min}" max="${max}" value="${esc(to)}" ${dis}/></div>`}
      <button type="button" class="dx-clear" title="Quitar el filtro de fechas" ${chosen.length && !h.edit() ? "" : "disabled"}>✕</button></div></div>`;
  const fi = body.querySelector("[data-f]"), ti = body.querySelector("[data-t]");
  const apply = () => {
    const a = fi.value || min, b = single ? a : (ti.value || max);
    const lo = a <= b ? a : b, hi = a <= b ? b : a;
    const picked = isos.filter((x) => x >= lo && x <= hi).flatMap((x) => byIso.get(x));
    if (!picked.length) { h.toast("No hay datos en ese rango de fechas.", true); return; }
    h.setSelections({ ...h.selections(), [d.field]: picked });
  };
  fi.addEventListener("change", apply);
  ti?.addEventListener("change", apply);
  body.querySelector(".dx-clear").addEventListener("click", () => h.setSelections(withoutField(h.selections(), d.field)));
}

/* ---------------- Animador ---------------- */
async function renderAnimator(body, o, d, h, stale) {
  if (!d.field) { body.innerHTML = empty("Animador", h.edit() ? "Elige el campo que se recorrerá en Propiedades." : "Este animador no tiene campo."); return; }
  let a = anims.get(o.id);
  if (!a) { a = { idx: -1, playing: false, timer: null, values: [] }; anims.set(o.id, a); }
  if (!a.values.length || !a.playing) {
    body.innerHTML = `<div class="ho-obj-loading">Cargando valores…</div>`;
    try {
      const r = await h.fieldValues(d.field, withoutField(h.selections(), d.field));
      const sv = sortedValues(r.map((v) => v.value));
      a.values = sv ? sv.list : [...new Set(r.map((v) => String(v.value)))];
    } catch (e) { if (!stale()) body.innerHTML = errBox(e); return; }
    if (stale()) return;
  }
  if (!a.values.length) { body.innerHTML = empty("Sin valores", `«${fieldLabel(h, d.field)}» no tiene valores.`); return; }
  const dis = h.edit() ? "disabled" : "";
  const cur = a.idx >= 0 ? a.values[a.idx] : null;
  body.innerHTML = `<div class="dx-col"><label class="dx-lbl">${esc(d.label || fieldLabel(h, d.field))}</label>
    <div class="dx-anim"><button type="button" data-a="prev" title="Anterior" ${dis}>⏮</button><button type="button" data-a="play" class="main" title="${a.playing ? "Pausa" : "Reproducir"}" ${dis}>${a.playing ? "⏸" : "▶"}</button><button type="button" data-a="next" title="Siguiente" ${dis}>⏭</button><button type="button" data-a="stop" title="Detener y quitar el filtro" ${dis}>⏹</button></div>
    <small class="dx-hint">${cur === null ? `${a.values.length} valores · pulsa ▶ para recorrerlos` : `Valor ${a.idx + 1} de ${a.values.length}: <b>${esc(cur)}</b>`}</small></div>`;
  const alive = () => h.alive(o.id) && !h.edit();
  const show = (i) => {
    a.idx = i;
    const v = a.values[i];
    const base = h.selections();
    const next = d.accumulate ? [...new Set([...(a.idx > 0 ? base[d.field] || [] : []), v])] : [v];
    h.setSelections({ ...base, [d.field]: next }, { record: false });
  };
  const stop = (clear) => {
    clearInterval(a.timer); a.timer = null; a.playing = false;
    if (clear) { a.idx = -1; h.setSelections(withoutField(h.selections(), d.field), { record: false }); } else h.repaint(o.id);
  };
  const tick = () => {
    if (!alive()) { clearInterval(a.timer); a.timer = null; a.playing = false; return; }
    let i = a.idx + 1;
    if (i >= a.values.length) { if (d.loop) i = 0; else { stop(false); return; } }
    show(i);
  };
  body.querySelector("[data-a=play]").addEventListener("click", () => {
    if (a.playing) { stop(false); return; }
    a.playing = true;
    a.timer = setInterval(tick, Math.max(300, Number(d.speed) || 1500));
    tick();
  });
  body.querySelector("[data-a=next]").addEventListener("click", () => show((a.idx + 1) % a.values.length));
  body.querySelector("[data-a=prev]").addEventListener("click", () => show(a.idx <= 0 ? a.values.length - 1 : a.idx - 1));
  body.querySelector("[data-a=stop]").addEventListener("click", () => stop(true));
}

/* ---------------- Información en lenguaje natural ---------------- */
async function renderInsights(body, d, h, stale) {
  if (!d.dim || !d.measure) { body.innerHTML = empty("Información en lenguaje natural", h.edit() ? "Elige la dimensión y la medida a resumir en Propiedades." : "Este objeto no está configurado."); return; }
  const di = fieldInfo(h, d.dim), mi = fieldInfo(h, d.measure);
  if (!di || !mi) { body.innerHTML = empty("Campo no disponible", "La dimensión o la medida elegidas ya no existen en los datos."); return; }
  body.innerHTML = `<div class="ho-obj-loading">Analizando…</div>`;
  const agg = d.agg || "sum";
  const mLabel = `${AGG[agg] || agg} de ${mi.display || mi.field}`;
  let res;
  try {
    res = await h.query({ dimension: { table: di.tables[0], field: d.dim }, measures: [{ table: mi.tables[0], field: d.measure, agg, label: mLabel }], chart_type: "bar", selections: h.selections() });
  } catch (e) { if (!stale()) body.innerHTML = errBox(e); return; }
  if (stale()) return;
  const labels = (res.labels || []).map(String);
  const values = ((res.series && res.series[0]?.values) || res.values || []).map((v) => Number(v));
  const rows = labels.map((l, i) => ({ l, v: values[i] })).filter((r) => Number.isFinite(r.v));
  if (!rows.length) { body.innerHTML = empty("Sin datos", "Con las selecciones actuales no hay valores que resumir."); return; }
  body.innerHTML = `<div class="dx-nl">${insightLines(rows, agg, mLabel, di.display || d.dim, h, d).map((t) => `<p>${t}</p>`).join("")}</div>`;
}
const AGG = { sum: "Suma", avg: "Promedio", count: "Recuento", min: "Mínimo", max: "Máximo" };

function insightLines(rows, agg, mLabel, dimName, h, d) {
  const b = (t) => `<b>${esc(t)}</b>`;
  const out = [];
  const total = rows.reduce((s, r) => s + r.v, 0);
  const additive = agg === "sum" || agg === "count";
  const among = rows.length === 1 ? `en ${esc(rows[0].l)}` : `entre ${rows.length} valores de ${esc(dimName)}`;
  out.push(additive ? `${b(mLabel)}: ${b(nf(total))} en total ${among}.`
    : `${b(mLabel)} promedia ${b(nf(total / rows.length))} ${among}.`);
  const max = rows.reduce((m, r) => (r.v > m.v ? r : m)), min = rows.reduce((m, r) => (r.v < m.v ? r : m));
  const share = (r) => (additive && total > 0 ? ` (${nf((r.v / total) * 100)} % del total)` : "");
  if (rows.length > 1) {
    out.push(`El valor más alto es ${b(max.l)} con ${b(nf(max.v))}${share(max)}.`);
    out.push(`El más bajo es ${b(min.l)} con ${b(nf(min.v))}${share(min)}.`);
    if (additive && total > 0 && rows.length >= 4) {
      const top = [...rows].sort((a, c) => c.v - a.v).slice(0, 3);
      out.push(`Los 3 mayores (${esc(top.map((r) => r.l).join(", "))}) concentran ${b(nf((top.reduce((s, r) => s + r.v, 0) / total) * 100) + " %")}.`);
    }
  }
  // Tendencia: solo si la dimensión se puede ordenar (números o fechas).
  const ord = sortedValues(rows.map((r) => r.l));
  if (ord && rows.length >= 3) {
    const sorted = [...rows].sort((a, c) => (ord.key(a.l) < ord.key(c.l) ? -1 : 1));
    const n = sorted.length, xs = sorted.map((_, i) => i), mx = (n - 1) / 2, my = sorted.reduce((s, r) => s + r.v, 0) / n;
    const slope = xs.reduce((s, x, i) => s + (x - mx) * (sorted[i].v - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    const first = sorted[0], last = sorted[n - 1];
    const pct = first.v !== 0 ? ((last.v - first.v) / Math.abs(first.v)) * 100 : null;
    const rel = my !== 0 ? Math.abs((slope * (n - 1)) / my) : 0;
    const dir = rel < 0.03 ? "estable" : slope > 0 ? "creciente" : "decreciente";
    out.push(`La tendencia es ${b(dir)}: de ${b(nf(first.v))} en ${esc(first.l)} a ${b(nf(last.v))} en ${esc(last.l)}${pct === null ? "" : ` (${pct >= 0 ? "+" : ""}${nf(pct)} %)`}.`);
  } else if (rows.length >= 3) out.push(`<span class="dx-muted">Sin tendencia: ${esc(dimName)} no es una dimensión ordenable (números o fechas).</span>`);
  if (h.hasSelections()) out.push(`<span class="dx-muted">Resumen calculado con las selecciones actuales.</span>`);
  return out;
}

/* ---------------- Imagen, vídeo, menú, línea ---------------- */
function renderImage(body, p, d, h) {
  const url = String(p.imageUrl || "").trim();
  if (!url) { body.innerHTML = empty("Imagen", h.edit() ? "Indica la dirección de la imagen en Propiedades." : "Esta imagen no tiene dirección."); return; }
  if (!/^(https?:\/\/|data:image\/|\/)/i.test(url)) { body.innerHTML = empty("Dirección no válida", "Usa una dirección http(s):// o una ruta que empiece por /."); return; }
  const pos = { center: "center", top: "top", bottom: "bottom", left: "left", right: "right" }[d.align || "center"] || "center";
  body.innerHTML = `<img class="ho-image" src="${esc(url)}" alt="${esc(d.alt || p.title || "imagen")}" style="object-fit:${["contain", "cover", "fill"].includes(d.fit) ? d.fit : "contain"};object-position:${pos}" />`;
  const img = body.querySelector("img");
  img.addEventListener("error", () => { body.innerHTML = empty("No se pudo cargar la imagen", "Revisa la dirección o el acceso al archivo."); });
  const link = String(d.link || "").trim();
  if (/^https?:\/\//i.test(link)) { img.style.cursor = "pointer"; img.addEventListener("click", () => { if (!h.edit()) window.open(link, "_blank", "noopener"); }); }
}

function embedUrl(url) {
  let m = /(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{6,})/.exec(url);
  if (m) return `https://www.youtube.com/embed/${m[1]}`;
  m = /vimeo\.com\/(\d+)/.exec(url);
  return m ? `https://player.vimeo.com/video/${m[1]}` : null;
}
function renderVideo(body, p, d) {
  const url = String(p.videoUrl || "").trim();
  if (!url) { body.innerHTML = empty("Reproductor de vídeo", "Indica la dirección del vídeo en Propiedades."); return; }
  if (!/^https?:\/\//i.test(url) && !url.startsWith("/")) { body.innerHTML = empty("Dirección no válida", "Usa una dirección http(s):// o una ruta que empiece por /."); return; }
  const emb = embedUrl(url);
  if (emb) {
    const q = [d.autoplay ? "autoplay=1&mute=1" : "", d.loop ? "loop=1" : ""].filter(Boolean).join("&");
    body.innerHTML = `<iframe class="ho-video" src="${esc(emb + (q ? "?" + q : ""))}" allow="autoplay; fullscreen; encrypted-media" allowfullscreen style="border:0"></iframe>`;
    return;
  }
  body.innerHTML = `<video class="ho-video" src="${esc(url)}" ${d.controls === false ? "" : "controls"} ${d.autoplay ? "autoplay muted" : ""} ${d.loop ? "loop" : ""} ${d.muted ? "muted" : ""} playsinline></video>`;
  body.querySelector("video").addEventListener("error", () => { body.innerHTML = empty("No se pudo reproducir el vídeo", "Revisa la dirección y que el formato (mp4, webm) sea compatible."); });
}

function renderNav(body, d, h) {
  const all = h.sheets();
  const items = d.sheetIds && d.sheetIds.length ? all.filter((s) => d.sheetIds.includes(s.id)) : all;
  if (!items.length) { body.innerHTML = empty("Menú de navegación", "No hay hojas para mostrar."); return; }
  body.innerHTML = `<div class="ho-navmenu dx-nav ${d.orientation === "v" ? "v" : ""} ${d.style === "tabs" ? "tabs" : ""}">${items.map((s) => `<button type="button" data-go="${esc(s.id)}" class="${s.id === h.sheetId() ? "active" : ""}">${esc(s.title)}</button>`).join("")}</div>`;
  body.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => { if (!h.edit()) h.openSheet(b.dataset.go); }));
}

function renderLine(body, d) {
  const w = Math.min(12, Math.max(1, Number(d.thickness) || 2));
  const st = ["solid", "dashed", "dotted"].includes(d.lineStyle) ? d.lineStyle : "solid";
  const c = d.color || "#94a3b8";
  const vertical = d.orientation === "v";
  body.innerHTML = `<div class="dx-line ${vertical ? "v" : ""}"><span style="${vertical ? "border-left" : "border-top"}:${w}px ${st} ${esc(c)}"></span></div>`;
}

/* ======================================================================
   Panel de propiedades («Configuración»)
   ====================================================================== */
const F = {
  text: (label, key, val, ph = "", extra = "") => `<div class="ho-p-field"><label class="ho-p-label">${esc(label)}</label><input data-d="${key}" value="${esc(val ?? "")}" placeholder="${esc(ph)}" ${extra}/></div>`,
  area: (label, key, val, ph = "") => `<div class="ho-p-field"><label class="ho-p-label">${esc(label)}</label><textarea data-d="${key}" rows="2" placeholder="${esc(ph)}">${esc(val ?? "")}</textarea></div>`,
  num: (label, key, val, ph = "") => `<div class="ho-p-field"><label class="ho-p-label">${esc(label)}</label><input type="number" data-d="${key}" data-t="n" value="${esc(val ?? "")}" placeholder="${esc(ph)}"/></div>`,
  sel: (label, key, val, opts, rep = false) => `<div class="ho-p-field"><label class="ho-p-label">${esc(label)}</label><select data-d="${key}" ${rep ? "data-repane" : ""}>${opts.map(([v, l]) => `<option value="${esc(v)}" ${String(val ?? "") === String(v) ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`,
  chk: (label, key, val, rep = false) => `<label class="ho-check"><input type="checkbox" data-d="${key}" data-t="b" ${rep ? "data-repane" : ""} ${val ? "checked" : ""}/> ${esc(label)}</label>`,
  color: (label, key, val, def) => `<div class="ho-p-field"><label class="ho-p-label">${esc(label)}</label><div class="ho-st-color"><input type="color" data-d="${key}" value="${esc(val || def)}"/>${val ? `<button class="ho-mini" data-reset="${key}" title="Volver al color automático">↺</button>` : ""}</div></div>`,
};
const fieldOpts = (h, kind) => {
  const all = h.fields();
  const list = kind === "numeric" ? all.filter((f) => !/^(text|string|categorical)$/i.test(String(f.type || ""))) : all;
  return [["", "— Elige un campo —"], ...list.map((f) => [f.field, f.display || f.field])];
};
const varOpts = () => [["", "— Elige una variable —"], ...varNames().map((n) => [n, n])];

export function dashPanel(o, def, h) {
  const d = o.props.dash || {};
  const t = o.type;
  let html = "";
  if (t === "button") {
    html += F.text("Etiqueta", "label", d.label, "Botón") + F.sel("Tamaño", "size", d.size || "m", [["s", "Pequeño"], ["m", "Mediano"], ["l", "Grande"]])
      + F.sel("Icono", "icon", d.icon || "", [["", "Sin icono"], ["arrow", "→ Flecha"], ["reload", "↻ Recargar"], ["clear", "✕ Borrar"], ["check", "✓ Aplicar"], ["play", "▶ Reproducir"], ["star", "★ Estrella"], ["home", "⌂ Inicio"], ["plus", "＋ Añadir"]])
      + F.color("Color de fondo", "bg", d.bg, "#1f5fbf") + F.color("Color del texto", "color", d.color, "#ffffff")
      + `<div class="ho-role-block"><div class="ho-role-title">Acciones</div>${(d.actions || []).map((a, i) => actionRow(a, i, h)).join("")}
         <button class="ho-add-btn" data-act-add>Añadir acción</button>
         <p class="ho-p-hint">Se ejecutan en orden al pulsar el botón (en modo diseño no se ejecutan).</p></div>`;
  } else if (t === "variableinput") {
    html += F.sel("Variable", "variable", d.variable || "", varOpts()) + F.text("Etiqueta", "label", d.label)
      + F.sel("Mostrar como", "mode", d.mode || "text", [["text", "Cuadro de texto"], ["select", "Desplegable"], ["buttons", "Botones"], ["slider", "Deslizador"]], true);
    if (["select", "buttons"].includes(d.mode)) html += F.text("Opciones (separadas por «;»)", "options", d.options, "Norte;Sur;Este");
    if (d.mode === "slider") html += F.num("Mínimo", "min", d.min, "0") + F.num("Máximo", "max", d.max, "100") + F.num("Paso", "step", d.step, "1");
  } else if (t === "slider") {
    html += F.sel("Fuente", "source", d.source || "field", [["field", "Campo (numérico o de fecha)"], ["variable", "Variable"]], true);
    if ((d.source || "field") === "variable") {
      html += F.sel("Variable", "variable", d.variable || "", varOpts()) + F.num("Mínimo", "min", d.min, "0") + F.num("Máximo", "max", d.max, "100") + F.num("Paso", "step", d.step, "1");
    } else {
      html += F.sel("Campo", "field", d.field || "", fieldOpts(h)) + F.sel("Selección", "range", d.range === false ? "0" : "1", [["1", "Rango (desde / hasta)"], ["0", "Valor único"]]);
    }
    html += F.text("Etiqueta", "label", d.label);
  } else if (t === "datepicker") {
    html += F.sel("Campo de fecha", "field", d.field || "", fieldOpts(h)) + F.sel("Selección", "mode", d.mode || "range", [["range", "Rango de fechas"], ["single", "Fecha única"]]) + F.text("Etiqueta", "label", d.label);
  } else if (t === "animator") {
    html += F.sel("Campo a recorrer", "field", d.field || "", fieldOpts(h)) + F.sel("Velocidad", "speed", String(d.speed || 1500), [["3000", "Lenta (3 s)"], ["1500", "Normal (1,5 s)"], ["700", "Rápida (0,7 s)"], ["400", "Muy rápida (0,4 s)"]])
      + F.chk("Repetir en bucle", "loop", d.loop) + F.chk("Acumular valores (en vez de uno a uno)", "accumulate", d.accumulate) + F.text("Etiqueta", "label", d.label);
  } else if (t === "nlinsights") {
    html += F.sel("Dimensión", "dim", d.dim || "", fieldOpts(h)) + F.sel("Medida (campo)", "measure", d.measure || "", fieldOpts(h, "numeric"))
      + F.sel("Agregación", "agg", d.agg || "sum", Object.entries(AGG)) + `<p class="ho-p-hint">Resume en palabras el total, el máximo, el mínimo y la tendencia, con las selecciones actuales. No usa IA externa.</p>`;
  } else if (t === "image") {
    html += F.text("Dirección de la imagen (URL)", "@imageUrl", o.props.imageUrl, "https://…/logo.png") + F.sel("Ajuste", "fit", d.fit || "contain", [["contain", "Contener (se ve completa)"], ["cover", "Cubrir (recorta)"], ["fill", "Estirar"]])
      + F.sel("Alineación", "align", d.align || "center", [["center", "Centro"], ["top", "Arriba"], ["bottom", "Abajo"], ["left", "Izquierda"], ["right", "Derecha"]])
      + F.text("Texto alternativo", "alt", d.alt) + F.text("Al hacer clic abrir (URL)", "link", d.link, "https://…");
  } else if (t === "video") {
    html += F.text("Dirección del vídeo (URL)", "@videoUrl", o.props.videoUrl, "https://…/video.mp4 o enlace de YouTube / Vimeo")
      + F.chk("Mostrar controles", "controls", d.controls !== false) + F.chk("Reproducir automáticamente (sin sonido)", "autoplay", d.autoplay) + F.chk("Repetir", "loop", d.loop);
  } else if (t === "navmenu") {
    const sel = d.sheetIds || [];
    html += F.sel("Orientación", "orientation", d.orientation || "h", [["h", "Horizontal"], ["v", "Vertical"]]) + F.sel("Estilo", "style", d.style || "buttons", [["buttons", "Botones"], ["tabs", "Pestañas"]])
      + `<div class="ho-role-block"><div class="ho-role-title">Hojas incluidas</div>${h.sheets().map((s) => `<label class="ho-check"><input type="checkbox" data-nav-sheet="${esc(s.id)}" ${!sel.length || sel.includes(s.id) ? "checked" : ""}/> ${esc(s.title)}</label>`).join("")}
         <p class="ho-p-hint">Sin ninguna marcada se muestran todas.</p></div>`;
  } else if (t === "hline") {
    html += F.sel("Orientación", "orientation", d.orientation || "h", [["h", "Horizontal"], ["v", "Vertical"]]) + F.num("Grosor (1 a 12 px)", "thickness", d.thickness, "2")
      + F.sel("Estilo", "lineStyle", d.lineStyle || "solid", [["solid", "Continua"], ["dashed", "Rayas"], ["dotted", "Puntos"]]) + F.color("Color", "color", d.color, "#94a3b8");
  } else if (t === "text") {
    html += F.num("Tamaño de letra (px)", "fontSize", d.fontSize, "Automático") + F.chk("Negrita", "bold", d.bold) + F.chk("Cursiva", "italic", d.italic) + F.color("Color del texto", "color", d.color, "#0f172a")
      + `<p class="ho-p-hint">El texto se edita en Aspecto › General. Escribe <code>$(variable)</code> para mostrar el valor de una variable.</p>`;
  }
  if (VAR_AWARE.has(t)) html += varBlock(h);
  return html;
}

function actionRow(a, i, h) {
  const row = (k, label, val, ph) => `<div class="ho-p-field"><label class="ho-p-label">${label}</label><input data-ak="${k}" value="${esc(val ?? "")}" placeholder="${esc(ph || "")}"/></div>`;
  const fsel = (k, label, val) => `<div class="ho-p-field"><label class="ho-p-label">${label}</label><select data-ak="${k}">${fieldOpts(h).map(([v, l]) => `<option value="${esc(v)}" ${val === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>`;
  let ps = "";
  if (a.type === "goSheet") ps = `<div class="ho-p-field"><label class="ho-p-label">Destino</label><select data-ak="mode" data-repane>${[["first", "Primera hoja"], ["next", "Hoja siguiente"], ["prev", "Hoja anterior"], ["id", "Una hoja concreta"]].map(([v, l]) => `<option value="${v}" ${(a.mode || "first") === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>`
    + (a.mode === "id" ? `<div class="ho-p-field"><label class="ho-p-label">Hoja</label><select data-ak="sheetId"><option value="">— Elige una hoja —</option>${h.sheets().map((s) => `<option value="${esc(s.id)}" ${a.sheetId === s.id ? "selected" : ""}>${esc(s.title)}</option>`).join("")}</select></div>` : "");
  else if (a.type === "clearField" || a.type === "selectAll") ps = fsel("field", "Campo", a.field || "");
  else if (a.type === "selectValues") ps = fsel("field", "Campo", a.field || "") + row("values", "Valores (separados por «;»)", a.values, "Norte;Sur")
    + `<label class="ho-check"><input type="checkbox" data-ak="add" data-t="b" ${a.add ? "checked" : ""}/> Añadir a la selección actual</label>`;
  else if (a.type === "setVar") ps = `<div class="ho-p-field"><label class="ho-p-label">Variable</label><select data-ak="name">${varOpts().map(([v, l]) => `<option value="${esc(v)}" ${a.name === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></div>` + row("value", "Valor", a.value, "p. ej. 10 o $(otra)");
  else if (a.type === "openUrl") ps = row("url", "Dirección (http/https)", a.url, "https://…") + `<label class="ho-check"><input type="checkbox" data-ak="newTab" data-t="b" ${a.newTab !== false ? "checked" : ""}/> Abrir en una pestaña nueva</label>`;
  return `<div class="dx-act" data-ai="${i}"><div class="dx-act-head"><span>${i + 1}.</span>
    <select data-ak="type" data-repane>${ACTION_TYPES.map(([v, l]) => `<option value="${v}" ${a.type === v ? "selected" : ""}>${l}</option>`).join("")}</select>
    <button class="ho-mini" data-act-up title="Subir">↑</button><button class="ho-mini" data-act-down title="Bajar">↓</button><button class="ho-mini" data-act-del title="Quitar">✕</button></div>${ps}</div>`;
}

function varBlock(h) {
  const vars = h.varList();
  return `<div class="ho-role-block"><div class="ho-role-title">Variables de la app</div>
    ${vars.length ? vars.map((v) => `<div class="dx-var"><code>${esc(v.name)}</code><input data-var-val="${esc(v.id)}" data-var-name="${esc(v.name)}" value="${esc(v.value)}" title="Valor inicial"/><button class="ho-mini" data-var-del="${esc(v.id)}" data-var-name="${esc(v.name)}" title="Eliminar variable">✕</button></div>`).join("") : `<p class="ho-p-hint">Aún no hay variables.</p>`}
    <div class="dx-var new"><input data-var-new-name placeholder="nombre" maxlength="40"/><input data-var-new-val placeholder="valor inicial"/><button class="ho-add-btn" data-var-add>Crear</button></div>
    <p class="ho-p-hint">El valor se usa como valor inicial. Los cambios hechos al usar la hoja valen solo para esa sesión. Úsalas con <code>$(nombre)</code> en textos y fórmulas de medidas.</p></div>`;
}

/** Conecta los controles del panel. `h.update(o, fn)` aplica el cambio con historial/guardado; `h.rerenderPane()` repinta el panel. */
export function wireDashPanel(pane, o, def, h) {
  const upd = (fn, rerender = true) => h.update(o, (p) => { fn(p); }, rerender);
  const read = (el) => (el.dataset.t === "b" ? el.checked : el.dataset.t === "n" ? (el.value === "" ? "" : Number(el.value)) : el.value);

  pane.querySelectorAll("[data-d]").forEach((el) => el.addEventListener("change", () => {
    const key = el.dataset.d, v = read(el);
    upd((p) => {
      if (key.startsWith("@")) p[key.slice(1)] = String(v).trim();
      else {
        p.dash = p.dash || {};
        const keep = key === "controls" || key === "range"; // estos dos valen true por defecto: se guarda también el false
        if (key === "range") p.dash.range = v === "1";
        else if (v === "" || (v === false && !keep)) delete p.dash[key];
        else p.dash[key] = v;
      }
    });
    if (el.hasAttribute("data-repane")) h.rerenderPane();
  }));
  pane.querySelectorAll("[data-reset]").forEach((b) => b.addEventListener("click", () => { upd((p) => { delete (p.dash || {})[b.dataset.reset]; }); h.rerenderPane(); }));
  pane.querySelectorAll("[data-nav-sheet]").forEach((c) => c.addEventListener("change", () => {
    const ids = [...pane.querySelectorAll("[data-nav-sheet]")].filter((x) => x.checked).map((x) => x.dataset.navSheet);
    upd((p) => { p.dash = p.dash || {}; p.dash.sheetIds = ids.length === h.sheets().length ? [] : ids; });
  }));

  // Acciones del botón
  const acts = (p) => { p.dash = p.dash || {}; return (p.dash.actions = p.dash.actions || []); };
  pane.querySelector("[data-act-add]")?.addEventListener("click", () => { upd((p) => acts(p).push({ type: "clearAll" })); h.rerenderPane(); });
  pane.querySelectorAll(".dx-act").forEach((row) => {
    const i = Number(row.dataset.ai);
    row.querySelectorAll("[data-ak]").forEach((el) => el.addEventListener("change", () => {
      const k = el.dataset.ak, v = read(el);
      upd((p) => { const a = acts(p)[i]; if (k === "type") { acts(p)[i] = { type: v }; } else a[k] = v; });
      if (el.hasAttribute("data-repane")) h.rerenderPane();
    }));
    row.querySelector("[data-act-del]").addEventListener("click", () => { upd((p) => acts(p).splice(i, 1)); h.rerenderPane(); });
    row.querySelector("[data-act-up]").addEventListener("click", () => { upd((p) => { const l = acts(p); if (i > 0) [l[i - 1], l[i]] = [l[i], l[i - 1]]; }); h.rerenderPane(); });
    row.querySelector("[data-act-down]").addEventListener("click", () => { upd((p) => { const l = acts(p); if (i < l.length - 1) [l[i + 1], l[i]] = [l[i], l[i + 1]]; }); h.rerenderPane(); });
  });

  // Variables
  pane.querySelectorAll("[data-var-val]").forEach((el) => el.addEventListener("change", async () => {
    try { await h.varSave(el.dataset.varVal, el.dataset.varName, el.value); } catch (e) { h.toast(e.message, true); }
  }));
  pane.querySelectorAll("[data-var-del]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm(`¿Eliminar la variable «${b.dataset.varName}»? Los objetos que la usan quedarán sin valor.`)) return;
    try { await h.varRemove(b.dataset.varDel, b.dataset.varName); h.rerenderPane(); } catch (e) { h.toast(e.message, true); }
  }));
  pane.querySelector("[data-var-add]")?.addEventListener("click", async () => {
    const name = pane.querySelector("[data-var-new-name]").value.trim();
    const val = pane.querySelector("[data-var-new-val]").value;
    try { await h.varCreate(name, val); h.rerenderPane(); } catch (e) { h.toast(e.message, true); }
  });
}

