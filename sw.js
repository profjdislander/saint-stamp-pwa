/**
 * SAINT STAMP — Service Worker
 * Offline-first PWA for St. Helena Post Box Walks
 * NexTech St. Helena Ltd
 *
 * Strategy:
 *  - Static shell (HTML/CSS/JS) → Cache First (serve from cache, update in background)
 *  - Walk images from sthelenatourism.com → Cache First with network fallback
 *  - API calls (Supabase) → Network First with offline fallback to IndexedDB
 *  - QR scans while offline → Queued in IndexedDB, synced on reconnect
 */

const CACHE_NAME = 'saint-stamp-v4.4.0';
const STATIC_CACHE = 'saint-stamp-static-v4.4.0';
const IMAGE_CACHE = 'saint-stamp-images-v4.4.0';
const MAP_TILE_CACHE = 'saint-stamp-map-tiles-v1.0.0';

// Files to precache on install — the app shell
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/css/app.css',
  '/js/app.js',
  '/js/db.js',
  '/js/walks.js',
  '/js/auth.js',
  '/js/stamps.js',
  '/js/qr.js',
  '/js/leaderboard.js',
  '/offline.html',
  '/images/icon-192.svg',
  '/images/icon-512.svg',
  '/images/banks-battery.svg',
  '/images/gill-point.svg',
  '/images/mackintosh.svg',
  '/images/sampsons-battery.svg',
  '/js/map-data.js',
  '/js/map.js',
];

// ─── INSTALL: precache the app shell ─────────────────────────────────────────
self.addEventListener('install', event => {
  console.log('[SW] Installing Saint Stamp v4.4.0 — shareable install page + ?install param');
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then(cache => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
      .catch(err => console.error('[SW] Precache failed:', err))
  );
});

// ─── ACTIVATE: clean old caches ──────────────────────────────────────────────
// Keep only the current v4 caches — all v3.x and earlier are deleted,
// which forces browsers to fetch fresh copies of all app files.
const KEEP_CACHES = new Set([STATIC_CACHE, IMAGE_CACHE, MAP_TILE_CACHE]);
// Note: get.html is intentionally NOT in PRECACHE_URLS — it must never be
// served stale from cache; OS/browser detection must run fresh every time.

self.addEventListener('activate', event => {
  console.log('[SW] Activating v4.4.0 — purging old caches');
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(k => !KEEP_CACHES.has(k))
          .map(k => {
            console.log('[SW] Deleting old cache:', k);
            return caches.delete(k);
          })
      )
    ).then(() => self.clients.claim())
  );
});

// ─── FETCH: routing strategy ─────────────────────────────────────────────────
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);

  // Skip non-GET requests and browser extensions
  if (event.request.method !== 'GET') return;
  if (!url.protocol.startsWith('http')) return;

  // Walk images from St Helena Tourism CDN → Cache First
  if (url.hostname === 'sthelenatourism.com') {
    event.respondWith(cacheFirstWithFallback(event.request, IMAGE_CACHE));
    return;
  }

  // OpenStreetMap map tiles → Cache First (enables offline map viewing of visited areas)
  if (url.hostname.endsWith('tile.openstreetmap.org')) {
    event.respondWith(cacheFirstWithFallback(event.request, MAP_TILE_CACHE));
    return;
  }

  // Leaflet CDN assets (JS + CSS) → Cache First
  if (url.hostname === 'cdnjs.cloudflare.com' && url.pathname.includes('leaflet')) {
    event.respondWith(cacheFirstWithFallback(event.request, STATIC_CACHE));
    return;
  }

  // Google Fonts → Cache First
  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(cacheFirstWithFallback(event.request, STATIC_CACHE));
    return;
  }

  // Supabase API calls → Network First, fallback to offline page
  if (url.hostname.includes('supabase')) {
    event.respondWith(networkFirstWithFallback(event.request));
    return;
  }

  // App shell (HTML, CSS, JS, images) → Cache First
  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirstWithFallback(event.request, STATIC_CACHE));
    return;
  }
});

// ─── CACHE STRATEGIES ────────────────────────────────────────────────────────

async function cacheFirstWithFallback(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok) {
      const cache = await caches.open(cacheName);
      cache.put(request, response.clone());
    }
    return response;
  } catch {
    // Return offline page for navigation requests
    if (request.mode === 'navigate') {
      return caches.match('/offline.html');
    }
    return new Response('', { status: 408 });
  }
}

async function networkFirstWithFallback(request) {
  try {
    const response = await fetch(request);
    return response;
  } catch {
    const cached = await caches.match(request);
    return cached || new Response(JSON.stringify({ error: 'offline' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}

// ─── BACKGROUND SYNC: offline stamp queue ────────────────────────────────────
self.addEventListener('sync', event => {
  if (event.tag === 'sync-offline-stamps') {
    console.log('[SW] Background sync: flushing offline stamp queue');
    event.waitUntil(syncOfflineStamps());
  }
});

async function syncOfflineStamps() {
  // Open IndexedDB and process queued stamps
  const db = await openIDB();
  const tx = db.transaction('offlineQueue', 'readwrite');
  const store = tx.objectStore('offlineQueue');
  const pending = await getAllFromStore(store);

  if (pending.length === 0) return;
  console.log(`[SW] Syncing ${pending.length} offline stamps`);

  for (const item of pending) {
    try {
      const res = await fetch('/api/stamps', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${item.token}` },
        body: JSON.stringify({ walkId: item.walkId, scannedAt: item.scannedAt, hmac: item.hmac })
      });
      if (res.ok) {
        const delTx = db.transaction('offlineQueue', 'readwrite');
        delTx.objectStore('offlineQueue').delete(item.id);
        console.log(`[SW] Synced stamp for walk ${item.walkId}`);
      }
    } catch (err) {
      console.warn(`[SW] Sync failed for walk ${item.walkId}:`, err);
    }
  }

  // Notify open clients that sync is complete
  const clients = await self.clients.matchAll({ type: 'window' });
  clients.forEach(c => c.postMessage({ type: 'STAMPS_SYNCED', count: pending.length }));
}

// ─── IDB HELPERS (for background sync) ───────────────────────────────────────
function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('SaintStampDB', 1);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onupgradeneeded = e => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('offlineQueue')) {
        const s = db.createObjectStore('offlineQueue', { keyPath: 'id', autoIncrement: true });
        s.createIndex('walkId', 'walkId', { unique: false });
      }
      if (!db.objectStoreNames.contains('stamps')) {
        const s = db.createObjectStore('stamps', { keyPath: 'walkId' });
        s.createIndex('userId', 'userId', { unique: false });
      }
    };
  });
}

function getAllFromStore(store) {
  return new Promise((resolve, reject) => {
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
