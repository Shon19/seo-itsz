// Service worker: guarda la interfaz en caché para que cargue aunque la página se recargue
// sin conexión momentánea. Las respuestas nunca se guardan aquí: siempre van al servidor local.
const CACHE = 'evaluacion-v3';
const ARCHIVOS = ['/', '/index.html', '/estilos.css', '/alumno.js', '/manifest.json', '/icono-192.png', '/icono-512.png', '/socket.io.min.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/') || url.search.includes('EIO=')) return;
  // Red primero (para obtener siempre la versión más reciente) y caché como respaldo.
  e.respondWith(
    fetch(e.request)
      .then(r => { const copia = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copia)); return r; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
