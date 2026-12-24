// Minimal browser-compatible Supabase client built on the public Auth (GoTrue)
// and Data (PostgREST) REST APIs. No dependencies, so it works on GitHub Pages
// and offline-installed PWAs. Only the publishable key is ever used here.
//
// Saves use optimistic concurrency on trading_state.revision: an update only
// applies when the stored revision still equals the one this device loaded, so a
// stale device can never overwrite newer cloud data.

export class CloudError extends Error {
 constructor(kind, message, status) { super(message); this.name = 'CloudError'; this.kind = kind; this.status = status; }
}
// kind: config | input | auth | rate | offline | conflict | exists | permission | format | server

const TABLE = 'trading_state';
const FIELDS = 'payload,revision,updated_at';
const MARKETS = ['IN', 'US'];

export function checkState(s) {
 const ok = s && s.version === 1 && s.portfolios && MARKETS.every(m => {
  const p = s.portfolios[m];
  return p && p.market === m && Number.isFinite(p.cash) && Number.isFinite(p.initial) && Number.isFinite(p.risk) &&
   ['lots', 'exits', 'notes', 'stocks', 'watchlist', 'history'].every(k => Array.isArray(p[k])) && p.marks && typeof p.marks === 'object';
 });
 if (!ok) throw new CloudError('format', 'Unrecognized portfolio data format. Nothing was overwritten.');
 return s;
}

function isSecretKey(key) {
 if (/^sb_secret_/i.test(key)) return true;
 if (/^eyJ/.test(key)) { // legacy JWT keys: refuse the service_role one
  try { return JSON.parse(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).role === 'service_role'; } catch { return false; }
 }
 return false;
}

const message = d => typeof d === 'string' ? d : (d?.error_description || d?.msg || d?.message || (typeof d?.error === 'string' ? d.error : '') || '');

export function createCloud({ url, key, fetch: doFetch = (...a) => globalThis.fetch(...a), storage = globalThis.localStorage, storageKey = 'oj-tradelab-session', timeoutMs = 15000, clock = () => Date.now() } = {}) {
 if (!/^https?:\/\/\S+$/.test(url || '') || !key) throw new CloudError('config', 'Supabase URL or publishable key is missing in supabase-config.js.');
 if (isSecretKey(key)) throw new CloudError('config', 'supabase-config.js contains a secret (service role) key. Replace it with the publishable key and rotate the secret key in Supabase.');
 const base = url.replace(/\/+$/, '');

 const read = () => {
  try { const s = JSON.parse(storage.getItem(storageKey) || 'null'); return s?.access_token && s?.refresh_token && s?.user?.id ? s : null; }
  catch { return null; }
 };
 const write = s => s ? storage.setItem(storageKey, JSON.stringify(s)) : storage.removeItem(storageKey);

 async function call(path, { method = 'GET', body, token, headers = {} } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
   const res = await doFetch(base + path, {
    method, signal: ctl.signal, cache: 'no-store',
    headers: { apikey: key, ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
   });
   const text = await res.text();
   let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
   return { status: res.status, ok: res.ok, data };
  } catch (e) {
   throw new CloudError('offline', e?.name === 'AbortError' ? 'The cloud did not respond in time. Check your connection.' : 'Cannot reach the cloud. You may be offline.');
  } finally { clearTimeout(timer); }
 }

 function sessionFrom(d) {
  if (!d?.access_token || !d?.refresh_token || !d?.user?.id) throw new CloudError('server', 'Unexpected sign-in response from Supabase.');
  const meta = d.user.user_metadata || {}, avatar = meta.avatar_url || meta.picture || '';
  return {
   access_token: d.access_token, refresh_token: d.refresh_token,
   expires_at: Number(d.expires_at) || Math.floor(clock() / 1000) + (Number(d.expires_in) || 3600),
   user: { id: d.user.id, email: d.user.email || meta.email || '', name: String(meta.full_name || meta.name || ''), avatar: /^https:\/\/\S+$/.test(avatar) ? avatar : '', provider: d.user.app_metadata?.provider || 'email' }
  };
 }
 const pkceKey = storageKey + '-pkce';
 const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
 function oauthError(text) {
  if (/signup|sign.?up/i.test(text)) return new CloudError('auth', 'This Google account is not registered for OJ TradeLab, and new sign-ups are disabled in Supabase. See README > Google sign-in.');
  if (/access_denied|cancel|denied/i.test(text)) return new CloudError('auth', 'Google sign-in was cancelled.');
  return new CloudError('auth', 'Google sign-in failed: ' + text.replace(/^[a-z_]+: /, ''));
 }

 function authError(r) {
  const m = message(r.data), code = r.data?.error_code || r.data?.error || '';
  if (r.status === 429) return new CloudError('rate', 'Too many attempts. Wait a minute, then try again.', 429);
  if (code === 'email_not_confirmed' || /not confirmed/i.test(m)) return new CloudError('auth', 'This email address is not confirmed. In Supabase open Authentication > Users and confirm the user (or recreate it with Auto Confirm).', r.status);
  if (r.status === 400 || r.status === 401) return new CloudError('auth', 'Incorrect email or password.', r.status);
  return new CloudError('server', 'Sign-in failed (' + r.status + (m ? ': ' + m : '') + ').', r.status);
 }

 let refreshing = null;
 function refresh(s) {
  refreshing ??= (async () => {
   const r = await call('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token } });
   if (r.ok) { const next = sessionFrom(r.data); write(next); return next; }
   const latest = read();
   if (latest && latest.refresh_token !== s.refresh_token) return latest; // another tab refreshed first
   if (r.status >= 500 || r.status === 429) throw new CloudError('server', 'Supabase sign-in service is unavailable (' + r.status + '). Try again shortly.', r.status);
   write(null);
   throw new CloudError('auth', 'Your session has expired. Please sign in again.', r.status);
  })().finally(() => { refreshing = null; });
  return refreshing;
 }

 async function session(force = false) {
  const s = read();
  if (!s) throw new CloudError('auth', 'Please sign in.');
  return force || s.expires_at * 1000 - clock() < 60000 ? refresh(s) : s;
 }

 function restError(r) {
  if (r.data?.code === '42501' || r.status === 403) return new CloudError('permission', 'Database permission denied. Check the trading_state Row Level Security policies and grants (see README).', r.status);
  const m = message(r.data);
  return new CloudError('server', 'Cloud database error (' + r.status + (m ? ': ' + m : '') + ').', r.status);
 }

 async function rest(path, opts = {}) {
  let s = await session();
  let r = await call(path, { ...opts, token: s.access_token });
  if (r.status === 401 && r.data?.code !== '42501') { // expired/revoked access token: refresh once
   s = await session(true);
   r = await call(path, { ...opts, token: s.access_token });
   if (r.status === 401 && r.data?.code !== '42501') { write(null); throw new CloudError('auth', 'Your session has expired. Please sign in again.', 401); }
  }
  if (!r.ok) throw restError(r);
  return { data: r.data, user: s.user };
 }

 const toRow = r => ({ payload: checkState(r.payload), revision: r.revision ?? null, updatedAt: r.updated_at || null });
 const uidFilter = id => 'user_id=eq.' + encodeURIComponent(id);

 const api = {
  user: () => read()?.user || null,

  // A valid (refreshed if needed) access token, e.g. for the live-quotes function.
  async accessToken() { return (await session()).access_token; },

  async signIn(email, password) {
   email = String(email || '').trim();
   if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CloudError('input', 'Enter a valid email address.');
   if (!password) throw new CloudError('input', 'Enter your password.');
   const r = await call('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } });
   if (!r.ok) throw authError(r);
   const s = sessionFrom(r.data); write(s); return s.user;
  },

  // OAuth (e.g. Google) with PKCE: returns the Supabase authorize URL to navigate to.
  // The code verifier stays in this browser; tokens never appear in the URL.
  async oauthUrl(provider, redirectTo) {
   if (!/^https?:\/\/\S+$/.test(redirectTo || '')) throw new CloudError('input', 'Invalid sign-in return address.');
   const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
   const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
   storage.setItem(pkceKey, JSON.stringify({ verifier, at: clock() }));
   return base + '/auth/v1/authorize?' + new URLSearchParams({ provider, redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: 's256' });
  },

  // Finishes an OAuth redirect. Returns null if `href` is not an OAuth callback.
  async completeOAuth(href) {
   const u = new URL(href), hash = new URLSearchParams(u.hash.slice(1));
   const get = k => u.searchParams.get(k) || hash.get(k) || '';
   const err = [get('error'), get('error_code'), get('error_description')].filter(Boolean).join(': ');
   const code = u.searchParams.get('code');
   if (!err && !code) return null;
   let pkce = null; try { pkce = JSON.parse(storage.getItem(pkceKey) || 'null'); } catch { /* ignore */ }
   storage.removeItem(pkceKey);
   if (err) throw oauthError(err);
   if (!pkce?.verifier || clock() - pkce.at > 15 * 60000) throw new CloudError('auth', 'Google sign-in could not be completed in this window. Tap "Continue with Google" again from the app.');
   const r = await call('/auth/v1/token?grant_type=pkce', { method: 'POST', body: { auth_code: code, code_verifier: pkce.verifier } });
   if (!r.ok) { const m = message(r.data); throw new CloudError('auth', 'Google sign-in failed' + (m ? ': ' + m : '') + '. Please try again.', r.status); }
   const s = sessionFrom(r.data); write(s); return s.user;
  },

  // Server allow-list (supabase/migrations/*_allowlist.sql): true / false, or null when it is not installed.
  async allowed() {
   try { const { data } = await rest('/rest/v1/rpc/is_allowed', { method: 'POST', body: {} }); return data === true; }
   catch (e) { if (e.status === 404) return null; throw e; }
  },

  // Local sign-out always succeeds; the server-side revoke is best effort (e.g. offline).
  async signOut() {
   const s = read(); write(null);
   if (s) { try { await call('/auth/v1/logout?scope=local', { method: 'POST', token: s.access_token }); } catch { /* offline: token expires on its own */ } }
  },

  // The signed-in user's row, or null when no cloud portfolio exists yet.
  async load() {
   const s = await session();
   const { data } = await rest('/rest/v1/' + TABLE + '?select=' + FIELDS + '&' + uidFilter(s.user.id));
   if (!Array.isArray(data)) throw new CloudError('server', 'Unexpected database response.');
   return data.length ? toRow(data[0]) : null;
  },

  // Insert only. An existing cloud portfolio is never overwritten (primary key conflict -> 'exists').
  async create(payload) {
   checkState(payload);
   const s = await session();
   try {
    const { data } = await rest('/rest/v1/' + TABLE + '?select=' + FIELDS, { method: 'POST', headers: { Prefer: 'return=representation' }, body: { user_id: s.user.id, payload, revision: 1, updated_at: new Date(clock()).toISOString() } });
    if (!Array.isArray(data) || !data.length) throw new CloudError('server', 'Unexpected database response.');
    return toRow(data[0]);
   } catch (e) {
    if (e.status === 409) throw new CloudError('exists', 'A cloud portfolio already exists for this account, so it was not overwritten.', 409);
    throw e;
   }
  },

  // Conditional update: applies only if the cloud revision still equals `revision`.
  async save(payload, revision) {
   checkState(payload);
   const s = await session();
   const current = revision == null ? 'is.null' : 'eq.' + Number(revision);
   const { data } = await rest('/rest/v1/' + TABLE + '?' + uidFilter(s.user.id) + '&revision=' + current + '&select=' + FIELDS, { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: { payload, revision: (Number(revision) || 0) + 1, updated_at: new Date(clock()).toISOString() } });
   if (!Array.isArray(data) || !data.length) throw new CloudError('conflict', 'This portfolio was changed on another device or tab. Nothing was saved.', 409);
   return toRow(data[0]);
  },

  // Read-only security self-test with the current session. The only write attempt
  // targets revision -1, which no row can have, so no record is ever changed.
  async securityCheck() {
   const results = [], add = (name, pass, detail = '') => results.push({ name, pass, detail });
   const s = await session();
   add('Signed in', true, (s.user.provider === 'google' ? 'Google' : 'Email') + ' · UID ' + s.user.id);
   const allowed = await api.allowed();
   add('Server allow-list (is_allowed RPC) grants this account', allowed === true, allowed === null ? 'is_allowed() not found: allow-list not installed' : allowed ? 'true' : 'false: database will refuse this account');
   let row = null;
   try { row = await api.load(); add('Load own trading_state row', true, row ? 'revision ' + row.revision : 'no row yet'); }
   catch (e) { add('Load own trading_state row', false, e.message); }
   try {
    const { data } = await rest('/rest/v1/' + TABLE + '?select=user_id');
    const others = (data || []).filter(r => r.user_id !== s.user.id).length;
    add('RLS hides other users\' rows', others === 0, (data || []).length + ' visible row(s), ' + others + ' belonging to others');
   } catch (e) { add('RLS hides other users\' rows', false, e.message); }
   try { const { data } = await rest('/rest/v1/allowed_users?select=user_id'); add('Allow-list table is hidden from the app', !(data || []).length, (data || []).length + ' row(s) readable'); }
   catch (e) { add('Allow-list table is hidden from the app', e.kind === 'permission' || e.status === 404, e.kind === 'permission' ? 'permission denied (expected)' : e.message); }
   if (row) {
    try { await api.save(row.payload, -1); add('Stale-revision write is rejected', false, 'a stale write was accepted'); }
    catch (e) { add('Stale-revision write is rejected', e.kind === 'conflict', e.kind === 'conflict' ? 'rejected, nothing changed' : e.message); }
    const after = await api.load();
    add('Portfolio unchanged by this check', after?.revision === row.revision, 'revision ' + row.revision + ' → ' + after?.revision);
   }
   return results;
  }
 };
 return api;
}
