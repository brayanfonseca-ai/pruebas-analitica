'use strict';
// El gateway solo ejecuta CONSULTAS DE LECTURA. Es una defensa adicional: el usuario de SQL Server que se configure
// en PROTHEO debería tener, además, solo permiso de lectura (db_datareader).

const FORBIDDEN = [
  'insert', 'update', 'delete', 'merge', 'drop', 'alter', 'create', 'truncate', 'exec', 'execute', 'grant', 'revoke',
  'deny', 'backup', 'restore', 'shutdown', 'reconfigure', 'kill', 'dbcc', 'into', 'openrowset', 'openquery',
  'opendatasource', 'bulk', 'waitfor', 'xp_cmdshell',
];

/** Quita comentarios, textos entre comillas simples e identificadores entre [corchetes] o "comillas dobles". */
function strip(sql) {
  return String(sql)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n\r]*/g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/\[(?:[^\]]|\]\])*\]/g, '[]')
    .replace(/"(?:[^"]|"")*"/g, '""');
}

/** Lanza un Error en español si la sentencia no es una única consulta SELECT / WITH. */
function assertReadOnly(sql) {
  const s = strip(sql).trim().replace(/;\s*$/, '');
  if (!s) throw new Error('La consulta está vacía.');
  if (!/^(select|with)\b/i.test(s)) throw new Error('El gateway solo ejecuta consultas SELECT (lectura).');
  if (s.includes(';')) throw new Error('El gateway solo ejecuta una sentencia por consulta.');
  for (const w of FORBIDDEN) {
    if (new RegExp(`(^|[^\\w@#$])${w}([^\\w$]|$)`, 'i').test(s))
      throw new Error(`El gateway rechazó la consulta: contiene «${w.toUpperCase()}», que no es de solo lectura.`);
  }
}

module.exports = { assertReadOnly };
