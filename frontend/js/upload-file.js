// upload-file.js — reglas de subida de archivos de datos (formatos y tamaño) y, para libros de Excel, la ventana
// «Seleccionar datos» donde se eligen las hojas a cargar (todas las del libro, con casillas) y la fila de encabezados de
// cada una, como en Qlik. Solo es carga: aquí no se transforma nada (eso es de «Preparar datos»).
// Lo comparten el Gestor de datos y el editor de carga, para que ambos acepten y rechacen lo mismo.
//
// El tamaño máximo (1 GB por archivo) también lo impone el servidor; aquí se avisa antes de subir nada.

import { uploadTable, inspectWorkbook, inspectWorkbookSheet, discardWorkbook, loadWorkbookSheets, appStorage } from "./api.js";

export const MAX_UPLOAD_BYTES = 1024 ** 3;     // 1 GB por archivo
export const MAX_XLS_BYTES = 50 * 1024 ** 2;   // .xls antiguo: el servidor no lo puede leer por partes
/** Valor del atributo `accept` de los <input type="file"> de datos. */
export const DATA_ACCEPT = ".xlsx,.xlsm,.xlsb,.xls,.csv,.tsv,.txt";
/** Texto para mostrar en las zonas de arrastre. */
export const DATA_FORMATS = ".xlsx, .xlsm, .xlsb, .xls, .csv · hasta 1 GB";

const SUPPORTED = /\.(xlsx|xlsm|xlsb|xls|csv|tsv|txt)$/i;
export const isExcel = (name) => /\.(xlsx|xlsm|xls|xlsb)$/i.test(name || "");

export function fmtBytes(n) {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/** Mensaje de error si el archivo no se puede subir; cadena vacía si está bien. `max` permite un tope menor (cápsulas). */
export function checkDataFile(file, { max = MAX_UPLOAD_BYTES, formats = SUPPORTED } = {}) {
  if (!file) return "Elige un archivo.";
  const name = file.name || "";
  if (!formats.test(name)) return `Formato no soportado: «${name}». Usa Excel (.xlsx, .xlsm, .xlsb, .xls) o texto (.csv, .tsv, .txt).`;
  if (file.size === 0) return `«${name}» está vacío.`;
  if (file.size > max) {
    const lim = max >= 1024 ** 3 ? "1 GB" : fmtBytes(max);
    return `«${name}» pesa ${fmtBytes(file.size)} y el límite es ${lim} por archivo. Divídelo o quita columnas que no necesites.`;
  }
  if (/\.xls$/i.test(name) && file.size > MAX_XLS_BYTES) {
    return `«${name}» pesa ${fmtBytes(file.size)}. Los .xls se limitan a 50 MB porque este formato antiguo no se puede leer por partes: guárdalo como .xlsx (hasta 1 GB).`;
  }
  return "";
}

/**
 * Valida y sube un archivo a una app. Un libro de Excel (con `picker`) abre antes la ventana donde se eligen las hojas;
 * un CSV/TXT se carga directo. Devuelve `{filename, items:[{sheet, table, script}], errors:[{sheet, message}]}` (un item
 * por tabla creada) o `null` si la persona canceló. Lanza Error con un mensaje listo para mostrar.
 * `onStatus(texto)` informa de cada paso (subir y leer un libro grande puede tardar minutos).
 */
export async function loadDataFile(appId, file, { picker = true, onStatus = () => {} } = {}) {
  const bad = checkDataFile(file);
  if (bad) throw new Error(bad);
  if (!picker || !isExcel(file.name)) {
    onStatus(`Subiendo y leyendo «${file.name}» (${fmtBytes(file.size)})…`);
    const table = await uploadTable(appId, file);
    return { filename: file.name, items: [{ sheet: null, table, script: "" }], errors: [] };
  }
  onStatus(`Subiendo «${file.name}» (${fmtBytes(file.size)})…`);
  const info = await inspectWorkbook(appId, file);
  const choice = await openWorkbookPicker(appId, info, { onStatus });
  if (!choice) { try { await discardWorkbook(appId, info.upload_id); } catch { /* ya venció */ } return null; }
  return { filename: file.name, items: choice.tables, errors: choice.errors };
}

/** Compatibilidad: sube el archivo y devuelve SOLO la primera tabla creada (o null si se canceló). */
export async function uploadDataFile(appId, file, opts) {
  const r = await loadDataFile(appId, file, opts);
  return r && r.items.length ? r.items[0].table : null;
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nf = (n) => Number(n).toLocaleString("es-CO");

/** Nombre sugerido de la tabla de una hoja: «libro_hoja» (el mismo que da el servidor). */
const defaultTableName = (filename, sheet, single) => {
  const base = String(filename).replace(/\.[^.]+$/, "");
  return single ? base : `${base}_${sheet}`;
};

/**
 * Ventana «Seleccionar datos» de un libro: lista TODAS las hojas (nombre, filas, columnas) con casilla, nombre de la tabla
 * y fila de encabezados de cada una, más la vista previa de la hoja enfocada. «Confirmar carga» crea una tabla por hoja
 * marcada. Resuelve `{tables:[{sheet, table, script}], errors}` o `null` si se cancela.
 */
export function openWorkbookPicker(appId, info, { onStatus = () => {} } = {}) {
  return new Promise((resolve) => {
    const single = info.sheets.length === 1;
    const meta = new Map((info.sheet_info || []).map((s) => [s.name, s]));
    // Estado por hoja: marcada, nombre de tabla, fila de encabezados y vista previa (se pide al enfocarla).
    const rowsOf = (n) => { const m = meta.get(n); return m && m.rows >= 0 ? m.rows : null; };
    const state = new Map(info.sheets.map((n) => [n, {
      on: single || (rowsOf(n) !== 0 && info.sheets.indexOf(n) === 0),
      name: defaultTableName(info.filename, n, single),
      header: null, preview: null,
    }]));
    state.get(info.sheet).preview = info;
    state.get(info.sheet).header = info.rows.length ? info.rows[0].row : 1;
    let focus = info.sheet;
    let existing = new Set();
    let busy = false;

    const bd = document.createElement("div");
    bd.className = "q-modal-backdrop xl-pick-bd";
    bd.innerHTML = `
      <div class="q-modal xl-pick" role="dialog" aria-modal="true" aria-label="Seleccionar datos del libro">
        <div class="q-modal-head"><h2>Seleccionar datos</h2><button class="q-modal-x" data-x aria-label="Cerrar">✕</button></div>
        <div class="q-modal-body">
          <p class="xl-pick-file"><strong>${esc(info.filename)}</strong> · ${esc(fmtBytes(info.size))} · ${info.sheets.length} ${single ? "hoja" : "hojas"}</p>
          <div class="xl-sheets-bar">
            <span>Marca las hojas que quieres cargar. Cada una será una tabla separada y tendrá su propia pestaña en la carga de datos.</span>
            <span class="xl-sheets-all"><button class="q-ed-btn ghost" data-all>Todas</button><button class="q-ed-btn ghost" data-none>Ninguna</button></span>
          </div>
          <div class="xl-sheets" data-sheets></div>
          <div class="xl-prev-head" data-prev-head></div>
          <div class="xl-pick-scroll" data-prev></div>
          <p class="xl-pick-hint">Haz clic en una fila de la vista previa para marcarla como encabezado; las filas de arriba se omiten.
            Si el libro trae macros (.xlsm), no se ejecutan: solo se leen los valores.</p>
          <p class="xl-pick-err" data-err></p>
        </div>
        <div class="q-modal-foot"><span class="xl-foot-note" data-note></span><button class="q-ed-btn ghost" data-cancel>Cancelar</button><button class="q-ed-btn primary" data-ok>Confirmar carga</button></div>
      </div>`;
    document.body.appendChild(bd);
    const q = (s) => bd.querySelector(s);
    const list = q("[data-sheets]"), prev = q("[data-prev]"), prevHead = q("[data-prev-head]"), err = q("[data-err]"), ok = q("[data-ok]"), note = q("[data-note]");

    appStorage(appId).then((s) => { existing = new Set((s.tables || []).map((t) => String(t.name).toLowerCase())); drawList(); }).catch(() => {});

    /** Problema de la selección actual (cadena vacía si se puede confirmar). */
    const problem = () => {
      const chosen = info.sheets.filter((n) => state.get(n).on);
      if (!chosen.length) return "Marca al menos una hoja.";
      const seen = new Set();
      for (const n of chosen) {
        const s = state.get(n), key = s.name.trim().toLowerCase();
        if (!key) return `Escribe el nombre de la tabla de la hoja «${n}».`;
        if (seen.has(key)) return `Dos hojas tendrían la tabla «${s.name.trim()}». Cambia uno de los nombres.`;
        seen.add(key);
        if (!(Math.floor(Number(s.header)) >= 1) && s.header !== null) return `La fila de encabezados de «${n}» empieza en 1.`;
      }
      return "";
    };
    const refreshFoot = () => {
      const n = info.sheets.filter((s) => state.get(s).on).length;
      const p = problem();
      ok.disabled = busy || !!p;
      ok.textContent = n > 1 ? `Confirmar carga (${n} hojas)` : "Confirmar carga";
      // Una hoja cuya tabla ya existe la reemplaza (el mismo archivo con columnas nuevas o quitadas): se respalda el dato anterior.
      const again = info.sheets.filter((s) => state.get(s).on && existing.has(state.get(s).name.trim().toLowerCase())).map((s) => state.get(s).name.trim());
      note.textContent = busy ? "" : p || (again.length ? `Reemplazará ${again.length === 1 ? "la tabla" : "las tablas"} ${again.map((t) => `«${t}»`).join(", ")} (el dato anterior se respalda y el script se actualiza).` : "");
      note.classList.toggle("bad", !!p && n > 0);
    };

    function drawList() {
      list.innerHTML = `<table class="xl-sheets-tbl"><thead><tr><th></th><th>Hoja</th><th>Filas</th><th>Columnas</th><th>Nombre de la tabla</th><th>Fila de encabezados</th></tr></thead><tbody>${info.sheets.map((n) => {
        const s = state.get(n), m = meta.get(n);
        const rows = m && m.rows >= 0 ? `${m.exact ? "" : "≈ "}${nf(m.rows)}` : "—";
        const cols = m && m.columns >= 0 ? nf(m.columns) : "—";
        const dup = existing.has(s.name.trim().toLowerCase());
        return `<tr data-sheet="${esc(n)}" class="${n === focus ? "focus" : ""} ${s.on ? "on" : ""}">
          <td><input type="checkbox" data-on ${s.on ? "checked" : ""} aria-label="Cargar la hoja ${esc(n)}"></td>
          <td class="xl-sh-name" title="${esc(n)}">${esc(n)}${m && m.rows === 0 ? ' <em>(vacía)</em>' : ""}</td>
          <td class="num">${rows}</td><td class="num">${cols}</td>
          <td><input type="text" class="xl-name ${dup ? "again" : ""}" title="${dup ? "Ya existe: se reemplazará" : ""}" data-name value="${esc(s.name)}" ${s.on ? "" : "disabled"} aria-label="Nombre de la tabla de ${esc(n)}"></td>
          <td><input type="number" min="1" step="1" class="xl-hdr" data-hdr value="${s.header ?? ""}" placeholder="auto" ${s.on ? "" : "disabled"} aria-label="Fila de encabezados de ${esc(n)}"></td>
        </tr>`;
      }).join("")}</tbody></table>`;
      refreshFoot();
    }

    function drawPreview() {
      const s = state.get(focus);
      prevHead.innerHTML = `Vista previa de <strong>${esc(focus)}</strong>`;
      if (!s.preview) { prev.innerHTML = `<p class="xl-pick-empty">Leyendo la hoja…</p>`; return; }
      const cur = s.preview;
      if (!cur.rows.length) { prev.innerHTML = `<p class="xl-pick-empty">La hoja «${esc(focus)}» no tiene datos.</p>`; return; }
      const head = Math.floor(Number(s.header)) >= 1 ? Math.floor(Number(s.header)) : cur.rows[0].row;
      const cols = Math.max(1, cur.max_columns);
      prev.innerHTML = `<table class="xl-pick-tbl"><tbody>${cur.rows.map((r) => {
        const cls = r.row < head ? "skip" : r.row === head ? "head" : "";
        const cells = Array.from({ length: cols }, (_, i) => `<td>${esc(r.cells[i] ?? "")}</td>`).join("");
        return `<tr class="${cls}" data-row="${r.row}"><th>${r.row}</th>${cells}</tr>`;
      }).join("")}</tbody></table>`;
    }

    async function setFocus(n) {
      focus = n;
      list.querySelectorAll("tr[data-sheet]").forEach((tr) => tr.classList.toggle("focus", tr.dataset.sheet === n));
      const s = state.get(n);
      drawPreview();
      if (s.preview) return;
      try {
        s.preview = await inspectWorkbookSheet(appId, info.upload_id, n);
        if (s.header === null && s.preview.rows.length) { s.header = s.preview.rows[0].row; if (s.on) drawList(); }
      } catch (x) { err.textContent = x.message; s.preview = { rows: [], max_columns: 0 }; }
      if (focus === n) drawPreview();
    }

    const done = (v) => { document.removeEventListener("keydown", onKey); bd.remove(); resolve(v); };
    const onKey = (e) => { if (e.key === "Escape" && !busy) done(null); };
    document.addEventListener("keydown", onKey);

    list.addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-sheet]");
      if (!tr || e.target.closest("input")) return;
      setFocus(tr.dataset.sheet);
    });
    list.addEventListener("change", (e) => {
      const tr = e.target.closest("tr[data-sheet]");
      if (!tr) return;
      const n = tr.dataset.sheet, s = state.get(n);
      if (e.target.matches("[data-on]")) {
        s.on = e.target.checked;
        drawList(); setFocus(n);
      }
    });
    list.addEventListener("input", (e) => {
      const tr = e.target.closest("tr[data-sheet]");
      if (!tr) return;
      const n = tr.dataset.sheet, s = state.get(n);
      if (e.target.matches("[data-name]")) {
        s.name = e.target.value;
        e.target.classList.toggle("again", existing.has(s.name.trim().toLowerCase()));
      } else if (e.target.matches("[data-hdr]")) {
        const v = Math.floor(Number(e.target.value));
        s.header = v >= 1 ? v : null;
        if (focus === n) drawPreview(); else setFocus(n);
      }
      refreshFoot();
    });
    prev.addEventListener("click", (e) => {
      const tr = e.target.closest("tr[data-row]");
      if (!tr) return;
      const s = state.get(focus);
      s.header = Number(tr.dataset.row);
      const inp = list.querySelector(`tr[data-sheet="${CSS.escape(focus)}"] [data-hdr]`);
      if (inp) inp.value = s.header;
      drawPreview(); refreshFoot();
    });
    q("[data-all]").addEventListener("click", () => { info.sheets.forEach((n) => { state.get(n).on = rowsOf(n) !== 0; }); drawList(); });
    q("[data-none]").addEventListener("click", () => { info.sheets.forEach((n) => { state.get(n).on = false; }); drawList(); });
    q("[data-x]").addEventListener("click", () => { if (!busy) done(null); });
    q("[data-cancel]").addEventListener("click", () => { if (!busy) done(null); });
    bd.addEventListener("click", (e) => { if (e.target === bd && !busy) done(null); });

    ok.addEventListener("click", async () => {
      if (problem()) return;
      const chosen = info.sheets.filter((n) => state.get(n).on);
      busy = true; err.textContent = "";
      bd.querySelectorAll("input,button").forEach((b) => { b.disabled = true; });
      ok.textContent = chosen.length > 1 ? `Cargando ${chosen.length} hojas…` : "Cargando la hoja…";
      onStatus(`Leyendo ${chosen.length > 1 ? chosen.length + " hojas" : "la hoja «" + chosen[0] + "»"} de «${info.filename}»…`);
      try {
        const r = await loadWorkbookSheets(appId, info.upload_id, chosen.map((n) => {
          const s = state.get(n);
          return { sheet: n, header_row: s.header || undefined, name: s.name.trim() };
        }));
        done({ tables: r.tables || [], errors: r.errors || [] });
      } catch (x) {
        busy = false;
        bd.querySelectorAll("input,button").forEach((b) => { b.disabled = false; });
        err.textContent = x.message;
        drawList();
      }
    });
    drawList();
    drawPreview();
    ok.focus();
  });
}
