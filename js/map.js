/**
 * SAINT STAMP — Trail Map v4.0
 * NexTech St. Helena Ltd
 *
 * Design: Outdooractive / AllTrails pattern
 *  - Full-screen Leaflet map, always visible
 *  - Floating search bar overlays map top
 *  - Bottom peek-drawer: always shows filter strip + walk count
 *  - Drag/tap drawer up to browse full walk list
 *  - Tap any trail polyline or card → detail sheet slides up
 *  - Start Walk → GPS dot → Scan QR → stamp → trail turns gold
 *
 * Requires: MAP_WALKS (map-data.js), Leaflet 1.9.4, walks.js (WALKS)
 */

'use strict';

/* ─── MODULE STATE ───────────────────────────────────────────────────────────── */
let _map          = null;
let _inited       = false;
let _layers       = [];        // { walk, line, startM, endM, label }
let _labels       = [];        // all label markers (for toggle)
let _labelsOn     = false;     // labels off by default (too cluttered at z12)
let _filter       = 'all';
let _drawerOpen   = false;
let _gpsMarker    = null;
let _gpsWatch     = null;
let _activeWalkId = null;

/* ─── INIT ───────────────────────────────────────────────────────────────────── */
function initTrailMap() {
  /* Already healthy — just refresh size and stamp colours */
  if (_inited && _map) {
    setTimeout(() => _map.invalidateSize(), 50);
    _refreshColours();
    return;
  }

  /* Retry guard: previous L.map() may have thrown */
  if (_inited && !_map) { _inited = false; }

  if (typeof L === 'undefined') {
    console.error('[Map] Leaflet not loaded'); return;
  }
  if (typeof MAP_WALKS === 'undefined' || !MAP_WALKS.length) {
    console.error('[Map] MAP_WALKS not loaded'); return;
  }

  const container = document.getElementById('saintStampMap');
  if (!container || container.offsetHeight < 10) {
    /* Container not yet painted — retry after next frame */
    requestAnimationFrame(() => requestAnimationFrame(initTrailMap));
    return;
  }

  /* ── Create Leaflet map ── */
  _map = L.map('saintStampMap', {
    zoomControl:       false,
    attributionControl: true,
    tap:               true,
  }).setView([-15.965, -5.714], 12);

  _inited = true;

  /* OSM tiles */
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19,
  }).addTo(_map);

  /* Zoom control — top-right */
  L.control.zoom({ position: 'topright' }).addTo(_map);

  /* Build all 25 trail layers */
  MAP_WALKS.forEach(w => _buildLayer(w));

  /* Close detail sheet when map background tapped */
  _map.on('click', _closeDetail);

  /* Wire search input */
  const inp = document.getElementById('map-search-input');
  if (inp) inp.addEventListener('input', _renderList);

  /* Initial list render */
  _renderList();

  /* Invalidate at several intervals — handles any post-transition layout shifts */
  [80, 250, 500, 1000].forEach(ms =>
    setTimeout(() => { if (_map) _map.invalidateSize(); }, ms)
  );

  /* ResizeObserver keeps Leaflet in sync whenever the container resizes */
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => { if (_map) _map.invalidateSize(); })
      .observe(container);
  }
}

/* ─── BUILD ONE TRAIL LAYER ──────────────────────────────────────────────────── */
function _buildLayer(walk) {
  const earned = _isEarned(walk);
  const col    = earned ? '#E8B84B' : walk.color;
  const wt     = earned ? 5 : 3.5;
  const op     = earned ? 1 : 0.82;

  /* Polyline */
  const line = L.polyline(walk.points, {
    color: col, weight: wt, opacity: op, smoothFactor: 1.5,
  });
  line.on('click', e => { L.DomEvent.stopPropagation(e); _openDetail(walk.name); });

  /* Start pin */
  const startM = L.marker(walk.start, { icon: _pinIcon(col, earned ? '✅' : '🥾', true) });
  startM.on('click', e => { L.DomEvent.stopPropagation(e); _openDetail(walk.name); });

  /* End / post-box pin */
  const endM = L.marker(walk.end, { icon: _pinIcon(col, earned ? '🏆' : '📬', false) });
  endM.on('click', e => { L.DomEvent.stopPropagation(e); _openDetail(walk.name); });

  /* Mid-trail label (hidden until zoom-in or user toggles) */
  const mid = walk.points[Math.floor(walk.points.length / 2)] || walk.start;
  const label = L.marker(mid, {
    icon: L.divIcon({
      html: `<div class="trail-chip" style="border-color:${col}">${walk.name}</div>`,
      className: '', iconAnchor: [0, 8],
    }),
    interactive: false,
    zIndexOffset: -100,
  });
  /* Labels stay off map until user enables them */
  _labels.push(label);

  L.featureGroup([line, startM, endM]).addTo(_map);
  _layers.push({ walk, line, startM, endM, label, earned });
}

/* ─── ICONS ──────────────────────────────────────────────────────────────────── */
function _pinIcon(color, emoji, isStart) {
  const size = isStart ? 32 : 28;
  const r    = isStart ? '50% 50% 50% 0' : '8px';
  const rot  = isStart ? 'rotate(-45deg)' : 'none';
  const ar   = isStart ? [size / 2, size] : [size / 2, size / 2];
  return L.divIcon({
    html: `<div style="
      width:${size}px;height:${size}px;background:${color};
      border:2.5px solid #fff;border-radius:${r};
      transform:${rot};box-shadow:0 2px 8px rgba(0,0,0,0.45);
      display:flex;align-items:center;justify-content:center;">
      <span style="transform:${rot === 'none' ? 'none' : 'rotate(45deg)'};font-size:${isStart ? 13 : 12}px;line-height:1">${emoji}</span>
    </div>`,
    className: '',
    iconSize:   [size, size],
    iconAnchor: ar,
    popupAnchor:[0, -size - 4],
  });
}

function _gpsIcon() {
  return L.divIcon({
    html: `<div class="gps-dot"><div class="gps-ring"></div></div>`,
    className: '', iconSize: [20, 20], iconAnchor: [10, 10],
  });
}

/* ─── STAMP HELPERS ──────────────────────────────────────────────────────────── */
function _isEarned(walk) {
  if (typeof State === 'undefined' || !State.stamps?.length) return false;
  if (typeof WALKS === 'undefined') return false;
  const norm = s => s.replace(/[^a-zA-Z]/g, '').toLowerCase();
  const wn   = norm(walk.name);
  const rw   = WALKS.find(w => { const rn = norm(w.name); return rn === wn || wn.startsWith(rn) || rn.startsWith(wn); });
  return rw ? State.stamps.some(s => s.walkId === rw.id) : false;
}

function _refreshColours() {
  _layers.forEach(wl => {
    const earned = _isEarned(wl.walk);
    const col    = earned ? '#E8B84B' : wl.walk.color;
    wl.line.setStyle({ color: col, weight: earned ? 5 : 3.5, opacity: earned ? 1 : 0.82 });
    wl.startM.setIcon(_pinIcon(col, earned ? '✅' : '🥾', true));
    wl.endM.setIcon(_pinIcon(col, earned ? '🏆' : '📬', false));
    const chip = wl.label.getElement()?.querySelector('.trail-chip');
    if (chip) chip.style.borderColor = col;
    wl.earned = earned;
  });
  _renderList(); /* re-render list with updated stamp state */
}

/* ─── DETAIL SHEET ───────────────────────────────────────────────────────────── */
function _openDetail(walkName) {
  const mw  = MAP_WALKS.find(w => w.name === walkName);
  if (!mw) return;

  /* Close walk-list drawer if open */
  _setDrawer(false);

  const norm = s => s.replace(/[^a-zA-Z]/g, '').toLowerCase();
  const mn   = norm(walkName);
  const rw   = typeof WALKS !== 'undefined'
    ? WALKS.find(w => { const rn = norm(w.name); return rn === mn || mn.startsWith(rn) || rn.startsWith(mn); })
    : null;

  const gc     = _gradeCol(mw.grade);
  const earned = rw ? (typeof State !== 'undefined' && State.stamps?.some(s => s.walkId === rw.id)) : false;
  const gradePips = _gradePips(mw.grade);

  const sheet = document.getElementById('map-detail-sheet');
  if (!sheet) return;

  sheet.innerHTML = `
    <div class="mds-bar"></div>
    <div class="mds-color-band" style="background:${mw.color}"></div>
    <div class="mds-body">
      <div class="mds-title">${mw.name}</div>
      <div class="mds-chips">
        <span class="mds-chip" style="background:${gc}22;color:${gc};border-color:${gc}44">
          ${_gradeBadge(mw.grade)} Grade ${mw.grade}/10
        </span>
        <span class="mds-chip mds-chip-blue">📏 ${mw.length_km} km</span>
        <span class="mds-chip mds-chip-purple">⏱ ${mw.duration}</span>
        ${earned ? '<span class="mds-chip mds-chip-gold">✅ Stamped</span>' : ''}
        ${rw?.tidal ? '<span class="mds-chip mds-chip-teal">🌊 Tidal</span>' : ''}
        ${rw?.closed ? '<span class="mds-chip mds-chip-red">⛔ Closed</span>' : ''}
      </div>
      <div class="mds-pips">${gradePips}</div>
      <p class="mds-highlight">${mw.highlight}</p>
      ${rw?.desc ? `<p class="mds-desc">${rw.desc.length > 160 ? rw.desc.slice(0,160) + '…' : rw.desc}</p>` : ''}
      ${rw?.tidal ? `<div class="mds-alert">🌊 <strong>Tidal Walk</strong> — ${rw.tidalNote || 'Check tides before setting out.'}</div>` : ''}
      ${rw?.effort >= 8 ? `<div class="mds-alert">⚠️ <strong>Effort ${rw.effort}/10</strong> — Experienced walkers only. Carry 2L water.</div>` : ''}
    </div>
    <div class="mds-actions">
      ${rw && !rw.closed ? `
        <button class="mds-btn-primary" onclick="SaintStampMap.startWalk(${rw.id})">
          ${earned ? '🔄 Walk Again' : '🚶 Start Walk'}
        </button>
        <button class="mds-btn-secondary" onclick="SaintStampMap.scanFromMap(${rw.id})">
          📷 Scan QR
        </button>
      ` : rw?.closed ? '<div class="mds-closed">⛔ This walk is currently closed</div>' : ''}
      ${rw ? `<button class="mds-btn-ghost" onclick="SaintStampMap.openDetail(${rw.id})">Full details →</button>` : ''}
    </div>`;

  sheet.classList.add('open');

  /* Pan map so trail is above the sheet */
  const layer = _layers.find(l => l.walk.name === walkName);
  if (layer && _map) {
    _map.fitBounds(layer.line.getBounds(), {
      paddingTopLeft:     [12, 50],
      paddingBottomRight: [12, 320],
      animate: true, duration: 0.6,
    });
  }
}

function _closeDetail() {
  const sheet = document.getElementById('map-detail-sheet');
  if (sheet) sheet.classList.remove('open');
}

/* ─── WALK LIST (peek drawer) ────────────────────────────────────────────────── */
function _renderList() {
  const q    = (document.getElementById('map-search-input')?.value || '').toLowerCase().trim();
  const list = document.getElementById('map-walk-cards');
  if (!list) return;

  const items = _layers.filter(wl => {
    const w = wl.walk;
    if (q && !w.name.toLowerCase().includes(q) && !w.highlight?.toLowerCase().includes(q)) return false;
    if (_filter === 'easy' && (w.grade === '?' || w.grade > 3))           return false;
    if (_filter === 'mod'  && (w.grade === '?' || w.grade < 4 || w.grade > 6)) return false;
    if (_filter === 'hard' && (w.grade === '?' || w.grade < 7))           return false;
    if (_filter === 'done' && !_isEarned(w))                              return false;
    return true;
  });

  /* Update count badge */
  const badge = document.getElementById('map-walk-count');
  if (badge) badge.textContent = `${items.length} walk${items.length !== 1 ? 's' : ''}`;

  if (items.length === 0) {
    list.innerHTML = '<div class="map-no-results">No walks match — try a different filter</div>';
    return;
  }

  list.innerHTML = items.map(({ walk: w, earned }) => {
    const gc  = _gradeCol(w.grade);
    const col = earned ? '#E8B84B' : w.color;
    return `
      <div class="map-walk-card" onclick="SaintStampMap.openWalk('${w.name.replace(/'/g,"\\'")}')">
        <div class="mwc-accent" style="background:${col}"></div>
        <div class="mwc-body">
          <div class="mwc-name">${w.name}${earned ? '<span class="mwc-done">✓</span>' : ''}</div>
          <div class="mwc-stats">
            <span class="mwc-stat">📏 ${w.length_km} km</span>
            <span class="mwc-stat">⏱ ${w.duration}</span>
            <span class="mwc-stat" style="color:${gc}">${_gradeBadge(w.grade)} ${w.grade}/10</span>
          </div>
          <div class="mwc-sub">${w.highlight}</div>
        </div>
        <div class="mwc-arrow">›</div>
      </div>`;
  }).join('');
}

/* ─── DRAWER (peek sheet for walk list) ──────────────────────────────────────── */
function _setDrawer(open) {
  _drawerOpen = open;
  const d   = document.getElementById('map-peek-drawer');
  const btn = document.getElementById('map-list-btn');
  if (d)   d.classList.toggle('open', open);
  if (btn) btn.classList.toggle('active', open);
  if (_map) setTimeout(() => _map.invalidateSize(), 350);
}

function msToggleDrawer() { _setDrawer(!_drawerOpen); }

/* ─── GPS ────────────────────────────────────────────────────────────────────── */
function _startGPS() {
  if (!navigator.geolocation || _gpsWatch !== null) return;
  _gpsWatch = navigator.geolocation.watchPosition(pos => {
    if (!_map) return;
    const ll = [pos.coords.latitude, pos.coords.longitude];
    if (!_gpsMarker) {
      _gpsMarker = L.marker(ll, { icon: _gpsIcon(), zIndexOffset: 2000 }).addTo(_map);
    } else {
      _gpsMarker.setLatLng(ll);
    }
  }, () => {}, { enableHighAccuracy: true, maximumAge: 8000, timeout: 12000 });
}

function _stopGPS() {
  if (_gpsWatch !== null) { navigator.geolocation.clearWatch(_gpsWatch); _gpsWatch = null; }
  if (_gpsMarker && _map) { _map.removeLayer(_gpsMarker); _gpsMarker = null; }
}

/* ─── ACTIVE WALK BANNER ─────────────────────────────────────────────────────── */
function _setBanner(walk) {
  const banner = document.getElementById('map-walk-banner');
  if (!banner) return;
  if (walk) {
    banner.innerHTML = `
      <span class="mwb-dot"></span>
      <span class="mwb-text">🚶 <strong>${walk.name}</strong> — head to the post box</span>
      <button class="mwb-scan" onclick="SaintStampMap.scanFromMap(${walk.id})">📷 Scan</button>
      <button class="mwb-cancel" onclick="SaintStampMap.cancelWalk()">✕</button>`;
    banner.classList.add('show');
    _startGPS();
  } else {
    banner.classList.remove('show');
    _stopGPS();
  }
}

/* ─── PUBLIC API ─────────────────────────────────────────────────────────────── */

/** Open detail sheet by map-walk name (called from card onclick) */
function openWalk(name) { _openDetail(name); }

/** Start walk — sets active state, shows banner, zooms to trail */
function startWalk(walkId) {
  const walk = typeof WALKS !== 'undefined' ? WALKS.find(w => w.id === walkId) : null;
  if (!walk) return;
  if (typeof State !== 'undefined') State.activeWalkId = walkId;
  _activeWalkId = walkId;
  _closeDetail();
  _setBanner(walk);
  if (typeof SaintStampQR !== 'undefined') SaintStampQR.showToast(`Walk started: ${walk.name}`, 'success');
  const layer = _layers.find(l => {
    const norm = s => s.replace(/[^a-zA-Z]/g, '').toLowerCase();
    const wn = norm(walk.name);
    const ln = norm(l.walk.name);
    return ln === wn || wn.startsWith(ln) || ln.startsWith(wn);
  });
  if (layer && _map) _map.fitBounds(layer.line.getBounds(), { padding: [40, 80], animate: true });
}

/** Cancel in-progress walk */
function cancelWalk(silent = false) {
  if (typeof State !== 'undefined') State.activeWalkId = null;
  _activeWalkId = null;
  _setBanner(null);
  if (!silent && typeof SaintStampQR !== 'undefined') SaintStampQR.showToast('Walk cancelled', 'info');
}

/** Open full detail screen from walk id */
function openDetail(walkId) {
  if (!walkId) return;
  _closeDetail();
  if (typeof openWalkDetail === 'function') openWalkDetail(walkId);
}

/** Open QR scanner */
function scanFromMap(walkId) {
  _closeDetail();
  const id = walkId || _activeWalkId || (typeof State !== 'undefined' ? State.activeWalkId : null);
  if (typeof openScanner === 'function') openScanner(id);
}

/** Re-colour trails after stamp awarded */
function refreshStamps() { _refreshColours(); }

/* ─── CONTROLS ───────────────────────────────────────────────────────────────── */
function msFilterGrade(grade, btn) {
  _filter = grade;
  document.querySelectorAll('.map-filter-chip').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  _renderList();
}

function msResetView() {
  if (_map) _map.setView([-15.965, -5.714], 12);
}

function msLocate() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(pos => {
    if (_map) _map.setView([pos.coords.latitude, pos.coords.longitude], 15);
  }, () => {
    if (typeof SaintStampQR !== 'undefined') SaintStampQR.showToast('Location unavailable', 'error');
  });
}

function msToggleLabels() {
  _labelsOn = !_labelsOn;
  _labels.forEach(lm => {
    if (!_map) return;
    _labelsOn ? lm.addTo(_map) : _map.removeLayer(lm);
  });
}

/* ─── HELPERS ────────────────────────────────────────────────────────────────── */
function _gradeCol(g) {
  if (g === '?' || g == null) return '#888';
  return g <= 3 ? '#27ae60' : g <= 6 ? '#f39c12' : '#e74c3c';
}
function _gradeBadge(g) {
  if (g === '?' || g == null) return '❓';
  return g <= 3 ? '🟢' : g <= 6 ? '🟡' : '🔴';
}
function _gradePips(g) {
  if (g === '?') return '';
  const col = _gradeCol(g);
  return Array.from({ length: 10 }, (_, i) =>
    `<span class="gpip${i < g ? ' on' : ''}" style="${i < g ? `background:${col}` : ''}"></span>`
  ).join('');
}

/* ─── EXPOSE ─────────────────────────────────────────────────────────────────── */
window.SaintStampMap = {
  init:          initTrailMap,
  openWalk,
  startWalk,
  cancelWalk,
  openDetail,
  scanFromMap,
  refreshStamps,
  filterGrade:   msFilterGrade,
  resetView:     msResetView,
  locate:        msLocate,
  toggleLabels:  msToggleLabels,
  toggleDrawer:  msToggleDrawer,
  closeDetail:   _closeDetail,
};
