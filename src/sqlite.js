// Adaptador sobre el módulo SQLite integrado en Node.js (node:sqlite, Node 22.5+).
// No requiere compilar nada ni instalar dependencias nativas, lo que facilita
// llevar el sistema a una laptop del aula sin herramientas de desarrollo.
// Oculta el aviso "SQLite is an experimental feature" que Node 22 imprime en consola.
const emitirOriginal = process.emitWarning;
process.emitWarning = function (aviso, ...resto) {
  if (String(aviso && aviso.message ? aviso.message : aviso).includes('SQLite')) return;
  return emitirOriginal.call(process, aviso, ...resto);
};
const { DatabaseSync } = require('node:sqlite');

function abrirSqlite(ruta) {
  const db = new DatabaseSync(ruta);
  let profundidad = 0;

  // Transacciones anidables: solo la más externa abre y confirma.
  function transaction(fn) {
    return (...args) => {
      if (profundidad > 0) return fn(...args);
      db.exec('BEGIN IMMEDIATE');
      profundidad++;
      try {
        const r = fn(...args);
        db.exec('COMMIT');
        return r;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch { /* ya revertida */ }
        throw e;
      } finally {
        profundidad--;
      }
    };
  }

  return {
    prepare: sql => db.prepare(sql),
    exec: sql => db.exec(sql),
    pragma: p => db.exec(`PRAGMA ${p}`),
    transaction,
    close: () => db.close(),
  };
}

module.exports = { abrirSqlite };
