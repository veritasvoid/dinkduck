// Storage adapter: Firebase Realtime Database when configured, else this device only.
// Paths are relative to dinkduck/ (e.g. "games/<id>", "roster", "push/subs/<key>").
//   watch(path, cb) -> unsubscribe     live value (null when missing)
//   put(path, value)                   set or delete (null)
//   transact(path, fn)                 fn(current) returns the new value, or undefined to leave it
//   update(path, { 'a/b': v, ... })    several children at once (all or nothing)
//   uid                                this phone's anonymous sign-in id ('local' on this device only, null until the first sign-in)
//   ready                              resolves with uid once there is one; onAuth(cb) hears every change
import { FIREBASE_CONFIG } from './config.js?v=12';

const BASE = 'dinkduck';
const UID_KEY = 'dinkduck.uid'; // the last sign-in id, so the app knows who it is before the network answers
export const savedUid = () => { try { return localStorage.getItem(UID_KEY) || null; } catch { return null; } };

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
  // Anonymous sign-in: no account, just a private id that stays on this phone. The database rules
  // use it to tell the organizer's phone and each player's phone apart. It runs in the background:
  // nobody waits for it, and a failed sign-in is tried again until there's signal.
  const auth = fb.initializeAuth(app, { persistence: [fb.indexedDBLocalPersistence, fb.browserLocalPersistence] });
  const db = fb.getDatabase(app);
  let markReady, wait = 2000, retry = null;
  const authListeners = new Set();
  const signIn = () => {
    clearTimeout(retry);
    if (auth.currentUser) return;
    fb.signInAnonymously(auth).catch(e => { console.warn('Anonymous sign-in failed', e); retry = setTimeout(signIn, wait); wait = Math.min(wait * 2, 30000); });
  };
  const live = {
    uid: savedUid(),
    ready: new Promise(r => { markReady = r; }),
    onAuth(cb) { authListeners.add(cb); },
  };
  fb.onAuthStateChanged(auth, u => {
    if (!u) return signIn();
    const changed = live.uid !== u.uid;
    const signedInNow = () => {
      live.uid = u.uid;
      try { localStorage.setItem(UID_KEY, u.uid); } catch {}
      markReady(u.uid);
      if (changed) authListeners.forEach(f => f(u.uid));
    };
    // On a brand new sign-in the database connection needs a moment to hear about it, or the first save is refused.
    if (changed) u.getIdToken().catch(() => {}).then(() => setTimeout(signedInNow, 200)); else signedInNow();
  });
  window.addEventListener('online', () => { if (retry) signIn(); });
  // A phone that has never signed in has to wait before it can save anything.
  const signedIn = () => (live.uid ? null : live.ready);
  const ref = path => fb.ref(db, BASE + '/' + path);
  let connected = false;
  const connListeners = new Set();
  fb.onValue(fb.ref(db, '.info/connected'), s => { connected = !!s.val(); connListeners.forEach(f => f(connected)); });
  return Object.assign(live, {
    mode: 'live',
    onConnection(cb) { connListeners.add(cb); cb(connected); },
    watch(path, cb) { return fb.onValue(ref(path), s => cb(s.val()), e => { console.warn('watch failed', path, e); cb(null); }); },
    async put(path, value) { if (signedIn()) await live.ready; await fb.set(ref(path), value); },
    async transact(path, fn) { if (signedIn()) await live.ready; await fb.runTransaction(ref(path), cur => fn(cur ?? null)); },
    async update(path, values) { if (signedIn()) await live.ready; await fb.update(ref(path), values); },
  });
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
    ready: Promise.resolve('local'),
    onAuth() {},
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
