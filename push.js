// Push alerts on this phone: subscribe, mute, and nudge the Worker when a round may have started.
// Subscriptions are stored in Firebase under dinkduck/push/subs/<key> (write-only for the app;
// only the Worker, signed in with a service account, can read them).
import { PUSH_CONFIG } from './config.js?v=11';

const MUTE_KEY = 'dinkduck.muted';
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), c => c.charCodeAt(0));

export const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
export const workerReady = () => !!PUSH_CONFIG.workerUrl;
// Alerts can be switched off for everyone in config.js without removing anything.
export const enabled = () => PUSH_CONFIG.enabled !== false;

export function isMuted() { try { return localStorage.getItem(MUTE_KEY) === '1'; } catch { return false; } }

async function subKey(endpoint) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return b64url(h).slice(0, 24);
}

async function currentSub() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

// 'unsupported' | 'install' (iPhone, not on the home screen yet) | 'blocked' | 'off' | 'on' | 'muted'
export async function status() {
  if (!supported()) return isIOS && !isStandalone() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const sub = Notification.permission === 'granted' ? await currentSub() : null;
  if (!sub) return 'off';
  return isMuted() ? 'muted' : 'on';
}

// Which game this phone follows, so alerts only come from that game.
let followed = null, followedDay = null;
const todayAZ = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Phoenix', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const follow = game => { if (game) { followed = game; followedDay = todayAZ(); } };

async function save(store, sub, name) {
  const j = sub.toJSON();
  const key = await subKey(j.endpoint);
  await store.put(`push/subs/${key}`, {
    endpoint: j.endpoint, keys: { p256dh: j.keys.p256dh, auth: j.keys.auth },
    name: (name || '').slice(0, 30), muted: isMuted(), at: Date.now(), ...(followed ? { game: followed, gameDay: followedDay } : {}),
  });
  return key;
}

export async function enable(store, name, game) {
  follow(game);
  if (Notification.permission !== 'granted') {
    const p = await Notification.requestPermission();
    if (p !== 'granted') throw new Error(p === 'denied' ? 'blocked' : 'dismissed');
  }
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // A subscription made with a different key can't receive our alerts; replace it.
  const want = fromB64url(PUSH_CONFIG.vapidPublicKey);
  const have = sub?.options?.applicationServerKey;
  if (sub && have && b64url(have) !== b64url(want)) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  try { localStorage.removeItem(MUTE_KEY); } catch {}
  return save(store, sub, name);
}

export async function disable(store) {
  const sub = await currentSub();
  if (!sub) return;
  const key = await subKey(sub.endpoint);
  await store.put(`push/subs/${key}`, null).catch(() => {});
  await sub.unsubscribe();
}

export async function setMuted(store, muted) {
  try { if (muted) localStorage.setItem(MUTE_KEY, '1'); else localStorage.removeItem(MUTE_KEY); } catch {}
  const sub = await currentSub();
  if (sub) await store.put(`push/subs/${await subKey(sub.endpoint)}/muted`, muted);
}

// Keep the saved name, followed game and mute setting in step with this phone (runs on launch and on name change).
export async function refresh(store, name, game) {
  follow(game);
  if (!supported() || Notification.permission !== 'granted') return;
  const sub = await currentSub();
  if (sub) await save(store, sub, name).catch(() => {});
}

// Ask the Worker for a test alert. With a delay the Worker waits before sending, so the phone can be
// locked first (a locked phone can't run a timer of its own). Returns { ok, delayed }.
export async function sendTest(delay = 0) {
  if (!enabled()) return { ok: false, delayed: false };
  const sub = await currentSub();
  if (!sub || !workerReady()) return { ok: false };
  const res = await fetch(PUSH_CONFIG.workerUrl.replace(/\/$/, '') + '/test', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: await subKey(sub.endpoint), delay }),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok && body.ok !== false, delayed: !!body.delayed };
}

// Ask the Worker to check whether a new round started. It reads the live session itself and only
// alerts players whose court or sit-out changed, so extra nudges are harmless.
let timer;
export function nudge(game) {
  if (!enabled() || !workerReady() || !game) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    fetch(PUSH_CONFIG.workerUrl.replace(/\/$/, '') + '/notify', {
      method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ game }),
    }).catch(() => {});
  }, 1500);
}
