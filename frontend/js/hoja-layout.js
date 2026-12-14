// hoja-layout.js — motor de colocación de la hoja (funciones puras, sin DOM).
//
// Rejilla de `cols` columnas × filas ilimitadas (hasta `maxRows`). Un rectángulo es {x,y,w,h} en celdas.
// Lo usa app-hoja.js al soltar objetos nuevos, al mover/redimensionar y al meter hijos en un contenedor
// de diseño (allí la «rejilla» es de 100×100 unidades = porcentaje del contenedor).

export const rectsOverlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function bottomOf(objs, ignoreId) {
  let m = 0;
  for (const o of objs) if (o.id !== ignoreId) m = Math.max(m, o.y + o.h);
  return m;
}

/** ¿El rectángulo cabe dentro de la rejilla y no choca con ningún objeto (salvo `ignoreId`)? */
export function isFree(rect, objs, { cols, maxRows = 200, ignoreId } = {}) {
  if (rect.x < 0 || rect.y < 0 || rect.w < 1 || rect.h < 1) return false;
  if (rect.x + rect.w > cols || rect.y + rect.h > maxRows) return false;
  return !objs.some((o) => o.id !== ignoreId && rectsOverlap(o, rect));
}

/**
 * Colocación automática de un objeto que se suelta en (want.x, want.y) con tamaño want.w×want.h.
 *  1. «exact»   : el área está libre → se queda donde se soltó.
 *  2. «moved»   : hueco libre del tamaño pedido más cercano (si está a ≤ `near` celdas).
 *  3. «shrunk»  : si no hay hueco cercano del tamaño pedido, el mayor rectángulo libre que contiene el punto
 *                 (mínimo minW×minH).
 *  4. «extended»: si nada de lo anterior cabe en las filas visibles, debajo del último objeto (alarga la hoja).
 * Devuelve {rect, mode, extends} o null si ni alargando cabe (hoja de `maxRows` filas llena).
 *  - extends: el rectángulo sobrepasa `visibleRows` (la hoja debe crecer hacia abajo).
 */
export function findPlacement(objs, want, opts) {
  const { cols, maxRows = 200, visibleRows = maxRows, minW = 2, minH = 2, snap = 1, step = 1, ignoreId, near = 6 } = opts;
  const free = (r) => isFree(r, objs, { cols, maxRows, ignoreId });
  const stp = Math.max(1, snap, step);
  const w = Math.max(1, Math.min(want.w, cols));
  const h = Math.max(1, Math.min(want.h, maxRows));
  const snapTo = (v) => Math.floor(v / stp) * stp;
  const x0 = Math.max(0, Math.min(snapTo(want.x), cols - w));
  const y0 = Math.max(0, snapTo(want.y));
  const done = (rect, mode) => ({ rect, mode, extends: rect.y + rect.h > visibleRows });

  // 1. Exacto.
  const exact = { x: x0, y: y0, w, h };
  if (free(exact)) return done(exact, "exact");

  // 2. Hueco más cercano del tamaño pedido.
  let best = null;
  let bestD = Infinity;
  const yMax = Math.min(maxRows - h, bottomOf(objs, ignoreId));
  for (let y = 0; y <= yMax; y += stp) {
    for (let x = 0; x <= cols - w; x += stp) {
      const d = Math.abs(x - x0) + Math.abs(y - y0) * 1.5;
      if (d >= bestD) continue;
      const r = { x, y, w, h };
      if (free(r)) { best = r; bestD = d; }
    }
  }
  if (best && bestD <= near) return done(best, "moved");

  // 3. Encoger al mayor rectángulo libre que contiene el punto soltado.
  const px = Math.max(0, Math.min(want.x, cols - 1));
  const py = Math.max(0, want.y);
  if (w >= minW && h >= minH && free({ x: px, y: py, w: 1, h: 1 })) {
    const sizes = [];
    for (let a = w; a >= Math.min(minW, w); a--) for (let b = h; b >= Math.min(minH, h); b--) sizes.push([a, b]);
    sizes.sort((s, t) => t[0] * t[1] - s[0] * s[1] || t[0] - s[0]);
    for (const [a, b] of sizes) {
      let pick = null;
      let pd = Infinity;
      for (let ry = Math.max(0, py - b + 1); ry <= py; ry++) {
        for (let rx = Math.max(0, px - a + 1); rx <= Math.min(px, cols - a); rx++) {
          const r = { x: rx, y: ry, w: a, h: b };
          if (!free(r)) continue;
          const d = Math.abs(rx - x0) + Math.abs(ry - y0);
          if (d < pd) { pick = r; pd = d; }
        }
      }
      if (pick) return done(pick, "shrunk");
    }
  }

  // 4. Hueco del tamaño pedido más cercano aunque obligue a alargar la hoja.
  if (best) return done(best, bestD <= near ? "moved" : (best.y + best.h > visibleRows ? "extended" : "moved"));
  const below = { x: x0, y: bottomOf(objs, ignoreId), w, h };
  return free(below) ? done(below, "extended") : null;
}

/**
 * Empuja hacia abajo los objetos que chocan con `rect` (el objeto `id` movido o redimensionado), en cascada.
 * Devuelve un Map id → {x,y} solo con los objetos que cambian de sitio. El objeto movido nunca se desplaza.
 */
export function pushDown(objs, id, rect, { maxRows = 200 } = {}) {
  const pos = new Map(objs.map((o) => [o.id, { x: o.x, y: o.y, w: o.w, h: o.h }]));
  pos.set(id, { ...rect });
  const queue = [id];
  let guard = 0;
  while (queue.length && guard++ < 5000) {
    const cur = queue.shift();
    const r = pos.get(cur);
    const hit = [];
    for (const o of objs) {
      if (o.id === cur || o.id === id) continue;
      const q = pos.get(o.id);
      if (rectsOverlap(r, q)) hit.push([o.id, q]);
    }
    hit.sort((a, b) => a[1].y - b[1].y);
    for (const [oid, q] of hit) {
      const ny = Math.min(r.y + r.h, maxRows - q.h);
      if (ny !== q.y) { q.y = ny; queue.push(oid); }
    }
  }
  const out = new Map();
  for (const o of objs) {
    if (o.id === id) continue;
    const q = pos.get(o.id);
    if (q.y !== o.y) out.set(o.id, { x: q.x, y: q.y });
  }
  return out;
}
