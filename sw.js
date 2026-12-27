/* sw.js — Permite que la app abra y funcione sin internet.
   Estrategia: muestra enseguida lo guardado y, si hay internet, se actualiza en segundo plano
   (los cambios del código se ven la siguiente vez que se abre la app). */

const CACHE = 'cafeteria-v3';
const ARCHIVOS = ['./', './index.html', './app.js', './db.js', './seguridad.js', './manifest.json', './icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ARCHIVOS)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(claves => Promise.all(claves.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const guardado = await cache.match(e.request);
      const red = fetch(e.request)
        .then(r => { if (r && r.ok) cache.put(e.request, r.clone()); return r; })
        .catch(() => null);
      return guardado || (await red) || new Response('Sin conexión', { status: 503 });
    })
  );
});
