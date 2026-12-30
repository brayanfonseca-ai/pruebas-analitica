// extension-props.js — Panel de propiedades de una extensión de Qlik Sense dentro de ZENTRA.
//
// Las extensiones traen su propio panel de propiedades en `definition` (el mismo que Qlik dibuja a la derecha:
// Aspecto, Tarjeta, Sparkline, Volteo…). ZENTRA ya ejecuta la extensión (extension-runtime.js) pero sin este
// módulo no mostraba ese panel, así que no se podían configurar sus opciones. Aquí se interpreta `definition` y
// se genera un panel editable con el estilo de ZENTRA; lo elegido se guarda en las propiedades del objeto
// (extProps por `ref`) que el runtime aplica al pintar.
//
// Soporta los componentes estándar del property panel de Qlik usados por las extensiones:
//   · type:"items" con component "accordion" / "expandable-items" (sección) / sin component (grupo)
//   · string            → campo de texto
//   · string + dropdown → lista desplegable (options [{value,label}])
//   · string + buttongroup / radiobuttons → grupo de botones
//   · boolean + switch  → interruptor (options [{value:true,…},{value:false,…}] o sí/no)
//   · number  + slider  → deslizador (min, max, step)
//   · component:"text"  → nota informativa (no editable)
// Visibilidad condicional: `show` puede ser booleano o función (data) => bool, evaluada sobre las props actuales.

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Lee el valor actual de una propiedad por su `ref` (admite rutas "a.b.c"). */
function getRef(props, ref, dflt) {
  if (!ref) return dflt;
  let o = props;
  for (const part of String(ref).split(".")) {
    if (o == null || typeof o !== "object") return dflt;
    o = o[part];
  }
  return o === undefined ? dflt : o;
}

/** Escribe el valor de una propiedad por su `ref` (crea los objetos intermedios). */
function setRef(props, ref, value) {
  const parts = String(ref).split(".");
  let o = props;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof o[parts[i]] !== "object" || o[parts[i]] === null) o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = value;
}

/** ¿Debe mostrarse este nodo? `show` ausente = sí; booleano = tal cual; función = se evalúa con las props. */
function visible(node, data) {
  const s = node.show;
  if (s === undefined || s === null) return true;
  if (typeof s === "function") { try { return !!s(data); } catch { return true; } }
  return !!s;
}

/** Normaliza las opciones de un control (pueden venir como array fijo o como función que las calcula). */
function resolveOptions(node, data) {
  let opts = node.options;
  if (typeof opts === "function") { try { opts = opts(data); } catch { opts = []; } }
  if (!Array.isArray(opts)) return [];
  return opts.map((o) => (o && typeof o === "object") ? { value: o.value, label: o.label ?? String(o.value) } : { value: o, label: String(o) });
}

/** Valor por defecto de un nodo de propiedad. */
function nodeDefault(node) {
  if ("defaultValue" in node && typeof node.defaultValue !== "function") return node.defaultValue;
  if (node.type === "boolean") return false;
  if (node.type === "number") return node.min ?? 0;
  return "";
}

/* =========================== Render de un control =========================== */

function controlHtml(id, node, props) {
  const ref = node.ref;
  const label = node.label || ref || "";
  const val = getRef(props, ref, nodeDefault(node));

  // Nota informativa (no editable).
  if (node.component === "text" && !ref) {
    return `<p class="ho-p-hint ho-ext-note">${esc(label)}</p>`;
  }

  // Interruptor (boolean).
  if (node.type === "boolean" || node.component === "switch") {
    const on = val === true || val === "true";
    return `<label class="ho-check ho-ext-ctl"><input type="checkbox" data-ext-ref="${esc(ref)}" data-ext-kind="boolean" ${on ? "checked" : ""}/> ${esc(label)}</label>`;
  }

  // Deslizador (number + slider).
  if (node.component === "slider" || (node.type === "number" && (node.min !== undefined || node.max !== undefined))) {
    const min = node.min ?? 0, max = node.max ?? 100, step = node.step ?? 1;
    const num = Number.isFinite(+val) ? +val : min;
    return `<div class="ho-p-field ho-ext-ctl">
      <label class="ho-p-label">${esc(label)} <span class="ho-ext-sliderval" data-ext-out="${esc(ref)}">${esc(num)}</span></label>
      <input type="range" data-ext-ref="${esc(ref)}" data-ext-kind="number" min="${min}" max="${max}" step="${step}" value="${num}" />
    </div>`;
  }

  // Número simple.
  if (node.type === "number") {
    return `<div class="ho-p-field ho-ext-ctl"><label class="ho-p-label">${esc(label)}</label>
      <input type="number" data-ext-ref="${esc(ref)}" data-ext-kind="number" value="${esc(val)}" /></div>`;
  }

  // Lista desplegable.
  if (node.component === "dropdown") {
    const opts = resolveOptions(node, props);
    return `<div class="ho-p-field ho-ext-ctl"><label class="ho-p-label">${esc(label)}</label>
      <select data-ext-ref="${esc(ref)}" data-ext-kind="string">
        ${opts.map((o) => `<option value="${esc(o.value)}" ${String(o.value) === String(val) ? "selected" : ""}>${esc(o.label)}</option>`).join("")}
      </select></div>`;
  }

  // Grupo de botones (buttongroup / radiobuttons).
  if (node.component === "buttongroup" || node.component === "radiobuttons") {
    const opts = resolveOptions(node, props);
    return `<div class="ho-p-field ho-ext-ctl"><label class="ho-p-label">${esc(label)}</label>
      <div class="ho-seg ho-ext-seg">${opts.map((o) => `<button type="button" class="${String(o.value) === String(val) ? "on" : ""}" data-ext-ref="${esc(ref)}" data-ext-kind="string" data-ext-val="${esc(o.value)}">${esc(o.label)}</button>`).join("")}</div></div>`;
  }

  // Texto (string, por defecto).
  return `<div class="ho-p-field ho-ext-ctl"><label class="ho-p-label">${esc(label)}</label>
    <input type="text" data-ext-ref="${esc(ref)}" data-ext-kind="string" value="${esc(val)}" ${node.expression ? `placeholder="Texto o expresión (=…)"` : ""} /></div>`;
}

/* =========================== Recorrido del árbol =========================== */

/** Recorre los items de un contenedor y devuelve el HTML de sus hijos visibles. */
function renderItems(items, props, depth) {
  if (!items || typeof items !== "object") return "";
  const entries = Array.isArray(items) ? items.map((v, i) => [i, v]) : Object.entries(items);
  return entries.map(([key, node]) => renderNode(key, node, props, depth)).filter(Boolean).join("");
}

/** Decide cómo dibujar un nodo según su forma (sección / grupo / control). */
function renderNode(key, node, props, depth) {
  if (!node || typeof node !== "object") return "";
  // Las dimensiones, medidas y el orden los gestiona el panel nativo de ZENTRA (Datos / Ordenar).
  if (node.uses === "dimensions" || node.uses === "measures" || node.uses === "sorting") return "";
  if (!visible(node, props)) return "";

  // Contenedor con items.
  if (node.type === "items" || node.items) {
    // "settings" es el contenedor de todo lo visual: se entra sin dibujar encabezado propio.
    if (node.uses === "settings") return renderItems(node.items, props, depth);

    const inner = renderItems(node.items, props, depth + 1);
    if (!inner.trim()) return "";
    const isSection = node.component === "expandable-items" || node.component === "accordion" || depth === 0;
    if (isSection) {
      return `<div class="ho-ext-sec"><div class="ho-ext-sec-h">${esc(node.label || "")}</div><div class="ho-ext-sec-body">${inner}</div></div>`;
    }
    // Grupo dentro de una sección.
    return `<div class="ho-ext-group">${node.label ? `<div class="ho-ext-group-h">${esc(node.label)}</div>` : ""}${inner}</div>`;
  }

  // Control de hoja (tiene ref o es una nota).
  if (node.ref || node.component === "text") return controlHtml(key, node, props);
  return "";
}

/* =========================== API pública =========================== */

/**
 * Dibuja el panel de propiedades de una extensión dentro de `container`.
 * @param container  elemento donde inyectar el panel
 * @param mod        módulo de la extensión (con .definition)
 * @param props      objeto de propiedades del objeto de la hoja (se lee y se escribe extProps)
 * @param onChange   callback() tras cada cambio: guarda y repinta el objeto
 */
export function renderExtensionProps(container, mod, props, onChange) {
  const def = mod && mod.definition;
  if (!def || typeof def !== "object") {
    container.innerHTML = `<p class="ho-p-hint">Esta extensión no declara opciones configurables.</p>`;
    return;
  }
  if (!props.extProps || typeof props.extProps !== "object") props.extProps = {};
  const data = props.extProps;

  const draw = () => {
    const html = renderItems(def.items || {}, data, 0);
    container.innerHTML = html.trim() ? html : `<p class="ho-p-hint">Esta extensión no tiene opciones de aspecto configurables.</p>`;
    wire();
  };

  const commit = (ref, kind, raw) => {
    let value = raw;
    if (kind === "boolean") value = !!raw;
    else if (kind === "number") value = raw === "" ? "" : Number(raw);
    setRef(data, ref, value);
    onChange && onChange();
    // Repinta el panel: las condiciones `show` pueden haber cambiado qué controles se ven.
    draw();
  };

  function wire() {
    // Texto y número (input directo): se guarda al salir del campo para no repintar en cada tecla.
    container.querySelectorAll('input[type="text"][data-ext-ref], input[type="number"][data-ext-ref]').forEach((el) => {
      el.addEventListener("change", () => commit(el.dataset.extRef, el.dataset.extKind, el.value));
    });
    // Interruptor.
    container.querySelectorAll('input[type="checkbox"][data-ext-ref]').forEach((el) => {
      el.addEventListener("change", () => commit(el.dataset.extRef, "boolean", el.checked));
    });
    // Lista desplegable.
    container.querySelectorAll("select[data-ext-ref]").forEach((el) => {
      el.addEventListener("change", () => commit(el.dataset.extRef, el.dataset.extKind, el.value));
    });
    // Deslizador: el número al lado se actualiza en vivo; se guarda al soltar.
    container.querySelectorAll('input[type="range"][data-ext-ref]').forEach((el) => {
      const out = container.querySelector(`[data-ext-out="${CSS.escape(el.dataset.extRef)}"]`);
      el.addEventListener("input", () => { if (out) out.textContent = el.value; });
      el.addEventListener("change", () => commit(el.dataset.extRef, "number", el.value));
    });
    // Grupo de botones.
    container.querySelectorAll(".ho-ext-seg button[data-ext-ref]").forEach((el) => {
      el.addEventListener("click", () => commit(el.dataset.extRef, el.dataset.extKind, el.dataset.extVal));
    });
  }

  draw();
}
