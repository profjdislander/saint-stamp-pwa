/**
 * SAINT STAMP — Stamp & Certification Engine
 * Permanent QR scheme: static HMAC-SHA256, no timestamp, GPS proximity enforced.
 * Offline-first: stamps queue in IndexedDB when no signal.
 */

// ─── STATIC HMAC HELPERS ─────────────────────────────────────────────────────
// Master key must match the key used in SaintStamp_PostBox_QR_Sheet.html
// In production this verification moves to a Supabase Edge Function.
const _MASTER_KEY = 'SAINTSTAMP_NEXTECH_PERMANENT_2026';

async function _hmac(keyStr, message) {
  const enc = new TextEncoder();
  const ck  = await crypto.subtle.importKey(
    'raw', enc.encode(keyStr), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const buf = await crypto.subtle.sign('HMAC', ck, enc.encode(message));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function _deriveWalkKey(walkId) {
  const wid = String(walkId).padStart(2, '0');
  return _hmac(_MASTER_KEY, `SAINTSTAMP_WALK_${wid}`);
}

async function _verifyStaticSig(walkId, lat, lon, sig) {
  const wid     = String(walkId).padStart(2, '0');
  const walkKey = await _deriveWalkKey(walkId);
  const message = `${wid}|${parseFloat(lat).toFixed(6)}|${parseFloat(lon).toFixed(6)}`;
  const full    = await _hmac(walkKey, message);
  return full.slice(0, 16) === sig;
}

// ─── GPS PROXIMITY ────────────────────────────────────────────────────────────
// Haversine distance in metres between two WGS-84 points.
function _haversineM(lat1, lon1, lat2, lon2) {
  const R  = 6371000;
  const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180;
  const Δφ = (lat2 - lat1) * Math.PI / 180;
  const Δλ = (lon2 - lon1) * Math.PI / 180;
  const a  = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Returns { checked, nearby, distanceM }
// If GPS is unavailable or denied → checked:false (allow through — physical
// remoteness is the primary integrity layer; GPS is a secondary check).
async function _checkGPSProximity(targetLat, targetLon, radiusM = 50) {
  if (!navigator.geolocation) return { checked: false };
  return new Promise(resolve => {
    const timeout = setTimeout(() => resolve({ checked: false }), 5000);
    navigator.geolocation.getCurrentPosition(
      pos => {
        clearTimeout(timeout);
        const dist = _haversineM(pos.coords.latitude, pos.coords.longitude, targetLat, targetLon);
        resolve({ checked: true, nearby: dist <= radiusM, distanceM: Math.round(dist) });
      },
      () => { clearTimeout(timeout); resolve({ checked: false }); },
      { enableHighAccuracy: true, timeout: 4000, maximumAge: 30000 }
    );
  });
}

// ─── QR PAYLOAD VERIFICATION ─────────────────────────────────────────────────
// Permanent QR URL format:
//   https://app.saintstamp.sh/v?w=01&s=SIGNATURE&lat=LAT&lon=LON
//
// No timestamp or nonce — the static HMAC + GPS proximity provide integrity.
// HMAC is verified client-side here for MVP; move to Edge Function for production.

async function verifyQRPayload(rawText) {
  // ── Parse URL ──
  let params;
  try {
    const url = new URL(rawText.trim());
    params = Object.fromEntries(url.searchParams);
  } catch {
    return { valid: false, error: 'Invalid QR code — not a Saint Stamp post box code.' };
  }

  const { w, s, lat, lon } = params;
  if (!w || !s) return { valid: false, error: 'Invalid QR code format.' };

  // ── Walk ID ──
  const walkId = parseInt(w, 10);
  if (isNaN(walkId) || walkId < 1 || walkId > TOTAL_WALKS) {
    return { valid: false, error: `Unrecognised walk code (ID ${w}).` };
  }

  const walk = WALKS.find(w => w.id === walkId);
  if (!walk) return { valid: false, error: 'Walk not found.' };

  if (walk.closed) {
    return { valid: false, error: `${walk.name} is currently closed. Please check with the Tourist Office (+290 22158).` };
  }

  // ── GPS proximity ──
  if (lat && lon) {
    const gps = await _checkGPSProximity(parseFloat(lat), parseFloat(lon));
    if (gps.checked && !gps.nearby) {
      return {
        valid: false,
        error: `You don't appear to be at the post box (${gps.distanceM} m away). Scan from the walk endpoint.`
      };
    }
  }

  // ── HMAC signature ──
  if (lat && lon) {
    const sigOk = await _verifyStaticSig(walkId, lat, lon, s);
    if (!sigOk) {
      return { valid: false, error: 'QR code signature invalid. This code may have been tampered with.' };
    }
  }

  // ── Fraud guard: too many distinct scans in 1 hour ──
  const stamps   = await SaintStampDB.getAllStamps();
  const recent   = stamps.filter(st => Date.now() - new Date(st.scannedAt).getTime() < 3_600_000);
  if (recent.length > ACTIVE_WALKS) {
    return { valid: false, error: 'Unusual scan rate detected. Please contact support.' };
  }

  return { valid: true, walkId, walk, sig: s };
}

// ─── AWARD STAMP ─────────────────────────────────────────────────────────────
async function awardStamp(walkId, sig) {
  const user  = SaintStampAuth.getCurrentUser();
  const token = SaintStampAuth.getAccessToken();

  if (!user) return { error: 'Please sign in to collect stamps.' };

  const stamp = {
    walkId,
    userId:    user.id,
    scannedAt: new Date().toISOString(),
    hmac:      sig,   // stored as 'hmac' for IndexedDB backwards-compatibility
    synced:    false,
    isGuest:   SaintStampAuth.isGuest(),
  };

  // Always save locally first (optimistic)
  await SaintStampDB.saveStamp(stamp);

  if (navigator.onLine && SaintStampAuth.isAuthenticated()) {
    try {
      const res = await fetch(`${window.SUPABASE_URL}/rest/v1/stamps`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey':        window.SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Prefer':        'return=representation',
        },
        body: JSON.stringify({ walk_id: walkId, scanned_at: stamp.scannedAt, hmac: sig }),
      });
      if (res.ok) {
        await SaintStampDB.saveStamp({ ...stamp, synced: true });
      } else {
        await SaintStampDB.queueOfflineScan(walkId, sig, token);
      }
    } catch {
      await SaintStampDB.queueOfflineScan(walkId, sig, token);
    }
  } else if (!SaintStampAuth.isGuest()) {
    await SaintStampDB.queueOfflineScan(walkId, sig, token);
    if ('serviceWorker' in navigator && 'SyncManager' in window) {
      const reg = await navigator.serviceWorker.ready;
      await reg.sync.register('sync-offline-stamps');
    }
  }

  const newCerts = await checkCertifications();
  return { success: true, stamp, newCerts, offline: !navigator.onLine };
}

// ─── CERTIFICATION ENGINE ─────────────────────────────────────────────────────
async function checkCertifications() {
  const stamps   = await SaintStampDB.getAllStamps();
  const walkIds  = stamps.map(s => s.walkId);
  const certs    = getEarnedCertifications(walkIds);
  const prev     = JSON.parse(await SaintStampDB.getSetting('earnedCerts') || '{}');
  const newCerts = [];

  if (certs.bronze && !prev.bronze) newCerts.push('bronze');
  if (certs.silver && !prev.silver) newCerts.push('silver');
  if (certs.gold   && !prev.gold)   newCerts.push('gold');

  if (newCerts.length > 0) await SaintStampDB.setSetting('earnedCerts', JSON.stringify(certs));
  return newCerts;
}

async function getStampCount() {
  const stamps = await SaintStampDB.getAllStamps();
  return stamps.length;
}

async function hasStamp(walkId) {
  return !!(await SaintStampDB.getStamp(walkId));
}

// ─── SYNC PENDING STAMPS ─────────────────────────────────────────────────────
async function syncPendingStamps() {
  if (!navigator.onLine || !SaintStampAuth.isAuthenticated()) return 0;

  const pending = await SaintStampDB.getPendingQueue();
  if (pending.length === 0) return 0;

  let synced = 0;
  const token = SaintStampAuth.getAccessToken();

  for (const item of pending) {
    try {
      const res = await fetch(`${window.SUPABASE_URL}/rest/v1/stamps`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey':        window.SUPABASE_ANON,
          'Authorization': `Bearer ${token}`,
          'Prefer':        'return=representation',
        },
        body: JSON.stringify({ walk_id: item.walkId, scanned_at: item.scannedAt, hmac: item.hmac }),
      });
      if (res.ok) {
        await SaintStampDB.markQueueItemSynced(item.id);
        synced++;
      }
    } catch { /* Retry on next sync */ }
  }

  if (synced > 0) await SaintStampDB.clearSyncedQueue();
  return synced;
}

window.SaintStampEngine = {
  verifyQRPayload, awardStamp, checkCertifications,
  getStampCount, hasStamp, syncPendingStamps,
};
