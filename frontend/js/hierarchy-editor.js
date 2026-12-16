// hierarchy-editor.js — editor de dimensiones jerárquicas (drill-down), compartido por «Elementos maestros» (hoja) y la
// «Capa de negocio». Ambos guardan la misma dimensión maestra: {kind:"dimension", name, description, levels:[campo…]}.
// El orden de los niveles es el orden del desglose: de lo general a lo específico (p. ej. País › Departamento › Ciudad).

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const ICON = {
  hierarchy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M12 12H6v4M12 12h6v4"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  up: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>`,
  down: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M6 7l1 13a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-13"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
};

export const HIERARCHY_ICON = ICON.hierarchy;

/** Niveles (nombres de campo) de una dimensión maestra jerárquica. */
export const levelNames = (m) => (m?.resolved?.levels || []).map((l) => l.field);
export const isHierarchy = (m) => m?.kind === "dimension" && m?.resolved?.hierarchy === true;

/**
 * @param {object} o
 *  fields: [{field, label?}] campos que se pueden usar como nivel · item: {name, description, levels:[campo]} al editar
 *  onSave({name, description, levels}) → Promise (si lanza, el mensaje se muestra y el editor sigue abierto)
 *  onDelete() → Promise (opcional; solo al editar) · onClose()
 */
export function openHierarchyEditor(o) {
  const item = o.item || null;
  const options = (o.fields || []).map((f) => ({ value: f.field, label: f.label || f.display || f.field }));
  let levels = (item?.levels || []).filter((l) => options.some((x) => x.value === l));
  while (levels.length < 2) levels.push("");

  const bd = document.createElement("div");
  bd.className = "lm-modal-bd hy-bd";
  bd.innerHTML = `<div class="lm-modal hy-modal" role="dialog" aria-label="${item ? "Editar" : "Nueva"} dimensión jerárquica">
    <div class="lm-modal-head"><h3>${item ? "Editar dimensión jerárquica" : "Nueva dimensión jerárquica"}</h3><button class="lm-x" data-hy-close title="Cerrar">${ICON.close}</button></div>
    <div class="lm-modal-body">
      <p class="lm-modal-hint">Elige los campos en orden, de lo general a lo específico. En un gráfico se muestra el primer nivel; al hacer clic en un valor se baja al siguiente.</p>
      <label class="lm-field"><span>Nombre</span><input id="hyName" maxlength="80" placeholder="Ej: Geografía" value="${esc(item?.name || "")}"></label>
      <label class="lm-field"><span>Descripción (opcional)</span><input id="hyDesc" maxlength="200" value="${esc(item?.description || "")}"></label>
      <div class="hy-levels-head"><span>Niveles</span></div>
      <div class="hy-levels" id="hyLevels"></div>
      <button type="button" class="lm-btn-ghost hy-add" id="hyAdd"><span class="lm-ic">${ICON.plus}</span>Añadir nivel</button>
      <div class="hy-path" id="hyPath"></div>
      <div class="hy-msg" id="hyMsg" role="alert"></div>
    </div>
    <div class="lm-modal-foot">
      ${item && o.onDelete ? `<button class="lm-btn-ghost hy-del" id="hyDel">Eliminar</button>` : ""}
      <span class="hy-spacer"></span>
      <button class="lm-btn-ghost" data-hy-close>Cancelar</button>
      <button class="lm-btn-primary" id="hySave">${item ? "Guardar" : "Crear"}</button>
    </div>
  </div>`;
  document.body.appendChild(bd);

  const $ = (s) => bd.querySelector(s);
  const msg = (t) => { $("#hyMsg").textContent = t || ""; };
  const close = () => { bd.remove(); document.removeEventListener("keydown", onKey, true); o.onClose?.(); };
  const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  document.addEventListener("keydown", onKey, true);

  function paint() {
    const used = new Set(levels.filter(Boolean));
    $("#hyLevels").innerHTML = levels.map((v, i) => `
      <div class="hy-row" data-i="${i}">
        <span class="hy-num">${i + 1}</span>
        <select data-hy-pick aria-label="Nivel ${i + 1}">
          <option value="">Elige un campo…</option>
          ${options.map((x) => `<option value="${esc(x.value)}" ${x.value === v ? "selected" : ""} ${used.has(x.value) && x.value !== v ? "disabled" : ""}>${esc(x.label)}</option>`).join("")}
        </select>
        <button type="button" class="hy-ic" data-hy-up title="Subir" ${i === 0 ? "disabled" : ""}>${ICON.up}</button>
        <button type="button" class="hy-ic" data-hy-down title="Bajar" ${i === levels.length - 1 ? "disabled" : ""}>${ICON.down}</button>
        <button type="button" class="hy-ic danger" data-hy-rm title="Quitar nivel" ${levels.length <= 2 ? "disabled" : ""}>${ICON.trash}</button>
      </div>`).join("");
    const labelOf = (v) => options.find((x) => x.value === v)?.label || v;
    const chosen = levels.filter(Boolean);
    $("#hyPath").innerHTML = chosen.length ? chosen.map((v, i) => `${i ? '<span class="lm-arrow">›</span>' : ""}<span class="lm-level">${esc(labelOf(v))}</span>`).join("") : "";
    $("#hyAdd").disabled = levels.length >= options.length;
    $("#hySave").disabled = chosen.length < 2 || chosen.length !== levels.length || !$("#hyName").value.trim();
  }

  $("#hyLevels").addEventListener("change", (e) => {
    const row = e.target.closest(".hy-row"); if (!row || !e.target.matches("[data-hy-pick]")) return;
    levels[Number(row.dataset.i)] = e.target.value; msg(""); paint();
  });
  $("#hyLevels").addEventListener("click", (e) => {
    const btn = e.target.closest("button"); const row = e.target.closest(".hy-row"); if (!btn || !row || btn.disabled) return;
    const i = Number(row.dataset.i);
    if (btn.matches("[data-hy-up]")) [levels[i - 1], levels[i]] = [levels[i], levels[i - 1]];
    else if (btn.matches("[data-hy-down]")) [levels[i + 1], levels[i]] = [levels[i], levels[i + 1]];
    else if (btn.matches("[data-hy-rm]")) levels.splice(i, 1);
    paint();
  });
  $("#hyAdd").addEventListener("click", () => { levels.push(""); paint(); });
  $("#hyName").addEventListener("input", paint);
  bd.querySelectorAll("[data-hy-close]").forEach((b) => b.addEventListener("click", close));
  bd.addEventListener("mousedown", (e) => { if (e.target === bd) close(); });

  $("#hySave").addEventListener("click", async () => {
    const save = $("#hySave");
    save.disabled = true; msg("Guardando…");
    try {
      await o.onSave({ name: $("#hyName").value.trim(), description: $("#hyDesc").value.trim() || null, levels: levels.filter(Boolean) });
      close();
    } catch (e) { msg(e.message || String(e)); paint(); }
  });
  $("#hyDel")?.addEventListener("click", async () => {
    if (!confirm(`¿Eliminar la dimensión jerárquica «${item.name}»? Los gráficos que la usan quedarán sin esa dimensión.`)) return;
    try { await o.onDelete(); close(); } catch (e) { msg(e.message || String(e)); }
  });

  paint();
  $("#hyName").focus();
  return { close };
}
