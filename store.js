// Storage adapter: Firebase Realtime Database when configured, else this device only.
// Same tiny API either way: subscribe(cb), update(fn), setPath(path, value), mode.
import { FIREBASE_CONFIG } from './config.js?v=5';

const ROOT = 'dinkduck/session';

export async function createStore() {
  const cfg = window.DD_FIREBASE_CONFIG || FIREBASE_CONFIG;
  if (cfg && cfg.databaseURL) {
    try { return await firebaseStore(cfg); } catch (e) { console.error('Firebase failed, using local mode', e); }
  }
  return localStore();
}

async function firebaseStore(cfg) {
  const fb = await import('./vendor/firebase.js?v=5');
  const app = fb.initializeApp(cfg);
  const db = fb.getDatabase(app);
  const root = fb.ref(db, ROOT);
  const listeners = new Set();
  let connected = false;
  const connListeners = new Set();
  fb.onValue(fb.ref(db, '.info/connected'), s => { connected = !!s.val(); connListeners.forEach(f => f(connected)); });
  fb.onValue(root, snap => { const v = snap.val(); listeners.forEach(f => f(v)); });
  return {
    mode: 'live',
    subscribe(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    onConnection(cb) { connListeners.add(cb); cb(connected); },
    async update(fn) { await fb.runTransaction(root, cur => fn(cur ?? null)); },
    async setPath(path, value) { await fb.set(fb.ref(db, ROOT + '/' + path), value); },
  };
}

function localStore() {
  const KEY = 'dinkduck.session';
  const listeners = new Set();
  let memory = null; // used when the browser blocks storage
  const read = () => { try { return JSON.parse(localStorage.getItem(KEY)); } catch { return structuredClone(memory); } };
  const write = v => {
    memory = v;
    try { if (v == null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(v)); } catch {}
    const cur = read();
    listeners.forEach(f => f(cur));
  };
  window.addEventListener('storage', e => { if (e.key === KEY) listeners.forEach(f => f(read())); });
  return {
    mode: 'local',
    subscribe(cb) { listeners.add(cb); setTimeout(() => cb(read()), 0); return () => listeners.delete(cb); },
    onConnection(cb) { cb(true); },
    async update(fn) {
      const next = fn(structuredClone(read()));
      if (next !== undefined) write(next);
    },
    async setPath(path, value) {
      const cur = read() || {};
      const parts = path.split('/');
      let o = cur;
      for (const p of parts.slice(0, -1)) o = o[p] ??= {};
      o[parts.at(-1)] = value;
      write(cur);
    },
  };
}
