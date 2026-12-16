'use strict';
// Par de claves RSA del gateway. La privada se genera en este equipo, no sale de aquí (gateway.keys.json) y es lo único
// que puede abrir las contraseñas que PROTHEO envía cifradas (RSA-OAEP-256 + AES-256-GCM).

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const KEYS = process.env.GATEWAY_KEYS || path.join(__dirname, '..', 'gateway.keys.json');

function loadOrCreate() {
  if (fs.existsSync(KEYS)) {
    const k = JSON.parse(fs.readFileSync(KEYS, 'utf8'));
    if (k.publicKey && k.privateKey) return k;
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const k = { publicKey, privateKey, created: new Date().toISOString() };
  fs.writeFileSync(KEYS, JSON.stringify(k, null, 2), { mode: 0o600 });
  return k;
}

const keys = loadOrCreate();

/** Abre el sobre {alg, ek, iv, ct} que arma PROTHEO y devuelve el objeto JSON original. */
function open(envelope) {
  if (!envelope || envelope.alg !== 'RSA-OAEP-256+A256GCM') throw new Error('Sobre cifrado no reconocido.');
  const aes = crypto.privateDecrypt(
    { key: keys.privateKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(envelope.ek, 'base64'));
  const ct = Buffer.from(envelope.ct, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', aes, Buffer.from(envelope.iv, 'base64'));
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  return JSON.parse(plain.toString('utf8'));
}

module.exports = { publicKey: keys.publicKey, open };
