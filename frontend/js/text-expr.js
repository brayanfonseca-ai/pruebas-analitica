// text-expr.js — evaluación de expresiones de TEXTO («=...») de título, subtítulo y nota, como en Qlik Sense:
//   ='Ventas: ' & Num(Sum(Importe), '#.##0') & ' en ' & Count(DISTINCT Pais) & ' países'
// El motor SQL solo agrega; aquí se separa la expresión por «&» (fuera de comillas y paréntesis), se evalúa cada parte
// y se une. Partes admitidas: literal 'texto', agregación o cálculo numérico (Sum(x), 100*Sum(a)/Count(*)),
// Num(valor, 'formato'), Date(valor, 'DD/MM/YYYY'), If(condición, entonces, si no), Upper(), Lower(), Text().
// Los valores numéricos/condiciones los evalúa quien llama (callbacks `num` y `cond`, que usan /expressions/parse y /query).

const nfDefault = (v) => v.toLocaleString("es-CO", { maximumFractionDigits: 2 });

/** Parte la expresión por `sep` solo en el nivel superior (fuera de comillas simples/dobles, paréntesis y corchetes). */
export function splitTop(s, sep) {
  const out = [];
  let depth = 0, q = null, cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; cur += c; continue; }
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    if (depth === 0 && c === sep) { out.push(cur); cur = ""; continue; }
    cur += c;
  }
  out.push(cur);
  return out;
}

/** Revisa que comillas y paréntesis estén cerrados. Devuelve un mensaje de error o "". */
export function checkSyntax(s) {
  let depth = 0, q = null;
  for (const c of s) {
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === "(") depth++;
    else if (c === ")") { depth--; if (depth < 0) return "Sobra un paréntesis de cierre «)»."; }
  }
  if (q) return `Falta cerrar una comilla «${q}».`;
  if (depth > 0) return `Falta${depth > 1 ? "n" : ""} ${depth} paréntesis de cierre «)».`;
  return "";
}

const literal = (s) => { const m = s.trim().match(/^'((?:[^']|'')*)'$/s); return m ? m[1].replace(/''/g, "'") : null; };

/** Num(valor, '#.##0,00'): el último separador con 1-2 dígitos es el decimal; con 3 dígitos (#.##0) es de miles. */
export function formatNum(v, fmt) {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? "–");
  if (!fmt) return nfDefault(n);
  const pct = fmt.includes("%");
  const pat = fmt.replace(/[^#0.,]/g, "");
  const last = Math.max(pat.lastIndexOf("."), pat.lastIndexOf(","));
  let decimals = 0;
  if (last >= 0) {
    const tail = pat.slice(last + 1);
    const thousandsOnly = tail.length === 3 && last > 0 && pat.indexOf(pat[last]) === last;
    if (!thousandsOnly) decimals = tail.length;
  }
  const grouping = /[#0][.,][#0]{3}/.test(pat);
  const out = (pct ? n * 100 : n).toLocaleString("es-CO", { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouping });
  return pct ? out + "%" : out;
}

/** Date(valor, 'DD/MM/YYYY'): valor ISO (AAAA-MM-DD…) o fecha reconocible. */
export function formatDate(v, fmt) {
  const d = typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? new Date(`${v.slice(0, 10)}T00:00:00`) : new Date(v);
  if (isNaN(d)) throw new Error(`«${v}» no es una fecha.`);
  const p2 = (n) => String(n).padStart(2, "0");
  const MESES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
  return (fmt || "YYYY-MM-DD").replace(/YYYY|YY|MMMM|MMM|MM|DD|D|M/g, (t) => ({
    YYYY: d.getFullYear(), YY: String(d.getFullYear()).slice(-2), MMMM: MESES[d.getMonth()], MMM: MESES[d.getMonth()].slice(0, 3),
    MM: p2(d.getMonth() + 1), M: d.getMonth() + 1, DD: p2(d.getDate()), D: d.getDate(),
  })[t]);
}

/** Si toda la cadena es UNA llamada nombre(...) devuelve {name, args}; si no, null. */
function asCall(s) {
  const m = s.match(/^([A-Za-z_]\w*)\s*\(/);
  if (!m) return null;
  let depth = 0, q = null;
  for (let i = m[0].length - 1; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; continue; }
    if (c === "'" || c === '"') { q = c; continue; }
    if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i === s.length - 1 ? { name: m[1].toLowerCase(), args: splitTop(s.slice(m[0].length, i), ",").map((x) => x.trim()) } : null;
  }
  return null;
}

/**
 * @param {string} expr  expresión sin «=»
 * @param {{num:(txt:string)=>Promise<any>, cond:(txt:string)=>Promise<boolean|null>}} ev
 * @returns {Promise<string>} texto resultante (lanza Error si alguna parte no se puede evaluar)
 */
export async function evalTextExpr(expr, ev) {
  const bad = checkSyntax(expr);
  if (bad) throw new Error(bad);

  async function value(s) {      // valor crudo (número, fecha o texto)
    s = s.trim();
    const lit = literal(s);
    if (lit !== null) return lit;
    if (s.startsWith("(") && s.endsWith(")") && asCall(`x${s}`)) return value(s.slice(1, -1));
    return ev.num(s);
  }
  async function part(s) {       // texto de una parte
    s = s.trim();
    if (!s) return "";
    const lit = literal(s);
    if (lit !== null) return lit;
    const call = asCall(s);
    if (call) {
      const a = call.args;
      switch (call.name) {
        case "num": return formatNum(await value(a[0]), a[1] != null ? literal(a[1]) : null);
        case "date": return formatDate(await value(a[0]), a[1] != null ? literal(a[1]) : null);
        case "text": return part(a[0]);
        case "upper": return (await part(a[0])).toUpperCase();
        case "lower": return (await part(a[0])).toLowerCase();
        case "if": case "iif": {
          const c = await ev.cond(a[0]);
          if (c === null) throw new Error(`No se pudo evaluar la condición «${a[0]}».`);
          return c ? part(a[1] ?? "''") : part(a[2] ?? "''");
        }
        default: break;
      }
    }
    // Agregación o cálculo: número (formato automático) o texto (Min/Max de un campo de texto).
    const v = await ev.num(s);
    return v === null || v === undefined ? "–" : typeof v === "number" ? nfDefault(v) : String(v);
  }
  const parts = await Promise.all(splitTop(expr, "&").map(part));
  return parts.join("");
}
