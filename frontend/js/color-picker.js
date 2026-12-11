// color-picker.js — selector de color del panel de propiedades (como el de Qlik Sense):
// muestra de la paleta, selector de saturación/brillo con barra de tono y campo hexadecimal.
// Sustituye cada <input type="color"> del contenedor por un botón con el color y su código;
// al cerrar el selector escribe el valor en el input original y dispara «input» y «change»,
// así que los manejadores que ya escuchan esos inputs siguen funcionando sin cambios.

const NEUTRALS = ["#ffffff", "#dbe7f7", "#94a3b8", "#475569", "#1e293b", "#000000"];

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function hexToRgb(h) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(h || "").trim());
  if (!m) return null;
  let s = m[1];
  if (s.length === 3) s = s.split("").map((c) => c + c).join("");
  const n = parseInt(s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const rgbToHex = (r, g, b) => "#" + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx];
}
function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
/** Normaliza «abc», «#ABC» o «#aabbcc» a «#aabbcc»; null si no es un color válido. */
export function normHex(h) { const rgb = hexToRgb(h); return rgb ? rgbToHex(...rgb) : null; }

let open = null;
function close(commit = true) {
  if (!open) return;
  const o = open; open = null;
  o.el.remove();
  document.removeEventListener("mousedown", o.outside, true);
  document.removeEventListener("keydown", o.keys, true);
  if (commit && o.value !== o.start && o.input.isConnected) {
    o.input.value = o.value;
    o.input.dispatchEvent(new Event("input", { bubbles: true }));
    o.input.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

function openPicker(input, anchor, palette) {
  close();
  const start = normHex(input.value) || "#000000";
  let [h, s, v] = rgbToHsv(...hexToRgb(start));
  const el = document.createElement("div");
  el.className = "cp-pop";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-label", "Seleccionar color");
  const sw = (c) => `<button type="button" class="cp-sw" data-c="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`;
  el.innerHTML = `
    <div class="cp-sec">Paleta</div>
    <div class="cp-grid">${palette.map(sw).join("")}</div>
    <div class="cp-grid">${NEUTRALS.map(sw).join("")}</div>
    <div class="cp-sec">Personalizado</div>
    <div class="cp-sv" tabindex="0" aria-label="Saturación y brillo"><div class="cp-sv-white"></div><div class="cp-sv-black"></div><span class="cp-knob"></span></div>
    <div class="cp-hue" tabindex="0" aria-label="Tono"><span class="cp-hknob"></span></div>
    <div class="cp-row">
      <span class="cp-prev"></span>
      <label class="cp-hexl">Hex <input class="cp-hex" maxlength="7" spellcheck="false" aria-label="Código hexadecimal" /></label>
      <button type="button" class="cp-ok">Listo</button>
    </div>`;
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect();
  const W = 248, H = el.offsetHeight || 330;
  el.style.left = `${clamp(r.left, 8, window.innerWidth - W - 8)}px`;
  el.style.top = `${r.bottom + 6 + H > window.innerHeight ? Math.max(8, r.top - H - 6) : r.bottom + 6}px`;

  const sv = el.querySelector(".cp-sv"), hue = el.querySelector(".cp-hue"), hex = el.querySelector(".cp-hex");
  const state = { el, input, start, value: start, outside: null, keys: null };
  const paint = (fromHex = false) => {
    const val = rgbToHex(...hsvToRgb(h, s, v));
    state.value = val;
    sv.style.background = `hsl(${h}, 100%, 50%)`;
    el.querySelector(".cp-knob").style.cssText = `left:${s * 100}%;top:${(1 - v) * 100}%;background:${val}`;
    el.querySelector(".cp-hknob").style.left = `${(h / 360) * 100}%`;
    el.querySelector(".cp-prev").style.background = val;
    if (!fromHex) hex.value = val;
    el.querySelectorAll(".cp-sw").forEach((b) => b.classList.toggle("on", b.dataset.c.toLowerCase() === val));
    anchor.querySelector(".cp-btn-sw").style.background = val;
    anchor.querySelector(".cp-btn-hex").textContent = val;
  };
  const setHex = (c) => { const rgb = hexToRgb(c); if (!rgb) return false; [h, s, v] = rgbToHsv(...rgb); return true; };
  const drag = (target, fn) => target.addEventListener("pointerdown", (e) => {
    e.preventDefault(); target.setPointerCapture(e.pointerId); fn(e);
    const mv = (ev) => fn(ev);
    const up = () => { target.removeEventListener("pointermove", mv); target.removeEventListener("pointerup", up); };
    target.addEventListener("pointermove", mv); target.addEventListener("pointerup", up);
  });
  drag(sv, (e) => { const b = sv.getBoundingClientRect(); s = clamp((e.clientX - b.left) / b.width, 0, 1); v = 1 - clamp((e.clientY - b.top) / b.height, 0, 1); paint(); });
  drag(hue, (e) => { const b = hue.getBoundingClientRect(); h = clamp((e.clientX - b.left) / b.width, 0, 1) * 359.9; paint(); });
  sv.addEventListener("keydown", (e) => {
    const d = { ArrowLeft: [-0.02, 0], ArrowRight: [0.02, 0], ArrowUp: [0, 0.02], ArrowDown: [0, -0.02] }[e.key];
    if (d) { e.preventDefault(); s = clamp(s + d[0], 0, 1); v = clamp(v + d[1], 0, 1); paint(); }
  });
  hue.addEventListener("keydown", (e) => {
    const d = { ArrowLeft: -4, ArrowRight: 4 }[e.key];
    if (d) { e.preventDefault(); h = (h + d + 360) % 360; paint(); }
  });
  hex.addEventListener("input", () => { if (setHex(hex.value)) paint(true); });
  hex.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (setHex(hex.value)) paint(); close(); } });
  el.querySelectorAll(".cp-sw").forEach((b) => b.addEventListener("click", () => { setHex(b.dataset.c); paint(); close(); }));
  el.querySelector(".cp-ok").addEventListener("click", () => close());
  state.outside = (e) => { if (!el.contains(e.target) && !anchor.contains(e.target)) close(); };
  state.keys = (e) => { if (e.key === "Escape") { e.stopPropagation(); anchor.querySelector(".cp-btn-sw").style.background = start; anchor.querySelector(".cp-btn-hex").textContent = start; close(false); } };
  document.addEventListener("mousedown", state.outside, true);
  document.addEventListener("keydown", state.keys, true);
  open = state;
  paint();
  hex.focus(); hex.select();
}

/** Cambia cada input[type=color] de `root` por el botón del selector. Se puede llamar varias veces. */
export function enhanceColorInputs(root, palette) {
  root.querySelectorAll('input[type="color"]:not([data-cp])').forEach((input) => {
    input.dataset.cp = "1";
    input.hidden = true;
    const val = normHex(input.value) || "#000000";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cp-btn";
    btn.title = input.title || "Color";
    btn.setAttribute("aria-haspopup", "dialog");
    btn.innerHTML = `<span class="cp-btn-sw" style="background:${val}"></span><span class="cp-btn-hex">${val}</span><span class="cp-btn-caret" aria-hidden="true">▾</span>`;
    input.after(btn);
    btn.addEventListener("click", () => (open && open.input === input ? close() : openPicker(input, btn, palette)));
  });
}
