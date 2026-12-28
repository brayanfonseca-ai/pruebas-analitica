'use strict';
// Gateway de datos de ZENTRA.
//
// Se conecta SIEMPRE hacia ZENTRA (HTTPS, long-polling): no abre ningún puerto en la red del cliente. Pregunta por
// trabajo, lo ejecuta contra el SQL Server local y devuelve los resultados por lotes.

const os = require('os');
const config = require('./config');
const log = require('./log');
const secrets = require('./secrets');
const db = require('./sql');

const VERSION = require('../package.json').version;

let cfg;
try { cfg = config.load(); } catch (e) { console.error('[gateway] ' + e.message); process.exit(1); }

let stopping = false;
let busy = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function hello() {
  return { version: VERSION, host: `${os.hostname()} (${os.platform()} ${os.arch()})`, publicKey: secrets.publicKey };
}

/** POST JSON a ZENTRA con el token del gateway. Lanza Error con `status` si la respuesta no es 2xx. */
async function post(path, body, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(`${cfg.url}/api/v1/gateway-agent${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.token}` },
      body: JSON.stringify(body || {}),
      signal: ctl.signal,
    });
    if (!res.ok) {
      const err = new Error(`ZENTRA respondió ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } finally { clearTimeout(timer); }
}

/** Envía un lote con reintentos. Devuelve true si ZENTRA pidió detener el trabajo. */
async function sendChunk(jobId, chunk) {
  let last;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await post(`/jobs/${jobId}/chunk`, chunk, 60000);
      return r.cancel === true;
    } catch (e) {
      last = e;
      if (e.status === 401) throw e;
      await sleep(Math.min(500 * 2 ** attempt, 5000));
    }
  }
  throw new Error(`No se pudo enviar resultados a ZENTRA: ${last && last.message}`);
}

async function runJob(job) {
  const t0 = Date.now();
  const send = (chunk) => sendChunk(job.id, chunk);
  const conn = (job.payload && job.payload.conn) || {};
  busy += 1;
  try {
    // Confirma la recepción: si el agente se reinició, ZENTRA detecta el trabajo «perdido» y lo reencola.
    await send({ type: 'ack' });
    switch (job.op) {
      case 'ping':
        await send({ type: 'result', data: await db.ping() });
        break;
      case 'test':
        await send({ type: 'result', data: await db.test(conn, cfg) });
        break;
      case 'browse':
        await send({ type: 'result', data: await db.browse(conn, cfg) });
        break;
      case 'query': {
        const r = await db.query(conn, cfg, { sql: job.payload.sql, maxRows: job.payload.maxRows, big: job.payload.big === true }, send);
        log.info(`${job.payload.big === true ? 'big data' : 'query'} ${job.id.slice(0, 8)}: ${r.rows} filas${r.cancelled ? ' (cancelada por ZENTRA)' : ''} en ${Date.now() - t0} ms`);
        return;
      }
      default:
        await send({ type: 'error', message: `Operación no soportada por este gateway: ${job.op}. Actualiza el gateway.` });
    }
    log.info(`${job.op} ${job.id.slice(0, 8)} correcto en ${Date.now() - t0} ms`);
  } catch (e) {
    const msg = db.friendly(e, conn);
    log.warn(`${job.op} ${job.id.slice(0, 8)} falló: ${msg}`);
    try { await send({ type: 'error', message: msg }); } catch (e2) { log.error(`No se pudo informar el error a ZENTRA: ${e2.message}`); }
  } finally { busy -= 1; }
}

async function worker(n) {
  let backoff = 1000;
  while (!stopping) {
    try {
      const r = await post('/poll', hello(), 40000);
      backoff = 1000;
      if (r.job) await runJob(r.job);
    } catch (e) {
      if (stopping) break;
      if (e.status === 401) {
        log.error('ZENTRA rechazó el token: fue revocado o regenerado. Actualiza "token" en gateway.config.json y reinicia el gateway.');
        backoff = 60000;
      } else {
        log.warn(`Sin conexión con ZENTRA (worker ${n}): ${e.name === 'AbortError' ? 'tiempo agotado' : e.message}. Reintento en ${Math.round(backoff / 1000)} s.`);
      }
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 60000);
    }
  }
}

async function main() {
  log.info(`ZENTRA Gateway ${VERSION} · ${os.hostname()} · node ${process.version}`);
  if (cfg.insecure) log.warn(`Conexión a ZENTRA por http sin cifrar (${cfg.url}): el token y los datos viajan en claro. Usa https cuando el servidor tenga certificado.`);
  log.info(`Conectando de forma saliente a ${cfg.url} · ${cfg.workers} trabajo(s) simultáneo(s)` +
    (cfg.allowedHosts.length ? ` · servidores permitidos: ${cfg.allowedHosts.join(', ')}` : ' · sin lista de servidores permitidos'));
  // Señal de vida independiente: ZENTRA ve el gateway «en línea» aunque todos los workers estén ejecutando una consulta larga.
  const hb = setInterval(() => { post('/heartbeat', hello(), 15000).catch(() => {}); }, 20000);
  const stop = () => { if (stopping) return; stopping = true; clearInterval(hb); log.info('Deteniendo el gateway…'); setTimeout(() => process.exit(0), 1500); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  process.on('unhandledRejection', (e) => log.error('Error no controlado: ' + (e && e.message ? e.message : e)));
  await Promise.all(Array.from({ length: cfg.workers }, (_, i) => worker(i + 1)));
}

main();
