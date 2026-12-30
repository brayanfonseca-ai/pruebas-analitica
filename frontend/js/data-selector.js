// data-selector.js — Selector de datos de una conexión (estilo Power Query).
//
// Entornos de trabajo sobre la MISMA extracción:
//   · Vista previa  — muestra real (50 filas) ya transformada; en cada columna:
//                     incluir/quitar, renombrar y tipo, directamente en el encabezado.
//   · Transformar   — limpieza por columna (tipo, recortar/mayúsculas, nulos),
//                     columnas calculadas, filtro de filas, duplicados y
//                     "Pasos aplicados" (cada paso se puede deshacer).
//   · Ver script    — el bloque LOAD … SQL SELECT … que se añadirá al editor.
//   · Editar script — el desarrollador modifica el bloque y se re-interpreta
//                     (los cambios vuelven al asistente visual).
// Extracción: Todo · Parcial (primeras N) · Muestra aleatoria (N).
// El backend aplica las transformaciones (mismo motor en vista previa, carga y
// recarga del script); aquí solo se edita el spec y se pinta.

import { browseConnection, previewConnection, transformConnection, parseLoadScript } from "./api.js";
import { connectorTile } from "./connections.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const SQL_CONNECTORS = ["athena", "postgres", "mysql", "mariadb", "sqlserver", "oracle", "redshift", "odbc", "rds"];
const M365 = ["onedrive", "sharepoint"];                 // archivos en Microsoft 365: se explora por carpetas
const BROWSABLE = [...SQL_CONNECTORS, "s3", ...M365];
const TYPES = [["auto", "Automático"], ["text", "Texto"], ["integer", "Entero"], ["decimal", "Decimal"], ["date", "Fecha"]];
const TYPE_ICON = { auto: "Auto", text: "ABC", integer: "123", decimal: "1.2", date: "Fecha" };
const TEXT_OPS = [["none", "Sin cambio"], ["trim", "Recortar espacios"], ["upper", "MAYÚSCULAS"], ["lower", "minúsculas"]];
const NULL_OPS = [["keep", "Conservar"], ["remove", "Quitar filas"], ["fill", "Reemplazar por…"]];
const FUNCS = ["If(cond, a, b)", "IsNull([x])", "Alt([x], 0)", "Round([x], 2)", "Upper([x])", "Trim([x])", "Left([x], 3)", "Year([fecha])", "[a] & ' ' & [b]"];

/**
 * @param {object} conn conexión (de "Conexiones realizadas")
 * @param {object} host {openModal(head, body, foot), closeModal(), insertScript(text, name), load(conn, params), canLoad, label(connector), icon(connector)}
 */
export function openDataSelector(conn, host) {
  // CARGA DE DATOS = solo elegir qué traer (base, tablas, cantidad/modo de extracción) y una vista previa mínima.
  // Todo lo que transforma (tipos, renombrar, limpieza, columnas calculadas, filtro de filas, duplicados, «Pasos
  // aplicados», Ver/Editar script y el nombre destino) sigue AQUÍ, intacto, pero escondido detrás de TRANSFORM_UI.
  // El item «Preparar datos» debe MOVER esas funciones (colSpec, stepsList, drawTransform, la cabecera editable de
  // drawPreview, drawScript/drawEdit/applyEditedScript y el estado st.tf) a su propia pantalla y borrar esta bandera.
  const TRANSFORM_UI = false;
  const isSql = SQL_CONNECTORS.includes(conn.connector);
  const canBrowse = BROWSABLE.includes(conn.connector);
  const isM365 = M365.includes(conn.connector);
  const isS3 = conn.connector === "s3" || isM365;          // conectores de ARCHIVOS: el objeto se envía como «key»
  const st = {
    path: "", parent: null, root: "", drive: "",           // carpeta actual (solo Microsoft 365)
    database: conn.config?.database || "", object: "", items: [], mode: isSql ? "partial" : "all", limit: 1000,
    useQuery: false, query: "", target: "",
    raw: null, nulls: {}, out: null, warnings: [], tErr: null, script: "", sql: "",
    tf: { columns: [], computed: [], filter: "", distinct: false },
    view: "preview", busy: false, validatedKey: null, editText: null, editErr: null, transformSeq: 0, pending: false,
    picked: new Set(),     // tablas/archivos marcados para cargar (cada una será una tabla y una sección del script)
  };
  // La última selección de esta conexión se recuerda: al reabrir el asistente la tabla, la extracción y el destino
  // vuelven elegidos y validados, sin tener que buscarlos de nuevo.
  const SEL_KEY = `ds.sel.${conn.id}`;
  const saveSel = () => {
    try { localStorage.setItem(SEL_KEY, JSON.stringify({ database: st.database, object: st.object, mode: st.mode, limit: st.limit, target: st.target, query: st.query, useQuery: st.useQuery })); } catch {}
  };
  let restored = false;
  try {
    const s = JSON.parse(localStorage.getItem(SEL_KEY) || "null");
    if (s && (s.object || s.useQuery)) {
      const okMode = isSql && ["partial", "sample", "all", "big", "direct"].includes(s.mode) && (conn.connector === "athena" ? s.mode !== "all" : conn.connector === "sqlserver" ? s.mode !== "direct" : !["big", "direct"].includes(s.mode));
      Object.assign(st, { database: s.database || st.database, object: s.object || "", target: s.target || "", query: s.query || "", useQuery: !!s.useQuery && !!s.query, limit: s.limit || st.limit });
      if (okMode) st.mode = s.mode;
      restored = true;
      // Con explorador (Athena, SQL Server…) NO se marca sola la última tabla vista: el usuario debe marcar con la
      // casilla lo que quiere cargar. Antes se auto-marcaba y previsualizar una tabla equivalía a cargarla, así
      // que una carga arrastraba tablas ajenas (p. ej. una analítica vieja). Sin explorador (tabla escrita a mano)
      // sí se conserva, porque ahí no hay casillas y la tabla escrita es la que se carga.
      if (st.object && !canBrowse) st.picked.add(st.object);
    }
  } catch {}

  const body = `
    <div class="ed-ds">
      <aside class="ed-ds-nav">
        <div class="ed-ds-conn">${connectorTile(conn.connector)}<div><strong>${esc(conn.name)}</strong>
          <em>${esc(host.label(conn.connector))}${conn.app_name ? " · " + esc(conn.app_name) : ""}</em></div></div>
        ${conn.connector === "athena" ? `<label class="ed-field"><span>Base de datos</span><select id="dsDb"><option>${esc(st.database || "Cargando…")}</option></select></label>` : ""}
        ${isS3 && !isM365 ? `<label class="ed-field"><span>Prefijo (carpeta)</span><input id="dsPrefix" placeholder="carpeta/" value="${esc(conn.config?.prefix || "")}" /></label>` : ""}
        ${canBrowse ? `<input class="ed-ad-search" id="dsFilter" placeholder="${isS3 ? "Buscar archivo" : "Buscar tabla"}" />
          <div class="ed-ds-list" id="dsList" role="listbox" aria-label="Objetos disponibles"><p class="ed-muted">Cargando objetos…</p></div>`
          : `<p class="ed-muted">Este conector no permite explorar objetos.</p>`}
      </aside>
      <section class="ed-ds-main">
        <div class="ed-ds-form2">
          <label class="ed-field ed-ds-f-obj"><span>${canBrowse ? (isS3 ? "Archivo en vista previa" : "Tabla en vista previa") : (isS3 ? "Archivo" : "Tabla")}</span><input id="dsObject" placeholder="${isS3 ? "carpeta/archivo.csv" : canBrowse ? "Clic en un nombre de la lista" : "Escribe la tabla"}" /></label>
          ${isSql ? `<label class="ed-field"><span>Extracción</span><select id="dsMode">
              ${conn.connector === "athena" ? "" : `<option value="all">Todo (sin límite)</option>`}
              <option value="partial" selected>Parcial (primeras N filas)</option>
              <option value="sample">Muestra aleatoria (N filas)</option>
              ${conn.connector === "athena" ? `<option value="big">Big data: toda la tabla por segmentos (sin límite)</option>
              <option value="direct">Consulta directa: sin descargar datos (Athena calcula cada gráfico)</option>` : ""}
              ${conn.connector === "sqlserver" ? `<option value="big">Big data: toda la tabla en segundo plano (sin límite${conn.config?.gatewayId ? ", vía gateway" : ""})</option>` : ""}</select></label>
            <label class="ed-field" id="dsLimitBox"><span>Cantidad de filas</span><input id="dsLimit" type="number" min="1" step="1" value="1000" /></label>` : ""}
          <label class="ed-field" ${TRANSFORM_UI ? "" : "hidden"}><span>Tabla destino en el modelo</span><input id="dsTarget" placeholder="(mismo nombre)" /></label>
        </div>
        <div class="ed-ds-modehelp" id="dsModeHelp" hidden></div>
        ${isSql ? `<details class="ed-ds-sql" id="dsSqlBox"><summary>Consulta SQL propia <em>(opcional: reemplaza la tabla elegida)</em></summary>
          <textarea id="dsQuery" rows="3" spellcheck="false" placeholder="SELECT columna1, columna2 FROM ${conn.connector === "athena" ? "&quot;base&quot;.&quot;tabla&quot;" : "tabla"} WHERE …"></textarea></details>` : ""}
        <div class="ed-ds-bar">
          <button class="ho-btn" id="dsValidate">Validar extracción</button>
          <span class="ed-ds-status" id="dsStatus" aria-live="polite"></span>
          <span class="ed-ds-spacer"></span>
          <div class="ed-ds-tabs" role="tablist" ${TRANSFORM_UI ? "" : "hidden"}>
            <button class="ed-ds-tab active" data-view="preview" role="tab">Vista previa</button>
            <button class="ed-ds-tab" data-view="transform" role="tab">Transformar <span class="ed-ds-count" id="dsSteps"></span></button>
            <button class="ed-ds-tab" data-view="script" role="tab">Ver script</button>
            <button class="ed-ds-tab" data-view="edit" role="tab">Editar script</button>
          </div>
        </div>
        <div class="ed-ds-work" id="dsWork"></div>
      </section>
    </div>`;
  const foot = `<span class="ed-ds-foot-info" id="dsFootInfo"></span>
    <button class="ho-btn" data-close>Cancelar</button>
    <button class="ho-btn" id="dsInsert" disabled ${TRANSFORM_UI ? "" : "hidden"}>Insertar script</button>
    ${host.canLoad ? `<button class="ho-btn primary" id="dsLoad" disabled>Confirmar carga</button>` : ""}`;
  const m = host.openModal(`<h3>Seleccionar datos · ${esc(conn.name)}</h3>`, body, foot);
  m.querySelector(".ed-modal").classList.add("ed-ds-modal");
  const q = (s) => m.querySelector(s);
  const work = q("#dsWork");
  const setStatus = (t, kind = "") => { const el = q("#dsStatus"); el.textContent = t; el.className = "ed-ds-status " + kind; };

  if (restored) {
    q("#dsObject").value = st.object;
    if (q("#dsMode")) q("#dsMode").value = st.mode;
    if (q("#dsLimit")) q("#dsLimit").value = st.limit;
    q("#dsTarget").value = st.target;
    if (q("#dsQuery") && st.useQuery) { q("#dsQuery").value = st.query; q("#dsSqlBox").open = true; }
  }

  /** Explicación corta de los modos con compromisos que conviene conocer antes de cargar. */
  const MODE_HELP = {
    direct: `<strong>Consulta directa</strong> · no se guarda ninguna fila: cada gráfico, KPI o filtro ejecuta SQL de agregación en Athena y recibe solo el resultado.
      <ul><li><b>Ventajas:</b> datos siempre al día, no ocupa disco ni memoria del servidor, sirve para tablas de cualquier tamaño.</li>
      <li><b>Contras:</b> Athena cobra por los bytes que escanea y cada objeto tarda unos segundos; no se asocia con otras tablas ni muestra valores «excluidos»; no hay pasos de Transformar ni cajas/distribución.</li>
      <li><b>Ahorro:</b> hay caché de 5 min; si la tabla está particionada (año, mes…) selecciona una partición para escanear menos.</li></ul>`,
    big: `<strong>Big data</strong> · descarga toda la tabla en segmentos al servidor y la consulta allí. Rápido y barato de consultar, pero ocupa disco y hay que recargarla para ver datos nuevos.`,
  };

  /* ============================ Parámetros ============================ */
  const tfActive = () => st.tf.columns.length > 0 || st.tf.computed.length > 0 || !!st.tf.filter || st.tf.distinct;
  function params({ withTransform = true } = {}) {
    const p = {};
    if (st.useQuery && st.query.trim()) p.query = st.query.trim();
    else if (st.object) { if (isS3) p.key = st.object; else p.table = st.object; }
    if (conn.connector === "athena" && st.database) p.database = st.database;
    if (isSql) {
      p.mode = st.mode;
      // Big data y «Todo» traen todas las filas: no llevan límite (si no, el script y la carga heredaban LIMIT 1000).
      if (st.mode !== "big" && st.mode !== "all" && st.mode !== "direct") p.limit = Math.max(1, Number(st.limit) || 1000);
    }
    if (st.target.trim()) p.tableName = st.target.trim();
    if (withTransform && tfActive()) p.transform = JSON.parse(JSON.stringify(st.tf));
    return p;
  }
  const sourceKey = () => JSON.stringify([st.useQuery ? st.query.trim() : "", st.useQuery ? "" : st.object, st.database, st.mode === "sample" ? "s" : "p"]);
  const colSpec = (src) => {
    let c = st.tf.columns.find((x) => x.source === src);
    if (!c) { c = { source: src, include: true, name: src, type: "auto", text: "none", nulls: "keep", fill: "" }; st.tf.columns.push(c); }
    return c;
  };

  /* ============================ Explorador ============================ */
  function drawList() {
    const box = q("#dsList");
    if (!box) return;
    const f = (q("#dsFilter")?.value || "").toLowerCase();
    const items = st.items.filter((it) => !f || (it.label || it.name).toLowerCase().includes(f));
    const crumb = isM365 ? crumbHtml() : "";
    if (!st.items.length) { box.innerHTML = crumb + `<p class="ed-muted">${isM365 ? "Esta carpeta no tiene subcarpetas ni archivos CSV/Excel." : "No hay objetos disponibles."}</p>`; bindNav(box); return; }
    // Cada fila: casilla (marca la tabla para cargarla) + nombre (clic = vista previa de esa tabla).
    box.innerHTML = crumb + `<div class="ed-ds-pickbar"><span>${st.picked.size ? `${st.picked.size} marcada${st.picked.size === 1 ? "" : "s"}` : "Marca las que quieras cargar"}</span>
        <span><button type="button" class="ed-ds-link" data-pick="all">Todas las visibles</button><button type="button" class="ed-ds-link" data-pick="none">Ninguna</button></span></div>`
      + items.slice(0, 400).map((it) => it.folder ? `
      <div class="ed-ds-item" role="option" aria-selected="false">
        <button type="button" class="ed-ds-item-btn ed-ds-folder" data-folder="${esc(it.name)}" title="Abrir la carpeta ${esc(it.label || it.name)}">
        <span class="ed-ds-item-n">${esc(it.label || it.name)}</span><span class="ed-ds-item-m">Carpeta</span></button></div>` : `
      <div class="ed-ds-item ${it.name === st.object ? "active" : ""} ${st.picked.has(it.name) ? "picked" : ""}" role="option" aria-selected="${it.name === st.object}">
        <input type="checkbox" class="ed-ds-pick" data-pick-obj="${esc(it.name)}" ${st.picked.has(it.name) ? "checked" : ""} aria-label="Cargar ${esc(it.name)}">
        <button type="button" class="ed-ds-item-btn" data-obj="${esc(it.name)}" title="Ver vista previa de ${esc(it.name)}">
        <span class="ed-ds-item-n">${esc(it.label || it.name)}</span><span class="ed-ds-item-m">${it.columns ? `${it.columns.length} campos` : esc(it.type || "")}</span></button></div>`).join("")
      + (items.length > 400 ? `<p class="ed-muted">Mostrando 400 de ${items.length}; filtra para acotar.</p>` : "") + (!items.length ? `<p class="ed-muted">Sin coincidencias.</p>` : "");
    box.querySelectorAll("[data-obj]").forEach((b) => b.addEventListener("click", () => {
      st.object = b.dataset.obj; q("#dsObject").value = st.object;
      st.useQuery = false; if (q("#dsSqlBox")) q("#dsSqlBox").open = false;
      st.tf = { columns: [], computed: [], filter: "", distinct: false };
      drawList(); validate();
    }));
    box.querySelectorAll("[data-pick-obj]").forEach((cb) => cb.addEventListener("change", () => {
      if (cb.checked) st.picked.add(cb.dataset.pickObj); else st.picked.delete(cb.dataset.pickObj);
      drawList(); updateButtons();
      if (cb.checked && !st.object) box.querySelector(`[data-obj="${CSS.escape(cb.dataset.pickObj)}"]`)?.click();
    }));
    box.querySelectorAll("[data-pick]").forEach((b) => b.addEventListener("click", () => {
      if (b.dataset.pick === "all") files.slice(0, 400).forEach((it) => st.picked.add(it.name)); else st.picked.clear();
      drawList(); updateButtons();
    }));
    bindNav(box);
  }
  /** Ruta de carpetas de Microsoft 365: los tramos por encima de la carpeta raíz de la conexión no se pueden abrir. */
  function crumbHtml() {
    const rootLen = (st.root || "").split("/").filter(Boolean).length;
    const parts = (st.path || "").split("/").filter(Boolean);
    const btn = (label, p) => `<button type="button" class="ed-ds-link" data-nav="${esc(p)}">${esc(label)}</button>`;
    const out = [rootLen === 0 && parts.length ? btn(st.drive || "Inicio", "") : `<span>${esc(st.drive || "Inicio")}</span>`];
    parts.forEach((seg, i) => {
      const p = parts.slice(0, i + 1).join("/");
      out.push(i + 1 >= rootLen && i + 1 < parts.length ? btn(seg, p) : `<span>${esc(seg)}</span>`);
    });
    const up = st.parent !== null && st.parent !== undefined ? `<button type="button" class="ed-ds-link" data-nav="${esc(st.parent)}" title="Subir un nivel">‹ Subir</button> ` : "";
    return `<div class="ed-ds-crumb">${up}${out.join(" › ")}</div>`;
  }
  function bindNav(box) {
    box.querySelectorAll("[data-nav],[data-folder]").forEach((b) => b.addEventListener("click", () => {
      st.path = b.dataset.nav !== undefined ? b.dataset.nav : b.dataset.folder;
      if (q("#dsFilter")) q("#dsFilter").value = "";
      loadTables();
    }));
  }
  /** Tablas que se cargarán: una consulta SQL propia es una sola; si no, las marcadas (o la que se escribió a mano). */
  function chosenObjects() {
    if (st.useQuery && st.query.trim()) return [null];
    if (canBrowse) return [...st.picked];            // con explorador: solo lo que se marcó
    return st.object ? [st.object] : [];             // sin explorador: la tabla escrita a mano
  }
  /** Parámetros de extracción de cada tabla elegida: mismo modo y cantidad para todas, sin transformaciones. */
  function paramsList() {
    const base = params({ withTransform: TRANSFORM_UI });
    return chosenObjects().map((obj) => {
      if (obj === null) return base;
      const p = { ...base };
      delete p.query; delete p.key; delete p.table;
      if (isS3) p.key = obj; else p.table = obj;
      if (chosenObjects().length > 1) delete p.tableName;
      return p;
    });
  }
  async function browse(extra = {}) {
    const box = q("#dsList");
    if (!box) return null;
    box.innerHTML = `<p class="ed-muted">Cargando objetos…</p>`;
    try {
      const r = await browseConnection(conn.id, extra);
      if (!r.ok) { box.innerHTML = `<p class="ed-ds-err">${esc(r.message || "No se pudo explorar la conexión.")}</p>`; return null; }
      return r;
    } catch (e) { box.innerHTML = `<p class="ed-ds-err">${esc(e.message)}</p>`; return null; }
  }
  async function loadTables() {
    const r = await browse(conn.connector === "athena" ? { database: st.database } : isM365 ? { path: st.path } : isS3 ? { prefix: q("#dsPrefix")?.value.trim() || "" } : {});
    if (!r) return;
    if (isM365) { st.path = r.path || ""; st.parent = r.parent ?? null; st.root = r.root || ""; st.drive = r.drive || ""; }
    st.items = r.items || [];
    drawList();
  }
  (async () => {
    if (!canBrowse) return;
    if (conn.connector === "athena") {
      const r = await browse({});
      const dbSel = q("#dsDb");
      if (r && dbSel) {
        const dbs = (r.items || []).map((x) => x.name);
        if (!st.database || !dbs.includes(st.database)) st.database = dbs.includes(r.defaultDatabase) ? r.defaultDatabase : (dbs[0] || "");
        dbSel.innerHTML = dbs.map((d) => `<option value="${esc(d)}" ${d === st.database ? "selected" : ""}>${esc(d)}</option>`).join("");
        dbSel.addEventListener("change", () => { st.database = dbSel.value; st.object = ""; q("#dsObject").value = ""; invalidate(); loadTables(); });
      }
      if (r) await loadTables();
    } else {
      await loadTables();
      q("#dsPrefix")?.addEventListener("change", loadTables);
    }
    q("#dsFilter")?.addEventListener("input", drawList);
    if (restored && !st.validatedKey) validate(); // vuelve validada la selección anterior
  })();

  /* ============================ Validación y transformación ============================ */
  function invalidate(msg) {
    st.validatedKey = null;
    updateButtons();
    if (msg) setStatus(msg, "warn");
  }
  function updateButtons() {
    const ok = !!st.validatedKey && st.validatedKey === sourceKey() && !st.tErr && !st.pending && !st.busy;
    q("#dsInsert").disabled = !ok;
    // Confirmar carga: basta con tener tablas marcadas (o una consulta); la vista previa es opcional.
    const nTables = chosenObjects().length;
    if (q("#dsLoad")) {
      q("#dsLoad").disabled = TRANSFORM_UI ? !ok : (!nTables || st.busy);
      q("#dsLoad").textContent = nTables > 1 ? `Confirmar carga (${nTables} tablas)` : "Confirmar carga";
    }
    if (!TRANSFORM_UI) {
      const info = q("#dsFootInfo");
      const modeTxt = !isSql ? "" : st.mode === "direct" ? "consulta directa (solo el esquema)" : st.mode === "big" ? "big data (toda la tabla por segmentos)"
        : st.mode === "all" ? "todas las filas" : `${st.mode === "sample" ? "muestra de " : "primeras "}${Number(st.limit).toLocaleString("es-CO")} filas`;
      info.textContent = nTables ? `Se cargará${nTables > 1 ? `n ${nTables} tablas` : ": 1 tabla"}${modeTxt ? ` · ${modeTxt}` : ""} · una sección de script por tabla` : "Marca una o más tablas para cargarlas.";
      return;
    }
    const steps = stepsList().length;
    q("#dsSteps").textContent = steps ? String(steps) : "";
    const info = q("#dsFootInfo");
    if (st.out) {
      if (st.mode === "direct") {
        info.textContent = `Se registrará: solo el esquema (${st.raw?.columns.length || st.out.columns.length} campos), sin descargar filas · cada objeto consultará Athena`
          + (stepsList().length ? " · los pasos de Transformar no se aplican en consulta directa (usa una consulta SQL propia)" : "");
        return;
      }
      if (st.mode === "big") {
        info.textContent = `Se cargará: toda la tabla, por segmentos y en segundo plano · ${st.raw?.columns.length || st.out.columns.length} columnas`
          + (tfActive() ? " · los pasos de Transformar no se aplican en big data (usa una consulta SQL propia)" : "");
        return;
      }
      const n = isSql ? (st.mode === "all" ? "todas las filas" : `${Number(st.limit).toLocaleString("es-CO")} filas ${st.mode === "sample" ? "al azar" : ""}`) : "todo el archivo";
      info.textContent = `Se cargará: ${n} · ${st.out.columns.length} columnas${st.tf.columns.some((c) => !c.include) ? ` (${st.tf.columns.filter((c) => !c.include).length} quitadas)` : ""}`;
    } else info.textContent = "";
  }

  async function validate() {
    const p = params();
    if (!p.table && !p.key && !p.query && canBrowse) { setStatus("Elige una tabla/archivo o escribe una consulta.", "err"); return; }
    st.busy = true; invalidate();
    q("#dsValidate").disabled = true;
    setStatus("Extrayendo una muestra de la fuente…");
    work.innerHTML = `<div class="ed-ds-loading"><span class="ed-load-spinner"></span>Consultando ${esc(conn.name)}…</div>`;
    try {
      // Big data: el backend trae solo una página de filas para la vista previa, pero el script que devuelve ya es el
      // de la carga completa (sin LIMIT, marcado #bigdata); la tabla entera se carga después por segmentos.
      const r = await previewConnection(conn.id, p);
      if (!r.ok) {
        // El motivo va en el estado: draw() (en finally) vuelve a pintar el área de trabajo y lo borraría.
        setStatus(`La extracción falló: ${r.message || "sin detalle"}`, "err");
        work.innerHTML = `<p class="ed-ds-err">${esc(r.message)}</p>`;
        st.raw = null; st.out = null;
        return;
      }
      // Conserva la configuración de las columnas que siguen existiendo.
      st.raw = r.raw; st.nulls = r.nulls || {};
      const known = new Set(r.raw.columns);
      st.tf.columns = st.tf.columns.filter((c) => known.has(c.source));
      r.raw.columns.forEach((c) => colSpec(c));
      st.tf.columns.sort((a, b) => r.raw.columns.indexOf(a.source) - r.raw.columns.indexOf(b.source));
      applyResult(r);
      st.validatedKey = sourceKey();
      saveSel();
      if (!st.target) q("#dsTarget").placeholder = r.tableName || "(mismo nombre)";
      setStatus(`${r.message} (${r.elapsedMs} ms)`, "ok");
      // Si había transformaciones, la respuesta ya las trae aplicadas.
      if (tfActive() && !p.transform) await retransform();
    } catch (e) {
      setStatus(`La extracción falló: ${e.message}`, "err");
      work.innerHTML = `<p class="ed-ds-err">${esc(e.message)}</p>`;
    } finally { st.busy = false; q("#dsValidate").disabled = false; updateButtons(); draw(); }
  }

  function applyResult(r) {
    st.out = { columns: r.columns, rows: r.rows };
    st.warnings = r.warnings || [];
    st.tErr = r.transformError || null;
    st.script = r.script || "";
    st.sql = r.sql || "";
  }

  let tfTimer = null;
  function changed({ redraw = true } = {}) {
    clearTimeout(tfTimer);
    if (st.raw) st.pending = true; // el script que se insertaría aún es el de los ajustes anteriores
    saveSel();
    tfTimer = setTimeout(retransform, 220);
    if (redraw) draw();
    updateButtons();
  }
  async function retransform() {
    if (!st.raw) { st.pending = false; return; }
    const seq = ++st.transformSeq;
    try {
      const r = await transformConnection(conn.id, { params: params(), columns: st.raw.columns, rows: st.raw.rows });
      if (seq !== st.transformSeq) return;
      applyResult(r);
      if (st.tErr) setStatus(st.tErr, "err");
      else if (st.validatedKey === sourceKey()) setStatus(st.warnings.length ? st.warnings.join(" · ") : TRANSFORM_UI ? "Transformaciones aplicadas a la muestra." : "Muestra lista: así llegan los datos de la fuente.", st.warnings.length ? "warn" : "ok");
    } catch (e) { st.tErr = e.message; setStatus(e.message, "err"); }
    st.pending = false;
    draw(); updateButtons();
  }

  /* ============================ Pasos aplicados ============================ */
  function stepsList() {
    const steps = [];
    const lbl = (v, list) => (list.find(([k]) => k === v) || [v, v])[1];
    st.tf.columns.forEach((c) => {
      if (!c.include) steps.push({ t: `Quitar columna «${c.source}»`, undo: () => { c.include = true; } });
      if (c.name && c.name !== c.source) steps.push({ t: `Renombrar «${c.source}» → «${c.name}»`, undo: () => { c.name = c.source; } });
      if (c.type !== "auto") steps.push({ t: `Tipo de «${c.name || c.source}» → ${lbl(c.type, TYPES)}`, undo: () => { c.type = "auto"; } });
      if (c.text !== "none") steps.push({ t: `${lbl(c.text, TEXT_OPS)} en «${c.name || c.source}»`, undo: () => { c.text = "none"; } });
      if (c.nulls === "remove") steps.push({ t: `Quitar filas con «${c.source}» vacío`, undo: () => { c.nulls = "keep"; } });
      if (c.nulls === "fill") steps.push({ t: `Reemplazar vacíos de «${c.name || c.source}» por «${c.fill ?? ""}»`, undo: () => { c.nulls = "keep"; c.fill = ""; } });
    });
    st.tf.computed.forEach((c, i) => steps.push({ t: `Columna calculada «${c.name}» = ${c.expr}`, undo: () => { st.tf.computed.splice(i, 1); } }));
    if (st.tf.filter) steps.push({ t: `Filtrar filas: ${st.tf.filter}`, undo: () => { st.tf.filter = ""; } });
    if (st.tf.distinct) steps.push({ t: "Quitar filas duplicadas", undo: () => { st.tf.distinct = false; } });
    return steps;
  }

  /* ============================ Dibujo de los entornos ============================ */
  function draw() {
    m.querySelectorAll(".ed-ds-tab").forEach((b) => b.classList.toggle("active", b.dataset.view === st.view));
    if (st.busy) return;
    if (!st.raw && st.view !== "edit") {
      work.innerHTML = TRANSFORM_UI
        ? `<p class="ed-muted ed-ds-hint">Elige una tabla y pulsa <strong>Validar extracción</strong>: se trae una muestra real (50 filas) sin cargarla. Luego podrás quitar columnas, renombrarlas, cambiar tipos, limpiar nulos y crear columnas calculadas.</p>`
        : `<p class="ed-muted ed-ds-hint">Marca con la casilla las tablas que quieres cargar, elige cuántas filas traer y pulsa <strong>Confirmar carga</strong>. Haz clic en el nombre de una tabla (o en <strong>Validar extracción</strong>) para ver una muestra real de 50 filas sin cargarla. Cada tabla queda en su propia sección del script de carga.</p>`;
      return;
    }
    if (st.view === "preview") drawPreview();
    else if (st.view === "transform") drawTransform();
    else if (st.view === "script") drawScript();
    else drawEdit();
  }

  /** Columna de salida i -> spec de origen (incluidas en orden de origen, luego calculadas). */
  function outMap() {
    const inc = st.tf.columns.filter((c) => c.include);
    return st.out.columns.map((name, i) => (i < inc.length ? { kind: "src", spec: inc[i] } : { kind: "comp", comp: st.tf.computed[i - inc.length], index: i - inc.length }));
  }

  /** Vista previa mínima de la carga: las filas tal como vienen de la fuente, sin editar nada. */
  function drawPlainPreview() {
    const cols = st.raw.columns, rows = st.raw.rows;
    work.innerHTML = `
      ${st.warnings.length ? `<div class="ed-ds-banner warn">${st.warnings.map(esc).join(" · ")}</div>` : ""}
      <div class="ed-ds-grid2"><table class="ho-table ed-ds-table"><thead><tr>${cols.map((c) => `<th><div class="ed-ds-th"><span class="ed-ds-th-cname">${esc(c)}</span></div></th>`).join("")}</tr></thead>
        <tbody>${rows.map((r) => `<tr>${r.map((v) => `<td class="${v == null || v === "" ? "nul" : ""}">${v == null ? "∅" : esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <div class="ed-ds-gridfoot">Vista previa de «${esc(st.useQuery ? "consulta SQL" : st.object)}»: ${rows.length} filas de muestra · ${cols.length} columnas</div>`;
  }

  function drawPreview() {
    if (!TRANSFORM_UI) { drawPlainPreview(); return; }
    const map = outMap();
    const excluded = st.tf.columns.filter((c) => !c.include);
    work.innerHTML = `
      ${st.tErr ? `<div class="ed-ds-banner err">${esc(st.tErr)}</div>` : st.warnings.length ? `<div class="ed-ds-banner warn">${st.warnings.map(esc).join(" · ")}</div>` : ""}
      ${excluded.length ? `<div class="ed-ds-excl"><span>Columnas quitadas (clic para volver a incluir):</span>${excluded.map((c) => `<button class="ed-ds-chip" data-incl="${esc(c.source)}" title="Volver a incluir">＋ ${esc(c.source)}</button>`).join("")}</div>` : ""}
      <div class="ed-ds-grid2"><table class="ho-table ed-ds-table"><thead><tr>${map.map((x, i) => x.kind === "src" ? `
        <th><div class="ed-ds-th">
          <label class="ed-ds-th-chk" title="Incluir esta columna"><input type="checkbox" checked data-excl="${esc(x.spec.source)}" aria-label="Incluir ${esc(x.spec.source)}"></label>
          <input class="ed-ds-th-name" data-rename="${esc(x.spec.source)}" value="${esc(x.spec.name || x.spec.source)}" title="Renombrar (origen: ${esc(x.spec.source)})" aria-label="Nombre de ${esc(x.spec.source)}">
          <select class="ed-ds-th-type" data-type="${esc(x.spec.source)}" title="Tipo de dato" aria-label="Tipo de ${esc(x.spec.source)}">${TYPES.map(([k, l]) => `<option value="${k}" ${x.spec.type === k ? "selected" : ""}>${k === "auto" ? "Auto" : `${TYPE_ICON[k]} ${l}`}</option>`).join("")}</select>
        </div>${x.spec.name !== x.spec.source ? `<div class="ed-ds-th-src">${esc(x.spec.source)}</div>` : ""}${st.nulls[x.spec.source] ? `<div class="ed-ds-th-null">${st.nulls[x.spec.source]} vacíos en la muestra</div>` : ""}</th>` : `
        <th class="ed-ds-th-comp"><div class="ed-ds-th"><span class="ed-ds-fx">fx</span><span class="ed-ds-th-cname">${esc(st.out.columns[i])}</span>
          <button class="ed-ds-x" data-delcomp="${x.index}" title="Quitar columna calculada" aria-label="Quitar ${esc(st.out.columns[i])}">✕</button></div>
          <div class="ed-ds-th-src">${esc(x.comp?.expr || "")}</div></th>`).join("")}</tr></thead>
        <tbody>${st.out.rows.map((r) => `<tr>${r.map((v) => `<td class="${v == null || v === "" ? "nul" : ""}">${v == null ? "∅" : esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
      <div class="ed-ds-gridfoot">${st.out.rows.length} de ${st.raw.rows.length} filas de muestra tras las transformaciones · ${st.out.columns.length} columnas</div>`;
    work.querySelectorAll("[data-excl]").forEach((cb) => cb.addEventListener("change", () => { colSpec(cb.dataset.excl).include = cb.checked; changed(); }));
    work.querySelectorAll("[data-incl]").forEach((b) => b.addEventListener("click", () => { colSpec(b.dataset.incl).include = true; changed(); }));
    work.querySelectorAll("[data-rename]").forEach((inp) => inp.addEventListener("change", () => { colSpec(inp.dataset.rename).name = inp.value.trim() || inp.dataset.rename; changed(); }));
    work.querySelectorAll("[data-type]").forEach((s) => s.addEventListener("change", () => { colSpec(s.dataset.type).type = s.value; changed(); }));
    work.querySelectorAll("[data-delcomp]").forEach((b) => b.addEventListener("click", () => { st.tf.computed.splice(Number(b.dataset.delcomp), 1); changed(); }));
  }

  function drawTransform() {
    const steps = stepsList();
    const allOn = st.tf.columns.every((c) => c.include);
    const fieldChips = st.tf.columns.map((c) => `<button class="ed-ds-chip sm" data-ins="[${esc(c.name || c.source)}]">${esc(c.name || c.source)}</button>`).join("");
    const open = (k) => (st.tfOpen || "cols") === k ? "open" : "";
    const nInc = st.tf.columns.filter((c) => c.include).length;
    work.innerHTML = `
      ${st.tErr ? `<div class="ed-ds-banner err">${esc(st.tErr)}</div>` : ""}
      ${st.mode === "direct" ? `<div class="ed-ds-banner">En consulta directa no hay filas que transformar: los pasos de esta pestaña no se aplican. Para filtrar, renombrar o limitar columnas, usa «Consulta SQL propia».</div>` : ""}
      <div class="ed-ds-tf">
        <div class="ed-ds-tf-steps" aria-label="Pasos aplicados">
          <span class="ed-ds-tf-steps-h">Pasos</span>
          <span class="ed-ds-step base">Origen: ${esc(st.useQuery ? "consulta SQL" : st.object || "—")}${isSql ? ` · ${st.mode === "direct" ? "consulta directa: sin descargar filas" : st.mode === "big" ? "big data: toda la tabla por segmentos" : st.mode === "all" ? "todo" : (st.mode === "sample" ? "muestra de " : "primeras ") + Number(st.limit).toLocaleString("es-CO")}` : ""}</span>
          ${steps.map((s, i) => `<span class="ed-ds-step">${esc(s.t)}<button class="ed-ds-x" data-undo="${i}" title="Deshacer este paso" aria-label="Deshacer: ${esc(s.t)}">✕</button></span>`).join("")}
          ${steps.length ? `<button class="ed-ds-link" id="dsReset">Quitar todos</button>` : `<span class="ed-muted">Sin transformaciones: se cargan las columnas tal cual.</span>`}
        </div>
        <div class="ed-ds-tf-main">
        <details class="ed-ds-card" data-card="cols" ${open("cols")}>
          <summary><span class="ed-ds-card-t">Columnas</span><span class="ed-ds-card-n">${nInc} de ${st.tf.columns.length} incluidas</span>
            <span class="ed-ds-card-d">Incluir, renombrar, tipo, limpieza de texto y vacíos</span></summary>
          <div class="ed-ds-card-b">
          <div class="ed-ds-sec-h"><span class="ed-ds-spacer"></span><label class="ed-ds-allchk"><input type="checkbox" id="dsAll" ${allOn ? "checked" : ""}> Incluir todas</label></div>
          <div class="ed-ds-tf-scroll"><table class="ed-ds-tf-table"><thead><tr><th>Incluir</th><th>Origen</th><th>Nombre en el modelo</th><th>Tipo</th><th>Texto</th><th>Vacíos</th><th>Reemplazo</th></tr></thead>
            <tbody>${st.tf.columns.map((c) => `
              <tr class="${c.include ? "" : "off"}">
                <td><input type="checkbox" data-c="${esc(c.source)}" data-k="include" ${c.include ? "checked" : ""} aria-label="Incluir ${esc(c.source)}"></td>
                <td class="src">${esc(c.source)}${st.nulls[c.source] ? `<em>${st.nulls[c.source]} vacíos</em>` : ""}</td>
                <td><input data-c="${esc(c.source)}" data-k="name" value="${esc(c.name || c.source)}" aria-label="Nombre de ${esc(c.source)}"></td>
                <td><select data-c="${esc(c.source)}" data-k="type">${TYPES.map(([k, l]) => `<option value="${k}" ${c.type === k ? "selected" : ""}>${l}</option>`).join("")}</select></td>
                <td><select data-c="${esc(c.source)}" data-k="text">${TEXT_OPS.map(([k, l]) => `<option value="${k}" ${c.text === k ? "selected" : ""}>${l}</option>`).join("")}</select></td>
                <td><select data-c="${esc(c.source)}" data-k="nulls">${NULL_OPS.map(([k, l]) => `<option value="${k}" ${c.nulls === k ? "selected" : ""}>${l}</option>`).join("")}</select></td>
                <td><input data-c="${esc(c.source)}" data-k="fill" value="${esc(c.fill ?? "")}" placeholder="${c.nulls === "fill" ? "Valor" : "—"}" ${c.nulls === "fill" ? "" : "disabled"} aria-label="Reemplazo de vacíos de ${esc(c.source)}"></td>
              </tr>`).join("")}</tbody></table></div>
          </div>
        </details>

        <details class="ed-ds-card" data-card="comp" ${open("comp")}>
          <summary><span class="ed-ds-card-t">Columnas calculadas</span><span class="ed-ds-card-n">${st.tf.computed.length || "ninguna"}</span>
            <span class="ed-ds-card-d">Crea campos nuevos con una expresión por fila</span></summary>
          <div class="ed-ds-card-b">
          ${st.tf.computed.length ? `<ul class="ed-ds-comp">${st.tf.computed.map((c, i) => `<li><strong>${esc(c.name)}</strong> = <code>${esc(c.expr)}</code><button class="ed-ds-x" data-delcomp="${i}" title="Quitar">✕</button></li>`).join("")}</ul>` : ""}
          <div class="ed-ds-compform">
            <label class="ed-field"><span>Nombre</span><input id="dsCompName" placeholder="p. ej. Total"></label>
            <label class="ed-field"><span>Expresión</span><input id="dsCompExpr" placeholder="p. ej. [Altas Mes] - [Bajas Mes]" spellcheck="false"></label>
            <button class="ho-btn primary" id="dsCompAdd">Añadir</button>
          </div>
          <div class="ed-ds-ins">
            <div class="ed-ds-ins-row"><span>Campos</span><div class="ed-ds-chips">${fieldChips}</div></div>
            <div class="ed-ds-ins-row"><span>Funciones</span><div class="ed-ds-chips">${FUNCS.map((f) => `<button class="ed-ds-chip sm fn" data-ins="${esc(f)}">${esc(f)}</button>`).join("")}</div></div>
          </div>
          <p class="ed-muted ed-ds-note">Clic en un campo o función para insertarlo donde está el cursor. Las expresiones leen los valores tal como vienen de la fuente (antes de cambiar tipos o limpiar); puedes usar el nombre nuevo o el de origen.</p>
          </div>
        </details>

        <details class="ed-ds-card" data-card="rows" ${open("rows")}>
          <summary><span class="ed-ds-card-t">Filas</span><span class="ed-ds-card-n">${[st.tf.filter ? "con filtro" : "", st.tf.distinct ? "sin duplicados" : ""].filter(Boolean).join(" · ") || "todas"}</span>
            <span class="ed-ds-card-d">Filtrar y quitar duplicados</span></summary>
          <div class="ed-ds-card-b">
          <div class="ed-ds-rowsopt">
            <label class="ed-field"><span>Conservar solo las filas que cumplen</span><input id="dsFilterExpr" value="${esc(st.tf.filter)}" placeholder="p. ej. [ANIO] >= 2024 AND [ESTADO CONTRATO] = 'ACTIVO'" spellcheck="false"></label>
            <label class="ho-check"><input type="checkbox" id="dsDistinct" ${st.tf.distinct ? "checked" : ""}> Quitar filas duplicadas</label>
          </div>
          </div>
        </details>
        </div>
      </div>`;
    // Acordeón: una tarjeta abierta a la vez (se recuerda al volver a pintar).
    work.querySelectorAll("details.ed-ds-card").forEach((d) => d.addEventListener("toggle", () => {
      if (!d.open) return;
      st.tfOpen = d.dataset.card;
      work.querySelectorAll("details.ed-ds-card").forEach((o) => { if (o !== d) o.open = false; });
    }));
    let lastFocus = null;
    work.querySelectorAll("[data-c]").forEach((el) => {
      const ev = el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "change";
      el.addEventListener(ev, () => {
        const c = colSpec(el.dataset.c), k = el.dataset.k;
        if (k === "include") c.include = el.checked;
        else if (k === "name") c.name = el.value.trim() || c.source;
        else if (k === "fill") c.fill = el.value;
        else c[k] = el.value;
        changed({ redraw: k === "nulls" || k === "include" });
      });
    });
    q("#dsAll")?.addEventListener("change", (e) => { st.tf.columns.forEach((c) => { c.include = e.target.checked; }); changed(); });
    work.querySelectorAll("[data-delcomp]").forEach((b) => b.addEventListener("click", () => { st.tf.computed.splice(Number(b.dataset.delcomp), 1); changed(); }));
    work.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", () => { steps[Number(b.dataset.undo)].undo(); changed(); }));
    q("#dsReset")?.addEventListener("click", () => { st.tf = { columns: st.tf.columns.map((c) => ({ source: c.source, include: true, name: c.source, type: "auto", text: "none", nulls: "keep", fill: "" })), computed: [], filter: "", distinct: false }; changed(); });
    ["#dsCompName", "#dsCompExpr", "#dsFilterExpr"].forEach((s) => q(s)?.addEventListener("focus", (e) => { lastFocus = e.target; }));
    work.querySelectorAll("[data-ins]").forEach((b) => b.addEventListener("click", () => {
      const t = lastFocus && lastFocus.id !== "dsCompName" ? lastFocus : q("#dsCompExpr");
      const pos = t.selectionStart ?? t.value.length, end = t.selectionEnd ?? pos;
      // Siempre se agrega en el cursor (nunca reemplaza); con un espacio si el vecino es una palabra o un cierre.
      const before = t.value.slice(0, pos), after = t.value.slice(end);
      const pre = /[\p{L}\p{N}_\])'"]$/u.test(before) ? " " : "";
      const post = /^[\p{L}\p{N}_\['"(]/u.test(after) ? " " : "";
      const ins = pre + b.dataset.ins + post;
      t.value = before + ins + after;
      t.focus(); t.selectionStart = t.selectionEnd = pos + pre.length + b.dataset.ins.length;
      lastFocus = t;
    }));
    q("#dsCompAdd").addEventListener("click", () => {
      const name = q("#dsCompName").value.trim(), expr = q("#dsCompExpr").value.trim();
      if (!name || !expr) { setStatus("La columna calculada necesita nombre y expresión.", "err"); return; }
      st.tf.computed.push({ name, expr });
      changed();
    });
    q("#dsFilterExpr").addEventListener("change", (e) => { st.tf.filter = e.target.value.trim(); changed({ redraw: false }); });
    q("#dsDistinct").addEventListener("change", (e) => { st.tf.distinct = e.target.checked; changed({ redraw: false }); });
  }

  function drawScript() {
    work.innerHTML = `
      <div class="ed-ds-scriptbar"><span class="ed-muted">Script que se añadirá a Carga de datos. Lo genera el asistente; para modificarlo a mano usa <strong>Editar script</strong>.</span>
        <span class="ed-ds-spacer"></span><button class="ho-btn" id="dsCopy">Copiar</button><button class="ho-btn" id="dsToEdit">Editar script</button></div>
      <pre class="ed-ds-code big">${esc(st.script || "// Valida la extracción para generar el script.")}</pre>`;
    q("#dsCopy").addEventListener("click", async () => { try { await navigator.clipboard.writeText(st.script); setStatus("Script copiado.", "ok"); } catch { setStatus("No se pudo copiar.", "err"); } });
    q("#dsToEdit").addEventListener("click", () => { st.view = "edit"; st.editText = null; draw(); });
  }

  function drawEdit() {
    if (st.editText == null) st.editText = st.script || "";
    work.innerHTML = `
      <div class="ed-ds-scriptbar"><span class="ed-muted">Modifica el bloque (campos del <code>LOAD</code>, <code>AS</code>, <code>WHERE</code>, el <code>SQL SELECT</code>…) y pulsa <strong>Aplicar script</strong>: los cambios vuelven al asistente visual y a la vista previa.</span>
        <span class="ed-ds-spacer"></span><button class="ho-btn" id="dsEditReset">Descartar cambios</button><button class="ho-btn primary" id="dsEditApply">Aplicar script</button></div>
      ${st.editErr ? `<div class="ed-ds-banner err">${esc(st.editErr)}</div>` : ""}
      <textarea class="ed-ds-edit" id="dsEditText" spellcheck="false" aria-label="Script de carga">${esc(st.editText)}</textarea>`;
    const ta = q("#dsEditText");
    ta.addEventListener("input", () => { st.editText = ta.value; });
    ta.addEventListener("keydown", (e) => { if (e.key === "Tab") { e.preventDefault(); const p = ta.selectionStart; ta.value = ta.value.slice(0, p) + "    " + ta.value.slice(ta.selectionEnd); ta.selectionStart = ta.selectionEnd = p + 4; st.editText = ta.value; } });
    q("#dsEditReset").addEventListener("click", () => { st.editText = null; st.editErr = null; draw(); });
    q("#dsEditApply").addEventListener("click", applyEditedScript);
  }

  async function applyEditedScript() {
    const btn = q("#dsEditApply");
    btn.disabled = true;
    try {
      const r = await parseLoadScript(conn.id, { script: st.editText, columns: st.raw?.columns || st.tf.columns.map((c) => c.source), params: params() });
      if (!r.ok) { st.editErr = r.message; draw(); return; }
      st.editErr = null;
      const p = r.params || {};
      const before = sourceKey();
      if (p.query) { st.useQuery = true; st.query = p.query; if (q("#dsQuery")) q("#dsQuery").value = p.query; if (q("#dsSqlBox")) q("#dsSqlBox").open = true; }
      else { st.useQuery = false; st.object = p.table || p.key || st.object; q("#dsObject").value = st.object; }
      if (p.database && conn.connector === "athena") { st.database = p.database; if (q("#dsDb")) q("#dsDb").value = p.database; }
      // En Athena «sin LIMIT» es big data (ya no existe la opción «Todo»).
      if (p.mode && isSql) { st.mode = conn.connector === "athena" && p.mode === "all" ? "big" : p.mode; q("#dsMode").value = st.mode; syncLimitBox(); }
      if (p.limit && isSql) { st.limit = p.limit; q("#dsLimit").value = p.limit; }
      if (p.tableName) { st.target = p.tableName; q("#dsTarget").value = p.tableName; }
      const t = p.transform || {};
      st.tf = { columns: (t.columns || []).map((c) => ({ fill: "", ...c })), computed: t.computed || [], filter: t.filter || "", distinct: !!t.distinct };
      st.editText = null;
      st.view = "preview";
      if (sourceKey() !== before || !st.raw) await validate();
      else { await retransform(); setStatus("Script aplicado: el asistente y la vista previa se actualizaron.", "ok"); }
    } catch (e) { st.editErr = e.message; draw(); }
    finally { if (q("#dsEditApply")) q("#dsEditApply").disabled = false; }
  }

  /* ============================ Eventos de la barra ============================ */
  m.querySelectorAll(".ed-ds-tab").forEach((b) => b.addEventListener("click", () => { st.view = b.dataset.view; if (st.view === "edit") st.editText = null; draw(); }));
  q("#dsValidate").addEventListener("click", validate);
  q("#dsObject").addEventListener("change", (e) => { st.object = e.target.value.trim(); invalidate("Cambiaste la tabla: vuelve a validar."); });
  q("#dsTarget").addEventListener("input", (e) => { st.target = e.target.value; changed({ redraw: false }); });
  /** Big data y «Todo» traen todas las filas: el campo «Cantidad de filas» no aplica y se oculta. */
  const syncLimitBox = () => {
    const box = q("#dsLimitBox");
    if (box) box.style.display = st.mode === "big" || st.mode === "all" || st.mode === "direct" ? "none" : "";
    const help = q("#dsModeHelp");
    if (help) {
      help.hidden = !MODE_HELP[st.mode];
      help.innerHTML = MODE_HELP[st.mode] || "";
    }
  };
  syncLimitBox();
  q("#dsMode")?.addEventListener("change", (e) => {
    st.mode = e.target.value; syncLimitBox();
    if (st.raw && sourceKey() !== st.validatedKey) invalidate("Cambiaste a muestra aleatoria: vuelve a validar para ver filas al azar.");
    changed({ redraw: st.view === "transform" });
  });
  q("#dsLimit")?.addEventListener("input", (e) => { st.limit = e.target.value; changed({ redraw: false }); });
  q("#dsQuery")?.addEventListener("change", (e) => { st.query = e.target.value; st.useQuery = !!st.query.trim(); invalidate("Cambiaste la consulta: vuelve a validar."); });
  q("#dsInsert").addEventListener("click", () => {
    const name = st.target.trim() || q("#dsTarget").placeholder || "Tabla";
    host.closeModal();
    host.insertScript(st.script, name);
  });
  q("#dsLoad")?.addEventListener("click", () => {
    if (!TRANSFORM_UI) {
      const list = paramsList();
      if (!list.length) return;
      saveSel();
      host.closeModal();
      if (host.loadMany) host.loadMany(conn, list); else list.forEach((p) => host.load(conn, p));
      return;
    }
    const p = params();
    host.closeModal();
    host.load(conn, p);
  });
  updateButtons();
  draw();
}
