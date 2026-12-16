'use strict';
// Operaciones contra el SQL Server del cliente: ping, test, browse y query (en streaming, por lotes).

const net = require('net');
const sql = require('mssql');
const secrets = require('./secrets');
const { assertReadOnly } = require('./guard');

const flag = (v, fallback) => {
  if (v === undefined || v === null || String(v).trim() === '') return fallback;
  return ['true', '1', 'yes', 'si', 'sí'].includes(String(v).trim().toLowerCase());
};

/** Separa HOST\INSTANCIA, HOST,PUERTO, tcp:HOST y HOST:PUERTO (lo escrito en los campos manda). */
function target(conn) {
  let host = String(conn.host || '').trim();
  let port = String(conn.port || '').trim();
  let instance = String(conn.instance || '').trim();
  if (/^tcp:/i.test(host)) host = host.slice(4).trim();
  const bs = host.indexOf('\\');
  if (bs > 0) { if (!instance) instance = host.slice(bs + 1).trim(); host = host.slice(0, bs).trim(); }
  const comma = host.indexOf(',');
  if (comma > 0) { if (!port) port = host.slice(comma + 1).trim(); host = host.slice(0, comma).trim(); }
  const colon = host.indexOf(':');
  if (colon > 0 && colon === host.lastIndexOf(':')) { if (!port) port = host.slice(colon + 1).trim(); host = host.slice(0, colon).trim(); }
  return { host, port: port ? parseInt(port, 10) : 0, instance };
}

function allowed(host, allowedHosts) {
  if (!allowedHosts.length) return true;
  const h = host.toLowerCase();
  return allowedHosts.some((a) => (a.startsWith('*.') ? h.endsWith(a.slice(1)) : a === h));
}

function poolConfig(conn, cfg, requestTimeoutSeconds) {
  const t = target(conn);
  if (!t.host) throw new Error('Falta el servidor (host) de SQL Server.');
  if (!allowed(t.host, cfg.allowedHosts)) {
    throw new Error(`Este gateway no tiene permitido conectarse a «${t.host}». Agrégalo a "allowedHosts" en gateway.config.json.`);
  }
  const secret = conn.secret ? secrets.open(conn.secret) : {};
  const c = {
    server: t.host,
    database: conn.database || undefined,
    user: conn.username || undefined,
    password: secret.password || undefined,
    connectionTimeout: cfg.connectTimeoutSeconds * 1000,
    requestTimeout: (requestTimeoutSeconds || cfg.queryTimeoutSeconds) * 1000,
    pool: { max: 1, min: 0, idleTimeoutMillis: 1000 },
    options: {
      encrypt: flag(conn.encrypt, true),
      trustServerCertificate: flag(conn.trustServerCertificate, true),
      appName: 'PROTHEO Gateway',
      enableArithAbort: true,
    },
  };
  // Node no admite una IP como nombre TLS (SNI): conectando por IP con cifrado, tedious falla con «Setting the TLS
  // ServerName to an IP address is not permitted». Se le da un nombre neutro; con «confiar en el certificado» no se valida.
  if (net.isIP(t.host)) c.options.serverName = 'sqlserver';
  if (t.instance) c.options.instanceName = t.instance; else c.port = t.port || 1433;
  if (t.instance && t.port) { c.port = t.port; delete c.options.instanceName; }
  if (conn.authType === 'windows') {
    c.domain = conn.domain || undefined; // con dominio, mssql usa NTLM (autenticación de Windows)
  }
  return c;
}

async function connect(conn, cfg, requestTimeoutSeconds) {
  const pool = new sql.ConnectionPool(poolConfig(conn, cfg, requestTimeoutSeconds));
  pool.on('error', () => { /* los errores llegan por las promesas de cada operación */ });
  try {
    await pool.connect();
    return pool;
  } catch (e) {
    await pool.close().catch(() => {});
    // tedious informa «Cannot open database» como un simple «Login failed for user»: se distingue reintentando sin base.
    if (conn.database && e && e.code === 'ELOGIN' && /login failed/i.test(String(e.message)) && !/cannot open database/i.test(String(e.message))) {
      const probe = new sql.ConnectionPool({ ...poolConfig(conn, cfg, 5), database: undefined });
      probe.on('error', () => {});
      let loginOk = false;
      try { await probe.connect(); loginOk = true; } catch { /* usuario o contraseña incorrectos */ }
      await probe.close().catch(() => {});
      if (loginOk) {
        const err = new Error(`Cannot open database "${conn.database}" requested by the login. The login failed.`);
        err.code = 'ELOGIN';
        throw err;
      }
    }
    throw e;
  }
}

/** Mensaje en español para los fallos habituales; añade el detalle real del servidor. */
function friendly(e, conn) {
  const raw = String((e && e.message) || e || 'Error desconocido').replace(/\s+/g, ' ').trim();
  const code = (e && (e.code || (e.originalError && e.originalError.code))) || '';
  const t = target(conn || {});
  const where = t.instance ? `${t.host}\\${t.instance}` : `${t.host}:${t.port || 1433}`;
  const low = raw.toLowerCase();
  let why;
  // «Cannot open database … The login failed.» también contiene «login failed»: se evalúa primero.
  if (/cannot open database/i.test(raw)) {
    why = `La base de datos «${conn.database || ''}» no existe en el servidor o el usuario «${conn.username || ''}» no tiene permiso para abrirla.`;
  } else if (code === 'ELOGIN' && /login failed/i.test(raw)) {
    why = `SQL Server rechazó el inicio de sesión de «${conn.username || ''}»: usuario o contraseña incorrectos.`;
  } else if (/ENOTFOUND|EAI_AGAIN/.test(code + raw)) {
    why = `El equipo del gateway no resuelve el nombre «${t.host}». Usa el nombre completo o la IP del servidor SQL.`;
  } else if (code === 'EINSTLOOKUP' || (t.instance && low.includes('instance'))) {
    // Antes que los fallos de red: la búsqueda de la instancia por UDP 1434 también termina en «timeout».
    why = `No se encontró la instancia «${t.instance}» en ${t.host}. Revisa el servicio SQL Server Browser (UDP 1434) o escribe el puerto fijo.`;
  } else if (low.includes('certificate') || low.includes('self signed') || low.includes('self-signed')) {
    // Antes del caso genérico de red: tedious informa los fallos de TLS como «Failed to connect to …».
    why = 'El certificado TLS del servidor no es de confianza. Activa «Confiar en el certificado del servidor».';
  } else if (low.includes('ssl') || low.includes('tls') || low.includes('handshake')) {
    why = 'Falló el cifrado TLS con el servidor. Prueba a desactivar «Cifrar la conexión» (servidores antiguos).';
  } else if (/ECONNREFUSED|ETIMEOUT|ESOCKET|EHOSTUNREACH|ENETUNREACH/.test(code + raw) || low.includes('failed to connect')) {
    why = `El equipo del gateway no pudo abrir la conexión con ${where} (puerto cerrado, firewall, TCP/IP deshabilitado en SQL Server o servidor apagado).`;
  } else {
    why = null;
  }
  return why ? `${why} (Detalle: ${raw.slice(0, 300)})` : raw;
}

async function ping() {
  return { gateway: 'ok', node: process.version, platform: process.platform, time: new Date().toISOString() };
}

async function test(conn, cfg) {
  const pool = await connect(conn, cfg);
  try {
    const r = await pool.request().query('SELECT @@VERSION AS v, DB_NAME() AS db, @@SERVERNAME AS srv');
    const row = r.recordset[0] || {};
    return {
      serverVersion: String(row.v || '').split('\n')[0].trim(),
      database: row.db,
      server: row.srv,
    };
  } finally { await pool.close().catch(() => {}); }
}

async function browse(conn, cfg) {
  const pool = await connect(conn, cfg);
  try {
    const r = await pool.request().query(
      "SELECT TOP 1000 TABLE_SCHEMA AS s, TABLE_NAME AS n, TABLE_TYPE AS t FROM INFORMATION_SCHEMA.TABLES " +
      "WHERE TABLE_SCHEMA NOT IN ('sys','INFORMATION_SCHEMA') ORDER BY TABLE_SCHEMA, TABLE_NAME");
    return { items: r.recordset.map((x) => ({ name: `${x.s}.${x.n}`, type: x.t === 'VIEW' ? 'VIEW' : 'TABLE' })) };
  } finally { await pool.close().catch(() => {}); }
}

const pad = (n, l = 2) => String(n).padStart(l, '0');

/** Valor → texto igual que el JDBC de PROTHEO (null se conserva). */
function format(v, decl) {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) {
    if (isNaN(v)) return null;
    const d = `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
    const frac = v.getUTCMilliseconds() ? '.' + pad(v.getUTCMilliseconds(), 3) : '';
    const t = `${pad(v.getUTCHours())}:${pad(v.getUTCMinutes())}:${pad(v.getUTCSeconds())}${frac}`;
    if (decl === 'date') return d;
    if (decl === 'time') return t;
    if (decl === 'datetimeoffset') return `${d} ${t} +00:00`;
    return `${d} ${t}`;
  }
  if (Buffer.isBuffer(v)) return '0x' + v.toString('hex').toUpperCase();
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/**
 * Ejecuta una consulta de solo lectura y entrega las filas por lotes mediante `send({type, ...})`.
 * `send` devuelve true si hay que detenerse (PROTHEO canceló el trabajo).
 */
async function query(conn, cfg, job, send) {
  assertReadOnly(job.sql);
  // Big data (toda la tabla por lotes) tiene su propio tope de filas y de tiempo; el resto, los normales.
  const cap = job.big === true ? cfg.maxRowsBigJob : cfg.maxRowsPerJob;
  const limit = Math.min(Number(job.maxRows) > 0 ? Number(job.maxRows) : cap, cap);
  const pool = await connect(conn, cfg, job.big === true ? cfg.bigQueryTimeoutSeconds : cfg.queryTimeoutSeconds);
  try {
    const req = pool.request();
    req.stream = true;
    req.arrayRowMode = true;
    let decls = [];
    let batch = [];
    let bytes = 0;
    let total = 0;
    let truncated = false;
    let stop = false;
    let failure = null;      // error de SQL Server
    let sendError = null;    // no se pudo entregar un lote a PROTHEO
    let chain = Promise.resolve();
    const abort = () => { try { req.cancel(); } catch { /* ya terminó */ } };
    // Los envíos se encadenan en orden; un fallo de envío cancela la consulta en el servidor.
    const enqueue = (fn) => {
      chain = chain.then(fn).catch((e) => { sendError = sendError || e; stop = true; abort(); });
    };

    const finished = new Promise((resolve) => {
      req.on('recordset', (columns) => {
        // Con arrayRowMode, `columns` es un arreglo con name y type de cada columna (en orden).
        const list = Array.isArray(columns) ? columns : Object.values(columns).sort((a, b) => a.index - b.index);
        decls = list.map((c) => String((c.type && c.type.declaration) || '').toLowerCase());
        enqueue(async () => { if (await send({ type: 'columns', columns: list.map((c) => c.name) })) { stop = true; abort(); } });
      });
      req.on('row', (row) => {
        if (stop || truncated) return;
        const out = row.map((v, i) => format(v, decls[i]));
        batch.push(out);
        for (const x of out) bytes += x === null ? 1 : x.length;
        total += 1;
        if (total >= limit) truncated = true;
        if (batch.length >= cfg.batchRows || bytes >= 1500000 || truncated) {
          const rows = batch; batch = []; bytes = 0;
          req.pause(); // contrapresión: no se lee más de SQL Server hasta que PROTHEO reciba el lote
          enqueue(async () => {
            if (await send({ type: 'rows', rows })) stop = true;
            if (stop || truncated) abort(); else req.resume();
          });
        }
      });
      req.on('error', (e) => { failure = failure || e; });
      req.on('done', () => resolve());
    });

    req.query(job.sql);
    await finished;
    await chain;
    if (sendError) throw sendError;
    if (stop) return { cancelled: true, rows: total };
    if (failure && !truncated) throw failure;
    if (batch.length) await send({ type: 'rows', rows: batch });
    await send({ type: 'done', rowCount: total, truncated });
    return { rows: total };
  } finally { await pool.close().catch(() => {}); }
}

module.exports = { ping, test, browse, query, friendly };
