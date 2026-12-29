// espacios.js — Espacios (como en Qlik Cloud).
//
//  · Espacios compartidos (desarrollo): el equipo construye y prueba apps. Roles: Gestionar, Editar, Ver.
//  · Espacios gestionados (producción): reciben copias publicadas para consumo. Roles: Gestionar, Publicar,
//    Contribuir, Ver, Operar. Solo un administrador crea espacios gestionados.
//  · Personal: las apps que no están en ningún espacio (solo las ve su dueño).
// Lista (?), detalle (?space=<id>) con sus apps y el modal «Miembros» (usuarios, grupos o todos los usuarios).
// Todo pasa por /spaces y /apps; el servidor aplica las reglas.

import { renderNav, wireAppsButton, renderProfileMenu, svg } from "./hub-nav.js";
import { authService } from "./auth-service.js";
import * as api from "./api.js";
import { esc, norm, initials, fmtDate, toast, modal } from "./ui-kit.js";
import { ROLE_LABEL, hasRole, isPublishedCopy } from "./publish-modal.js";
import { appMenuBtn, registerApps, onAppsChanged } from "./app-menu.js";

if (!authService.isAuthenticated()) location.replace("index.html");

const main = document.getElementById("main");
const isAdmin = () => authService.can("users:manage");
const canCreateShared = () => isAdmin() || authService.can("charts:edit");
// Crear espacios gestionados (producción): el administrador o quien tenga el permiso «Publicación» (apps:publish).
const canCreateManaged = () => isAdmin() || authService.can("apps:publish");

export const ROLES_BY_TYPE = {
  shared: ["manage", "edit", "view"],
  managed: ["manage", "publish", "contribute", "view", "operate"],
};
const ROLE_HINT = {
  manage: "Administra el espacio y sus miembros",
  edit: "Crea y edita apps del espacio",
  view: "Abre las apps del espacio",
  publish: "Publica apps en el espacio (no las abre si no tiene Ver)",
  contribute: "Agrega hojas propias a las apps publicadas",
  operate: "Recarga los datos de las apps",
};
const TYPE_INFO = {
  shared: { title: "Espacios compartidos (desarrollo)", badge: "Compartido", stage: "desarrollo", desc: "Para construir y probar apps en equipo." },
  managed: { title: "Espacios gestionados (producción)", badge: "Gestionado", stage: "produccion", desc: "Para consumir versiones publicadas, de solo lectura." },
};

const st = { spaces: [], apps: [], loading: true, error: "", q: "" };
const spaceId = () => new URLSearchParams(location.search).get("space");

async function load() {
  st.loading = true;
  try {
    const [spaces, apps] = await Promise.all([api.listSpaces(), api.listApps().catch(() => [])]);
    st.spaces = spaces || []; st.apps = apps || []; st.error = "";
    registerApps(st.apps);
  } catch (e) { st.error = e.message; }
  st.loading = false;
}

const rolesText = (roles) => (roles || []).map((r) => ROLE_LABEL[r] || r).join(", ");
const typeBadge = (t) => `<span class="ds-stage ${TYPE_INFO[t]?.stage || "personal"}" title="${esc(TYPE_INFO[t]?.desc || "")}"><span class="ds-stage-dot"></span>${esc(TYPE_INFO[t]?.badge || t)}</span>`;
const spaceIcon = `<span class="q-create-ico" aria-hidden="true">${svg("spaces")}</span>`;

/* =======================  LISTA  ======================= */
function spaceCard(s) {
  const roles = s.my_roles || [];
  return `<article class="cn-card" data-space="${esc(s.id)}" tabindex="0" role="link" aria-label="Abrir ${esc(s.name)}" style="cursor:pointer">
    <div class="cn-card-top">${spaceIcon}
      <div class="cn-card-t"><h3 title="${esc(s.name)}">${esc(s.name)}</h3><small>${esc(s.description || TYPE_INFO[s.type]?.desc || "")}</small></div>
      ${typeBadge(s.type)}
    </div>
    <div class="cn-card-meta">
      <span class="cn-owner ${roles.length ? "" : "mine"}" title="Tus roles en este espacio">${svg("lock")}${roles.length ? esc(rolesText(roles)) : "Sin rol"}</span>
      <span class="cn-space">${s.apps_count ?? 0} ${(s.apps_count ?? 0) === 1 ? "app" : "apps"}</span>
      <span class="cn-space">${s.members_count ?? 0} ${(s.members_count ?? 0) === 1 ? "miembro" : "miembros"}</span>
    </div>
  </article>`;
}

function listView() {
  if (st.loading) return `<p class="cfg-muted">Cargando espacios…</p>`;
  if (st.error) return `<div class="cfg-card cfg-pad"><p class="cfg-err">No se pudieron cargar los espacios: ${esc(st.error)}</p></div>`;
  const q = norm(st.q);
  const list = st.spaces.filter((s) => !q || norm(`${s.name} ${s.description || ""}`).includes(q));
  const personal = st.apps.filter((a) => !a.space_id).length;
  const bar = `<div class="cfg-bar">
      <div class="cfg-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="spQ" type="search" placeholder="Buscar espacio" value="${esc(st.q)}" aria-label="Buscar espacios" /></div>
      <span class="cfg-count">${list.length} de ${st.spaces.length}</span>
      <a class="q-btn" href="catalogo.html" title="Apps que no están en ningún espacio">Personal · ${personal} ${personal === 1 ? "app" : "apps"}</a>
      <button type="button" class="q-btn primary" id="spNew" ${canCreateShared() ? "" : 'disabled title="Necesitas permiso para crear espacios"'}>+ Crear espacio</button>
    </div>`;
  const group = (type) => {
    const items = list.filter((s) => s.type === type);
    const body = items.length
      ? `<div class="cn-cards">${items.map(spaceCard).join("")}</div>`
      : `<div class="cfg-card cn-empty"><div class="cn-empty-ic">${svg("spaces")}</div><p>${st.spaces.some((s) => s.type === type) && q
        ? "Ningún espacio coincide con la búsqueda."
        : type === "shared" ? "No perteneces a ningún espacio compartido. Crea uno para trabajar en equipo."
          : canCreateManaged() ? "No hay espacios gestionados. Crea uno para publicar apps en producción." : "No tienes acceso a ningún espacio gestionado."}</p></div>`;
    return `<section class="cn-group" style="margin-bottom:22px">
      <h2 class="cn-group-h">${esc(TYPE_INFO[type].title)}<em>${items.length}</em></h2>${body}</section>`;
  };
  return bar + group("shared") + group("managed");
}

/* =======================  DETALLE  ======================= */
function appCard(a) {
  return `<article class="cn-card" data-app="${esc(a.id)}" style="cursor:pointer">
    <div class="cn-card-top"><span class="q-create-ico" aria-hidden="true">${svg("analyze")}</span>
      <div class="cn-card-t"><h3 title="${esc(a.name)}">${esc(a.name)}</h3>
        <small>${a.owner_name ? `${esc(a.owner_name)} · ` : ""}${a.sheets ? `${a.published}/${a.sheets} hojas publicadas` : "Sin hojas"}</small></div>
      <span class="ds-head-btns">${appMenuBtn(a.id)}</span>
    </div>
    <div class="cn-card-meta">
      ${isPublishedCopy(a) ? `<span class="ds-stage produccion"><span class="ds-stage-dot"></span>Publicada · v${esc(a.publish_version ?? 1)}</span>` : ""}
      ${a.published_at ? `<span class="cn-space">${esc(fmtDate(a.published_at, false))}</span>` : ""}
    </div>
  </article>`;
}

async function detailView(id) {
  main.innerHTML = `<p class="cfg-muted" style="padding:20px">Cargando espacio…</p>`;
  let s;
  try { s = await api.getSpace(id); }
  catch (e) {
    main.innerHTML = `<div class="q-greeting"><h1>Espacio</h1></div><div class="cfg-card cfg-pad"><p class="cfg-err">No se pudo abrir el espacio: ${esc(e.message)}</p>
      <a class="q-btn" href="espacios.html">← Volver a Espacios</a></div>`;
    return;
  }
  const listed = st.spaces.find((x) => x.id === id) || {};
  s = { ...listed, ...s };
  const manage = hasRole(s, "manage") || isAdmin();
  const apps = st.apps.filter((a) => a.space_id === id);
  main.innerHTML = `
    <div class="q-greeting">
      <div><h1>${esc(s.name)} ${typeBadge(s.type)}</h1>
        <p class="ds-page-sub">${esc(s.description || TYPE_INFO[s.type]?.desc || "")}</p></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <a class="q-btn" href="espacios.html">← Espacios</a>
        <button type="button" class="q-btn" id="spMembers" ${manage ? "" : 'disabled title="Solo quien gestiona el espacio"'}>${svg("users")} Miembros · ${s.members_count ?? 0}</button>
        <button type="button" class="q-btn" id="spEdit" ${manage ? "" : 'disabled title="Solo quien gestiona el espacio"'}>${svg("settings")} Editar</button>
        <button type="button" class="q-btn danger" id="spDel" ${manage ? "" : 'disabled title="Solo quien gestiona el espacio"'}>${svg("trash")} Eliminar</button>
      </div>
    </div>
    <p class="cfg-sub">Tus roles aquí: <strong>${esc(rolesText(s.my_roles) || "ninguno")}</strong>.
      ${s.type === "managed" ? "Las apps de este espacio son copias publicadas de solo lectura: se actualizan volviendo a publicar desde la app de desarrollo." : "Las apps de este espacio se editan en equipo según el rol de cada persona."}</p>
    <section class="cn-group"><h2 class="cn-group-h">Aplicaciones<em>${apps.length}</em></h2>
      ${apps.length ? `<div class="cn-cards">${apps.map(appCard).join("")}</div>`
        : `<div class="cfg-card cn-empty"><div class="cn-empty-ic">${svg("analyze")}</div><p>${s.type === "managed"
          ? "Aún no hay apps publicadas aquí. Publica una desde el menú «⋯» de una app de desarrollo."
          : "Aún no hay apps en este espacio. Mueve una desde Aplicaciones con «Mover a espacio…»."}</p>
          <a class="q-btn primary" href="catalogo.html">Ir a Aplicaciones</a></div>`}
    </section>`;
  main.querySelector("#spMembers")?.addEventListener("click", () => membersModal(s));
  main.querySelector("#spEdit")?.addEventListener("click", () => spaceFormModal(s));
  main.querySelector("#spDel")?.addEventListener("click", () => deleteModal(s, apps.length));
  main.querySelectorAll("[data-app]").forEach((c) => c.addEventListener("click", (e) => {
    if (e.target.closest("[data-appmenu]")) return;
    location.href = `app.html?app=${encodeURIComponent(c.dataset.app)}`;
  }));
}

/* =======================  CREAR / EDITAR / ELIMINAR  ======================= */
function spaceFormModal(space) {
  const editing = !!space;
  const m = modal({
    title: editing ? `Editar espacio · ${space.name}` : "Crear espacio",
    body: `<div class="cfg-form">
        <label>Nombre<input id="sName" type="text" value="${esc(space?.name || "")}" placeholder="Ventas – Desarrollo" autocomplete="off" maxlength="80" /></label>
        <label>Tipo
          <select id="sType" ${editing ? 'disabled title="El tipo no se cambia después de crear el espacio"' : ""}>
            <option value="shared" ${space?.type !== "managed" ? "selected" : ""}>Compartido (desarrollo)</option>
            <option value="managed" ${space?.type === "managed" ? "selected" : ""} ${!editing && !canCreateManaged() ? "disabled" : ""}>Gestionado (producción)${!editing && !canCreateManaged() ? " · necesita permiso de Publicación" : ""}</option>
          </select>
          <small id="sTypeHint"></small></label>
        <label>Descripción<input id="sDesc" type="text" value="${esc(space?.description || "")}" placeholder="Para qué sirve (opcional)" autocomplete="off" /></label>
      </div>
      <p class="cfg-err" id="sErr" hidden></p>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="sSave" ${editing ? "" : "disabled"}>${editing ? "Guardar cambios" : "Crear espacio"}</button>`,
  });
  const $ = (q) => m.el.querySelector(q);
  const hint = () => { $("#sTypeHint").textContent = TYPE_INFO[$("#sType").value]?.desc || ""; };
  hint();
  $("#sType").addEventListener("change", hint);
  $("#sName").addEventListener("input", () => { $("#sSave").disabled = !$("#sName").value.trim(); });
  $("#sSave").addEventListener("click", async () => {
    const err = $("#sErr"); err.hidden = true;
    const name = $("#sName").value.trim();
    if (!name) { err.textContent = "Escribe el nombre del espacio."; err.hidden = false; return; }
    const btn = $("#sSave"); btn.disabled = true;
    try {
      if (editing) {
        await api.updateSpace(space.id, { name, description: $("#sDesc").value.trim() });
        toast("Espacio actualizado.");
        m.close();
        await load();
        detailView(space.id);
      } else {
        const created = await api.createSpace({ name, type: $("#sType").value, description: $("#sDesc").value.trim() });
        toast("Espacio creado.");
        m.close();
        await load();
        if (created?.id) location.href = `espacios.html?space=${encodeURIComponent(created.id)}`;
        else renderList();
      }
    } catch (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; }
  });
  setTimeout(() => $("#sName").focus(), 0);
}

function deleteModal(space, appsCount) {
  const m = modal({
    title: "Eliminar espacio",
    body: `<p class="cfg-confirm">¿Eliminar el espacio <strong>${esc(space.name)}</strong>?${appsCount
      ? ` Tiene <strong>${appsCount}</strong> ${appsCount === 1 ? "aplicación" : "aplicaciones"}; el servidor no lo permite mientras no las muevas o elimines.` : ""}
      Sus miembros pierden el acceso que les daba. No se puede deshacer.</p><p class="cfg-err" id="dErr" hidden></p>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn danger" id="dGo">Eliminar</button>`,
  });
  m.el.querySelector("#dGo").addEventListener("click", async () => {
    const btn = m.el.querySelector("#dGo"); btn.disabled = true;
    try {
      await api.deleteSpace(space.id);
      toast("Espacio eliminado.");
      m.close();
      location.href = "espacios.html";
    } catch (e) { const er = m.el.querySelector("#dErr"); er.textContent = e.message; er.hidden = false; btn.disabled = false; }
  });
}

/* =======================  MIEMBROS  ======================= */
async function membersModal(space) {
  const valid = ROLES_BY_TYPE[space.type] || ROLES_BY_TYPE.shared;
  const m = modal({
    title: `Miembros · ${space.name}`,
    wide: true,
    body: `<p class="cfg-muted" id="mbLoad">Cargando miembros…</p><div id="mbBody" hidden></div><p class="cfg-err" id="mbErr" hidden></p>`,
    actions: `<button type="button" class="q-btn" data-x>Cancelar</button><button type="button" class="q-btn primary" id="mbSave" disabled>Guardar miembros</button>`,
  });
  const $ = (q) => m.el.querySelector(q);
  let members = [], owners = [], targets = { users: [], groups: [] };
  try {
    const [mm, tt] = await Promise.all([api.getSpaceMembers(space.id), api.spaceShareTargets()]);
    // El dueño es fijo: se muestra aparte, no se valida ni se envía en el PUT.
    owners = (mm || []).filter((x) => x.is_owner || (x.roles || []).includes("owner"));
    members = (mm || []).filter((x) => !owners.includes(x)).map((x) => ({ ...x, roles: (x.roles || []).filter((r) => valid.includes(r)) }));
    targets = { users: tt?.users || [], groups: tt?.groups || [] };
  } catch (e) { $("#mbLoad").hidden = true; const er = $("#mbErr"); er.textContent = e.message; er.hidden = false; return; }
  $("#mbLoad").hidden = true;
  const body = $("#mbBody"); body.hidden = false;
  const key = (x) => `${x.principal_type}:${x.principal_id}`;
  const nameOf = (x) => {
    if (x.principal_type === "all") return "Todos los usuarios";
    if (x.name) return x.name;
    const list = x.principal_type === "group" ? targets.groups : targets.users;
    return list.find((t) => t.id === x.principal_id)?.name || x.principal_id;
  };
  const kindLabel = { user: "Usuario", group: "Grupo", all: "Todos" };
  let q = "";
  const candidates = () => {
    const have = new Set([...owners, ...members].map(key));
    const n = norm(q);
    const all = [{ principal_type: "all", principal_id: "*", name: "Todos los usuarios", sub: "Cualquier persona con cuenta en ZENTRA" }]
      .concat(targets.groups.map((g) => ({ principal_type: "group", principal_id: g.id, name: g.name, sub: "Grupo" })))
      .concat(targets.users.map((u) => ({ principal_type: "user", principal_id: u.id, name: u.name, sub: u.email })));
    return all.filter((c) => !have.has(key(c)) && (!n || norm(`${c.name} ${c.sub || ""}`).includes(n))).slice(0, 8);
  };
  const paint = () => {
    const bad = members.some((x) => !x.roles.length);
    body.innerHTML = `
      <div class="cfg-callout">Roles válidos en un espacio ${space.type === "managed" ? "gestionado" : "compartido"}:
        ${valid.map((r) => `<strong>${esc(ROLE_LABEL[r])}</strong> (${esc(ROLE_HINT[r])})`).join(" · ")}.</div>
      <div class="cfg-search" style="max-width:none;margin-bottom:6px"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
        <input id="mbQ" type="search" placeholder="Agregar usuario, grupo o «Todos los usuarios»" value="${esc(q)}" aria-label="Buscar a quién agregar" autocomplete="off" /></div>
      <div class="cfg-card" style="margin-bottom:12px"><table class="cfg-table"><tbody>
        ${candidates().map((c) => `<tr><td><div class="cfg-user"><span class="cfg-avatar">${c.principal_type === "all" ? "∗" : esc(initials(c.name))}</span>
          <div><strong>${esc(c.name)}</strong><small>${esc(c.sub || "")}</small></div></div></td>
          <td class="cfg-actions"><button type="button" class="q-btn" data-add="${esc(key(c))}">+ Agregar</button></td></tr>`).join("")
          || `<tr><td class="cfg-empty">${q ? "Nadie más coincide con la búsqueda." : "Ya están todos agregados."}</td></tr>`}
      </tbody></table></div>
      <h3 class="cfg-h3">Con acceso <small class="cfg-muted">${owners.length + members.length}</small></h3>
      <div class="cfg-card"><table class="cfg-table">
        <thead><tr><th>Miembro</th>${valid.map((r) => `<th title="${esc(ROLE_HINT[r])}">${esc(ROLE_LABEL[r])}</th>`).join("")}<th></th></tr></thead>
        <tbody>${owners.map((x) => `<tr>
          <td><div class="cfg-user"><span class="cfg-avatar">${esc(initials(nameOf(x)))}</span>
            <div><strong>${esc(nameOf(x))}</strong><small>${esc(kindLabel[x.principal_type] || "")} · ${esc(ROLE_LABEL.owner)}</small></div></div></td>
          <td colspan="${valid.length}" class="cfg-muted" title="Quien creó el espacio tiene todos los roles">${esc(ROLE_LABEL.owner)} · todos los roles</td><td></td></tr>`).join("")}${members.map((x, i) => `<tr data-i="${i}">
          <td><div class="cfg-user"><span class="cfg-avatar">${x.principal_type === "all" ? "∗" : esc(initials(nameOf(x)))}</span>
            <div><strong>${esc(nameOf(x))}</strong><small>${esc(kindLabel[x.principal_type] || "")}${x.roles.length ? "" : " · elige al menos un rol"}</small></div></div></td>
          ${valid.map((r) => `<td><input type="checkbox" class="pm-cbx" data-role="${r}" ${x.roles.includes(r) ? "checked" : ""} aria-label="${esc(ROLE_LABEL[r])} para ${esc(nameOf(x))}" /></td>`).join("")}
          <td class="cfg-actions"><button type="button" class="cfg-icon danger" data-rm title="Quitar del espacio" aria-label="Quitar a ${esc(nameOf(x))}">${svg("trash")}</button></td></tr>`).join("")
          || (owners.length ? "" : `<tr><td colspan="${valid.length + 2}" class="cfg-empty">Nadie tiene acceso todavía. Agrega personas o grupos arriba.</td></tr>`)}</tbody>
      </table></div>`;
    $("#mbSave").disabled = bad;
    $("#mbSave").title = bad ? "Cada miembro necesita al menos un rol" : "";
  };
  paint();
  body.addEventListener("input", (e) => {
    if (e.target.id !== "mbQ") return;
    q = e.target.value; const pos = e.target.selectionStart; paint();
    const i = $("#mbQ"); i.focus(); i.setSelectionRange(pos, pos);
  });
  body.addEventListener("click", (e) => {
    const add = e.target.closest("[data-add]");
    if (add) {
      const [type, ...rest] = add.dataset.add.split(":");
      const id = rest.join(":");
      const c = { principal_type: type, principal_id: id, name: type === "all" ? "Todos los usuarios" : (type === "group" ? targets.groups : targets.users).find((t) => t.id === id)?.name, roles: ["view"] };
      members.push(c); q = ""; paint();
      return;
    }
    const rm = e.target.closest("[data-rm]");
    if (rm) { members.splice(+rm.closest("tr").dataset.i, 1); paint(); }
  });
  body.addEventListener("change", (e) => {
    const cb = e.target.closest("[data-role]");
    if (!cb) return;
    const x = members[+cb.closest("tr").dataset.i];
    x.roles = cb.checked ? [...new Set([...x.roles, cb.dataset.role])] : x.roles.filter((r) => r !== cb.dataset.role);
    paint();
  });
  $("#mbSave").addEventListener("click", async () => {
    const btn = $("#mbSave"); btn.disabled = true;
    $("#mbErr").hidden = true;
    try {
      await api.setSpaceMembers(space.id, members.map((x) => ({ principal_type: x.principal_type, principal_id: x.principal_id, roles: x.roles })));
      toast("Miembros actualizados.");
      m.close();
      await load();
      detailView(space.id);
    } catch (e) { const er = $("#mbErr"); er.textContent = e.message; er.hidden = false; btn.disabled = false; }
  });
}

/* =======================  ARRANQUE  ======================= */
function renderList() {
  main.innerHTML = `
    <div class="q-greeting"><h1>Espacios</h1></div>
    <p class="cfg-sub">Los espacios deciden quién ve y edita cada aplicación. En los <strong>compartidos</strong> el equipo desarrolla;
      en los <strong>gestionados</strong> se publican versiones de solo lectura para consumo. Lo que no está en un espacio es <strong>Personal</strong>.</p>
    <div class="cfg-pane">${listView()}</div>`;
  main.querySelector("#spNew")?.addEventListener("click", () => spaceFormModal(null));
  main.querySelector("#spQ")?.addEventListener("input", (e) => {
    st.q = e.target.value; const pos = e.target.selectionStart; renderList();
    const i = main.querySelector("#spQ"); i.focus(); i.setSelectionRange(pos, pos);
  });
  main.querySelectorAll("[data-space]").forEach((c) => {
    const go = () => { location.href = `espacios.html?space=${encodeURIComponent(c.dataset.space)}`; };
    c.addEventListener("click", go);
    c.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  });
}

async function route() {
  const id = spaceId();
  if (id) await detailView(id);
  else renderList();
}

renderNav("nav", { active: "espacios" });
wireAppsButton();
renderProfileMenu(authService);
onAppsChanged(async () => { await load(); route(); });

(async () => {
  if (!spaceId()) renderList();
  await load();
  route();
})();
