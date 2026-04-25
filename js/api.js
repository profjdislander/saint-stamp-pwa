/**
 * SAINT STAMP — Supabase API Layer
 * NexTech St. Helena Ltd
 *
 * All database operations. Falls back to IndexedDB when offline.
 *
 * Required Supabase tables (run SQL in Supabase SQL editor):
 *
 *   create table profiles (
 *     id uuid references auth.users primary key,
 *     display_name text,
 *     pass_type text default 'free',
 *     pass_expires timestamptz,
 *     leaderboard_opt_in boolean default false,
 *     created_at timestamptz default now()
 *   );
 *
 *   create table stamps (
 *     id uuid primary key default gen_random_uuid(),
 *     user_id uuid references auth.users,
 *     walk_id integer not null,
 *     scanned_at timestamptz default now(),
 *     qr_payload text,
 *     verified boolean default false,
 *     unique(user_id, walk_id)
 *   );
 *
 *   create table leaderboard (
 *     user_id uuid references profiles primary key,
 *     display_name text,
 *     total_walks integer default 0,
 *     festival_walks integer default 0,
 *     hard_walks integer default 0,
 *     updated_at timestamptz default now()
 *   );
 *
 *   -- Row-level security: users can only see/edit their own data
 *   alter table profiles enable row level security;
 *   alter table stamps   enable row level security;
 *   create policy "own profile" on profiles for all using (auth.uid() = id);
 *   create policy "own stamps"  on stamps   for all using (auth.uid() = user_id);
 *   create policy "leaderboard public" on leaderboard for select using (true);
 */

import { sb }           from './auth.js';
import { getAccessToken } from './auth.js';
import { queueStamp, saveCompletion, getLocalCompletions, removeQueuedStamp, getQueuedStamps } from './db.js';
import { CONFIG }       from './config.js';

// ─── PROFILE ────────────────────────────────────────────────

export async function getProfile(userId) {
  const { data, error } = await sb.from('profiles').select('*').eq('id', userId).single();
  if (error) console.warn('[API] getProfile error:', error.message);
  return data;
}

export async function upsertProfile(userId, updates) {
  const { data, error } = await sb.from('profiles').upsert({ id: userId, ...updates }).select().single();
  if (error) throw new Error(error.message);
  return data;
}

// ─── STAMPS ─────────────────────────────────────────────────

/**
 * Load all stamps for the current user.
 * Falls back to IndexedDB completions when offline.
 */
export async function getUserStamps(userId) {
  try {
    const { data, error } = await sb.from('stamps')
      .select('walk_id, scanned_at, verified')
      .eq('user_id', userId)
      .order('scanned_at', { ascending: true });

    if (error) throw error;

    // Merge with any locally queued stamps not yet synced
    const queued  = await getQueuedStamps();
    const qWalkIds = queued.map(q => q.walk_id);

    // Combine server stamps with unsynced local ones
    const all = [...(data || [])];
    for (const q of queued) {
      if (!all.find(s => s.walk_id === q.walk_id)) {
        all.push({ walk_id: q.walk_id, scanned_at: q.scanned_at, verified: false, pending: true });
      }
    }
    return all;
  } catch {
    // Offline — use local cache
    console.warn('[API] Offline — loading stamps from IndexedDB');
    const local  = await getLocalCompletions();
    const queued = await getQueuedStamps();
    const merged = [...local];
    for (const q of queued) {
      if (!merged.find(s => s.walk_id === q.walk_id)) {
        merged.push({ walk_id: q.walk_id, scanned_at: q.scanned_at, verified: false, pending: true });
      }
    }
    return merged;
  }
}

/**
 * Submit a stamp — online or offline.
 * If offline, queues to IndexedDB and registers background sync.
 */
export async function submitStamp({ userId, walk_id, qr_payload }) {
  // Optimistic local save immediately
  await saveCompletion({ walk_id, scanned_at: new Date().toISOString() });

  if (!navigator.onLine) {
    const token = await getAccessToken();
    await queueStamp({ walk_id, qr_payload, token });
    // Register background sync if supported
    if ('serviceWorker' in navigator && 'sync' in window.ServiceWorkerRegistration.prototype) {
      const reg = await navigator.serviceWorker.ready;
      await reg.sync.register(CONFIG.SYNC_TAG);
      console.log('[API] Stamp queued, background sync registered');
    }
    return { offline: true, walk_id };
  }

  // Online — submit directly
  const { data, error } = await sb.from('stamps').upsert({
    user_id:    userId,
    walk_id,
    qr_payload,
    scanned_at: new Date().toISOString(),
    verified:   true,
  }).select().single();

  if (error) throw new Error(error.message);
  await updateLeaderboard(userId);
  return { offline: false, stamp: data };
}

/**
 * Drain the offline queue when the app comes back online.
 * Called from the app's 'online' event listener.
 */
export async function syncOfflineQueue(userId) {
  const queue = await getQueuedStamps();
  if (queue.length === 0) return 0;

  console.log('[API] Syncing', queue.length, 'offline stamps');
  let synced = 0;
  for (const item of queue) {
    try {
      await sb.from('stamps').upsert({
        user_id:    userId,
        walk_id:    item.walk_id,
        qr_payload: item.qr_payload,
        scanned_at: item.scanned_at,
        verified:   true,
      });
      await removeQueuedStamp(item.id);
      synced++;
    } catch (err) {
      console.warn('[API] Sync failed for walk', item.walk_id, err);
    }
  }
  if (synced > 0) await updateLeaderboard(userId);
  return synced;
}

// ─── LEADERBOARD ────────────────────────────────────────────

export async function getLeaderboard(type = 'alltime', limit = 50) {
  let query;
  if (type === 'alltime') {
    query = sb.from('leaderboard').select('*').order('total_walks', { ascending: false }).limit(limit);
  } else if (type === 'festival') {
    query = sb.from('leaderboard').select('*').order('festival_walks', { ascending: false }).limit(limit);
  } else if (type === 'difficulty') {
    query = sb.from('leaderboard').select('*').order('hard_walks', { ascending: false }).limit(limit);
  } else {
    query = sb.from('leaderboard').select('*').order('total_walks', { ascending: false }).limit(limit);
  }
  const { data, error } = await query;
  if (error) { console.warn('[API] getLeaderboard error:', error.message); return []; }
  return data || [];
}

async function updateLeaderboard(userId) {
  const stamps = await sb.from('stamps').select('walk_id, scanned_at').eq('user_id', userId).eq('verified', true);
  if (stamps.error) return;

  const all    = stamps.data || [];
  const total  = all.length;

  const festivalMonths = CONFIG.FESTIVAL_MONTHS;
  const festival = all.filter(s => {
    const month = new Date(s.scanned_at).getMonth() + 1;
    return festivalMonths.includes(month);
  }).length;

  const HARD_WALKS = [1, 3, 4, 8, 9]; // walk IDs with effort >= 8
  const hard = all.filter(s => HARD_WALKS.includes(s.walk_id)).length;

  const profile = await getProfile(userId);
  if (!profile?.leaderboard_opt_in) return; // respect privacy preference

  await sb.from('leaderboard').upsert({
    user_id:      userId,
    display_name: profile.display_name || 'Anonymous',
    total_walks:  total,
    festival_walks: festival,
    hard_walks:   hard,
    updated_at:   new Date().toISOString(),
  });
}

// ─── CERTIFICATION ──────────────────────────────────────────

export function computeCertification(stamps) {
  const earnedIds  = stamps.map(s => s.walk_id);
  const total      = earnedIds.length;

  const HIGH_EFFORT = [1, 3, 4, 8, 9, 15, 18]; // walks with effort >= 6
  const HARD_WALKS  = [1, 3, 4, 8, 9];          // effort >= 8
  const hardCount   = earnedIds.filter(id => HARD_WALKS.includes(id)).length;
  const highCount   = earnedIds.filter(id => HIGH_EFFORT.includes(id)).length;

  return {
    bronze: total >= CONFIG.CERT.BRONZE.walks,
    silver: total >= CONFIG.CERT.SILVER.walks && hardCount >= 2,
    gold:   total >= CONFIG.CERT.GOLD.walks   && hardCount >= 2 && highCount >= 3,
    counts: { total, hard: hardCount, high: highCount },
  };
}
