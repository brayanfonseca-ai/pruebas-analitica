'use strict';
// Lee gateway.config.json (junto al agente) y las variables de entorno ZENTRA_URL / GATEWAY_TOKEN.

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = process.env.GATEWAY_CONFIG || path.join(ROOT, 'gateway.config.json');

const DEFAULTS = {
  url: '',                    // https://protheo.tu-empresa.com
  token: '',                  // gwt_… (se muestra una sola vez al crear el gateway en ZENTRA)
  workers: 2,                 // trabajos simultáneos (igual o menor que el máximo que admite ZENTRA)
  batchRows: 2000,            // filas por lote enviado a ZENTRA
  maxRowsPerJob: 1000000,     // tope duro de filas por consulta (probar, vista previa, cargas normales)
  maxRowsBigJob: 50000000,    // tope duro de filas de una carga big data (toda la tabla por lotes)
  queryTimeoutSeconds: 600,   // tiempo máximo de una consulta en el SQL Server
  bigQueryTimeoutSeconds: 14400, // tiempo máximo de una carga big data en el SQL Server (4 h)
  connectTimeoutSeconds: 15,  // tiempo máximo para abrir la conexión al SQL Server
  allowedHosts: [],           // servidores SQL a los que puede conectarse (vacío = cualquiera). Ej.: ["10.0.0.5", "*.miempresa.local"]
  allowInsecureHttp: false,   // solo para pruebas locales (http://localhost). En producción usa HTTPS.
};

function load() {
  let fromFile = {};
  if (fs.existsSync(FILE)) {
    try { fromFile = JSON.parse(fs.readFileSync(FILE, 'utf8').replace(/^\uFEFF/, '')); }
    catch (e) { throw new Error(`No se pudo leer ${FILE}: ${e.message}`); }
  }
  const cfg = { ...DEFAULTS, ...fromFile };
  if (process.env.ZENTRA_URL) cfg.url = process.env.ZENTRA_URL;
  if (process.env.GATEWAY_TOKEN) cfg.token = process.env.GATEWAY_TOKEN;
  cfg.url = String(cfg.url || '').trim().replace(/\/+$/, '');
  cfg.token = String(cfg.token || '').trim();
  cfg.workers = Math.min(Math.max(parseInt(cfg.workers, 10) || 2, 1), 8);
  cfg.batchRows = Math.min(Math.max(parseInt(cfg.batchRows, 10) || 2000, 100), 20000);
  cfg.maxRowsPerJob = Math.max(parseInt(cfg.maxRowsPerJob, 10) || 1000000, 1);
  cfg.maxRowsBigJob = Math.max(parseInt(cfg.maxRowsBigJob, 10) || 50000000, cfg.maxRowsPerJob);
  cfg.queryTimeoutSeconds = Math.max(parseInt(cfg.queryTimeoutSeconds, 10) || 600, 5);
  cfg.bigQueryTimeoutSeconds = Math.max(parseInt(cfg.bigQueryTimeoutSeconds, 10) || 14400, cfg.queryTimeoutSeconds);
  cfg.connectTimeoutSeconds = Math.max(parseInt(cfg.connectTimeoutSeconds, 10) || 15, 3);
  cfg.allowedHosts = (Array.isArray(cfg.allowedHosts) ? cfg.allowedHosts : []).map((h) => String(h).trim().toLowerCase()).filter(Boolean);

  if (!cfg.url) throw new Error(`Falta "url" (dirección de ZENTRA) en ${FILE} o la variable ZENTRA_URL.`);
  if (!cfg.token.startsWith('gwt_')) throw new Error(`Falta "token" (empieza por gwt_) en ${FILE} o la variable GATEWAY_TOKEN.`);
  let u;
  try { u = new URL(cfg.url); } catch { throw new Error(`La "url" no es válida: ${cfg.url}`); }
  // HTTPS siempre que se pueda. Con "allowInsecureHttp": true se admite http (p. ej. un ZENTRA publicado por IP sin
  // certificado): el token y los datos viajan sin cifrar, así que el agente lo avisa en su registro al arrancar.
  if (u.protocol !== 'https:' && !(cfg.allowInsecureHttp === true && u.protocol === 'http:')) {
    throw new Error('La url debe ser HTTPS (el token y las consultas viajan por ahí). Si ZENTRA solo tiene http, instala con -AllowInsecureHttp (o "allowInsecureHttp": true).');
  }
  cfg.insecure = u.protocol === 'http:';
  return cfg;
}

module.exports = { load, ROOT, FILE };
