// publish-modal.js — modales compartidos del ciclo de vida de una app entre espacios (Qlik):
//   · openPublishModal(app, {onDone})  → publica una app de desarrollo en un espacio GESTIONADO
//                                         (como copia nueva o reemplazando una versión publicada).
//   · openMoveModal(app, {onDone})     → mueve la app entre Personal y un espacio COMPARTIDO.
// Los usan el catálogo (menú «⋯») y el interior de la app. El servidor vuelve a validar cada derecho.

import * as api from "./api.js";
import { authService } from "./auth-service.js";
import { esc, modal, toast, fmtDate } from "./ui-kit.js";

export const ROLE_LABEL = { owner: "Dueño", manage: "Gestionar", edit: "Editar", view: "Ver", publish: "Publicar", contribute: "Contribuir", operate: "Operar" };
export const SPACE_TYPE_LABEL = { shared: "Compartido", managed: "Gestionado" };
/** «owner» (quien creó el espacio) tiene todos los roles; un administrador (users:manage) puede todo. */
export const hasRole = (space, ...roles) => {
  const mine = space.my_roles || [];
  if (mine.includes("owner")) return true;
  try { if (authService.can("users:manage")) return true; } catch { /* sin sesión */ }
  return mine.some((r) => roles.includes(r));
};

/** ¿Es una copia publicada (solo lectura)? */
export const isPublishedCopy = (app) => !!app?.source_app_id;

/** Texto de la etapa/espacio de una app para chips y tarjetas. */
export function spaceLabel(app) {
  if (!app) return "Personal";
  return app.space_name || (app.space_id ? "Espacio" : "Personal");
}

const STATUS = (id) => `<p class="cfg-err" id="${id}" hidden></p>`;
const showErr = (el, msg) => { el.textContent = msg; el.hidden = false; };

/* ----------------------- Publicar ----------------------- */
export async function openPublishModal(app, { onDone } = {}) {
  const m = modal({
    title: `Publicar «${app.name}»`,
    wide: true,
    body: `<p class="cfg-muted" id="pbLoad">Cargando espacios…</p><div id="pbBody" hidden></div>${STATUS("pbErr")}`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="pbGo" disabled>Publicar</button>`,
  });
  const $ = (s) => m.el.querySelector(s);
  let spaces = [], pubs = [];
  try {
    const [all, list] = await Promise.all([api.listSpaces(), api.listPublications(app.id).catch(() => null)]);
    spaces = all.filter((s) => s.type === "managed" && hasRole(s, "publish", "manage"));
    // GET /apps/{id}/publications devuelve {source, copies}: las versiones publicadas son «copies».
    pubs = Array.isArray(list) ? list : (Array.isArray(list?.copies) ? list.copies : []);
  } catch (e) {
    $("#pbLoad").hidden = true; showErr($("#pbErr"), `No se pudieron cargar los espacios: ${e.message}`);
    return m;
  }
  $("#pbLoad").hidden = true;
  const body = $("#pbBody"); body.hidden = false;
  if (!spaces.length) {
    // Si la persona puede publicar (apps:publish) pero aún no tiene un espacio de producción, lo crea aquí mismo y publica en él.
    const canCreate = authService.can("apps:publish") || authService.can("users:manage");
    if (!canCreate) {
      body.innerHTML = `<div class="cfg-callout">No tienes ningún <strong>espacio gestionado</strong> donde puedas publicar. Pide a un administrador el permiso
        <em>Publicación</em>, o que te dé el rol <em>Publicar</em> o <em>Gestionar</em> en un espacio de producción.</div>`;
      return m;
    }
    body.innerHTML = `
      <div class="cfg-callout">Aún no tienes un <strong>espacio de producción</strong>. Crea uno ahora y publica «${esc(app.name)}» en él; quedarás como su dueño.</div>
      <div class="cfg-form">
        <label>Nombre del espacio de producción<input id="pbNewSpace" type="text" value="Producción" autocomplete="off" /></label>
        <label>Nombre de la copia publicada<input id="pbNewName" type="text" value="${esc(app.name)}" autocomplete="off" /></label>
      </div>`;
    const go = $("#pbGo"); go.disabled = false; go.textContent = "Crear espacio y publicar";
    go.addEventListener("click", async () => {
      $("#pbErr").hidden = true;
      const spaceName = ($("#pbNewSpace")?.value || "").trim();
      const copyName = ($("#pbNewName")?.value || app.name).trim();
      if (!spaceName) { showErr($("#pbErr"), "Escribe el nombre del espacio de producción."); return; }
      go.disabled = true; go.textContent = "Creando y publicando…";
      try {
        const space = await api.createSpace({ name: spaceName, type: "managed", description: "Espacio de producción." });
        const payload = { space_id: space.id, mode: "new" };
        if (copyName && copyName !== app.name) payload.name = copyName;
        const published = await api.publishApp(app.id, payload);
        toast(`«${app.name}» publicada en «${spaceName}»${published?.publish_version ? ` · v${published.publish_version}` : ""}.`);
        m.close();
        if (onDone) onDone(published);
      } catch (e) { showErr($("#pbErr"), e.message); go.disabled = false; go.textContent = "Crear espacio y publicar"; }
    });
    return m;
  }
  const st = { space: spaces[0].id, mode: "new", target: "" };
  const pubsIn = () => pubs.filter((p) => p.space_id === st.space);
  // Si la app ya está publicada en el espacio, lo normal es reemplazar esa versión (no duplicarla en producción).
  const defaultMode = () => { st.mode = pubsIn().length ? "replace" : "new"; };
  defaultMode();
  const paint = () => {
    const inSpace = pubsIn();
    if (st.mode === "replace" && !inSpace.some((p) => p.id === st.target)) st.target = inSpace[0]?.id || "";
    body.innerHTML = `
      <div class="cfg-form">
        <label>Espacio gestionado (producción)
          <select id="pbSpace">${spaces.map((s) => `<option value="${esc(s.id)}" ${s.id === st.space ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
        <fieldset style="border:0;padding:0;margin:0;display:flex;flex-direction:column;gap:8px">
          <label style="flex-direction:row;align-items:center;gap:8px"><input type="radio" name="pbMode" value="new" ${st.mode === "new" ? "checked" : ""} /> Publicar como nueva</label>
          <label style="flex-direction:row;align-items:center;gap:8px;${inSpace.length ? "" : "opacity:.55"}"><input type="radio" name="pbMode" value="replace" ${st.mode === "replace" ? "checked" : ""} ${inSpace.length ? "" : "disabled"} />
            Reemplazar la versión publicada</label>
        </fieldset>
        ${st.mode === "new"
          ? `<label>Nombre de la copia publicada<input id="pbName" type="text" value="${esc(st._name ?? app.name)}" autocomplete="off" /></label>`
          : `<label>Versión que se reemplaza<select id="pbTarget">${inSpace.map((p) => `<option value="${esc(p.id)}" ${p.id === st.target ? "selected" : ""}>${esc(p.name)} · v${esc(p.publish_version)}${p.published_at ? ` · ${esc(fmtDate(p.published_at, false))}` : ""}</option>`).join("")}</select>
             <small>Quien ya usa esa versión verá los cambios; sube el número de versión.</small></label>`}
        ${!inSpace.length ? `<small>Todavía no hay una versión publicada de esta app en este espacio, así que solo puedes publicarla como nueva.</small>` : ""}
      </div>`;
    $("#pbGo").disabled = st.mode === "replace" && !st.target;
    $("#pbGo").textContent = st.mode === "replace" ? "Reemplazar versión" : "Publicar";
  };
  try { paint(); } catch (e) { showErr($("#pbErr"), `No se pudo preparar la publicación: ${e.message}`); return m; }
  body.addEventListener("change", (e) => {
    if (e.target.id === "pbSpace") { st.space = e.target.value; defaultMode(); paint(); }
    else if (e.target.name === "pbMode") { st._name = $("#pbName")?.value ?? st._name; st.mode = e.target.value; paint(); }
    else if (e.target.id === "pbTarget") st.target = e.target.value;
  });
  body.addEventListener("input", (e) => { if (e.target.id === "pbName") st._name = e.target.value; });
  $("#pbGo").addEventListener("click", async () => {
    $("#pbErr").hidden = true;
    const payload = { space_id: st.space, mode: st.mode };
    if (st.mode === "replace") payload.target_app_id = st.target;
    else { const n = (st._name ?? app.name).trim(); if (!n) { showErr($("#pbErr"), "Escribe el nombre de la copia."); return; } if (n !== app.name) payload.name = n; }
    const btn = $("#pbGo"); btn.disabled = true; btn.textContent = "Publicando…";
    try {
      const published = await api.publishApp(app.id, payload);
      const sp = spaces.find((s) => s.id === st.space);
      toast(`«${app.name}» publicada en «${sp?.name || "el espacio"}»${published?.publish_version ? ` · v${published.publish_version}` : ""}.`);
      m.close();
      if (onDone) onDone(published);
    } catch (e) { showErr($("#pbErr"), e.message); btn.disabled = false; btn.textContent = st.mode === "replace" ? "Reemplazar versión" : "Publicar"; }
  });
  return m;
}

/* ----------------------- Mover entre Personal y espacios compartidos ----------------------- */
export async function openMoveModal(app, { onDone } = {}) {
  const m = modal({
    title: `Mover «${app.name}»`,
    body: `<p class="cfg-muted" id="mvLoad">Cargando espacios…</p><div id="mvBody" hidden></div>${STATUS("mvErr")}`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="mvGo" disabled>Mover</button>`,
  });
  const $ = (s) => m.el.querySelector(s);
  let spaces = [];
  try { spaces = (await api.listSpaces()).filter((s) => s.type === "shared" && hasRole(s, "edit", "manage")); }
  catch (e) { $("#mvLoad").hidden = true; showErr($("#mvErr"), `No se pudieron cargar los espacios: ${e.message}`); return m; }
  $("#mvLoad").hidden = true;
  const body = $("#mvBody"); body.hidden = false;
  const current = app.space_id || "";
  let choice = current;
  const paint = () => {
    body.innerHTML = `<div class="cfg-form">
      <p class="cfg-hint" style="margin:0">Personal: solo la ves tú. En un espacio compartido el equipo puede verla y editarla según su rol.</p>
      <label style="flex-direction:row;align-items:center;gap:8px"><input type="radio" name="mvSp" value="" ${choice === "" ? "checked" : ""} /> Personal${current === "" ? " (actual)" : ""}</label>
      ${spaces.map((s) => `<label style="flex-direction:row;align-items:center;gap:8px"><input type="radio" name="mvSp" value="${esc(s.id)}" ${choice === s.id ? "checked" : ""} />
        ${esc(s.name)}${s.id === current ? " (actual)" : ""} <small>${(s.my_roles || []).map((r) => ROLE_LABEL[r] || r).join(", ")}</small></label>`).join("")}
      ${spaces.length ? "" : `<small>No tienes espacios compartidos donde puedas editar. Crea uno en la página Espacios.</small>`}</div>`;
    $("#mvGo").disabled = choice === current;
  };
  try { paint(); } catch (e) { showErr($("#pbErr"), `No se pudo preparar la publicación: ${e.message}`); return m; }
  body.addEventListener("change", (e) => { if (e.target.name === "mvSp") { choice = e.target.value; paint(); } });
  $("#mvGo").addEventListener("click", async () => {
    $("#mvErr").hidden = true;
    const btn = $("#mvGo"); btn.disabled = true;
    try {
      const updated = await api.moveAppToSpace(app.id, choice || null);
      const sp = spaces.find((s) => s.id === choice);
      toast(choice ? `«${app.name}» movida a «${sp?.name || "el espacio"}».` : `«${app.name}» vuelve a Personal.`);
      m.close();
      if (onDone) onDone(updated);
    } catch (e) { showErr($("#mvErr"), e.message); btn.disabled = false; }
  });
  return m;
}
