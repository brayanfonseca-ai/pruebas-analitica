// hoja-containers.js — contenedores de la hoja (diseño, matriz y pestañas).
//
// Formato (todo vive en props del contenedor, así viaja con la hoja):
//   tabcontainer    props.children = [{id, type, props, tab}]   props.activeTab = índice de la pestaña activa
//   layoutcontainer props.children = [{id, type, props, x, y, w, h}]   x,y,w,h en % del contenedor (0–100)
//   matrixcontainer props.children = [{id, type, props}]   props.matrix = {rows, cols}; el hijo i ocupa la celda i
// Los hijos se pintan con el mismo código que los objetos de la hoja (el callback `mountChild`).

import { findPlacement } from "./hoja-layout.js";

export const CONTAINER_TYPES = ["layoutcontainer", "matrixcontainer", "tabcontainer"];
export const isContainer = (t) => CONTAINER_TYPES.includes(t);

const KIND = { tabcontainer: "tabs", layoutcontainer: "layout", matrixcontainer: "matrix" };
const NOUN = { tabcontainer: "pestañas", layoutcontainer: "diseño", matrixcontainer: "matriz" };

/** Garantiza los props mínimos del contenedor y devuelve su lista de hijos. */
export function ensureContainer(o) {
  const p = o.props;
  if (!Array.isArray(p.children)) p.children = [];
  if (o.type === "tabcontainer") {
    const a = Number(p.activeTab) | 0;
    p.activeTab = Math.max(0, Math.min(a, Math.max(0, p.children.length - 1)));
  }
  if (o.type === "matrixcontainer") {
    const m = p.matrix || {};
    p.matrix = { rows: Math.max(1, Math.min(12, m.rows | 0 || 2)), cols: Math.max(1, Math.min(12, m.cols | 0 || 2)) };
  }
  return p.children;
}

/** Busca un objeto hijo en cualquier contenedor de la hoja. */
export function findChild(objects, id) {
  for (const parent of objects) {
    if (!isContainer(parent.type) || !Array.isArray(parent.props?.children)) continue;
    const index = parent.props.children.findIndex((c) => c.id === id);
    if (index >= 0) return { parent, child: parent.props.children[index], index };
  }
  return null;
}

export const matrixSize = (o) => {
  const { rows, cols } = ensureContainer(o) && o.props.matrix;
  return { cols, rows: Math.max(rows, Math.ceil(o.props.children.length / cols)) };
};

export const tabTitle = (c, i, label) => (c.tab != null && c.tab !== "" ? c.tab : label || `Pestaña ${i + 1}`);

/**
 * Añade un hijo al contenedor. `at` = punto de soltado en % del contenedor (solo diseño) o índice de celda (matriz).
 * El hijo debe traer {id,type,props}. Devuelve el hijo ya colocado.
 */
export function addChild(o, child, { at, label } = {}) {
  const kids = ensureContainer(o);
  if (o.type === "tabcontainer") {
    child.tab = child.tab || label || `Pestaña ${kids.length + 1}`;
    kids.push(child);
    o.props.activeTab = kids.length - 1;
  } else if (o.type === "matrixcontainer") {
    const idx = Number.isInteger(at) ? Math.max(0, Math.min(at, kids.length)) : kids.length;
    kids.splice(idx, 0, child);
  } else {
    Object.assign(child, layoutRect(kids, at, child));
    kids.push(child);
  }
  return child;
}

export function removeChildFrom(o, id) {
  const kids = ensureContainer(o);
  const i = kids.findIndex((c) => c.id === id);
  if (i < 0) return null;
  const [c] = kids.splice(i, 1);
  if (o.type === "tabcontainer") o.props.activeTab = Math.max(0, Math.min(o.props.activeTab, kids.length - 1));
  return c;
}

/** Rectángulo (en %) para un hijo nuevo de un contenedor de diseño: ocupa todo si está vacío; si no, el hueco libre más cercano. */
export function layoutRect(kids, at, child) {
  if (!kids.length && !(child && child.w)) return { x: 0, y: 0, w: 100, h: 100 };
  const want = { x: Math.round(at?.x ?? 0), y: Math.round(at?.y ?? 0), w: child?.w || 50, h: child?.h || 50 };
  const r = findPlacement(kids, want, { cols: 100, maxRows: 100, visibleRows: 100, minW: 12, minH: 12, step: 5, near: 100 });
  if (r) return r.rect;
  const n = kids.length;
  return { x: (n * 8) % 50, y: (n * 8) % 50, w: want.w, h: want.h };
}

export function placeLayoutChild(el, c) {
  el.style.left = `${c.x}%`;
  el.style.top = `${c.y}%`;
  el.style.width = `${c.w}%`;
  el.style.height = `${c.h}%`;
}

const mk = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

function emptyBlock(o, h) {
  const def = h.getType(o.type);
  const msg = h.edit
    ? (o.type === "tabcontainer" ? "Arrastra gráficos aquí: cada uno será una pestaña"
      : o.type === "matrixcontainer" ? "Arrastra gráficos aquí: se colocan en la cuadrícula"
        : "Arrastra gráficos aquí y colócalos libremente")
    : "Contenedor vacío";
  return mk("div", "ho-cont-empty", `<span class="ho-cont-ico">${h.typeIcon(def.icon)}</span><strong>${h.esc(def.label)}</strong><small>${h.esc(msg)}</small>`);
}

/**
 * Pinta el contenido de un contenedor dentro de `body`.
 * h = { edit, esc, getType, typeIcon, mountChild(child, host, parent) → HTMLElement, disposeChild(id),
 *       mutate(fn) (historial + guardar), save(), rerender(), select(id), removeChild(id) }
 */
export function renderContainerBody(body, o, h) {
  const kids = ensureContainer(o);
  const kind = KIND[o.type];
  body.innerHTML = "";
  const wrap = mk("div", `ho-cont ho-cont-${kind}`);
  body.appendChild(wrap);

  if (!kids.length) { wrap.appendChild(emptyBlock(o, h)); return; }

  if (kind === "tabs") {
    const bar = mk("div", "ho-tabbar");
    bar.setAttribute("role", "tablist");
    const pane = mk("div", "ho-cont-pane");
    wrap.append(bar, pane);
    let shown = null;
    const paintBar = () => {
      bar.innerHTML = "";
      kids.forEach((c, i) => {
        const b = mk("button", `ho-tab${i === o.props.activeTab ? " active" : ""}`);
        b.type = "button";
        b.setAttribute("role", "tab");
        b.dataset.i = i;
        b.title = h.edit ? "Clic: ver · doble clic: renombrar" : "";
        const label = mk("span", "ho-tab-t");
        label.textContent = tabTitle(c, i, h.getType(c.type)?.label);
        b.appendChild(label);
        if (h.edit) {
          const x = mk("span", "ho-tab-x", "×");
          x.title = "Quitar la pestaña";
          x.addEventListener("click", (e) => { e.stopPropagation(); h.removeChild(c.id); });
          b.appendChild(x);
          label.addEventListener("dblclick", (e) => {
            e.stopPropagation();
            const inp = mk("input", "ho-tab-edit");
            inp.value = tabTitle(c, i, h.getType(c.type)?.label);
            label.replaceWith(inp);
            inp.focus(); inp.select();
            let done = false;
            const commit = (ok) => {
              if (done) return; done = true;
              const v = inp.value.trim();
              if (ok && v && v !== c.tab) h.mutate(() => { c.tab = v; });
              paintBar();
            };
            inp.addEventListener("keydown", (ev) => { ev.stopPropagation(); if (ev.key === "Enter") commit(true); else if (ev.key === "Escape") commit(false); });
            inp.addEventListener("blur", () => commit(true));
            inp.addEventListener("pointerdown", (ev) => ev.stopPropagation());
          });
        }
        b.addEventListener("pointerdown", (e) => { e.stopPropagation(); if (h.edit) h.select(o.id); });
        // Cambiar de pestaña en vista es navegación del lector: solo en edición se guarda como pestaña inicial.
        b.addEventListener("click", () => { if (o.props.activeTab !== i) { o.props.activeTab = i; paintBar(); paintPane(); if (h.edit) h.save(); } });
        bar.appendChild(b);
      });
    };
    const paintPane = () => {
      if (shown) h.disposeChild(shown);
      pane.innerHTML = "";
      const c = kids[o.props.activeTab];
      shown = c?.id || null;
      if (c) h.mountChild(c, pane, o);
    };
    paintBar();
    paintPane();
    return;
  }

  if (kind === "layout") {
    kids.forEach((c) => { const el = h.mountChild(c, wrap, o); placeLayoutChild(el, c); });
    return;
  }

  // Matriz: cuadrícula rows × cols; el hijo i ocupa la celda i.
  const { rows, cols } = matrixSize(o);
  wrap.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  wrap.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
  const cells = rows * cols;
  for (let i = 0; i < cells; i++) {
    const cell = mk("div", "ho-mx-cell");
    cell.dataset.cell = i;
    if (kids[i]) h.mountChild(kids[i], cell, o);
    else if (h.edit) cell.innerHTML = `<span class="ho-mx-hint">Celda libre</span>`;
    wrap.appendChild(cell);
  }
}

/* ---------------- Panel de propiedades (Datos) ---------------- */

export function containerPropsHtml(o, h) {
  const kids = ensureContainer(o);
  const { esc } = h;
  const rows = kids.map((c, i) => {
    const label = h.getType(c.type)?.label || c.type;
    const first = i === 0, last = i === kids.length - 1;
    return `<div class="ho-cc-row" data-cid="${esc(c.id)}">
      ${o.type === "tabcontainer"
        ? `<input class="ho-cc-name" data-cc-name value="${esc(tabTitle(c, i, label))}" aria-label="Título de la pestaña" />`
        : `<button type="button" class="ho-cc-pick" data-cc-pick title="Seleccionar para editar sus propiedades">${esc(label)}</button>`}
      ${o.type !== "layoutcontainer" ? `<button type="button" class="ho-mini" data-cc-up ${first ? "disabled" : ""} title="Subir">↑</button><button type="button" class="ho-mini" data-cc-down ${last ? "disabled" : ""} title="Bajar">↓</button>` : ""}
      <button type="button" class="ho-mini" data-cc-pick title="Editar propiedades">✎</button>
      <button type="button" class="ho-mini" data-cc-out title="Sacar a la hoja">⤴</button>
      <button type="button" class="ho-mini danger" data-cc-del title="Quitar del contenedor">✕</button>
    </div>`;
  }).join("");
  const m = o.props.matrix;
  return `
    <div class="ho-p-sec-sub">Contenido del contenedor de ${NOUN[o.type]}</div>
    ${o.type === "matrixcontainer" ? `
      <div class="ho-p-field ho-cc-dims">
        <label class="ho-p-label" for="mxRows">Filas</label><input id="mxRows" type="number" min="1" max="12" value="${m.rows}" />
        <label class="ho-p-label" for="mxCols">Columnas</label><input id="mxCols" type="number" min="1" max="12" value="${m.cols}" />
      </div>` : ""}
    ${kids.length ? `<div class="ho-cc-list">${rows}</div>` : `<p class="ho-p-hint">Vacío. Arrastra un gráfico desde el panel izquierdo sobre el contenedor, o arrastra un objeto de la hoja hasta él.</p>`}
    <p class="ho-p-hint">${o.type === "tabcontainer" ? "Cada hijo es una pestaña. Doble clic en el título de una pestaña para renombrarla."
      : o.type === "layoutcontainer" ? "Los hijos se mueven y redimensionan libremente dentro del contenedor."
        : "Los hijos se colocan en la cuadrícula por orden; si no caben, se añaden filas."}</p>`;
}

export function wireContainerProps(pane, o, h) {
  const kids = ensureContainer(o);
  const idOf = (el) => el.closest("[data-cid]")?.dataset.cid;
  const move = (id, d) => h.mutate(() => {
    const i = kids.findIndex((c) => c.id === id), j = i + d;
    if (i < 0 || j < 0 || j >= kids.length) return;
    [kids[i], kids[j]] = [kids[j], kids[i]];
    if (o.type === "tabcontainer") o.props.activeTab = j;
  }, true);
  pane.querySelectorAll("[data-cc-up]").forEach((b) => b.addEventListener("click", () => move(idOf(b), -1)));
  pane.querySelectorAll("[data-cc-down]").forEach((b) => b.addEventListener("click", () => move(idOf(b), 1)));
  pane.querySelectorAll("[data-cc-pick]").forEach((b) => b.addEventListener("click", () => h.select(idOf(b))));
  pane.querySelectorAll("[data-cc-out]").forEach((b) => b.addEventListener("click", () => h.extract(idOf(b))));
  pane.querySelectorAll("[data-cc-del]").forEach((b) => b.addEventListener("click", () => h.removeChild(idOf(b))));
  pane.querySelectorAll("[data-cc-name]").forEach((inp) => inp.addEventListener("change", () => {
    const c = kids.find((x) => x.id === idOf(inp));
    const v = inp.value.trim();
    if (c && v) h.mutate(() => { c.tab = v; }, true);
  }));
  const dim = (id, key) => pane.querySelector(id)?.addEventListener("change", (e) => {
    const v = Math.max(1, Math.min(12, Number(e.target.value) | 0 || 1));
    h.mutate(() => { o.props.matrix[key] = v; }, true);
  });
  dim("#mxRows", "rows");
  dim("#mxCols", "cols");
}
