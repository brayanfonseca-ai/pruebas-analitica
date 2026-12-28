// app-modelo.js — «Modelado de datos»: lienzo entidad-relación al estilo de la vista de modelo de Power BI sobre el
// motor asociativo de Qlik. Una tarjeta por tabla (campos con tipo y % de unicidad; la llave marca la clave candidata),
// tarjetas arrastrables con la posición guardada, zoom y encuadre. Arrastrar un campo sobre el campo de otra tabla crea
// la relación (aunque se llamen distinto); las líneas llevan la cardinalidad en los extremos. El panel lateral muestra
// las claves sintéticas y los bucles con sus soluciones (clave compuesta, tabla de enlace, desvincular), las relaciones
// sugeridas y las asociaciones automáticas quitadas. Todo se guarda en GET/PUT /data-model y lo usa el motor.

import {
  getDataModel, retireStaleTables, previewRelation, createRelation, updateRelation, deleteRelation,
  createCompositeKey, createLinkTable, deleteLinkTable, saveModelLayout, getRelationSuggestions, saveModelSettings,
} from "./api.js";
import { svg } from "./hub-nav.js";
import { esc, toast, modal, confirmBox } from "./ui-kit.js";

const CARD_W = 250;   // ancho de la tarjeta
const HEAD_H = 54;    // alto de la cabecera (incluye su borde inferior)
const ROW_H = 26;     // alto de cada campo
const MAX_ROWS = 10;  // campos visibles sin desplazar
const GAP_X = 120, GAP_Y = 46, PAD = 40;

const TYPE_BADGE = { number: "123", date: "Fecha", datetime: "Fecha", boolean: "Sí/No", text: "Abc" };
const ORIGIN_LABEL = {
  auto: "Automática (mismo nombre)",
  manual: "Relación",
  composite: "Clave compuesta",
  link: "Tabla de enlace",
};

const pct = (v) => `${Number(v ?? 0).toLocaleString("es-CO", { maximumFractionDigits: 1 })} %`;
const num = (v) => Number(v ?? 0).toLocaleString("es-CO");
const cardH = (t) => HEAD_H + Math.max(1, Math.min((t.fields || []).length, MAX_ROWS)) * ROW_H + 10;
const relLabel = (r) => `${r.from_table}.${(r.from_fields || []).join(" + ")} → ${r.to_table}.${(r.to_fields || []).join(" + ")}`;
const cardEnds = (card) => String(card || "*:*").split(":");

export async function render(mount, ctx) {
  const appId = ctx.appId;
  const canEdit = ctx.can("data:import") && !ctx.readOnly;
  const st = { model: null, pos: new Map(), zoom: 1, pan: { x: 0, y: 0 }, sel: null, fitted: false, sug: null, checks: new Map() };
  const offs = [];
  const on = (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); offs.push(() => el.removeEventListener(ev, fn, opt)); };
  const dis = canEdit ? "" : "disabled";

  mount.innerHTML = `
    <div class="q-subtoolbar mdl-toolbar">
      <span class="q-sub-title">Modelado de datos</span>
      <p class="mdl-sub" id="mdlSub"></p>
      <div class="mdl-actions">
        <label class="mdl-auto" title="Como en Qlik: dos tablas con un campo del mismo nombre se asocian solas por él"><input type="checkbox" id="mdlAuto" ${dis}/> Asociar por nombre de campo</label>
        <button type="button" class="q-btn primary" id="mdlNew" ${dis}>${svg("plus")}<span>Nueva relación</span></button>
        <button type="button" class="q-btn" id="mdlSuggest" ${dis} aria-pressed="false">${svg("predict")}<span>Sugerir relaciones</span></button>
        <button type="button" class="q-btn" id="mdlLink" ${dis}>${svg("link")}<span>Tabla de enlace</span></button>
        <button type="button" class="q-btn" id="mdlArrange" ${dis}>${svg("spaces")}<span>Organizar</span></button>
        <button type="button" class="q-btn" id="mdlReload">${svg("refresh")}<span>Actualizar</span></button>
      </div>
    </div>
    <div class="mdl-shell">
      <div class="mdl-viewport" id="mdlViewport" tabindex="0" aria-label="Lienzo del modelo de datos">
        <div class="mdl-world" id="mdlWorld">
          <svg class="mdl-lines" id="mdlLines" width="1" height="1" aria-hidden="true"></svg>
          <div class="mdl-cards" id="mdlCards"></div>
        </div>
        <div class="mdl-loading" id="mdlLoading">Cargando el modelo…</div>
        <div class="mdl-zoom" role="toolbar" aria-label="Zoom">
          <button type="button" id="mdlZin" title="Acercar" aria-label="Acercar">+</button>
          <span id="mdlZv">100 %</span>
          <button type="button" id="mdlZout" title="Alejar" aria-label="Alejar">−</button>
          <button type="button" id="mdlFit" title="Encuadrar todo" aria-label="Encuadrar todo">⤢</button>
        </div>
        <div class="mdl-legend" aria-hidden="true">
          <span><i class="lg manual"></i>Relación</span>
          <span><i class="lg link"></i>Tabla de enlace</span><span><i class="lg off"></i>Inactiva</span>
        </div>
        <div class="mdl-selbar" id="mdlSelBar" hidden role="toolbar" aria-label="Relación seleccionada"></div>
        <div class="mdl-selbar mdl-keybar" id="mdlKeyBar" hidden role="toolbar" aria-label="Unir llaves marcadas"></div>
      </div>
      <aside class="mdl-side" id="mdlSide" aria-label="Relaciones y avisos"></aside>
    </div>`;

  const $ = (s) => mount.querySelector(s);
  const vp = $("#mdlViewport"), world = $("#mdlWorld"), lines = $("#mdlLines"), cards = $("#mdlCards"), side = $("#mdlSide");

  /* ============================== Datos ============================== */

  async function load() {
    try {
      st.model = await getDataModel(appId);
    } catch (e) {
      $("#mdlLoading").textContent = `No se pudo cargar el modelo: ${e.message}`;
      $("#mdlLoading").classList.add("err");
      return;
    }
    $("#mdlLoading").hidden = true;
    showAuto();
    placeMissing();
    draw();
    // Encuadre la primera vez y cada vez que cambia el conjunto de tablas (una tabla nueva, retirada o de enlace).
    const names = tablesOf().map((t) => t.name).sort().join("\u0000");
    if (!st.fitted || names !== st.names) { fit(); st.fitted = true; }
    st.names = names;
  }

  const HOW = "Marca la casilla del campo llave en una tabla y la del campo con el que se une en otra, y pulsa <strong>Unir llaves</strong> (o arrastra desde el puerto de un campo hasta el de otra tabla). Haz clic en una línea para seleccionarla o borrarla.";
  function showAuto() {
    const on = !!st.model?.auto_associate;
    $("#mdlAuto").checked = on;
    $("#mdlSub").innerHTML = on
      ? `Como en Qlik, las tablas se asocian solas por los campos con el mismo nombre; renombra un campo o quita la asociación si no deben unirse. Para unir campos de nombre distinto: ${HOW}`
      : `Las tablas no se unen solas. ${HOW}`;
  }

  // Las tablas que el script ya no produce no se dibujan: el modelo muestra solo lo que carga el script (y lo unificado).
  const tablesOf = () => (st.model?.tables || []).filter((t) => !t.not_in_script);
  const relsVisible = () => (st.model?.relations || []).filter((r) => r.state !== "deleted");
  const tableByName = (n) => tablesOf().find((t) => t.name === n);

  /** Coloca las tablas sin posición guardada: columnas por profundidad de relación (o a la derecha de las ya puestas). */
  function placeMissing() {
    const ts = tablesOf();
    const saved = new Map(ts.filter((t) => t.position).map((t) => [t.name, { x: +t.position.x, y: +t.position.y }]));
    // Lo ya colocado en pantalla no se mueve al recargar (p. ej. tras crear una relación): solo se colocan las nuevas.
    st.pos.forEach((p, n) => { if (!saved.has(n) && ts.some((t) => t.name === n)) saved.set(n, p); });
    st.pos = new Map(saved);
    const missing = ts.filter((t) => !saved.has(t.name));
    if (!missing.length) return;
    const lay = autoLayout(missing);
    const offX = saved.size ? Math.max(...[...saved.entries()].map(([, p]) => p.x)) + CARD_W + GAP_X : 0;
    lay.forEach((p, n) => st.pos.set(n, { x: p.x + offX, y: p.y }));
  }

  function autoLayout(list) {
    const names = new Set(list.map((t) => t.name));
    const adj = new Map(list.map((t) => [t.name, new Set()]));
    relsVisible().forEach((r) => {
      if (names.has(r.from_table) && names.has(r.to_table)) { adj.get(r.from_table).add(r.to_table); adj.get(r.to_table).add(r.from_table); }
    });
    // Raíz = la tabla de hechos (más relaciones y más filas); las dimensiones van en la columna siguiente.
    const order = [...list].sort((a, b) => adj.get(b.name).size - adj.get(a.name).size || b.rows - a.rows || a.name.localeCompare(b.name));
    const depth = new Map();
    order.forEach((r) => {
      if (depth.has(r.name)) return;
      depth.set(r.name, 0);
      const q = [r.name];
      while (q.length) {
        const c = q.shift();
        [...adj.get(c)].sort().forEach((nb) => { if (!depth.has(nb)) { depth.set(nb, depth.get(c) + 1); q.push(nb); } });
      }
    });
    const cols = new Map();
    order.forEach((t) => { const d = depth.get(t.name); if (!cols.has(d)) cols.set(d, []); cols.get(d).push(t); });
    const out = new Map();
    [...cols.keys()].sort((a, b) => a - b).forEach((d, ci) => {
      let y = PAD;
      cols.get(d).forEach((t) => { out.set(t.name, { x: PAD + ci * (CARD_W + GAP_X), y }); y += cardH(t) + GAP_Y; });
    });
    return out;
  }

  /* ============================== Dibujo ============================== */

  function draw() {
    drawCards();
    drawLines();
    drawSide();
    applyView();
  }

  function relatedFields() {
    const m = new Map();
    relsVisible().forEach((r) => {
      [[r.from_table, r.from_fields], [r.to_table, r.to_fields]].forEach(([t, fs]) => {
        if (!m.has(t)) m.set(t, new Set());
        (fs || []).forEach((f) => m.get(t).add(f));
      });
    });
    return m;
  }

  /** Campos de la tarjeta en el orden en que se pintan: los que relacionan primero. */
  function orderedFields(t, rel) {
    const keys = rel.get(t.name) || new Set();
    return [...(t.fields || [])].sort((a, b) => (keys.has(b.name) ? 1 : 0) - (keys.has(a.name) ? 1 : 0));
  }

  function drawCards() {
    const ts = tablesOf();
    // Sin dos tablas no hay nada que relacionar: los botones se ven deshabilitados (y con el motivo en el tooltip).
    const real = ts.filter((t) => t.kind !== "link").length;
    [["#mdlNew", real >= 2], ["#mdlSuggest", real >= 2], ["#mdlLink", real >= 2], ["#mdlArrange", ts.length > 0]].forEach(([s, ok]) => {
      const btn = $(s);
      btn.disabled = !canEdit || !ok;
      btn.title = ok ? "" : "Necesitas al menos dos tablas en el modelo.";
    });
    if (!ts.length) {
      cards.innerHTML = "";
      $("#mdlLoading").hidden = false;
      $("#mdlLoading").innerHTML = `<p class="mdl-empty-msg">El modelo está vacío. Carga tablas desde <a href="#editor">Carga de datos</a> y vuelve aquí para relacionarlas.</p>`;
      return;
    }
    const rel = relatedFields();
    cards.innerHTML = ts.map((t) => {
      const p = st.pos.get(t.name) || { x: PAD, y: PAD };
      const keys = rel.get(t.name) || new Set();
      const flds = orderedFields(t, rel);
      const icon = t.kind === "link" ? svg("link") : t.kind === "ml" ? svg("predict") : svg("database");
      const rows = flds.map((f) => {
        const u = Number(f.unique_pct || 0);
        const cls = [f.key_candidate ? "cand" : "", keys.has(f.name) ? "rel" : "", f.hidden ? "hid" : ""].join(" ");
        const tip = `${f.name}${f.display && f.display !== f.name ? ` (se muestra como «${f.display}»)` : ""} · ${num(f.distinct)} valores distintos en ${num(f.filled)} filas con valor${f.key_candidate ? " · clave candidata (valores únicos)" : ""}${canEdit ? " · arrastra desde su puerto hasta un campo de otra tabla para relacionar" : ""}`;
        const port = canEdit ? `<i class="mdl-port l" aria-hidden="true"></i><i class="mdl-port r" aria-hidden="true"></i>` : "";
        const ck = (st.checks.get(t.name) || []).includes(f.name);
        const chk = canEdit && t.kind !== "link" ? `<input type="checkbox" class="mdl-chk" data-ck ${ck ? "checked" : ""} title="Marcar como llave para unir con otra tabla" aria-label="Marcar ${esc(f.name)} como llave">` : "";
        return `<li class="mdl-field ${cls} ${ck ? "ck" : ""}" data-t="${esc(t.name)}" data-f="${esc(f.name)}" title="${esc(tip)}">${port}${chk}
            <span class="mdl-ty ty-${esc(f.type || "text")}">${esc(TYPE_BADGE[f.type] || "Abc")}</span>
            <span class="mdl-fn">${esc(f.name)}</span>
            ${f.key_candidate ? `<span class="mdl-key" title="Clave candidata">${svg("key")}</span>` : ""}
            <span class="mdl-u ${u >= 100 ? "full" : u >= 90 ? "high" : ""}" title="Unicidad: valores distintos / filas con valor">${pct(u)}</span>
          </li>`;
      }).join("");
      return `<div class="mdl-card ${t.kind === "link" ? "link" : ""} ${t.kind === "ml" ? "ml" : ""} ${keys.size ? "" : "lonely"}" data-t="${esc(t.name)}"
          style="left:${p.x}px;top:${p.y}px;width:${CARD_W}px" role="group" aria-label="Tabla ${esc(t.name)}">
          <div class="mdl-head" title="Arrastra para mover">
            <span class="mdl-ico">${icon}</span>
            <span class="mdl-tn" title="${esc(t.name)}">${esc(t.name)}</span>
            ${t.kind === "link" && canEdit ? `<button type="button" class="mdl-x" data-droplink="${esc(t.name)}" title="Quitar tabla de enlace" aria-label="Quitar tabla de enlace">${svg("trash")}</button>` : ""}
            <span class="mdl-meta">${t.kind === "link" ? "Tabla de enlace · " : ""}${num(t.rows)} filas · ${flds.length} campos${keys.size ? ` · ${keys.size} ${keys.size === 1 ? "clave" : "claves"}` : " · sin relación"}</span>
          </div>
          <ul class="mdl-fields" style="max-height:${MAX_ROWS * ROW_H}px">${rows || `<li class="mdl-empty">(sin campos)</li>`}</ul>
        </div>`;
    }).join("");
    cards.querySelectorAll("[data-ck]").forEach((c) => c.addEventListener("change", () => {
      const li = c.closest(".mdl-field"), t = li.dataset.t, f = li.dataset.f;
      const cur = (st.checks.get(t) || []).filter((x) => x !== f);
      if (c.checked) cur.push(f);
      if (cur.length) st.checks.set(t, cur); else st.checks.delete(t);
      li.classList.toggle("ck", c.checked);
      drawKeyBar();
    }));
    cards.querySelectorAll(".mdl-fields").forEach((ul) => ul.addEventListener("scroll", drawLines, { passive: true }));
    cards.querySelectorAll("[data-droplink]").forEach((b) => b.addEventListener("click", (e) => { e.stopPropagation(); dropLink(b.dataset.droplink); }));
  }

  /** Punto (en coordenadas del lienzo) del campo {table, field} en el borde izquierdo o derecho de su tarjeta. */
  function anchor(table, field, side) {
    const p = st.pos.get(table);
    const t = tableByName(table);
    if (!p || !t) return null;
    const el = cards.querySelector(`.mdl-card[data-t="${CSS.escape(table)}"]`);
    const ul = el?.querySelector(".mdl-fields");
    const items = ul ? [...ul.querySelectorAll(".mdl-field")] : [];
    const i = items.findIndex((li) => li.dataset.f === field);
    const listTop = p.y + 1 + HEAD_H;
    const listH = Math.min(Math.max(items.length, 1), MAX_ROWS) * ROW_H;
    let y = i < 0 ? p.y + HEAD_H / 2 : listTop + i * ROW_H + ROW_H / 2 - (ul?.scrollTop || 0);
    if (i >= 0) y = Math.max(listTop + 4, Math.min(listTop + listH - 4, y));
    return { x: side === "r" ? p.x + CARD_W : p.x, y };
  }

  function warnIds() {
    const w = st.model?.warnings || {};
    const s = new Set();
    (w.synthetic_keys || []).forEach((k) => (k.relation_ids || []).forEach((id) => s.add(id)));
    (w.loops || []).forEach((k) => (k.relation_ids || []).forEach((id) => s.add(id)));
    return s;
  }

  function drawLines() {
    const warn = warnIds();
    let maxX = 0, maxY = 0;
    st.pos.forEach((p, n) => { const t = tableByName(n); if (t) { maxX = Math.max(maxX, p.x + CARD_W); maxY = Math.max(maxY, p.y + cardH(t)); } });
    // Estilo en línea: hub.css fuerza svg{width:100%} y el lienzo no tiene ancho propio.
    lines.style.width = `${maxX + 400}px`;
    lines.style.height = `${maxY + 400}px`;
    const out = [];
    const placed = []; // cajas de las etiquetas ya colocadas, para no superponerlas
    relsVisible().forEach((r) => {
      const pa = st.pos.get(r.from_table), pb = st.pos.get(r.to_table);
      if (!pa || !pb || r.valid === false) return;
      // Tarjetas en la misma columna (se solapan en horizontal): la línea sale y entra por el borde derecho de las dos,
      // con una curva hacia fuera, en lugar de cruzar por detrás de las tarjetas.
      const stacked = Math.abs(pb.x - pa.x) < CARD_W;
      const right = pb.x + CARD_W / 2 >= pa.x + CARD_W / 2;
      const a = anchor(r.from_table, (r.from_fields || [])[0], stacked || right ? "r" : "l");
      const b = anchor(r.to_table, (r.to_fields || [])[0], stacked ? "r" : right ? "l" : "r");
      if (!a || !b) return;
      const dir = right ? 1 : -1;
      const c = stacked ? 60 + Math.abs(b.x - a.x) : Math.max(50, Math.abs(b.x - a.x) / 2);
      const d = stacked
        ? `M ${a.x} ${a.y} C ${Math.max(a.x, b.x) + c} ${a.y}, ${Math.max(a.x, b.x) + c} ${b.y}, ${b.x} ${b.y}`
        : `M ${a.x} ${a.y} C ${a.x + dir * c} ${a.y}, ${b.x - dir * c} ${b.y}, ${b.x} ${b.y}`;
      const [ca, cb] = cardEnds(r.cardinality);
      const kind = r.state === "inactive" ? "off" : r.origin === "link" ? "link" : "manual";
      const cls = `mdl-rel ${kind} ${warn.has(r.id) ? "warn" : ""} ${st.sel === r.id ? "sel" : ""}`;
      const same = (r.from_fields || []).join("+") === (r.to_fields || []).join("+");
      const label = same ? (r.from_fields || []).join(" + ") : `${(r.from_fields || []).join(" + ")} = ${(r.to_fields || []).join(" + ")}`;
      // Punto medio de la curva (t = 0,5 de la Bézier), donde va la etiqueta.
      const mx = stacked ? 0.125 * (a.x + b.x) + 0.75 * (Math.max(a.x, b.x) + c) : (a.x + b.x) / 2;
      let my = (a.y + b.y) / 2;
      const ta = stacked ? { x: a.x + 12, anchor: "start" } : { x: a.x + dir * 12, anchor: right ? "start" : "end" };
      const tb = stacked ? { x: b.x + 12, anchor: "start" } : { x: b.x - dir * 12, anchor: right ? "end" : "start" };
      // La etiqueta cabe en el hueco entre las tarjetas (si no, quedaría tapada por ellas); el texto completo va en <title>.
      const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
      const room = dy > 60 ? Math.hypot(dx, dy) * 0.7 : dx; // en diagonal el centro de la curva queda fuera de las tarjetas
      const fitChars = Math.max(8, Math.min(30, Math.floor((room - 40) / 6.8)));
      const short = label.length > fitChars ? label.slice(0, fitChars - 1) + "…" : label;
      // Dos relaciones con el mismo punto medio (p. ej. dos líneas hacia el mismo campo): la etiqueta baja hasta quedar libre.
      const halfW = short.length * 3.4 + 12;
      // Se prueba arriba y abajo del punto medio hasta que no pise otra etiqueta ni una tarjeta.
      const onCard = (y) => [...st.pos.entries()].some(([n, p]) => {
        const t = tableByName(n);
        return t && mx + halfW > p.x && mx - halfW < p.x + CARD_W && y + 10 > p.y && y - 10 < p.y + cardH(t);
      });
      const hits = (y) => onCard(y) || placed.some((p) => Math.abs(p.x - mx) < p.w + halfW && Math.abs(p.y - y) < 22);
      const base = my;
      for (const off of [0, -24, 24, -48, 48, -72, 72]) { if (!hits(base + off)) { my = base + off; break; } }
      placed.push({ x: mx, y: my, w: halfW });
      out.push(`<g class="${cls}" data-rel="${esc(r.id)}">
          <path class="hit" d="${d}"></path>
          <path class="ln" d="${d}"></path>
          <circle class="end" cx="${a.x}" cy="${a.y}" r="3.5"></circle><circle class="end" cx="${b.x}" cy="${b.y}" r="3.5"></circle>
          <text class="card" x="${ta.x}" y="${a.y - 7}" text-anchor="${ta.anchor}">${esc(ca || "")}</text>
          <text class="card" x="${tb.x}" y="${b.y - 7}" text-anchor="${tb.anchor}">${esc(cb || "")}</text>
          <g class="lbl" transform="translate(${mx} ${my})">
            <rect x="${-(short.length * 3.4 + 12)}" y="-10" width="${short.length * 6.8 + 24}" height="20" rx="10"></rect>
            <text x="0" y="4" text-anchor="middle">${esc(short)}</text>
          </g>
          <title>${esc(relLabel(r))} · ${esc(r.cardinality || "")} · ${esc(ORIGIN_LABEL[r.origin] || r.origin)}${r.state === "inactive" ? " · inactiva" : ""}</title>
        </g>`);
    });
    lines.innerHTML = out.join("");
    lines.querySelectorAll("[data-rel]").forEach((g) => g.addEventListener("click", (e) => {
      e.stopPropagation();
      select(g.dataset.rel);
    }));
  }

  /** Selecciona una relación (clic en su línea o en la lista): la resalta y muestra sus acciones. */
  function select(id) {
    st.sel = id;
    drawLines();
    drawSide();
  }

  /** Barra con la relación seleccionada y sus acciones (Editar, Borrar). */
  function drawSelBar() {
    const bar = $("#mdlSelBar");
    const r = st.sel ? relById(st.sel) : null;
    if (!r || r.state === "deleted") { bar.hidden = true; bar.innerHTML = ""; return; }
    bar.hidden = false;
    bar.innerHTML = `<span class="mdl-sb-t" title="${esc(relLabel(r))}">${esc(relLabel(r))}</span><span class="mdl-rc">${esc(r.cardinality || "—")}</span>
      <button type="button" class="q-btn sm2" data-sb="edit" ${dis}>Editar</button>
      <button type="button" class="q-btn sm2 danger" data-sb="del" ${dis}>${r.origin === "link" ? "Quitar tabla de enlace" : "Borrar"}</button>
      <button type="button" class="mdl-sb-x" data-sb="close" aria-label="Deseleccionar" title="Deseleccionar">×</button>`;
    bar.querySelector('[data-sb="edit"]').addEventListener("click", () => openEdit(r));
    bar.querySelector('[data-sb="del"]').addEventListener("click", () => removeRel(r));
    bar.querySelector('[data-sb="close"]').addEventListener("click", () => { st.sel = null; drawLines(); drawSide(); });
  }

  /** Borra la relación (con confirmación); una de tabla de enlace quita la tabla de enlace entera. */
  async function removeRel(r) {
    if (!canEdit) return;
    if (r.origin === "link") { dropLink(r.link_table); return; }
    const yes = await confirmBox({ title: "Eliminar relación", message: `Se eliminará ${esc(relLabel(r))}.${r.script_tab ? ` También se quita la pestaña «${esc(r.script_tab)}» del script y vuelven las relaciones que reemplazaba.` : ""}`, okLabel: "Eliminar", danger: true });
    if (!yes) return;
    st.sel = null;
    await act(() => deleteRelation(appId, r.id), "Relación eliminada.");
  }

  const relById = (id) => (st.model?.relations || []).find((r) => r.id === id);

  /* ============================== Panel lateral ============================== */

  function drawSide() {
    const m = st.model;
    if (!m) { side.innerHTML = ""; return; }
    const w = m.warnings || {};
    const synth = w.synthetic_keys || [], loops = w.loops || [], broken = w.broken_relations || [];
    const rels = relsVisible();
    const sug = st.sug;
    const stale = w.not_in_script || [];
    const warnHtml = [
      ...(stale.length ? [`<div class="mdl-warn"><b>${svg("info")} ${stale.length === 1 ? "Tabla que ya no está en el script" : `${stale.length} tablas que ya no están en el script`}</b>
          <p>${esc(stale.join(", "))}: no se muestran en el lienzo. Retíralas para que no se usen en las hojas (quedan respaldadas).</p>
          <div class="mdl-fix"><button type="button" class="q-btn sm2" data-retire ${dis}>Retirar del modelo</button></div></div>`] : []),
      ...synth.map((k, i) => `<div class="mdl-warn">
          <b>${svg("alert")} Clave sintética</b>
          <p>«${esc(k.left)}» y «${esc(k.right)}» están relacionadas por más de un campo: ${(k.fields || []).map((f) => `<code>${esc(f)}</code>`).join(", ")}. El motor las une por la combinación de todos ellos.</p>
          <div class="mdl-fix">
            <button type="button" class="q-btn sm2" data-fix="composite" data-i="${i}" ${dis} title="Una sola relación con todos los campos">Crear clave compuesta</button>
            <button type="button" class="q-btn sm2" data-fix="link" data-i="${i}" ${dis} title="Tabla con las combinaciones de los campos comunes">Crear tabla de enlace</button>
          </div>
          <div class="mdl-fix sub">${(k.relation_ids || []).map((id) => {
            const r = relById(id);
            return r ? `<button type="button" class="q-btn sm2 ghost" data-unlink="${esc(id)}" ${dis} title="Borra solo esta relación; las otras entre las dos tablas se conservan">Quitar «${esc((r.from_fields || []).join(" + "))}»</button>` : "";
          }).join("")}</div>
        </div>`),
      ...loops.map((k) => `<div class="mdl-warn loop">
          <b>${svg("refresh")} Referencia circular</b>
          <p>${(k.tables || []).map((t) => `«${esc(t)}»`).join(" → ")}. Una selección puede llegar por dos caminos; desactiva una de las relaciones del bucle o usa una tabla de enlace.</p>
          <div class="mdl-fix">${[...new Set(k.relation_ids || [])].map((id) => {
            const r = relById(id);
            return r ? `<button type="button" class="q-btn sm2" data-off="${esc(id)}" ${dis}>Desactivar ${esc(r.from_table)} ↔ ${esc(r.to_table)} (${esc((r.from_fields || []).join("+"))})</button>` : "";
          }).join("")}</div>
        </div>`),
      ...broken.map((b) => {
        const r = relById(b.id);
        return `<div class="mdl-warn"><b>${svg("info")} Relación rota</b><p>${esc(r ? relLabel(r) : b.id)}: ${esc(b.reason)}</p>
          <div class="mdl-fix"><button type="button" class="q-btn sm2" data-del="${esc(b.id)}" ${dis}>Borrar</button></div></div>`;
      }),
    ].join("");
    side.innerHTML = `
      <section class="mdl-sec">
        <h3>Avisos del modelo</h3>
        ${warnHtml || `<p class="mdl-ok">${svg("check")} Sin claves sintéticas ni referencias circulares.</p>`}
      </section>
      <section class="mdl-sec">
        <h3>Relaciones <em>${rels.length}</em></h3>
        ${rels.length ? `<ul class="mdl-rlist">${rels.map((r) => `
          <li class="${st.sel === r.id ? "sel" : ""} ${r.state === "inactive" ? "off" : ""}" data-pick="${esc(r.id)}" tabindex="0" title="${esc(ORIGIN_LABEL[r.origin] || r.origin)}">
            <span class="mdl-rk ${esc(r.origin)}"></span>
            <span class="mdl-rt">${esc(r.from_table)}<small>${esc((r.from_fields || []).join(" + "))}</small></span>
            <span class="mdl-rc">${esc(r.cardinality || "—")}</span>
            <span class="mdl-rt">${esc(r.to_table)}<small>${esc((r.to_fields || []).join(" + "))}</small></span>
            <span class="mdl-rm" title="Valores de la tabla de origen que existen en la de destino">${r.valid === false ? "rota" : pct(r.match_from_pct)}</span>
          </li>`).join("")}</ul>` : `<p class="mdl-muted">Aún no hay relaciones: las tablas son independientes. Arrastra desde el puerto de un campo hasta un campo de otra tabla, o pulsa «Nueva relación».</p>`}
      </section>
      ${sug ? `<section class="mdl-sec" id="mdlSugSec">
        <h3>Relaciones sugeridas <em>${sug.length}</em><button type="button" class="mdl-sb-x" data-sugclose aria-label="Cerrar sugerencias" title="Cerrar">×</button></h3>
        <p class="mdl-muted">Solo son propuestas: no se crea nada hasta que pulses «Crear».</p>
        ${sug.length ? `<ul class="mdl-slist">${sug.map((s, i) => `<li><span>${esc(s.from_table)}.<b>${esc(s.from_field)}</b> → ${esc(s.to_table)}.<b>${esc(s.to_field)}</b><small>${esc(s.cardinality)} · ${pct(s.match_from_pct)} coincide · ${s.kind === "same_name" ? "mismo nombre" : "valores coinciden"}</small></span>
          <button type="button" class="q-btn sm2" data-sug="${i}" ${dis}>Crear</button></li>`).join("")}</ul>` : `<p class="mdl-muted">No hay sugerencias: no se encontraron campos candidatos entre tablas sin relacionar.</p>`}
      </section>` : ""}`;
    drawSelBar();

    side.querySelectorAll("[data-pick]").forEach((li) => {
      const go = () => { const r = relById(li.dataset.pick); if (r) select(r.id); };
      li.addEventListener("click", go);
      li.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    });
    side.querySelectorAll("[data-fix]").forEach((b) => b.addEventListener("click", () => {
      const k = synth[+b.dataset.i];
      if (b.dataset.fix === "composite") act(() => createCompositeKey(appId, { left: k.left, right: k.right }), `Llave compuesta creada en el script (pestaña Llave_${k.left}_${k.right}).`);
      else openLinkDialog([k.left, k.right]);
    }));
    side.querySelectorAll("[data-unlink]").forEach((b) => b.addEventListener("click", () => act(() => deleteRelation(appId, b.dataset.unlink), "Relación eliminada.")));
    side.querySelectorAll("[data-off]").forEach((b) => b.addEventListener("click", () => act(() => updateRelation(appId, b.dataset.off, { active: false }), "Relación desactivada.")));
    side.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => act(() => deleteRelation(appId, b.dataset.del), "Relación borrada.")));
    side.querySelectorAll("[data-sug]").forEach((b) => b.addEventListener("click", async () => {
      const s = sug[+b.dataset.sug];
      const r = await act(() => createRelation(appId, { from_table: s.from_table, from_field: s.from_field, to_table: s.to_table, to_field: s.to_field }), "Relación creada.");
      if (r) await loadSuggestions();   // la sugerida ya no se propone; el resto se recalcula
    }));
    side.querySelector("[data-sugclose]")?.addEventListener("click", () => setSuggest(false));
    side.querySelector("[data-retire]")?.addEventListener("click", () => act(() => retireStaleTables(appId, stale), `Retirada${stale.length === 1 ? "" : "s"}: ${stale.join(", ")}.`));
  }

  /** Barra «Unir llaves»: con campos marcados en exactamente dos tablas (la misma cantidad en cada una) crea la relación. */
  function drawKeyBar() {
    const bar = $("#mdlKeyBar");
    const sel = [...st.checks.entries()].filter(([t, fs]) => fs.length && tableByName(t));
    if (!sel.length) { bar.hidden = true; bar.innerHTML = ""; return; }
    bar.hidden = false;
    const desc = sel.map(([t, fs]) => `<b>${esc(t)}</b>.${esc(fs.join(" + "))}`).join(" ↔ ");
    let why = "";
    if (sel.length === 1) why = "Marca ahora el campo con el que se une en otra tabla.";
    else if (sel.length > 2) why = "Marca campos en solo dos tablas a la vez.";
    else if (sel[0][1].length !== sel[1][1].length) why = "Marca la misma cantidad de campos en ambas tablas (clave compuesta).";
    bar.innerHTML = `<span class="mdl-kb-t">${svg("key")} ${desc}</span>${why ? `<span class="mdl-muted">${esc(why)}</span>` : ""}
      <button type="button" class="q-btn primary sm2" id="mdlKbGo" ${why ? "disabled" : ""}>Unir llaves</button>
      <button type="button" class="q-btn sm2" id="mdlKbX">Limpiar</button>`;
    bar.querySelector("#mdlKbX").addEventListener("click", () => { st.checks.clear(); drawCards(); drawLines(); drawKeyBar(); });
    bar.querySelector("#mdlKbGo").addEventListener("click", async () => {
      const [[a, af], [b, bf]] = sel;
      bar.querySelector("#mdlKbGo").disabled = true;
      const r = await act(() => createRelation(appId, { from_table: a, from_fields: af, to_table: b, to_fields: bf }),
        `Relación creada: ${a}.${af.join(" + ")} → ${b}.${bf.join(" + ")}`);
      if (r) { st.checks.clear(); st.sel = r.id; draw(); }
      drawKeyBar();
    });
  }

  /** Panel «Sugerir relaciones»: se abre a petición y no crea nada sin que el usuario pulse «Crear». */
  async function loadSuggestions() {
    const btn = $("#mdlSuggest");
    btn.disabled = true;
    try { st.sug = (await getRelationSuggestions(appId)).suggestions || []; }
    catch (e) { toast(`No se pudieron calcular las sugerencias: ${e.message}`, "err"); st.sug = null; }
    btn.disabled = !canEdit;
    btn.setAttribute("aria-pressed", String(!!st.sug));
    drawSide();
  }

  function setSuggest(on) {
    if (on) { loadSuggestions(); return; }
    st.sug = null;
    $("#mdlSuggest").setAttribute("aria-pressed", "false");
    drawSide();
  }

  /** Ejecuta una acción del modelo, avisa y recarga. */
  async function act(fn, okMsg) {
    try {
      const r = await fn();
      toast(okMsg);
      await load();
      return r;
    } catch (e) {
      toast(e.message || String(e), "err");
      return null;
    }
  }

  /* ============================== Vista: zoom y desplazamiento ============================== */

  function applyView() {
    world.style.transform = `translate(${st.pan.x}px, ${st.pan.y}px) scale(${st.zoom})`;
    $("#mdlZv").textContent = `${Math.round(st.zoom * 100)} %`;
  }

  function zoomAt(z, cx, cy) {
    const nz = Math.max(0.3, Math.min(2.5, z));
    const r = vp.getBoundingClientRect();
    const px = (cx ?? r.width / 2), py = (cy ?? r.height / 2);
    const wx = (px - st.pan.x) / st.zoom, wy = (py - st.pan.y) / st.zoom;
    st.zoom = nz;
    st.pan = { x: px - wx * nz, y: py - wy * nz };
    applyView();
  }

  function fit() {
    const ts = tablesOf();
    if (!ts.length) return;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    ts.forEach((t) => {
      const p = st.pos.get(t.name);
      if (!p) return;
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x + CARD_W); y1 = Math.max(y1, p.y + cardH(t));
    });
    // Las curvas entre tarjetas apiladas y sus etiquetas salen por la derecha: también deben quedar dentro.
    try {
      lines.querySelectorAll(".mdl-rel").forEach((g) => {
        const bb = g.getBBox();
        if (!bb.width && !bb.height) return;
        x0 = Math.min(x0, bb.x); y0 = Math.min(y0, bb.y);
        x1 = Math.max(x1, bb.x + bb.width + 8); y1 = Math.max(y1, bb.y + bb.height);
      });
    } catch { /* getBBox falla si el SVG no está en pantalla */ }
    const r = vp.getBoundingClientRect();
    const z = Math.max(0.3, Math.min(1.15, Math.min((r.width - 80) / (x1 - x0), (r.height - 110) / (y1 - y0))));
    st.zoom = z;
    st.pan = { x: (r.width - (x1 - x0) * z) / 2 - x0 * z, y: (r.height - (y1 - y0) * z) / 2 - y0 * z };
    applyView();
  }

  const toWorld = (cx, cy) => {
    const r = vp.getBoundingClientRect();
    return { x: (cx - r.left - st.pan.x) / st.zoom, y: (cy - r.top - st.pan.y) / st.zoom };
  };

  $("#mdlZin").addEventListener("click", () => zoomAt(st.zoom * 1.2));
  $("#mdlZout").addEventListener("click", () => zoomAt(st.zoom / 1.2));
  $("#mdlFit").addEventListener("click", fit);
  vp.addEventListener("wheel", (e) => {
    // La rueda sobre una lista de campos larga la desplaza; en el resto del lienzo mueve la vista (Ctrl = zoom).
    const ul = e.target.closest?.(".mdl-fields");
    if (ul && !e.ctrlKey && !e.metaKey && ul.scrollHeight > ul.clientHeight) return;
    e.preventDefault();
    const r = vp.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(st.zoom * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX - r.left, e.clientY - r.top);
    else { st.pan = { x: st.pan.x - e.deltaX, y: st.pan.y - e.deltaY }; applyView(); }
  }, { passive: false });

  /* ============================== Arrastres ============================== */

  let drag = null;
  vp.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const field = e.target.closest(".mdl-field");
    const head = e.target.closest(".mdl-head");
    if (e.target.closest("button, input, [data-rel], .mdl-zoom, .mdl-selbar")) return;
    if (field && canEdit) {
      const a = anchor(field.dataset.t, field.dataset.f, "r");
      drag = { kind: "rel", from: { t: field.dataset.t, f: field.dataset.f }, start: a, sx: e.clientX, sy: e.clientY, moved: false };
      field.classList.add("src");
      e.preventDefault();
    } else if (head) {
      const t = head.closest(".mdl-card").dataset.t;
      const p = st.pos.get(t);
      drag = { kind: "card", t, ox: p.x, oy: p.y, sx: e.clientX, sy: e.clientY, moved: false };
      head.closest(".mdl-card").classList.add("moving");
      e.preventDefault();
    } else if (!e.target.closest(".mdl-card")) {
      drag = { kind: "pan", px: st.pan.x, py: st.pan.y, sx: e.clientX, sy: e.clientY, moved: false };
      vp.classList.add("panning");
    }
  });

  on(window, "pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    if (drag.kind === "pan") { st.pan = { x: drag.px + dx, y: drag.py + dy }; applyView(); }
    else if (drag.kind === "card") {
      const p = { x: Math.round(drag.ox + dx / st.zoom), y: Math.round(drag.oy + dy / st.zoom) };
      st.pos.set(drag.t, p);
      const el = cards.querySelector(`.mdl-card[data-t="${CSS.escape(drag.t)}"]`);
      if (el) { el.style.left = `${p.x}px`; el.style.top = `${p.y}px`; }
      drawLines();
    } else if (drag.kind === "rel" && drag.moved) {
      const w = toWorld(e.clientX, e.clientY);
      let tmp = lines.querySelector(".mdl-tmp");
      if (!tmp) { tmp = document.createElementNS("http://www.w3.org/2000/svg", "path"); tmp.setAttribute("class", "mdl-tmp"); lines.appendChild(tmp); }
      const a = drag.start;
      tmp.setAttribute("d", `M ${a.x} ${a.y} C ${a.x + 60} ${a.y}, ${w.x - 60} ${w.y}, ${w.x} ${w.y}`);
      cards.querySelectorAll(".mdl-field.drop").forEach((x) => x.classList.remove("drop"));
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".mdl-field");
      if (over && over.dataset.t !== drag.from.t) over.classList.add("drop");
    }
  });

  on(window, "pointerup", async (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    vp.classList.remove("panning");
    cards.querySelectorAll(".moving, .src, .drop").forEach((x) => x.classList.remove("moving", "src", "drop"));
    lines.querySelector(".mdl-tmp")?.remove();
    if (d.kind === "card" && d.moved && canEdit) {
      const p = st.pos.get(d.t);
      try { await saveModelLayout(appId, { positions: { [d.t]: p } }); }
      catch (err) { toast(`No se pudo guardar la posición: ${err.message}`, "err"); }
    } else if (d.kind === "rel" && d.moved) {
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.(".mdl-field");
      if (!over) return;
      if (over.dataset.t === d.from.t) { toast("Suelta el campo sobre un campo de OTRA tabla.", "err"); return; }
      const body = { from_table: d.from.t, from_field: d.from.f, to_table: over.dataset.t, to_field: over.dataset.f };
      const r = await act(() => createRelation(appId, body), `Relación creada: ${d.from.t}.${d.from.f} → ${over.dataset.t}.${over.dataset.f}`);
      if (r) { st.sel = r.id; drawLines(); drawSide(); }
    }
  });

  /* ============================== Diálogos ============================== */

  const realTables = () => tablesOf();
  const tableOptions = (sel) => realTables().map((t) => `<option value="${esc(t.name)}" ${t.name === sel ? "selected" : ""}>${esc(t.name)}${t.kind === "link" ? " (enlace)" : ""}</option>`).join("");
  const fieldOptions = (table, sel) => (tableByName(table)?.fields || []).map((f) => `<option value="${esc(f.name)}" ${f.name === sel ? "selected" : ""}>${esc(f.name)} · ${pct(f.unique_pct)} único</option>`).join("");

  function profileHtml(p) {
    if (!p || p.valid === false) return `<p class="mdl-muted">Elige una tabla y un campo a cada lado.</p>`;
    const [a, b] = cardEnds(p.cardinality);
    const name = { "1:1": "Uno a uno (1:1)", "1:*": "Uno a varios (1:*)", "*:1": "Varios a uno (*:1)", "*:*": "Varios a varios (*:*)" }[p.cardinality] || p.cardinality;
    return `<div class="mdl-prof">
        <div><span>Cardinalidad detectada</span><b>${esc(name)}</b><small>Lado A: ${a === "1" ? "valores únicos" : "valores repetidos"} · Lado B: ${b === "1" ? "valores únicos" : "valores repetidos"}</small></div>
        <div><span>Coincidencia</span><b>${pct(p.match_from_pct)}</b><small>de los ${num(p.from_distinct)} valores de A están en B · ${pct(p.match_to_pct)} de B en A</small></div>
      </div>
      ${p.common === 0 ? `<p class="cfg-err">Ningún valor coincide: revisa que elegiste los campos correctos.</p>` : ""}
      ${p.cardinality === "*:*" ? `<p class="mdl-muted">Varios a varios: ninguno de los dos lados es clave única. El motor asociativo la admite, pero revisa si falta una tabla de dimensión o de enlace.</p>` : ""}`;
  }

  function relForm(r, multi) {
    if (multi) {
      return `<div class="mdl-form-ro"><div><span>Tabla A</span><b>${esc(r.from_table)}</b><small>${esc((r.from_fields || []).join(" + "))}</small></div>
        <span class="mdl-arrow">↔</span><div><span>Tabla B</span><b>${esc(r.to_table)}</b><small>${esc((r.to_fields || []).join(" + "))}</small></div></div>`;
    }
    return `<div class="mdl-form">
        <label>Tabla A<select id="rfTa">${tableOptions(r.from_table)}</select></label>
        <label>Campo A<select id="rfFa">${fieldOptions(r.from_table, (r.from_fields || [])[0])}</select></label>
        <span class="mdl-arrow">↔</span>
        <label>Tabla B<select id="rfTb">${tableOptions(r.to_table)}</select></label>
        <label>Campo B<select id="rfFb">${fieldOptions(r.to_table, (r.to_fields || [])[0])}</select></label>
      </div>`;
  }

  function wireRelForm(m, onChange) {
    const q = (s) => m.el.querySelector(s);
    if (!q("#rfTa")) return () => null;
    const read = () => ({ from_table: q("#rfTa").value, from_field: q("#rfFa").value, to_table: q("#rfTb").value, to_field: q("#rfFb").value });
    q("#rfTa").addEventListener("change", () => { q("#rfFa").innerHTML = fieldOptions(q("#rfTa").value); onChange(read()); });
    q("#rfTb").addEventListener("change", () => { q("#rfFb").innerHTML = fieldOptions(q("#rfTb").value); onChange(read()); });
    q("#rfFa").addEventListener("change", () => onChange(read()));
    q("#rfFb").addEventListener("change", () => onChange(read()));
    return read;
  }

  let previewSeq = 0;
  async function showPreview(m, body, okBtn) {
    const box = m.el.querySelector("#rfProf");
    const seq = ++previewSeq;
    if (!body.from_table || !body.to_table || !body.from_field || !body.to_field) { box.innerHTML = profileHtml(null); if (okBtn) okBtn.disabled = true; return; }
    if (body.from_table === body.to_table) { box.innerHTML = `<p class="cfg-err">Elige dos tablas distintas.</p>`; if (okBtn) okBtn.disabled = true; return; }
    box.innerHTML = `<p class="mdl-muted">Analizando los valores…</p>`;
    try {
      const p = await previewRelation(appId, body);
      if (seq !== previewSeq) return;
      box.innerHTML = profileHtml(p);
      if (okBtn) okBtn.disabled = !p.valid;
    } catch (e) {
      if (seq === previewSeq) box.innerHTML = `<p class="cfg-err">${esc(e.message)}</p>`;
    }
  }

  function openNew(pre = {}) {
    const ts = realTables();
    if (ts.length < 2) { toast("Necesitas al menos dos tablas para crear una relación.", "err"); return; }
    const r = { from_table: pre.from_table || ts[0].name, to_table: pre.to_table || ts[1].name, from_fields: [], to_fields: [] };
    const m = modal({
      title: "Nueva relación",
      wide: true,
      body: `<div class="mdl-dlg"><p class="mdl-muted">Une un campo de una tabla con el campo equivalente de otra, aunque se llamen distinto (p. ej. <code>ventas.id_prod</code> ↔ <code>productos.codigo</code>).</p>
        ${relForm(r, false)}<div id="rfProf"></div></div>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="rfOk" disabled>Crear relación</button>`,
    });
    const ok = m.el.querySelector("#rfOk");
    const read = wireRelForm(m, (b) => showPreview(m, b, ok));
    showPreview(m, read(), ok);
    ok.addEventListener("click", async () => {
      ok.disabled = true;
      const res = await act(() => createRelation(appId, read()), "Relación creada.");
      if (res) { m.close(); st.sel = res.id; drawLines(); drawSide(); } else ok.disabled = false;
    });
  }

  function openEdit(r) {
    const multi = (r.from_fields || []).length > 1 || (r.to_fields || []).length > 1 || r.origin === "link";
    const m = modal({
      title: "Editar relación",
      wide: true,
      body: `<p class="mdl-origin">${esc(ORIGIN_LABEL[r.origin] || r.origin)}${r.origin === "link" ? ` · ${esc(r.link_table || "")}` : ""}</p>
        ${relForm(r, multi)}
        <div id="rfProf">${profileHtml(r)}</div>
        <label class="mdl-check"><input type="checkbox" id="rfAct" ${r.state !== "inactive" ? "checked" : ""} ${dis}/> Relación activa <small>(una inactiva no propaga selecciones ni lleva dimensiones entre las tablas)</small></label>`,
      actions: `<button type="button" class="q-btn danger" id="rfDel" ${dis} ${r.origin === "link" ? 'title="Se quita junto con la tabla de enlace"' : ""}>Eliminar</button>
        <span style="flex:1"></span>
        <button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="rfOk" ${dis}>Guardar</button>`,
    });
    const ok = m.el.querySelector("#rfOk");
    const read = wireRelForm(m, (b) => showPreview(m, b, ok));
    ok.addEventListener("click", async () => {
      const patch = { active: m.el.querySelector("#rfAct").checked };
      const b = read();
      if (b && (b.from_table !== r.from_table || b.to_table !== r.to_table || b.from_field !== (r.from_fields || [])[0] || b.to_field !== (r.to_fields || [])[0])) Object.assign(patch, b);
      ok.disabled = true;
      const res = await act(() => updateRelation(appId, r.id, patch), "Relación guardada.");
      if (res) { m.close(); st.sel = res.id; drawLines(); drawSide(); } else ok.disabled = false;
    });
    m.el.querySelector("#rfDel").addEventListener("click", async () => {
      if (r.origin === "link") { m.close(); dropLink(r.link_table); return; }
      const yes = await confirmBox({ title: "Eliminar relación", message: `Se eliminará ${esc(relLabel(r))}.${r.script_tab ? ` También se quita la pestaña «${esc(r.script_tab)}» del script y vuelven las relaciones que reemplazaba.` : ""}`, okLabel: "Eliminar", danger: true });
      if (!yes) return;
      m.close();
      st.sel = null;
      await act(() => deleteRelation(appId, r.id), "Relación eliminada.");
    });
  }

  function openLinkDialog(pre = []) {
    const ts = realTables().filter((t) => t.kind !== "link");
    if (ts.length < 2) { toast("Necesitas al menos dos tablas.", "err"); return; }
    const m = modal({
      title: "Crear tabla de enlace",
      wide: true,
      body: `<div class="mdl-dlg"><p class="mdl-muted">Como en Qlik, se crea en el script (pestaña <code>Link_Table</code>) una tabla real con las combinaciones de los campos comunes de las tablas de hechos (p. ej. ventas y presupuesto por fecha y sucursal). Cada hecho recibe su clave <code>Pk_Link_&lt;tabla&gt;</code> y se relaciona solo con la tabla de enlace; las dimensiones (p. ej. el calendario) pasan a colgar de ella: desaparecen la clave sintética y el bucle.</p>
        <div class="mdl-pick">${ts.map((t) => `<label><input type="checkbox" value="${esc(t.name)}" ${pre.includes(t.name) ? "checked" : ""}/> ${esc(t.name)} <small>${num(t.rows)} filas</small></label>`).join("")}</div>
        <div id="ltCommon"></div>
        <label class="mdl-lbl">Nombre<input type="text" id="ltName" maxlength="60" placeholder="LINK_TABLE"/></label>
        <label class="mdl-opt"><input type="checkbox" id="ltDrop" checked/> Quitar los campos comunes de las tablas de hechos (como Qlik)</label></div>`,
      actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="ltOk" disabled>Crear tabla de enlace</button>`,
    });
    const ok = m.el.querySelector("#ltOk");
    const nameIn = m.el.querySelector("#ltName");
    const chosen = () => [...m.el.querySelectorAll(".mdl-pick input:checked")].map((i) => i.value);
    const refresh = () => {
      const c = chosen();
      const common = c.length < 2 ? [] : (tableByName(c[0])?.fields || []).map((f) => f.name)
        .filter((f) => c.every((t) => (tableByName(t)?.fields || []).some((x) => x.name === f)));
      m.el.querySelector("#ltCommon").innerHTML = c.length < 2
        ? `<p class="mdl-muted">Marca al menos dos tablas.</p>`
        : common.length ? `<p>Campos comunes: ${common.map((f) => `<code>${esc(f)}</code>`).join(" ")}</p>`
          : `<p class="cfg-err">Esas tablas no tienen campos con el mismo nombre.</p>`;
      ok.disabled = !(c.length >= 2 && common.length);
    };
    m.el.querySelectorAll(".mdl-pick input").forEach((i) => i.addEventListener("change", refresh));
    refresh();
    ok.addEventListener("click", async () => {
      ok.disabled = true;
      const drop = m.el.querySelector("#ltDrop").checked;
      const res = await act(() => createLinkTable(appId, { tables: chosen(), name: nameIn.value.trim() || undefined, drop_common_fields: drop }),
        "Tabla de enlace creada en el script (pestaña Link_Table).");
      (res?.warnings || []).forEach((w) => toast(w));
      // La tabla de enlace pasa a ser el centro del modelo: se reorganiza el lienzo para que las líneas no crucen tarjetas.
      if (res) { m.close(); await arrange(); } else ok.disabled = false;
    });
  }

  async function dropLink(name) {
    const yes = await confirmBox({ title: "Quitar tabla de enlace", message: `Se quitará «${esc(name)}» y su pestaña del script; las tablas de hechos recuperan sus campos y las relaciones que reemplazaba vuelven a activarse.`, okLabel: "Quitar", danger: true });
    if (yes) await act(() => deleteLinkTable(appId, name), "Tabla de enlace quitada.");
  }

  async function arrange() {
    const lay = autoLayout(tablesOf());
    st.pos = new Map([...lay.entries()]);
    draw();
    fit();
    try { await saveModelLayout(appId, { positions: Object.fromEntries(st.pos) }); toast("Tablas organizadas."); }
    catch (e) { toast(`No se pudo guardar: ${e.message}`, "err"); }
  }

  $("#mdlNew").addEventListener("click", () => openNew());
  $("#mdlSuggest").addEventListener("click", () => setSuggest(!st.sug));
  on(vp, "keydown", (e) => {
    if (e.key === "Escape" && st.sel) { st.sel = null; drawLines(); drawSide(); }
    else if ((e.key === "Delete" || e.key === "Backspace") && st.sel && canEdit) {
      const r = relById(st.sel);
      if (r) { e.preventDefault(); removeRel(r); }
    }
  });
  $("#mdlLink").addEventListener("click", () => openLinkDialog());
  $("#mdlAuto").addEventListener("change", async (e) => {
    const on = e.target.checked;
    e.target.disabled = true;
    const r = await act(() => saveModelSettings(appId, { auto_associate: on }), on
      ? "Las tablas se asocian ahora por los campos con el mismo nombre."
      : "Asociación por nombre apagada.");
    if (r && !on && r.converted) toast(`${r.converted} asociación(es) por nombre quedaron como relaciones, así el modelo no cambia.`);
    if (!r) showAuto();
    e.target.disabled = !canEdit;
  });
  $("#mdlArrange").addEventListener("click", arrange);
  $("#mdlReload").addEventListener("click", async () => { await load(); fit(); });
  vp.addEventListener("click", (e) => {
    if (!e.target.closest("[data-rel], .mdl-card, .mdl-selbar, .mdl-zoom") && st.sel) { st.sel = null; drawLines(); drawSide(); }
  });

  await load();
  return () => offs.forEach((f) => f());
}
