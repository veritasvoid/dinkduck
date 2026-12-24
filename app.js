import { planRounds } from './scheduler.js?v=13';
import { createStore, savedUid } from './store.js?v=15';
import * as push from './push.js?v=15';
import './motion.js?v=2';
import { patch, enter, melt, refade, isCalm } from './smooth.js?v=1';
import { qrcode } from './vendor/qrcode.js?v=1';

// ---------- Constants ----------
const TZ = 'America/Phoenix';
const ME_KEY = 'dinkduck.me'; // kept on this phone forever, survives the midnight reset
const THEME_KEY = 'dinkduck.theme'; // 'auto' | 'light' | 'dark', per phone
const TEXT_KEY = 'dinkduck.textsize'; // 'small' | 'normal' | 'large', per phone
const COURTS_KEY = 'dinkduck.courts'; // the places this phone plays at, kept on the phone only
const COURT_MAX = 40;
const GROUPS_KEY = 'dinkduck.mygroups'; // this organizer's groups of players, kept on the phone only
const LOOKAHEAD = 3; // always keep at least this many upcoming rounds planned

// ---------- Helpers ----------
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 8);
const arr = v => (v == null ? [] : Array.isArray(v) ? v : Object.keys(v).sort((a, b) => a - b).map(k => v[k]));
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const clock = t => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(t));

// Days are 'YYYY-MM-DD', so they sort and compare as plain text. Times are 'HH:MM', as the organizer typed them.
const DAY = /^\d{4}-\d\d-\d\d$/, TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const PLAN_AHEAD = 90; // how many days ahead a game can be scheduled
const dayDate = d => { const [y, m, day] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, day, 12)); };
const addDays = (d, n) => new Date(dayDate(d).getTime() + n * 86_400_000).toISOString().slice(0, 10);
const dayDateText = d => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(dayDate(d)); // "Tue, Dec 29"
const dayLabel = d => (d === today() ? 'Today' : d === addDays(today(), 1) ? 'Tomorrow' : dayDateText(d));
// The same, for the middle of a sentence: "today", "tomorrow", "on Tue, Dec 29".
const onDay = d => (d === today() || d === addDays(today(), 1) ? dayLabel(d).toLowerCase() : `on ${dayLabel(d)}`);
const timeLabel = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

// Games come from a shared database, so nothing in them is trusted: ids keep only plain characters, numbers
// are numbers, and anything that isn't shaped like a game is dropped. Names are escaped where they're shown.
const PLAIN_ID = /^[\w-]{1,40}$/;
const obj = v => (v && typeof v === 'object' ? v : {});
const whole = (v, lo, hi, otherwise) => (Number.isInteger(v) && v >= lo && v <= hi ? v : otherwise);
function cleanScore(x) {
  if (!x || !Number.isInteger(x.a) || !Number.isInteger(x.b)) return null;
  return { a: x.a, b: x.b, ...(Number.isFinite(x.at) ? { at: x.at } : {}), ...(typeof x.by === 'string' ? { by: x.by.slice(0, 30) } : {}) };
}
function normalize(s) {
  if (!s || typeof s !== 'object') return null;
  const ids = v => arr(v).filter(id => typeof id === 'string' && PLAIN_ID.test(id));
  s.players = Object.fromEntries(Object.entries(obj(s.players)).filter(([id, p]) => PLAIN_ID.test(id) && p && typeof p === 'object')
    .map(([id, p], i) => [id, { ...p, name: String(p.name ?? '?').slice(0, 30), order: Number.isFinite(p.order) ? p.order : i }]));
  s.courts = whole(s.courts, 1, 4, 2);
  s.planned = s.planned === true;
  if (!s.planned) delete s.planned;
  if (!TIME.test(s.time)) delete s.time;
  s.rounds = arr(s.rounds).map(r => ({
    games: arr(r?.games).filter(g => g && typeof g === 'object').map((g, i) => {
      const { skipped, ...rest } = g;
      return { ...rest, court: whole(g.court, 1, 99, i + 1), a: ids(g.a), b: ids(g.b), score: cleanScore(g.score), ...(skipped === true ? { skipped: true } : {}) };
    }),
    byes: ids(r?.byes),
  }));
  return s;
}

// A finished score: first to 11. Win by 2 (the default): a game past 11 ends at a 2-point lead.
// Win by 1: the game ends as soon as a team reaches 11.
const TIE = 'A game can\'t end in a tie. Play one more point, or skip the game.'; // never saved, even if forced
const winByOf = s => (s?.winBy === 1 ? 1 : 2);
function scoreProblem(a, b, winBy = winByOf(S)) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return 'Enter both scores.';
  const hi = Math.max(a, b), lo = Math.min(a, b);
  if (hi === lo) return TIE;
  if (hi < 11) return 'Games go to 11.';
  if (winBy === 1) {
    if (hi > 11) return `This game is win by 1, so it ends at 11 (11-${Math.min(lo, 10)}).`;
    return null;
  }
  if (hi - lo < 2) return 'Need to win by 2.';
  if (hi > 11 && hi - lo !== 2) return `Past 11 the game ends at a 2-point lead (${lo + 2}-${lo}).`;
  return null;
}

// ---------- State ----------
let store;
let S = null;            // the game this phone is following (normalized), or null
let gameId = null;       // its id under dinkduck/games/
let games = {};          // every game running today, for the home list
let unwatchGame = null;
const GAME_KEY = 'dinkduck.game'; // last game this phone followed, so reopening the app goes straight back
let tab = 'home';      // 'home' | 'live' | 'standings' | 'players'
// Courts (places) are per phone, so a crew in another city never sees ours. Phones that already
// used the app before this list existed start with the two original places.
let courts = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(COURTS_KEY) || 'null');
    if (Array.isArray(saved)) return saved.filter(c => typeof c === 'string' && c.trim());
    const usedBefore = localStorage.getItem(ME_KEY) || localStorage.getItem(GAME_KEY);
    return usedBefore ? ['Barney Farms', 'Frontier Family Park'] : [];
  } catch { return []; }
})();
const saveCourts = () => { try { localStorage.setItem(COURTS_KEY, JSON.stringify(courts)); } catch {} };
const cleanCourt = n => String(n || '').trim().replace(/\s+/g, ' ').slice(0, COURT_MAX);
const courtIndex = n => courts.findIndex(c => c.toLowerCase() === n.toLowerCase());
const NEW_PLACE = '\u0001new'; // the "Add a new place" row in a place dropdown
// Home court: the place this phone plays at most. It fills in on its own when a game or group is set up.
// Phones that already had places start with the first one as home.
const HOME_KEY = 'dinkduck.homecourt';
let homeCourt = (() => {
  try {
    const h = localStorage.getItem(HOME_KEY);
    if (h != null) return h;
    return courts[0] || '';
  } catch { return ''; }
})();
const saveHome = () => { try { localStorage.setItem(HOME_KEY, homeCourt); } catch {} };
const homePlace = () => (homeCourt && courtIndex(homeCourt) !== -1 ? courts[courtIndex(homeCourt)] : '');
let draft = { location: '', courts: 2, rounds: null, names: [], name: '', groupId: null, winBy: 2, when: 'now', day: '', hour: 0, min: '', pm: true, planId: null, was: '' };

// ---------- My groups ----------
// Each organizer keeps their own groups on this phone, the same way as courts: a name, the usual
// place and number of courts, and everyone in it with the day they last played. Nothing about a
// group goes to the database. "Send a copy" passes a group to another phone inside a link.
function cleanPerson(n) { return String(n ?? '').trim().replace(/\s+/g, ' ').slice(0, 30); }
function newGroupId() { return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5); }
function cleanGroup(g) {
  const seen = new Set(), players = [];
  for (const p of Array.isArray(g?.players) ? g.players : []) {
    const n = cleanPerson(typeof p === 'string' ? p : p?.name);
    if (!n || seen.has(normName(n))) continue;
    seen.add(normName(n));
    players.push({ name: n, last: typeof p?.last === 'string' && /^\d{4}-\d\d-\d\d$/.test(p.last) ? p.last : null });
  }
  return {
    id: String(g?.id || '').replace(/[^\w-]/g, '').slice(0, 24) || newGroupId(),
    name: cleanCourt(g?.name), place: cleanCourt(g?.place), courts: [1, 2, 3, 4].includes(+g?.courts) ? +g.courts : 2, players,
    winBy: +g?.winBy === 1 ? 1 : 2,
  };
}
let groups = (() => {
  try {
    const saved = JSON.parse(localStorage.getItem(GROUPS_KEY) || '[]');
    return Array.isArray(saved) ? saved.filter(g => g && typeof g === 'object').map(cleanGroup) : [];
  } catch { return []; }
})();
const saveGroups = () => { try { localStorage.setItem(GROUPS_KEY, JSON.stringify(groups)); } catch {} };
const findGroup = id => groups.find(g => g.id === id) || null;
// Most recent players first, so the usual crowd is at the top of a big group.
const sortedPlayers = g => [...g.players].sort((a, b) => (b.last || '').localeCompare(a.last || '') || a.name.localeCompare(b.name));
const inGroup = (g, n) => g.players.find(p => sameName(p.name, n));
let screen = null;        // full-screen step before a game: { kind: 'start' | 'here' | 'setup' | 'group' | 'plan', gid, id, from, later }
let hereFilter = '';      // "Find a name" on the Who's here screen
let placeOpen = false;    // Who's here: place and courts picker shown
let groupHint = null;     // group page: a name that's already in the group
let sheetState = null;
let pendingRender = false;
let me = (() => { try { return localStorage.getItem(ME_KEY) || ''; } catch { return ''; } })();
const setMe = n => { me = n.trim().replace(/\s+/g, ' ').slice(0, 30); try { localStorage.setItem(ME_KEY, me); } catch {} };
const isMe = id => !!me && name(id).toLowerCase() === me.toLowerCase();
const nm = id => (isMe(id) ? `<span class="me-name">${esc(name(id))}</span>` : esc(name(id)));
let hadSession = false;
let liveSeen = false;     // the real game has arrived, not just this phone's saved copy
let offline = false;      // no connection for a few seconds
let booted = false;
let lastRaw = null;       // the game exactly as last received
const sending = new Map(); // scores on their way, see "Scores waiting to send"
let pending = (() => {
  try {
    const p = JSON.parse(localStorage.getItem('dinkduck.pending') || '{}'), day = today();
    return Object.fromEntries(Object.entries(obj(p)).filter(([k, x]) => /^[\w-]+:\d+:\d+$/.test(k) && x?.day === day && x.patch));
  } catch { return {}; }
})();
// A copy of the game this phone follows, so reopening the app shows it at once, signal or not.
const SNAP_KEY = 'dinkduck.snapshot';
function saveSnap() {
  if (!gameId || !lastRaw || isLocal()) return;
  try { localStorage.setItem(SNAP_KEY, JSON.stringify({ id: gameId, day: today(), game: lastRaw, access })); } catch {}
}
function loadSnap(id) {
  try {
    const x = JSON.parse(localStorage.getItem(SNAP_KEY) || 'null');
    if (!x || x.id !== id || x.day !== today()) return null;
    const s = normalize(x.game);
    return s && s.day === today() ? { s: withPending(s, id), access: { ...obj(x.access), loaded: false } } : null;
  } catch { return null; }
}
const clearSnap = () => { try { localStorage.removeItem(SNAP_KEY); } catch {} };
// Read/write the current game.
const G = {
  update: fn => store.transact(`games/${gameId}`, fn),
  setPath: (path, v) => store.put(`games/${gameId}/${path}`, v),
};
const newGameId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// ---------- Who can change what ----------
// No accounts and no codes. Each phone signs in anonymously (store.uid) and already has a name picked
// (the chip up top). The phone that starts a game is its organizer and can do anything. In Game options
// (on the Courts tab) the organizer lets players edit one by one, or flips "everyone in this game". A phone whose name
// is let in can score any court and change the lineup; only the organizer can end or restart the game.
// Who's allowed lives in dinkduck/access/<game> (public to read):
//   allowAll: true | allowed/<player>: true   set by the organizer
//   claims/<player>: uid                       which phone is that player (first phone to pick the name)
//   phones/<uid>: player                       the same link, the other way round (for the rules)
//   blocked/<uid>: true                        a phone the organizer unlinked; it can't link again this game
// The database rules (database.rules.json) enforce all of it; the screens just follow along.
let access = {};          // dinkduck/access/<current game>
let unwatchAccess = null;
let claimTried = null;    // last automatic claim, so it isn't repeated on every update
const isLocal = () => store?.mode === 'local';
// This phone's sign-in id. Before the store is ready it's the one from last time, so nothing flips once it is.
const myUid = () => (store ? store.uid : savedUid());
// Games made before organizers existed have no owner; anyone can change those, as before.
const isOrganizer = (s = S) => isLocal() || (!!s && (!s.owner || s.owner === myUid()));
const inGame = (g, pid) => !!pid && [...g.a, ...g.b].includes(pid);
const isAllowed = pid => !!pid && (access.allowAll === true || access.allowed?.[pid] === true);
// The player this phone is in the current game: its name is linked to this phone and to nobody else's.
const myPlayer = () => { const pid = myUid() && access.phones?.[myUid()]; return pid && access.claims?.[pid] === myUid() ? pid : null; };
const canManage = () => isOrganizer() || isAllowed(myPlayer());
const canScore = canManage;
// Old games get cleared by whoever is allowed to (the organizer, or anyone once a day has passed).
const mayClear = g => isLocal() || !g.owner || g.owner === myUid() || (g.createdAt || 0) < Date.now() - 86_400_000;
const playerByName = n => S && Object.keys(S.players).find(id => sameName(S.players[id].name, n));
// Another phone already has this player's name in this game.
const takenElsewhere = pid => !!pid && !!access.claims?.[pid] && access.claims[pid] !== myUid();

// "Are you Tom or Tom P?" Asked once per game, when a player's name is close to this phone's but it isn't clear which
// one it is. The answer becomes this phone's name.
const ASKED_KEY = 'dinkduck.asked'; // the last game it was asked in
function closeNames() {
  if (!S || !me) return [];
  try { if (localStorage.getItem(ASKED_KEY) === gameId) return []; } catch {}
  const close = Object.values(S.players).map(p => p.name).filter(n => similar(n, me));
  return close.length === 1 && sameName(close[0], me) ? [] : close;
}
const canAsk = () => booted && liveSeen && !screen && tab !== 'home' && !sheetState && !pressing && !typing() && closeNames().length > 0;
let askSoon;
function askWhich() {
  clearTimeout(askSoon);
  if (canAsk()) askSoon = setTimeout(() => { if (canAsk()) openSheet({ type: 'which', game: gameId, names: closeNames() }); }, 350); // once the screen has slid in
}

// Link this phone to the player with its name, if nobody else has. Runs whenever the game, the
// access list or the phone's name changes. Picking another name moves the link.
function claimSelf() {
  if (!S || !S.owner || isLocal() || !myUid() || !access.loaded) return;
  if (closeNames().length) return; // not before it's clear who this is
  const pid = me ? playerByName(me) : null;
  const cur = myPlayer();
  if (pid === cur && (pid || !access.phones?.[myUid()])) return;
  if (pid && takenElsewhere(pid)) return;
  if (access.blocked?.[myUid()]) return;
  const key = `${gameId}:${pid}:${cur}`;
  if (claimTried === key) return;
  claimTried = key;
  const up = { [`phones/${myUid()}`]: pid || null };
  if (cur && cur !== pid) up[`claims/${cur}`] = null;
  if (pid) up[`claims/${pid}`] = myUid();
  store.update(`access/${gameId}`, up).catch(e => console.warn('could not link this phone', e));
}
function watchAccess() {
  if (unwatchAccess || !gameId || isLocal() || !myUid()) return;
  const id = gameId;
  unwatchAccess = store.watch(`access/${id}`, v => {
    if (id !== gameId) return;
    access = { ...(v || {}), loaded: true };
    saveSnap();
    claimSelf();
    render();
  });
}
// What a phone that can't edit should be told.
function lockedReason() {
  if (!me) return 'Pick your name (top right) so the organizer can let you edit.';
  const pid = playerByName(me);
  if (!pid) return `${me} isn't in this game, so you can watch but not edit.`;
  if (access.blocked?.[myUid()]) return 'The organizer unlinked this phone from this game, so you can watch but not edit.';
  if (takenElsewhere(pid)) return `${me} is already linked to another phone in this game. Ask the organizer to tap “Reset phone” next to your name.`;
  if (!isAllowed(pid)) return 'The organizer hasn\'t let you edit yet. They can do it in Game options on the Courts tab.';
  return 'Hang on, linking this phone…';
}
const gamesWhere = test => Object.entries(games).filter(([, g]) => g && g.players && test(g))
  .map(([id, g]) => ({ id, ...normalize(structuredClone(g)) }));
const todaysGames = () => gamesWhere(g => g.day === today() && g.planned !== true).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

// ---------- Scheduled games ----------
// A game for later is saved with the others, marked `planned: true`, with its day and time, whoever is coming so
// far and no rounds. On the day the organizer ticks who's here and starts it: same id, so a shared link keeps working.
// Until then only the organizer's phone can change it.
const isPlan = g => g?.planned === true && typeof g.day === 'string' && DAY.test(g.day) && g.day >= today() && g.day <= addDays(today(), PLAN_AHEAD);
const plannedGames = () => gamesWhere(isPlan).sort((a, b) => a.day.localeCompare(b.day) || (a.time || '99').localeCompare(b.time || '99') || (a.createdAt || 0) - (b.createdAt || 0));
const planById = id => { const g = games[id]; return isPlan(g) && g.players ? { id, ...normalize(structuredClone(g)) } : null; };
// Anything that isn't today's or still to come is over, and gets cleared.
const isOver = g => g.day !== today() && !isPlan(g);
const whenText = g => [dayLabel(g.day), g.time ? timeLabel(g.time) : ''].filter(Boolean).join(' · ');
// The day the game being set up is for.
const draftDay = () => (draft.when === 'later' && draft.day > today() ? draft.day : today());
// A game's name: what the organizer called it, else where it is (games from before names existed).
const gameTitle = g => g?.name || g?.location || 'Game';
// Where it is, when the name doesn't already say so.
const gamePlace = g => (g?.location && !sameName(g.location, gameTitle(g)) ? g.location : '');
const fullTitle = g => [gameTitle(g), gamePlace(g)].filter(Boolean).join(' · ');
// That day's other games with this name, scheduled ones included. `clash` can't be told apart from it: same place, or one of them has no place.
// `twin` is at a different place, which is fine because the place is shown with the name.
function sameNamed(title, place, exceptId = null, day = today()) {
  const n = cleanCourt(title);
  const same = n ? gamesWhere(g => g.day === day).filter(g => g.id !== exceptId && sameName(gameTitle(g), n)) : [];
  const clash = same.find(g => !place || !g.location || sameName(g.location, place));
  return { clash, twin: clash ? null : same[0] };
}
// A free name to offer instead: "Greg's Tuesday", else "Tuesday 2", "Tuesday 3"...
const draftNamed = () => sameNamed(draft.name, draft.location, draft.planId, draftDay());
function freeName(title, place, exceptId = null, day = today()) {
  const n = cleanCourt(title);
  const tries = [...(me ? [`${me}'s ${n}`] : []), ...Array.from({ length: 20 }, (_, i) => `${n.slice(0, COURT_MAX - 3).trim()} ${i + 2}`)];
  return tries.find(t => t.length <= COURT_MAX && !sameNamed(t, place, exceptId, day).clash) || '';
}
const clashText = g => `There's already a “${gameTitle(g)}” game ${gamePlace(g) ? `at ${g.location} ` : ''}${onDay(g.day)}.`;
// Player names live in the game, and in the organizer's groups on their own phone.
let addHint = null;       // setup screen: { name } when the typed name is already on the list
let planHint = null;      // scheduled game's page: the same for someone added there
let lateHint = null;      // Players tab: the same for a late arrival
let alertStatus = 'wait'; // this phone's push alert state, see push.status(); 'wait' until that's known
let alertBusy = false;

// ---------- Theme ----------
// The rules live in theme.js (loaded in <head> so there's no flash). Auto follows the phone when it
// switches light/dark on its own, otherwise it goes dark from sunset to sunrise.
let theme = window.ddTheme?.choice() || 'auto';
function applyTheme() { window.ddTheme?.apply(theme); }
// The same, melting from one to the other when it's a change you'd see.
function meltTheme(also = () => {}) {
  const dark = document.documentElement.dataset.theme === 'dark';
  if (!window.ddTheme || ddTheme.isDark(theme) === dark) { applyTheme(); also(); } else melt(() => { applyTheme(); also(); });
}
function setTheme(t) { theme = t; try { localStorage.setItem(THEME_KEY, t); } catch {} meltTheme(renderSheet); }
// Small, Normal or Large text, also per phone and set in theme.js before the first paint.
let textSize = window.ddTheme?.textSize() || 'normal';
function setTextSize(t) {
  if (t === textSize) return;
  textSize = t; try { localStorage.setItem(TEXT_KEY, t); } catch {}
  refade([$('#sheet .wrap'), $('#view')], () => { window.ddTheme?.applyText(t); renderSheet(); });
}
window.ddTheme?.darkQuery.addEventListener?.('change', () => meltTheme());
// Re-check every minute and when the app comes back to the screen, so it flips at sunset while open.
setInterval(() => meltTheme(), 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) applyTheme(); });
applyTheme();
function autoHint() {
  const info = window.ddTheme?.autoInfo();
  if (!info) return '';
  if (info.source === 'phone') return 'Auto follows your phone, since it switches light and dark on its own.';
  if (!info.rise) return 'Auto goes dark from sunset to sunrise.';
  const t = d => d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return `Auto goes dark from sunset to sunrise (sunset ${t(info.set)}, sunrise ${t(info.rise)} today). If your phone switches on its own, Auto follows it instead.`;
}

// ---------- Names ----------
// Two names are the same player if they match ignoring capitals and extra spaces ("mike  b" = "Mike B").
const sameName = (a, b) => normName(a) === normName(b);
function normName(n) { return String(n ?? '').trim().replace(/\s+/g, ' ').toLowerCase(); }
// Same first name, and nothing after it that differs: "Tom" is close to "Tom P", "Tom P" to "Tom Parker", not to "Tom B".
function similar(a, b) {
  const x = normName(a).split(' '), y = normName(b).split(' ');
  return !!x[0] && x[0] === y[0] && x.slice(0, y.length).every((w, i) => w.startsWith(y[i]) || y[i].startsWith(w));
}
const dupeMsg = n => `There's already a ${n}. If this is someone else, add a last initial, like “${n} B”.`;
function shortDate(d) {
  if (!d) return '';
  const t = today();
  if (d === t) return 'Today';
  const dt = dayDate(d);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(d.slice(0, 4) !== t.slice(0, 4) ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(dt);
}

const name = id => S?.players?.[id]?.name ?? '?';
const activeIds = s => Object.entries(s.players).filter(([, p]) => p.active).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
const isScored = g => g.score && Number.isInteger(g.score.a) && Number.isInteger(g.score.b);
// Finished one way or the other: scored, or skipped (it doesn't count for anyone).
const isDone = g => isScored(g) || g.skipped === true;
const currentIndex = rounds => { const i = rounds.findIndex(r => r.games.some(g => !isDone(g))); return i === -1 ? rounds.length : i; };
const anyScore = rounds => rounds.some(r => r.games.some(isDone));

function defaultRounds(n, courts) {
  if (n < 4) return 4;
  // About one round per player, capped so nobody has to repeat a partner, and at 12 for a sensible day.
  const playing = Math.min(courts, Math.floor(n / 4)) * 4;
  return Math.max(3, Math.min(n, Math.floor((n * (n - 1)) / playing), 12));
}

// ---------- Scheduling ----------
// With more than FIXED_SIT_ABOVE here, these players always sit out one set round and play
// every other round (round numbers start at 1). With that many or fewer, everyone rotates normally.
const FIXED_SIT_ROUND = { 'jay a': 7 };
const FIXED_SIT_ABOVE = 8;
const fixedSits = s => activeIds(s).length <= FIXED_SIT_ABOVE ? {} : Object.fromEntries(Object.entries(s.players)
  .filter(([, p]) => FIXED_SIT_ROUND[normName(p.name)])
  .map(([id, p]) => [id, FIXED_SIT_ROUND[normName(p.name)] - 1]));
const seats = r => ({ games: r.games.map(g => ({ a: g.a, b: g.b })), byes: r.byes }); // what the planner needs to know of a round
const rotation = s => Math.max(LOOKAHEAD + 1, defaultRounds(activeIds(s).length, s.courts));
const freshRounds = plan => plan.map(r => ({ games: r.games.map(g => ({ ...g, score: null })), byes: r.byes }));

// Each of these works out which rounds stay and what the planner should add after them. `params` is null when
// there's nothing to plan (fewer than 4 players here).
// replanJob keeps rounds already on court and re-plans the rest for whoever is here now. The round on court only
// changes when someone asks for it (includeCurrent), never because a player came, left or a court was added.
function replanJob(s, { includeCurrent = false } = {}) {
  const rounds = s.rounds;
  let keep = currentIndex(rounds);
  const cur = rounds[keep];
  if (cur && !(includeCurrent && !cur.games.some(isDone))) keep += 1; // current round stays on court
  const locked = rounds.slice(0, keep);
  const players = activeIds(s);
  // If someone left mid-round, swap a sitting player into their unscored game.
  const ci = currentIndex(locked);
  if (locked[ci]) patchLeavers(s, locked[ci], players);
  // Plan one full rotation ahead; more rounds get added as play goes on.
  return { keep: locked, params: players.length >= 4
    ? { players, courts: s.courts, count: rotation(s), history: locked.map(seats), fixedSits: fixedSits(s) } : null };
}
// extendJob: rounds never run out. When few upcoming rounds are left, add another rotation.
function extendJob(s) {
  const players = activeIds(s);
  if (players.length < 4 || s.rounds.length - currentIndex(s.rounds) - 1 >= LOOKAHEAD) return undefined;
  return { keep: s.rounds, params: { players, courts: s.courts, count: rotation(s), history: s.rounds.map(seats), fixedSits: fixedSits(s) } };
}

// The planner thinks for about a third of a second, so it runs in a worker (planner.js) and the screen stays smooth.
// If a phone can't run the worker, the same code runs here instead.
const planner = { worker: null, broken: typeof Worker === 'undefined', next: 1, waiting: new Map() };
function planHere(params) { return planRounds({ ...params, seed: Date.now() }); }
function plannerFailed() {
  planner.broken = true;
  planner.worker?.terminate();
  planner.worker = null;
  for (const w of [...planner.waiting.values()]) w.fallback();
}
function planAway(params) {
  if (planner.broken) return Promise.resolve().then(() => planHere(params));
  return new Promise((resolve, reject) => {
    const id = planner.next++;
    const settle = fn => { clearTimeout(timer); planner.waiting.delete(id); try { resolve(fn()); } catch (e) { reject(e); } };
    const timer = setTimeout(plannerFailed, 5000);
    planner.waiting.set(id, { done: plan => settle(() => plan), fallback: () => settle(() => planHere(params)) });
    try {
      if (!planner.worker) {
        planner.worker = new Worker(new URL('./planner.js?v=1', import.meta.url), { type: 'module' });
        planner.worker.onmessage = e => { const w = planner.waiting.get(e.data.id); if (e.data.plan) w?.done(e.data.plan); else w?.fallback(); };
        planner.worker.onerror = plannerFailed;
      }
      planner.worker.postMessage({ id, params: { ...params, seed: Date.now() } });
    } catch { plannerFailed(); }
  });
}

// Change the game and plan its rounds. `change` edits the game in place (and must be safe to run twice);
// `job` is one of the two above. The plan is made ahead from this phone's copy, then saved only if the game is
// still the way it was planned for. If someone else got in first, plan again from the newer game.
async function changeRounds(change, job) {
  const id = gameId; // planning takes a moment, and this must land on the game it was meant for
  let base = structuredClone(S);
  for (let attempt = 1; base; attempt++) {
    change(base);
    const planned = job(base);
    if (!planned) return;
    const key = JSON.stringify(planned.params);
    const plan = planned.params ? await planAway(planned.params) : [];
    let newer = null;
    await store.transact(`games/${id}`, cur => {
      newer = null;
      const s = normalize(cur);
      if (!s || s.day !== today()) return undefined;
      const before = structuredClone(s);
      change(s);
      const now = job(s);
      if (!now) return undefined;
      if (JSON.stringify(now.params) !== key && attempt < 3) { newer = before; return undefined; }
      const add = JSON.stringify(now.params) === key ? plan : now.params ? planHere(now.params) : [];
      s.rounds = [...now.keep, ...freshRounds(add)];
      return s;
    });
    base = newer;
  }
}

let extending = false;
function extendSoon() {
  if (extending || !S || !liveSeen || S.rounds.length - currentIndex(S.rounds) - 1 >= LOOKAHEAD) return;
  if (!canManage()) return;
  extending = true;
  changeRounds(() => {}, extendJob).catch(() => {}).finally(() => { extending = false; });
}

function patchLeavers(s, round, activeList) {
  const here = new Set(activeList), fixed = fixedSits(s);
  for (const g of round.games) {
    if (isDone(g)) continue;
    for (const side of ['a', 'b']) {
      g[side] = g[side].map(p => {
        if (here.has(p)) return p;
        // Someone sitting out steps in, or a player who just arrived and has no spot this round.
        // Prefer not to pull in someone whose sit-out round is fixed.
        const playing = new Set(round.games.flatMap(x => [...x.a, ...x.b]));
        const spare = [...round.byes, ...activeList].filter(b => here.has(b) && !playing.has(b));
        const sub = spare.find(b => !(b in fixed)) ?? spare[0];
        if (!sub) return p;
        round.byes = round.byes.filter(b => b !== sub).concat(p);
        return sub;
      });
    }
  }
}

// ---------- Stats ----------
function computeStats(s) {
  const st = {};
  for (const id of Object.keys(s.players)) st[id] = { id, w: 0, l: 0, pf: 0, pa: 0, gp: 0, sits: 0, streak: 0, best: 0, games: [] };
  let biggest = null;
  s.rounds.forEach((r, ri) => {
    for (const p of r.byes) if (st[p] && ri < currentIndex(s.rounds)) st[p].sits++;
    r.games.forEach(g => {
      if (!isScored(g) || g.score.a === g.score.b) return; // a tie (from before they were blocked) counts for nobody
      const { a, b } = g.score;
      const aWon = a > b;
      for (const [team, mine, theirs, won] of [[g.a, a, b, aWon], [g.b, b, a, !aWon]]) {
        for (const p of team) {
          const x = st[p]; if (!x) continue;
          x.gp++; x.pf += mine; x.pa += theirs;
          x.games.push({ won, mine, theirs, partner: team.find(q => q !== p), opps: team === g.a ? g.b : g.a });
          if (won) { x.w++; x.streak++; x.best = Math.max(x.best, x.streak); } else { x.l++; x.streak = 0; }
        }
      }
      const margin = Math.abs(a - b);
      if (!biggest || margin > biggest.margin) biggest = { margin, win: aWon ? g.a : g.b, a: Math.max(a, b), b: Math.min(a, b), round: ri + 1 };
    });
  });
  const rows = Object.values(st).map(x => ({ ...x, diff: x.pf - x.pa, pct: x.gp ? x.w / x.gp : 0 }));
  rows.sort((x, y) => y.pct - x.pct || y.diff - x.diff || y.w - x.w || x.gp - y.gp || name(x.id).localeCompare(name(y.id)));
  const played = rows.filter(r => r.gp > 0);
  const streak = [...played].sort((x, y) => y.best - x.best)[0];
  const scorer = [...played].sort((x, y) => y.pf - x.pf)[0];
  return { rows, played, top: played[0] || null, streak, scorer, biggest, badges: computeBadges(rows, played) };
}

// Fun badges. Deliberately different from the highlight cards (hot streak, most points, biggest win).
const BADGES = [
  { id: 'undefeated', icon: '🛡️', name: 'Undefeated', tone: 'green', desc: 'Played 3+ games and hasn\'t lost one' },
  { id: 'comeback', icon: '🔥', name: 'Comeback Kid', tone: 'red', desc: 'Lost two in a row, then bounced back with a win' },
  { id: 'slayer', icon: '⚔️', name: 'Giant Slayer', tone: 'mustard', desc: 'Beat the player at the top of the leaderboard' },
  { id: 'overtime', icon: '⏱️', name: 'Overtime Hero', tone: 'tan', desc: 'Won a game that went past 11' },
  { id: 'nailbiter', icon: '😬', name: 'Nail-Biter', tone: 'mustard', desc: 'Won two or more games by just 2 points' },
  { id: 'wall', icon: '🧱', name: 'Brick Wall', tone: 'green', desc: 'Fewest points allowed per game (3+ games)' },
  { id: 'butterfly', icon: '🦋', name: 'Social Butterfly', tone: 'tan', desc: 'Won with the most different partners' },
  { id: 'pickled', icon: '🥒', name: 'Pickled \'Em', tone: 'green', desc: 'Won a game 11-0' },
  { id: 'soclose', icon: '🫠', name: 'So Close', tone: 'red', desc: 'Lost two or more games by just 2 points' },
];
const BADGE_BY_ID = Object.fromEntries(BADGES.map(b => [b.id, b]));

function computeBadges(rows, played) {
  const earned = {}; // badge id -> [player ids]
  const give = (id, p) => (earned[id] ??= []).push(p);
  const leader = played[0];
  // Only the clear leader counts as the giant, and only once they have a record worth slaying.
  const giant = leader && leader.gp >= 2 && (!played[1] || played[1].pct < leader.pct || played[1].diff < leader.diff) ? leader.id : null;
  for (const r of played) {
    const g = r.games;
    if (g.length >= 3 && r.l === 0) give('undefeated', r.id);
    if (g.some((x, i) => x.won && i >= 2 && !g[i - 1].won && !g[i - 2].won)) give('comeback', r.id);
    if (giant && r.id !== giant && g.some(x => x.won && x.opps.includes(giant))) give('slayer', r.id);
    if (g.some(x => x.won && x.mine > 11)) give('overtime', r.id);
    if (g.filter(x => x.won && x.mine - x.theirs === 2).length >= 2) give('nailbiter', r.id);
    if (g.some(x => x.won && x.mine === 11 && x.theirs === 0)) give('pickled', r.id);
    if (g.filter(x => !x.won && x.theirs - x.mine === 2).length >= 2) give('soclose', r.id);
  }
  const best = (list, score, min) => {
    const vals = list.map(r => [r.id, score(r)]).filter(([, v]) => v != null && v >= min);
    if (!vals.length) return [];
    const top = Math.max(...vals.map(([, v]) => v));
    const winners = vals.filter(([, v]) => v === top).map(([id]) => id);
    return winners.length <= 2 ? winners : []; // a five-way tie isn't much of a badge
  };
  best(played.filter(r => r.gp >= 3), r => -(r.pa / r.gp), -Infinity).forEach(id => give('wall', id));
  best(played, r => new Set(r.games.filter(x => x.won).map(x => x.partner)).size, 3).forEach(id => give('butterfly', id));
  return BADGES.filter(b => earned[b.id]).map(b => ({ ...b, who: earned[b.id] }));
}

// ---------- Rendering ----------
let shownView = null; // the screen last drawn, see render()
let shownHtml = null; // and exactly what was drawn, so an update that changes nothing visible costs nothing
const typing = () => { const el = document.activeElement; return !!el && (el.tagName === 'INPUT' || el.tagName === 'SELECT') && $('#view').contains(el); };

// While a finger is down, updates from other phones wait. Redrawing would swap out the button being pressed
// and the tap would be lost.
let pressing = false, pressEnd = null;
function pressOver() {
  clearTimeout(pressEnd);
  pressEnd = setTimeout(() => { pressing = false; if (pendingRender) render(); }, 60); // the click comes just after the finger lifts
}
document.addEventListener('pointerdown', () => { clearTimeout(pressEnd); pressing = true; }, { capture: true, passive: true });
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, pressOver, { capture: true, passive: true });
document.addEventListener('visibilitychange', pressOver);
// iPhones only show a button's pressed look when the page listens for touches.
document.body.addEventListener('touchstart', () => {}, { passive: true });
// Two quick taps are two taps, never a zoom. styles.css turns that zoom off (touch-action); this covers iPhones that
// zoom anyway. Pinching to zoom still works.
document.addEventListener('dblclick', e => { if (!e.target.closest('input, select')) e.preventDefault(); }, { passive: false });

let shownChip = null;
// How deep a screen is, so going in slides one way and coming back the other. The tabs count from left to right.
const depth = () => (screen ? { start: 1, plan: 1, here: 2, setup: 2, group: screen.from === 'here' ? 3 : 2 }[screen.kind] : { home: 0, live: 11, standings: 12, players: 13 }[tab]);
let shownDepth = 0;
let slides = true;        // off for one draw when the phone has already shown its own back animation
let returnTo = 0;         // how far down to be on the next screen, when coming back to one
function render(force = false) {
  if (!force && (pressing || typing() || spinning.size)) { pendingRender = true; return; }
  pendingRender = false;
  if (!gameId) tab = 'home';
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const n = todaysGames().length;
  $('#where').textContent = S ? `${offline ? 'Offline · ' : ''}${fullTitle(S)}` : gameId ? 'Loading…' : n ? `${n} game${n === 1 ? '' : 's'} today` : 'No game yet today';
  const meChip = $('#me-chip');
  const chip = `${GEAR}<span>${me ? esc(me) : 'Settings'}</span>`;
  if (chip !== shownChip) meChip.innerHTML = shownChip = chip;
  meChip.classList.toggle('sel', !!me);
  delete document.documentElement.dataset.boot;
  const v = $('#view');
  if (screen && S && tab !== 'home') screen = null;
  document.body.classList.toggle('focus', !!screen);
  document.body.classList.toggle('home', (!screen && tab === 'home') || screen?.kind === 'start');
  document.body.classList.toggle('nogame', !gameId);
  // A screen slides in when you arrive on it. After that only what changed is touched (smooth.js).
  const view = [gameId, screen?.kind, screen?.gid || screen?.id, tab].join('|');
  const same = view === shownView;
  const html = screen ? ({ start: viewStart, here: viewHere, group: viewGroup, setup: viewSetup, plan: viewPlan })[screen.kind]()
    : ({ home: viewHome, live: viewLive, standings: viewStandings, players: viewPlayers })[tab]();
  if (!same || html !== shownHtml) {
    if (same) patch(v, html);
    else if (shownView === null) patch(v, html, { move: false }); // the app has just opened: the logo is already up, so it stays
    else {
      enter(v, html, slides ? (depth() >= shownDepth ? 1 : -1) : 0, returnTo);
      returnTo = 0;
    }
    placeWheels();
  }
  shownView = view; shownHtml = html; shownDepth = depth();
  ddLines.show(); // the line under the name (lines.js)
  ddSun.show(); // the sun over the logo (sun.js)
  // Don't redraw a sheet while something is being typed in it.
  if (sheetState && sheetState.type !== 'newp' && sheetState.type !== 'paste' && !(sheetState.type === 'options' && document.activeElement?.id === 'game-rename') && document.activeElement?.id !== 'me-name') renderSheet();
  fitBottomBar();
  trackBack();
  askWhich();
}

// Whatever floats at the bottom (the Start button or the tabs) sits on its own layer over the page.
// Measure it and leave that much room under the page, so the last name always scrolls clear of it.
let barWatch = null, barEl = null;
function setBarRoom() {
  document.body.style.setProperty('--bar-h', `${barEl ? Math.ceil(barEl.getBoundingClientRect().height) : 0}px`);
}
function fitBottomBar() {
  const bar = [...document.querySelectorAll('.startbar, nav.tabs')].find(el => getComputedStyle(el).display !== 'none') || null;
  barEl = bar;
  setBarRoom();
  if (!window.ResizeObserver || bar === barWatch?.el) return;
  if (!barWatch) barWatch = new ResizeObserver(setBarRoom);
  barWatch.disconnect();
  barWatch.el = bar;
  if (bar) barWatch.observe(bar);
}

function teamNames(ids) { return ids.map(id => `<div>${nm(id)}</div>`).join(''); }

function gameCard(g, ri, gi, big = true) {
  const done = isScored(g);
  const aWin = done && g.score.a > g.score.b, bWin = done && g.score.b > g.score.a;
  const by = done ? [g.score.at && clock(g.score.at), g.score.by && esc(g.score.by)].filter(Boolean).join(' · ') : '';
  const status = unsent(ri, gi) ? '<span class="pill wait">Waiting for signal</span>' : g.skipped ? '<span class="pill">Skipped</span>' : done
    ? `${by ? `<span class="by">${by}</span>` : ''}<span class="pill final">✓ Final</span>`
    : '<span class="tap">Tap to enter score</span>';
  return `
  <button class="card game ${done ? 'done' : ''}" data-score="${ri}:${gi}" data-k="g${ri}:${gi}" aria-label="Court ${g.court} score">
    <div class="game-h"><span class="caps">Court ${g.court}</span><span class="game-m">${status}</span></div>
    <div class="team ${aWin ? 'win' : ''}"><span class="swatch"></span><div class="names">${teamNames(g.a)}</div><div class="pts" data-k="${done ? g.score.a : ''}">${done ? g.score.a : '–'}</div></div>
    <div class="team tb ${bWin ? 'win' : ''}"><span class="swatch"></span><div class="names">${teamNames(g.b)}</div><div class="pts" data-k="${done ? g.score.b : ''}">${done ? g.score.b : '–'}</div></div>
  </button>`;
}

const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
const CAL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M8 3v4M16 3v4"/></svg>';
const CLOCK = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
const LINK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>';
const GEAR = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';

// The day a group last played: the latest day any of its players played.
const groupLast = g => g.players.reduce((m, p) => (p.last && p.last > m ? p.last : m), '');
const AV_COLORS = ['var(--acc)', 'var(--tan)', 'var(--mustard)', 'var(--green)'];
const initial = n => (Array.from(n.trim())[0] || '?').toUpperCase();

// One group on the Start a game page: name, place, when it last played, and who's in it.
function groupCard(g) {
  const ps = sortedPlayers(g);
  const last = groupLast(g);
  const when = last ? (shortDate(last) === 'Today' ? 'played today' : `last played ${shortDate(last)}`) : '';
  const meta = [g.place && !sameName(g.place, g.name) ? g.place : '', when].filter(Boolean).join(' · ') || `${g.courts} court${g.courts === 1 ? '' : 's'}`;
  const shown = ps.slice(0, 4);
  const more = ps.length - shown.length;
  const who = ps.length ? `${shown.map(p => esc(p.name)).join(', ')}${more ? ` +${more}` : ''}` : 'No one in it yet';
  return `<button class="card gcard" data-group-start="${esc(g.id)}" aria-label="Start a game with ${esc(g.name)}">
    <span class="gcard-top"><span class="t"><span class="gname">${esc(g.name)}</span><span class="xs muted">${esc(meta)}</span></span><span class="go">${PLAY}</span></span>
    <span class="gcard-who">${shown.length ? `<span class="avs" aria-hidden="true">${shown.map((p, i) => `<i style="background:${AV_COLORS[i % 4]}">${esc(initial(p.name))}</i>`).join('')}</span>` : ''}<span class="xs muted">${who}</span></span>
  </button>`;
}

// A game running today, as one compact row on the home screen.
function liveRow(g) {
  const players = Object.values(g.players);
  const here = players.filter(p => p.active !== false).length;
  const ci = currentIndex(g.rounds);
  const mineHere = me && players.some(p => sameName(p.name, me));
  const place = gamePlace(g);
  const bits = [`Round ${Math.min(ci + 1, Math.max(g.rounds.length, 1))}`, `${here} players`];
  // You're in it: say so. Following it on this phone without playing: you're watching.
  const tag = mineHere ? '<span class="pill green">You\'re playing</span>' : g.id === gameId ? '<span class="pill">Watching</span>' : '';
  return `<button class="row" data-open="${esc(g.id)}">
    <span class="live" aria-hidden="true"><i></i></span>
    <span class="t"><span class="b">${esc(gameTitle(g))}</span>${place ? `<span class="at">${esc(place)}</span>` : ''}<span class="xs muted">${esc(bits.join(' · '))}</span></span>
    ${tag || `<span class="chev">${CHEVRON}</span>`}
  </button>`;
}

// A scheduled game, as one row under Coming up.
function planRow(g) {
  const n = Object.keys(g.players).length, place = gamePlace(g);
  const mineHere = me && Object.values(g.players).some(p => sameName(p.name, me));
  return `<button class="row" data-plan="${esc(g.id)}">
    <span class="ic">${CAL}</span>
    <span class="t"><span class="b">${esc(gameTitle(g))}</span>${place ? `<span class="at">${esc(place)}</span>` : ''}<span class="xs muted dots"><b>${esc(dayLabel(g.day))}</b>${g.time ? `<b>${esc(timeLabel(g.time))}</b>` : ''}<span>${n}&nbsp;player${n === 1 ? '' : 's'}</span></span></span>
    ${mineHere ? '<span class="pill green">You\'re in</span>' : `<span class="chev">${CHEVRON}</span>`}
  </button>`;
}

// A scheduled game's own page: when, where and who's coming. The organizer changes, starts or cancels it here.
function viewPlan() {
  const back = `<div class="topbar"><button class="back" data-act="back">${BACK}Back</button></div>`;
  const g = planById(screen.id);
  if (!g) return `${back}<div class="empty"><div class="lg b">This game isn't scheduled anymore</div><p class="muted">The organizer may have cancelled it.</p></div>`;
  const ps = Object.values(g.players).sort((a, b) => a.order - b.order);
  const org = isOrganizer(g), isToday = g.day === today();
  const who = g.host ? esc(g.host) : 'the organizer';
  const facts = [['When', whenText(g)], ['Place', g.location || 'No place'], ['Courts', g.courts], ['Games', `To 11 · win by ${winByOf(g)}`]];
  return `
  ${back}
  <div class="hero tight"><div><div class="caps">Scheduled game</div><div class="xl b plan-title" style="margin-top:8px">${esc(gameTitle(g))}</div></div></div>
  <section class="card facts">${facts.map(([k, v]) => `<div><span class="muted">${k}</span><span class="b">${esc(v)}</span></div>`).join('')}</section>
  <section class="stack">
    ${org ? `${isToday ? `<button class="btn" data-act="plan-start">Who's here? Start it</button>` : ''}
    <button class="btn plain" data-act="plan-share">Share</button>
    <button class="btn plain" data-act="plan-edit">Change day, place or players</button>`
    : '<button class="btn plain" data-act="plan-share">Share</button>'}
    <p class="xs muted" style="margin:10px 4px 0">${org
    ? isToday ? 'Tick who showed up, then start. The rounds are made for whoever is here.' : `On the day, open this game, tick who showed up and start it. Only this phone can change or start it.`
    : `To change anything, ask ${who}. The rounds show up here once they start the game.`}</p>
  </section>
  <section>
    <div class="sec-h"><span class="caps">Coming so far · ${ps.length}</span></div>
    <div class="chips">${ps.map(p => {
      const n = me && sameName(p.name, me) ? `<span class="me-name">${esc(p.name)}</span>` : esc(p.name);
      return org ? `<button class="chip sit out" data-k="${esc(p.name)}" data-plan-out="${esc(p.name)}" aria-label="Take ${esc(p.name)} out">${n}<i aria-hidden="true">✕</i></button>` : `<span class="chip sit" data-k="${esc(p.name)}">${n}</span>`;
    }).join('')}</div>
    ${org ? '<p class="xs muted" style="margin:10px 4px 0">Tap a name to take them out.</p>' : ''}
    ${org ? planAdd(g) : ''}
  </section>
  ${org ? '<button class="btn soft end-day" data-act="plan-cancel">Cancel this game</button>' : ''}`;
}

// Adding someone to a scheduled game, right on its page. Each one is saved as soon as it's added.
function planAdd(g) {
  const grp = g.group && findGroup(g.group);
  const notIn = grp ? sortedPlayers(grp).filter(p => !inPlan(g, p.name)) : [];
  return `<label class="caps" for="plan-name" style="margin-top:22px">Someone else joining?</label>
    <form class="field" data-form="plan-add"><input id="plan-name" name="n" placeholder="Add a name" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${planHint ? `<p class="hint warn" role="alert">${esc(dupeMsg(planHint))}</p>` : ''}
    ${notIn.length ? `<div class="chips" style="margin-top:14px">${notIn.map(p => `<button class="chip big" data-k="${esc(p.name)}" data-plan-add="${esc(p.name)}">+ ${esc(p.name)}</button>`).join('')}</div>` : ''}
    <p class="xs muted" style="margin:10px 4px 0">Saved right away, for this game only.</p>`;
}
const inPlan = (g, n) => Object.values(g.players).find(p => sameName(p.name, n));
function addToPlan(id, names) {
  const g = planById(id);
  if (!g || !isOrganizer(g) || !names.length) return;
  let order = Math.max(-1, ...Object.values(g.players).map(p => p.order)) + 1;
  const add = Object.fromEntries(names.map(n => [uid() + order, { name: n, active: true, order: order++ }]));
  const before = structuredClone(games[id]);
  Object.assign(games[id].players, add);
  render(true);
  const total = Object.keys(games[id].players).length;
  slowNote(store.update(`games/${id}/players`, add)).then(() => toast(`${names.join(', ')} added. ${total} coming`))
    .catch(e => { console.error(e); if (games[id]) games[id] = before; render(true); toast(SAVE_FAILED); });
}

// Taking someone out, saved at once too. Someone from the group is one tap away below if it was a mistake.
function takeFromPlan(id, n) {
  const g = planById(id);
  if (!g || !isOrganizer(g)) return;
  const pid = Object.keys(g.players).find(k => sameName(g.players[k].name, n));
  if (!pid) return;
  if (Object.keys(g.players).length < 2) return toast('A game needs at least one player. To drop it, tap Cancel this game.');
  planHint = null;
  const before = structuredClone(games[id]);
  delete games[id].players[pid];
  render(true);
  const total = Object.keys(games[id].players).length;
  slowNote(store.update(`games/${id}/players`, { [pid]: null })).then(() => toast(`${n} is out. ${total} coming`))
    .catch(e => { console.error(e); if (games[id]) games[id] = before; render(true); toast(SAVE_FAILED); });
}

// The logo, name and dedication live in index.html so they show before this file has loaded.
const HOME_HERO = (() => { const el = document.querySelector('.home-hero').cloneNode(true); el.querySelector('script')?.remove(); el.querySelector('.dedication').textContent = ''; el.querySelector('.sun').textContent = ''; return el.outerHTML; })();
// The same block with its two buttons, one on each side of the logo: alerts, and settings with your name.
const homeHero = () => HOME_HERO.replace('<div class="hero-btns"></div>', () => `<div class="hero-btns">${bellButton()}<button class="set-btn" data-act="who" aria-label="Settings">${GEAR}<span>${me ? esc(me) : 'Settings'}</span></button></div>`);

// Home: the logo with the sun over it (sun.js), which presses in and shows the app's QR code, Start a game and Schedule buttons, then any games running today
// and any coming up. Your groups are on the Start a game page.
function viewHome() {
  const list = todaysGames().sort((a, b) => (b.id === gameId) - (a.id === gameId));
  const live = list.length ? `<section class="home-live" data-k="live">
    <div class="sec-h"><span class="caps live-h"><i class="dot on"></i>Live now</span></div>
    <div class="card rows">${list.map(liveRow).join('')}</div></section>` : '';
  const plans = plannedGames();
  const soon = plans.length ? `<section class="home-live" data-k="soon">
    <div class="sec-h"><span class="caps">Coming up</span></div>
    <div class="card rows">${plans.map(planRow).join('')}</div></section>` : '';
  return `
  ${homeHero()}
  <button class="btn home-go" data-act="start-page">${PLAY}Start a game</button>
  <button class="linkbtn plan-link" data-act="schedule-page">${CAL}Schedule one for later</button>
  ${live}
  ${soon}`;
}

// Start a game: your groups, a one-off game, and adding a group someone shared.
function viewStart() {
  const empty = `<button class="card gcard gcard-empty" data-act="group-new"><span class="gname">Make your first group</span><span class="xs muted">A group remembers your crew, so starting a game is just ticking who's here.</span></button>`;
  return `
  <div class="topbar"><button class="back" data-act="back">${BACK}Back</button></div>
  <div class="hero tight"><div class="xl b">${screen.later ? 'Schedule a game' : 'Start a game'}</div></div>
  <section>
    <div class="sec-h center-h"><span class="caps">Your groups</span>${groups.length ? '<button class="chip add" data-act="group-new">+ New group</button>' : ''}</div>
    <div class="gcards">${groups.length ? groups.map(groupCard).join('') : empty}</div>
  </section>
  <section>
    <div class="sec-h"><span class="caps">No group</span></div>
    <div class="card rows"><button class="row" data-act="new-game"><span class="ic">${PENCIL}</span><span class="t"><span class="b">One-off game</span><span class="xs muted">Type the names for ${screen.later ? 'this game' : 'today'} only</span></span><span class="chev">${CHEVRON}</span></button></div>
  </section>
  <button class="linkbtn shared-link" data-act="group-paste">${LINK}Add a group someone shared with you</button>`;
}

// Before a game: pick who's here from the group. The tabs are hidden so there's nothing to tap by mistake.
function viewHere() {
  const g = findGroup(screen.gid);
  if (!g) { screen = null; return viewHome(); }
  const n = draft.names.length;
  const picked = new Set(draft.names.map(normName));
  const extra = draft.names.filter(x => !inGroup(g, x)).map(x => ({ name: x, isNew: true }));
  const list = [...extra, ...sortedPlayers(g)];
  const f = normName(hereFilter);
  const courtsTxt = `${draft.courts} court${draft.courts === 1 ? '' : 's'}`;
  const meta = p => {
    if (p.isNew) return later ? 'New' : 'New today';
    if (!p.last) return 'Hasn\'t played yet';
    const d = shortDate(p.last);
    return d === 'Today' ? 'Played today' : `Last played ${d}`;
  };
  const later = draft.when === 'later';
  const used = Math.min(draft.courts, Math.floor(n / 4)), sits = n - used * 4;
  const sub = later ? 'Not sure who yet? Tick who you know. You can change it any time.' : n < 4 ? 'You need at least 4 to start.'
    : `${used} court${used === 1 ? '' : 's'} in use · ${sits ? `${sits} sit${sits === 1 ? 's' : ''} out each round` : 'everyone plays every round'}`;
  return `
  <div class="topbar"><button class="back" data-act="back">${BACK}Back</button><button class="back" data-group-edit="${esc(g.id)}">Edit group</button></div>
  <div class="hero tight"><div><div class="xl b">${later ? 'Who\'s coming?' : 'Who\'s here?'}</div><div class="muted" style="margin-top:6px">${esc(g.name)} · ${g.players.length} player${g.players.length === 1 ? '' : 's'}</div></div></div>
  ${nameField()}
  ${whenField()}
  <section class="card sum">
    <div class="sum-row"><span class="sum-k">Place</span><span class="sum-v">${esc(draft.location || 'No place')}<span class="xs muted sum-sub">${courtsTxt} · win by ${draft.winBy}</span></span><button class="linkbtn" data-act="place-toggle">${placeOpen ? 'Done' : 'Change'}</button></div>
    ${placeOpen ? `<div class="place-pick">
      <label class="caps">Where</label>
      ${placeSelect(draft.location, 'draft')}
      ${homeHint(draft.location)}
      <label class="caps" style="margin-top:16px">Courts</label>
      <div class="seg">${[1, 2, 3, 4].map(c => `<button data-courts="${c}" class="${draft.courts === c ? 'on' : ''}" aria-label="${c} court${c > 1 ? 's' : ''}">${c}</button>`).join('')}</div>
      <label class="caps" style="margin-top:16px">Games to 11</label>
      ${winBySeg(draft.winBy)}
    </div>` : ''}
  </section>
  <section>
    <div class="sec-h"><span class="caps">Tap everyone who's playing · ${n}</span>${n ? '<span class="links"><button data-act="none-in">Clear</button></span>' : ''}</div>
    <div class="field"><input type="search" data-filter value="${esc(hereFilter)}" placeholder="Find a name" aria-label="Find a name" autocomplete="off" enterkeyhint="search"><button class="btn plain add-green" data-act="newp">+ New</button></div>
    ${list.length ? `<div class="card roster here-list" style="margin-top:14px"><ul class="plist">${list.map(p => {
      const on = picked.has(normName(p.name));
      const hide = f && !normName(p.name).includes(f);
      return `<li class="${on ? 'in' : ''}" data-n="${esc(normName(p.name))}"${hide ? ' hidden' : ''}><button class="pick" data-pick="${esc(p.name)}" aria-pressed="${on}"><span class="tick" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span><span class="nm">${esc(p.name)}<div class="xs muted meta">${meta(p)}</div></span></button></li>`;
    }).join('')}</ul></div>` : '<div class="note" style="margin-top:14px">Nobody in this group yet. Tap <b>+ New</b> to add whoever is here.</div>'}
  </section>
  <div class="startbar"><div class="wrap">
    ${startButton(n, 'Tick')}
    <p class="xs muted">${sub}</p>
  </div></div>`;
}

// A group's own page: name, usual place and courts, who's in it, send a copy, delete.
function viewGroup() {
  const g = findGroup(screen.gid);
  if (!g) { screen = null; return viewHome(); }
  const n = g.players.length;
  return `
  <div class="topbar"><button class="back" data-act="back">${BACK}Back</button></div>
  <div class="hero tight"><div><div class="caps">${screen.isNew ? 'New group' : 'Group'}</div><div class="xl b" style="margin-top:8px">${esc(g.name || 'New group')}</div></div></div>
  <section>
    <label class="caps" for="grp-name">Group name</label>
    <div class="field"><input id="grp-name" data-group-name value="${esc(g.name)}" maxlength="${COURT_MAX}" placeholder="Like “Barney Farms” or “Tuesday crew”" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
  </section>
  <section>
    <label class="caps">Usual place</label>
    ${placeSelect(g.place, 'group')}
    ${homeHint(g.place)}
  </section>
  <section>
    <label class="caps">Usual courts</label>
    <div class="seg">${[1, 2, 3, 4].map(c => `<button data-gcourts="${c}" class="${g.courts === c ? 'on' : ''}" aria-label="${c} court${c > 1 ? 's' : ''}">${c}</button>`).join('')}</div>
  </section>
  <section>
    <label class="caps">Games to 11</label>
    ${winBySeg(g.winBy, 'gwin-by')}
  </section>
  <section>
    <label class="caps" for="grp-add">Players · ${n}</label>
    <form class="field" data-form="group-add"><input id="grp-add" name="n" placeholder="${n ? 'Add a name' : 'Add a name (or paste a list)'}" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${groupHint ? `<p class="hint warn" role="alert">${esc(groupHint)}</p>` : ''}
    ${n ? `<div class="card grp-list" style="margin-top:12px"><ul class="plist">${[...g.players].sort((a, b) => a.name.localeCompare(b.name)).map(p => `<li data-k="${esc(normName(p.name))}"><span class="nm">${esc(p.name)}</span><button class="rm" data-grm="${esc(p.name)}" aria-label="Remove ${esc(p.name)} from the group">Remove</button></li>`).join('')}</ul></div>`
      : '<p class="xs muted" style="margin:8px 4px 0">Add everyone who ever plays with this crew. On game day you just tick who showed up.</p>'}
  </section>
  <section class="stack">
    <button class="btn" data-act="back">Done</button>
    ${n && g.name ? `<button class="btn plain" data-act="group-share">Send a copy to a helper</button>
    <p class="xs muted" style="margin:0 4px">Sends a link. Opening it adds this group to their phone, so they can run a game when you can't. Later changes aren't sent, so send a new copy if you add people.</p>` : ''}
    <button class="btn soft" data-act="group-del">Delete this group</button>
  </section>`;
}

function viewLive() {
  if (!S) return gameId ? loading() : viewHome();
  const rounds = S.rounds;
  if (!rounds.length && activeIds(S).length >= 4) return '<div class="empty"><div class="lg b">Setting up the rounds…</div></div>';
  if (!rounds.length) return `<div class="note">Add at least 4 players to build rounds.</div>`;
  const ci = Math.min(currentIndex(rounds), rounds.length - 1);
  const r = rounds[ci];
  const upcoming = rounds.slice(ci + 1).map((x, k) => roundCard(x, ci + 1 + k, 'next')).join('');
  const done = rounds.slice(0, ci).map((x, k) => roundCard(x, k, 'past')).reverse().join('');
  const mine = me && r.games.find(g => [...g.a, ...g.b].some(isMe));
  const myLine = !me ? `<button class="note my-line" data-act="who">Tap to pick your name, so your games stand out. Your phone remembers it.</button>`
    : mine ? `<div class="note my-line">${esc(me)}, you're on <b>Court ${mine.court}</b> this round.</div>`
    : r.byes.some(isMe) ? `<div class="note my-line">${esc(me)}, you're sitting out this round.</div>` : '';
  // A full rotation is the natural finish line. From then on the organizer has a small End button on the sitting-out
  // line (centered under the courts when nobody sits). Until then it's the button at the very bottom.
  const small = isOrganizer() && rotationDone(rounds);
  const endSmall = small ? '<button class="chip ghost end-chip" data-act="end" aria-label="End the day">End</button>' : '';
  const endBtn = isOrganizer() && !small ? '<button class="btn soft end-day" data-act="end">End the day</button>' : '';
  return `
  ${roundTools()}
  <div class="round-now"><span class="n">Round <b>${ci + 1}</b></span><span class="live caps"><i></i>Live</span></div>
  ${myLine}
  <section class="courts-now">${r.games.map((g, gi) => gameCard(g, ci, gi)).join('')}</section>
  ${r.byes.length || endSmall ? `<section data-k="sit">${r.byes.length ? '<div class="sec-h"><span class="caps">Sitting out</span></div>' : ''}<div class="sit-row">${r.byes.length ? `<div class="chips">${r.byes.map(p => `<span class="chip sit" data-k="${ci}:${esc(p)}">${nm(p)}</span>`).join('')}</div>` : ''}${endSmall}</div></section>` : ''}
  ${upcoming ? `<section data-k="next"><div class="sec-h"><span class="caps">Coming up</span><span class="xs muted">Changes if someone joins or leaves</span></div><div class="stack">${upcoming}</div></section>` : ''}
  ${done ? `<section data-k="past"><div class="sec-h"><span class="caps">Finished</span><span class="xs muted">Tap a game to fix its score</span></div><div class="stack">${done}</div></section>` : ''}
  ${endBtn}`;
}

// Has everyone had a full turn? Remembered per game, so the End button stays put when a late arrival makes the
// rotation longer or a score is cleared. Starting over begins again.
const ROTATION_KEY = 'dinkduck.rotationDone';
function rotationDone(rounds) {
  const key = `${gameId}:${S.createdAt}`;
  try { if (localStorage.getItem(ROTATION_KEY) === key) return true; } catch {}
  if (currentIndex(rounds) < defaultRounds(activeIds(S).length, S.courts)) return false;
  try { localStorage.setItem(ROTATION_KEY, key); } catch {}
  return true;
}

// One line above the round: win by 2 or 1 (anyone who can edit flips it), Game options and Share.
// Where the words don't all fit, Share and then Options show just their icon (styles.css).
function roundTools() {
  const w = winByOf(S);
  const seg = canManage()
    ? `<div class="seg short" role="group" aria-label="Games to 11">${[2, 1].map(x => `<button data-live-win-by="${x}" class="${w === x ? 'on' : ''}">Win by ${x}</button>`).join('')}</div>`
    : `<span class="pill">To 11 · win by ${w}</span>`;
  const opts = canManage() ? `<button class="chip ghost opts" data-act="options" aria-label="Game options"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg><span>Options</span></button>` : '';
  return `<div class="round-tools">${seg}${opts}${SHARE_CHIP}</div>`;
}

// Compact round card used for upcoming and finished rounds.
function roundCard(r, ri, kind) {
  return `
    <div class="card round ${kind}" data-k="${kind}${ri}">
      <div class="round-h"><span class="b">Round ${ri + 1}</span>${r.byes.length ? `<span class="xs muted">Sitting out: <b>${r.byes.map(nm).join(', ')}</b></span>` : ''}</div>
      ${r.games.map((g, gi) => {
        const done = isScored(g);
        const aw = done && g.score.a > g.score.b, bw = done && g.score.b > g.score.a;
        const inner = `
          <span class="xs muted" style="width:24px">C${g.court}</span>
          <span class="t"><div class="${aw ? 'w' : ''}">${g.a.map(nm).join(' & ')}</div><div class="${bw ? 'w' : ''}">${g.b.map(nm).join(' & ')}</div></span>
          <span class="sc">${done ? `${g.score.a}<br>${g.score.b}` : `<span class="muted xs">${unsent(ri, gi) ? 'Waiting' : g.skipped ? 'Skipped' : 'vs'}</span>`}</span>`;
        return kind === 'past' ? `<button class="mini" data-score="${ri}:${gi}">${inner}</button>` : `<div class="mini">${inner}</div>`;
      }).join('')}
    </div>`;
}

const loading = () => `<div class="empty"><div class="lg b">Loading game…</div></div>`;
const SHARE_CHIP = '<button class="chip ghost share" data-act="share" aria-label="Share"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg><span>Share</span></button>';
// Strip above the players list: jump back to the list of games, or share this game.
function gameBar() {
  const others = todaysGames().filter(g => g.id !== gameId).length;
  return `<div class="gamebar">
    <button class="chip ghost" data-act="lobby"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>Home${others ? ` · ${others + 1} games` : ''}</button>
    ${SHARE_CHIP}
  </div>`;
}

function viewStandings() {
  if (!S) return gameId ? loading() : viewHome();
  const { rows, streak, scorer, biggest, played, badges } = computeStats(S);
  const iconsFor = id => badges.filter(b => b.who.includes(id)).map(b => `<span class="bdg-ic" title="${esc(b.name)}">${b.icon}</span>`).join('');
  if (!played.length) return `
    <div class="empty"><div class="lg b">No scores yet</div><p class="muted">Standings fill in as soon as the first game is scored.</p></div>
    <button class="btn" data-go="live">Go to the court</button>`;
  const signed = n => (n > 0 ? `<span class="pos">+${n}</span>` : n < 0 ? `<span class="neg">${n}</span>` : '0');
  return `
  <section>
    <div class="caps" style="margin:0 4px 12px">Top of the day</div>
    <div class="podium">${[1, 0, 2].map(i => rows[i] && rows[i].gp ? podiumSpot(rows[i], i + 1) : '<div></div>').join('')}</div>
  </section>
  <section class="hl">
    ${streak && streak.best > 1 ? `<div class="card"><div class="caps">Hot streak</div><div class="lg b" style="margin-top:8px">${esc(name(streak.id))}</div><div class="xs muted">${streak.best} wins in a row</div></div>` : ''}
    ${scorer ? `<div class="card"><div class="caps">Most points</div><div class="lg b" style="margin-top:8px">${esc(name(scorer.id))}</div><div class="xs muted">${scorer.pf} points scored</div></div>` : ''}
    ${biggest ? `<div class="card" style="grid-column:1/-1"><div class="caps">Biggest win</div><div class="lg b" style="margin-top:8px">${biggest.a}-${biggest.b}</div><div class="xs muted">${biggest.win.map(nm).join(' & ')} in round ${biggest.round}</div></div>` : ''}
  </section>
  ${badges.length ? `<section>
    <div class="sec-h"><span class="caps">Badges</span><span class="xs muted">${badges.length} earned today</span></div>
    <div class="badges">${badges.map(b => `
      <div class="card badge t-${b.tone}" data-k="${b.id}">
        <div class="medal" aria-hidden="true">${b.icon}</div>
        <div class="bd">
          <div class="b">${esc(b.name)}</div>
          <div class="who">${b.who.map(nm).join(', ')}</div>
          <div class="xs muted">${esc(b.desc)}</div>
        </div>
      </div>`).join('')}</div>
  </section>` : ''}
  <section>
    <div class="sec-h"><span class="caps">Leaderboard</span><span class="xs muted">Ranked by win %, then point diff</span></div>
    <div class="card" style="overflow:hidden">
      <table class="table">
        <thead><tr><th>#</th><th>Player</th><th>W-L</th><th>Win %</th><th>+/-</th></tr></thead>
        <tbody>${rows.map((r, i) => `
          <tr class="${isMe(r.id) ? 'me' : ''}"><td>${i + 1}</td><td><span class="tn">${esc(name(r.id))}</span>${iconsFor(r.id)}</td><td>${r.w}-${r.l}</td><td>${r.gp ? Math.round(r.pct * 100) + '%' : '–'}</td><td>${signed(r.diff)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>
  </section>`;
}

function podiumSpot(r, place) {
  const n = name(r.id);
  const initials = n.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  return `
    <div class="spot p${place}">
      <div class="who">
        ${place === 1 ? '<svg class="crown-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l-2-10-5 4-2-6-2 6-5-4z" fill="currentColor"/></svg>' : ''}
        <div class="avatar">${esc(initials)}</div>
        <div class="b pname">${nm(r.id)}</div>
        <div class="xs muted">${r.w}-${r.l} · ${r.diff > 0 ? '+' : ''}${r.diff}</div>
      </div>
      <div class="step"><span>${place}</span></div>
    </div>`;
}

// Name, place, courts and win-by for a game being set up (both with and without a group).
// Every game needs a name (it's how people find it on the home screen), so the box starts empty
// and Start stays off until something is typed.
function nameField() {
  const need = !cleanCourt(draft.name);
  return `<section class="name-field ${need ? 'need' : ''}">
    <label class="name-label" for="game-name">Name this game <span class="req">Required</span></label>
    <div class="field"><input id="game-name" data-draft-name value="${esc(draft.name)}" maxlength="${COURT_MAX}" placeholder="e.g. Monday Night Doubles" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
    <div id="name-note" aria-live="polite">${nameNote()}</div>
  </section>`;
}
// When the game is: the day drops down a small calendar, the time drops down a wheel. One is open at a time.
let calMonth = ''; // the month showing in the calendar, '' while it's closed
let timeOpen = false;
const closeDrops = () => { calMonth = ''; timeOpen = false; };
const draftTime = () => (draft.hour ? `${String((draft.hour % 12) + (draft.pm ? 12 : 0)).padStart(2, '0')}:${draft.min || '00'}` : '');
function whenField() {
  const later = draft.when === 'later', day = later && draft.day ? draftDay() : '';
  return `<section class="when">
    <span class="caps when-l">When</span>
    <div class="when-row">
      <button class="when-day ${later && !day ? 'need' : ''}" data-act="cal" aria-expanded="${!!calMonth}">${CAL}<span>${!later ? 'Now' : day ? dayLabel(day) : 'Pick a day'}</span></button>
      ${later ? `<button class="when-time ${draft.hour ? '' : 'need'}" data-act="time" aria-expanded="${timeOpen}">${CLOCK}<span id="when-time">${draft.hour ? timeLabel(draftTime()) : 'Pick a time'}</span></button>` : ''}
    </div>
    ${calMonth ? `<div class="card drop" data-k="cal">${calendar(calMonth)}${later && !draft.planId ? '<button class="linkbtn drop-end" data-act="when-now">Play now instead</button>' : ''}</div>` : ''}
    ${timeOpen ? `<div class="card drop" data-k="time"><div class="wheels">${Object.entries(WHEELS).map(([k, w]) => `<div class="wheel" data-wheel="${k}" role="spinbutton" tabindex="0" aria-label="${w.label}">${Array(w.laps).fill(w.items.map(x => `<div>${x}</div>`).join('')).join('')}</div>`).join('')}</div><div class="drop-btns"><button class="linkbtn" data-act="time">Done</button>${draft.planId ? '' : '<button class="linkbtn" data-act="when-now">Play now</button>'}</div></div>` : ''}
  </section>`;
}
// The time wheel: three columns that scroll and settle on a value. Hours and minutes repeat enough times to feel
// endless, and slip back to the middle lap once they come to rest.
const ROW = 40; // px, matches .wheel div in styles.css
const WHEELS = {
  hour: { label: 'Hour', laps: 41, items: [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], at: () => draft.hour % 12, set: i => { draft.hour = i || 12; } },
  min: { label: 'Minutes', laps: 41, items: Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0')), at: () => Math.floor((+draft.min || 0) / 5), set: i => { draft.min = String(i * 5).padStart(2, '0'); } },
  ampm: { label: 'AM or PM', laps: 1, items: ['AM', 'PM'], at: () => +draft.pm, set: i => { draft.pm = i === 1; } },
};
const spinning = new Map(); // wheels on the move -> the timer that notices they've stopped
function markWheel(el, row, w) {
  el.querySelector('.on')?.classList.remove('on');
  el.children[row]?.classList.add('on');
  el.setAttribute('aria-valuetext', w.items[row % w.items.length]);
}
// Put each wheel on the time that's set, in the middle lap.
function placeWheels() {
  for (const t of spinning.values()) clearTimeout(t);
  spinning.clear();
  document.querySelectorAll('.wheel').forEach(el => {
    const w = WHEELS[el.dataset.wheel], row = Math.floor(w.laps / 2) * w.items.length + w.at();
    el.scrollTop = row * ROW;
    markWheel(el, row, w);
  });
}
document.addEventListener('scroll', e => {
  const el = e.target, w = WHEELS[el.dataset?.wheel];
  if (!w) return;
  const n = w.items.length, row = Math.max(0, Math.min(n * w.laps - 1, Math.round(el.scrollTop / ROW)));
  if (!el.children[row]?.classList.contains('on')) {
    markWheel(el, row, w);
    w.set(row % n);
    // Only the time on the button changes, so the wheel keeps turning.
    const out = $('#when-time');
    if (out) out.textContent = timeLabel(draftTime());
  }
  clearTimeout(spinning.get(el));
  spinning.set(el, setTimeout(() => {
    spinning.delete(el);
    const mid = Math.floor(w.laps / 2) * n + (row % n);
    if (el.isConnected && !pressing && row !== mid) { el.scrollTop = mid * ROW; markWheel(el, mid, w); }
    if (pendingRender) render();
  }, 200));
}, { capture: true, passive: true });
const spinTo = (el, row) => el.scrollTo({ top: row * ROW, behavior: isCalm() ? 'auto' : 'smooth' });
// A month to pick a day from, Sunday first. Days that have passed or are too far ahead can't be tapped.
function calendar(month) {
  const t = today(), max = addDays(t, PLAN_AHEAD), first = `${month}-01`;
  const blanks = dayDate(first).getUTCDay(), picked = draft.when === 'later' && draft.day ? draftDay() : '';
  const title = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(dayDate(first));
  const days = [];
  for (let d = first; d.startsWith(month); d = addDays(d, 1)) days.push(d);
  const arrow = (to, off, label, path) => `<button class="cal-nav" data-month="${to}" aria-label="${label}" ${off ? 'disabled' : ''}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg></button>`;
  return `<div class="cal">
    <div class="cal-h">${arrow(addDays(first, -1).slice(0, 7), month <= t.slice(0, 7), 'Previous month', 'M15 5l-7 7 7 7')}<span class="b" aria-live="polite">${title}</span>${arrow(addDays(days.at(-1), 1).slice(0, 7), month >= max.slice(0, 7), 'Next month', 'M9 5l7 7-7 7')}</div>
    <div class="cal-g">${['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(x => `<span class="xs muted" aria-hidden="true">${x}</span>`).join('')}${'<span></span>'.repeat(blanks)}${days.map(d => `<button data-day="${d}" class="${d === picked ? 'on' : ''}${d === t ? ' now' : ''}" aria-pressed="${d === picked}" aria-label="${dayDateText(d)}" ${d < t || d > max ? 'disabled' : ''}>${+d.slice(8)}</button>`).join('')}</div>
  </div>`;
}
// Redraws only what depends on the name, so the keyboard stays open.
function refreshDraftNotes() {
  const note = $('#name-note'), html = nameNote();
  if (note && note.innerHTML !== html) note.innerHTML = html;
  const b = document.querySelector('[data-act="start"]');
  if (b) { const st = startState(draft.names.length, b.dataset.verb || 'Add'); b.disabled = st.off; b.textContent = st.text; }
}
// Under the name box: whether another game that day already has this name.
function nameNote() {
  const { clash, twin } = draftNamed();
  if (clash) {
    const free = freeName(draft.name, draft.location, draft.planId, draftDay());
    return `<div class="hint warn">${esc(clashText(clash))} Pick a different name so nobody opens the wrong one.${free ? `<button class="chip use-name" data-use-name="${esc(free)}">Use “${esc(free)}”</button>` : ''}</div>`;
  }
  if (twin) return `<p class="xs muted" style="margin:8px 4px 0">There's also a “${esc(gameTitle(twin))}” at ${esc(twin.location)} ${onDay(twin.day)}. Yours will show ${esc(draft.location)} under its name.</p>`;
  return '<p class="xs muted" style="margin:8px 4px 0">Everyone sees this name on the home screen.</p>';
}
// The Start button's words and whether it can be tapped: a name first, then at least 4 players
// (1 is enough to schedule a game for later).
function startState(n, verb) {
  const later = draft.when === 'later';
  if (!cleanCourt(draft.name)) return { off: true, text: later ? 'Name the game first' : 'Name the game to start' };
  if (draftNamed().clash) return { off: true, text: 'Pick a different name' };
  if (later && !draft.day) return { off: true, text: 'Pick a day' };
  if (later && !draft.hour) return { off: true, text: 'Pick a time' };
  if (later) return n < 1 ? { off: true, text: `${verb} at least 1 player` } : { off: false, text: draft.planId ? 'Save changes' : `Schedule for ${draftDay() === today() ? 'later today' : dayLabel(draftDay())}` };
  if (n < 4) return { off: true, text: `${verb} at least 4 players${n ? ` (${n} so far)` : ''}` };
  return { off: false, text: `Start with ${n} players` };
}
const startButton = (n, verb) => { const st = startState(n, verb); return `<button class="btn" data-act="start" data-verb="${verb}" ${st.off ? 'disabled' : ''}>${st.text}</button>`; };
function winBySeg(cur, attr = 'win-by') {
  return `<div class="seg">${[2, 1].map(w => `<button data-${attr}="${w}" class="${cur === w ? 'on' : ''}">Win by ${w}</button>`).join('')}</div>`;
}

function viewSetup() {
  const n = draft.names.length;
  return `
  <div class="topbar"><button class="back" data-act="back">${BACK}Back</button></div>
  <div class="hero tight"><div><div class="caps">One-off game</div><div class="xl b" style="margin-top:8px">Game settings</div></div></div>
  ${nameField()}
  ${whenField()}
  <section>
    <label class="caps">Place</label>
    ${placeSelect(draft.location, 'draft')}
    ${homeHint(draft.location)}
  </section>
  <section>
    <label class="caps">Courts</label>
    <div class="seg">${[1, 2, 3, 4].map(c => `<button data-courts="${c}" class="${draft.courts === c ? 'on' : ''}" aria-label="${c} court${c > 1 ? 's' : ''}">${c}</button>`).join('')}</div>
  </section>
  <section>
    <label class="caps">Games to 11</label>
    ${winBySeg(draft.winBy)}
  </section>
  <section>
    <div class="sec-h"><label class="caps" for="add-name" style="margin:0">Players · ${n}</label>
      ${n ? '<span class="links"><button data-act="none-in">Clear</button></span>' : ''}</div>
    <form class="field" data-form="draft-add"><input id="add-name" name="n" placeholder="${n ? 'Add another name' : 'Add a name (or paste a list)'}" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${addHint ? `<p class="hint warn" role="alert">${esc(dupeMsg(addHint))}</p>` : ''}
    ${n ? `<div class="card" style="margin-top:12px"><ul class="plist">${draft.names.map((p, i) => `<li data-k="${esc(normName(p))}"><span class="num">${i + 1}</span><span class="nm">${esc(p)}</span><button class="x" data-del="${i}" aria-label="Remove ${esc(p)}">✕</button></li>`).join('')}</ul></div>`
      : '<p class="xs muted" style="margin:8px 4px 0">Type everyone who\'s playing. Names stay with this game only and aren\'t saved for next time.</p>'}
  </section>
  <div class="startbar"><div class="wrap">
    ${startButton(n, 'Add')}
  </div></div>`;
}
// Under a place dropdown: offer to make the picked place home, when it isn't already.
function homeHint(cur) {
  if (!cur || courtIndex(cur) === -1 || sameName(cur, homePlace())) return '';
  return `<button class="linkbtn home-link" data-home-court="${courtIndex(cur)}">${HOUSE} Make ${esc(cur)} my home court</button>`;
}

// A dropdown of this phone's saved places (kept in settings), plus "no place" and "add a new one".
// kind is 'draft' (the game being set up) or 'group' (a group's usual place).
function placeSelect(cur, kind) {
  const known = !cur || courtIndex(cur) !== -1;
  return `<div class="field"><select class="place-sel" data-place-pick="${kind}" aria-label="Place">
    <option value=""${cur ? '' : ' selected'}>${kind === 'group' ? 'No usual place' : 'No place'}</option>
    ${courts.map(c => `<option value="${esc(c)}"${sameName(c, cur) ? ' selected' : ''}>${esc(c)}${sameName(c, homePlace()) ? ' (home court)' : ''}</option>`).join('')}
    ${known ? '' : `<option value="${esc(cur)}" selected>${esc(cur)}</option>`}
    <option value="${NEW_PLACE}">+ Add a new place…</option>
  </select></div>`;
}
// Saves a place to the list (once) and returns its name as saved.
function addPlace(raw) {
  const n = cleanCourt(raw);
  if (!n) return '';
  const i = courtIndex(n);
  if (i === -1) {
    courts.push(n); saveCourts();
    if (!homePlace()) { homeCourt = n; saveHome(); }
    return n;
  }
  return courts[i];
}
function setPlace(kind, name) {
  if (kind === 'group') { const g = findGroup(screen?.gid); if (g) { g.place = name; saveGroups(); } }
  else draft.location = name;
}

function renameCourt(i, raw) {
  const old = courts[i], n = cleanCourt(raw);
  if (old == null) return;
  if (!n || n === old) { renderPlaces(); return; }
  const j = courtIndex(n);
  if (j !== -1 && j !== i) { toast(`${courts[j]} is already on the list`); renderPlaces(); return; }
  courts[i] = n; saveCourts();
  if (sameName(homeCourt, old)) { homeCourt = n; saveHome(); }
  if (draft.location === old) draft.location = n;
  let touched = false;
  for (const g of groups) if (sameName(g.place, old)) { g.place = n; touched = true; }
  if (touched) saveGroups();
  if (sheetState?.type === 'me') renderPlaces();
  render();
}

function viewPlayers() {
  if (!S) return gameId ? loading() : viewHome();
  const st = computeStats(S);
  const byId = Object.fromEntries(st.rows.map(r => [r.id, r]));
  const ids = Object.entries(S.players).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
  const org = canManage();
  return `
  ${gameBar()}
  <div class="hero"><div><div class="caps">${esc(fullTitle(S))}</div><div class="xl b" style="margin-top:8px">Players</div></div><div class="muted">${activeIds(S).length} here</div></div>
  ${!org ? '' : lateFromGroup()}
  ${!org ? '' : `<section>
    <label class="caps" for="late-name">Add a player</label>
    <form class="field" data-form="late-add"><input id="late-name" name="n" placeholder="Name" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${lateHint ? `<p class="hint warn" role="alert">${esc(dupeMsg(lateHint))}</p>` : ''}
    <p class="xs muted" style="margin:8px 4px 0">They join from the next round, for this game only.</p>
  </section>`}
  <section>
    <div class="card"><ul class="plist">${ids.map((id, i) => {
      const p = S.players[id], r = byId[id] || { gp: 0, sits: 0 };
      return `<li class="${p.active ? '' : 'gone'}" data-k="${id}"><span class="num">${i + 1}</span><span class="nm">${esc(p.name)}<div class="xs muted" style="font-weight:500">${r.gp} played · ${r.sits} sat</div></span>
        ${org ? `<button class="toggle ${p.active ? '' : 'off'}" data-toggle="${id}">${p.active ? 'Here' : 'Left'}</button>` : `<span class="xs muted">${p.active ? 'Here' : 'Left'}</span>`}</li>`;
    }).join('')}</ul></div>
    ${org ? '<p class="xs muted" style="margin:8px 4px 0">Tap “Here” when someone leaves early. The round on court stays, and later rounds are re-planned.</p>' : ''}
  </section>`;
}

// The game's group, if this phone has it (the organizer, or a helper with a copy).
const gameGroup = () => (S?.group && findGroup(S.group)) || null;
// Late arrivals: the rest of the group as big buttons, one tap each.
function lateFromGroup() {
  const g = gameGroup();
  if (!g) return '';
  const notIn = sortedPlayers(g).filter(p => !playerByName(p.name));
  if (!notIn.length) return '';
  return `<section>
    <div class="sec-h"><span class="caps">Someone just showed up?</span><span class="xs muted">From ${esc(g.name)}</span></div>
    <div class="chips">${notIn.map(p => `<button class="chip big" data-late="${esc(p.name)}">+ ${esc(p.name)}</button>`).join('')}</div>
    <p class="xs muted" style="margin:10px 4px 0">Tap their name. They join from the next round.</p>
  </section>`;
}
// Remember who played today in this game's group. Anyone new stays in this game only: a group changes only when it's edited.
function noteInGroup(names) {
  const g = gameGroup();
  if (!g) return;
  for (const n of names) {
    const p = inGroup(g, n);
    if (p) p.last = today();
  }
  saveGroups();
}

// Organizer's view of each player: can they edit, and is their phone linked?
const ownerView = () => !isLocal() && !!S?.owner && S.owner === myUid();
function editInfo(id) {
  if (!ownerView()) return '';
  const linked = access.claims?.[id];
  const line = t => `<div class="xs muted edit-info">${t}</div>`;
  if (linked === myUid()) return line('This phone');
  if (!isAllowed(id)) return '';
  return line(linked ? `On their phone<button class="linkish" data-reset-phone="${esc(id)}">Reset phone</button>` : 'Hasn\'t opened the game on their phone yet');
}
function editChip(id) {
  if (!ownerView() || access.allowAll === true || access.claims?.[id] === myUid()) return '';
  const on = access.allowed?.[id] === true;
  return `<button class="chip ${on ? 'sel' : 'ghost'} can-edit" data-allow="${esc(id)}" aria-pressed="${on}">${on ? '✓ Can edit' : 'Can edit'}</button>`;
}

// The organizer's on/off switch, in Game options.
function allowAllSwitch() {
  const all = access.allowAll === true;
  return `<div class="set-h" style="margin:0"><span class="b">Let everyone in this game edit</span>
    <button class="toggle ${all ? '' : 'off'}" data-allow-all aria-pressed="${all}">${all ? 'On' : 'Off'}</button></div>`;
}

// ---------- Sheets ----------
const problemHtml = (problem, forcing) => problem ? `<div class="note red" style="margin-top:12px">${esc(problem)}${forcing ? ' Tap save again to keep it anyway.' : ''}</div>` : '';
// Nothing typed yet: no note. One side typed: say how to enter a zero.
const HALF = 'Enter the other score too. For zero, tap − once.';
const scoreNote = (a, b) => (a == null && b == null ? null : a == null || b == null ? HALF : scoreProblem(a, b));
const scoreNoteHtml = (note, forcing) => (note === HALF ? `<p class="xs muted" style="margin:12px 4px 0">${HALF}</p>` : problemHtml(note, forcing));
function refreshScoreMeta() {
  const { a, b, force } = sheetState;
  const problem = scoreNote(a, b);
  settle(() => { $('#score-problem').innerHTML = scoreNoteHtml(problem, force); });
  const btn = $('#save-score');
  btn.disabled = a == null || b == null;
  btn.textContent = force && problem ? 'Save anyway' : 'Save score';
}

function openSheet(state) {
  sheetState = state; renderSheet();
  if (!sheetState) return; // what it was about is gone
  const sh = $('#sheet'), sc = $('#scrim');
  sh.hidden = sc.hidden = false;
  // The phone has to have seen it closed first, or it snaps open instead of sliding.
  getComputedStyle(sh).transform; getComputedStyle(sc).opacity;
  sh.classList.add('show'); sc.classList.add('show');
  trackBack();
}
function closeSheet() {
  const asked = sheetState?.type === 'which' && sheetState.game;
  sheetState = null;
  if (asked) { try { localStorage.setItem(ASKED_KEY, asked); } catch {} claimSelf(); } // answered or closed: don't ask again
  const sh = $('#sheet'), sc = $('#scrim');
  if (sh.contains(document.activeElement)) document.activeElement.blur(); // the keyboard leaves with the sheet, not after it
  settling?.cancel();
  sh.classList.remove('show'); sc.classList.remove('show');
  setTimeout(() => { if (!sheetState) { sh.hidden = sc.hidden = true; sh.innerHTML = ''; } }, 320);
  if (pendingRender) render();
}
// Take the dimming away the moment it has faded, not when the sheet is done sliding, so taps reach the page right away.
$('#scrim').addEventListener('transitionend', () => { if (!sheetState) $('#scrim').hidden = true; });
// Put the cursor in a box straight from the tap, or iPhones won't bring up the keyboard. The sheet is still on its way
// up, so the page mustn't scroll to where the box is right now.
const typeIn = sel => $(sel)?.focus({ preventScroll: true });

// The day's results, copied out so they can still be shown after the game is gone.
function recapOf(s) {
  if (!s) return null;
  const rows = computeStats(s).played.map(r => ({ name: s.players[r.id]?.name ?? '?', w: r.w, l: r.l, diff: r.diff }));
  return rows.length ? { title: gameTitle(s), rows } : null;
}
const recapHtml = r => `<div class="card recap"><ol>${r.rows.map((x, i) => `<li><span class="n">${['🥇', '🥈', '🥉'][i] || i + 1}</span><span class="nm">${esc(x.name)}</span><span class="muted">${x.w}-${x.l} · ${x.diff > 0 ? '+' : ''}${x.diff}</span></li>`).join('')}</ol></div>`;

// Swipe a sheet down to close it. Only when it's scrolled to the top, so long sheets still scroll.
(function swipeToClose() {
  const sh = $('#sheet');
  const sc = $('#scrim');
  let from = null, dy = 0, dragging = false, last = null, tall = 1;
  sh.addEventListener('touchstart', e => {
    from = e.touches.length === 1 && sh.scrollTop <= 0 && !e.target.closest('input, select, .recap ol') ? e.touches[0] : null;
    dy = 0; dragging = false; last = null;
  }, { passive: true });
  sh.addEventListener('touchmove', e => {
    if (!from || !sheetState) return;
    const t = e.touches[0], y = t.clientY - from.clientY;
    if (!dragging) {
      if (Math.abs(y) < 8 && Math.abs(t.clientX - from.clientX) < 8) return;
      if (y <= 0 || Math.abs(t.clientX - from.clientX) > y) { from = null; return; }
      dragging = true; settling?.cancel(); tall = sh.offsetHeight; sh.classList.add('dragging'); sc.classList.add('dragging');
    }
    e.preventDefault(); // the page and the sheet stay put while it follows the finger
    const now = performance.now();
    last = { y, now, v: last ? (y - last.y) / Math.max(1, now - last.now) : 0 };
    dy = Math.max(0, y);
    sh.style.transform = `translateY(${dy}px)`;
    sc.style.opacity = Math.max(0, 1 - dy / tall).toFixed(3); // the page brightens as the sheet goes
  }, { passive: false });
  const end = e => {
    from = null;
    if (!dragging) return;
    dragging = false;
    const flick = last && last.v > 0.5 && performance.now() - last.now < 80;
    sh.getBoundingClientRect(); getComputedStyle(sc).opacity; // so it carries on from where the finger left it
    sh.classList.remove('dragging'); sc.classList.remove('dragging'); sh.style.transform = sc.style.opacity = '';
    if (e.type === 'touchend' && (dy > 110 || flick)) closeSheet();
  };
  sh.addEventListener('touchend', end); sh.addEventListener('touchcancel', end);
})();

// The phone's back button (or back swipe) closes a sheet, then steps back a screen, then goes to Home, then leaves.
// One extra history entry is kept while there's somewhere to go back to.
const canGoBack = () => !!sheetState || !!screen || tab !== 'home';
function trackBack() { if (booted && canGoBack() && !history.state?.dd) history.pushState({ dd: 1 }, ''); }
window.addEventListener('popstate', e => {
  slides = !e.hasUAVisualTransition;
  try { stepBack(); } finally { slides = true; }
});
function stepBack() {
  setUrlGame(gameId);
  if (!booted || history.state?.dd) return;
  if (sheetState) closeSheet();
  else if (screen) goBack();
  else if (tab !== 'home') { tab = 'home'; window.scrollTo(0, 0); render(true); }
  else return history.back();
  trackBack();
}

// Put a sheet's contents on the page. The same sheet redrawn changes only what's different. Another sheet in its
// place fades over, and either way the panel glides to its new height.
let shownSheet = null;
function drawSheet(html) {
  const sh = $('#sheet'), { type } = sheetState;
  sh.classList.toggle('float', type === 'app-qr' || type === 'share'); // just the QR code in the middle of the screen, not a panel from the bottom
  settle(() => {
    if (sh.firstChild && shownSheet === type) return patch(sh, html);
    sh.innerHTML = html; sh.scrollTop = 0; shownSheet = type;
    if (isOpen() && !isCalm()) sh.firstElementChild.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  });
}
const isOpen = () => $('#sheet').classList.contains('show');
let settling = null;
function settle(change) {
  const sh = $('#sheet'), was = sh.offsetHeight;
  change();
  const by = sh.offsetHeight - was;
  // Not while it's still sliding open or under a finger.
  if (!by || !isOpen() || isCalm() || sh.classList.contains('dragging') || sh.getAnimations().some(a => a !== settling)) return;
  settling = sh.animate([{ transform: `translateY(${Math.max(-SHEET_FOOT, by)}px)` }, { transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
}
const SHEET_FOOT = 240; // px of ground drawn below the sheet, matches .sheet in styles.css

function renderSheet() {
  if (!sheetState) return;
  const sh = $('#sheet');
  if (sheetState.type === 'score') {
    const { ri, gi } = sheetState;
    const g = S?.rounds?.[ri]?.games?.[gi];
    if (!g) return closeSheet();
    if (sheetState.a === undefined) { sheetState.a = g.score?.a ?? null; sheetState.b = g.score?.b ?? null; }
    const { a, b } = sheetState;
    const problem = scoreNote(a, b);
    const forcing = sheetState.force;
    // Keep focus/caret if the user is typing in a score box.
    const focused = document.activeElement?.dataset?.side;
    drawSheet(`
    <div class="wrap">
      <div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">Round ${ri + 1} · Court ${g.court}</div><div class="lg b" style="margin-top:4px">${isScored(g) ? 'Edit score' : g.skipped ? 'Skipped game' : 'Enter score'}</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <div class="card">
        ${['a', 'b'].map(side => `
        <div class="score-row team ${side === 'b' ? 'tb' : ''}"><span class="swatch"></span><div class="names">${teamNames(g[side])}</div>
          <div class="score-ctl"><button data-bump="${side}:-1" aria-label="Minus one">−</button><input data-side="${side}" inputmode="numeric" pattern="[0-9]*" value="${sheetState[side] ?? ''}" placeholder="–" aria-label="Score"><button data-bump="${side}:1" aria-label="Plus one">+</button></div>
        </div>`).join('')}
      </div>
      <div id="score-problem">${scoreNoteHtml(problem, forcing)}</div>
      <div class="stack" style="margin-top:8px">
        <button class="btn" id="save-score" data-act="save-score" ${a == null || b == null ? 'disabled' : ''}>${forcing && problem ? 'Save anyway' : 'Save score'}</button>
        ${isScored(g) ? `<button class="btn plain" data-act="clear-score">Clear this score</button>${g.score.at ? `<p class="xs muted" style="text-align:center;margin:0">Last saved at ${clock(g.score.at)}</p>` : ''}`
    : g.skipped ? '<button class="btn plain" data-act="unskip">Play this game after all</button>'
    : '<button class="btn plain" data-act="skip-game">Skip this game</button><p class="xs muted" style="text-align:center;margin:0">For a game that can\'t be finished. It won\'t count for anyone.</p>'}
      </div>
    </div>`);
    if (focused) { const el = sh.querySelector(`input[data-side="${focused}"]`); if (el) { el.focus(); const v = el.value; el.setSelectionRange(v.length, v.length); } }
  } else if (sheetState.type === 'confirm-left') {
    const p = S?.players?.[sheetState.pid];
    if (!p) return closeSheet();
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="lg b">Is ${esc(p.name)} leaving?</div>
      <p class="muted">Rounds that haven't started are re-planned without them. Their results stay in the standings.</p>
      <div class="stack">
        <button class="btn" data-act="left-yes">Yes, mark as left</button>
        <button class="btn plain" data-act="close">No, still here</button>
      </div></div>`);
  } else if (sheetState.type === 'recap') {
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">${esc(sheetState.recap.title)}</div><div class="lg b" style="margin-top:4px">That's a wrap</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      ${recapHtml(sheetState.recap)}
      <button class="btn" data-act="close">Done</button></div>`);
  } else if (sheetState.type === 'newp') {
    const g = findGroup(screen?.gid);
    if (!g) return closeSheet();
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Someone new</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <form data-form="newp">
        <label class="caps" for="newp-name">Their name</label>
        <div class="field"><input id="newp-name" name="n" value="${esc(sheetState.value || '')}" maxlength="30" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
        ${sheetState.dupe ? `<p class="hint warn" role="alert">There's already a ${esc(sheetState.dupe)} in ${esc(g.name)}. If this is someone else, add a last initial, like “${esc(sheetState.dupe)} B”.</p>` : ''}
        <p class="xs muted" style="margin:10px 4px 18px">For this game only. To keep them for next time, use Edit group.</p>
        <button class="btn" type="submit">Add and tick</button>
      </form></div>`);
  } else if (sheetState.type === 'paste') {
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Add a group</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted" style="margin-top:0">Did someone send you a group link? Copy it (press and hold the link, then Copy) and paste it here.</p>
      <form data-form="paste" class="stack">
        <div class="field"><input id="paste-link" name="n" placeholder="Paste the link here" autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>
        ${sheetState.bad ? '<p class="hint warn" role="alert">That doesn\'t look like a group link. Ask them to send it again.</p>' : ''}
        ${navigator.clipboard?.readText ? '<button class="btn plain" type="button" data-act="paste-read">Paste from clipboard</button>' : ''}
        <button class="btn" type="submit">Add group</button>
      </form></div>`);
  } else if (sheetState.type === 'import') {
    const g = sheetState.group, have = findGroup(g.id) || groups.find(x => sameName(x.name, g.name));
    const fresh = have ? g.players.filter(p => !inGroup(have, p.name)).length : 0;
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="caps">Group from a link</div>
      <div class="lg b" style="margin-top:4px">${esc(g.name)}</div>
      <p class="muted">${g.players.length} player${g.players.length === 1 ? '' : 's'}${g.place ? ` · ${esc(g.place)}` : ''} · ${g.courts} court${g.courts === 1 ? '' : 's'}</p>
      ${have ? `<p class="note">You already have this group. ${fresh ? `Adding the link brings in ${fresh} new name${fresh === 1 ? '' : 's'}. Nobody is removed.` : 'Everyone in the link is already in it.'}</p>` : ''}
      <div class="stack" style="margin-top:16px">
        <button class="btn" data-act="import-yes">${have ? 'Update my group' : 'Add to this phone'}</button>
        <button class="btn plain" data-act="close">No thanks</button>
      </div></div>`);
  } else if (sheetState.type === 'confirm-group-del') {
    const g = findGroup(sheetState.gid);
    if (!g) return closeSheet();
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="lg b">Delete ${esc(g.name || 'this group')}?</div>
      <p class="muted">Its ${g.players.length} name${g.players.length === 1 ? '' : 's'} are removed from this phone. Games already running aren't affected.</p>
      <div class="stack">
        <button class="btn" data-act="group-del-yes">Delete group</button>
        <button class="btn plain" data-act="close">Keep it</button>
      </div></div>`);
  } else if (sheetState.type === 'which') {
    const { names } = sheetState, one = names.length === 1;
    const list = one ? names[0] : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Are you ${esc(list)}?</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <div class="stack">${names.map(n => `<button class="btn" data-which="${esc(n)}">${one ? 'Yes, I\'m ' : ''}${esc(n)}</button>`).join('')}
        <button class="btn plain" data-act="close">${one ? 'No' : names.length === 2 ? 'Neither' : 'None of these'}</button></div></div>`);
  } else if (sheetState.type === 'locked') {
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="lg b">Watching only</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted" style="margin-top:0">${esc(lockedReason())}</p>
      <div class="stack">${me ? '' : '<button class="btn" data-act="who">Pick your name</button>'}<button class="btn plain" data-act="close">OK</button></div></div>`);
  } else if (sheetState.type === 'options') {
    if (!S || !canManage()) return closeSheet();
    const ci = currentIndex(S.rounds), org = isOrganizer();
    const ids = Object.entries(S.players).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
    const focused = document.activeElement?.id === 'game-rename';
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">${esc(fullTitle(S))}</div><div class="lg b" style="margin-top:4px">Game options</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      ${org ? `<section class="set">
        <label class="caps" for="game-rename">Game name</label>
        <div class="field"><input id="game-rename" data-game-rename value="${esc(gameTitle(S))}" maxlength="${COURT_MAX}" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
      </section>` : ''}
      ${ownerView() ? `<section class="set">
        <div class="card pad">${allowAllSwitch()}
          <p class="xs muted" style="margin:8px 0 0">${access.allowAll === true ? 'Every player can enter scores and change the lineup from their own phone.' : 'Or let just the players who run things edit.'} People not in the game can only watch. Only your phone can end or restart the game.</p>
        </div>
        ${access.allowAll === true ? '' : `<div class="card" style="margin-top:12px"><ul class="plist">${ids.map(id => `<li data-k="${id}"><span class="nm">${esc(name(id))}${editInfo(id)}</span>${editChip(id)}</li>`).join('')}</ul></div>`}
      </section>` : ''}
      <section class="set">
        <label class="caps">Courts</label>
        <div class="seg">${[1, 2, 3, 4].map(c => `<button data-live-courts="${c}" class="${S.courts === c ? 'on' : ''}" aria-label="${c} court${c > 1 ? 's' : ''}">${c}</button>`).join('')}</div>
      </section>
      <section class="set stack">
        <button class="btn plain" data-act="reshuffle">${anyScore(S.rounds) ? 'Reshuffle upcoming rounds' : 'Reshuffle all rounds'}</button>
        ${S.rounds[ci] && !S.rounds[ci].games.some(isScored) && anyScore(S.rounds) ? `<button class="btn plain" data-act="reshuffle-current">Reshuffle round ${ci + 1} too</button>` : ''}
        ${org ? '<button class="btn soft" data-act="end">End day / reset game</button>' : ''}
        <p class="xs muted" style="margin:0 4px">Everything clears on its own at midnight (Arizona time).</p>
      </section></div>`);
    if (focused) { const el = $('#game-rename'); if (el) { el.focus(); const v = el.value; el.setSelectionRange(v.length, v.length); } }
  } else if (sheetState.type === 'confirm-end') {
    const recap = recapOf(S);
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">End the day?</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      ${recap ? `<div class="caps" style="margin:0 4px 10px">Final standings</div>${recapHtml(recap)}` : ''}
      <p class="muted" style="margin-top:0">Ending clears the game for everyone and can't be undone.${recap ? ' Everyone with it open sees these standings one last time.' : ''}</p>
      <div class="stack">
        <button class="btn danger" data-act="end-yes">End the day</button>
        <button class="btn plain" data-act="restart">Start over with the same players</button>
        <button class="btn plain" data-act="close">Keep playing</button>
      </div></div>`);
  } else if (sheetState.type === 'app-qr') {
    drawSheet(qrButton(appLink(), 'the app'));
  } else if (sheetState.type === 'share') {
    const it = shareInfo(sheetState.id);
    if (!it) return closeSheet();
    drawSheet(`${qrButton(it.url, esc(it.title))}<button class="btn" data-act="share-send">${navigator.share ? 'Send the link' : 'Copy the link'}</button>`);
  } else if (sheetState.type === 'plan-unsaved') {
    const when = draft.when;
    draft.when = 'later'; // saving keeps it scheduled, even from the screen that starts it
    const st = startState(draft.names.length, 'Add');
    draft.when = when;
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Save your changes?</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted" style="margin-top:0">${esc(cleanCourt(draft.name) || 'This game')} now has ${draft.names.length} player${draft.names.length === 1 ? '' : 's'}. Nothing changes for anyone until you save.</p>
      <div class="stack">
        <button class="btn" data-act="plan-save" ${st.off ? 'disabled' : ''}>${st.text}</button>
        <button class="btn plain" data-act="plan-discard">Don't save</button>
      </div></div>`);
  } else if (sheetState.type === 'confirm-cancel') {
    const g = planById(sheetState.id);
    if (!g) return closeSheet();
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="lg b">Cancel ${esc(gameTitle(g))}?</div>
      <p class="muted">It was set for ${esc(whenText(g).replace(/^To/, 'to'))}. It's removed for everyone, and nobody is told, so let your players know.</p>
      <div class="stack">
        <button class="btn danger" data-act="plan-cancel-yes">Cancel the game</button>
        <button class="btn plain" data-act="close">Keep it</button>
      </div></div>`);
  } else if (sheetState.type === 'place-new') {
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Add a place</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted">It's saved to your places on this phone, so next time it's in the list.</p>
      <form class="field" data-form="place-new"><input id="place-new-name" name="c" maxlength="${COURT_MAX}" placeholder="Like “Riverside Park”" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form></div>`);
  } else if (sheetState.type === 'alerts') {
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">${alertStatus === 'on' ? 'Alerts are on' : 'Round alerts'}</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <div class="set" id="alerts">${alertsBlock()}</div></div>`);
  } else if (sheetState.type === 'me') {
    const editing = !me || sheetState.editName;
    drawSheet(`<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">This phone</div><div class="lg b" style="margin-top:4px">You &amp; your settings</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <section class="set">
        <div class="set-h"><span class="b">Your name</span><span class="xs muted">Highlights your games${push.enabled() && push.supported() ? ' and picks your alerts' : ''}</span></div>
        ${editing ? `<form class="field" data-form="me"><input id="me-name" name="n" data-me-name maxlength="30" placeholder="Type your name" value="${esc(me)}" aria-label="Your name" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Save</button></form>
        <div class="chips me-hits" id="me-hits" hidden></div>`
    : `<div class="me-row"><span class="b">${esc(me)}</span><button class="linkbtn" data-act="change-name">Change</button></div>`}
      </section>
      <section class="set" id="places">${placesBlock()}</section>
      <section class="set">
        <div class="set-h"><span class="b">Text size</span><span class="xs muted">Only on this phone</span></div>
        <div class="seg" role="group" aria-label="Text size">${[['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']].map(([v, l]) => `<button data-text-size="${v}" class="${textSize === v ? 'on' : ''}" aria-pressed="${textSize === v}">${l}</button>`).join('')}</div>
      </section>
      <section class="set">
        <div class="set-h"><span class="b">Appearance</span></div>
        <div class="seg">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button data-theme="${v}" class="${theme === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${theme === 'auto' ? `<p class="xs muted" style="margin-top:8px">${autoHint()}</p>` : ''}
      </section></div>`);
  }
}

// While you type your name, offer the few players in this game it could be, so the spelling matches.
const ME_HITS = 4;
function nameHits(typed) {
  const f = normName(typed);
  if (!f || !S) return [];
  return Object.values(S.players).filter(p => normName(p.name).includes(f))
    .sort((x, y) => normName(y.name).startsWith(f) - normName(x.name).startsWith(f) || x.order - y.order)
    .slice(0, ME_HITS).map(p => p.name);
}
function renderNameHits(typed) {
  const el = $('#me-hits');
  if (!el) return;
  const hits = nameHits(typed);
  el.hidden = !hits.length;
  el.innerHTML = hits.map(n => `<button class="chip ghost" data-me="${esc(n)}">${esc(n)}</button>`).join('');
}

// ---------- My places (in settings) ----------
function placesBlock() {
  const list = courts.length ? `<div class="card roster"><ul class="plist">${courts.map((c, i) => `<li data-k="${esc(normName(c))}">
      <input class="court-name" data-court-rename="${i}" value="${esc(c)}" maxlength="${COURT_MAX}" aria-label="Rename ${esc(c)}" autocomplete="off" autocapitalize="words" enterkeyhint="done">
      ${homeChip(c, i)}
      <button class="x danger" data-court-del="${i}" aria-label="Remove ${esc(c)}">✕</button></li>`).join('')}</ul></div>` : '';
  return `<div class="set-h"><span class="b">My places</span><span class="xs muted">${courts.length ? 'Tap a name to rename it, the house for home' : 'Where you play'}</span></div>
    ${list}
    <form class="field" data-form="court-add"${courts.length ? ' style="margin-top:12px"' : ''}><input id="add-court" name="c" maxlength="${COURT_MAX}" placeholder="${courts.length ? 'Add another place' : 'Add a place you play at'}" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    <p class="xs muted" style="margin:8px 4px 0">${courts.length ? 'Your <b>home court</b> fills in on its own when you start a game or make a group. ' : ''}You can pick another place from the list when you set up a game. Saved on this phone only.</p>`;
}
const HOUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l9-7 9 7M5 10v10h5v-6h4v6h5V10"/></svg>';
function homeChip(c, i) {
  const on = sameName(c, homePlace());
  return `<button class="home-chip ${on ? 'on' : ''}" data-home-court="${i}" aria-pressed="${on}" aria-label="${on ? `${esc(c)} is your home court` : `Make ${esc(c)} your home court`}">${HOUSE}${on ? 'Home' : ''}</button>`;
}
function renderPlaces() { const el = sheetState?.type === 'me' && $('#places'); if (el) settle(() => patch(el, placesBlock())); }

// ---------- Alerts ----------
const BELL = '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>';
const BELL_OFF = BELL + '<path d="M3 3l18 18"/>';
const bellClass = () => 'bell ' + alertStatus;
const bellLabel = () => (alertStatus === 'on' ? 'Round alerts are on. Tap to turn off' : 'Round alerts are off. Tap to turn on');
const bellHtml = () => `<svg viewBox="0 0 24 24" fill="${alertStatus === 'on' ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${alertStatus === 'on' ? BELL : BELL_OFF}</svg>`;
// The bell sits beside the settings button in the header, and across the logo from it on the home screen.
const bellButton = () => `<button class="${bellClass()}" data-act="bell" aria-label="${bellLabel()}">${bellHtml()}</button>`;
function renderBell() {
  document.querySelectorAll('.bell').forEach(b => { b.innerHTML = bellHtml(); b.className = bellClass(); b.setAttribute('aria-label', bellLabel()); });
}
async function refreshAlerts() {
  // Alerts switched off for everyone (config.js): no bell.
  if (!push.enabled()) alertStatus = 'unsupported';
  else try { alertStatus = await push.status(); } catch { alertStatus = 'unsupported'; }
  renderBell();
  if (sheetState?.type === 'alerts') { const el = $('#alerts'); if (el) settle(() => patch(el, alertsBlock())); }
}
async function runAlert(fn) {
  if (alertBusy) return;
  alertBusy = true;
  $('#alerts')?.classList.add('busy');
  try { await fn(); } catch (e) { console.error(e); toast('Something went wrong with alerts'); }
  alertBusy = false;
  $('#alerts')?.classList.remove('busy');
  await refreshAlerts();
}
// First time on this phone: ask for permission and sign up.
function enableAlerts() {
  if (!me) { openSheet({ type: 'me' }); toast('Pick your name first, so alerts know who you are'); return; }
  return runAlert(async () => {
    try { await push.enable(store, me, gameId); await refreshAlerts(); openSheet({ type: 'alerts' }); }
    catch (e) {
      if (e.message === 'blocked') { await refreshAlerts(); openSheet({ type: 'alerts' }); }
      else toast(e.message === 'dismissed' ? 'Alerts not turned on' : 'Could not turn on alerts');
    }
  });
}
// One tap turns alerts on or off. It shows straight away, and the save follows (or waits for signal).
function bellTap() {
  if (alertBusy) return;
  if (alertStatus === 'on' || alertStatus === 'muted') {
    const off = alertStatus === 'on';
    alertStatus = off ? 'muted' : 'on';
    renderBell();
    toast(off ? 'Alerts off' : 'Alerts on');
    push.setMuted(store, off).catch(e => { console.error(e); toast('Could not save that. Try the bell again.'); });
    return;
  }
  if (alertStatus === 'off') return enableAlerts();
  openSheet({ type: 'alerts' }); // blocked, or an iPhone that needs the home screen app first
}
// What the bell opens when a tap alone can't do it, and once after signing up.
function alertsBlock() {
  const st = alertStatus;
  if (st === 'install') return `<div class="note">Get a buzz when your round starts. On iPhone, alerts work from the home screen app: tap <b>Share</b>, then <b>Add to Home Screen</b>, open Dink&amp;Duck from there and tap the bell. Needs iOS 16.4 or later.</div>`;
  if (st === 'blocked') return `<div class="note red">Alerts are blocked for Dink&amp;Duck. Turn them on in your phone's Settings › Notifications, then come back.</div>`;
  if (st !== 'on') return `<div class="note">Alerts are off on this phone. Tap the bell to turn them on.</div>`;
  return `<p class="muted" style="margin:0 4px 16px">You'll get a buzz when a round starts: which court, your partner and who you're up against, or that you're sitting. Tap the bell any time to turn alerts off or on.</p>
    ${push.workerReady() ? '<button class="btn plain" data-act="alerts-test">Send me a test alert</button><p class="xs muted" style="margin:12px 4px 0">It arrives about 10 seconds later, so lock your phone first to hear it the way you will on court.</p>' : ''}`;
}

// ---------- Actions ----------
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), Math.max(1800, msg.length * 55)); }

const NO_SIGNAL = 'No signal yet. Keep the app open and this will send on its own.';
const SAVE_FAILED = 'Could not save. Check your connection.';
// Lets people know when a save is taking a while, instead of saying nothing.
function slowNote(saving) { const t = setTimeout(() => toast(NO_SIGNAL), 2500); const stop = () => clearTimeout(t); saving.then(stop, stop); return saving; }
// This phone only has its saved copy so far. Lineup changes need the real game, so nobody else's work is undone.
function notLive() { if (liveSeen) return false; toast('Still connecting. Try again in a moment.'); return true; }

// Change something about the game that doesn't touch the rounds.
async function mutate(fn, msg) {
  if (notLive()) return;
  try {
    await slowNote(G.update(cur => {
      const s = normalize(cur);
      return s && s.day === today() ? fn(s) : undefined;
    }));
    if (msg) toast(msg);
    push.nudge(gameId);
  } catch (e) { console.error(e); toast(SAVE_FAILED); }
}
// Change who's playing or how many courts, and plan the rounds again. The change shows straight away; the new rounds follow.
async function replanGame(change, msg, opts) {
  if (notLive() || !S) return;
  const id = gameId, before = structuredClone(S);
  const job = s => replanJob(s, opts);
  const saving = changeRounds(change, job);
  change(S); render(true);
  try {
    await slowNote(saving);
    if (msg) toast(msg);
    push.nudge(id);
  } catch (e) { console.error(e); if (gameId === id) { S = before; render(true); } toast(SAVE_FAILED); }
}

function splitNames(raw) { return raw.split(/[\n,;]+/).map(s => s.trim().replace(/\s+/g, ' ').slice(0, 30)).filter(Boolean); }

let starting = false;
function startGame() {
  const names = draft.names;
  if (!cleanCourt(draft.name)) { const el = $('#game-name'); el?.focus(); el?.scrollIntoView({ block: 'center' }); return toast('Give the game a name first'); }
  // Another phone may have just started one with this name.
  const { clash } = draftNamed();
  if (clash) { render(true); $('#game-name')?.scrollIntoView({ block: 'center' }); return toast(clashText(clash)); }
  const later = draft.when === 'later';
  if (later && !(draft.day && draft.hour)) return;
  if (names.length < (later ? 1 : 4)) return;
  const players = {};
  names.forEach((n, i) => { players[uid() + i] = { name: n, active: true, order: i }; });
  if (starting) return;
  if (!myUid()) {
    // First time on this phone: it needs its sign-in before it can own a game.
    starting = true; toast('Connecting…');
    Promise.race([store.ready, new Promise(r => setTimeout(r, 8000, null))]).then(uid => {
      starting = false;
      if (uid) startGame(); else toast('No signal, so the game can\'t be saved yet. Try again in a moment.');
    });
    return;
  }
  const grp = draft.groupId && findGroup(draft.groupId);
  const title = cleanCourt(draft.name);
  const s = { day: today(), ...(draft.location ? { location: draft.location } : {}), courts: draft.courts, name: title, players, rounds: [], createdAt: Date.now(), winBy: draft.winBy === 1 ? 1 : 2,
    ...(grp ? { group: grp.id } : {}), ...(me ? { host: me } : {}), ...(isLocal() ? {} : { owner: myUid() }) };
  if (later) return savePlan(s);
  document.activeElement?.blur();
  starting = true;
  const btn = $('[data-act="start"]');
  if (btn) { btn.disabled = true; btn.textContent = 'Setting up the rounds…'; }
  const id = draft.planId || newGameId(); // a scheduled game keeps its id, so links to it still work
  planAway(replanJob(s, { includeCurrent: true }).params).then(plan => {
    s.rounds = freshRounds(plan);
    // The game opens right away; if there's no signal it sends on its own once there is.
    const saving = store.put(`games/${id}`, s);
    slowNote(saving).catch(e => { console.error(e); if (gameId === id) { openGame(null); tab = 'home'; render(true); } toast(SAVE_FAILED); });
    if (grp) {
      for (const n of names) { const p = inGroup(grp, n); if (p) p.last = s.day; }
      grp.place = draft.location; grp.courts = draft.courts; grp.winBy = s.winBy; saveGroups();
    }
    // Everyone in the game can enter scores from the start; the organizer can switch it off.
    if (!isLocal()) store.put(`access/${id}/allowAll`, true).catch(() => {});
    clearDraft(); screen = null; hereFilter = '';
    openGame(id); S ||= normalize(structuredClone(s)); tab = 'live'; render(true); window.scrollTo(0, 0); toast('Game on!');
    saving.then(() => push.nudge(id), () => {});
  }).catch(e => { console.error(e); toast('Something went wrong. Try again.'); render(true); })
    .finally(() => { starting = false; });
}

// Schedule the game being set up, or save changes to one that's already scheduled.
function savePlan(s) {
  const id = draft.planId || newGameId();
  s.planned = true;
  s.day = draftDay();
  s.time = draftTime();
  // Any phone may clear a game a day after createdAt (see mayClear and database.rules.json), and phones still on an
  // older version clear every game that isn't today's. Counting from the day it's played keeps a scheduled game safe.
  s.createdAt = Math.max(Date.now(), Date.parse(`${s.day}T00:00:00-07:00`));
  delete s.rounds;
  const edited = !!draft.planId;
  const before = games[id];
  games[id] = s;
  clearDraft(); hereFilter = '';
  screen = { kind: 'plan', id }; tab = 'home';
  render(true); window.scrollTo(0, 0);
  return slowNote(store.put(`games/${id}`, s)).then(() => toast(edited ? 'Changes saved' : `Scheduled for ${whenText(s).replace(/^To/, 'to')}`))
    .catch(e => { console.error(e); if (before) games[id] = before; else delete games[id]; render(true); toast(SAVE_FAILED); });
}
// Put a scheduled game back on the setup screen: to change it, or (when 'now') to tick who's here and start.
function editPlan(id, when) {
  const g = planById(id);
  if (!g || !isOrganizer(g)) return;
  const grp = g.group && findGroup(g.group);
  Object.assign(draft, { planId: id, when, day: g.day, hour: g.time ? +g.time.slice(0, 2) % 12 || 12 : 0, min: g.time ? g.time.slice(3) : '', pm: !g.time || g.time >= '12', name: gameTitle(g), location: g.location || '', courts: g.courts, winBy: winByOf(g),
    groupId: grp ? grp.id : null, names: Object.values(g.players).sort((a, b) => a.order - b.order).map(p => p.name) });
  draft.was = draftKey();
  addHint = null; hereFilter = ''; placeOpen = false; closeDrops();
  screen = grp ? { kind: 'here', gid: grp.id } : { kind: 'setup' };
  window.scrollTo(0, 0); render(true);
}
// What a scheduled game looked like when its setup screen opened, to notice changes that haven't been saved.
const draftKey = () => JSON.stringify([draftDay(), draftTime(), cleanCourt(draft.name), draft.location, draft.courts, draft.winBy, draft.names.map(normName).sort()]);
// A name typed in the box but not added yet counts as added. False if it's already on the list (the note under the box says so).
function takeTyped() {
  const box = $('#add-name');
  if (!box?.value.trim()) return true;
  addTyped(box.value);
  return !addHint;
}
// Adds what was typed to the game being set up. A name that's already on the list is held back, left in the box so a
// last initial can be added.
function addTyped(raw) {
  let dupe = null;
  for (const n of splitNames(raw)) {
    const have = draft.names.find(x => sameName(x, n));
    if (have) dupe = dupe || have; else draft.names.push(n);
  }
  addHint = dupe;
  const old = $('#add-name');
  if (old) old.value = '';
  render(true);
  const box = $('#add-name');
  if (box) { box.value = dupe ? dupe + ' ' : ''; box.focus(); }
}
function clearDraft() { Object.assign(draft, { names: [], name: '', groupId: null, planId: null, when: 'now', day: '', hour: 0, min: '', pm: true, was: '' }); addHint = null; planHint = null; closeDrops(); }

document.addEventListener('click', e => {
  const t = e.target.closest('button, [data-score]');
  // Tapping a value on the time wheel turns to it.
  const wheel = e.target.closest('.wheel');
  if (wheel) { const row = [...wheel.children].indexOf(e.target); if (row !== -1) spinTo(wheel, row); return; }
  // A tap anywhere else closes the calendar or the wheel.
  const dropOut = (calMonth || timeOpen) && !e.target.closest('.when');
  if (dropOut) { closeDrops(); if (t) setTimeout(render); } // whatever was tapped, the drop-down goes
  if (!t) { if (e.target.id === 'scrim') closeSheet(); else if (dropOut && !typing()) render(true); return; }
  const d = t.dataset;
  if (d.tab) {
    if (d.tab === tab && !screen) return window.scrollTo({ top: 0, behavior: isCalm() ? 'auto' : 'smooth' }); // already here: back to the top
    tab = d.tab; lateHint = null; screen = null; window.scrollTo(0, 0); render(true); return; }
  if (d.useName) { draft.name = d.useName; shownHtml = null; return render(true); }
  if (d.month) { calMonth = d.month; return render(true); }
  if (d.day) { draft.when = 'later'; draft.day = d.day; closeDrops(); return render(true); }
  if (d.planOut) return takeFromPlan(screen?.id, d.planOut);
  if (d.planAdd) { planHint = null; return addToPlan(screen?.id, [d.planAdd]); }
  if (d.plan) { planHint = null; screen = { kind: 'plan', id: d.plan }; tab = 'home'; window.scrollTo(0, 0); return render(true); }
  if (d.groupStart) return openHere(d.groupStart);
  if (d.groupEdit) { hereAt = window.scrollY; screen = { kind: 'group', gid: d.groupEdit, from: screen?.kind === 'here' ? 'here' : null }; groupHint = null; window.scrollTo(0, 0); return render(true); }
  if (d.pick) {
    const i = draft.names.findIndex(x => sameName(x, d.pick));
    if (i === -1) draft.names.push(d.pick); else draft.names.splice(i, 1);
    return render(true);
  }
  if (d.gcourts) {
    const g = findGroup(screen?.gid);
    if (!g) return;
    g.courts = +d.gcourts;
    saveGroups(); return render(true);
  }
  if (d.grm) {
    const g = findGroup(screen?.gid);
    if (!g) return;
    g.players = g.players.filter(p => !sameName(p.name, d.grm)); saveGroups();
    toast(`${d.grm} removed from ${g.name || 'the group'}`);
    return render(true);
  }
  if (d.late) {
    if (playerByName(d.late)) return;
    noteInGroup([d.late]);
    lateAdd([d.late]);
    return render(true);
  }
  if (d.go) { tab = d.go; window.scrollTo(0, 0); render(true); return; }
  if (d.courtDel) {
    const [c] = courts.splice(+d.courtDel, 1);
    if (c == null) return;
    saveCourts();
    if (sameName(homeCourt, c)) { homeCourt = courts[0] || ''; saveHome(); }
    // A removed place is gone everywhere on this phone, groups included.
    if (sameName(draft.location, c)) draft.location = '';
    let touched = false;
    for (const g of groups) if (sameName(g.place, c)) { g.place = ''; touched = true; }
    if (touched) saveGroups();
    renderPlaces();
    toast(`${c} removed`);
    return render(true);
  }
  if (d.homeCourt != null) {
    const c = courts[+d.homeCourt];
    if (c == null) return;
    homeCourt = c; saveHome();
    renderPlaces(); render();
    return toast(`${c} is your home court`);
  }
  if (d.courts) { draft.courts = +d.courts; return render(true); }
  if (d.winBy) { draft.winBy = +d.winBy === 1 ? 1 : 2; return render(true); }
  if (d.gwinBy) { const g = findGroup(screen?.gid); if (g) { g.winBy = +d.gwinBy === 1 ? 1 : 2; saveGroups(); } return render(true); }
  if (d.del) { draft.names.splice(+d.del, 1); addHint = null; return render(true); }
  if (t.id === 'me-chip') return openSheet({ type: 'me' });
  if (d.which) { setMe(d.which); push.refresh(store, me, gameId); closeSheet(); return render(true); }
  if (d.me) { setMe(d.me); push.refresh(store, me, gameId); claimSelf(); sheetState = { type: 'me' }; renderSheet(); render(true); return; }
  if (d.allowAll !== undefined) return store.put(`access/${gameId}/allowAll`, access.allowAll === true ? null : true).catch(() => toast('Could not save. Check your connection.'));
  if (d.allow) return store.put(`access/${gameId}/allowed/${d.allow}`, access.allowed?.[d.allow] === true ? null : true).catch(() => toast('Could not save. Check your connection.'));
  if (d.resetPhone) {
    const pid = d.resetPhone, uid = access.claims?.[pid];
    return store.update(`access/${gameId}`, { [`claims/${pid}`]: null, ...(uid ? { [`phones/${uid}`]: null, [`blocked/${uid}`]: true } : {}) })
      .then(() => toast(`Unlinked. The next phone that picks ${name(pid)} gets it.`)).catch(() => toast('Could not save. Check your connection.'));
  }
  if (d.textSize) return setTextSize(d.textSize);
  if (d.theme) return setTheme(d.theme);
  if (d.open) { openGame(d.open); tab = 'live'; window.scrollTo(0, 0); return render(true); }
  if (d.score) {
    const [ri, gi] = d.score.split(':').map(Number);
    const g = S?.rounds?.[ri]?.games?.[gi];
    if (!g) return;
    return openSheet(canScore() ? { type: 'score', ri, gi, sig: sigOf(g) } : { type: 'locked' });
  }
  if (d.bump) { const [side, by] = d.bump.split(':'); sheetState[side] = Math.max(0, Math.min(99, (sheetState[side] ?? 0) + +by)); sheetState.force = false;
    // Only the number and the notes under it change, so quick taps never land on a button that's being redrawn.
    const box = $(`#sheet input[data-side="${side}"]`);
    if (box) box.value = sheetState[side];
    return refreshScoreMeta(); }
  if (d.toggle) {
    const id = d.toggle;
    if (!S?.players[id]) return;
    if (S.players[id].active) return openSheet({ type: 'confirm-left', pid: id }); // one stray tap shouldn't move everyone
    return setHere(id, true);
  }
  if (d.liveWinBy) { const w = +d.liveWinBy === 1 ? 1 : 2; if (w === winByOf(S)) return; return mutate(s => { if (!s) return; s.winBy = w; return s; }, `Games are now win by ${w}`); }
  if (d.liveCourts) {
    const c = +d.liveCourts;
    if (!S || c === S.courts) return;
    return replanGame(s => { s.courts = c; }, `${c} court${c === 1 ? '' : 's'} from the next round`);
  }

  switch (d.act) {
    case 'close': return closeSheet();
    case 'back': return goBack();
    case 'group-new': {
      const g = cleanGroup({ id: newGroupId(), name: '', place: homePlace(), courts: 2, players: [] });
      groups.push(g); saveGroups();
      screen = { kind: 'group', gid: g.id, isNew: true, from: screen?.kind === 'start' ? 'start' : null, later: screen?.later }; groupHint = null;
      window.scrollTo(0, 0); render(true);
      typeIn('#grp-name');
      return;
    }
    case 'group-share': return shareGroup(findGroup(screen?.gid));
    case 'group-del': return openSheet({ type: 'confirm-group-del', gid: screen?.gid });
    case 'group-del-yes': {
      const id = sheetState?.gid; closeSheet();
      const g = findGroup(id);
      groups = groups.filter(x => x.id !== id); saveGroups();
      screen = null; render(true); window.scrollTo(0, 0);
      return toast(`${g?.name || 'Group'} deleted`);
    }
    case 'group-paste': return openSheet({ type: 'paste' });
    case 'paste-read':
      return navigator.clipboard.readText().then(t => { const el = $('#paste-link'); if (el) el.value = t; importFromText(t); }).catch(() => toast('Press and hold the box, then Paste'));
    case 'import-yes': return importGroup(sheetState?.group);
    case 'place-toggle': placeOpen = !placeOpen; return render(true);
    case 'newp': {
      openSheet({ type: 'newp', value: '' });
      typeIn('#newp-name');
      return;
    }
    case 'start': return takeTyped() ? startGame() : undefined;
    case 'plan-save': closeSheet(); draft.when = 'later'; return startGame();
    case 'plan-discard': closeSheet(); draft.was = ''; return goBack();
    case 'reshuffle': return replanGame(() => {}, 'Rounds reshuffled', { includeCurrent: !anyScore(S.rounds) });
    case 'reshuffle-current': return replanGame(() => {}, 'Round reshuffled', { includeCurrent: true });
    case 'left-yes': { const id = sheetState?.pid; closeSheet(); return S?.players[id] && setHere(id, false); }
    case 'end': return openSheet({ type: 'confirm-end' });
    case 'options': return openSheet({ type: 'options' });
    case 'who': sheetState = null; return openSheet({ type: 'me' });
    case 'change-name': {
      sheetState.editName = true; renderSheet();
      const el = $('#me-name'); el?.focus(); el?.select();
      return;
    }
    case 'none-in': draft.names = []; addHint = null; return render(true);
    case 'bell': return bellTap();
    case 'alerts-test': return runAlert(async () => {
      const r = await push.sendTest(10);
      toast(!r.ok ? 'Could not send a test alert' : r.delayed ? 'Lock your phone now. Test alert in about 10 seconds' : 'Test alert sent');
    });
    case 'restart': {
      closeSheet();
      if (notLive()) return;
      const at = Date.now();
      dropPending(gameId);
      return replanGame(s => {
        if (s.createdAt === at) return;
        s.rounds = []; s.createdAt = at;
        for (const p of Object.values(s.players)) p.active = p.active !== false;
      }, 'Fresh start, same crew', { includeCurrent: true }).then(() => { tab = 'live'; window.scrollTo(0, 0); render(true); });
    }
    case 'end-yes': {
      const recap = recapOf(S), id = gameId;
      closeSheet();
      dropPending(id);
      openGame(null);
      tab = 'home'; render(true); window.scrollTo(0, 0);
      if (recap) openSheet({ type: 'recap', recap });
      return slowNote(clearGame(id)).then(() => { if (!recap) toast('Game ended. See you next time!'); }).catch(() => toast(SAVE_FAILED));
    }
    case 'cal': case 'time': {
      const open = d.act === 'cal' ? !calMonth : !timeOpen;
      closeDrops();
      if (open && d.act === 'cal') calMonth = (draft.when === 'later' && draft.day ? draftDay() : today()).slice(0, 7);
      if (open && d.act === 'time') { timeOpen = true; if (!draft.hour) Object.assign(draft, { hour: 6, min: '00', pm: true }); } // the wheel starts at 6:00 PM
      render(true);
      return $('.drop')?.scrollIntoView({ behavior: isCalm() ? 'auto' : 'smooth', block: 'nearest' });
    }
    case 'when-now': Object.assign(draft, { when: 'now', day: '', hour: 0, min: '' }); closeDrops(); return render(true);
    case 'plan-edit': return editPlan(screen?.id, 'later');
    case 'plan-start': return editPlan(screen?.id, 'now');
    case 'plan-share': return openSheet({ type: 'share', id: screen?.id });
    case 'plan-cancel': return openSheet({ type: 'confirm-cancel', id: screen?.id });
    case 'plan-cancel-yes': {
      const id = sheetState?.id;
      closeSheet(); screen = null;
      const saving = clearGame(id);
      delete games[id];
      window.scrollTo(0, 0); render(true);
      return slowNote(saving).then(() => toast('Game cancelled')).catch(() => toast(SAVE_FAILED));
    }
    case 'schedule-page': screen = { kind: 'start', later: true }; window.scrollTo(0, 0); return render(true);
    case 'start-page': screen = { kind: 'start' }; window.scrollTo(0, 0); return render(true);
    case 'lobby': screen = null; tab = 'home'; window.scrollTo(0, 0); return render(true);
    case 'new-game': clearDraft(); draft.when = screen?.later ? 'later' : 'now'; screen = { kind: 'setup' };
      draft.location = homePlace(); draft.winBy = 2; placeOpen = false; window.scrollTo(0, 0); return render(true);
    case 'app-qr': return openSheet({ type: 'app-qr' });
    case 'share': return openSheet({ type: 'share', id: gameId });
    case 'share-send': { const it = shareInfo(sheetState?.id); return it && shareLink(it.url, it.text); }
    case 'save-score': return saveScore();
    case 'clear-score': return patchGame({ score: null, skipped: null }, 'Score cleared');
    case 'skip-game': return patchGame({ score: null, skipped: true }, 'Game skipped. It won\'t count');
    case 'unskip': return patchGame({ score: null, skipped: null }, 'Back on');
  }
});

// ---------- Groups: moving between screens, sending a copy ----------
function openHere(gid) {
  const g = findGroup(gid);
  if (!g) return;
  openGame(null);
  clearDraft(); draft.when = screen?.later ? 'later' : 'now';
  screen = { kind: 'here', gid };
  draft.groupId = gid; draft.courts = g.courts; hereFilter = '';
  // Only a place still on this phone's list is used; one removed in settings stays removed.
  // A group with no usual place uses the home court.
  const pi = g.place ? courtIndex(g.place) : -1;
  draft.location = pi === -1 ? homePlace() : courts[pi];
  draft.winBy = g.winBy === 1 ? 1 : 2;
  placeOpen = false;
  window.scrollTo(0, 0);
  render(true);
}
// A group that never got a name or anyone in it is dropped; one with people but no name gets one.
function tidyGroup(g) {
  if (!g) return;
  if (!g.name && !g.players.length) { groups = groups.filter(x => x !== g); saveGroups(); return; }
  if (!g.name) { g.name = cleanCourt(g.place) || 'My group'; saveGroups(); }
}
let hereAt = 0; // how far down Who's here was when a group was opened from it
function goBack() {
  document.activeElement?.blur?.();
  if (screen?.kind === 'group') {
    const g = findGroup(screen.gid);
    tidyGroup(g);
    if (screen.from === 'here' && findGroup(screen.gid)) { screen = { kind: 'here', gid: screen.gid }; returnTo = hereAt; return render(true); }
  }
  // Leaving a scheduled game with changes that aren't saved: ask first, so a name just added isn't lost.
  if (draft.planId && draft.was && (screen?.kind === 'here' || screen?.kind === 'setup')) {
    if (!takeTyped()) return;
    if (draftKey() !== draft.was) return openSheet({ type: 'plan-unsaved' });
  }
  // Who's here, a one-off game and a new group all start from the Start a game page, so Back returns there.
  // Changing a scheduled game goes back to that game.
  const toStart = screen?.kind === 'here' || screen?.kind === 'setup' || (screen?.kind === 'group' && screen.from === 'start');
  const setup = screen?.kind === 'here' || screen?.kind === 'setup';
  const plan = setup && draft.planId, later = setup ? draft.when === 'later' : screen?.later;
  if (setup) clearDraft();
  screen = plan ? { kind: 'plan', id: plan } : toStart ? { kind: 'start', later } : null; tab = 'home'; groupHint = null;
  window.scrollTo(0, 0);
  render(true);
}
const b64url = str => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = s => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));
function groupLink(g) {
  const url = new URL(location.href);
  url.search = ''; url.hash = '';
  url.searchParams.set('addgroup', b64url(JSON.stringify({ i: g.id, n: g.name, p: g.place, c: g.courts, m: g.players.map(p => p.name) })));
  return url.href;
}
function parseGroupLink(text) {
  const m = String(text || '').match(/addgroup=([\w-]+)/);
  if (!m) return null;
  try {
    const d = JSON.parse(unb64url(m[1]));
    const g = cleanGroup({ id: d.i, name: d.n, place: d.p, courts: d.c, players: Array.isArray(d.m) ? d.m : [] });
    return g.name ? g : null;
  } catch { return null; }
}
function importFromText(text) {
  const g = parseGroupLink(text);
  if (!g) { sheetState = { type: 'paste', bad: true }; return renderSheet(); }
  sheetState = { type: 'import', group: g };
  renderSheet();
}
function importGroup(g) {
  if (!g) return closeSheet();
  const have = findGroup(g.id) || groups.find(x => sameName(x.name, g.name));
  if (have) {
    for (const p of g.players) if (!inGroup(have, p.name)) have.players.push({ name: p.name, last: null });
    if (!have.place && g.place) have.place = g.place;
  } else {
    groups.push({ ...g, players: g.players.map(p => ({ name: p.name, last: null })) });
  }
  if (g.place && courtIndex(g.place) === -1) { courts.push(g.place); saveCourts(); }
  saveGroups();
  closeSheet();
  screen = { kind: 'start' }; tab = 'home';
  render(true);
  toast(have ? `${have.name} updated` : `${g.name} added. Tap it to start a game`);
}
async function shareGroup(g) {
  if (!g) return;
  tidyGroup(g);
  const url = groupLink(g);
  const text = `Here's my Dink&Duck group “${g.name}”. Open the link to add it to your phone.`;
  try {
    if (navigator.share) { await navigator.share({ title: `Dink&Duck group: ${g.name}`, text, url }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Group link copied. Paste it in a text'); } catch { prompt('Copy this link', url); }
}

function saveScore() {
  const { ri, gi, a, b, force } = sheetState;
  if (a == null || b == null) return;
  const problem = scoreProblem(a, b);
  if (problem === TIE) return refreshScoreMeta(); // the note says why; a tie is never saved
  if (problem && !force) { sheetState.force = true; return refreshScoreMeta(); }
  patchGame({ score: { a, b, at: Date.now(), ...(me ? { by: me } : {}) }, skipped: null }, 'Score saved');
}

// ---------- Scores waiting to send ----------
// A score is kept on this phone until the database confirms it. With no signal it still shows (marked "Waiting for
// signal"), survives closing the app, and goes out the next time the game loads.
// Entries: "<game>:<round>:<court index>" -> { patch, sig, at, day }. sig is who was playing, so a score never
// lands on a game that has since been given to other people.
const PENDING_KEY = 'dinkduck.pending';
const sigOf = g => `${[...g.a].sort().join('+')}|${[...g.b].sort().join('+')}`;
const savePending = () => { try { localStorage.setItem(PENDING_KEY, JSON.stringify(pending)); } catch {} };
function unsent(ri, gi) { return !!pending[`${gameId}:${ri}:${gi}`]?.slow; }
function dropPending(id) { for (const k of Object.keys(pending)) if (k.startsWith(id + ':')) delete pending[k]; savePending(); }
const pendingFor = id => Object.entries(pending).filter(([k]) => k.startsWith(id + ':'))
  .map(([key, item]) => { const [, ri, gi] = key.split(':').map(Number); return { key, item, ri, gi }; });
function applyPatch(g, patch) {
  g.score = patch.score || null;
  if (patch.skipped) g.skipped = true; else delete g.skipped;
}
// Put this phone's unsent scores on top of the game it just received.
function withPending(s, id) {
  for (const { item, ri, gi } of pendingFor(id)) {
    const g = s.rounds[ri]?.games[gi];
    if (g && sigOf(g) === item.sig) applyPatch(g, item.patch);
  }
  return s;
}
// Save one game's result from the open score sheet.
function patchGame(patch, msg) {
  const { ri, gi, sig } = sheetState;
  const g = S?.rounds?.[ri]?.games?.[gi];
  if (!g) return closeSheet();
  if (sig && sigOf(g) !== sig) { closeSheet(); return toast('That game just changed. Tap it again to enter the score.'); }
  const key = `${gameId}:${ri}:${gi}`;
  pending[key] = { patch, sig: sigOf(g), at: Date.now(), day: today() };
  savePending();
  applyPatch(g, patch);
  closeSheet();
  toTop();
  render(true);
  sendPending(key, msg);
}
// After a score the page is at its top, with the matchup in view. iPhones move the page to make room for the keyboard
// and again while it slides away, so hold the top until that's over, unless a finger takes the page first.
function toTop() {
  const until = performance.now() + 700;
  let touched = false;
  const stop = () => { touched = true; };
  const on = ['touchstart', 'wheel'];
  on.forEach(t => window.addEventListener(t, stop, { passive: true, once: true }));
  const view = shownView;
  (function hold() {
    if (!touched && shownView === view && window.scrollY) window.scrollTo(0, 0);
    if (!touched && shownView === view && performance.now() < until) return requestAnimationFrame(hold);
    on.forEach(t => window.removeEventListener(t, stop));
  })();
}
function sendPending(key, msg) {
  const item = pending[key], [id, ri, gi] = key.split(':');
  if (!item || sending.get(key) === item) return;
  sending.set(key, item);
  const slow = setTimeout(() => {
    if (pending[key] !== item) return;
    item.slow = true; render();
    toast('Saved on this phone. It sends when you have signal.');
  }, 2500);
  const over = () => {
    clearTimeout(slow);
    if (sending.get(key) === item) sending.delete(key);
    if (pending[key] !== item) return false; // edited again since; that one reports for itself
    delete pending[key]; savePending();
    return true;
  };
  store.update(`games/${id}/rounds/${ri}/games/${gi}`, item.patch)
    .then(() => { if (over()) { if (msg) toast(msg); if (id === gameId) { render(); extendSoon(); } push.nudge(id); } })
    .catch(() => { if (over()) { toast(denied()); if (id === gameId) reloadGame(); } });
}
// The game has loaded: send what was left from last time, unless someone has entered that score since.
function flushPending(id, s) {
  for (const { key, item, ri, gi } of pendingFor(id)) {
    if (sending.get(key) === item) continue;
    const g = s.rounds[ri]?.games[gi];
    if (!g || sigOf(g) !== item.sig || (g.score?.at || 0) > item.at) { delete pending[key]; savePending(); continue; }
    sendPending(key, 'Your saved score was sent');
  }
}
const denied = () => (navigator.onLine === false ? 'Could not save. Check your connection.' : 'Could not save. Only players in this game can enter scores.');

// Ending a game also removes who could edit it.
function clearGame(id) {
  if (isLocal()) return store.put(`games/${id}`, null);
  return store.put(`access/${id}`, null).catch(() => {}).then(() => store.put(`games/${id}`, null));
}

document.addEventListener('input', e => {
  const ds = e.target.dataset || {};
  if (ds.draftName !== undefined) {
    draft.name = e.target.value;
    // Update the Start button and the "required" glow as the name is typed, without redrawing the page.
    e.target.closest('.name-field')?.classList.toggle('need', !cleanCourt(draft.name));
    return refreshDraftNotes();
  }
  if (ds.groupName !== undefined) {
    const g = findGroup(screen?.gid);
    if (g) { g.name = cleanCourt(e.target.value); saveGroups(); }
    return;
  }
  if (ds.meName !== undefined) return renderNameHits(e.target.value);
  if (ds.filter !== undefined) {
    hereFilter = e.target.value;
    const f = normName(hereFilter);
    document.querySelectorAll('.here-list li[data-n]').forEach(li => { li.hidden = !!f && !li.dataset.n.includes(f); });
    return;
  }
  const side = e.target.dataset?.side;
  if (side && sheetState) {
    const v = e.target.value.replace(/\D/g, '').slice(0, 2);
    e.target.value = v;
    sheetState[side] = v === '' ? null : +v;
    sheetState.force = false;
    // Update only the derived bits so the keyboard stays up.
    refreshScoreMeta();
  }
});

// Renaming a court: save when the field loses focus or Enter is pressed.
document.addEventListener('change', e => {
  const ds = e.target.dataset || {};
  const kind = e.target.dataset?.placePick;
  if (kind) {
    const v = e.target.value;
    if (v === NEW_PLACE) {
      const g = kind === 'group' ? findGroup(screen?.gid) : null;
      e.target.value = kind === 'group' ? (g?.place || '') : draft.location;
      openSheet({ type: 'place-new', for: kind });
      typeIn('#place-new-name');
      return;
    }
    setPlace(kind, v);
    return render(true);
  }
  if (e.target.dataset?.gameRename !== undefined) {
    const n = cleanCourt(e.target.value);
    if (!n || !S || n === S.name) { e.target.value = gameTitle(S); return; }
    const { clash } = sameNamed(n, S.location, gameId);
    if (clash) { e.target.value = gameTitle(S); return toast(`${clashText(clash)} Try another name.`); }
    return mutate(s => { if (!s) return; s.name = n; return s; }, 'Game renamed');
  }
  const i = e.target.dataset?.courtRename;
  if (i != null) renameCourt(+i, e.target.value);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && sheetState) return closeSheet();
  if (e.target.dataset?.wheel && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); return spinTo(e.target, Math.round(e.target.scrollTop / ROW) + (e.key === 'ArrowDown' ? 1 : -1)); }
  const ds = e.target.dataset || {};
  if (e.key === 'Enter' && (ds.courtRename != null || ds.gameRename !== undefined || ds.draftName !== undefined || ds.groupName !== undefined || ds.filter !== undefined)) e.target.blur();
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form;
  const input = f.querySelector('input'), raw = input.value;
  if (kind === 'draft-add') {
    addTyped(raw);
  } else if (kind === 'newp') {
    const g = findGroup(screen?.gid);
    const n = cleanPerson(raw);
    if (!g || !n) return;
    const dupe = inGroup(g, n)?.name || draft.names.find(x => sameName(x, n));
    if (dupe) { sheetState.dupe = dupe; sheetState.value = dupe + ' '; renderSheet(); const el = $('#newp-name'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } return; }
    draft.names.push(n);
    closeSheet(); hereFilter = '';
    render(true);
    toast(`${n} added and ticked`);
  } else if (kind === 'paste') {
    importFromText(raw);
  } else if (kind === 'group-add') {
    const g = findGroup(screen?.gid);
    if (!g) return;
    const ticked = [];
    let dupe = null;
    for (const n of splitNames(raw)) {
      const have = inGroup(g, n);
      if (have) { dupe = dupe || have.name; continue; }
      g.players.push({ name: n, last: null });
      // Opened from who's here or who's coming: someone added now is there for this game, so they're ticked too.
      if (screen.from === 'here' && !draft.names.some(x => sameName(x, n))) { draft.names.push(n); ticked.push(n); }
    }
    if (ticked.length) toast(`${ticked.join(', ')} added and ticked for this game`);
    saveGroups();
    groupHint = dupe ? `${dupe} is already in this group. If this is someone else, add a last initial, like “${dupe} B”.` : null;
    render(true);
    const box = $('#grp-add');
    if (box) { box.value = dupe ? dupe + ' ' : ''; box.focus(); }
  } else if (kind === 'place-new') {
    const n = addPlace(raw);
    if (!n) return;
    setPlace(sheetState?.for, n);
    closeSheet(); render(true);
    toast(`${n} saved to your places`);
  } else if (kind === 'court-add') {
    const n = cleanCourt(raw);
    if (!n) return;
    if (courtIndex(n) !== -1) { toast(`${courts[courtIndex(n)]} is already on the list`); return; }
    addPlace(n);
    renderPlaces(); render();
    const box = $('#add-court');
    if (box) { box.value = ''; box.focus(); }
  } else if (kind === 'me') {
    if (raw.trim()) { setMe(raw); push.refresh(store, me, gameId); claimSelf(); closeSheet(); render(true); }
  } else if (kind === 'plan-add') {
    const g = planById(screen?.id), add = [];
    if (!g) return;
    let dupe = null;
    for (const n of splitNames(raw)) {
      const have = inPlan(g, n)?.name || add.find(x => sameName(x, n));
      if (have) dupe = dupe || have; else add.push(n);
    }
    planHint = dupe;
    input.value = '';
    if (add.length) addToPlan(screen.id, add); else render(true);
    const box = $('#plan-name');
    if (box) { box.value = dupe ? dupe + ' ' : ''; if (dupe) box.focus(); else box.blur(); }
  } else if (kind === 'late-add') {
    const add = [], back = [];
    let dupe = null;
    for (const n of splitNames(raw)) {
      const pid = playerByName(n);
      if (add.some(x => sameName(x, n))) dupe = dupe || add.find(x => sameName(x, n));
      else if (!pid) add.push(n);
      else if (S.players[pid].active) dupe = dupe || S.players[pid].name;
      else back.push(n); // someone who left is coming back: same player, not a new one
    }
    lateHint = dupe;
    if (add.length || back.length) { noteInGroup([...add, ...back]); lateAdd([...add, ...back]); }
    render(true);
    const box = $('#late-name');
    if (box) { box.value = dupe ? dupe + ' ' : ''; if (dupe) box.focus(); else box.blur(); }
  }
});

// Marks someone here or gone. Their id is fixed up front so the change can be repeated safely.
function setHere(id, here) {
  const who = S.players[id].name;
  return replanGame(s => { if (s.players[id]) s.players[id].active = here; }, here ? `${who} is back in` : `${who} is out. Later rounds re-planned`);
}
function lateAdd(add) {
  const fresh = add.map(n => ({ n, id: uid() + Date.now().toString(36) }));
  return replanGame(s => {
    let order = Object.keys(s.players).length;
    for (const { n, id } of fresh) {
      const existing = Object.values(s.players).find(p => sameName(p.name, n));
      if (existing) existing.active = true; else s.players[id] = { name: n, active: true, order: order++ };
    }
  }, `${add.join(', ')} added. In from the next round`);
}

document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender) render(); }, 0));

// ---------- Midnight reset ----------
function checkDay() {
  if (S && S.day !== today()) {
    const id = gameId, old = S;
    openGame(null);
    if (mayClear(old)) store.transact(`games/${id}`, cur => (cur && isOver(cur) ? null : undefined)).catch(() => {});
    render();
  }
  cleanupOldGames();
}
// Yesterday's games get cleared by whichever phone notices first.
function cleanupOldGames() {
  for (const [id, g] of Object.entries(games)) {
    if (g && g.day && isOver(g) && mayClear(g)) store.transact(`games/${id}`, cur => (cur && isOver(cur) ? null : undefined)).catch(() => {});
  }
}

// ---------- Following a game ----------
function setUrlGame(id) {
  const u = new URL(location.href);
  if (id) u.searchParams.set('game', id); else u.searchParams.delete('game');
  u.searchParams.delete('code'); // links from the short-lived game-code version
  history.replaceState(history.state, '', u);
}
function openGame(id) {
  if (unwatchGame) { unwatchGame(); unwatchGame = null; }
  if (unwatchAccess) { unwatchAccess(); unwatchAccess = null; }
  access = {}; claimTried = null;
  gameId = id || null;
  S = null; hadSession = false; liveSeen = false; lastRaw = null;
  const snap = gameId && !isLocal() ? loadSnap(gameId) : null;
  if (snap) { S = snap.s; access = snap.access; }
  setUrlGame(gameId);
  try { if (gameId) localStorage.setItem(GAME_KEY, JSON.stringify({ id: gameId, day: today() })); else localStorage.removeItem(GAME_KEY); } catch {}
  if (!gameId) { clearSnap(); return; }
  const watching = gameId;
  let seen = false;
  unwatchGame = store.watch(`games/${watching}`, raw => {
    if (watching !== gameId) return;
    const s = normalize(raw ? structuredClone(raw) : null);
    // A link to a game that's still to come: show its page instead of the courts.
    if (isPlan(s)) {
      games[watching] = raw;
      openGame(null);
      tab = 'home'; screen = { kind: 'plan', id: watching };
      return render(true);
    }
    const had = S;
    S = s && s.day === today() ? s : null;
    if (!S) {
      if (s && mayClear(s)) store.transact(`games/${watching}`, cur => (cur && isOver(cur) ? null : undefined)).catch(() => {});
      const recap = recapOf(had);
      dropPending(watching);
      openGame(null);
      tab = 'home'; screen = null;
      if (sheetState) closeSheet();
      render(true);
      // The organizer ended it: everyone still here gets the final standings.
      if (recap) openSheet({ type: 'recap', recap }); else toast(seen ? 'That game has ended' : 'That game isn\'t running anymore');
      return;
    }
    seen = true; lastRaw = raw;
    flushPending(watching, S);
    withPending(S, watching);
    const first = !liveSeen; liveSeen = true;
    // Alerts follow a game once it's really on, so looking at a scheduled one doesn't silence today's.
    if (first) push.refresh(store, me, watching);
    if (first && snap) hadSession = true;
    saveSnap();
    const changedShape = !hadSession; hadSession = true;
    watchAccess();
    claimSelf();
    render(changedShape);
    extendSoon();
  });
}
// Go back to what the database has, after a save was turned down.
function reloadGame() { if (!lastRaw) return; S = withPending(normalize(structuredClone(lastRaw)), gameId); render(true); }
// What the Share sheet needs for the game on screen or a scheduled one. Null once that game is gone.
function shareInfo(id) {
  const plan = planById(id), g = plan || (id && id === gameId ? S : null);
  if (!g) return null;
  const link = new URL(location.href);
  link.search = ''; link.hash = '';
  link.searchParams.set('game', id);
  const place = gamePlace(g) ? ` at ${g.location}` : '';
  const when = plan ? `, ${dayDateText(g.day)}${g.time ? ` at ${timeLabel(g.time)}` : ''}` : '';
  return { url: link.href, title: gameTitle(g), text: `Dink&Duck: ${gameTitle(g)}${place}${when}` };
}
// A link as a QR code, made on the phone, so it works without signal. Soft joined-up shapes, engraved like the name on
// Home, with the logo in the middle (level Q has room to spare for what it covers). The light behind it ends one square
// past the code: the slimmest edge that still scanned every time in dark mode with some to spare.
// Screens redraw with every live change, so each one is made once.
const qrs = new Map();
const appLink = () => new URL('./', location.href).href; // the app itself, with no game in it
function qrSvg(url) {
  if (qrs.has(url)) return qrs.get(url);
  const qr = qrcode(0, 'Q'); // 0: the smallest size the link fits in
  qr.addData(url); qr.make();
  const n = qr.getModuleCount(), edge = 1;
  const mid = n / 2, hole = 4; // the logo's spot
  const eye = (x, y) => (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
  const on = (x, y) => x >= 0 && y >= 0 && x < n && y < n && !eye(x, y) && Math.hypot(x + 0.5 - mid, y + 0.5 - mid) > hole && qr.isDark(y, x);
  let path = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!on(x, y)) continue;
    // Round a corner only where nothing touches it on either side.
    const u = on(x, y - 1), d = on(x, y + 1), l = on(x - 1, y), r = on(x + 1, y);
    const [a, b, c, e] = [u || l, u || r, d || r, d || l].map(joined => (joined ? 0 : 0.35));
    path += `M${x + a} ${y}H${x + 1 - b}q${b} 0 ${b} ${b}V${y + 1 - c}q0 ${c} ${-c} ${c}H${x + e}q${-e} 0 ${-e} ${-e}V${y + a}q0 ${-a} ${a} ${-a}z`;
  }
  // Phones find the code by these three corner squares, so they stay nearly square.
  const eyes = [[0, 0], [n - 7, 0], [0, n - 7]];
  const box = (x, y, size, round) => `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${round}"/>`;
  const cut = `<path d="${path}"/>${eyes.map(([x, y]) => `<g class="ring">${box(x + 0.5, y + 0.5, 6, 0.5)}</g>`).join('')}`;
  const dots = eyes.map(([x, y]) => box(x + 2, y + 2, 3, 0.3)).join('');
  const svg = `<svg viewBox="${-edge} ${-edge} ${n + 2 * edge} ${n + 2 * edge}" aria-hidden="true">
    <rect class="plate" x="${-edge}" y="${-edge}" width="${n + 2 * edge}" height="${n + 2 * edge}" rx="1.35"/>
    <g class="lit" transform="translate(0.13 0.16)">${cut}${dots}</g><g class="shade" transform="translate(-0.1 -0.12)">${cut}${dots}</g>
    <g class="cut">${cut}</g><g class="dots">${dots}</g>
    <image href="icons/logo-light-256.webp" x="${mid - 3.9}" y="${mid - 3.9}" width="7.8" height="7.8"/></svg>`;
  qrs.set(url, svg);
  return svg;
}
const qrButton = (url, what) => `<button class="qr" data-act="close" aria-label="QR code that opens ${what}. Tap to close">${qrSvg(url)}</button>`;
async function shareLink(url, text) {
  try {
    if (navigator.share) { await navigator.share({ title: 'Dink&Duck', text, url }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Game link copied'); } catch { prompt('Copy this link', url); }
}
setInterval(checkDay, 30_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDay(); });

// ---------- Updating itself ----------
// A phone keeps the app running for days in the background, so coming back to it checks for a new version. sw.js saves
// the whole new set first, then takes over; only then does the page reload, from that saved set, back to the same
// spot. It never waits for the check, and it doesn't reload while anything would be lost (see inUse).
const BACK_KEY = 'dinkduck.back'; // where to be after that reload, for this one time
let saving = 0, savedAt = 0, touchedAt = 0, updateWait = null;
for (const ev of ['pointerdown', 'keydown', 'input']) document.addEventListener(ev, () => { touchedAt = Date.now(); }, { capture: true, passive: true });
// Count the saves on their way: a reload would drop one that hasn't arrived.
function countSaves(st) {
  for (const k of ['put', 'transact', 'update']) {
    const send = st[k];
    st[k] = (...a) => { saving++; return send(...a).finally(() => { saving--; savedAt = Date.now(); }); };
  }
  return st;
}
const halfTyped = () => [...$('#view').querySelectorAll('input')].some(el => el.value !== el.defaultValue);
// The 3 seconds after a save leave time for the round alert that follows it (push.nudge).
const inUse = () => !booted || document.hidden || !!screen || !!sheetState || pressing || spinning.size > 0 || typing() || halfTyped()
  || saving > 0 || Date.now() - Math.max(savedAt, touchedAt) < 3000;
// The files a page is made of, with their ?v= numbers. Same list, same version.
const filesOf = doc => [...doc.querySelectorAll('script[src], link[href]')].map(el => el.getAttribute('src') || el.getAttribute('href')).join(' ');
async function newVersionSaved() {
  // The new sw.js takes over a moment before it has cleared the old set. Wait for that, or the old page is found below.
  const sw = navigator.serviceWorker.controller;
  if (sw && sw.state !== 'activated') await new Promise(done => sw.addEventListener('statechange', () => { if (sw.state === 'activated') done(); }));
  // Opening the app may already have brought the new page; then there's nothing to reload for.
  const saved = await caches.match('index.html').then(res => res?.text()).catch(() => null);
  if (!saved || updateWait || filesOf(new DOMParser().parseFromString(saved, 'text/html')) === filesOf(document)) return;
  const go = () => {
    if (inUse()) return;
    clearInterval(updateWait);
    try { sessionStorage.setItem(BACK_KEY, JSON.stringify({ tab, y: window.scrollY })); } catch {}
    location.reload();
  };
  updateWait = setInterval(go, 1000);
  go();
}
function takeBack() {
  try {
    const b = JSON.parse(sessionStorage.getItem(BACK_KEY) || 'null');
    sessionStorage.removeItem(BACK_KEY);
    return b && ['home', 'live', 'standings', 'players'].includes(b.tab) ? b : null;
  } catch { return null; }
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('controllerchange', newVersionSaved);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) navigator.serviceWorker.getRegistration().then(reg => reg?.update()).catch(() => {}); // no signal: next time
  });
}

// ---------- Boot ----------
(async function boot() {
  renderBell();
  // A ?game= link wins; otherwise reopen the game this phone followed earlier today.
  const params = new URL(location.href).searchParams;
  const fromUrl = params.get('game');
  const groupFromUrl = params.get('addgroup') ? parseGroupLink(location.href) : null;
  if (params.get('addgroup')) { const u = new URL(location.href); u.searchParams.delete('addgroup'); history.replaceState(null, '', u); }
  let last = null;
  try { last = JSON.parse(localStorage.getItem(GAME_KEY) || 'null'); } catch {}
  const back = takeBack(); // just reloaded for a new version
  const start = fromUrl && /^[\w-]{4,40}$/.test(fromUrl) ? fromUrl : last && last.day === today() ? last.id : null;
  // Draw the screen we're heading for now, not after the connection is set up. Taps wait for the store.
  if (start && !groupFromUrl) {
    gameId = start; tab = back?.tab || 'live';
    const snap = loadSnap(start);
    if (snap) { S = snap.s; access = snap.access; }
  }
  document.body.inert = true; // only while the app's own files load; it never waits for the network to sign in
  render();
  try { store = countSaves(await createStore()); } finally { document.body.inert = false; }
  try { localStorage.removeItem('dinkduck.roster'); localStorage.removeItem('dinkduck.groups'); } catch {} // old saved-names list (this device only mode)
  const sync = $('#sync');
  let offTimer;
  store.onConnection(on => { sync.className = 'dot ' + (store.mode === 'local' ? '' : on ? 'on' : 'off'); sync.title = store.mode === 'local' ? 'This device only' : on ? 'Live' : 'Offline';
    clearTimeout(offTimer);
    if (on) { if (offline) { offline = false; render(); } } else offTimer = setTimeout(() => { offline = true; render(); }, 4000); });
  store.onAuth(() => { watchAccess(); claimTried = null; claimSelf(); render(); });
  store.watch('games', v => { games = v || {}; cleanupOldGames();
    // The scheduled game on this screen has just been started: go to its courts.
    const on = screen?.kind === 'plan' && games[screen.id];
    if (on && !on.planned && on.day === today()) { const id = screen.id; screen = null; if (sheetState) closeSheet(); openGame(id); tab = 'live'; window.scrollTo(0, 0); }
    if (!S || tab === 'live' || tab === 'home') render(); });
  openGame(groupFromUrl ? null : start);
  if (gameId) tab = back?.tab || 'live';
  booted = true;
  render();
  if (back) window.scrollTo(0, back.y);
  if (groupFromUrl) openSheet({ type: 'import', group: groupFromUrl });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  await refreshAlerts();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAlerts(); });
})();
