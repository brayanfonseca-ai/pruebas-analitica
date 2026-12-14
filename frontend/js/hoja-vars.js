/* Almacén de variables de la app (valor actual por nombre) y sustitución $(nombre).
   Lo comparten el render de los objetos del cuadro de mando y la construcción de consultas. */

const store = new Map(); // nombre -> valor (texto)

export function setVars(obj) {
  store.clear();
  Object.entries(obj || {}).forEach(([k, v]) => store.set(k, String(v ?? "")));
}
export const hasVar = (name) => store.has(name);
export const getVar = (name) => (store.has(name) ? store.get(name) : "");
export function putVar(name, value) { store.set(name, String(value ?? "")); }
export function dropVar(name) { store.delete(name); }
export const varNames = () => [...store.keys()].sort((a, b) => a.localeCompare(b, "es"));
export const allVars = () => Object.fromEntries(store);

const RE = /\$\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)/g;

/** Sustituye $(nombre) por el valor de la variable; si no existe deja el texto tal cual. */
export function subst(str) {
  if (typeof str !== "string" || !str.includes("$(")) return str;
  return str.replace(RE, (m, n) => (store.has(n) ? store.get(n) : m));
}

/** Igual que subst pero recorre objetos y arreglos (fórmulas y partes de una medida). */
export function substDeep(x) {
  if (typeof x === "string") return subst(x);
  if (Array.isArray(x)) return x.map(substDeep);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, substDeep(v)]));
  return x;
}
