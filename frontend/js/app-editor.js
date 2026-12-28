// app-editor.js — Carga de datos (in-app).
//
// Tres regiones: Secciones (lista derivada del script) · editor CodeMirror con
// números de línea y mini-toolbar (Secciones/Buscar/Historial/Depurar) · panel
// "Añadir datos" con Conexiones (DataFiles local + stubs de catálogo/espacios),
// Seleccionar datos (subir), Crear cápsula e Incluir script.
//
// "Ejecutar script" EJECUTA el script en el motor Python (/script/run). Si el script
// fue editado, el motor lo interpreta de verdad y reconstruye el modelo; si es el
// auto-generado, reconstruye desde los archivos subidos. "Ver una vista previa de
// los datos" lista las tablas resultantes. Nada se calcula en JS.

import { openWorkflow } from "./editor-workflow.js";
import { openEnvSearch } from "./editor-search.js";
import { listOrphanTables, getScript, putScript, listScriptVersions, runScript, uploadTable, listTables, listConnections, listAllConnections, deleteConnectionGlobal, loadConnection, startBigLoad, getBigLoad, aiModelar, convertScript, listSpaces } from "./api.js";
import { openConnectionWizard, CONNECTORS } from "./connections.js";
import { openDataSelector as openDataSelectorModal } from "./data-selector.js";
import { loadDataFile, DATA_ACCEPT, DATA_FORMATS } from "./upload-file.js";
import { openCapsulePicker } from "./capsule-picker.js";
import { toast } from "./ui-kit.js";
import { mountEstrellita } from "./estrellita.js";

const SOON = "Próximamente";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function logClass(line) {
  if (/^===/.test(line) || /^—/.test(line)) return "ok";
  if (/^ADVERTENCIA/i.test(line)) return "warn";
  if (/error|fall|✖|no se/i.test(line)) return "err";
  if (/completad|✔/i.test(line)) return "ok";
  return "";
}

/**
 * ¿El texto de UNA pestaña está en sintaxis Qlik? Ignora los comentarios. Es Qlik si tiene LOAD, RESIDENT, LIB CONNECT,
 * etiquetas «Nombre:», LET var =, DROP TABLE, NoConcatenate o SQL SELECT, y no tiene ningún CREATE TABLE (ya es SQL).
 */
export function isQlikTab(body) {
  const code = String(body || "").split("\n").filter((l) => !/^\s*(?:\/\/|--)/.test(l)).join("\n");
  if (!code.trim() || /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?TABLE\b/im.test(code)) return false;
  return /^\s*(?:LIB\s+CONNECT\s+TO|LOAD|SQL\s+SELECT|DROP\s+TABLE|NoConcatenate|Concatenate)\b/im.test(code)
    || /^\s*LET\s+[\p{L}_]\w*\s*=/imu.test(code)
    || /^\s*(?:\[[^\]\n]+\]|[\p{L}_][\p{L}\w.]*)\s*:\s*$/imu.test(code)
    || /\bRESIDENT\s+[\p{L}_\[]/iu.test(code);
}

/** ¿El script está en SQL (CREATE TABLE … AS SELECT …)? Un script vacío se escribe en SQL. */
export const isSqlScript = (text) => !String(text || "").trim() || /^\s*CREATE\s+(OR\s+REPLACE\s+)?TABLE\b/im.test(text) || /^\s*--\s*#pesta/im.test(text);

// Deriva las "Secciones" del texto del script: «-- #pestaña X» (SQL) o ///$tab X (sintaxis anterior).
// El código anterior a la primera marca es la pestaña «Main» (implícita): no desaparece al añadir otras.
// Cada sección va de `index` a `end` (inicio de la siguiente o fin del texto).
function parseSections(text) {
  const out = [];
  const re = /^[ \t]*(?:\/\/\/\$tab|--[ \t]*#pesta[ñn]a)[ \t]*(.*)$/gim;
  let m;
  while ((m = re.exec(text)) !== null) out.push({ name: (m[1] || "Main").trim() || "Main", index: m.index, marked: true });
  if (!out.length || text.slice(0, out[0].index).trim()) out.unshift({ name: "Main", index: 0, marked: false });
  out.forEach((s, i) => { s.end = i + 1 < out.length ? out[i + 1].index : text.length; });
  return out;
}

/** Inicio del texto propio de una sección: justo después de su línea de marca (la sección «Main» implícita empieza en 0). */
function bodyStart(text, sec) {
  if (!sec.marked) return sec.index;
  const nl = text.indexOf("\n", sec.index);
  return nl < 0 || nl >= sec.end ? sec.end : nl + 1;
}

/** Tablas que produce un texto de script: `CREATE TABLE x AS …` (SQL) o `[x]:` / `x:` (sintaxis anterior). Ignora comentarios. */
export function producedTables(text) {
  const out = [];
  const add = (n) => { const v = String(n).trim(); if (v && !out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v); };
  const sql = /^[ \t]*CREATE[ \t]+(?:OR[ \t]+REPLACE[ \t]+)?TABLE[ \t]+("(?:[^"]|"")+"|\[[^\]]+\]|[\p{L}_][\p{L}\w.]*)[ \t]+AS\b/gimu;
  let m;
  while ((m = sql.exec(text)) !== null) {
    const raw = m[1];
    add(raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw.startsWith("[") ? raw.slice(1, -1) : raw);
  }
  const old = /^[ \t]*(?:\[([^\]]+)\]|([\p{L}_][\p{L}\w.]*))[ \t]*:[ \t]*(?:LOAD\b.*)?$/gimu;
  while ((m = old.exec(text)) !== null) add(m[1] || m[2]);
  return out;
}

/**
 * Tablas que el script crea más de una vez (sin distinguir mayúsculas, en cualquier pestaña): una sentencia = una tabla.
 * `CREATE OR REPLACE TABLE` sobre una tabla ya creada es un reemplazo intencional y no cuenta.
 * Devuelve [{name, first: {line, tab}, again: {line, tab}, message}].
 */
export function duplicateTables(text) {
  const re = /^[ \t]*CREATE[ \t]+(OR[ \t]+REPLACE[ \t]+)?TABLE[ \t]+("(?:[^"]|"")+"|\[[^\]]+\]|[\p{L}_][\p{L}\w.]*)[ \t]+AS\b/iu;
  const tabRe = /^[ \t]*(?:\/\/\/\$tab|--[ \t]*#pesta[ñn]a)[ \t]*(.*)$/i;
  const seen = new Map();
  const out = [];
  let tab = "Main";
  String(text || "").replace(/\r\n?/g, "\n").split("\n").forEach((l, i) => {
    const tm = tabRe.exec(l);
    if (tm) { tab = (tm[1] || "").trim() || "Main"; return; }
    const m = re.exec(l);
    if (!m) return;
    const raw = m[2];
    const name = raw.startsWith('"') ? raw.slice(1, -1).replace(/""/g, '"') : raw.startsWith("[") ? raw.slice(1, -1) : raw;
    const key = name.trim().toLowerCase();
    const here = { line: i + 1, tab };
    if (!seen.has(key)) { seen.set(key, { name, ...here }); return; }
    if (m[1]) return;
    const first = seen.get(key);
    const where = first.tab === tab ? `pestaña «${tab}»` : `pestañas «${first.tab}» y «${tab}»`;
    out.push({ name: first.name, first: { line: first.line, tab: first.tab }, again: here,
      message: `La tabla «${first.name}» se crea dos veces: líneas ${first.line} y ${i + 1} (${where}). Cambia el nombre de una de ellas.` });
  });
  return out;
}

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Sección que contiene la posición `pos` (la primera si `pos` queda antes de todas). */
function sectionAt(text, pos) {
  const secs = parseSections(text);
  let active = secs[0];
  for (const s of secs) if (s.index <= pos) active = s;
  return active;
}

/** Bloque a insertar: sin marcas de pestaña (insertarlas partiría la sección activa) y sin saltos en los extremos. */
function cleanBlock(s) {
  return String(s || "").split("\n").filter((l) => !/^[ \t]*(?:\/\/\/\$tab|--[ \t]*#pesta[ñn]a)/i.test(l)).join("\n").replace(/^\s+|\s+$/g, "");
}

/**
 * Bloque de carga de la tabla `name` ya presente dentro de [from, to): `CREATE [OR REPLACE] TABLE name AS … ;` con la marca
 * `-- #bigdata` / `-- #directquery` y el `USE CONNECTION` que lo preceden. Devuelve {start, end} (índices absolutos) o null.
 */
function findTableBlock(text, name, from, to) {
  const nm = escRe(name);
  const re = new RegExp(
    `(?:^[ \\t]*USE[ \\t]+CONNECTION[ \\t]+'(?:[^']|'')*'[ \\t]*;[ \\t]*\\n(?:[ \\t]*\\n)*)?` +
    `(?:^[ \\t]*--[ \\t]*#(?:bigdata|directquery)[^\\n]*\\n)?` +
    `^[ \\t]*CREATE[ \\t]+(?:OR[ \\t]+REPLACE[ \\t]+)?TABLE[ \\t]+(?:"${nm}"|\\[${nm}\\]|${nm})[ \\t]+AS\\b[\\s\\S]*?;[ \\t]*(?=\\n|$)`, "im");
  const m = re.exec(text.slice(from, to));
  return m ? { start: from + m.index, end: from + m.index + m[0].length } : null;
}

const countNewlines = (s) => (s.match(/\n/g) || []).length;

/**
 * Dónde y cómo insertar `block` en la sección `sec`, SIN tocar ni un carácter del resto del texto (solo se inserta):
 *  · sin cursor del usuario → al final del contenido de la sección;
 *  · con cursor en el cuerpo → justo después de la sentencia (hasta «;» o línea en blanco) que contiene el cursor,
 *    para no partir una sentencia por la mitad; en una línea en blanco, ahí mismo.
 * El bloque queda separado por una línea en blanco de lo anterior y de lo siguiente.
 */
function planInsertion(text, sec, cursorPos, block) {
  let end = sec.end;
  while (end > sec.index && /\s/.test(text[end - 1])) end--;
  let at = end;
  if (cursorPos != null && cursorPos > sec.index && cursorPos < end) {
    const ls = text.lastIndexOf("\n", cursorPos - 1) + 1;
    if (!(sec.marked && ls === sec.index)) {
      let le = text.indexOf("\n", cursorPos);
      if (le < 0 || le > end) le = end;
      if (!text.slice(ls, le).trim()) at = le;
      else {
        let s0 = ls, e0 = le;
        for (;;) {
          const line = text.slice(s0, e0).replace(/--.*$/, "").trim();
          if (/;$/.test(line) || e0 >= end) break;
          const ns = e0 + 1;
          let ne = text.indexOf("\n", ns);
          if (ne < 0 || ne > end) ne = end;
          if (!text.slice(ns, ne).trim()) break;
          s0 = ns; e0 = ne;
        }
        at = e0;
      }
    }
  }
  const prev = text.slice(0, at), next = text.slice(at);
  let i = prev.length;
  while (i > 0 && /[ \t\n]/.test(prev[i - 1])) i--;
  const before = !prev.trim() ? 2 : countNewlines(prev.slice(i));
  const lead = next.match(/^[ \t\n]*/)[0];
  const after = !next.trim() ? 2 : countNewlines(lead);
  const prefix = before >= 2 ? "" : before === 1 ? "\n" : "\n\n";
  const suffix = after >= 2 ? "" : after === 1 ? "\n" : "\n\n";
  return { at, str: prefix + block + suffix, blockStart: at + prefix.length, blockEnd: at + prefix.length + block.length };
}

export async function render(mount, ctx) {
  const canEdit = ctx.can("charts:edit") || ctx.can("data:import");
  const canImport = ctx.can("data:import");

  mount.innerHTML = `
    <div class="ed">
      <div class="ed-toolbar">
        <div class="ed-tb-left">
          <button class="ed-tb-ico" data-act="find" title="Buscar en todo el entorno: script, tablas, campos, notas, hojas y conexiones (Ctrl+F)">🔍</button>
          <button class="ed-tb-ico" data-act="comment" title="Comentar/descomentar líneas con -- (Ctrl+/): un campo comentado no se carga">--</button>
          <button class="ed-tb-ico" data-act="indent" title="Sangrar">⇥</button>
          <span class="ed-tb-title">Carga de datos · <span id="edActiveSec">Main</span></span>
        </div>
        <div class="ed-tb-right">
          <button class="ed-tb-btn" data-act="historial" title="Historial de ejecuciones">↻ Historial</button>
          <div class="ed-tb-sep"></div>
          <div class="ed-preview-split">
            <button class="ed-tb-btn ghost" data-act="preview" title="Ver una vista previa de los datos">⟦⟧ Ver una vista previa de los datos</button>
          </div>
          ${canEdit ? `<button class="ed-tb-btn" data-act="save" title="Guardar el script">Guardar script</button>` : ""}
          <button class="ed-tb-btn ed-src-toggle" data-act="toggleFuentes" id="edSrcToggle" aria-expanded="false" title="Mostrar u ocultar fuentes y conexiones">⛁ Fuentes</button>
          <button class="ed-run" data-act="run" title="Ejecutar la carga">▶ Ejecutar script</button>
        </div>
      </div>

      <div class="ed-main">
        <section class="ed-center">
          <div class="ed-center-head">
            <div class="ed-sections" id="edSections" title="Pestañas del script: extracción · transformación · modelo">
              <div class="ed-section-list" id="edSectionList" role="tablist"></div>
              ${canEdit ? `<button class="ed-addsec" id="edAddSec" title="Añadir pestaña">+</button>` : ""}
            </div>
            <span class="ed-ch-right"><span id="edGenBadge" class="ed-gen-badge">auto-generado</span><span id="edLang"></span></span>
          </div>
          <div class="ed-code"><textarea id="edCode" spellcheck="false"></textarea></div>
          <!-- Sin panel inferior: el resultado de cada ejecución queda en «Historial»; los datos se revisan en Preparar datos. -->
          <div id="edBottom" hidden></div>
        </section>

        <aside class="ed-adddata" id="edAddData">
          <div class="ed-ad-head"><span>Fuentes</span><button type="button" class="ed-ad-close" data-act="toggleFuentes" title="Cerrar" aria-label="Cerrar fuentes">✕</button></div>
          <button class="ed-ad-btn" data-act="includeScript" title="Insertar una plantilla de script">⎙ Insertar plantilla</button>

          <div class="ed-ad-title">Conexiones</div>
          <button class="ed-ad-btn" data-act="createConn" title="Crear conexión de datos">+ Crear conexión</button>
          <div class="ed-space" hidden>
            <button class="ed-space-btn" id="edSpaceBtn" type="button">
              <span class="ed-space-dot"></span><span id="edSpaceName">${esc(ctx.app?.space_name || "Personal")}</span><span class="ed-space-caret">▾</span>
            </button>
            <div class="ed-space-pop" id="edSpacePop" hidden></div>
          </div>
          <div class="ed-ad-sub" id="edConnSub">Conexiones realizadas</div>
          <input class="ed-ad-search" id="edConnSearch" placeholder="Buscar conexión" />
          <div id="edConnList"></div>
          ${canImport ? `<input type="file" id="edFileInput" accept="${DATA_ACCEPT}" hidden />` : ""}
        </aside>
      </div>
      <div class="ed-statusbar"><p class="ed-ad-status" id="edStatus"></p></div>

      <div class="ed-modal-backdrop" id="edModal" hidden></div>
      <div class="ed-modal-backdrop" id="edLoadModal" hidden></div>
    </div>`;

  const $ = (s) => mount.querySelector(s);
  const code = $("#edCode");
  const bottom = $("#edBottom");
  const status = $("#edStatus");
  const genBadge = $("#edGenBadge");
  const modal = $("#edModal");
  const loadModal = $("#edLoadModal");
  // Las ventanas emergentes viven en <body>: un ancestro con transform/contain
  // haría que position:fixed se calcule respecto al área con scroll y no a la pantalla.
  document.body.appendChild(modal);
  document.body.appendChild(loadModal);

  /* ---------------- Script del backend + CodeMirror ---------------- */
  let script;
  try { script = await getScript(ctx.appId); }
  catch (err) { bottom.innerHTML = `<div class="ed-bottom-empty err">No se pudo obtener el script: ${esc(err.message)}</div>`; return; }
  code.value = "";
  genBadge.textContent = script.is_custom ? "editado" : "auto-generado";

  let cm = null;
  let userCursor = false;
  const normNl = (s) => String(s ?? "").replace(/\r\n?/g, "\n");
  // Modelo del script: cada pestaña es una sección. `full` es el script entero tal como se cargó o se guardó; el editor
  // solo muestra y edita el tramo de la pestaña activa (`cur` = su rango en `full`). Al guardar, ejecutar o cambiar de
  // pestaña se recompone el texto entero reemplazando únicamente ese tramo: las demás secciones no cambian ni un byte.
  let full = "";
  let cur = { start: 0, end: 0 };
  let activeIdx = 0;
  let silent = false;   // true mientras el programa (no la persona) escribe en el editor
  let touched = false;  // la persona editó el tramo activo desde que se mostró
  if (window.CodeMirror) {
    cm = window.CodeMirror.fromTextArea(code, {
      mode: "text/x-sql", lineNumbers: true, lineWrapping: true, theme: "default", readOnly: !canEdit,
    });
    cm.setSize("100%", "100%");
    cm.on("change", () => { if (silent) return; touched = true; markDirty(); renderSectionList(); scheduleDuplicates(); });
    // «Cursor del usuario»: solo si hizo clic o tecleó dentro del editor. Un cursor que dejó el programa (al abrir, al
    // saltar a una pestaña o tras una inserción) no cuenta: lo que se añade va al final de la pestaña activa.
    const wrap = cm.getWrapperElement();
    ["mousedown", "keydown"].forEach((ev) => wrap.addEventListener(ev, () => { userCursor = true; }, true));
  } else if (!canEdit) code.readOnly = true;

  const tramo = () => (cm ? cm.getValue() : code.value);
  /** Script completo: el guardado con el tramo de la pestaña activa reemplazado por lo que hay en el editor. */
  const getCode = () => {
    if (!touched) return full;
    const rest = full.slice(cur.end);
    let t = tramo();
    // Si lo escrito o pegado no termina en salto de línea, la marca de la pestaña siguiente quedaría pegada a su última
    // línea y dejaría de ser una marca (la pestaña desaparecería): se separa siempre.
    if (rest && t && !t.endsWith("\n")) t += "\n";
    return full.slice(0, cur.start) + t + rest;
  };
  /** Muestra la sección `i` de `text` (el script entero) en el editor; `focusPos` coloca el cursor en esa posición del script. */
  function showSection(text, secs, i, focusPos) {
    const s = secs[i];
    let bs = bodyStart(text, s);
    // Última pestaña vacía sin salto de línea tras su marca: se añade para que lo que se escriba no quede pegado a la marca.
    if (s.marked && bs === s.end && bs > 0 && text[bs - 1] !== "\n") { text += "\n"; bs = text.length; }
    full = text; cur = { start: bs, end: i + 1 < secs.length ? secs[i + 1].index : text.length }; activeIdx = i; touched = false;
    const body = text.slice(bs, cur.end);
    silent = true;
    try {
      if (cm) {
        cm.setOption("firstLineNumber", countNewlines(text.slice(0, bs)) + 1); // la numeración sigue la del script entero
        cm.setValue(body); cm.clearHistory();
        const at = focusPos != null ? Math.min(Math.max(focusPos - bs, 0), body.length) : 0;
        cm.setCursor(cm.posFromIndex(at));
        if (focusPos != null) cm.scrollIntoView(cm.posFromIndex(at), 80);
      } else code.value = body;
    } finally { silent = false; }
    paintLang(); renderSectionList(); paintDuplicates();
  }
  /**
   * Marca en el editor y en la barra de estado las tablas que se crean dos veces (sin bloquear la escritura): el motor no
   * ejecuta un script con nombres repetidos.
   */
  let dupLines = [];
  let dupMsg = "";
  let dupTimer = null;
  function paintDuplicates() {
    const dups = duplicateTables(getCode());
    if (cm) {
      dupLines.forEach((h) => cm.removeLineClass(h, "background", "ed-dup-line"));
      dupLines = [];
      const first = cm.getOption("firstLineNumber") || 1;
      dups.forEach((d) => [d.first.line, d.again.line].forEach((ln) => {
        const idx = ln - first;
        if (idx >= 0 && idx < cm.lineCount()) { cm.addLineClass(idx, "background", "ed-dup-line"); dupLines.push(cm.getLineHandle(idx)); }
      }));
    }
    if (dups.length) {
      dupMsg = dups.map((d) => d.message).join(" ");
      status.textContent = "⚠ " + dupMsg + " El script no se ejecutará hasta corregirlo.";
      status.style.color = "#A12D36";
    } else if (dupMsg) {
      if (status.textContent.startsWith("⚠ ")) { status.textContent = ""; status.style.color = ""; }
      dupMsg = "";
    }
  }
  const scheduleDuplicates = () => { clearTimeout(dupTimer); dupTimer = setTimeout(paintDuplicates, 250); };
  /** Carga el script entero: la pestaña activa es la que contiene `pos`, o la de índice `idx` (por omisión, la que ya estaba). */
  function loadFull(text, { pos = null, idx = null } = {}) {
    const secs = parseSections(text);
    let i = idx != null ? idx : activeIdx;
    if (pos != null) { const a = sectionAt(text, pos); i = Math.max(0, secs.findIndex((s) => s.index === a.index)); }
    showSection(text, secs, Math.min(Math.max(i, 0), secs.length - 1), pos);
  }
  const setCode = (t) => loadFull(String(t ?? ""), { idx: 0 });
  /** Cambia de pestaña: lo editado se conserva en el script entero y el editor pasa a mostrar solo la otra sección. */
  function activate(i) {
    const text = getCode(), secs = parseSections(text);
    if (i === activeIdx && !touched) return;
    userCursor = false;
    showSection(text, secs, Math.min(Math.max(i, 0), secs.length - 1));
    cm?.focus();
  }
  let dirty = false;
  function markDirty() { if (!dirty) { dirty = true; genBadge.textContent = "editado (sin guardar)"; } }
  const sqlMode = () => isSqlScript(getCode());
  const tabMarker = (name) => (sqlMode() ? `-- #pestaña ${name}` : `///$tab ${name}`);

  /**
   * Lenguaje de la PESTAÑA activa (no del script entero): SQL, o sintaxis Qlik con el botón que convierte solo esa pestaña.
   * Un script con varias pestañas puede tener unas en SQL y otra recién pegada en Qlik.
   */
  function paintLang() {
    const host = $("#edLang");
    if (!host) return;
    if (!isQlikTab(tramo())) { host.innerHTML = `<span class="ed-lang" title="Esta pestaña está en SQL">SQL</span>`; return; }
    host.innerHTML = `<span class="ed-lang old" title="Esta pestaña tiene sintaxis Qlik (LOAD, RESIDENT, LET, DROP TABLE…): no se puede ejecutar hasta convertirla">Sintaxis Qlik en esta pestaña</span>${canEdit ? `<button type="button" class="ed-conv-btn" id="edConv" title="Convierte solo el código de esta pestaña a SQL. Las demás pestañas no se tocan. Revisa los comentarios «-- REVISAR:» y guarda.">Convertir a SQL</button>` : ""}`;
    host.querySelector("#edConv")?.addEventListener("click", async (e) => {
      const b = e.currentTarget; b.disabled = true; b.textContent = "Convirtiendo…";
      try {
        const body = tramo();
        const r = await convertScript(ctx.appId, body, "sql");
        const trail = (body.match(/\s*$/) || [""])[0];
        const next = String(r.text || "").replace(/\s+$/, "") + (trail.includes("\n") ? trail : "\n");
        // Solo cambia el texto de la pestaña activa: getCode() lo recompone con las demás secciones intactas.
        if (cm) cm.setValue(next); else { code.value = next; touched = true; markDirty(); }
        const n = (next.match(/^\s*-- REVISAR:/gm) || []).length;
        paintLang(); renderSectionList();
        status.textContent = `Pestaña convertida a SQL.${n ? ` Revisa ${n} comentario${n === 1 ? "" : "s"} «-- REVISAR:» (lo que no tiene equivalente directo).` : ""} Pulsa Guardar script para conservar el cambio.`;
        status.style.color = "";
      } catch (err) {
        b.disabled = false; b.textContent = "Convertir a SQL";
        status.textContent = "No se pudo convertir: " + err.message; status.style.color = "#A12D36";
      }
    });
  }
  paintLang();
  if (cm) cm.on("change", () => { clearTimeout(paintLang._t); paintLang._t = setTimeout(paintLang, 300); });

  /* ---------------- Secciones ---------------- */
  const sectionList = $("#edSectionList");
  function renderSectionList() {
    const secs = parseSections(getCode());
    const layerOf = (n) => /extract|1/i.test(n) ? "extract" : /transform|qvd|2/i.test(n) ? "transform" : /model|fact|3/i.test(n) ? "model" : "";
    const canDel = canEdit && secs.length > 1;
    sectionList.innerHTML = secs.map((s, i) => `
      <div class="ed-section layer-${layerOf(s.name)}" data-pos="${s.index}" data-i="${i}" role="tab">
        <span class="ed-section-dot"></span><span class="ed-section-name">${esc(s.name)}</span>
        ${canDel ? `<button type="button" class="ed-section-x" data-del="${i}" title="Eliminar la pestaña «${esc(s.name)}»" aria-label="Eliminar la pestaña ${esc(s.name)}">×</button>` : ""}
      </div>`).join("");
    sectionList.querySelectorAll(".ed-section-x").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      const sec = parseSections(getCode())[Number(b.dataset.del)];
      if (sec) confirmDeleteSection(sec);
    }));
    // Cada pestaña es su propia sección: al elegirla el editor pasa a mostrar solo su texto.
    sectionList.querySelectorAll(".ed-section").forEach((el) => el.addEventListener("click", () => activate(Number(el.dataset.i))));
    updateActiveSection();
  }
  function updateActiveSection() {
    const el = sectionList.querySelector(`.ed-section[data-i="${activeIdx}"]`);
    $("#edActiveSec").textContent = el?.querySelector(".ed-section-name")?.textContent || "Main";
    sectionList.querySelectorAll(".ed-section").forEach((s) => s.classList.toggle("active", s === el));
  }
  loadFull(script.text || "", { idx: 0 });

  // Cajón «Fuentes» (conexiones y plantillas): se abre a la derecha y se recuerda. Abierto si la app aún no tiene datos.
  function setFuentes(open) {
    mount.querySelector(".ed").classList.toggle("src-open", open);
    $("#edSrcToggle")?.setAttribute("aria-expanded", String(open));
    $("#edSrcToggle")?.classList.toggle("on", open);
    try { localStorage.setItem("ds.ed.fuentes", open ? "1" : "0"); } catch {}
    setTimeout(() => cm?.refresh(), 260);
  }
  mount.querySelectorAll('[data-act="toggleFuentes"]').forEach((b) => b.addEventListener("click", (e) => {
    e.stopPropagation();
    setFuentes(!mount.querySelector(".ed").classList.contains("src-open"));
  }));
  let srcPref = null; try { srcPref = localStorage.getItem("ds.ed.fuentes"); } catch {}
  setFuentes(srcPref === null ? !String(getCode() || "").trim() : srcPref === "1");

  /** Pide confirmación y borra la pestaña: su marca y el código hasta la pestaña siguiente. */
  function confirmDeleteSection(sec) {
    const body = getCode().slice(sec.index, sec.end).replace(/^.*\n?/, sec.marked ? "" : "$&");
    const lines = body.trim() ? body.trim().split("\n").length : 0;
    const loads = producedTables(body);
    openModal(`<h3>Eliminar pestaña</h3>`,
      `<p>¿Está seguro de que quiere eliminar la pestaña <strong>«${esc(sec.name)}»</strong>?</p>
       ${loads.length ? `<p class="ed-warn-note"><strong>Esta sección carga ${loads.length === 1 ? "la tabla" : "las tablas"} ${loads.map((t) => `«${esc(t)}»`).join(", ")}:</strong> se retirará${loads.length === 1 ? "" : "n"} del modelo la próxima vez que ejecutes el script.</p>` : ""}
       <p class="ed-muted">${lines ? `Se borrarán también sus ${lines} línea${lines === 1 ? "" : "s"} de código.` : "La pestaña está vacía."} El cambio no se guarda hasta que pulse <strong>Guardar script</strong>.</p>`,
      `<button class="ho-btn" data-close>Cancelar</button><button class="ho-btn danger" id="edDelSecOk">Eliminar</button>`);
    modal.querySelector("#edDelSecOk").addEventListener("click", () => {
      closeModal();
      const text = getCode();
      loadFull(text.slice(0, sec.index) + text.slice(sec.end), { idx: Math.max(0, activeIdx - 1) });
      markDirty();
      status.textContent = `Pestaña «${sec.name}» eliminada. Pulse Guardar script para conservar el cambio.` + (loads.length ? ` ${loads.length === 1 ? "La tabla" : "Las tablas"} ${loads.join(", ")} se retirará${loads.length === 1 ? "" : "n"} del modelo la próxima vez que ejecutes el script.` : "");
      status.style.color = "";
    });
  }

  $("#edAddSec")?.addEventListener("click", () => {
    const secs = parseSections(getCode());
    const taken = new Set(secs.map((s) => s.name.toLowerCase()));
    let n = secs.length + 1;
    while (taken.has(`hoja ${n}`)) n++;
    const name = prompt("Nombre de la pestaña:", `Hoja ${n}`);
    if (!name || !name.trim()) return;
    // La primera pestaña queda con su propia marca para que no desaparezca aunque esté vacía.
    const head = secs.some((s) => s.marked) ? "" : `${tabMarker("Main")}\n`;
    userCursor = false;
    const next = head + getCode() + `\n${tabMarker(name.trim())}\n`;
    loadFull(next, { pos: next.length });
    markDirty(); cm?.focus();
  });

  /* ---------------- Mini-toolbar ---------------- */
  // Salta a una línea del script y la resalta un momento.
  // `line` cuenta desde 0 sobre el script entero: se abre la pestaña que contiene esa línea y se coloca el cursor.
  function jumpToLine(line) {
    if (!cm) return;
    const text = getCode();
    let pos = 0;
    for (const l of text.split("\n").slice(0, Math.max(0, line))) pos += l.length + 1;
    const secs = parseSections(text), sec = sectionAt(text, pos);
    const idx = Math.max(0, secs.findIndex((s) => s.index === sec.index));
    if (idx !== activeIdx) { userCursor = false; showSection(text, secs, idx); }
    const bs = cur.start;
    const local = pos > bs ? countNewlines(text.slice(bs, pos)) : 0;
    cm.focus();
    cm.setCursor({ line: local, ch: 0 });
    cm.scrollIntoView({ line: local, ch: 0 }, 120);
    const h = cm.addLineClass(local, "background", "ed-line-flash");
    setTimeout(() => cm.removeLineClass(h, "background", "ed-line-flash"), 1800);
  }

  /** «//»: comenta o descomenta las líneas seleccionadas. Un campo comentado en un LOAD no se carga. */
  function toggleComment() {
    if (!cm || !canEdit) return;
    const ranges = cm.listSelections();
    let from = Infinity, to = -1;
    for (const r of ranges) { from = Math.min(from, r.anchor.line, r.head.line); to = Math.max(to, r.anchor.line, r.head.line); }
    const idx = []; for (let l = from; l <= to; l++) if (cm.getLine(l).trim()) idx.push(l);
    if (!idx.length) return;
    // Un solo estilo de comentario para todo el script: «--» (SQL). Al descomentar también se quitan los «//» antiguos.
    // Las cabeceras de sección no se tocan.
    const tok = "--";
    const isHead = (t) => /^\s*(\/\/\/\$tab|--\s*#pesta)/i.test(t);
    const reTok = /^(?:--|\/\/)\s?/;
    const allCommented = idx.every((l) => reTok.test(cm.getLine(l).trimStart()) && !isHead(cm.getLine(l)));
    cm.operation(() => {
      for (const l of idx) {
        const text = cm.getLine(l);
        if (isHead(text)) continue;
        const lead = text.match(/^\s*/)[0].length;
        if (allCommented) {
          const m = text.slice(lead).match(reTok);
          cm.replaceRange("", { line: l, ch: lead }, { line: l, ch: lead + m[0].length });
        } else cm.replaceRange(tok + " ", { line: l, ch: lead });
      }
    });
    status.textContent = allCommented ? "Líneas descomentadas: se volverán a cargar." : "Líneas comentadas: los campos comentados no se cargan. Guarda y pulsa Ejecutar script.";
    status.style.color = "";
  }

  $(".ed-tb-left").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    if (act === "find") {
      const sel = cm ? cm.getSelection().trim() : "";
      return openEnvSearch({ appId: ctx.appId, getCode, onJump: jumpToLine, initial: sel.length < 60 ? sel : "" });
    }
    if (!cm) return;
    if (act === "comment") toggleComment();
    if (act === "indent") cm.execCommand("indentMore");
  });
  if (cm) cm.setOption("extraKeys", {
    "Ctrl-F": () => openEnvSearch({ appId: ctx.appId, getCode, onJump: jumpToLine, initial: cm.getSelection().trim().slice(0, 60) }),
    "Ctrl-/": () => toggleComment(),
    "Ctrl-S": () => { if (canEdit) saveScript(); },
  });

  /* ---------------- Guardar / Cargar / Vista previa / Historial ---------------- */
  const runHistory = [];
  mount.querySelector(".ed-tb-right").addEventListener("click", async (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (!act) return;
    if (act === "save") return saveScript();
    if (act === "run") return runNow();
    if (act === "preview") return openWorkflow({ appId: ctx.appId, scriptText: getCode(), onJump: jumpToLine });
    if (act === "historial") return showHistory();
  });

  /** Guardar script = nueva versión (control de versiones en Notas para agente). Pide una descripción del cambio. */
  async function saveScript() {
    let versions = [];
    try { versions = await listScriptVersions(ctx.appId); } catch { /* sin historial todavía */ }
    const head = versions[0];
    // Tablas que el script guardado produce y el texto actual ya no: se retirarán del modelo al ejecutar.
    let leaving = [];
    try {
      const was = producedTables(String((await getScript(ctx.appId)).text || ""));
      const now = new Set(producedTables(getCode()).map((t) => t.toLowerCase()));
      leaving = was.filter((t) => !now.has(t.toLowerCase()));
    } catch { /* sin aviso */ }
    const m = openModal(`<h3>Guardar script</h3>`, `
      <div class="ed-save">
        ${leaving.length ? `<p class="ed-warn-note"><strong>${getCode().trim() ? "Quitaste" : "Vaciaste el script y quitaste"} ${leaving.length === 1 ? "la tabla" : "las tablas"} ${leaving.map((t) => `«${esc(t)}»`).join(", ")} del script:</strong> se retirará${leaving.length === 1 ? "" : "n"} del modelo la próxima vez que ejecutes el script.</p>` : ""}
        <div class="ed-save-line"><span class="ed-save-dot"></span><div><b>${head ? `Nueva versión v${head.version + 1}` : "Primera versión (v1)"}</b>
          <small>${head ? `La v${head.version} (${esc(head.message)}) baja al historial y la nueva queda como principal. Nada se pierde.` : "Se guarda como la versión principal del script."}</small></div></div>
        <label class="ed-field"><span>¿Qué cambiaste? <em>(como un mensaje de commit)</em></span>
          <input id="edSaveMsg" maxlength="300" placeholder="${head ? "Ej.: Comento FECHA RETIRO y renombro CEDULA" : "Ej.: Versión inicial del script"}" /></label>
        <p class="ed-muted">El historial se ve en <a href="notas.html?app=${encodeURIComponent(ctx.appId)}#versiones">Notas para agente → Versiones del script</a>, con el detalle de cada cambio y la opción de restaurar.</p>
      </div>`,
      `<button class="ho-btn" data-close>Cancelar</button><button class="ho-btn primary" id="edSaveOk">Guardar versión</button>`);
    const inp = m.querySelector("#edSaveMsg");
    inp.focus();
    const go = async () => {
      m.querySelector("#edSaveOk").disabled = true;
      try {
        const saved = await putScript(ctx.appId, getCode(), inp.value.trim());
        dirty = false;
        genBadge.textContent = `editado · v${saved.version}`;
        status.textContent = (saved.version_created ? `Guardado como v${saved.version}: ${saved.version_message}` : `Sin cambios: la v${saved.version} ya es igual.`)
          + (saved.warning ? ` Aviso: ${saved.warning}` : "");
        status.style.color = saved.warning ? "#A12D36" : "";
        closeModal();
      } catch (err) {
        m.querySelector("#edSaveOk").disabled = false;
        status.textContent = "No se pudo guardar: " + err.message; status.style.color = "#A12D36";
      }
    };
    m.querySelector("#edSaveOk").addEventListener("click", go);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  }

  /** Ventana de confirmación propia (los `confirm()` del navegador no se ven bien ni se pueden probar). Resuelve true/false. */
  function confirmBox({ title, html, ok = "Aceptar", cancel = "Cancelar", danger = false }) {
    return new Promise((resolve) => {
      const bd = document.createElement("div");
      bd.className = "ed-modal-backdrop";
      bd.innerHTML = `<div class="ed-modal" role="dialog" aria-modal="true"><div class="ed-modal-head"><h3>${esc(title)}</h3><button class="ho-x" data-v="0" aria-label="Cerrar">✕</button></div>
        <div class="ed-modal-body">${html}</div>
        <div class="ed-modal-foot"><button class="ho-btn" data-v="0">${esc(cancel)}</button><button class="ho-btn ${danger ? "danger" : "primary"}" data-v="1">${esc(ok)}</button></div></div>`;
      document.body.appendChild(bd);
      const done = (v) => { document.removeEventListener("keydown", onKey, true); bd.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); done(false); } };
      document.addEventListener("keydown", onKey, true);
      bd.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => done(b.dataset.v === "1")));
      bd.querySelector('[data-v="1"]').focus();
    });
  }

  /**
   * Antes de ejecutar: guarda lo pendiente y, si el script ya no produce tablas que el modelo tiene, lo avisa y pide
   * confirmación (la recarga las retira del modelo, como Qlik). Devuelve false si la persona cancela.
   */
  async function confirmRetire() {
    if (!canEdit) return true;
    blockedMsg = null;
    if (dirty) {
      // Si no se puede guardar, no se ejecuta: ejecutar «lo guardado» sería correr un script distinto del que se ve en pantalla.
      try {
        const sv = await putScript(ctx.appId, getCode(), "Guardado automático al cargar datos");
        dirty = false; genBadge.textContent = `editado · v${sv.version}`;
      } catch (err) { blockedMsg = "No se ejecutó: el script no se pudo guardar. " + err.message; return false; }
    }
    try {
      const o = await listOrphanTables(ctx.appId);
      if (!o.count) return true;
      const names = o.orphans.map((x) => x.name);
      return await confirmBox({
        title: "Se retirarán tablas del modelo",
        html: `<p class="ed-warn-note">${names.length === 1 ? "La tabla" : "Las tablas"} <strong>${names.map((n) => `«${esc(n)}»`).join(", ")}</strong> ya no ${names.length === 1 ? "está" : "están"} en el script.</p>
          <p class="ed-muted">Como en Qlik, ejecutar el script reconstruye el modelo desde lo que el script define: se borrarán sus datos, asociaciones, relaciones y campos calculados. Las tablas que el script sí produce no se tocan. Si no quieres perderlas, cancela y recupera su sección en el historial de versiones.</p>`,
        ok: "Ejecutar y retirar", cancel: "Cancelar", danger: true,
      });
    } catch { return true; }
  }

  const fmtRows = (n) => Number(n || 0).toLocaleString("es-CO");
  let blockedMsg = null;
  async function runNow() {
    if (!(await confirmRetire())) {
      if (blockedMsg) {
        status.textContent = blockedMsg; status.style.color = "#A12D36";
        runHistory.unshift({ at: new Date().toLocaleTimeString("es-CO"), error: blockedMsg, ok: false, log: [blockedMsg] });
        blockedMsg = null;
      } else { status.textContent = "Ejecución cancelada: el script y el modelo no cambiaron."; status.style.color = ""; }
      return;
    }
    // Modal de progreso emergente (adicional a la bandeja inferior .ed-console).
    const prog = openLoadProgress("Ejecución del script de carga");
    setBottom("resultado");
    bottom.innerHTML = `<pre class="ed-console"><span class="log ok">▶ Ejecutando la carga en el motor…</span></pre>`;
    try {
      if (dirty && canEdit) {
        prog.step("Guardando script…");
        const sv = await putScript(ctx.appId, getCode(), "Guardado automático al cargar datos");
        dirty = false; genBadge.textContent = `editado · v${sv.version}`;
        if (sv.version_created) prog.step(`Script guardado como v${sv.version}.`);
      }
      prog.step("Ejecutando la carga en el motor…");
      const result = await runScript(ctx.appId);
      // Volcar cada línea del log del motor como paso (estado reutilizando logClass),
      // y también en la bandeja inferior (no se degrada).
      const log = result.log || [];
      log.forEach((l) => prog.step(l, logClass(l)));
      const lines = log.map((l) => `<span class="log ${logClass(l)}">${esc(l)}</span>`).join("\n");
      bottom.innerHTML = `<pre class="ed-console">${lines}</pre>`;
      let shown = [...(result.tables || [])];
      prog.tables(shown);
      // Tablas big data (Athena) que cargan en segundo plano: una tabla nueva no entra al modelo hasta que termina.
      // El resumen espera esas cargas (con su avance) para no mostrar «2 tablas» cuando el script define 3.
      const jobs = [];
      for (const l of log) {
        const m = String(l).match(/^Tabla (.+?): carga big data en segundo plano.*trabajo ([0-9a-f]{16,})\)/i);
        if (m) jobs.push({ name: m[1], id: m[2] });
      }
      const waitMsgs = [];
      if (jobs.length) {
        const limit = Date.now() + 20 * 60 * 1000;
        const pending = new Map(jobs.map((j) => [j.id, j]));
        while (pending.size && Date.now() < limit) {
          const now = [];
          for (const [id, j] of [...pending]) {
            let st;
            try { st = await getBigLoad(ctx.appId, id); } catch { pending.delete(id); continue; }
            if (st.state === "done") {
              pending.delete(id);
              const card = { table: st.table_name || j.name, rows: st.rows, fields: st.columns, source: "Big data" };
              shown = shown.filter((t) => (t.table || t.name) !== card.table).concat(card);
              prog.tables(shown);
              prog.step(`Tabla ${card.table} lista: ${fmtRows(st.rows)} filas y ${Array.isArray(st.columns) ? st.columns.length : st.columns} campos`, "ok");
            } else if (st.state === "error" || st.state === "cancelled") {
              pending.delete(id);
              waitMsgs.push(`La carga big data de «${j.name}» no terminó: ${st.message || st.state}.`);
              prog.step(`ADVERTENCIA: la carga big data de ${j.name} no terminó: ${st.message || st.state}`, "warn");
            } else now.push(`${j.name}: ${st.step || "en curso"}`);
          }
          if (pending.size) {
            const txt = `Esperando la carga big data en segundo plano · ${now.join(" · ")}`;
            const el = loadModal.querySelector("#lpNowTxt"); if (el) el.textContent = txt;
            await new Promise((r) => setTimeout(r, 3000));
          }
        }
        if (pending.size) waitMsgs.push(`Siguen cargando en segundo plano: ${[...pending.values()].map((j) => j.name).join(", ")}. Aparecerán en el modelo al terminar.`);
      }
      const nTables = shown.length;
      const retired = result.retired || [];
      prog.done(`Modelo reconstruido: ${nTables} ${nTables === 1 ? "tabla cargada" : "tablas cargadas"}.`
        + (retired.length ? ` Tablas retiradas porque ya no están en el script: ${retired.join(", ")}.` : "")
        + (waitMsgs.length ? ` ${waitMsgs.join(" ")}` : ""));
      runHistory.unshift({ at: new Date().toLocaleTimeString("es-CO"), tables: nTables, ok: true, retired, log });
      if (retired.length) { status.textContent = `Tablas retiradas porque ya no están en el script: ${retired.join(", ")}.`; status.style.color = ""; }
    } catch (err) {
      prog.fail(err.message);
      bottom.innerHTML = `<pre class="ed-console"><span class="log err">✖ ${esc(err.message)}</span></pre>`;
      runHistory.unshift({ at: new Date().toLocaleTimeString("es-CO"), error: err.message, ok: false, log: [err.message] });
    }
  }

  async function preview() {
    setBottom("vista");
    bottom.innerHTML = `<div class="ed-bottom-empty">Cargando vista previa del modelo…</div>`;
    try {
      const tables = await listTables(ctx.appId);
      if (!tables.length) { bottom.innerHTML = `<div class="ed-bottom-empty">El modelo está vacío. Sube un archivo o ejecuta el script.</div>`; return; }
      bottom.innerHTML = `<div class="ed-preview">
        <div class="ed-preview-tabs">${tables.map((t, i) => `<button class="ed-pv-tab ${i === 0 ? "active" : ""}" data-t="${i}">${esc(t.name)} <em>(${t.rows})</em></button>`).join("")}</div>
        <div class="ed-preview-body" id="edPvBody"></div></div>`;
      const drawTable = (t) => {
        const cols = t.columns.map((c) => c.name);
        $("#edPvBody").innerHTML = `<table class="ho-table"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead>
          <tbody>${(t.preview || []).slice(0, 12).map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
      };
      drawTable(tables[0]);
      bottom.querySelectorAll(".ed-pv-tab").forEach((b) => b.addEventListener("click", () => {
        bottom.querySelectorAll(".ed-pv-tab").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        drawTable(tables[Number(b.dataset.t)]);
      }));
    } catch (err) { bottom.innerHTML = `<div class="ed-bottom-empty err">${esc(err.message)}</div>`; }
  }

  function showHistory() {
    openModal(`<h3>Historial de ejecuciones</h3>`,
      runHistory.length
        ? `<ul class="ed-hist">${runHistory.map((h, i) => `<li class="${h.ok ? "ok" : "err"}">
            <details ${i === 0 ? "open" : ""}><summary>${esc(h.at)} — ${h.ok ? `OK, ${h.tables} ${h.tables === 1 ? "tabla" : "tablas"}${h.retired?.length ? ` · retiradas del modelo (ya no estaban en el script): ${esc(h.retired.join(", "))}` : ""}` : "Error: " + esc(h.error)}</summary>
            ${(h.log || []).length ? `<pre class="ed-console">${h.log.map((l) => `<span class="log ${logClass(l)}">${esc(l)}</span>`).join("\n")}</pre>` : ""}</details></li>`).join("")}</ul>`
        : `<p class="ed-muted">Aún no has ejecutado el script en esta sesión.</p>`);
  }

  function setBottom() { /* el panel inferior ya no existe: el resultado va al Historial */ }

  /* ---------------- Panel Añadir datos ---------------- */
  // Espacios reales (GET /spaces) a los que pertenece la persona; se cargan al abrir el selector.
  let realSpaces = null;
  $("#edSpaceBtn").addEventListener("click", async () => {
    const pop = $("#edSpacePop");
    pop.hidden = !pop.hidden;
    if (pop.hidden) return;
    if (!realSpaces) {
      pop.innerHTML = `<div class="ed-muted" style="padding:8px">Cargando espacios…</div>`;
      try { realSpaces = await listSpaces(); } catch { realSpaces = []; }
    }
    const current = $("#edSpaceName").textContent;
    const shared = realSpaces.filter((s) => s.type === "shared"), managed = realSpaces.filter((s) => s.type === "managed");
    pop.innerHTML = `<input class="ed-ad-search" id="edSpaceSearch" placeholder="Seleccionar el espacio" />
      <div class="ed-space-group">Espacio personal</div>
      ${spaceRow({ name: "Personal", sub: "Solo yo" }, current)}
      <div class="ed-space-group">Espacios compartidos</div>
      ${shared.map((s) => spaceRow(s, current)).join("") || `<div class="ed-muted" style="padding:4px 8px">Ninguno</div>`}
      <div class="ed-space-group">Espacios gestionados</div>
      ${managed.map((s) => spaceRow(s, current, true)).join("") || `<div class="ed-muted" style="padding:4px 8px">Ninguno</div>`}`;
    pop.querySelectorAll("[data-space]").forEach((r) => r.addEventListener("click", () => {
      $("#edSpaceName").textContent = r.dataset.space;
      pop.hidden = true;
    }));
    pop.querySelector("#edSpaceSearch").addEventListener("input", (ev) => {
      const q = ev.target.value.toLowerCase();
      pop.querySelectorAll("[data-space]").forEach((r) => { r.hidden = !r.dataset.space.toLowerCase().includes(q); });
    });
  });
  function spaceRow(s, current, managed = false) {
    return `<button class="ed-space-row ${s.name === current ? "active" : ""}" data-space="${esc(s.name)}" type="button">
      <span class="ed-space-dot ${managed ? "managed" : ""}"></span>
      <span><strong>${esc(s.name)}</strong>${s.sub ? `<em>${esc(s.sub)}</em>` : ""}</span>
      ${s.name === current ? "✓" : ""}</button>`;
  }

  // Acciones de la conexión DataFiles (delegado: la lista se re-renderiza).
  $("#edConnList").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "selectData") openSelectFile();
    if (act === "insertScript") insertAtCursor(`\n// Selección de datos de DataFiles\nLOAD *\nFROM [lib://DataFiles/archivo.csv]\n(txt, utf8, embedded labels, delimiter is ',', msq);\n`);
    if (act === "newCapsule") window.open("capsulas.html?new=1", "_blank", "noopener");
    if (act === "loadCapsules") openLoadCapsules();
  });
  $("#edConnList").addEventListener("keydown", (e) => {
    const card = e.target.closest(".ed-conn-caps");
    if (card && e.target === card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openLoadCapsules(); }
  });

  /** Guarda lo pendiente del editor antes de que el servidor toque el script (cápsulas, reemplazo de archivos). */
  async function saveIfDirty(message) {
    if (!dirty || !canEdit) return;
    const sv = await putScript(ctx.appId, getCode(), message);
    dirty = false; genBadge.textContent = `editado · v${sv.version}`;
  }

  /** Vuelve a leer el script del servidor (lo que cambió por detrás: bloques de cápsulas, columnas nuevas de un archivo). */
  async function refreshScript() {
    const fresh = await getScript(ctx.appId);
    loadFull(String(fresh.text ?? ""));
    dirty = false;
    genBadge.textContent = fresh.is_custom ? "editado" : "auto-generado";
  }

  /** «Cargar cápsulas»: elige una o varias y las deja como tablas de la app, con su bloque en el script. */
  async function openLoadCapsules() {
    if (!canImport || !ctx.can("capsules:view")) { status.textContent = "Tu rol no permite cargar cápsulas en esta app."; status.style.color = "#A12D36"; return; }
    try { await saveIfDirty("Guardado automático antes de cargar cápsulas"); }
    catch (err) { status.textContent = "No se pudo guardar el script antes de cargar cápsulas: " + err.message; status.style.color = "#A12D36"; return; }
    openCapsulePicker({
      appId: ctx.appId,
      onLoaded: async (r) => {
        try { await refreshScript(); } catch { /* el script se ve al volver a abrir la página */ }
        const bad = r.errors?.length ? ` No se cargó: ${r.errors.map((e) => `${e.capsule} (${e.message})`).join("; ")}.` : "";
        status.textContent = `${r.message}${bad} Las tablas ya están en el modelo; pulsa Ejecutar script para recargar todo.`;
        status.style.color = r.errors?.length ? "#A12D36" : "";
        toast(r.message, r.errors?.length ? "err" : "ok");
      },
    });
  }
  mount.querySelector(".ed-adddata").addEventListener("click", (e) => {
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "createConn") openCreateConn();
    if (act === "includeScript") openIncludeScript();
  });

  /** Sección activa (la del cursor) y la posición del cursor si es del usuario. */
  function activeTarget(text) {
    const secs = parseSections(text);
    const sec = secs[Math.min(activeIdx, secs.length - 1)];
    if (!cm) return { sec: secs[secs.length - 1], cursor: null };
    return { sec, cursor: userCursor ? cur.start + cm.indexFromPos(cm.getCursor()) : null };
  }

  /** Aplica una inserción pura (o un reemplazo de rango) sobre el script entero y deja el cursor al final de lo añadido. */
  function applyEdit(text, from, to, str, caret) {
    loadFull(text.slice(0, from) + str + text.slice(to), { pos: caret });
    userCursor = false;
    markDirty();
  }

  /**
   * Como el editor de carga de Qlik: añade código a la pestaña activa sin tocar nada más. Solo inserta (nunca reemplaza):
   * al final de la pestaña o tras la sentencia donde está el cursor. `atEnd`: al final de todo el script (nuevas pestañas).
   */
  function insertAtCursor(raw, { atEnd = false } = {}) {
    const block = String(raw || "").replace(/^\s+|\s+$/g, "");
    if (!block) return;
    const text = getCode();
    const secs = parseSections(text);
    const hasTab = /^[ \t]*(?:\/\/\/\$tab|--[ \t]*#pesta[ñn]a)/im.test(block);
    const end = atEnd || hasTab;
    const t = end ? { sec: secs[secs.length - 1], cursor: null } : activeTarget(text);
    const p = planInsertion(text, t.sec, t.cursor, block);
    applyEdit(text, p.at, p.at, p.str, p.blockEnd);
  }

  /** La pestaña activa ya tiene código: ¿lo nuevo va debajo o en pestaña(s) nueva(s)? Devuelve "here" | "new" | "cancel". */
  function askWhere(secName, count) {
    return new Promise((resolve) => {
      const bd = document.createElement("div");
      bd.className = "ed-modal-backdrop";
      bd.id = "edAskWhere";
      bd.innerHTML = `<div class="ed-modal" role="dialog" aria-modal="true"><div class="ed-modal-head"><h3>¿Dónde pongo ${count === 1 ? "la tabla" : `las ${count} tablas`}?</h3><button class="ho-x" data-v="cancel" aria-label="Cerrar">✕</button></div>
        <div class="ed-modal-body"><p>La pestaña <strong>«${esc(secName)}»</strong> ya tiene código.</p>
          <p class="ed-muted">«Debajo» añade el bloque de carga al final de esta pestaña. «Pestaña nueva» crea una pestaña por tabla. En los dos casos no se borra nada de lo que ya hay.</p></div>
        <div class="ed-modal-foot"><button class="ho-btn" data-v="cancel">Cancelar</button><button class="ho-btn" data-v="new">Pestaña nueva</button><button class="ho-btn primary" data-v="here">Debajo del script actual</button></div></div>`;
      document.body.appendChild(bd);
      const done = (v) => { document.removeEventListener("keydown", onKey, true); bd.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); done("cancel"); } };
      document.addEventListener("keydown", onKey, true);
      bd.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => done(b.dataset.v)));
      bd.querySelector('[data-v="here"]').focus();
    });
  }

  /** Pregunta qué hacer cuando la tabla ya tiene un bloque en la pestaña. Devuelve "replace" | "append" | "cancel". */
  function askExisting(name, secName) {
    return new Promise((resolve) => {
      const bd = document.createElement("div");
      bd.className = "ed-modal-backdrop";
      bd.id = "edAskExisting";
      bd.innerHTML = `<div class="ed-modal" role="dialog" aria-modal="true"><div class="ed-modal-head"><h3>La tabla ya está en esta pestaña</h3><button class="ho-x" data-v="cancel" aria-label="Cerrar">✕</button></div>
        <div class="ed-modal-body"><p>La pestaña <strong>«${esc(secName)}»</strong> ya tiene un bloque de carga de la tabla <strong>«${esc(name)}»</strong>.</p>
          <p class="ed-muted">Si lo reemplazas solo cambia ese bloque: el resto de la pestaña, las otras pestañas y los bloques de otras tablas quedan igual. La versión anterior queda en el historial.</p></div>
        <div class="ed-modal-foot"><button class="ho-btn" data-v="cancel">No tocar el script</button><button class="ho-btn" data-v="append">Añadir debajo igualmente</button><button class="ho-btn primary" data-v="replace">Reemplazar el bloque</button></div></div>`;
      document.body.appendChild(bd);
      const done = (v) => { document.removeEventListener("keydown", onKey, true); bd.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); done("cancel"); } };
      document.addEventListener("keydown", onKey, true);
      bd.querySelectorAll("[data-v]").forEach((b) => b.addEventListener("click", () => done(b.dataset.v)));
      bd.querySelector('[data-v="replace"]').focus();
    });
  }

  /**
   * Añade el bloque de carga de una tabla al script, como «Insertar script» de Qlik: a la pestaña activa, sin reemplazar ni
   * borrar texto. Si ya hay un bloque de esa tabla en ESA pestaña, pregunta antes de sustituir solo ese bloque. Después guarda
   * una versión en el historial. Devuelve el mensaje para el usuario.
   */
  const addBlock = (scriptText, name, opts) => serial(() => addBlockNow(scriptText, name, opts));
  async function addBlockNow(scriptText, name, { versionMsg } = {}) {
    if (!canEdit) return "Tu rol no permite editar el script.";
    const block = cleanBlock(scriptText);
    if (!block) return "";
    await syncFromServer();
    let text = getCode();
    let t = activeTarget(text);
    let hit = sqlMode() ? findTableBlock(text, name, t.sec.index, t.sec.end) : null;
    let choice = "append";
    if (hit) {
      choice = await askExisting(name, t.sec.name);
      if (choice === "cancel") return `El script no se tocó: la pestaña «${t.sec.name}» ya tiene un bloque de ${name}.`;
      // El usuario pudo mover el cursor o editar mientras decidía: se recalcula.
      text = getCode(); t = activeTarget(text);
      hit = sqlMode() ? findTableBlock(text, name, t.sec.index, t.sec.end) : null;
    }
    let tabNew = null;
    if (hit && choice === "replace") applyEdit(text, hit.start, hit.end, block, hit.start + block.length);
    else {
      // Igual que al cargar (archivos, conexiones, big data, directa): con código en la pestaña, la persona elige dónde va.
      const body = !hit && text.slice(bodyStart(text, t.sec), t.sec.end).trim();
      const place = body ? await askWhere(t.sec.name, 1) : "here";
      if (place === "cancel") return "El script no se tocó.";
      text = getCode(); t = activeTarget(text);
      if (place === "new") {
        tabNew = freeTabName(name);
        insertAtCursor(`${sqlMode() ? "-- #pestaña" : "///$tab"} ${tabNew}\n${block}`, { atEnd: true });
      } else { const p = planInsertion(text, t.sec, t.cursor, block); applyEdit(text, p.at, p.at, p.str, p.blockEnd); }
    }
    const where = `en la pestaña «${tabNew || t.sec.name}»`;
    const did = hit && choice === "replace" ? `Bloque de ${name} reemplazado ${where}` : `Bloque de ${name} añadido ${where} sin tocar el resto`;
    try {
      const sv = await putScript(ctx.appId, getCode(), versionMsg || `Bloque de ${name}`);
      dirty = false; genBadge.textContent = `editado · v${sv.version}`;
      return `${did}; guardado como v${sv.version}.`;
    } catch (e) {
      return `${did}, pero no se pudo guardar la versión (${e.message}). Pulsa Guardar script.`;
    }
  }

  // Las cargas se encolan: dos que terminan a la vez (p. ej. big data en segundo plano y una subida) no se pisan.
  let queue = Promise.resolve();
  function serial(fn) { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; }

  /**
   * Antes de añadir una carga se compara con lo que hay en el servidor: si otra vista, otra ventana o una carga en segundo
   * plano cambió el script (o la app aún usa el auto-generado y han llegado tablas nuevas), se parte de ESE texto y no del
   * que el editor tenía en pantalla. Si la persona tiene cambios sin guardar se respetan (el editor manda).
   */
  async function syncFromServer() {
    if (dirty) return;
    let fresh;
    try { fresh = await getScript(ctx.appId); } catch { return; }
    // Mientras nadie guarde el script, el servidor lo GENERA a partir de las tablas del modelo, y esas ya incluyen la que se
    // acaba de subir: traerlo haría que cada hoja nueva «ya existiera» (misma tabla repetida o pregunta de reemplazo).
    // Solo se parte del servidor cuando hay un script guardado por alguien (otra ventana, carga big data, MCP).
    if (!fresh.is_custom) return;
    const t = String(fresh.text ?? "");
    if (normNl(t) === normNl(getCode())) return;
    loadFull(t);
    genBadge.textContent = fresh.is_custom ? "editado" : "auto-generado";
  }

  /* ---------------- Subida (Seleccionar datos) ---------------- */
  const fileInput = $("#edFileInput");
  function openSelectFile() {
    if (!canImport) { status.textContent = "Tu rol no permite subir datos."; status.style.color = "#A12D36"; return; }
    openModal(`<h3>Seleccionar archivo</h3>`, `
      <div class="ed-sel-path">Ruta: <strong>📁 DataFiles</strong></div>
      <div class="ed-sel-row">
        <input class="ed-ad-search" placeholder="Buscar archivos y carpetas" disabled />
        <select disabled><option>Todos los archivos de datos</option></select>
      </div>
      <div class="q-dropzone" id="edDrop">
        <svg viewBox="0 0 24 24"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/><path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>
        <strong>Suelta un archivo aquí o haz clic para elegirlo</strong>
        <span class="muted">${DATA_FORMATS}</span>
      </div>
      <p class="ed-ad-status" id="edDropStatus"></p>`,
      `<button class="ho-btn" data-close>Cerrar</button>`);
    const drop = modal.querySelector("#edDrop");
    const dstatus = modal.querySelector("#edDropStatus");
    drop.addEventListener("click", () => fileInput.click());
    ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
    ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
    drop.addEventListener("drop", (e) => { const f = e.dataTransfer?.files?.[0]; if (f) doUpload(f, dstatus); });
    fileInput.onchange = (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) doUpload(f, dstatus); };
  }

  async function doUpload(file, dstatus) {
    (dstatus || status).textContent = `Subiendo "${file.name}"…`;
    (dstatus || status).style.color = "";
    try {
      // Si el archivo reemplaza una tabla, el servidor actualiza el script guardado: lo que haya sin guardar se guarda antes.
      await saveIfDirty(`Guardado automático antes de subir ${file.name}`);
      const res = await loadDataFile(ctx.appId, file, { onStatus: (t) => { (dstatus || status).textContent = t; } });
      if (!res) { (dstatus || status).textContent = "Carga cancelada."; return; }
      const tabs = res.items.map((i) => i.table);
      const again = res.items.filter((i) => i.table.replaced);
      const describe = (t) => t.replaced
        ? `Reemplazada «${t.name}» (${t.rows} filas, ${t.columns.length} columnas)${t.columns_added?.length ? `; columna${t.columns_added.length === 1 ? "" : "s"} nueva${t.columns_added.length === 1 ? "" : "s"}: ${t.columns_added.join(", ")}` : ""}${t.columns_removed?.length ? `; ya no viene${t.columns_removed.length === 1 ? "" : "n"}: ${t.columns_removed.join(", ")}` : ""}. El dato anterior quedó respaldado.`
        : `Cargada: ${t.name} (${t.rows} filas, ${t.columns.length} columnas).`;
      let msg = tabs.length === 1 ? describe(tabs[0]) : tabs.map((t) => describe(t)).join(" ");
      const notes = again.flatMap((i) => i.table.script_notes || []);
      if (notes.length) msg += " " + notes.join(" ");
      if (dstatus) dstatus.textContent = msg;
      // Una tabla que ya existía (mismo archivo) la actualiza el servidor, bloque del script incluido: se vuelve a leer el script
      // antes de añadir las demás para no pisar ese cambio.
      if (again.length) { try { await refreshScript(); } catch { /* se ve al reabrir */ } }
      // Una sección de script por tabla nueva (por hoja en un libro), añadida al final sin tocar las que ya existen.
      const entries = res.items.filter((i) => !i.table.replaced).map((i) => ({
        name: i.table.name,
        tab: i.sheet || i.table.name,
        note: i.sheet ? `Origen: ${res.filename} · hoja «${i.sheet}»` : `Origen: ${res.filename}`,
        block: cleanBlock(i.script) ? i.script.split("\n").filter((l) => !/^\s*--\s*(#pesta|Origen)/i.test(l)).join("\n") : fileBlock(i.table.name, i.table.columns),
      }));
      const sm = !entries.length ? "" : await addSections(entries, { versionMsg: `Carga de ${res.filename}: ${tabs.map((t) => t.name).join(", ")}` }).catch((e) => `No se pudo actualizar la carga de datos: ${e.message}`);
      if (sm) msg += " " + sm;
      if (res.errors.length) msg += ` No se cargó: ${res.errors.map((e) => `${e.sheet} (${e.message})`).join("; ")}.`;
      if (dstatus) { dstatus.textContent = msg; dstatus.style.color = res.errors.length ? "#A12D36" : ""; }
      status.textContent = msg;
      status.style.color = res.errors.length ? "#A12D36" : "";
    } catch (err) {
      (dstatus || status).textContent = "Error: " + err.message;
      (dstatus || status).style.color = "#A12D36";
    }
  }

  /* ---------------- Crear conexión (asistente real) ---------------- */
  function openCreateConn() {
    // Al crearla aparece en "Conexiones realizadas" y se abre su selector de datos.
    openConnectionWizard(ctx.appId, connHost, async (created) => {
      await renderConnections();
      const c = allConns.find((x) => x.id === created?.id);
      if (c && (canImport || canEdit)) openDataSelector(c);
    });
  }

  /* ---------------- Conexiones existentes (reales + DataFiles) ---------------- */
  const CONN_LABEL = {};
  Object.values(CONNECTORS).forEach((arr) => arr.forEach((c) => { CONN_LABEL[c.id] = c.name; }));
  let allConns = [];

  async function renderConnections(filter = "") {
    const box = $("#edConnList");
    if (!box) return;
    // "Conexiones realizadas": el stack completo de conexiones del usuario (de
    // cualquier app), no solo las creadas en esta. Al pulsar una se abre el
    // selector de datos con validación de la extracción y script en paralelo.
    let conns = [];
    try { conns = await listAllConnections(); } catch { try { conns = await listConnections(ctx.appId); } catch {} }
    allConns = conns;
    const q = (filter || "").toLowerCase();
    const items = conns.filter((c) => !q || c.name.toLowerCase().includes(q) || (CONN_LABEL[c.connector] || c.connector || "").toLowerCase().includes(q) || (c.app_name || "").toLowerCase().includes(q));
    const dataFilesVisible = !q || "datafiles".includes(q);
    const sub = $("#edConnSub");
    if (sub) sub.textContent = `Conexiones realizadas (${conns.length})`;
    const capsVisible = ctx.can("capsules:view") && (!q || "cápsulas capsulas".includes(q));
    box.innerHTML =
      (capsVisible ? `
      <div class="ed-conn ed-conn-caps" data-act="loadCapsules" tabindex="0" role="button" title="Cargar cápsulas de tu catálogo como tablas de esta app">
        <div class="ed-conn-head">⬭ Cápsulas<span class="ed-conn-kind">Tablas reutilizables</span></div>
        <div class="ed-conn-meta">Elige una o varias y cárgalas aquí, sin ir a la página de Cápsulas</div>
        <div class="ed-conn-actions">
          <button class="ed-conn-act" data-act="loadCapsules" title="Cargar cápsulas" aria-label="Cargar cápsulas">▦</button>
        </div>
      </div>` : "") +
      (dataFilesVisible ? `
      <div class="ed-conn">
        <div class="ed-conn-head">📁 DataFiles<span class="ed-conn-kind">Carpeta</span></div>
        <div class="ed-conn-actions">
          <button class="ed-conn-act" data-act="selectData" title="Seleccionar datos">▦</button>
          <button class="ed-conn-act" data-act="insertScript" title="Insertar script de selección">⎘</button>
          <button class="ed-conn-act" data-act="newCapsule" title="Crear cápsula: guarda una tabla ya preparada para reutilizarla en cualquier app">⬭</button>
        </div>
      </div>` : "") +
      (items.length ? "" : (conns.length ? `<p class="ed-muted ed-conn-empty">Ninguna conexión coincide con “${esc(filter)}”.</p>` : `<p class="ed-muted ed-conn-empty">Aún no hay conexiones. Pulsa <strong>Crear conexión</strong>; aparecerá aquí para seleccionar sus datos.</p>`)) +
      items.map((c) => `
        <div class="ed-conn ed-conn-real" data-conn-id="${esc(c.id)}" tabindex="0" role="button" title="Seleccionar datos de ${esc(c.name)}">
          <div class="ed-conn-head"><span class="cn-ic cn-ic-${esc(connIcon(c.connector))}"></span><span class="ed-conn-name">${esc(c.name)}</span><span class="ed-conn-kind">${esc(CONN_LABEL[c.connector] || c.connector)}</span></div>
          <div class="ed-conn-meta">${esc(connSummary(c))}${c.mine === false ? ` · compartida por ${esc(c.owner_name || "otro usuario")}` : (c.shared_with && c.shared_with.length ? ` · compartida con ${c.shared_with.length}` : "")}</div>
          <div class="ed-conn-actions">
            ${(canImport || canEdit) ? `<button class="ed-conn-act ed-conn-load-btn" data-conn-sel="${esc(c.id)}" title="Seleccionar y cargar datos">▦</button>` : ""}
            <button class="ed-conn-act" data-conn-sel="${esc(c.id)}" data-only-script="1" title="Validar e insertar script de carga">⎘</button>
            ${c.mine === false ? "" : `<button class="ed-conn-act" data-conn-del="${esc(c.id)}" title="Eliminar conexión">🗑</button>`}
          </div>
        </div>`).join("");

    box.querySelectorAll("[data-conn-del]").forEach((b) => b.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const id = b.dataset.connDel;
      const c = items.find((x) => x.id === id);
      if (!confirm(`¿Eliminar la conexión "${c?.name || id}"? Dejará de estar disponible para ti y para quienes la compartiste.`)) return;
      try { await deleteConnectionGlobal(id); renderConnections(filter); } catch (e) { alert(e.message); }
    }));
    box.querySelectorAll("[data-conn-sel]").forEach((b) => b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const c = items.find((x) => x.id === b.dataset.connSel);
      if (c) openDataSelector(c, filter);
    }));
    box.querySelectorAll(".ed-conn-real").forEach((card) => {
      const open = () => { const c = items.find((x) => x.id === card.dataset.connId); if (c) openDataSelector(c, filter); };
      card.addEventListener("click", open);
      card.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } });
    });
  }

  function connSummary(c) {
    const cfg = c.config || {};
    if (c.connector === "athena") return [cfg.database, cfg.workgroup, cfg.awsRegion].filter(Boolean).join(" · ");
    if (c.connector === "s3") return ["s3://" + (cfg.bucket || ""), cfg.prefix].filter(Boolean).join("/");
    if (c.connector === "onedrive" || c.connector === "sharepoint") return [cfg.siteUrl || cfg.accountUpn || cfg.userPrincipalName || cfg.driveId, cfg.folder].filter(Boolean).join(" › ");
    if (cfg.host) return `${cfg.host}${cfg.port ? ":" + cfg.port : ""}${cfg.database ? "/" + cfg.database : ""}`;
    return cfg.url || cfg.dsn || c.space || "";
  }

  /* ---------------- Selector de datos de una conexión realizada ----------------
     Ventana emergente estilo Power Query (js/data-selector.js): explorador,
     extracción Todo / Parcial / Muestra, vista previa transformada, Transformar
     (quitar/renombrar/tipos/nulos/calculadas/filtro), Ver script y Editar script.
     "Ejecutar script" trae la tabla al modelo y deja el código en el editor. */
  function openDataSelector(conn, filter) {
    openDataSelectorModal(conn, {
      openModal, closeModal,
      canLoad: canImport || canEdit,
      label: (c) => CONN_LABEL[c] || c,
      icon: connIcon,
      insertScript: async (script, name) => {
        const msg = await addBlock(script, name, { versionMsg: `Insertar script de ${name}` });
        status.textContent = `${msg} Pulsa Ejecutar script para traer los datos.`.trim();
        status.style.color = "";
      },
      load: (c, params) => doLoadConnection(c, params, filter),
      loadMany: (c, list) => doLoadConnections(c, list, filter),
    });
  }

  /** Big data: la tabla completa llega por segmentos en segundo plano; aquí se sigue su avance. */
  async function bigLoadOne(conn, params, prog) {
    const fmtN = (n) => Number(n || 0).toLocaleString("es-CO");
    const fmtMB = (b) => `${(Number(b || 0) / 1048576).toLocaleString("es-CO", { maximumFractionDigits: 1 })} MB`;
    prog.step(`Big data: ${params.query ? "consulta SQL" : params.table} completa, por segmentos y sin límite de filas.`);
    const job = await startBigLoad(ctx.appId, conn.id, params);
    const live = prog.step("En cola…");
    let closedNoted = false;
    while (true) {
      await new Promise((r) => setTimeout(r, 3000));
      const modalOpen = !loadModal.hidden;
      if (!modalOpen && !closedNoted) {
        closedNoted = true;
        status.textContent = `La carga big data de ${job.table_name} sigue en segundo plano; el script se actualizará al terminar.`;
        status.style.color = "";
      }
      const j = await getBigLoad(ctx.appId, job.id);
      if (modalOpen) {
        const txt = j.segments_total ? `${j.step} · ${fmtMB(j.bytes)}` : j.step;
        live.textContent = txt;
        const now = loadModal.querySelector("#lpNowTxt");
        if (now) now.textContent = txt;
      }
      if (j.state === "done") {
        if (modalOpen && !loadModal.hidden) prog.step(`${fmtN(j.rows)} filas en ${fmtN(j.segments_total)} segmentos (${fmtMB(j.bytes)}).`, "ok");
        return { name: j.table_name, rows: j.rows, fields: j.columns, script: j.script, message: `${j.message} Los gráficos se calculan sobre todas las filas.`, kind: "big" };
      }
      if (j.state === "error" || j.state === "cancelled") throw new Error(j.message || "La carga no se completó.");
    }
  }

  /**
   * Deja en la Carga de datos la sentencia real de una carga big data o directa terminada (sin LIMIT, marcada #bigdata),
   * en su propia sección y guardada como versión nueva.
   */
  /**
   * Carga de datos → script: cada tabla cargada queda en SU PROPIA sección (pestaña) al final del script, sin tocar las
   * secciones que ya existen (solo se añade texto). `entries`: [{name (tabla), tab (nombre de la pestaña), note?, block}].
   * Si la tabla ya tiene un bloque de carga en alguna sección, pregunta: reemplazar solo ese bloque, añadir otra sección
   * igualmente o no tocar el script. Al final guarda UNA versión nueva en el historial. Devuelve el mensaje para la persona.
   */
  /** Nombre libre para una pestaña nueva de la tabla `name` (o `wanted`): «Ventas», «Ventas (2)»… */
  function freeTabName(name, wanted) {
    const used = new Set(parseSections(getCode()).map((s) => s.name.toLowerCase()));
    let tab = String(wanted || name).replace(/\s+/g, " ").trim() || String(name), n = 2;
    // Dos libros pueden traer una hoja con el mismo nombre: la segunda pestaña se llama como su tabla («Libro2_Datos»).
    if (used.has(tab.toLowerCase()) && !used.has(String(name).toLowerCase())) tab = String(name);
    const base = tab;
    while (used.has(tab.toLowerCase())) tab = `${base} (${n++})`;
    return tab;
  }

  const addSections = (entries, opts) => serial(() => addSectionsNow(entries, opts));
  async function addSectionsNow(entries, { versionMsg } = {}) {
    if (!canEdit) return "Tu rol no permite editar el script.";
    await syncFromServer();
    const added = [], replaced = [], skipped = [], here = [];
    // Dónde va lo cargado: una pestaña vacía se llena sin crear otra; con código, la persona elige (pestaña nueva o debajo).
    const t0 = activeTarget(getCode());
    const body0 = getCode().slice(bodyStart(getCode(), t0.sec), t0.sec.end).trim();
    let mode = body0 ? await askWhere(t0.sec.name, entries.length) : "here";
    if (mode === "cancel") return "El script no se tocó.";
    for (const e of entries) {
      const block = cleanBlock(e.block);
      if (!block) continue;
      let text = getCode();
      let hit = findTableBlock(text, e.name, 0, text.length);
      if (hit) {
        const choice = await askExisting(e.name, sectionAt(text, hit.start).name);
        if (choice === "cancel") { skipped.push(e.name); continue; }
        if (choice === "replace") {
          // El usuario pudo editar mientras decidía: se recalcula el rango.
          text = getCode(); hit = findTableBlock(text, e.name, 0, text.length);
          if (hit) { applyEdit(text, hit.start, hit.end, block, hit.start + block.length); replaced.push(e.name); continue; }
        }
      }
      if (mode === "here") {
        // Debajo del código de la pestaña activa (o dentro de ella si está vacía), sin crear pestañas.
        text = getCode();
        const sec = parseSections(text).find((s) => s.name === t0.sec.name && s.index >= t0.sec.index) || activeTarget(text).sec;
        const p = planInsertion(text, sec, null, `${e.note ? `-- ${e.note}\n` : ""}${block}`);
        applyEdit(text, p.at, p.at, p.str, p.blockEnd);
        here.push(e.name);
        continue;
      }
      const tab = freeTabName(e.name, e.tab);
      insertAtCursor(`-- #pestaña ${tab}\n${e.note ? `-- ${e.note}\n` : ""}${block}`, { atEnd: true });
      added.push(tab);
    }
    if (!added.length && !replaced.length && !here.length) return skipped.length ? `El script no se tocó: ${skipped.join(", ")} ya tenía${skipped.length > 1 ? "n" : ""} bloque de carga.` : "";
    const did = [here.length ? `Añadido en la pestaña «${t0.sec.name}»: ${here.join(", ")}` : "",
      added.length ? `${added.length === 1 ? "Sección" : "Secciones"} nueva${added.length === 1 ? "" : "s"}: ${added.map((t) => `«${t}»`).join(", ")}` : "",
      replaced.length ? `bloque${replaced.length > 1 ? "s" : ""} reemplazado${replaced.length > 1 ? "s" : ""}: ${replaced.join(", ")}` : ""].filter(Boolean).join(" · ");
    try {
      const sv = await putScript(ctx.appId, getCode(), versionMsg || `Carga de ${[...added, ...replaced].join(", ")}`);
      dirty = false; genBadge.textContent = `editado · v${sv.version}`;
      return `${did}. Las demás secciones no se tocaron; guardado como v${sv.version}.`;
    } catch (err) {
      return `${did}, pero no se pudo guardar la versión (${err.message}). Pulsa Guardar script.`;
    }
  }

  /** Bloque de carga de una tabla de archivo (CSV/TXT sin hojas): lo mismo que escribe el script generado. */
  const sqlId = (n) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(n) ? n : `"${String(n).replace(/"/g, '""')}"`);
  /** Con la lista de campos reales escribe cada uno (la tabla es lo que dice el script); sin ella, `*`. */
  const fileBlock = (name, columns = []) => {
    const cols = (columns || []).map((c) => (typeof c === "string" ? c : c?.name)).filter(Boolean);
    return `CREATE TABLE ${sqlId(name)} AS\nSELECT${cols.length ? `\n    ${cols.map(sqlId).join(",\n    ")}\n` : " *\n"}FROM read_file('lib://DataFiles/${name.replace(/'/g, "''")}.csv');`;
  };

  async function syncBigScript(j, kind = "big") {
    const name = j.table_name;
    const label = kind === "direct" ? "consulta directa" : "big data";
    if (!j.script) return "";
    return addSections([{ name, tab: name, block: j.script }], { versionMsg: `Carga en ${label} de ${name}` });
  }

  /** Trae UNA tabla de la conexión (según su modo) y devuelve {name, rows, fields, script, message, kind, ...} o lanza Error. */
  async function loadOneTable(conn, params, prog) {
    if (params.mode === "big") return bigLoadOne(conn, params, prog);
    prog.step(`Conectando con «${conn.name}»…`);
    const modeTxt = params.mode === "direct" ? "consulta directa: solo el esquema, sin descargar filas" : params.mode === "all" ? "todas las filas" : params.mode === "sample" ? `muestra aleatoria de ${params.limit} filas` : params.limit ? `primeras ${params.limit} filas` : "";
    prog.step((params.query ? "Ejecutando la consulta SQL en la fuente" : `Extrayendo ${params.table || params.key || "datos"}`) + (modeTxt ? ` (${modeTxt})…` : "…"));
    const r = await loadConnection(ctx.appId, conn.id, params);
    // El mensaje incluye el error real del backend (AWS/JDBC).
    if (!r || r.ok === false) throw new Error((r && r.message) || "No se pudieron cargar los datos.");
    const t = r.table || {};
    if (params.transform) prog.step(`Transformaciones aplicadas: ${r.rowsExtracted ?? "?"} filas extraídas → ${t.rows} cargadas.`, "ok");
    (r.warnings || []).forEach((w) => prog.step(w, "warn"));
    prog.step(r.direct ? "Registrando el esquema en el modelo (sin descargar filas)…" : "Materializando la tabla en el modelo…", "ok");
    return {
      name: t.name, rows: t.rows, rows_known: t.rows_known, fields: t.columns || t.fields || [], script: r.script,
      message: r.direct ? `${r.message} Cada objeto de la hoja consultará Athena (con caché).` : `${r.message}`,
      kind: r.direct ? "direct" : "normal", mode: params.mode,
    };
  }

  /**
   * Confirmar carga desde una conexión: trae cada tabla elegida (una detrás de otra) y deja UNA sección de script por
   * tabla. Una tabla que falla no frena a las demás; el resumen dice cuáles no se cargaron.
   */
  async function doLoadConnections(conn, paramsList, filter) {
    const many = paramsList.length > 1;
    const prog = openLoadProgress(many ? `Carga desde “${conn.name}” · ${paramsList.length} tablas` : `Carga desde “${conn.name}”`);
    const done = [], failed = [];
    for (const [i, params] of paramsList.entries()) {
      const label = params.query ? "consulta SQL" : params.table || params.key || `tabla ${i + 1}`;
      if (many) prog.step(`Tabla ${i + 1} de ${paramsList.length}: ${label}`);
      try { done.push(await loadOneTable(conn, params, prog)); }
      catch (err) { failed.push({ label, message: err.message }); prog.step(`${label}: ${err.message}`, "warn"); }
    }
    if (!done.length) { prog.fail(failed.map((f) => (many ? `${f.label}: ` : "") + f.message).join(" · ") || "No se cargó ninguna tabla."); return; }
    try {
      prog.tables(done.map((d) => ({ table: d.name, rows: d.rows, rows_known: d.rows_known, mode: d.kind === "direct" ? "direct" : "", fields: d.fields, source: d.kind === "direct" ? "Consulta directa" : conn.name })));
      const entries = done.filter((d) => d.script).map((d) => ({ name: d.name, tab: d.name, block: d.script }));
      const versionMsg = `Carga desde ${conn.name}: ${done.map((d) => d.name).join(", ")}`;
      const msg = entries.length ? await addSections(entries, { versionMsg }).catch((e) => `No se pudo actualizar la carga de datos: ${e.message}`) : "";
      if (msg) prog.step(msg, "ok");
      failed.forEach((f) => prog.step(`No se cargó ${f.label}: ${f.message}`, "warn"));
      const last = done.length === 1 ? done[0].message : `${done.length} tablas cargadas desde «${conn.name}».`;
      prog.done(`${last}${failed.length ? ` No se cargó: ${failed.map((f) => f.label).join(", ")}.` : ""} Siguiente paso: limpia los datos en Preparar datos y luego relaciónalos en Modelado de datos.`);
      status.textContent = `${last}${msg ? " " + msg : ""}`;
      status.style.color = failed.length ? "#A12D36" : "var(--q-green-dark, #123B4A)";
    } catch (err) {
      prog.fail(err.message);
    }
    renderConnections(filter);
  }
  const doLoadConnection = (conn, params, filter) => doLoadConnections(conn, [params], filter);

  function connIcon(id) {
    for (const arr of Object.values(CONNECTORS)) { const c = arr.find((x) => x.id === id); if (c) return c.icon; }
    return "db";
  }

  /* ---------------- Incluir script ---------------- */
  function openIncludeScript() {
    const tpl = sqlMode()
      ? `\n-- #pestaña Transform\n-- Ejemplo de transformación en SQL (quita los «--» y ajústalo):\n-- CREATE TABLE ventas AS\n-- SELECT\n--     cedula,\n--     UPPER(sucursal) AS sucursal,\n--     CASE WHEN probabilidad_retiro > 0.9 THEN 'Muy alto' ELSE 'Otro' END AS categoria_riesgo\n-- FROM (\n--     SELECT * FROM esquema.tabla\n-- ) AS origen\n-- WHERE cedula IS NOT NULL;\n`
      : `\n///$tab Transform\n// Transforma una tabla existente (edítala y pulsa Ejecutar script)\n// QVD_Ejemplo:\n// LOAD\n//   [cedula] AS [cedula],\n//   Upper([Sucursal]) AS [Sucursal],\n//   If([probabilidad_retiro] > 0.9, 'Muy Alto', 'Otro') AS [CategoriaRiesgo]\n// RESIDENT RAW_Ejemplo;\n`;
    insertAtCursor(tpl, { atEnd: true }); // pestaña nueva: al final del script, sin partir la pestaña donde esté el cursor
    status.textContent = "Plantilla de script insertada. Ajústala y pulsa Ejecutar script.";
    status.style.color = "";
  }

  // Buscador de conexiones (filtra DataFiles + conexiones reales).
  $("#edConnSearch")?.addEventListener("input", (e) => renderConnections(e.target.value));

  // Render inicial de la lista de conexiones (DataFiles + guardadas).
  renderConnections();

  /* ---------------- Estrellita (asistente IA · ingeniero de datos) ---------------- */
  const unmountStar = mountEstrellita({
    appId: ctx.appId,
    persona: "ingeniero de datos",
    title: "Ingeniero de datos",
    greeting: "Soy tu ingeniero de datos. Cargo tus tablas y te propongo un modelo (estrella/copo/araña), llaves PK/FK y el script de carga en SQL. ¿Qué modelamos?",
    sendFn: aiModelar,
    buildContext: async () => {
      let tablas = [];
      try {
        const tables = await listTables(ctx.appId);
        tablas = (tables || []).map((t) => ({
          name: t.name,
          rows: t.rows,
          columns: (t.columns || []).map((c) => ({
            name: c.name, type: c.type, null_count: c.null_count, distinct_count: c.distinct_count,
          })),
        }));
      } catch {}
      return { tablas };
    },
    // EJECUTOR del plan del ingeniero: aplicar el script de carga (FEAT-002).
    onAction: async (action) => {
      if (!action || action.kind !== "apply-script" || typeof action.script !== "string" || !action.script.trim()) {
        return "No había un script que aplicar.";
      }
      const script = action.script;
      const current = getCode();
      const hasContent = (current && current.trim().length > 0) || dirty;
      let feedback;
      if (hasContent) {
        const replace = confirm("El editor ya tiene contenido. ¿Reemplazarlo por el script del asistente?\n\nAceptar = Reemplazar · Cancelar = Insertar en el cursor");
        if (replace) { setCode(script); markDirty(); renderSectionList(); feedback = "Reemplacé el script del editor."; }
        else { insertAtCursor(script); feedback = "Inserté el script en el cursor."; }
      } else {
        setCode(script); markDirty(); renderSectionList();
        feedback = "Puse el script en el editor.";
      }
      if (confirm("¿Ejecutar el script ahora?")) {
        try { await runNow(); feedback += " Lancé la carga de datos."; }
        catch { feedback += " No se pudo lanzar la carga."; }
      }
      return feedback;
    },
  });

  /* ---------------- Modal de progreso de carga (FEAT-002) ----------------
     Modal emergente "Cargando…" con pasos/log en vivo, estética de marca
     (azul empresarial #123B4A). Devuelve un controlador {step, done, fail}. */
  function openLoadProgress(title) {
    // Pipeline visual: Preparar → Conectar → Traer datos → Modelo listo. Las tablas aparecen como tarjetas
    // con sus filas contando; el registro técnico queda plegado en «Ver detalle».
    const STAGES = [["prep", "Preparar", "M4 7h16M4 12h10M4 17h7"], ["conn", "Conectar", "M7 12h10M4 9v6M20 9v6M10 7l-3 5 3 5M14 7l3 5-3 5"],
      ["pull", "Traer datos", "M12 4v12M7 11l5 5 5-5M5 20h14"], ["model", "Modelo listo", "M5 12l4 4 10-10"]];
    const t0 = performance.now();
    loadModal.innerHTML = `
      <div class="ed-modal lp" role="dialog" aria-modal="true" aria-label="Carga de datos">
        <div class="lp-aurora" aria-hidden="true"></div>
        <header class="lp-head">
          <div class="lp-orb" id="lpOrb" aria-hidden="true"><i></i><i></i><i></i><svg viewBox="0 0 24 24"><path d="M12 3c4.4 0 8 1.6 8 3.5S16.4 10 12 10 4 8.4 4 6.5 7.6 3 12 3z"/><path d="M4 6.5v11C4 19.4 7.6 21 12 21s8-1.6 8-3.5v-11M4 12c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5"/></svg></div>
          <div class="lp-htxt"><h3 id="lpTitle">Cargando tus datos</h3><p>${esc(String(title || "Carga de datos").replace(/^Ejecución del script de carga$/, "Carga de datos").replace(/^Carga desde /, "Desde "))}</p></div>
          <span class="lp-time" id="lpTime">0,0 s</span>
          <button class="lp-x" id="lpX" hidden aria-label="Cerrar">✕</button>
        </header>
        <ol class="lp-pipe" id="lpPipe">${STAGES.map(([id, l, d], i) => `<li data-st="${id}" class="${i === 0 ? "on" : ""}">
          <span class="lp-node"><svg viewBox="0 0 24 24"><path d="${d}"/></svg></span><b>${l}</b>${i < STAGES.length - 1 ? '<i class="lp-wire"><em></em></i>' : ""}</li>`).join("")}</ol>
        <div class="lp-now" id="lpNow"><span class="lp-dot"></span><span id="lpNowTxt">Preparando…</span></div>
        <div class="lp-tables" id="lpTables"></div>
        <div class="lp-result" id="lpResult" hidden></div>
        <details class="lp-log"><summary>Ver detalle técnico <em id="lpLogN">0</em></summary><ol id="lpLog"></ol></details>
        <footer class="lp-foot" id="lpFoot"><button class="ho-btn" id="lpClose" disabled>Cerrar</button></footer>
      </div>`;
    loadModal.hidden = false;
    const $l = (s) => loadModal.querySelector(s);
    const timer = setInterval(() => { const e = $l("#lpTime"); if (e) e.textContent = `${((performance.now() - t0) / 1000).toLocaleString("es-CO", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`; }, 100);
    const warns = [];
    let stage = 0;
    const setStage = (n, state = "") => {
      stage = Math.max(stage, n);
      loadModal.querySelectorAll("#lpPipe li").forEach((li, i) => {
        li.classList.toggle("done", i < stage || state === "done");
        li.classList.toggle("on", i === stage && state !== "done");
        li.classList.toggle("err", i === stage && state === "err");
      });
    };
    // Mensajes del motor → lenguaje humano y etapa del pipeline.
    const human = (t) => String(t)
      .replace(/^LIB CONNECT TO '([^']+)'\s*(→|…)?\s*(extrayendo\s*)?/i, (_, c, __, x) => `Conectando con «${c}»${x ? " y trayendo " : "…"}`)
      .replace(/^LOAD\s+([^:]+):\s*/i, "Tabla $1 lista: ")
      .replace(/LIB CONNECT \+ SQL SELECT/g, "la tabla nueva")
      .replace(/^Reconstruyendo el modelo desde las tablas cargadas…/, "Preparando la carga del modelo…");
    const stageOf = (t) => /conectando|consulta|extrayendo|trayendo/i.test(t) ? 1 : /tabla .* lista|materializando|transformaciones/i.test(t) ? 2 : /guardando|preparando|script/i.test(t) ? 0 : -1;
    const tableCard = (name, rows, fields, source, max, direct = false, known = true) => `<article class="lp-tcard" style="--p:${Math.max(4, Math.round((rows / Math.max(1, max)) * 100))}%">
        <header><span class="lp-tico">▦</span><b title="${esc(name)}">${esc(name)}</b>${source ? `<em>${esc(source)}</em>` : ""}</header>
        <div class="lp-tnum">${direct && !known ? `<span>filas sin contar ·</span>` : `<strong data-to="${rows}">0</strong><span>${direct ? "filas en origen" : "filas"}</span>`}<strong class="sm">${fields}</strong><span>campos</span></div>
        <i class="lp-tbar"><i></i></i></article>`;
    const countUp = (root) => root.querySelectorAll("[data-to]").forEach((el) => {
      const to = Number(el.dataset.to) || 0, s = performance.now();
      const run = (n) => { const k = Math.min(1, (n - s) / 900), e = 1 - Math.pow(1 - k, 3); el.textContent = Math.round(to * e).toLocaleString("es-CO"); if (k < 1) requestAnimationFrame(run); };
      requestAnimationFrame(run);
    });
    const seenTables = new Map();
    const close = () => { clearInterval(timer); loadModal.hidden = true; loadModal.innerHTML = ""; };
    const finish = (ok) => {
      clearInterval(timer);
      $l("#lpOrb").classList.add(ok ? "ok" : "bad");
      $l("#lpNow").hidden = true;
      const b = $l("#lpClose"); b.disabled = false; b.addEventListener("click", close);
      const x = $l("#lpX"); x.hidden = false; x.addEventListener("click", close);
      const onKey = (e) => { if (e.key === "Escape" && !loadModal.hidden) { close(); document.removeEventListener("keydown", onKey); } };
      document.addEventListener("keydown", onKey);
    };
    const api = {
      /** Añade un paso. estado: '' | 'ok' | 'warn' | 'err'. */
      step(text, estado = "") {
        const t = human(text);
        const li = document.createElement("li");
        li.className = estado || logClass(t) || "";
        li.textContent = t;
        $l("#lpLog").appendChild(li);
        $l("#lpLogN").textContent = String($l("#lpLog").children.length);
        if (/^ADVERTENCIA/i.test(t) || estado === "warn") { warns.push(t.replace(/^ADVERTENCIA:\s*/i, "")); return li; }
        const m = t.match(/^Tabla (.+?) lista:\s*([\d.]+) filas y (\d+) campos/i) || t.match(/^Tabla (.+?) lista:\s*([\d.]+) filas, (\d+) campos/i);
        if (m) { seenTables.set(m[1], { rows: Number(m[2].replace(/\./g, "")), fields: Number(m[3]) }); setStage(2); }
        const sg = stageOf(t);
        if (sg >= 0) setStage(sg);
        if (!/^\s*·/.test(t) && !/^Carga completa/i.test(t)) $l("#lpNowTxt").textContent = t;
        return li;
      },
      /** Tarjetas de tablas con su origen (opcional; si no, se usan las vistas en el registro). */
      tables(list) {
        const arr = (list || []).map((x) => ({ name: x.table || x.name, rows: Number(x.rows) || 0, fields: Array.isArray(x.fields) ? x.fields.length : Number(x.fields) || 0, source: x.source && x.source !== "archivo" ? x.source : x.source === "archivo" ? "Archivo" : "", direct: x.mode === "direct" || /^Consulta directa/.test(x.source || ""), known: x.rows_known !== false }));
        const max = Math.max(1, ...arr.map((x) => x.rows));
        const host = $l("#lpTables");
        host.innerHTML = arr.map((x) => tableCard(x.name, x.rows, x.fields, x.source, max, x.direct, x.known)).join("");
        countUp(host);
      },
      /** Éxito: resumen grande con lo que quedó en el modelo y accesos directos. */
      done(resumen) {
        setStage(3, "done");
        $l("#lpTitle").textContent = warns.length ? "Datos cargados con avisos" : "Tus datos están listos";
        const host = $l("#lpTables");
        if (!host.children.length && seenTables.size) api.tables([...seenTables].map(([name, v]) => ({ name, ...v })));
        const cards = [...host.querySelectorAll(".lp-tcard")];
        const rows = cards.reduce((a, c) => a + (Number(c.querySelector("[data-to]")?.dataset.to) || 0), 0);
        const fields = cards.reduce((a, c) => a + (Number(c.querySelector(".sm").textContent) || 0), 0);
        const secs = ((performance.now() - t0) / 1000).toLocaleString("es-CO", { maximumFractionDigits: 1 });
        const r = $l("#lpResult");
        r.hidden = false;
        r.className = `lp-result ok${warns.length ? " warn" : ""}`;
        r.innerHTML = `${cards.length ? `<div class="lp-stats"><div><b data-to="${cards.length}">0</b><span>${cards.length === 1 ? "tabla" : "tablas"}</span></div>
            <div><b data-to="${rows}">0</b><span>filas</span></div><div><b data-to="${fields}">0</b><span>campos</span></div><div><b>${secs} s</b><span>duración</span></div></div>` : ""}
          <p>${esc(String(resumen || "Carga completada.").replace(/^Modelo reconstruido:\s*/, "Modelo actualizado: "))}</p>
          ${warns.length ? `<ul class="lp-warns">${warns.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}`;
        countUp(r);
        $l("#lpFoot").insertAdjacentHTML("afterbegin", `<a class="ho-btn ghost" href="#datos" data-go>Ver tablas y campos</a><a class="ho-btn ghost" href="#preparar" data-go>Preparar datos</a><a class="ho-btn ghost" href="#modelo" data-go>Modelado de datos</a><span class="lp-sp"></span>`);
        loadModal.querySelectorAll("[data-go]").forEach((a) => a.addEventListener("click", close));
        $l("#lpClose").classList.add("primary");
        finish(true);
      },
      /** Fallo: lo dice claro y deja el detalle a mano. */
      fail(mensajeError) {
        setStage(stage, "err");
        $l("#lpTitle").textContent = "La carga no se completó";
        const r = $l("#lpResult");
        r.hidden = false; r.className = "lp-result err";
        r.innerHTML = `<p><b>Qué pasó:</b> ${esc(human(mensajeError || "La carga falló."))}</p><p class="lp-hint">Los datos anteriores se conservan. Revisa el detalle técnico o la conexión e inténtalo de nuevo.</p>`;
        $l(".lp-log").open = true;
        finish(false);
      },
    };
    return api;
  }

  /* ---------------- Modal genérico ---------------- */
  function openModal(headHtml, bodyHtml, footHtml = `<button class="ho-btn" data-close>Cerrar</button>`) {
    modal.innerHTML = `<div class="ed-modal"><div class="ed-modal-head">${headHtml}<button class="ho-x" data-close>✕</button></div>
      <div class="ed-modal-body">${bodyHtml}</div><div class="ed-modal-foot">${footHtml}</div></div>`;
    modal.hidden = false;
    modal.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", closeModal));
    modal.addEventListener("pointerdown", (e) => { if (e.target === modal) closeModal(); }, { once: true });
    return modal;
  }
  function closeModal() { modal.hidden = true; modal.innerHTML = ""; }

  // Adaptador para el asistente de conexiones (js/connections.js).
  const connHost = {
    get space() { return $("#edSpaceName")?.textContent || ctx.app?.space_name || "Personal"; },
    openModal: (title, body, foot) => openModal(`<h3>${esc(title)}</h3>`, body, foot),
    closeModal,
    toast: (msg) => { status.textContent = msg; status.style.color = "var(--q-green-dark, #123B4A)"; },
  };

  document.addEventListener("click", (e) => {
    const pop = $("#edSpacePop");
    if (pop && !pop.hidden && !$(".ed-space").contains(e.target)) pop.hidden = true;
  });

  return () => { try { cm?.toTextArea(); } catch {} try { unmountStar(); } catch {} modal.remove(); loadModal.remove(); };
}
