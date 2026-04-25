# Saint Stamp PWA
**NexTech St. Helena Ltd — Production Build**
*Milestone M1.3 / M2.1 — Offline-First Service Worker*

---

## Quick Deploy to Netlify (5 minutes)

### Option A — Drag and Drop (fastest)
1. Go to **app.netlify.com** and sign in
2. Drag this entire `saint-stamp-pwa/` folder onto the Netlify deploy area
3. Done — your app is live at a `*.netlify.app` URL

### Option B — Git + Auto-Deploy (recommended)
1. Push this folder to a new GitHub repository
2. In Netlify: **Add new site → Import from Git → Select your repo**
3. Build settings: leave blank (no build command needed)
4. Publish directory: `.` (the root)
5. Click Deploy — Netlify auto-deploys on every Git push

---

## Before First Deploy — Required Setup

### 1. Create Supabase Project
1. Go to **app.supabase.com** → New Project
2. Note your **Project URL** and **anon/public API key** (Settings → API)
3. Open `js/config.js` and replace:
   ```js
   SUPABASE_URL:      'https://YOUR_PROJECT_ID.supabase.co',
   SUPABASE_ANON_KEY: 'YOUR_SUPABASE_ANON_KEY',
   ```

### 2. Run Database Setup SQL
In Supabase → SQL Editor, paste and run:
```sql
-- Profiles table
create table profiles (
  id uuid references auth.users primary key,
  display_name text,
  pass_type text default 'free',
  pass_expires timestamptz,
  leaderboard_opt_in boolean default false,
  created_at timestamptz default now()
);

-- Stamps table  
create table stamps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users,
  walk_id integer not null,
  scanned_at timestamptz default now(),
  qr_payload text,
  verified boolean default false,
  unique(user_id, walk_id)
);

-- Leaderboard table
create table leaderboard (
  user_id uuid references profiles primary key,
  display_name text,
  total_walks integer default 0,
  festival_walks integer default 0,
  hard_walks integer default 0,
  updated_at timestamptz default now()
);

-- Row-level security
alter table profiles enable row level security;
alter table stamps   enable row level security;
alter table leaderboard enable row level security;

create policy "own profile" on profiles for all using (auth.uid() = id);
create policy "own stamps"  on stamps   for all using (auth.uid() = user_id);
create policy "leaderboard public read" on leaderboard for select using (true);
create policy "leaderboard own write" on leaderboard for all using (auth.uid() = user_id);
```

### 3. Set Supabase Email Auth
1. Supabase → Authentication → Email Templates
2. Enable "Email OTP" (one-time password, 6-digit code)
3. Set redirect URL to your Netlify domain

### 4. Add PWA Icons
Replace `/icons/` placeholder files with real PNG icons.
Use realfavicongenerator.net — upload the NexTech logo and download all sizes.
Required: 72, 96, 128, 144, 152, 192, 384, 512 px PNGs.

### 5. Verify GPS Coordinates (Milestone M1.1)
The GPS coordinates in `js/walks-data.js` are approximate.
Before production launch, verify all 21 walk start points on-island
using a GPS receiver, cross-referenced against SNCG official track data.

---

## Project Structure

```
saint-stamp-pwa/
├── index.html          App shell — all screens, no build step needed
├── manifest.json       PWA manifest — home screen install, icons, shortcuts
├── sw.js               Service worker — offline-first, background sync
├── netlify.toml        Netlify headers, cache rules, SPA redirect
├── js/
│   ├── config.js       Supabase credentials + app constants
│   ├── db.js           IndexedDB — offline stamp queue + user cache
│   ├── auth.js         Supabase auth — OTP email + guest mode
│   ├── api.js          Supabase database — stamps, leaderboard, certs
│   ├── qr.js           Camera QR scanner + HMAC payload validation
│   ├── walks-data.js   All 21 official walk records (GPS, desc, POIs)
│   └── app.js          Main app — routing, rendering, online/offline events
├── css/
│   └── app.css         All styles — mobile-first, safe area aware
└── icons/              PWA icons — replace with real NexTech/Saint Stamp icons
```

---

## Offline Architecture

The service worker (`sw.js`) implements three caching strategies:

| Request Type | Strategy | Behaviour |
|---|---|---|
| App shell (HTML/CSS/JS) | Cache-First | Loads instantly, even with no signal |
| Walk images (Tourism CDN) | Stale-While-Revalidate | Shows cached image, refreshes background |
| Supabase API calls | Network-First | Live data when online, cached fallback offline |

**Offline stamp collection:**
1. Walker scans QR at post box with no signal
2. Stamp saved immediately to IndexedDB (`stamp_queue` store)
3. App shows stamp as "Pending sync" in passport view
4. Background Sync API queues a `stamp-sync` event
5. When signal returns, SW drains the queue to Supabase
6. All open app tabs receive a `STAMP_SYNCED` message and refresh

---

## Development Notes

- **Dev test:** The Scan screen has a "Test Scan (Dev Mode)" button that simulates a valid QR scan without needing a real post box plaque
- **QR format:** `SAINTSTAMP|{walk_id}|{iso_timestamp}|{hmac_signature}` — production QR generation should use a Supabase Edge Function to sign with HMAC-SHA256
- **No build step:** This is pure ES modules — deploy the folder directly. No npm install, no webpack, no Vite needed for deployment
- **Payments:** Stripe integration is marked as TODO in `js/app.js` (Milestone M2.7). Add Stripe.js to index.html and build the checkout flow when Stripe availability is confirmed (Action TT-01)

---

## Roadmap Alignment

| Milestone | Status | File |
|---|---|---|
| M1.1 Walk data collection | ✅ All 21 walks | `js/walks-data.js` |
| M1.3 PWA scaffold | ✅ Complete | All files |
| M2.1 Walk directory with offline | ✅ Service worker | `sw.js` + `js/app.js` |
| M2.2 User accounts (OTP) | ✅ Supabase Auth | `js/auth.js` |
| M2.3 QR scan + stamp engine | ✅ Offline queue | `js/qr.js` + `js/db.js` |
| M2.4 Digital passport UI | ✅ Stamp grid | `js/app.js` renderPassport() |
| M2.5 Certification engine | ✅ Logic built | `js/api.js` computeCertification() |
| M2.6 Leaderboard | ✅ 3 types | `js/api.js` + `js/app.js` |
| M2.7 Payment integration | ⏳ TODO | Requires Stripe validation (TT-01) |

---

*NexTech St. Helena Ltd · Ed Oyewo (Technology Director) · Bramwell (Commercial Director)*  
*Target Launch: Festival of Walking, December 2026*  
*CONFIDENTIAL — Director use only*
