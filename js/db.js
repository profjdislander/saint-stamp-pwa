/**
 * SAINT STAMP — IndexedDB Layer
 * Offline-first data persistence using IndexedDB
 * All stamp data, user state, and offline queue stored here
 *
 * Samsung Internet / Knox / Secret Mode compatibility:
 *   IndexedDB is blocked in Samsung's Secret Mode and under some Knox policies.
 *   When IDB is unavailable, _memStore provides an in-memory fallback so the
 *   app still boots, guest mode works, and the user can browse walks.
 *   Stamps collected during this session won't persist across reloads, but
 *   the user is not left with a broken/blank screen.
 */

const DB_NAME    = 'SaintStampDB';
const DB_VERSION = 1;

let _db       = null;
let _idbFailed = false;

// ── In-memory fallback store (used when IndexedDB is blocked) ─────────────────
const _memStore = {
  stamps: {}, offlineQueue: {}, userProfile: {}, walks: {}, settings: {},
  _nextId: 1,
};

function openDB() {
  if (_db)        return Promise.resolve(_db);
  if (_idbFailed) return Promise.reject(new Error('IDB unavailable (memory fallback active)'));

  return new Promise((resolve, reject) => {
    let req;
    try {
      req = indexedDB.open(DB_NAME, DB_VERSION);
    } catch(e) {
      _idbFailed = true;
      console.warn('[DB] indexedDB.open() threw — using memory fallback:', e);
      return reject(e);
    }

    req.onupgradeneeded = e => {
      const db = e.target.result;

      // Offline stamp queue — holds scans captured without signal
      if (!db.objectStoreNames.contains('offlineQueue')) {
        const q = db.createObjectStore('offlineQueue', { keyPath: 'id', autoIncrement: true });
        q.createIndex('walkId', 'walkId', { unique: false });
        q.createIndex('scannedAt', 'scannedAt', { unique: false });
      }

      // Confirmed stamps (synced or awarded offline)
      if (!db.objectStoreNames.contains('stamps')) {
        const s = db.createObjectStore('stamps', { keyPath: 'walkId' });
        s.createIndex('userId', 'userId', { unique: false });
        s.createIndex('scannedAt', 'scannedAt', { unique: false });
      }

      // Local user profile cache
      if (!db.objectStoreNames.contains('userProfile')) {
        db.createObjectStore('userProfile', { keyPath: 'id' });
      }

      // Walk cache (offline directory)
      if (!db.objectStoreNames.contains('walks')) {
        const w = db.createObjectStore('walks', { keyPath: 'id' });
        w.createIndex('effort', 'effort', { unique: false });
      }

      // App settings / auth token cache
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'key' });
      }
    };

    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror   = (e) => {
      _idbFailed = true;
      console.warn('[DB] IDB open error — using memory fallback:', req.error);
      reject(req.error);
    };
    req.onblocked = () => {
      console.warn('[DB] IDB blocked');
    };
  });
}

// ─── MEMORY FALLBACK HELPERS ─────────────────────────────────────────────────
// Used automatically when IDB is unavailable (Samsung Secret Mode, Knox, etc.)

function _memGet(storeName, key) {
  const store = _memStore[storeName] || {};
  const item  = Object.values(store).find(v => {
    const k = storeName === 'settings' ? v.key : v.id ?? v.walkId;
    return k === key;
  });
  return Promise.resolve(item);
}

function _memGetAll(storeName) {
  return Promise.resolve(Object.values(_memStore[storeName] || {}));
}

function _memPut(storeName, value) {
  const store = _memStore[storeName] = _memStore[storeName] || {};
  const keyPath = storeName === 'settings' ? 'key'
                : storeName === 'stamps'   ? 'walkId'
                : 'id';
  const key = value[keyPath] ?? (_memStore._nextId++);
  store[key] = { ...value, [keyPath]: key };
  return Promise.resolve(key);
}

function _memDelete(storeName, key) {
  const store = _memStore[storeName] || {};
  delete store[key];
  return Promise.resolve();
}

// ─── GENERIC HELPERS ─────────────────────────────────────────────────────────

async function dbGet(storeName, key) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror   = () => reject(req.error);
    });
  } catch(e) {
    return _memGet(storeName, key);
  }
}

async function dbGetAll(storeName) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror   = () => reject(req.error);
    });
  } catch(e) {
    return _memGetAll(storeName);
  }
}

async function dbPut(storeName, value) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).put(value);
      req.onsuccess = () => resolve(req.result);
      req.onerror   = () => reject(req.error);
    });
  } catch(e) {
    return _memPut(storeName, value);
  }
}

async function dbDelete(storeName, key) {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx  = db.transaction(storeName, 'readwrite');
      const req = tx.objectStore(storeName).delete(key);
      req.onsuccess = () => resolve();
      req.onerror   = () => reject(req.error);
    });
  } catch(e) {
    return _memDelete(storeName, key);
  }
}

// ─── STAMP OPERATIONS ────────────────────────────────────────────────────────

async function saveStamp(stamp) {
  return dbPut('stamps', { ...stamp, savedAt: new Date().toISOString() });
}

async function getStamp(walkId) {
  return dbGet('stamps', walkId);
}

async function getAllStamps() {
  return dbGetAll('stamps');
}

// ─── OFFLINE QUEUE OPERATIONS ────────────────────────────────────────────────

async function queueOfflineScan(walkId, hmac, token) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx  = db.transaction('offlineQueue', 'readwrite');
    const req = tx.objectStore('offlineQueue').add({
      walkId, hmac, token,
      scannedAt: new Date().toISOString(),
      synced: false
    });
    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}

async function getPendingQueue() {
  const all = await dbGetAll('offlineQueue');
  return all.filter(i => !i.synced);
}

async function markQueueItemSynced(id) {
  const item = await dbGet('offlineQueue', id);
  if (item) await dbPut('offlineQueue', { ...item, synced: true });
}

async function clearSyncedQueue() {
  const db  = await openDB();
  const all = await dbGetAll('offlineQueue');
  const tx  = db.transaction('offlineQueue', 'readwrite');
  const store = tx.objectStore('offlineQueue');
  for (const item of all) {
    if (item.synced) store.delete(item.id);
  }
}

// ─── SETTINGS ────────────────────────────────────────────────────────────────

async function getSetting(key) {
  const r = await dbGet('settings', key);
  return r ? r.value : null;
}

async function setSetting(key, value) {
  return dbPut('settings', { key, value });
}

// ─── USER PROFILE ────────────────────────────────────────────────────────────

async function saveUserProfile(profile) {
  return dbPut('userProfile', { id: 'current', ...profile });
}

async function getUserProfile() {
  return dbGet('userProfile', 'current');
}

// ─── CACHE WALKS LOCALLY ─────────────────────────────────────────────────────

async function cacheWalks(walks) {
  for (const w of walks) { await dbPut('walks', w); }
}

async function getCachedWalks() {
  return dbGetAll('walks');
}

// ─── OFFLINE STATUS HELPER ───────────────────────────────────────────────────

function isOnline() { return navigator.onLine; }

async function getQueueCount() {
  const pending = await getPendingQueue();
  return pending.length;
}

window.SaintStampDB = {
  saveStamp, getStamp, getAllStamps,
  queueOfflineScan, getPendingQueue, markQueueItemSynced, clearSyncedQueue, getQueueCount,
  getSetting, setSetting,
  saveUserProfile, getUserProfile,
  cacheWalks, getCachedWalks,
  isOnline
};
