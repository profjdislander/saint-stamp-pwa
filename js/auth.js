/**
 * SAINT STAMP — Authentication Module (Final)
 * NexTech St. Helena Ltd
 */

let _supabase     = null;
let _session      = null;
let _user         = null;
let _pendingEmail = '';

function getClient() {
  if (_supabase) return _supabase;
  const url  = window.SUPABASE_URL;
  const anon = window.SUPABASE_ANON;
  if (!url || !anon) { console.error('[Auth] Missing Supabase config'); return null; }
  _supabase = window.supabase.createClient(url, anon, {
    auth: { autoRefreshToken: true, persistSession: true, detectSessionInUrl: false }
  });
  return _supabase;
}

async function initAuth() {
  const client = getClient();
  if (!client) return null;
  try {
    const { data: { session } } = await client.auth.getSession();
    if (session) {
      _session = session;
      _user    = session.user;
      console.log('[Auth] Session restored:', _user.email);
      return _user;
    }
  } catch(e) { console.error('[Auth] getSession error:', e); }
  const isGuest = await SaintStampDB.getSetting('guestMode');
  if (isGuest === 'true') {
    _user = { id: 'guest', email: null, isGuest: true };
    return _user;
  }
  return null;
}

async function signInWithOTP(email) {
  if (!navigator.onLine) return { error: 'You appear to be offline.' };
  const client = getClient();
  if (!client) return { error: 'App configuration error. Please refresh.' };
  _pendingEmail = email.trim().toLowerCase();
  const { error } = await client.auth.signInWithOtp({
    email: _pendingEmail,
    options: { shouldCreateUser: true }
  });
  if (error) { console.error('[Auth] Send error:', error); return { error: error.message }; }
  console.log('[Auth] Code sent to:', _pendingEmail);
  return { success: true };
}

async function verifyOTP(email, token) {
  const client = getClient();
  if (!client) return { error: 'App configuration error. Please refresh.' };
  const verifyEmail = (_pendingEmail || email).trim().toLowerCase();
  const cleanToken  = token.toString().trim().replace(/\D/g, '');
  console.log('[Auth] Verifying:', verifyEmail, 'token:', cleanToken);
  try {
    const { data, error } = await client.auth.verifyOtp({
      email: verifyEmail,
      token: cleanToken,
      type:  'email',
    });
    if (error) {
      console.error('[Auth] Verify error:', error.message, error.status);
      if (error.message?.includes('expired')) return { error: 'Code expired — request a new one.' };
      return { error: error.message || 'Verification failed.' };
    }
    if (!data?.session) { console.error('[Auth] No session:', data); return { error: 'No session returned. Please try again.' }; }
    _session = data.session;
    _user    = data.user;
    _pendingEmail = '';
    await SaintStampDB.saveUserProfile({ email: _user.email, userId: _user.id });
    console.log('[Auth] Signed in:', _user.email);
    return { success: true, user: _user };
  } catch(e) {
    console.error('[Auth] Exception:', e);
    return { error: 'Unexpected error: ' + e.message };
  }
}

async function signOut() {
  const client = getClient();
  if (client) await client.auth.signOut();
  _session = null; _user = null; _pendingEmail = '';
  await SaintStampDB.setSetting('guestMode', null);
  window.location.reload();
}

function continueAsGuest() {
  _user = { id: 'guest', email: null, isGuest: true };
  SaintStampDB.setSetting('guestMode', 'true');
  return _user;
}

function getCurrentUser()  { return _user; }
function getAccessToken()  { return _session?.access_token || null; }
function isAuthenticated() { return !!(_user && !_user.isGuest); }
function isGuest()         { return !!(_user?.isGuest); }

window.SaintStampAuth = {
  initAuth, signInWithOTP, verifyOTP, signOut, continueAsGuest,
  getCurrentUser, getAccessToken, isAuthenticated, isGuest,
};
