/**
 * SAINT STAMP — Main App Controller
 * NexTech St. Helena Ltd
 * Offline-first PWA — Netlify + Supabase
 */

'use strict';

// ─── STATE ───────────────────────────────────────────────────────────────────
const State = {
  currentScreen:  'auth',
  previousScreen: null,
  user:           null,
  stamps:         [],
  filterType:     'all',
  currentWalkId:  null,
  activeWalkId:   null,   // walk currently in progress (started from map)
  lbType:         'alltime',
  onboardSlide:   0,
  installPrompt:  null,
  certifications: { bronze: false, silver: false, gold: false },
};

// ─── ROUTER ──────────────────────────────────────────────────────────────────
function showScreen(name, addToHistory = true) {
  const prev = document.querySelector('.screen.active');
  const next = document.getElementById(`screen-${name}`);
  if (!next || prev === next) return;

  if (prev) {
    prev.classList.remove('active');
    prev.classList.add('slide-back');
    setTimeout(() => prev.classList.remove('slide-back'), 300);
  }
  next.classList.add('active');
  State.previousScreen = State.currentScreen;
  State.currentScreen  = name;

  // Update bottom nav
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.screen === name);
  });

  // Hide nav on auth/onboard/scan screens
  const hideNav = ['auth', 'onboarding', 'scan'].includes(name);
  document.getElementById('bottom-nav').style.display = hideNav ? 'none' : '';

  // Initialise (or refresh) the trail map when its screen becomes active.
  // We wait for the screen's opacity transition (250ms) to fully complete
  // before calling Leaflet — initialising on a mid-transition element causes
  // tile-position miscalculation.  320ms > 250ms transition with headroom.
  if (name === 'map' && window.SaintStampMap) {
    const mapEl = document.getElementById('screen-map');
    // Primary: fire after transition ends (exact timing)
    const onTransEnd = () => {
      mapEl.removeEventListener('transitionend', onTransEnd);
      window.SaintStampMap.init();
    };
    mapEl.addEventListener('transitionend', onTransEnd, { once: true });
    // Fallback: in case transitionend never fires (e.g. screen already visible)
    setTimeout(() => {
      mapEl.removeEventListener('transitionend', onTransEnd);
      window.SaintStampMap.init();
    }, 320);
  }
}

// ─── ACTIVE WALK HELPERS ─────────────────────────────────────────────────────
// openScanner already accepts walkId — just pass activeWalkId when scanning from map
function _resolvedScanWalkId(walkId) {
  return walkId || State.activeWalkId || State.currentWalkId;
}

function goBack() {
  if (State.previousScreen) showScreen(State.previousScreen);
}

// ─── BOOT ─────────────────────────────────────────────────────────────────────
async function boot() {
  // ── Samsung Internet compatibility check ────────────────────────────────────
  // Samsung Internet (SamsungBrowser) has specific bugs with:
  //   - pointer-events on HTML elements
  //   - env() in CSS custom properties
  //   - IndexedDB in Secret Mode / Knox
  // We detect old SamsungBrowser (<= v20, based on Chrome < 100) and warn the
  // user to switch to Chrome for the best experience. Newer Samsung Internet
  // works fine — we only warn on outdated versions.
  (function checkSamsungBrowser() {
    const ua = navigator.userAgent;
    const match = ua.match(/SamsungBrowser\/(\d+)/);
    if (match) {
      const sbVer = parseInt(match[1], 10);
      console.log('[App] Samsung Internet detected, version:', sbVer);
      if (sbVer < 21) {
        // Very old Samsung Internet — show a persistent banner
        const el = document.getElementById('samsung-compat-banner');
        if (el) el.style.display = 'flex';
      }
    }
  })();

  // Register service worker
  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      console.log('[App] SW registered:', reg.scope);

      // Listen for stamp sync messages from SW
      navigator.serviceWorker.addEventListener('message', e => {
        if (e.data?.type === 'STAMPS_SYNCED') {
          SaintStampQR.showToast(`${e.data.count} stamp(s) synced`, 'success');
          refreshStamps();
        }
      });
    } catch (err) {
      console.warn('[App] SW registration failed:', err);
    }
  }

  // Check online status
  updateOnlineStatus();
  window.addEventListener('online',  () => { updateOnlineStatus(); syncStamps(); });
  window.addEventListener('offline', updateOnlineStatus);

  // ── Android install prompt (beforeinstallprompt) ──────────────────────────
  // If the user arrived via the /get shareable link (?install=1), show the
  // install prompt immediately instead of waiting 10 seconds.
  const _installNow = new URLSearchParams(window.location.search).has('install');

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    State.installPrompt = e;
    try {
      const snoozedUntil = parseInt(localStorage.getItem('installSnoozedUntil') || '0', 10);
      if (Date.now() < snoozedUntil) return;
    } catch(e) {}
    // Arrived via shared /get link → show install prompt immediately (no delay)
    // Otherwise wait 10s so the user has a chance to see the app first
    const delay = _installNow ? 0 : 10000;
    setTimeout(() => showInstallPrompt(), delay);
  });

  window.addEventListener('appinstalled', () => {
    State.installPrompt = null;
    document.getElementById('install-prompt')?.classList.remove('show');
    try { localStorage.removeItem('installSnoozedUntil'); } catch(e) {}
    try { SaintStampQR.showToast('Saint Stamp installed — enjoy offline walks! 🎉', 'success'); } catch(e) {}
  });

  // ── iOS install guide (Safari doesn't fire beforeinstallprompt) ────────────
  // Show guide 12s after first visit if on iOS Safari and not already installed
  const isIOS        = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches
                       || window.navigator.standalone === true;
  if (isIOS && !isStandalone) {
    try {
      const snoozedUntil = parseInt(localStorage.getItem('iosSnoozedUntil') || '0', 10);
      if (Date.now() >= snoozedUntil) {
        setTimeout(() => showIOSGuide(), 12000);
      }
    } catch(e) {}
  }

  // ── Auth init — guard against race with handleGuestMode ────────────────────
  // On mobile, initAuth() takes 1-3s (Supabase network call).
  // If the user taps "Continue as Guest" during that time, handleGuestMode()
  // already ran and navigated to home. We check State.currentScreen before
  // every navigation so we never kick the user back to auth.
  let user;
  try { user = await SaintStampAuth.initAuth(); }
  catch(e) { console.warn('[App] initAuth error:', e); user = null; }

  // If the user already navigated away (tapped Continue as Guest mid-init), stop here.
  if (State.currentScreen !== 'auth') return;

  if (user) {
    State.user = user;
    let isFirstTime = false;
    try { isFirstTime = !(await SaintStampDB.getSetting('onboardDone')); } catch(e) {}
    if (State.currentScreen !== 'auth') return; // guard second async call
    if (isFirstTime) { showScreen('onboarding'); }
    else { await enterApp(); }
  } else {
    let isGuest = null;
    try { isGuest = await SaintStampDB.getSetting('guestMode'); } catch(e) {}
    if (State.currentScreen !== 'auth') return; // guard third async call
    if (isGuest) {
      State.user = SaintStampAuth.continueAsGuest();
      await enterApp();
    } else {
      showScreen('auth');
    }
  }
}

async function enterApp() {
  // Each step is wrapped individually so a single failure doesn't
  // strand the user on the auth screen — home always loads.
  try { await refreshStamps(); }   catch(e) { console.warn('[App] refreshStamps:', e); }
  try { await buildWalkList(); }   catch(e) { console.warn('[App] buildWalkList:', e); }
  try { await buildPassport(); }   catch(e) { console.warn('[App] buildPassport:', e); }
  try { renderHomeStats(); }       catch(e) { console.warn('[App] renderHomeStats:', e); }
  showScreen('home');
}

// ─── ONLINE STATUS ───────────────────────────────────────────────────────────
function updateOnlineStatus() {
  const banner = document.getElementById('offline-banner');
  const online = navigator.onLine;
  banner.classList.toggle('show', !online);
  document.getElementById('queue-count-wrap')?.classList.toggle('show', !online);
  if (online) updateQueueBadge();
}

async function updateQueueBadge() {
  const count = await SaintStampDB.getQueueCount();
  const el = document.getElementById('queue-count');
  if (el) el.textContent = count > 0 ? `${count} pending` : '';
  if (count > 0 && navigator.onLine) syncStamps();
}

async function syncStamps() {
  const synced = await SaintStampEngine.syncPendingStamps();
  if (synced > 0) {
    SaintStampQR.showToast(`${synced} offline stamp(s) synced`, 'success');
    await refreshStamps();
    renderHomeStats();
  }
}

// ─── STAMPS ──────────────────────────────────────────────────────────────────
async function refreshStamps() {
  State.stamps = await SaintStampDB.getAllStamps();
  State.certifications = getEarnedCertifications(State.stamps.map(s => s.walkId));
}

// ─── HOME SCREEN ─────────────────────────────────────────────────────────────
function renderHomeStats() {
  const count = State.stamps.length;
  const dist  = State.stamps.reduce((sum, s) => {
    const w = WALKS.find(w => w.id === s.walkId);
    return sum + (w ? parseFloat(w.dist) || 0 : 0);
  }, 0);

  setText('home-stamp-count',  String(count));
  setText('home-km-count',     dist.toFixed(1));
  setText('home-rank-display', count > 0 ? '#—' : '—');

  const user = SaintStampAuth.getCurrentUser();
  if (user && !user.isGuest) {
    const name = user.email?.split('@')[0] || 'Explorer';
    setText('home-name', name.charAt(0).toUpperCase() + name.slice(1));
  }

  // Cert progress
  const bronze = Math.min(count, 5);
  const silver = Math.min(count, 12);
  const gold   = Math.min(count, ACTIVE_WALKS);
  setStyle('cert-bronze-fill', 'width', `${(bronze/5)*100}%`);
  setStyle('cert-silver-fill', 'width', `${(silver/12)*100}%`);
  setStyle('cert-gold-fill',   'width', `${(gold/ACTIVE_WALKS)*100}%`);
  setText('cert-bronze-txt', `${bronze} / 5`);
  setText('cert-silver-txt', `${silver} / 12`);
  setText('cert-gold-txt',   `${gold} / ${ACTIVE_WALKS}`);

  // Featured walk — pick a random unearned walk
  const earned = new Set(State.stamps.map(s => s.walkId));
  const unearned = WALKS.filter(w => !earned.has(w.id) && !w.closed);
  const featured = unearned.length > 0 ? unearned[Math.floor(Math.random() * unearned.length)] : WALKS[15];
  setText('featured-walk-name', featured.name);
  setText('featured-walk-meta', `📏 ${featured.dist}  ·  ⏱ ${featured.time.split('/')[0].trim()}  ·  Effort ${featured.effort}/10`);
  const fwEl = document.getElementById('featured-walk-btn');
  if (fwEl) fwEl.onclick = () => openWalkDetail(featured.id);
}

// ─── WALK DIRECTORY ──────────────────────────────────────────────────────────
async function buildWalkList(filter = 'all') {
  State.filterType = filter;
  const container = document.getElementById('walk-list');
  if (!container) return;
  container.innerHTML = '';

  const earned = new Set(State.stamps.map(s => s.walkId));
  const filtered = WALKS.filter(w => {
    if (filter === 'easy')      return w.effort <= 3;
    if (filter === 'moderate')  return w.effort >= 4 && w.effort <= 6;
    if (filter === 'hard')      return w.effort >= 7;
    if (filter === 'short')     return parseFloat(w.dist) < 4;
    if (filter === 'completed') return earned.has(w.id);
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = '<div class="loading"><p style="color:var(--ink-soft);font-size:13px;">No walks match this filter.</p></div>';
    return;
  }

  filtered.forEach((w, i) => {
    const isEarned = earned.has(w.id);
    const div = document.createElement('div');
    div.className = `walk-card${isEarned ? ' completed' : ''}${w.closed ? ' closed' : ''} fade-up fade-up-d${Math.min(i%3+1,3)}`;
    div.innerHTML = `
      <img class="wc-thumb" src="${w.img}" alt="${w.name}" loading="lazy" onerror="this.src='data:image/svg+xml,<svg xmlns=\\"http://www.w3.org/2000/svg\\" width=\\"48\\" height=\\"48\\"><rect width=\\"48\\" height=\\"48\\" fill=\\"%23E8DEC8\\"/><text x=\\"50%\\" y=\\"50%\\" dominant-baseline=\\"middle\\" text-anchor=\\"middle\\" font-size=\\"18\\" fill=\\"%237A7568\\">${w.id}</text></svg>'"/>
      <div class="wc-info">
        <div class="wc-name">${w.name}${w.closed ? ' <span style="color:#C0392B;font-size:10px;font-weight:800;">CLOSED</span>' : ''}</div>
        <div class="wc-meta">
          <span>📏 ${w.dist}</span>
          <span>⏱ ${w.time.split('/')[0].trim()}</span>
          <span>Effort ${w.effort}/10</span>
          ${isEarned ? '<span style="color:var(--sage);font-weight:800;">✓ Stamped</span>' : ''}
        </div>
        <div class="diff-pips" style="margin-top:5px;">${buildPips(w.effort)}</div>
      </div>
      <div class="wc-status">${w.closed ? '🚫' : isEarned ? '🟢' : '⭕'}</div>
    `;
    div.onclick = () => openWalkDetail(w.id);
    container.appendChild(div);
  });
}

function buildPips(effort) {
  return Array.from({length: 10}, (_, i) => {
    const cls = i < effort ? (effort >= 8 ? 'h' : effort >= 5 ? 'm' : 'e') : '';
    return `<div class="pip${cls ? ' '+cls : ''}"></div>`;
  }).join('');
}

function setFilter(el, type) {
  document.querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
  el.classList.add('active');
  buildWalkList(type);
}

// ─── WALK DETAIL ─────────────────────────────────────────────────────────────
async function openWalkDetail(walkId) {
  const w = WALKS.find(w => w.id === walkId);
  if (!w) return;
  State.currentWalkId = walkId;

  // Hero image
  const heroImg = document.getElementById('wd-hero-img');
  if (heroImg) { heroImg.src = w.img; heroImg.alt = w.name; }
  document.getElementById('wd-overlay')?.style && (document.getElementById('wd-overlay').style.display = '');

  setText('wd-name',      w.name);
  setText('wd-effort',    `${w.effort}/10`);
  setText('wd-dist',      w.dist);
  setText('wd-time',      w.time.split('/')[0].trim());
  setText('wd-elevation', w.elevation);

  // Description
  setText('wd-desc', w.desc);

  // POIs
  const poiList = document.getElementById('wd-pois');
  if (poiList) {
    poiList.innerHTML = w.pois.map(p => `
      <div class="poi-item">
        <div class="poi-dot"></div>
        <p>${p}</p>
      </div>`).join('');
  }

  // Safety / tidal alerts
  const alertArea = document.getElementById('wd-alerts');
  if (alertArea) {
    let html = '';
    if (w.closed) {
      html += `<div class="alert-box danger"><span class="alert-icon">⛔</span><p><strong>Walk Closed:</strong> Diana's Peak is currently closed due to an invasive plant pathogen. Contact St Helena Tourism for current access status.</p></div>`;
    }
    if (w.tidal) {
      html += `<div class="alert-box warn"><span class="alert-icon">🌊</span><p><strong>Tidal Warning:</strong> ${w.tidalNote}</p></div>`;
    }
    if (w.effort >= 8) {
      html += `<div class="alert-box warn"><span class="alert-icon">⚠️</span><p><strong>Effort ${w.effort}/10 — Experienced walkers only.</strong> Carry at least 2 litres of water. Inform someone of your route and return time.</p></div>`;
    }
    alertArea.innerHTML = html;
  }

  // Scan button state
  const scanBtn = document.getElementById('wd-scan-btn');
  if (scanBtn) {
    const isEarned = State.stamps.some(s => s.walkId === walkId);
    if (w.closed) {
      scanBtn.textContent = '⛔ Currently Closed';
      scanBtn.disabled = true;
      scanBtn.style.background = '#7a2020';
    } else if (isEarned) {
      scanBtn.textContent = '✅ Stamped — Walk Again?';
      scanBtn.style.background = 'linear-gradient(135deg,#CD7F32,#a0602a)';
      scanBtn.disabled = false;
    } else {
      scanBtn.textContent = '📷 Scan QR at Post Box';
      scanBtn.style.background = '';
      scanBtn.disabled = false;
    }
    scanBtn.onclick = () => openScanner(walkId);
  }

  // Tourism source link
  const srcLink = document.getElementById('wd-source');
  if (srcLink) srcLink.href = 'https://sthelenatourism.com/hiking/';

  showScreen('walk-detail');
}

// ─── QR SCANNER ──────────────────────────────────────────────────────────────
function openScanner(walkId) {
  // Resolve: explicit walkId → active walk → current walk
  const resolvedId = _resolvedScanWalkId(walkId);
  if (resolvedId) {
    State.currentWalkId = resolvedId;
    const w = WALKS.find(w => w.id === resolvedId);
    if (w) setText('scan-walk-label', w.name);
  }
  showScreen('scan');
  SaintStampQR.startQRScanner('qr-reader', onQRResult);
}

async function onQRResult(payload) {
  const verification = await SaintStampEngine.verifyQRPayload(payload);

  if (!verification.valid) {
    SaintStampQR.showToast(verification.error, 'error');
    setTimeout(() => SaintStampQR.startQRScanner('qr-reader', onQRResult), 2000);
    return;
  }

  const result = await SaintStampEngine.awardStamp(verification.walkId, verification.sig);

  if (result.error) {
    SaintStampQR.showToast(result.error, 'error');
    return;
  }

  // Show success overlay
  const w = WALKS.find(w => w.id === verification.walkId);
  showStampSuccess(w, result);
}

async function onDemoScan() {
  const walkId = State.currentWalkId || 16; // Default to Heart Shaped Waterfall
  const payload = await SaintStampQR.generateDemoPayload(walkId);
  if (!payload) {
    SaintStampQR.showToast('Demo unavailable for this walk (no GPS endpoint).', 'error');
    return;
  }
  onQRResult(payload);
}

function showStampSuccess(walk, result) {
  const overlay = document.getElementById('stamp-overlay');
  if (!overlay) return;

  const img = overlay.querySelector('#success-img');
  if (img) img.src = walk.img;
  setText('success-walk-name', walk.name);
  setText('success-sub', `Walk #${String(walk.id).padStart(2,'0')} of ${TOTAL_WALKS}  ·  ${State.stamps.length + 1} stamps total`);
  setText('success-offline-note', result.offline ? '📡 Saved offline — will sync when signal returns' : '');

  overlay.classList.add('show');

  // New certification check
  if (result.newCerts?.length > 0) {
    setTimeout(() => showCertEarned(result.newCerts[0]), 1500);
  }

  // Refresh app state
  refreshStamps().then(() => {
    renderHomeStats();
    buildWalkList(State.filterType);
    buildPassport();

    // Update map trail colour to gold immediately
    if (window.SaintStampMap) SaintStampMap.refreshStamps();

    // If this was the active walk, clear the active-walk state and dismiss banner
    // Pass silent=true so we don't also show a "Walk cancelled" toast on top of the success UI
    if (walk && State.activeWalkId === walk.id) {
      State.activeWalkId = null;
      if (window.SaintStampMap) SaintStampMap.cancelWalk(true);
    }
  });
}

function dismissStampSuccess() {
  document.getElementById('stamp-overlay')?.classList.remove('show');
  showScreen('passport');
}

function showCertEarned(tier) {
  const names = { bronze: 'Bronze Certificate 🥉', silver: 'Silver Certificate 🥈', gold: 'Gold Certificate 🏆' };
  SaintStampQR.showToast(`🎉 ${names[tier]} earned!`, 'success');
}

function closeScanner() {
  SaintStampQR.stopQRScanner();
  showScreen(State.previousScreen || 'walks');
}

// ─── PASSPORT ────────────────────────────────────────────────────────────────
async function buildPassport() {
  const earned = new Set(State.stamps.map(s => s.walkId));
  const count  = earned.size;

  // Progress
  setStyle('passport-progress-fill', 'width', `${(count/ACTIVE_WALKS)*100}%`);
  setText('passport-progress-txt', `${count} / ${ACTIVE_WALKS} stamps`);

  // Cert bands
  updateCertBand('bronze', State.certifications.bronze, count, 5);
  updateCertBand('silver', State.certifications.silver, count, 12);
  updateCertBand('gold',   State.certifications.gold,   count, ACTIVE_WALKS);

  // Stamp grid
  const grid = document.getElementById('stamp-grid');
  if (!grid) return;
  grid.innerHTML = '';

  WALKS.forEach(w => {
    const isEarned = earned.has(w.id);
    const slot = document.createElement('div');
    slot.className = `stamp-slot ${isEarned ? 'earned' : 'locked'}`;
    slot.onclick = () => openWalkDetail(w.id);

    if (isEarned) {
      slot.innerHTML = `
        <img src="${w.img}" alt="${w.name}" style="width:100%;height:100%;object-fit:cover;border-radius:8px;position:absolute;inset:0;opacity:0.75;" loading="lazy"/>
        <span class="slot-num" style="position:relative;z-index:2;background:rgba(0,0,0,0.45);padding:1px 5px;border-radius:4px;color:#fff;">${String(w.id).padStart(2,'0')}</span>
        <span style="position:absolute;bottom:3px;right:3px;font-size:10px;z-index:2;">✅</span>
      `;
      slot.style.position = 'relative';
      slot.style.overflow = 'hidden';
    } else {
      slot.innerHTML = `
        <span style="font-size:14px;opacity:0.2;">${w.closed ? '🚫' : '○'}</span>
        <span class="slot-num">${String(w.id).padStart(2,'0')}</span>
      `;
    }
    grid.appendChild(slot);
  });
}

function updateCertBand(tier, earned, count, target) {
  const badge = document.getElementById(`cert-${tier}-badge`);
  if (badge) badge.textContent = earned ? 'ACHIEVED' : `${Math.min(count, target)} / ${target}`;
  const band = document.getElementById(`cert-${tier}-band`);
  if (band) band.style.borderColor = earned ? (tier === 'gold' ? 'var(--gold)' : tier === 'silver' ? '#9E9E9E' : '#CD7F32') : '';
}

// ─── LEADERBOARD ─────────────────────────────────────────────────────────────
async function loadLeaderboard(type) {
  State.lbType = type;
  document.querySelectorAll('.lb-tab').forEach(t => t.classList.toggle('active', t.dataset.lb === type));

  const content = document.getElementById('lb-content');
  if (!content) return;
  content.innerHTML = '<div class="loading"><div class="spinner"></div></div>';

  // Use sample data for now (replace with Supabase fetch in production)
  const sampleData = getSampleLeaderboard(type);
  renderLeaderboard(content, sampleData);
}

function getSampleLeaderboard(type) {
  const samples = {
    alltime: [
      { pos:1,  init:'T', name:'TheresaB',  bg:'#C07C2E', score:25, sub:'🏆 Gold · All 25 walks' },
      { pos:2,  init:'J', name:'JoeK',      bg:'#555',    score:19, sub:'🥈 Silver · Gold in progress' },
      { pos:3,  init:'M', name:'MiriamA',   bg:'#8B4513', score:16, sub:'🥈 Silver · Festival walker' },
      { pos:4,  init:'R', name:'RickardB',  bg:'#2E6B4F', score:14, sub:'⛰️ Difficulty champion' },
      { pos:5,  init:'C', name:'ChloéW',    bg:'#6A4C93', score:12, sub:'🥈 Silver holder' },
    ],
    festival: [
      { pos:1, init:'M', name:'MiriamA',  bg:'#8B4513', score:8, sub:'🎄 8 Festival walks' },
      { pos:2, init:'T', name:'TheresaB', bg:'#C07C2E', score:7, sub:'🎄 7 Festival walks' },
      { pos:3, init:'J', name:'JoeK',     bg:'#555',    score:4, sub:'🎄 4 Festival walks' },
    ],
    difficulty: [
      { pos:1, init:'R', name:'RickardB', bg:'#2E6B4F', score:9, sub:'⛰️ 9 Grade 7+ walks' },
      { pos:2, init:'T', name:'TheresaB', bg:'#C07C2E', score:7, sub:'⛰️ 7 Grade 7+ walks' },
      { pos:3, init:'J', name:'JoeK',     bg:'#555',    score:5, sub:'⛰️ 5 Grade 7+ walks' },
    ],
    halloffame: [
      { pos:1, init:'T', name:'Theresa B.',  bg:'#C07C2E', score:'Jan 5, 2026',  sub:'First Gold achiever on-island' },
      { pos:2, init:'K', name:'Kevin P.',    bg:'#2D6A4F', score:'Jan 19, 2026', sub:'Completed during Festival' },
      { pos:3, init:'A', name:'Abigail M.',  bg:'#6A4C93', score:'Feb 2, 2026',  sub:'Fastest completion (38 days)' },
    ],
    local: [
      { pos:1, init:'I', name:'Islanders',   bg:'#1B3D2F', score:247, sub:'St Helena residents total' },
      { pos:2, init:'V', name:'Visitors',    bg:'#1A4A6B', score:183, sub:'Tourist completions' },
    ],
    groups: [
      { pos:1, init:'P', name:'Prince Andrew School', bg:'#2E6B4F', score:47, sub:'🏫 Year 10 & 11' },
      { pos:2, init:'C', name:'SH Nature Walk Club',  bg:'#8B4513', score:34, sub:'👥 Community group' },
    ],
  };
  return samples[type] || samples.alltime;
}

function renderLeaderboard(container, entries) {
  container.innerHTML = '';
  entries.forEach((e, i) => {
    const row = document.createElement('div');
    row.className = 'lb-row fade-up';
    row.style.animationDelay = `${i * 0.06}s`;
    row.innerHTML = `
      <div class="lb-pos ${i < 3 ? 'top' : ''}">${e.pos}</div>
      <div class="lb-av" style="background:${e.bg}">${e.init}</div>
      <div class="lb-user">
        <div class="lb-uname">${e.name}</div>
        <div class="lb-ubadge">${e.sub}</div>
      </div>
      <div class="lb-score">${e.score}<span>completions</span></div>
    `;
    container.appendChild(row);
  });
}

// ─── AUTH ─────────────────────────────────────────────────────────────────────
// _authStep managed by inline handler
// _authEmail set via window._authEmail

async function handleAuthEmail() {
  const input = document.getElementById('auth-email-input');
  const email = input?.value?.trim();
  if (!email || !email.includes('@')) {
    SaintStampQR.showToast('Please enter a valid email address', 'error');
    return;
  }
  _authEmail = email;
  window._authEmailGlobal = email; // for inline handler access

  const btn = document.getElementById('auth-submit-btn');
  if (btn) { btn.textContent = 'Sending...'; btn.disabled = true; }

  const res = await SaintStampAuth.signInWithOTP(email);

  if (btn) { btn.disabled = false; }

  if (res.error) {
    SaintStampQR.showToast(res.error, 'error');
    if (btn) btn.textContent = 'Send Sign-In Code';
    return;
  }

  // Show OTP input
  _inlineAuthStep = 'otp'; window._authStep = 'otp';
  window._authEmail = email; // make available to inline handler
  const emailStep = document.getElementById('auth-step-email');
  const otpStep   = document.getElementById('auth-step-otp');
  if (emailStep) emailStep.style.display = 'none';
  if (otpStep)   otpStep.style.display   = '';
  setText('auth-otp-email', email);
  document.getElementById('auth-otp-input')?.focus();
}

async function handleAuthOTP() {
  const input = document.getElementById('auth-otp-input');
  const token = input?.value?.trim().replace(/\s/g, '');
  if (!token || token.length < 4) {
    SaintStampQR.showToast('Please enter the 6-digit code from your email', 'error');
    return;
  }

  const btn = document.getElementById('auth-submit-btn');
  if (btn) { btn.textContent = 'Verifying...'; btn.disabled = true; }

  const res = await SaintStampAuth.verifyOTP(_authEmail, token);

  if (btn) btn.disabled = false;

  if (res.error) {
    SaintStampQR.showToast(res.error, 'error');
    if (btn) btn.textContent = 'Verify Code';
    return;
  }

  State.user = res.user;
  await SaintStampDB.setSetting('onboardDone', null);
  showScreen('onboarding');
}

async function handleAuthSubmit() {
  if ((window._authStep || _inlineAuthStep || 'email') === 'email') await handleAuthEmail();
  else await handleAuthOTP();
}

async function handleGuestMode() {
  const btn = document.getElementById('guest-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }

  // Set screen state to 'home' IMMEDIATELY — this is the key guard that stops
  // boot() from calling showScreen('auth') if initAuth() finishes mid-tap.
  // boot() checks State.currentScreen !== 'auth' before every navigation.
  State.currentScreen = 'home';

  try {
    State.user = SaintStampAuth.continueAsGuest();
    try { await SaintStampDB.setSetting('onboardDone', 'true'); } catch(e) { console.warn('[Guest] DB:', e); }
    try { await SaintStampDB.setSetting('guestMode', 'true'); }   catch(e) { console.warn('[Guest] DB:', e); }
    await enterApp(); // calls showScreen('home') which confirms the state
  } catch(e) {
    console.error('[Guest] failed:', e);
    showScreen('home');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Continue as Guest'; }
  }
}

// ─── ONBOARDING ───────────────────────────────────────────────────────────────
const ONBOARD_SLIDES = [
  { icon: '🗺️', title: 'All 25 Walks', body: "St Helena's 25 Post Box Walks are now in your pocket. Browse every trail, check effort ratings, read safety notes and plan your route — fully offline." },
  { icon: '📷', title: 'Scan at the Post Box', body: 'When you reach the end of any walk, scan the permanent QR plaque at the post box. Your digital stamp is awarded instantly, even without signal.' },
  { icon: '📖', title: 'Build Your Passport', body: 'Collect stamps toward Bronze (5), Silver (12) and Gold (all 24 active walks) certification. Your progress syncs across devices and is yours forever.' },
  { icon: '🏆', title: 'Lead the Island', body: 'Compete on six leaderboards. Chase the Gold Hall of Fame. Challenge schools and groups during the Festival of Walking.' },
];

function renderOnboardSlide(idx) {
  const slide = ONBOARD_SLIDES[idx];
  setText('ob-icon',  slide.icon);
  setText('ob-title', slide.title);
  setText('ob-body',  slide.body);

  // Dots
  document.querySelectorAll('.onboard-dot').forEach((d, i) => d.classList.toggle('active', i === idx));
}

async function nextOnboardSlide() {
  if (State.onboardSlide < ONBOARD_SLIDES.length - 1) {
    State.onboardSlide++;
    renderOnboardSlide(State.onboardSlide);
    const btn = document.getElementById('ob-btn');
    if (btn) btn.textContent = State.onboardSlide === ONBOARD_SLIDES.length - 1 ? "Let's Go 🎉" : 'Next';
  } else {
    await SaintStampDB.setSetting('onboardDone', 'true');
    await enterApp();
  }
}

// ─── PROFILE ─────────────────────────────────────────────────────────────────
async function loadProfile() {
  const user   = SaintStampAuth.getCurrentUser();
  const count  = State.stamps.length;
  const dist   = State.stamps.reduce((sum, s) => {
    const w = WALKS.find(w => w.id === s.walkId);
    return sum + (w ? parseFloat(w.dist) || 0 : 0);
  }, 0);

  if (user && !user.isGuest) {
    const name = user.email?.split('@')[0] || 'Explorer';
    setText('profile-name', name.charAt(0).toUpperCase() + name.slice(1));
    setText('profile-email', user.email || '');
  } else {
    setText('profile-name', 'Guest Explorer');
    setText('profile-email', 'Not signed in');
  }

  setText('pstat-stamps', String(count));
  setText('pstat-km',     dist.toFixed(1));
  setText('pstat-certs',  [State.certifications.bronze ? '🥉' : '', State.certifications.silver ? '🥈' : '', State.certifications.gold ? '🏆' : ''].filter(Boolean).join(' ') || '—');

  const queueCount = await SaintStampDB.getQueueCount();
  setText('pstat-pending', String(queueCount));
  setText('pstat-pending-lbl', queueCount === 1 ? 'Pending Sync' : 'Pending Syncs');
}

// ─── INSTALL PROMPT ───────────────────────────────────────────────────────────
function showInstallPrompt() {
  const el = document.getElementById('install-prompt');
  if (!el || !State.installPrompt) return;
  try {
    const snoozedUntil = parseInt(localStorage.getItem('installSnoozedUntil') || '0', 10);
    if (Date.now() < snoozedUntil) return;
  } catch(e) { /* localStorage blocked (private mode) — show anyway */ }
  el.classList.add('show');
}

// IMPORTANT: installApp must NOT be async — Android Chrome requires
// prompt.prompt() to be called synchronously inside a user-gesture handler.
// Making the function async (or awaiting anything before .prompt()) destroys
// the gesture context and the OS install dialog never appears.
function installApp() {
  const el = document.getElementById('install-prompt');
  // Always hide the banner first — regardless of prompt availability
  if (el) el.classList.remove('show');

  if (!State.installPrompt) {
    // prompt event wasn't captured (browser already installed / not eligible)
    // Silently dismiss — nothing to do
    return;
  }

  const deferred = State.installPrompt;
  State.installPrompt = null;

  // Call synchronously — must happen in the same task as the user gesture
  deferred.prompt();

  // userChoice is a Promise — handle outcome asynchronously after dialog closes
  deferred.userChoice.then(({ outcome }) => {
    if (outcome === 'accepted') {
      try { localStorage.removeItem('installSnoozedUntil'); } catch(e) {}
      try { SaintStampQR.showToast('Saint Stamp installed — enjoy offline walks! 🎉', 'success'); } catch(e) {}
    } else {
      try { localStorage.setItem('installSnoozedUntil', String(Date.now() + 7 * 24 * 60 * 60 * 1000)); } catch(e) {}
    }
  }).catch(err => console.warn('[Install] userChoice error:', err));
}

function dismissInstall() {
  const el = document.getElementById('install-prompt');
  if (el) el.classList.remove('show');
  try { localStorage.setItem('installSnoozedUntil', String(Date.now() + 7 * 24 * 60 * 60 * 1000)); } catch(e) {}
}

// ─── iOS INSTALL GUIDE ────────────────────────────────────────────────────────
// Safari on iOS doesn't support beforeinstallprompt.
// Instead we show a simple step-by-step modal explaining how to
// use Share → Add to Home Screen.
function showIOSGuide() {
  const el = document.getElementById('ios-install-guide');
  if (el) el.classList.add('show');
}

function dismissIOSGuide() {
  const el = document.getElementById('ios-install-guide');
  if (el) el.classList.remove('show');
  try { localStorage.setItem('iosSnoozedUntil', String(Date.now() + 7 * 24 * 60 * 60 * 1000)); } catch(e) {}
}

// ─── HELPERS ─────────────────────────────────────────────────────────────────
function setText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function setStyle(id, prop, value) {
  const el = document.getElementById(id);
  if (el) el.style[prop] = value;
}

// ─── BOOT ─────────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  // Onboarding
  renderOnboardSlide(0);
  document.getElementById('ob-btn')?.addEventListener('click', nextOnboardSlide);

  // Auth
  document.getElementById('auth-submit-btn')?.addEventListener('click', handleAuthSubmit);
  document.getElementById('auth-email-input')?.addEventListener('keypress', e => { if (e.key === 'Enter') handleAuthSubmit(); });
  document.getElementById('auth-otp-input')?.addEventListener('keypress', e => { if (e.key === 'Enter') handleAuthSubmit(); });
  document.getElementById('guest-btn')?.addEventListener('click', handleGuestMode);

  // Bottom nav
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const screen = btn.dataset.screen;
      if (screen === 'profile') loadProfile();
      if (screen === 'leaderboard') loadLeaderboard(State.lbType);
      showScreen(screen);
    });
  });

  // Leaderboard tabs
  document.querySelectorAll('.lb-tab').forEach(tab => {
    tab.addEventListener('click', () => loadLeaderboard(tab.dataset.lb));
  });

  // Filters
  document.querySelectorAll('.filter-chip').forEach(chip => {
    chip.addEventListener('click', () => setFilter(chip, chip.dataset.filter));
  });

  // Install prompt
  document.getElementById('install-btn')?.addEventListener('click', installApp);
  document.getElementById('install-dismiss')?.addEventListener('click', dismissInstall);

  // Back buttons
  document.querySelectorAll('.back-btn').forEach(btn => btn.addEventListener('click', goBack));

  // Boot
  boot();
});
