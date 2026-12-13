// Acceso a los archivos de la interfaz (carpeta public) y a la carpeta de datos.
// Funciona igual en desarrollo (node server.js) que empaquetado como SEO-ITSZ.exe,
// donde los archivos viajan incrustados dentro del ejecutable (Node.js SEA).
const path = require('path');
const fs = require('fs');

let sea = null;
try {
  const m = require('node:sea');
  if (m.isSea()) sea = m;
} catch { /* versión de Node sin SEA o ejecución normal */ }

const empaquetado = !!sea;
const RAIZ = path.join(__dirname, '..');

const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
};

// Archivos que se sirven al navegador: ruta pública -> ruta en disco (modo desarrollo).
function rutaEnDisco(nombre) {
  if (nombre === 'socket.io.min.js') { const mod = 'socket.io'; return path.join(path.dirname(require.resolve(mod)), '..', 'client-dist', 'socket.io.min.js'); }
  return path.join(RAIZ, 'public', nombre);
}

const cache = new Map();
function leer(nombre) {
  if (cache.has(nombre)) return cache.get(nombre);
  let buf = null;
  try {
    buf = sea ? Buffer.from(sea.getAsset(nombre)) : fs.readFileSync(rutaEnDisco(nombre));
  } catch { buf = null; }
  if (sea) cache.set(nombre, buf); // en desarrollo no se cachea para ver cambios al instante
  return buf;
}

// Middleware de Express que reemplaza a express.static.
function servirPublico() {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let p = decodeURIComponent(req.path);
    if (p === '/') p = '/index.html';
    if (p === '/docente') p = '/docente.html';
    const nombre = p.replace(/^\/+/, '');
    if (!nombre || nombre.includes('..') || nombre.includes('/')) return next();
    const buf = leer(nombre);
    if (!buf) return next();
    res.setHeader('Content-Type', TIPOS[path.extname(nombre)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(req.method === 'HEAD' ? undefined : buf);
  };
}

// Carpeta donde se guarda la base de datos: junto al .exe cuando está empaquetado.
function carpetaDatos() {
  return empaquetado ? path.join(path.dirname(process.execPath), 'datos') : path.join(RAIZ, 'datos');
}

const ARCHIVOS_PUBLICOS = ['socket.io.min.js', 'index.html', 'docente.html', 'alumno.js', 'docente.js', 'estilos.css', 'manifest.json', 'sw.js', 'icono-192.png', 'icono-512.png'];

module.exports = { empaquetado, servirPublico, carpetaDatos, ARCHIVOS_PUBLICOS };
