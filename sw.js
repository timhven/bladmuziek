// Zorgt dat de app ook zonder internet werkt.
const VERSION = 'bladmuziek-v15';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/db.js', 'js/ui.js', 'js/imaging.js', 'js/cropper.js', 'js/viewer.js', 'js/backup.js',
  'js/systems.js', 'js/ocr.js', 'js/gestures.js', 'js/jumps.js', 'js/metronome.js',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Eerst het netwerk proberen (zodat updates binnenkomen), anders uit de cache.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const pdfLib = url.hostname === 'cdnjs.cloudflare.com' && url.pathname.includes('/pdf.js/');
  const ocrLib = url.hostname === 'cdn.jsdelivr.net' && (url.pathname.includes('tesseract') || url.pathname.includes('@mediapipe'));
  const faceModel = url.hostname === 'storage.googleapis.com' && url.pathname.includes('mediapipe-models');
  if (!sameOrigin && !pdfLib && !ocrLib && !faceModel) return;
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      // eigen bestanden altijd even bij de server controleren, zodat een nieuwe versie meteen binnenkomt
      const res = await fetch(req, sameOrigin ? { cache: 'no-cache' } : undefined);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      if (req.mode === 'navigate') return (await cache.match('index.html')) || Response.error();
      return Response.error();
    }
  })());
});
