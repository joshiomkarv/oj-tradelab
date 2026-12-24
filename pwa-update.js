// In-app updates. A new release installs its service worker in the background and then
// waits; the app shows "New version available" and switches only when the user taps
// Update now, so a reload never happens in the middle of an entry or a cloud save.
// Only the app-shell cache changes: localStorage (Supabase session), IndexedDB and the
// cloud portfolio are never touched by an update. Unsaved form entries are carried
// across the reload in sessionStorage (this tab only) and removed once restored.

const FORM_KEY = 'oj-tradelab-update-form';
const FORM_MAX_AGE_MS = 10 * 60 * 1000;

// "oj-tradelab-2.6.0-1a2b3c4d" -> { version: "2.6.0", build: "1a2b3c4d" }
export function versionOf(cache) {
  const m = /^oj-tradelab-(\d+\.\d+\.\d+)(?:-([0-9a-z]+))?$/.exec(cache || '');
  return m ? { version: m[1], build: m[2] || 'dev' } : null;
}

export function createUpdater({ sw = globalThis.navigator?.serviceWorker, onChange = () => {}, reload = () => location.reload(), checkEveryMs = 30 * 60 * 1000, minGapMs = 60 * 1000 } = {}) {
  const st = { status: sw ? 'idle' : 'unsupported', next: null, checkedAt: null, error: '' };
  let reg = null, applying = false, hadController = !!sw?.controller, lastCheck = 0;
  const set = patch => { Object.assign(st, patch); onChange({ ...st }); };

  function askVersion(worker) {
    return new Promise(resolve => {
      const ch = new MessageChannel();
      const done = v => { clearTimeout(timer); ch.port1.close(); resolve(v); };
      const timer = setTimeout(() => done(null), 2000);
      ch.port1.onmessage = e => done(versionOf(e.data));
      try { worker.postMessage({ type: 'VERSION' }, [ch.port2]); } catch { done(null); }
    });
  }
  async function found(worker) {
    set({ status: 'available', next: await askVersion(worker), error: '' });
  }
  function track(worker) {
    if (!worker) return;
    const done = () => { if (worker.state === 'installed' && sw.controller) found(reg.waiting || worker); };
    if (worker.state === 'installed') done(); else worker.addEventListener('statechange', done);
  }

  async function start(url = './sw.js') {
    if (!sw) return null;
    try { reg = await sw.register(url, { updateViaCache: 'none' }); }
    catch (e) { set({ status: 'error', error: 'Offline support unavailable: ' + (e.message || e) }); return null; }
    if (reg.waiting && sw.controller) found(reg.waiting); // downloaded earlier, still waiting
    reg.addEventListener('updatefound', () => track(reg.installing));
    sw.addEventListener('controllerchange', () => {
      if (applying) { applying = false; reload(); return; }
      // First install claims the page (no banner); a later change means another tab updated.
      if (hadController) set({ status: 'available', next: st.next, error: '' });
      hadController = true;
    });
    const visible = () => globalThis.document?.visibilityState !== 'hidden';
    // iPhone: the app is usually resumed, not relaunched, so check whenever it comes back.
    globalThis.document?.addEventListener('visibilitychange', () => { if (visible()) check(false); });
    globalThis.addEventListener?.('online', () => check(false));
    setInterval(() => { if (visible()) check(false); }, checkEveryMs).unref?.();
    return reg;
  }

  // Ask the server for a newer sw.js. manual=true is the Settings button (no throttling).
  async function check(manual = true) {
    if (!reg || st.status === 'available' || applying) return st.status;
    if (!manual && Date.now() - lastCheck < minGapMs) return st.status;
    lastCheck = Date.now();
    if (manual) set({ status: 'checking', error: '' });
    try {
      await reg.update();
      if (reg.installing) { track(reg.installing); set({ status: 'downloading', checkedAt: new Date() }); }
      else if (reg.waiting && sw.controller) await found(reg.waiting);
      else set({ status: 'current', checkedAt: new Date(), error: '' });
    } catch (e) {
      if (manual || st.status === 'checking') set({ status: 'error', error: globalThis.navigator?.onLine === false ? 'You are offline.' : 'Could not reach the server.' });
    }
    return st.status;
  }

  // Switch to the waiting version and reload. The caller saves unsaved entries first.
  function apply() {
    const waiting = reg?.waiting;
    set({ status: 'updating' });
    if (!waiting) { reload(); return; } // already active (updated in another tab): just reload
    applying = true;
    waiting.postMessage({ type: 'SKIP_WAITING' });
    setTimeout(() => { if (applying) { applying = false; reload(); } }, 5000).unref?.(); // safety net
  }

  return { start, check, apply, state: () => ({ ...st }) };
}

// Unsaved entries in the visible screen, by element id. Passwords are never stored.
export function saveForms(root, extra = {}, store = sessionStorage) {
  const fields = {};
  root?.querySelectorAll('input[id],textarea[id],select[id]').forEach(el => {
    if (el.type === 'password' || el.type === 'file') return;
    fields[el.id] = el.type === 'checkbox' ? el.checked : el.value;
  });
  try { store.setItem(FORM_KEY, JSON.stringify({ ...extra, fields, at: Date.now() })); } catch { /* storage full or blocked */ }
}

export function takeSavedForms(store = sessionStorage) {
  let saved = null;
  try { saved = JSON.parse(store.getItem(FORM_KEY) || 'null'); store.removeItem(FORM_KEY); } catch { /* ignore */ }
  return saved && Date.now() - saved.at < FORM_MAX_AGE_MS ? saved : null;
}

export function restoreFields(root, fields = {}) {
  for (const [id, value] of Object.entries(fields)) {
    const el = root?.querySelector('#' + CSS.escape(id));
    if (!el || el.type === 'password') continue;
    if (el.type === 'checkbox') el.checked = !!value; else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
