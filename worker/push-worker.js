// Dink&Duck push Worker (Cloudflare Workers, free plan).
//
// POST /notify  {"game": "<id>"} Reads that game from Firebase. When a round starts (or a player's
//               spot in the current round changes), sends each subscribed, unmuted player in that
//               game an alert like
//               "You're up on Court 2 with Sam vs. Alex and Jo" or "You're sitting this round".
//               Safe to call any number of times: it remembers what it already sent.
// POST /test    {"key": "<subscription key>", "delay": 10} sends a test alert to that one phone,
//               after up to 15 seconds so the phone can be locked first.
// GET  /        Health check.
//
// Secrets (Worker > Settings > Variables and Secrets):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY   from the key file (public key also in config.js)
//   FIREBASE_SERVICE_ACCOUNT              the whole JSON file from Firebase > Service accounts
// Plain variables:
//   FIREBASE_DB_URL   e.g. https://dinkduck-34cfa-default-rtdb.firebaseio.com
//   VAPID_SUBJECT     e.g. https://veritasvoid.github.io/dinkduck/ (or mailto:you@example.com)
//   APP_ORIGIN        optional, e.g. https://veritasvoid.github.io (limits which site may call it)

const TZ = 'America/Phoenix';
const enc = new TextEncoder();

export default {
  async fetch(req, env, ctx) {
    const cors = {
      'access-control-allow-origin': env.APP_ORIGIN || '*',
      'access-control-allow-methods': 'POST, GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
    };
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    try {
      if (req.method === 'POST' && url.pathname === '/notify') {
        const { game } = await req.json().catch(() => ({}));
        return json(await notifyRound(env, game), 200, cors);
      }
      if (req.method === 'POST' && url.pathname === '/test') {
        const { key, delay } = await req.json().catch(() => ({}));
        const wait = Math.min(Math.max(Number(delay) || 0, 0), 15);
        if (!wait) return json(await sendTest(env, key), 200, cors);
        // Answer now and send later. Waiting doesn't use CPU time, so this fits the free plan.
        if (!key || !/^[\w-]{10,40}$/.test(key)) return json({ ok: false, error: 'bad key' }, 200, cors);
        ctx.waitUntil(new Promise(r => setTimeout(r, wait * 1000)).then(() => sendTest(env, key)).catch(e => console.error(e)));
        return json({ ok: true, delayed: wait }, 200, cors);
      }
      if (url.pathname === '/') return json({ ok: true, service: 'dinkduck-push' }, 200, cors);
      return json({ error: 'not found' }, 404, cors);
    } catch (e) {
      console.error(e);
      return json({ error: String(e.message || e) }, 500, cors);
    }
  },
};

function json(body, status, headers) {
  return new Response(JSON.stringify(body), { status, headers: { ...headers, 'content-type': 'application/json' } });
}

// ---------- Game logic ----------
const arr = v => (v == null ? [] : Array.isArray(v) ? v : Object.keys(v).sort((a, b) => a - b).map(k => v[k]));
const isScored = g => g?.score && Number.isInteger(g.score.a) && Number.isInteger(g.score.b);
const isDone = g => isScored(g) || g?.skipped === true; // skipped games don't count and don't hold up the round
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const lower = s => String(s || '').trim().toLowerCase();
const join = names => (names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1));

// Who is where in the round being played now: { nameLower: { text, spot } }.
export function roundAssignments(session) {
  const players = session.players || {};
  const rounds = arr(session.rounds).map(r => ({ games: arr(r?.games).map(g => ({ ...g, a: arr(g.a), b: arr(g.b) })), byes: arr(r?.byes) }));
  const ri = rounds.findIndex(r => r.games.some(g => !isDone(g)));
  if (ri === -1) return null;
  const r = rounds[ri];
  const nm = id => players[id]?.name || '?';
  const out = {};
  for (const g of r.games) {
    for (const [mine, theirs] of [[g.a, g.b], [g.b, g.a]]) {
      for (const id of mine) {
        if (!players[id] || players[id].active === false) continue;
        const partner = mine.filter(x => x !== id).map(nm);
        const opps = theirs.map(nm);
        out[lower(nm(id))] = {
          spot: `c${g.court}|${[...mine].sort().join(',')}|${[...theirs].sort().join(',')}`,
          title: `Round ${ri + 1} · Court ${g.court}`,
          body: `You're up on Court ${g.court} with ${join(partner)} vs. ${join(opps)}.`,
        };
      }
    }
  }
  for (const id of r.byes) {
    if (!players[id] || players[id].active === false) continue;
    out[lower(nm(id))] = { spot: 'bye', title: `Round ${ri + 1}`, body: "You're sitting this round. Grab some water, you're back soon." };
  }
  return { round: ri + 1, people: out };
}

async function notifyRound(env, game) {
  if (!game || !/^[\w-]{4,40}$/.test(game)) return { sent: 0, reason: 'bad game id' };
  const db = await firebase(env);
  const [session, subs, allSent] = await Promise.all([db.get(`dinkduck/games/${game}`), db.get('dinkduck/push/subs'), db.get('dinkduck/push/sent')]);
  const day = today();
  // Forget what was sent for earlier days' games.
  for (const [id, x] of Object.entries(allSent || {})) if (x?.day !== day) await db.put(`dinkduck/push/sent/${id}`, null);
  if (!session || session.day !== day) return { sent: 0, reason: 'no such game today' };
  const sent = allSent?.[game];
  const now = roundAssignments(session);
  if (!now) return { sent: 0, reason: 'all rounds scored' };
  const prev = sent && sent.day === session.day && sent.createdAt === (session.createdAt || 0) ? sent : null;
  if (prev && now.round < prev.round) return { sent: 0, reason: 'older round' };
  const sameRound = prev && prev.round === now.round;

  // Work out who needs a new alert, then record it before sending so parallel calls don't double up.
  const due = [];
  for (const [key, sub] of Object.entries(subs || {})) {
    if (!sub?.endpoint || sub.muted) continue;
    // A phone following a different game today only hears from that game.
    if (sub.game && sub.gameDay === day && sub.game !== game) continue;
    const who = now.people[lower(sub.name)];
    if (!who) continue;
    if (sameRound && prev.spots?.[safeKey(lower(sub.name))] === who.spot) continue;
    due.push({ key, sub, who });
  }
  const spots = Object.fromEntries(Object.entries(now.people).map(([n, w]) => [safeKey(n), w.spot]));
  await db.put(`dinkduck/push/sent/${game}`, { day: session.day, createdAt: session.createdAt || 0, round: now.round, spots, at: Date.now() });

  const results = await Promise.all(due.map(({ key, sub, who }) =>
    sendPush(env, sub, { title: who.title, body: who.body, tag: 'dinkduck-round', url: './' })
      .then(r => (r.gone ? db.put(`dinkduck/push/subs/${key}`, null).then(() => r) : r))));
  return { round: now.round, sent: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length };
}

async function sendTest(env, key) {
  if (!key || !/^[\w-]{10,40}$/.test(key)) return { ok: false, error: 'bad key' };
  const db = await firebase(env);
  const sub = await db.get(`dinkduck/push/subs/${key}`);
  if (!sub?.endpoint) return { ok: false, error: 'not subscribed' };
  const r = await sendPush(env, sub, { title: 'Dink&Duck', body: "Alerts are on. We'll ping you when it's your turn.", tag: `dinkduck-test-${Date.now()}`, url: './' });
  if (r.gone) await db.put(`dinkduck/push/subs/${key}`, null);
  return r;
}

const safeKey = s => s.replace(/[.#$\[\]\/]/g, '_') || '_';

// ---------- Firebase REST with a service account ----------
let tokenCache = null;
async function firebase(env) {
  const base = String(env.FIREBASE_DB_URL || '').replace(/\/$/, '');
  if (!base) throw new Error('FIREBASE_DB_URL is not set');
  const token = await accessToken(env);
  const call = async (path, init) => {
    const res = await fetch(`${base}/${path}.json?access_token=${encodeURIComponent(token)}`, init);
    if (!res.ok) throw new Error(`Firebase ${res.status}: ${await res.text()}`);
    return res.json();
  };
  return {
    get: path => call(path),
    put: (path, value) => call(path, { method: 'PUT', body: JSON.stringify(value), headers: { 'content-type': 'application/json' } }),
  };
}

async function accessToken(env) {
  if (tokenCache && tokenCache.exp > Date.now() + 60_000) return tokenCache.token;
  if (!env.FIREBASE_SERVICE_ACCOUNT) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: sa.client_email, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
    scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
  };
  const der = b64decode(sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const unsigned = `${b64urlStr(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64urlStr(JSON.stringify(claims))}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(unsigned));
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${unsigned}.${b64url(sig)}`,
  });
  if (!res.ok) throw new Error(`Google token ${res.status}: ${await res.text()}`);
  const t = await res.json();
  tokenCache = { token: t.access_token, exp: Date.now() + t.expires_in * 1000 };
  return t.access_token;
}

// ---------- Web Push (RFC 8030) with VAPID (RFC 8292) and aes128gcm encryption (RFC 8291) ----------
export async function sendPush(env, sub, message) {
  const endpoint = new URL(sub.endpoint);
  const jwt = await vapidJwt(env, `${endpoint.protocol}//${endpoint.host}`);
  const body = await encryptPayload(enc.encode(JSON.stringify(message)), b64decodeUrl(sub.keys.p256dh), b64decodeUrl(sub.keys.auth));
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      authorization: `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`,
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '1800',
      urgency: 'high',
      topic: String(message.tag || 'dinkduck').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32),
    },
    body,
  });
  const ok = res.status >= 200 && res.status < 300;
  return { ok, status: res.status, gone: res.status === 404 || res.status === 410, ...(ok ? {} : { error: (await res.text()).slice(0, 200) }) };
}

async function vapidJwt(env, aud) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) throw new Error('VAPID keys are not set');
  const pub = b64decodeUrl(env.VAPID_PUBLIC_KEY);
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', d: env.VAPID_PRIVATE_KEY, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: true,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const claims = { aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || 'https://veritasvoid.github.io/dinkduck/' };
  const unsigned = `${b64urlStr(JSON.stringify({ typ: 'JWT', alg: 'ES256' }))}.${b64urlStr(JSON.stringify(claims))}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(unsigned));
  return `${unsigned}.${b64url(sig)}`;
}

export async function encryptPayload(plaintext, uaPublic, authSecret) {
  const local = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', local.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(authSecret, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aes, concat(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, cipher);
}

async function hkdf(salt, ikm, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) { out.set(p, i); i += p.length; }
  return out;
}
function b64url(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const b64urlStr = s => b64url(enc.encode(s));
function b64decode(s) { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
function b64decodeUrl(s) { return b64decode(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)); }
