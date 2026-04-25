/**
 * SAINT STAMP — QR Scanner Module
 * Uses html5-qrcode (CDN). Permanent QR scheme: static URL format.
 */

let _scanner = null;
let _scanning = false;

async function startQRScanner(elementId, onResult) {
  if (_scanning) return;

  if (!window.Html5Qrcode) {
    showToast('QR scanner library not loaded. Please check your connection.', 'error');
    return;
  }

  _scanner  = new Html5Qrcode(elementId, { verbose: false });
  _scanning = true;

  const config = {
    fps: 10,
    qrbox: { width: 250, height: 250 },
    aspectRatio: 1.0,
    showTorchButtonIfSupported: true,
    showZoomSliderIfSupported: true,
    defaultZoomValueIfSupported: 1.5,
  };

  try {
    await _scanner.start(
      { facingMode: 'environment' },
      config,
      async (decodedText) => {
        if (!_scanning) return;
        _scanning = false;
        await stopQRScanner();
        onResult(decodedText);
      },
      () => { /* no QR in frame — expected, ignore */ }
    );
  } catch (err) {
    _scanning = false;
    if (err.name === 'NotAllowedError') {
      showToast('Camera permission denied. Allow camera access in your browser settings.', 'error');
    } else {
      showToast('Could not start camera. Please try again.', 'error');
    }
  }
}

async function stopQRScanner() {
  if (_scanner) {
    try { await _scanner.stop(); } catch { /* ignore */ }
    _scanner = null;
  }
  _scanning = false;
}

// ─── DEMO / SIMULATION MODE ───────────────────────────────────────────────────
// Generates a syntactically valid permanent QR URL for the given walk.
// Uses the same HMAC key as stamps.js so verification passes in demo.
// In production the physical QR at the post box is used instead.

const _DEMO_MASTER = 'SAINTSTAMP_NEXTECH_PERMANENT_2026';

async function _hmac(keyStr, message) {
  const enc = new TextEncoder();
  const ck  = await crypto.subtle.importKey(
    'raw', enc.encode(keyStr), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
  );
  const buf = await crypto.subtle.sign('HMAC', ck, enc.encode(message));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function generateDemoPayload(walkId) {
  const walk = WALKS.find(w => w.id === walkId);
  if (!walk || !walk.gps_end) return null;

  const wid     = String(walkId).padStart(2, '0');
  const lat     = walk.gps_end.lat.toFixed(6);
  const lon     = walk.gps_end.lng.toFixed(6);
  const walkKey = await _hmac(_DEMO_MASTER, `SAINTSTAMP_WALK_${wid}`);
  const full    = await _hmac(walkKey, `${wid}|${lat}|${lon}`);
  const sig     = full.slice(0, 16);

  return `https://app.saintstamp.sh/v?w=${wid}&s=${sig}&lat=${lat}&lon=${lon}`;
}

// ─── TOAST HELPER ─────────────────────────────────────────────────────────────
function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.classList.add('show'), 10);
  setTimeout(() => { toast.classList.remove('show'); setTimeout(() => toast.remove(), 300); }, 3500);
}

window.SaintStampQR = { startQRScanner, stopQRScanner, generateDemoPayload, showToast };
