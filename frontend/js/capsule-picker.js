// capsule-picker.js — «Cargar cápsulas» en Carga de datos: lista las cápsulas de la persona (con búsqueda, filtros y vista
// previa), deja marcar una o varias y las carga como tablas de la app con un clic, sin pasar por la página de Cápsulas.
// Usa la misma lógica que «Usar en una app» (POST /apps/{app}/capsules/load): cada tabla queda alimentada por su cápsula
// (cada recarga trae su última versión) y el script de la app recibe un bloque por tabla.

import * as api from "./api.js";
import { esc, norm, modal } from "./ui-kit.js";
import { svg } from "./hub-nav.js";

const n0 = (n) => Number(n || 0).toLocaleString("es-CO");
const ACCENTS = ["#1f5fbf", "#0f766e", "#7c3aed", "#b45309", "#be123c", "#0369a1"];
const accentOf = (c) => c.color || ACCENTS[[...String(c.id)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % ACCENTS.length];
const FILTERS = [["all", "Todas"], ["mine", "Mías"], ["shared", "Compartidas conmigo"], ["org", "Organización"], ["certified", "Certificadas"]];
const inFilter = (c, f) => f === "all" || (f === "mine" && c.mine) || (f === "shared" && !c.mine && c.visibility !== "org")
  || (f === "org" && c.visibility === "org") || (f === "certified" && c.certified);

function sourceText(c) {
  if (c.source_kind === "upload") return `Archivo · ${c.source_table || ""}`;
  if (c.source_kind === "connection") return `Conexión · ${c.source_conn_name || "eliminada"} › ${c.source_table || ""}`;
  return `${c.source_app_name || "App eliminada"} › ${c.source_table || ""}`;
}

/**
 * Abre el selector. `appId`: app donde se cargan. `onLoaded(resultado)`: se llama al terminar con la respuesta del servidor
 * ({loaded, errors, script_note?, message}); el que llama refresca el script y avisa.
 */
export async function openCapsulePicker({ appId, onLoaded }) {
  const m = modal({
    title: "Cargar cápsulas", wide: true,
    body: `<div class="capk"><p class="cfg-muted" id="cpLoading">Cargando tus cápsulas…</p></div>`,
    actions: `<span class="capk-foot" id="cpNote" aria-live="polite"></span><button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="cpOk" disabled>Cargar cápsulas</button>`,
  });
  m.el.querySelector(".cfg-modal").classList.add("capk-wide");
  const root = m.el.querySelector(".capk"), ok = m.el.querySelector("#cpOk"), note = m.el.querySelector("#cpNote");

  let caps = [], used = new Map(), tableNames = new Map();
  try {
    const [list, usedBy, tables] = await Promise.all([api.listCapsules(), api.appCapsules(appId).catch(() => []), api.listTables(appId).catch(() => [])]);
    caps = list;
    used = new Map(usedBy.map((u) => [u.capsule_id, u.table_name]));
    tableNames = new Map(tables.map((t) => [norm(t.name), t.name]));
  } catch (e) { root.innerHTML = `<p class="cn-status err">${esc(e.message)}</p>`; return; }

  const st = { q: "", filter: "all", sel: new Map(), prev: null, busy: false };
  const visible = () => {
    const q = norm(st.q);
    return caps.filter((c) => inFilter(c, st.filter)
      && (!q || norm(`${c.name} ${c.description || ""} ${(c.tags || []).join(" ")} ${c.source_app_name || ""} ${c.source_conn_name || ""} ${c.source_table || ""} ${c.owner_name || ""}`).includes(q)));
  };

  function card(c) {
    const on = st.sel.has(c.id);
    const fed = used.get(c.id);
    const clash = !fed && tableNames.get(norm(c.name));
    return `<article class="cn-card capk-card ${on ? "sel" : ""} ${c.mine ? "" : "foreign"}" data-id="${esc(c.id)}" style="--cn-c:${accentOf(c)}" tabindex="0" role="checkbox" aria-checked="${on}" aria-label="Cápsula ${esc(c.name)}">
      <div class="cn-card-top">
        <input type="checkbox" class="capk-chk" ${on ? "checked" : ""} tabindex="-1" aria-hidden="true" />
        <span class="cn-tile" style="--cn-c:${accentOf(c)}">${svg("capsule")}</span>
        <div class="cn-card-t"><h3 title="${esc(c.name)}">${esc(c.name)}</h3><small title="${esc(sourceText(c))}">${esc(sourceText(c))}</small></div>
        ${c.certified ? `<i class="cn-badge ready" title="Certificada">Certificada</i>` : ""}
        <i class="cn-badge" title="Versión actual">v${c.current_version}</i>
      </div>
      <div class="capk-figs"><span><b>${n0(c.rows)}</b> filas</span><span><b>${n0(c.columns)}</b> columnas</span></div>
      ${c.description ? `<p class="capk-desc">${esc(c.description)}</p>` : ""}
      ${fed ? `<p class="capk-note ok">Ya está en la app como «${esc(fed)}»: se actualiza con su última versión.</p>`
        : clash ? `<p class="capk-note warn">Ya hay una tabla «${esc(clash)}» en la app: se reemplazará.</p>` : ""}
      <div class="cn-card-foot"><span class="cn-owner ${c.mine ? "mine" : ""}">${svg(c.mine ? "lock" : "share")}${c.mine ? "Tuya" : `De ${esc(c.owner_name || "otra persona")}`}</span>
        <button type="button" class="q-btn sm" data-prev="${esc(c.id)}">Vista previa</button></div>
    </article>`;
  }

  function paint() {
    const list = visible();
    root.innerHTML = `
      <div class="cfg-bar capk-bar">
        <div class="cfg-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input id="cpQ" type="search" placeholder="Buscar por nombre, etiqueta, app o dueño" value="${esc(st.q)}" aria-label="Buscar cápsulas" /></div>
        <select id="cpF" aria-label="Filtrar cápsulas">${FILTERS.map(([k, l]) => `<option value="${k}" ${st.filter === k ? "selected" : ""}>${l} (${caps.filter((c) => inFilter(c, k)).length})</option>`).join("")}</select>
        <span class="cfg-count">${list.length} de ${caps.length}</span>
      </div>
      ${!caps.length ? `<div class="cfg-card cn-empty"><div class="cn-empty-ic">${svg("capsule")}</div><h3>Aún no tienes cápsulas</h3>
          <p>Una cápsula guarda una tabla ya preparada para usarla en cualquier app. Créala desde la página de Cápsulas o desde una tabla de tus apps.</p>
          <a class="q-btn primary" href="capsulas.html?new=1" target="_blank" rel="noopener">+ Crear una cápsula</a></div>`
        : !list.length ? `<div class="cfg-card cn-empty"><p>Ninguna cápsula coincide con la búsqueda.</p></div>`
        : `<div class="cn-cards capk-grid">${list.map(card).join("")}</div>`}
      <div class="capk-prev" id="cpPrev" ${st.prev ? "" : "hidden"}></div>`;
    refresh();
    if (st.prev) drawPreview();
    const q = root.querySelector("#cpQ");
    q?.addEventListener("input", (e) => { st.q = e.target.value; const pos = e.target.selectionStart; paint(); const n = root.querySelector("#cpQ"); n.focus(); n.setSelectionRange(pos, pos); });
    root.querySelector("#cpF")?.addEventListener("change", (e) => { st.filter = e.target.value; paint(); });
    root.querySelectorAll(".capk-card").forEach((el) => {
      const toggle = () => {
        if (st.busy) return;
        const c = caps.find((x) => x.id === el.dataset.id);
        if (st.sel.has(c.id)) st.sel.delete(c.id); else st.sel.set(c.id, c);
        el.classList.toggle("sel", st.sel.has(c.id));
        el.setAttribute("aria-checked", st.sel.has(c.id));
        el.querySelector(".capk-chk").checked = st.sel.has(c.id);
        refresh();
      };
      el.addEventListener("click", (e) => { if (!e.target.closest("[data-prev]")) toggle(); });
      el.addEventListener("keydown", (e) => { if ((e.key === " " || e.key === "Enter") && !e.target.closest("[data-prev]")) { e.preventDefault(); toggle(); } });
    });
    root.querySelectorAll("[data-prev]").forEach((b) => b.addEventListener("click", (e) => {
      e.stopPropagation();
      st.prev = { id: b.dataset.prev, data: null, error: "" };
      const host = root.querySelector("#cpPrev"); host.hidden = false; drawPreview();
      api.capsulePreview(st.prev.id, { limit: 8 })
        .then((p) => { if (st.prev?.id === b.dataset.prev) { st.prev.data = p; drawPreview(); } })
        .catch((x) => { if (st.prev?.id === b.dataset.prev) { st.prev.error = x.message; drawPreview(); } });
      host.scrollIntoView({ block: "nearest" });
    }));
  }

  function drawPreview() {
    const host = root.querySelector("#cpPrev");
    if (!host || !st.prev) return;
    const c = caps.find((x) => x.id === st.prev.id), p = st.prev.data;
    host.innerHTML = `<div class="capk-prev-head"><strong>Vista previa de «${esc(c?.name)}»</strong>${p ? `<span>${n0(p.shown)} de ${n0(p.total)} filas</span>` : ""}
        <button type="button" class="q-btn sm" id="cpPrevX">Cerrar</button></div>
      ${st.prev.error ? `<p class="cn-status err">${esc(st.prev.error)}</p>` : !p ? `<p class="cfg-muted">Leyendo la cápsula…</p>`
        : `<div class="capk-prev-scroll"><table class="capk-prev-tbl"><thead><tr>${p.columns.slice(0, 14).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead>
          <tbody>${p.rows.map((r) => `<tr>${r.slice(0, 14).map((v) => `<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`}`;
    host.querySelector("#cpPrevX").addEventListener("click", () => { st.prev = null; host.hidden = true; host.innerHTML = ""; });
  }

  function refresh() {
    const n = st.sel.size;
    ok.disabled = st.busy || n === 0;
    ok.textContent = st.busy ? "Cargando…" : n > 1 ? `Cargar ${n} cápsulas` : "Cargar cápsula";
    if (!st.busy) {
      const replace = [...st.sel.values()].filter((c) => !used.get(c.id) && tableNames.get(norm(c.name))).length;
      note.textContent = n ? `${n} seleccionada${n === 1 ? "" : "s"}${replace ? ` · reemplaza ${replace} tabla${replace === 1 ? "" : "s"}` : ""}` : "Marca una o varias cápsulas";
      note.classList.remove("bad");
    }
  }

  ok.addEventListener("click", async () => {
    if (!st.sel.size || st.busy) return;
    st.busy = true; refresh();
    note.textContent = "Cargando las cápsulas en la app y actualizando el script…";
    try {
      const r = await api.loadCapsulesIntoApp(appId, [...st.sel.keys()].map((id) => ({ id })));
      if (!r.loaded.length) {
        st.busy = false; refresh();
        note.textContent = r.errors.map((e) => e.message).join(" · ") || "No se cargó ninguna cápsula.";
        note.classList.add("bad");
        return;
      }
      m.close();
      await onLoaded(r);
    } catch (e) {
      st.busy = false; refresh();
      note.textContent = e.message; note.classList.add("bad");
    }
  });

  paint();
  root.querySelector("#cpQ")?.focus();
}
