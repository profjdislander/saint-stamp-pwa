/**
 * SAINT STAMP — App Configuration
 * NexTech St. Helena Ltd · v3.0.0
 *
 * ACTION REQUIRED: Replace SUPABASE_URL and SUPABASE_ANON_KEY
 * with your project values from https://app.supabase.com
 * Project → Settings → API
 */

export const CONFIG = {
  // ── Supabase ─────────────────────────────────────────────
  SUPABASE_URL:      'https://YOUR_PROJECT_ID.supabase.co',
  SUPABASE_ANON_KEY: 'YOUR_SUPABASE_ANON_KEY',

  // ── App ──────────────────────────────────────────────────
  APP_NAME:     'Saint Stamp',
  APP_VERSION:  '3.0.0',

  // ── Walk counts ──────────────────────────────────────────
  // Keep in sync with TOTAL_WALKS / ACTIVE_WALKS in walks.js
  TOTAL_WALKS:  25,   // All walks including closed
  ACTIVE_WALKS: 24,   // Open walks (Diana's Peak currently closed)

  // ── QR Scheme ────────────────────────────────────────────
  // Permanent static HMAC-SHA256 — no timestamp, no nonce.
  // URL format: https://app.saintstamp.sh/v?w=01&s=SIG&lat=LAT&lon=LON
  // GPS proximity enforced app-side; HMAC verified client-side for MVP,
  // move verification to Supabase Edge Function for production.
  QR_GPS_RADIUS_M: 50,   // metres — phone must be within this of post box

  // ── Certification thresholds ─────────────────────────────
  CERT: {
    BRONZE: { walks: 5,  minEffort: 0, label: 'Bronze' },
    SILVER: { walks: 12, minEffort: 6, minCount: 2, label: 'Silver' },
    GOLD:   { walks: 24, minEffort: 8, minCount: 2, label: 'Gold'   },
  },

  // ── Festival of Walking season ───────────────────────────
  FESTIVAL_MONTHS: [12, 1, 2], // December, January, February

  // ── Anti-fraud: max distinct scans per hour ───────────────
  FRAUD_THRESHOLD_SCANS: 24,
  FRAUD_THRESHOLD_MS:    3_600_000,

  // ── Offline sync ─────────────────────────────────────────
  SYNC_TAG:          'sync-offline-stamps',
  OFFLINE_DB_NAME:   'SaintStampDB',
  OFFLINE_DB_VERSION: 1,

  // ── External contacts ────────────────────────────────────
  TOURISM_URL:   'https://sthelenatourism.com',
  TOURISM_PHONE: '+290 22158',
  TOURISM_EMAIL: 'visit@sainthelena.gov.sh',
};
