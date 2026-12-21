// Storage adapter: Firebase Realtime Database when configured, else this device only.
// Paths are relative to dinkduck/ (e.g. "games/<id>", "roster", "push/subs/<key>").
//   watch(path, cb) -> unsubscribe     live value (null when missing)
//   put(path, value)                   set or delete (null)
//   transact(path, fn)                 fn(current) returns the new value, or undefined to leave it
//   update(path, { 'a/b': v, ... })    several children at once (all or nothing)
//   uid                                this phone's anonymous sign-in id ('local' on this device only, null if sign-in failed)
import { FIREBASE_CONFIG } from './config.js?v=11';

const BASE = 'dinkduck';

export async function createStore() {
  const cfg = window.DD_FIREBASE_CONFIG || FIREBASE_CONFIG;
  if (cfg && cfg.databaseURL) {
    try { return await firebaseStore(cfg); } catch (e) { console.error('Firebase failed, using local mode', e); }
  }
  return localStore();
}

async function firebaseStore(cfg) {
  const fb = await import('./vendor/firebase.js?v=11');
  const app = fb.initializeApp(cfg);
  const db = fb.getDatabase(app);
  // Anonymous sign-in: no account, just a private id that stays on this phone. The database rules
  // use it to tell the organizer's phone and each player's phone apart.
  const auth = fb.initializeAuth(app, { persistence: [fb.indexedDBLocalPersistence, fb.browserLocalPersistence] });
  const uid = await new Promise(resolve => {
    const stop = fb.onAuthStateChanged(auth, u => {
      if (u) { stop(); resolve(u.uid); return; }
      fb.signInAnonymously(auth).catch(e => { console.warn('Anonymous sign-in failed', e); stop(); resolve(null); });
    });
  });
  const ref = path => fb.ref(db, BASE + '/' + path);
  let connected = false;
  const connListeners = new Set();
  fb.onValue(fb.ref(db, '.info/connected'), s => { connected = !!s.val(); connListeners.forEach(f => f(connected)); });
  return {
    mode: 'live',
    uid,
    onConnection(cb) { connListeners.add(cb); cb(connected); },
    watch(path, cb) { return fb.onValue(ref(path), s => cb(s.val()), e => { console.warn('watch failed', path, e); cb(null); }); },
    async put(path, value) { await fb.set(ref(path), value); },
    async transact(path, fn) { await fb.runTransaction(ref(path), cur => fn(cur ?? null)); },
    async update(path, values) { await fb.update(ref(path), values); },
  };
}

// One localStorage key per top-level name (dinkduck.games, dinkduck.roster, ...), synced across tabs.
function localStore() {
  const memory = {}; // used when the browser blocks storage
  const watchers = new Set();
  const split = path => { const [top, ...rest] = path.split('/'); return { top, rest }; };
  const readTop = top => { try { const v = localStorage.getItem('dinkduck.' + top); return v == null ? structuredClone(memory[top] ?? null) : JSON.parse(v); } catch { return structuredClone(memory[top] ?? null); } };
  const getIn = (o, parts) => parts.reduce((x, p) => (x == null ? null : x[p] ?? null), o);
  const notify = top => watchers.forEach(w => { if (w.top === top) w.cb(structuredClone(getIn(readTop(top), w.rest))); });
  const writeTop = (top, v) => {
    memory[top] = v;
    try { if (v == null) localStorage.removeItem('dinkduck.' + top); else localStorage.setItem('dinkduck.' + top, JSON.stringify(v)); } catch {}
    notify(top);
  };
  const putIn = (path, value) => {
    const { top, rest } = split(path);
    if (!rest.length) return writeTop(top, value);
    const cur = readTop(top) && typeof readTop(top) === 'object' ? readTop(top) : {};
    let o = cur;
    for (const p of rest.slice(0, -1)) o = o[p] = o[p] && typeof o[p] === 'object' ? o[p] : {};
    if (value == null) delete o[rest.at(-1)]; else o[rest.at(-1)] = value;
    writeTop(top, cur);
  };
  window.addEventListener('storage', e => { if (e.key?.startsWith('dinkduck.')) notify(e.key.slice(9)); });
  return {
    mode: 'local',
    uid: 'local',
    onConnection(cb) { cb(true); },
    watch(path, cb) {
      const w = { ...split(path), cb };
      watchers.add(w);
      setTimeout(() => watchers.has(w) && cb(structuredClone(getIn(readTop(w.top), w.rest))), 0);
      return () => watchers.delete(w);
    },
    async put(path, value) { putIn(path, value); },
    async transact(path, fn) {
      const { top, rest } = split(path);
      const next = fn(structuredClone(getIn(readTop(top), rest)));
      if (next !== undefined) putIn(path, next);
    },
    async update(path, values) { for (const [k, v] of Object.entries(values)) putIn(path + '/' + k, v); },
  };
}
