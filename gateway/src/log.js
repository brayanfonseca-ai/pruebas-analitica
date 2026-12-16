'use strict';
// Registro en consola y en logs/gateway.log (rota a gateway.log.1 al pasar de 5 MB).
// Nunca se escriben contraseñas, tokens ni sentencias SQL completas: solo operaciones y totales.

const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '..', 'logs');
const file = path.join(dir, 'gateway.log');
const MAX = 5 * 1024 * 1024;
let ready = false;

function ensure() {
  if (ready) return true;
  try { fs.mkdirSync(dir, { recursive: true }); ready = true; } catch { /* sin archivo: solo consola */ }
  return ready;
}

function write(level, msg) {
  const line = `${new Date().toISOString()} [${level}] ${msg}`;
  (level === 'ERROR' ? console.error : console.log)(line);
  if (!ensure()) return;
  try {
    if (fs.existsSync(file) && fs.statSync(file).size > MAX) fs.renameSync(file, file + '.1');
    fs.appendFileSync(file, line + '\n');
  } catch { /* el registro nunca debe tumbar el agente */ }
}

module.exports = {
  info: (m) => write('INFO', m),
  warn: (m) => write('WARN', m),
  error: (m) => write('ERROR', m),
};
