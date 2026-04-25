/**
 * SAINT STAMP — Leaderboard Module
 * Reads from Supabase when online, cached view when offline
 * Privacy: opt-in, pseudonymous display names
 */




const BOARD_TYPES = [
  { id: 'alltime',    label: 'All-Time',       icon: '🏝️', desc: 'Total walk completions, all time' },
  { id: 'festival',   label: 'Festival',       icon: '🎄', desc: 'Completions during Festival of Walking season' },
  { id: 'difficulty', label: 'Difficulty',     icon: '⛰️', desc: 'Grade 6+ walk completions' },
  { id: 'halloffame', label: 'Hall of Fame',   icon: '🏆', desc: 'Gold certificate achievers in order' },
  { id: 'local',      label: 'Local vs Visitor',icon: '🤝', desc: 'Aggregate group totals only — no individual data' },
  { id: 'groups',     label: 'Groups',         icon: '🏫', desc: 'School and community group challenge' },
];

async function fetchLeaderboard(type = 'alltime') {
  if (!navigator.onLine) {
    const cached = await SaintStampDB.getSetting(`lb_${type}`);
    return cached ? JSON.parse(cached) : { offline: true, entries: [] };
  }

  try {
    const res = await fetch(`${window.SUPABASE_URL}/rest/v1/rpc/get_leaderboard?board=${type}`, {
      headers: { 'apikey': window.SUPABASE_ANON, 'Content-Type': 'application/json' }
    });
    if (!res.ok) throw new Error('Leaderboard fetch failed');
    const data = await res.json();
    await SaintStampDB.setSetting(`lb_${type}`, JSON.stringify(data));
    return data;
  } catch {
    const cached = await SaintStampDB.getSetting(`lb_${type}`);
    return cached ? JSON.parse(cached) : { error: true, entries: [] };
  }
}

window.SaintStampLeaderboard = { BOARD_TYPES, fetchLeaderboard };
