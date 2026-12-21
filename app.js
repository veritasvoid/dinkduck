import { planRounds } from './scheduler.js?v=12';
import { createStore } from './store.js?v=13';
import * as push from './push.js?v=13';

// ---------- Constants ----------
const TZ = 'America/Phoenix';
const ME_KEY = 'dinkduck.me'; // kept on this phone forever, survives the midnight reset
const THEME_KEY = 'dinkduck.theme'; // 'auto' | 'light' | 'dark', per phone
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

function normalize(s) {
  if (!s) return null;
  s.players = s.players || {};
  s.rounds = arr(s.rounds).map(r => ({
    games: arr(r?.games).map(g => ({ ...g, a: arr(g.a), b: arr(g.b), score: g.score || null })),
    byes: arr(r?.byes),
  }));
  return s;
}

// A finished score: first to 11. Win by 2 (the default): a game past 11 ends at a 2-point lead.
// Win by 1: the game ends as soon as a team reaches 11.
const winByOf = s => (s?.winBy === 1 ? 1 : 2);
function scoreProblem(a, b, winBy = winByOf(S)) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return 'Enter both scores.';
  const hi = Math.max(a, b), lo = Math.min(a, b);
  if (hi < 11) return 'Games go to 11.';
  if (winBy === 1) {
    if (hi === lo) return 'A game can\'t end in a tie.';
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
let draft = { location: '', courts: 2, rounds: null, names: [], name: '', groupId: null, winBy: 2 };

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
let screen = null;        // full-screen step before a game: { kind: 'here' | 'group', gid, from }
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
// Games made before organizers existed have no owner; anyone can change those, as before.
const isOrganizer = (s = S) => isLocal() || (!!s && (!s.owner || s.owner === store?.uid));
const inGame = (g, pid) => !!pid && [...g.a, ...g.b].includes(pid);
const isAllowed = pid => !!pid && (access.allowAll === true || access.allowed?.[pid] === true);
// The player this phone is in the current game: its name is linked to this phone and to nobody else's.
const myPlayer = () => { const pid = store?.uid && access.phones?.[store.uid]; return pid && access.claims?.[pid] === store.uid ? pid : null; };
const canManage = () => isOrganizer() || isAllowed(myPlayer());
const canScore = canManage;
// Old games get cleared by whoever is allowed to (the organizer, or anyone once a day has passed).
const mayClear = g => isLocal() || !g.owner || g.owner === store?.uid || (g.createdAt || 0) < Date.now() - 86_400_000;
const playerByName = n => S && Object.keys(S.players).find(id => sameName(S.players[id].name, n));
// Another phone already has this player's name in this game.
const takenElsewhere = pid => !!pid && !!access.claims?.[pid] && access.claims[pid] !== store?.uid;

// Link this phone to the player with its name, if nobody else has. Runs whenever the game, the
// access list or the phone's name changes. Picking another name moves the link.
function claimSelf() {
  if (!S || !S.owner || isLocal() || !store.uid || !access.loaded) return;
  const pid = me ? playerByName(me) : null;
  const cur = myPlayer();
  if (pid === cur && (pid || !access.phones?.[store.uid])) return;
  if (pid && takenElsewhere(pid)) return;
  if (access.blocked?.[store.uid]) return;
  const key = `${gameId}:${pid}:${cur}`;
  if (claimTried === key) return;
  claimTried = key;
  const up = { [`phones/${store.uid}`]: pid || null };
  if (cur && cur !== pid) up[`claims/${cur}`] = null;
  if (pid) up[`claims/${pid}`] = store.uid;
  store.update(`access/${gameId}`, up).catch(e => console.warn('could not link this phone', e));
}
function watchAccess() {
  if (unwatchAccess || !gameId || isLocal() || !store?.uid) return;
  const id = gameId;
  unwatchAccess = store.watch(`access/${id}`, v => {
    if (id !== gameId) return;
    access = { ...(v || {}), loaded: true };
    claimSelf();
    render();
  });
}
// What a phone that can't edit should be told.
function lockedReason() {
  if (!me) return 'Pick your name (top right) so the organizer can let you edit.';
  const pid = playerByName(me);
  if (!pid) return `${me} isn't in this game, so you can watch but not edit.`;
  if (access.blocked?.[store.uid]) return 'The organizer unlinked this phone from this game, so you can watch but not edit.';
  if (takenElsewhere(pid)) return `${me} is already linked to another phone in this game. Ask the organizer to tap “Reset phone” next to your name.`;
  if (!isAllowed(pid)) return 'The organizer hasn\'t let you edit yet. They can do it in Game options on the Courts tab.';
  return 'Hang on, linking this phone…';
}
const todaysGames = () => Object.entries(games).filter(([, g]) => g && g.day === today() && g.players)
  .map(([id, g]) => ({ id, ...normalize(structuredClone(g)) })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
// A game's name: what the organizer called it, else where it is (games from before names existed).
const gameTitle = g => g?.name || g?.location || 'Game';
// A new game is named after its group (or place). If a game with that name is already on today,
// the organizer's name is added ("Barney Farms (Ronnie)"), else a number.
function defaultGameName(base) {
  base = cleanCourt(base) || 'Game';
  const clash = n => todaysGames().some(g => sameName(gameTitle(g), n));
  if (!clash(base)) return base;
  if (me) { const n = cleanCourt(`${base} (${me})`); if (!clash(n)) return n; }
  for (let k = 2; k < 100; k++) { const n = cleanCourt(`${base} ${k}`); if (!clash(n)) return n; }
  return base;
}
// Player names live in the game, and in the organizer's groups on their own phone.
let addHint = null;       // setup screen: { name } when the typed name is already on the list
let lateHint = null;      // Players tab: the same for a late arrival
let alertStatus = 'off';  // this phone's push alert state, see push.status()
let alertBusy = false;

// ---------- Theme ----------
// The rules live in theme.js (loaded in <head> so there's no flash). Auto follows the phone when it
// switches light/dark on its own, otherwise it goes dark from sunset to sunrise.
let theme = window.ddTheme?.choice() || 'auto';
function applyTheme() { window.ddTheme?.apply(theme); }
function setTheme(t) { theme = t; try { localStorage.setItem(THEME_KEY, t); } catch {} applyTheme(); }
window.ddTheme?.darkQuery.addEventListener?.('change', applyTheme);
// Re-check every minute and when the app comes back to the screen, so it flips at sunset while open.
setInterval(applyTheme, 60000);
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
const dupeMsg = n => `There's already a ${n}. If this is someone else, add a last initial, like “${n} B”.`;
function shortDate(d) {
  if (!d) return '';
  const t = today();
  if (d === t) return 'Today';
  const [y, m, day] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day, 12));
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', ...(y !== +t.slice(0, 4) ? { year: 'numeric' } : {}), timeZone: 'UTC' }).format(dt);
}

const name = id => S?.players?.[id]?.name ?? '?';
const activeIds = s => Object.entries(s.players).filter(([, p]) => p.active).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
const isScored = g => g.score && Number.isInteger(g.score.a) && Number.isInteger(g.score.b);
const currentIndex = rounds => { const i = rounds.findIndex(r => r.games.some(g => !isScored(g))); return i === -1 ? rounds.length : i; };
const anyScore = rounds => rounds.some(r => r.games.some(isScored));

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
// Keeps rounds already on court, re-plans the rest for whoever is here now.
function replan(s, { includeCurrent = false } = {}) {
  const rounds = s.rounds;
  let keep = currentIndex(rounds);
  const cur = rounds[keep];
  const curHasScores = cur && cur.games.some(isScored);
  if (cur && !(includeCurrent && !curHasScores)) keep += 1; // current round stays on court
  if (!anyScore(rounds) && includeCurrent) keep = 0;
  keep = Math.min(keep, rounds.length);
  const locked = rounds.slice(0, keep);
  const players = activeIds(s);
  // If someone left mid-round, swap a sitting player into their unscored game.
  const ci = currentIndex(locked);
  if (locked[ci]) patchLeavers(s, locked[ci], players);
  // Plan one full rotation ahead; more rounds get added as play goes on.
  const count = players.length >= 4 ? Math.max(LOOKAHEAD + 1, defaultRounds(players.length, s.courts)) : 0;
  const plan = count && players.length >= 4
    ? planRounds({ players, courts: s.courts, count, history: locked, seed: Date.now(), fixedSits: fixedSits(s) })
    : [];
  s.rounds = [...locked, ...plan.map(r => ({ games: r.games.map(g => ({ ...g, score: null })), byes: r.byes }))];
  return s;
}

// Rounds never run out: when few upcoming rounds are left, add another rotation.
function extend(s) {
  const ci = currentIndex(s.rounds);
  const players = activeIds(s);
  if (players.length < 4 || s.rounds.length - ci - 1 >= LOOKAHEAD) return undefined;
  const count = Math.max(LOOKAHEAD + 1, defaultRounds(players.length, s.courts));
  const plan = planRounds({ players, courts: s.courts, count, history: s.rounds, seed: Date.now(), fixedSits: fixedSits(s) });
  s.rounds = [...s.rounds, ...plan.map(r => ({ games: r.games.map(g => ({ ...g, score: null })), byes: r.byes }))];
  return s;
}
let extending = false;
function extendSoon() {
  if (extending || !S || S.rounds.length - currentIndex(S.rounds) - 1 >= LOOKAHEAD) return;
  if (!canManage()) return;
  extending = true;
  G.update(cur => { const s = normalize(cur); return s && s.day === today() ? extend(s) : undefined; })
    .catch(() => {}).finally(() => { extending = false; });
}

function patchLeavers(s, round, activeList) {
  const here = new Set(activeList);
  for (const g of round.games) {
    if (isScored(g)) continue;
    for (const side of ['a', 'b']) {
      g[side] = g[side].map(p => {
        if (here.has(p)) return p;
        // Prefer not to pull in someone whose sit-out round is fixed.
        const fixed = fixedSits(s);
        const sub = round.byes.find(b => here.has(b) && !(b in fixed)) ?? round.byes.find(b => here.has(b));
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
      if (!isScored(g)) return;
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
function render(force = false) {
  const active = document.activeElement;
  if (!force && active && $('#view').contains(active) && active.tagName === 'INPUT') { pendingRender = true; return; }
  pendingRender = false;
  if (!gameId) tab = 'home';
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const n = todaysGames().length;
  $('#where').textContent = S ? gameTitle(S) : n ? `${n} game${n === 1 ? '' : 's'} today` : 'No game yet today';
  const meChip = $('#me-chip');
  meChip.innerHTML = `${GEAR}<span>${me ? esc(me) : 'Settings'}</span>`;
  meChip.classList.toggle('sel', !!me);
  const v = $('#view');
  if (screen && S && tab !== 'home') screen = null;
  document.body.classList.toggle('focus', !!screen);
  document.body.classList.toggle('home', (!screen && tab === 'home') || screen?.kind === 'start');
  document.body.classList.toggle('nogame', !gameId);
  v.innerHTML = screen ? ({ start: viewStart, here: viewHere, group: viewGroup, setup: viewSetup })[screen.kind]()
    : ({ home: viewHome, live: viewLive, standings: viewStandings, players: viewPlayers })[tab]();
  // The "someone new" sheet keeps what's being typed; it doesn't depend on live data.
  if (sheetState && sheetState.type !== 'newp' && sheetState.type !== 'paste' && !(sheetState.type === 'options' && document.activeElement?.id === 'game-rename')) renderSheet();
  fitBottomBar();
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
  const foot = done
    ? `Final${g.score.at ? ` · ${clock(g.score.at)}` : ''}${g.score.by ? ` · ${esc(g.score.by)}` : ''}`
    : '<span class="tap">Tap to enter score</span>';
  return `
  <button class="card game pop ${done ? 'done' : ''}" data-score="${ri}:${gi}" aria-label="Court ${g.court} score">
    <div class="game-h"><span class="caps">Court ${g.court}</span>${done ? '<span class="pill final">✓ Final</span>' : '<span class="live xs b"><i></i>On court</span>'}</div>
    <div class="team ${aWin ? 'win' : ''}"><span class="swatch"></span><div class="names">${teamNames(g.a)}</div><div class="pts">${done ? g.score.a : '–'}</div></div>
    <div class="team tb ${bWin ? 'win' : ''}"><span class="swatch"></span><div class="names">${teamNames(g.b)}</div><div class="pts">${done ? g.score.b : '–'}</div></div>
    <div class="game-f">${foot}</div>
  </button>`;
}

const CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5l11 7-11 7z"/></svg>';
const PENCIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>';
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
  const bits = [g.location && !sameName(g.location, gameTitle(g)) ? g.location : '', `Round ${Math.min(ci + 1, Math.max(g.rounds.length, 1))}`, `${here} players`].filter(Boolean);
  const tag = g.id === gameId ? '<span class="pill">Open</span>' : mineHere ? '<span class="pill green">You\'re in</span>' : '';
  return `<button class="row" data-open="${esc(g.id)}">
    <span class="live" aria-hidden="true"><i></i></span>
    <span class="t"><span class="b">${esc(gameTitle(g))}</span><span class="xs muted">${esc(bits.join(' · '))}</span></span>
    ${tag || `<span class="chev">${CHEVRON}</span>`}
  </button>`;
}

// Fact of the day: one joke a day about someone from your groups (a different name each day, so nobody
// gets picked on), picked by the date. With no groups yet, a few stand-in names take turns.
const DAY_FACTS = [
  "{n} once lost a rally to the net post. The net post has since retired undefeated.",
  "{n} doesn't hit the net. The net just has a crush on {n}'s serves.",
  "{n}'s third-shot drop is famous. Mostly for where it drops.",
  "The kitchen line is two inches wide. {n} has found every one of those inches.",
  "{n} calls it a lob. The neighbors call it a delivery.",
  "{n} has never been pickled. Brined, marinated and lightly salted, yes.",
  "Scientists still can't explain how {n}'s paddle misses a ball that big.",
  "{n}'s favorite shot is the one the other team just hit.",
  "{n}'s warm-up is legendary. So is the cool-down that follows right after.",
  "The ball has asked to be traded to the other side of {n}'s court.",
  "{n} says the sun was in their eyes. It was an indoor court.",
  "{n} has the fastest hands on the court. Sadly, not the one holding the paddle.",
  "When {n} yells \"mine,\" their partner knows to get ready.",
  "{n}'s serve has two speeds: slow, and into the net.",
  "{n} has invented eleven new ways to say \"out.\" Three of those balls were in.",
  "The fence has a {n}-shaped dent. It's a memorial.",
  "{n} once returned a serve so well it surprised everyone, including {n}.",
  "{n} doesn't lose. {n} donates points to people who need them more.",
  "{n}'s dink is so soft it sometimes never reaches the net.",
  "{n} practices against a wall every day. The wall is still undefeated.",
  "{n} has a lucky paddle. Nobody has said which team the luck is for.",
  "If {n} says \"that was a let,\" it was not a let.",
  "{n} is the only player who can foot-fault while sitting out.",
  "{n}'s Erne attempt is now taught as a cautionary tale.",
  "{n}'s smash is a crowd favorite. The crowd is on the next court, ducking.",
  "{n}'s partner of the day gets a free pass to blame the wind.",
  "{n} once called the score right on the first try. Nobody believed it.",
  "{n} has never met a ball they couldn't frame.",
  "{n} treats the kitchen like a real kitchen: always in it, and something's burning.",
  "Every great player has a nemesis. {n}'s is gravity.",
  "{n}'s backhand is like Bigfoot. People say they've seen it. There's no proof.",
  "{n} says they're \"just warming up.\" It's round six.",
  "{n}'s paddle has a sweet spot. It's still waiting to meet the ball.",
  "{n} is undefeated against every inanimate object except the net.",
  "{n} doesn't chase lobs. {n} lets them think about what they did.",
  "{n}'s strategy: hit it right at them. Bold. Unconventional. Mostly losing.",
  "Ask {n} about their best game. Bring a snack, it's a long story with a twist ending.",
  "{n} brings the energy. The points, {n} leaves for others.",
  "{n} is the reason this app has a Comeback Kid badge. Still waiting on {n} to earn it.",
  "{n} reads the opponent like a book. A book in a language {n} doesn't speak.",
];
const STAND_INS = ['Greg', 'Pat', 'Sam', 'Alex', 'Jordan', 'Chris', 'Taylor'];
const dayNumber = () => { const [y, m, d] = today().split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 86400000); };
// Today's name: everyone in this phone's groups, in a fixed order, one per day.
function nameOfDay() {
  const seen = new Set(), pool = [];
  for (const g of groups) for (const p of g.players) { const k = normName(p.name); if (!seen.has(k)) { seen.add(k); pool.push(p.name); } }
  pool.sort((a, b) => a.localeCompare(b));
  const list = pool.length >= 2 ? pool : STAND_INS;
  return list[dayNumber() % list.length];
}
const factOfDay = () => DAY_FACTS[dayNumber() % DAY_FACTS.length].replaceAll('{n}', nameOfDay());

// Daylight today, from the same sunrise math as auto dark mode. The place is a guess from the phone's
// time zone (Arizona is Phoenix), so no location permission is needed.
const hm = t => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(t);
function daylightCard() {
  const th = window.ddTheme;
  if (!th?.place || !th?.sunTimes) return '';
  const now = new Date(), [lat, lon] = th.place();
  const s = th.sunTimes(now, lat, lon);
  if (!s.rise || !s.set) return '';
  if (now >= s.set) {
    const t = th.sunTimes(new Date(now.getTime() + 86400000), lat, lon);
    return `<section class="card day-card"><div class="day-h"><span class="b">🌙 Sun's down</span>${t.rise ? `<span class="xs muted">Sunrise ${hm(t.rise)}</span>` : ''}</div>
      <p class="xs muted day-sub">Lights on at the courts, or bed. ${esc(nameOfDay())} chooses lights.</p></section>`;
  }
  if (now < s.rise) {
    return `<section class="card day-card"><div class="day-h"><span class="b">🌅 Not up yet</span><span class="xs muted">Sunrise ${hm(s.rise)}</span></div>
      <p class="xs muted day-sub">Sunset today is ${hm(s.set)}.</p></section>`;
  }
  const left = Math.round((s.set - now) / 60000);
  const pct = Math.round(((now - s.rise) / (s.set - s.rise)) * 100);
  const leftTxt = left >= 60 ? `${Math.floor(left / 60)}h ${left % 60}m` : `${left}m`;
  return `<section class="card day-card"><div class="day-h"><span class="b">☀️ Daylight today</span><span class="xs muted"><b>${leftTxt}</b> left</span></div>
    <div class="sunbar" role="img" aria-label="${leftTxt} of daylight left"><i style="width:${pct}%"></i></div>
    <div class="day-h xs muted"><span>Sunrise ${hm(s.rise)}</span><span>Sunset ${hm(s.set)}</span></div></section>`;
}

// Home: the logo, one Start a game button, then any games running today, your groups as quick-start
// chips, daylight and the fact of the day.
function viewHome() {
  const list = todaysGames().sort((a, b) => (b.id === gameId) - (a.id === gameId));
  const live = list.length ? `<section class="home-live">
    <div class="sec-h"><span class="caps live-h"><i class="dot on"></i>Live now</span></div>
    <div class="card rows">${list.map(liveRow).join('')}</div></section>` : '';
  const quick = [...groups].sort((a, b) => groupLast(b).localeCompare(groupLast(a))).slice(0, 6);
  const chips = quick.length ? `<section class="home-quick">
    <div class="sec-h"><span class="caps">Quick start</span><span class="xs muted">Straight to who's here</span></div>
    <div class="quick-chips">${quick.map(g => `<button class="chip quick" data-group-start="${esc(g.id)}">${PLAY}<span>${esc(g.name)}</span></button>`).join('')}</div>
  </section>` : '';
  return `
  <div class="home-top"><button class="chip ghost set-chip" data-act="who" aria-label="Settings">${GEAR}<span>${me ? esc(me) : 'Settings'}</span></button></div>
  <div class="home-hero">
    <img class="dish" src="icons/logo-512.png" alt="Dink&amp;Duck logo">
    <div class="brand big">Dink<span>&amp;</span>Duck</div>
    <p class="dedication">Dedicated to the only guy who can lose points to inanimate objects, Greg.</p>
  </div>
  <button class="btn home-go" data-act="start-page">${PLAY}Start a game</button>
  ${live}
  ${chips}
  <div class="home-cards">
    ${daylightCard()}
    <section class="card greg-card"><div class="caps">Fact of the day</div><p class="greg-q">${esc(factOfDay())}</p></section>
  </div>`;
}

// Start a game: your groups, a one-off game, and adding a group someone shared.
function viewStart() {
  const empty = `<button class="card gcard gcard-empty" data-act="group-new"><span class="gname">Make your first group</span><span class="xs muted">A group remembers your crew, so starting a game is just ticking who's here.</span></button>`;
  return `
  <div class="topbar"><button class="back" data-act="back">‹ Back</button></div>
  <div class="hero tight"><div class="xl b">Start a game</div></div>
  <section>
    <div class="sec-h center-h"><span class="caps">Your groups</span>${groups.length ? '<button class="chip add" data-act="group-new">+ New group</button>' : ''}</div>
    <div class="gcards">${groups.length ? groups.map(groupCard).join('') : empty}</div>
  </section>
  <section>
    <div class="sec-h"><span class="caps">No group</span></div>
    <div class="card rows"><button class="row" data-act="new-game"><span class="ic">${PENCIL}</span><span class="t"><span class="b">One-off game</span><span class="xs muted">Type the names for today only</span></span><span class="chev">${CHEVRON}</span></button></div>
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
    if (p.isNew) return 'New today';
    if (!p.last) return 'Hasn\'t played yet';
    const d = shortDate(p.last);
    return d === 'Today' ? 'Played today' : `Last played ${d}`;
  };
  const used = Math.min(draft.courts, Math.floor(n / 4)), sits = n - used * 4;
  const sub = n < 4 ? 'You need at least 4 to start.'
    : `${used} court${used === 1 ? '' : 's'} in use · ${sits ? `${sits} sit${sits === 1 ? 's' : ''} out each round` : 'everyone plays every round'}`;
  return `
  <div class="topbar"><button class="back" data-act="back">‹ Back</button><button class="back" data-group-edit="${esc(g.id)}">Edit group</button></div>
  <div class="hero tight"><div><div class="xl b">Who's here?</div><div class="muted" style="margin-top:6px">${esc(g.name)} · ${g.players.length} player${g.players.length === 1 ? '' : 's'}</div></div></div>
  ${nameField(g.name)}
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
    <button class="btn" data-act="start" ${n < 4 ? 'disabled' : ''}>${n < 4 ? `Tick at least 4 players${n ? ` (${n} so far)` : ''}` : `Start with ${n} players`}</button>
    <p class="xs muted">${sub}</p>
  </div></div>`;
}

// A group's own page: name, usual place and courts, who's in it, send a copy, delete.
function viewGroup() {
  const g = findGroup(screen.gid);
  if (!g) { screen = null; return viewHome(); }
  const n = g.players.length;
  return `
  <div class="topbar"><button class="back" data-act="back">‹ Back</button></div>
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
    ${n ? `<div class="card grp-list" style="margin-top:12px"><ul class="plist">${[...g.players].sort((a, b) => a.name.localeCompare(b.name)).map(p => `<li><span class="nm">${esc(p.name)}</span><button class="rm" data-grm="${esc(p.name)}" aria-label="Remove ${esc(p.name)} from the group">Remove</button></li>`).join('')}</ul></div>`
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
  if (!rounds.length) return `<div class="note">Add at least 4 players to build rounds.</div>`;
  const ci = Math.min(currentIndex(rounds), rounds.length - 1);
  const r = rounds[ci];
  const upcoming = rounds.slice(ci + 1).map((x, k) => roundCard(x, ci + 1 + k, 'next')).join('');
  const done = rounds.slice(0, ci).map((x, k) => roundCard(x, k, 'past')).reverse().join('');
  const mine = me && r.games.find(g => [...g.a, ...g.b].some(isMe));
  const myLine = !me ? `<button class="note" data-act="who" style="display:block;width:100%;text-align:left;margin-bottom:16px">Tap to pick your name, so your games stand out. Your phone remembers it.</button>`
    : mine ? `<div class="note" style="margin-bottom:16px">${esc(me)}, you're on <b>Court ${mine.court}</b> this round.</div>`
    : r.byes.some(isMe) ? `<div class="note" style="margin-bottom:16px">${esc(me)}, you're sitting out this round.</div>` : '';
  // A full rotation is the one natural finish line: offer the organizer to end the day (once per rotation).
  const played = currentIndex(rounds);
  const rot = defaultRounds(activeIds(S).length, S.courts);
  const nudgeKey = `${gameId}:${played}`;
  const nudge = isOrganizer() && played > 0 && played % rot === 0 && nudgeSeen() !== nudgeKey
    ? `<section class="card nudge" role="status">
      <div class="b nudge-h">🏁 That's a full rotation</div>
      <p class="xs muted nudge-p">${played} rounds played, so everyone has had a fair turn. Keep going, or call it a day?</p>
      <div class="nudge-b"><button class="btn plain" data-nudge-keep="${esc(nudgeKey)}">Keep playing</button><button class="btn" data-act="end">End the day</button></div>
    </section>` : '';
  const endBtn = isOrganizer() ? `<button class="btn soft end-day" data-act="end">End the day</button>` : '';
  return `
  ${gameBar()}
  ${nudge}
  <div class="hero">
    <div><div class="caps game-name">${esc(gameTitle(S))}</div><div class="live caps" style="margin-top:10px"><i></i>Live now</div><div class="xl b" style="margin-top:8px">Round ${ci + 1}</div></div>
    <div class="muted">${ci} played</div>
  </div>
  ${roundTools()}
  ${myLine}
  <section class="stack">${r.games.map((g, gi) => gameCard(g, ci, gi)).join('')}</section>
  ${r.byes.length ? `<section><div class="sec-h"><span class="caps">Sitting out</span></div><div class="chips">${r.byes.map(p => `<span class="chip sit">${nm(p)}</span>`).join('')}</div></section>` : ''}
  ${endBtn}
  ${upcoming ? `<section><div class="sec-h"><span class="caps">Coming up</span><span class="xs muted">Changes if someone joins or leaves</span></div><div class="stack">${upcoming}</div></section>` : ''}
  ${done ? `<section><div class="sec-h"><span class="caps">Finished</span><span class="xs muted">Tap a game to fix its score</span></div><div class="stack">${done}</div></section>` : ''}`;
}

const NUDGE_KEY = 'dinkduck.rotationNudge';
const nudgeSeen = () => { try { return localStorage.getItem(NUDGE_KEY) || ''; } catch { return ''; } };

// Under the round: win by 2 or 1 (anyone who can edit flips it), and the Game options button.
function roundTools() {
  const w = winByOf(S);
  const seg = canManage()
    ? `<div class="seg mini" role="group" aria-label="Games to 11">${[2, 1].map(x => `<button data-live-win-by="${x}" class="${w === x ? 'on' : ''}">Win by ${x}</button>`).join('')}</div>`
    : `<span class="pill">To 11 · win by ${w}</span>`;
  const opts = canManage() ? `<button class="chip ghost" data-act="options"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h4M12 17h8"/><circle cx="16" cy="7" r="2"/><circle cx="10" cy="17" r="2"/></svg>Game options</button>` : '';
  return `<div class="round-tools">${seg}${opts}</div>`;
}

// Compact round card used for upcoming and finished rounds.
function roundCard(r, ri, kind) {
  return `
    <div class="card round ${kind}">
      <div class="round-h"><span class="b">Round ${ri + 1}</span>${r.byes.length ? `<span class="xs muted">Sitting out: <b>${r.byes.map(nm).join(', ')}</b></span>` : ''}</div>
      ${r.games.map((g, gi) => {
        const done = isScored(g);
        const aw = done && g.score.a > g.score.b;
        const inner = `
          <span class="xs muted" style="width:24px">C${g.court}</span>
          <span class="t"><div class="${aw ? 'w' : ''}">${g.a.map(nm).join(' & ')}</div><div class="${done && !aw ? 'w' : ''}">${g.b.map(nm).join(' & ')}</div></span>
          <span class="sc">${done ? `${g.score.a}<br>${g.score.b}` : '<span class="muted xs">vs</span>'}</span>`;
        return kind === 'past' ? `<button class="mini" data-score="${ri}:${gi}">${inner}</button>` : `<div class="mini">${inner}</div>`;
      }).join('')}
    </div>`;
}

const loading = () => `<div class="empty"><div class="lg b">Loading game…</div></div>`;
// Strip above a game: jump back to the list of games, or share this game's link.
function gameBar() {
  const others = todaysGames().filter(g => g.id !== gameId).length;
  return `<div class="gamebar">
    <button class="chip ghost" data-act="lobby"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>Home${others ? ` · ${others + 1} games` : ''}</button>
    <button class="chip ghost" data-act="share"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>Share link</button>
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
    <div class="podium pop">${[1, 0, 2].map(i => rows[i] && rows[i].gp ? podiumSpot(rows[i], i + 1) : '<div></div>').join('')}</div>
  </section>
  <section class="hl">
    ${streak && streak.best > 1 ? `<div class="card"><div class="caps">Hot streak</div><div class="lg b" style="margin-top:8px">${esc(name(streak.id))}</div><div class="xs muted">${streak.best} wins in a row</div></div>` : ''}
    ${scorer ? `<div class="card"><div class="caps">Most points</div><div class="lg b" style="margin-top:8px">${esc(name(scorer.id))}</div><div class="xs muted">${scorer.pf} points scored</div></div>` : ''}
    ${biggest ? `<div class="card" style="grid-column:1/-1"><div class="caps">Biggest win</div><div class="lg b" style="margin-top:8px">${biggest.a}-${biggest.b}</div><div class="xs muted">${biggest.win.map(nm).join(' & ')} in round ${biggest.round}</div></div>` : ''}
  </section>
  ${badges.length ? `<section>
    <div class="sec-h"><span class="caps">Badges</span><span class="xs muted">${badges.length} earned today</span></div>
    <div class="badges">${badges.map(b => `
      <div class="card badge t-${b.tone} pop">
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
function nameField(base) {
  return `<section>
    <label class="caps" for="game-name">Name this game</label>
    <div class="field"><input id="game-name" data-draft-name value="${esc(draft.name)}" maxlength="${COURT_MAX}" placeholder="${esc(defaultGameName(base))}" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
    <p class="xs muted" style="margin:8px 4px 0">Leave it blank to use “${esc(defaultGameName(base))}”. Everyone sees this name on the home screen.</p>
  </section>`;
}
function winBySeg(cur, attr = 'win-by') {
  return `<div class="seg">${[2, 1].map(w => `<button data-${attr}="${w}" class="${cur === w ? 'on' : ''}">Win by ${w}</button>`).join('')}</div>`;
}

function viewSetup() {
  const n = draft.names.length;
  return `
  <div class="topbar"><button class="back" data-act="back">‹ Back</button></div>
  <div class="hero tight"><div><div class="caps">One-off game</div><div class="xl b" style="margin-top:8px">Game settings</div></div></div>
  ${nameField(draft.location)}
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
    ${n ? `<div class="card" style="margin-top:12px"><ul class="plist">${draft.names.map((p, i) => `<li><span class="num">${i + 1}</span><span class="nm">${esc(p)}</span><button class="x" data-del="${i}" aria-label="Remove ${esc(p)}">✕</button></li>`).join('')}</ul></div>`
      : '<p class="xs muted" style="margin:8px 4px 0">Type everyone who\'s playing today. Names stay with this game only and aren\'t saved for next time.</p>'}
  </section>
  <div class="startbar"><div class="wrap">
    <button class="btn" data-act="start" ${n < 4 ? 'disabled' : ''}>${n < 4 ? `Add at least 4 players${n ? ` (${n} so far)` : ''}` : `Start with ${n} players`}</button>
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
  <div class="hero"><div><div class="caps">${esc(gameTitle(S))}${S.location && !sameName(S.name, S.location) ? ` · ${esc(S.location)}` : ''}</div><div class="xl b" style="margin-top:8px">Players</div></div><div class="muted">${activeIds(S).length} here</div></div>
  ${!org ? '' : lateFromGroup()}
  ${!org ? '' : `<section>
    <label class="caps" for="late-name">Add a player</label>
    <form class="field" data-form="late-add"><input id="late-name" name="n" placeholder="Name" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${lateHint ? `<p class="hint warn" role="alert">${esc(dupeMsg(lateHint))}</p>` : ''}
    <p class="xs muted" style="margin:8px 4px 0">They join from the next round.${gameGroup() ? ` New names are also saved to ${esc(gameGroup().name)}.` : ''}</p>
  </section>`}
  <section>
    <div class="card"><ul class="plist">${ids.map((id, i) => {
      const p = S.players[id], r = byId[id] || { gp: 0, sits: 0 };
      return `<li class="${p.active ? '' : 'gone'}"><span class="num">${i + 1}</span><span class="nm">${esc(p.name)}<div class="xs muted" style="font-weight:500">${r.gp} played · ${r.sits} sat</div></span>
        ${org ? `<button class="toggle ${p.active ? '' : 'off'}" data-toggle="${id}">${p.active ? 'Here' : 'Left'}</button>` : `<span class="xs muted">${p.active ? 'Here' : 'Left'}</span>`}</li>`;
    }).join('')}</ul></div>
    ${org ? '<p class="xs muted" style="margin:8px 4px 0">Tap “Here” when someone leaves early. Their upcoming games get re-planned.</p>' : ''}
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
// Remember who played today in this game's group, and add anyone new to it.
function noteInGroup(names) {
  const g = gameGroup();
  if (!g) return;
  for (const n of names) {
    const p = inGroup(g, n);
    if (p) p.last = today(); else g.players.push({ name: cleanPerson(n), last: today() });
  }
  saveGroups();
}

// Organizer's view of each player: can they edit, and is their phone linked?
const ownerView = () => !isLocal() && !!S?.owner && S.owner === store?.uid;
function editInfo(id) {
  if (!ownerView()) return '';
  const linked = access.claims?.[id];
  const line = t => `<div class="xs muted edit-info">${t}</div>`;
  if (linked === store.uid) return line('This phone');
  if (!isAllowed(id)) return '';
  return line(linked ? `On their phone · <button class="linkish" data-reset-phone="${esc(id)}">Reset phone</button>` : 'Hasn\'t opened the game on their phone yet');
}
function editChip(id) {
  if (!ownerView() || access.allowAll === true || access.claims?.[id] === store.uid) return '';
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
function refreshScoreMeta() {
  const { a, b, force } = sheetState;
  const problem = a == null && b == null ? null : scoreProblem(a, b);
  $('#score-problem').innerHTML = problemHtml(problem, force);
  const btn = $('#save-score');
  btn.disabled = a == null || b == null;
  btn.textContent = force && problem ? 'Save anyway' : 'Save score';
}

function openSheet(state) { sheetState = state; renderSheet(); const sh = $('#sheet'), sc = $('#scrim'); sh.hidden = sc.hidden = false; requestAnimationFrame(() => { sh.classList.add('show'); sc.classList.add('show'); }); }
function closeSheet() { sheetState = null; const sh = $('#sheet'), sc = $('#scrim'); sh.classList.remove('show'); sc.classList.remove('show'); setTimeout(() => { if (!sheetState) { sh.hidden = sc.hidden = true; sh.innerHTML = ''; } }, 250); if (pendingRender) render(); }

function renderSheet() {
  const sh = $('#sheet');
  if (sheetState.type === 'score') {
    const { ri, gi } = sheetState;
    const g = S?.rounds?.[ri]?.games?.[gi];
    if (!g) return closeSheet();
    if (sheetState.a === undefined) { sheetState.a = g.score?.a ?? null; sheetState.b = g.score?.b ?? null; }
    const { a, b } = sheetState;
    const problem = a == null && b == null ? null : scoreProblem(a, b);
    const forcing = sheetState.force;
    // Keep focus/caret if the user is typing in a score box.
    const focused = document.activeElement?.dataset?.side;
    sh.innerHTML = `
    <div class="wrap">
      <div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">Round ${ri + 1} · Court ${g.court}</div><div class="lg b" style="margin-top:4px">${isScored(g) ? 'Edit score' : 'Enter score'}</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <div class="card">
        ${['a', 'b'].map(side => `
        <div class="score-row team ${side === 'b' ? 'tb' : ''}"><span class="swatch"></span><div class="names">${teamNames(g[side])}</div>
          <div class="score-ctl"><button data-bump="${side}:-1" aria-label="Minus one">−</button><input data-side="${side}" inputmode="numeric" pattern="[0-9]*" value="${sheetState[side] ?? ''}" placeholder="0" aria-label="Score"><button data-bump="${side}:1" aria-label="Plus one">+</button></div>
        </div>`).join('')}
      </div>
      <div class="quick" style="margin-top:12px"><button data-eleven="a">Top team won 11-…</button><button data-eleven="b">Bottom team won 11-…</button></div>
      <div id="score-problem">${problemHtml(problem, forcing)}</div>
      <div class="stack" style="margin-top:24px">
        <button class="btn" id="save-score" data-act="save-score" ${a == null || b == null ? 'disabled' : ''}>${forcing && problem ? 'Save anyway' : 'Save score'}</button>
        ${isScored(g) ? `<button class="btn plain" data-act="clear-score">Clear this score</button>${g.score.at ? `<p class="xs muted" style="text-align:center;margin:0">Last saved at ${clock(g.score.at)}</p>` : ''}` : ''}
      </div>
    </div>`;
    if (focused) { const el = sh.querySelector(`input[data-side="${focused}"]`); if (el) { el.focus(); const v = el.value; el.setSelectionRange(v.length, v.length); } }
  } else if (sheetState.type === 'newp') {
    const g = findGroup(screen?.gid);
    if (!g) return closeSheet();
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Someone new</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <form data-form="newp">
        <label class="caps" for="newp-name">Their name</label>
        <div class="field"><input id="newp-name" name="n" value="${esc(sheetState.value || '')}" maxlength="30" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
        ${sheetState.dupe ? `<p class="hint warn" role="alert">There's already a ${esc(sheetState.dupe)} in ${esc(g.name)}. If this is someone else, add a last initial, like “${esc(sheetState.dupe)} B”.</p>` : ''}
        <div class="set-h sw-row"><span class="b">Keep them in ${esc(g.name)} for next time</span><button type="button" class="toggle sw ${sheetState.keep ? '' : 'off'}" data-act="newp-keep" aria-pressed="${sheetState.keep}" aria-label="Keep them in the group"></button></div>
        <button class="btn" type="submit">Add and tick</button>
      </form></div>`;
  } else if (sheetState.type === 'paste') {
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Add a group</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted" style="margin-top:0">Did someone send you a group link? Copy it (press and hold the link, then Copy) and paste it here.</p>
      <form data-form="paste" class="stack">
        <div class="field"><input id="paste-link" name="n" placeholder="Paste the link here" autocomplete="off" autocapitalize="off" enterkeyhint="done"></div>
        ${sheetState.bad ? '<p class="hint warn" role="alert">That doesn\'t look like a group link. Ask them to send it again.</p>' : ''}
        ${navigator.clipboard?.readText ? '<button class="btn plain" type="button" data-act="paste-read">Paste from clipboard</button>' : ''}
        <button class="btn" type="submit">Add group</button>
      </form></div>`;
  } else if (sheetState.type === 'import') {
    const g = sheetState.group, have = findGroup(g.id) || groups.find(x => sameName(x.name, g.name));
    const fresh = have ? g.players.filter(p => !inGroup(have, p.name)).length : 0;
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="caps">Group from a link</div>
      <div class="lg b" style="margin-top:4px">${esc(g.name)}</div>
      <p class="muted">${g.players.length} player${g.players.length === 1 ? '' : 's'}${g.place ? ` · ${esc(g.place)}` : ''} · ${g.courts} court${g.courts === 1 ? '' : 's'}</p>
      ${have ? `<p class="note">You already have this group. ${fresh ? `Adding the link brings in ${fresh} new name${fresh === 1 ? '' : 's'}. Nobody is removed.` : 'Everyone in the link is already in it.'}</p>` : ''}
      <div class="stack" style="margin-top:16px">
        <button class="btn" data-act="import-yes">${have ? 'Update my group' : 'Add to this phone'}</button>
        <button class="btn plain" data-act="close">No thanks</button>
      </div></div>`;
  } else if (sheetState.type === 'confirm-group-del') {
    const g = findGroup(sheetState.gid);
    if (!g) return closeSheet();
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="lg b">Delete ${esc(g.name || 'this group')}?</div>
      <p class="muted">Its ${g.players.length} name${g.players.length === 1 ? '' : 's'} are removed from this phone. Games already running aren't affected.</p>
      <div class="stack">
        <button class="btn" data-act="group-del-yes">Delete group</button>
        <button class="btn plain" data-act="close">Keep it</button>
      </div></div>`;
  } else if (sheetState.type === 'locked') {
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="lg b">Watching only</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted" style="margin-top:0">${esc(lockedReason())}</p>
      <div class="stack">${me ? '' : '<button class="btn" data-act="who">Pick your name</button>'}<button class="btn plain" data-act="close">OK</button></div></div>`;
  } else if (sheetState.type === 'options') {
    if (!S || !canManage()) return closeSheet();
    const ci = currentIndex(S.rounds), org = isOrganizer();
    const ids = Object.entries(S.players).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
    const focused = document.activeElement?.id === 'game-rename';
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">${esc(gameTitle(S))}</div><div class="lg b" style="margin-top:4px">Game options</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      ${org ? `<section class="set">
        <label class="caps" for="game-rename">Game name</label>
        <div class="field"><input id="game-rename" data-game-rename value="${esc(gameTitle(S))}" maxlength="${COURT_MAX}" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
      </section>` : ''}
      ${ownerView() ? `<section class="set">
        <div class="card pad">${allowAllSwitch()}
          <p class="xs muted" style="margin:8px 0 0">${access.allowAll === true ? 'Every player can enter scores and change the lineup from their own phone.' : 'Or let just the players who run things edit.'} People not in the game can only watch. Only your phone can end or restart the game.</p>
        </div>
        ${access.allowAll === true ? '' : `<div class="card" style="margin-top:12px"><ul class="plist">${ids.map(id => `<li><span class="nm">${esc(name(id))}${editInfo(id)}</span>${editChip(id)}</li>`).join('')}</ul></div>`}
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
      </section></div>`;
    if (focused) { const el = $('#game-rename'); if (el) { el.focus(); const v = el.value; el.setSelectionRange(v.length, v.length); } }
  } else if (sheetState.type === 'confirm-end') {
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="lg b">End the day or start over?</div>
      <p class="muted">This changes it for everyone and can't be undone.</p>
      <div class="stack">
        <button class="btn" data-act="end-yes">End day: clear everything</button>
        <button class="btn green" data-act="restart">Start over with the same players</button>
        <button class="btn plain" data-act="close">Keep playing</button>
      </div></div>`;
  } else if (sheetState.type === 'place-new') {
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div class="lg b">Add a place</div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <p class="muted">It's saved to your places on this phone, so next time it's in the list.</p>
      <form class="field" data-form="place-new"><input id="place-new-name" name="c" maxlength="${COURT_MAX}" placeholder="Like “Riverside Park”" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form></div>`;
  } else if (sheetState.type === 'me') {
    const names = S ? Object.values(S.players).sort((x, y) => x.order - y.order).map(p => p.name) : [];
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">This phone</div><div class="lg b" style="margin-top:4px">You &amp; your settings</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <section class="set">
        <div class="set-h"><span class="b">Your name</span><span class="xs muted">Highlights your games${push.enabled() && push.supported() ? ' and picks your alerts' : ''}</span></div>
        ${names.length ? `<div class="chips">${names.map(n => `<button class="chip ${me && sameName(n, me) ? 'sel' : 'ghost'}" data-me="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
        <form class="field" data-form="me" style="margin-top:12px"><input name="n" placeholder="${names.length ? 'Or type your name' : 'Your name'}" value="${esc(me)}" autocomplete="off" autocapitalize="words"><button class="btn green" type="submit">Save</button></form>
      </section>
      ${push.enabled() ? `<section class="set" id="alerts">${alertsBlock()}</section>` : ''}
      <section class="set" id="places">${placesBlock()}</section>
      <section class="set">
        <div class="set-h"><span class="b">Appearance</span></div>
        <div class="seg">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button data-theme="${v}" class="${theme === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${theme === 'auto' ? `<p class="xs muted" style="margin-top:8px">${autoHint()}</p>` : ''}
      </section></div>`;
  }
}

// ---------- My places (in settings) ----------
function placesBlock() {
  const list = courts.length ? `<div class="card roster"><ul class="plist">${courts.map((c, i) => `<li>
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
function renderPlaces() { const el = sheetState?.type === 'me' && $('#places'); if (el) el.innerHTML = placesBlock(); }

// ---------- Alerts ----------
const BELL = '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>';
const BELL_OFF = BELL + '<path d="M3 3l18 18"/>';
function bellHtml() {
  const muted = alertStatus === 'muted', on = alertStatus === 'on';
  return `<svg viewBox="0 0 24 24" fill="${on ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${muted ? BELL_OFF : BELL}</svg>`;
}
function renderBell() {
  const b = $('#bell');
  if (!b) return;
  b.innerHTML = bellHtml();
  b.className = 'bell ' + alertStatus;
  b.setAttribute('aria-label', alertStatus === 'on' ? 'Alerts on. Tap to mute' : alertStatus === 'muted' ? 'Alerts muted. Tap to unmute' : 'Turn on round alerts');
  b.setAttribute('aria-pressed', String(alertStatus === 'muted'));
}
async function refreshAlerts() {
  // Alerts switched off for everyone (config.js): no bell and no alerts in settings.
  if (!push.enabled()) alertStatus = 'unsupported';
  else try { alertStatus = await push.status(); } catch { alertStatus = 'unsupported'; }
  renderBell();
  if (sheetState?.type === 'me') { const el = $('#alerts'); if (el) el.innerHTML = alertsBlock(); }
}
async function runAlert(fn) {
  if (alertBusy) return;
  alertBusy = true;
  if (sheetState?.type === 'me') $('#alerts')?.classList.add('busy');
  try { await fn(); } catch (e) { console.error(e); toast('Something went wrong with alerts'); }
  alertBusy = false;
  $('#alerts')?.classList.remove('busy');
  await refreshAlerts();
}
function enableAlerts() {
  if (!me) { toast('Pick your name first, so alerts know who you are'); return; }
  return runAlert(async () => {
    try { await push.enable(store, me, gameId); toast(`Alerts on for ${me}`); }
    catch (e) { toast(e.message === 'blocked' ? 'Alerts are blocked in your settings' : e.message === 'dismissed' ? 'Alerts not turned on' : 'Could not turn on alerts'); }
  });
}
function bellTap() {
  if (alertStatus === 'on' || alertStatus === 'muted') {
    return runAlert(async () => {
      const mute = alertStatus === 'on';
      await push.setMuted(store, mute);
      toast(mute ? 'Alerts muted on this phone' : 'Alerts back on');
    });
  }
  openSheet({ type: 'me' });
  setTimeout(() => $('#alerts')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 280);
}
function alertsBlock() {
  const st = alertStatus;
  const head = `<div class="set-h"><span class="b">Round alerts</span>${st === 'on' ? '<span class="pill green">On</span>' : st === 'muted' ? '<span class="pill red">Muted</span>' : ''}</div>`;
  const pitch = '<p class="xs muted" style="margin:0 0 12px">Get a buzz when a round starts: which court, your partner and who you\'re up against, or that you\'re sitting.</p>';
  if (st === 'install') return head + pitch + `<div class="note">On iPhone, alerts work from the home screen app. Tap <b>Share</b>, then <b>Add to Home Screen</b>, open Dink&amp;Duck from there and come back here. Needs iOS 16.4 or later.</div>`;
  if (st === 'unsupported') return head + `<div class="note">This browser can't show alerts. On iPhone, add Dink&amp;Duck to your home screen (iOS 16.4+). On Android, use Chrome.</div>`;
  if (st === 'blocked') return head + `<div class="note red">Alerts are blocked for Dink&amp;Duck. Turn them on in your phone's Settings › Notifications, then come back.</div>`;
  if (st === 'off') return head + pitch + `<button class="btn green" data-act="alerts-on">${me ? `Turn on alerts for ${esc(me)}` : 'Pick your name above first'}</button>`;
  const muted = st === 'muted';
  return head + `<p class="xs muted" style="margin:0 0 12px">${muted ? 'Muted on this phone until you turn them back on. The bell up top does the same.' : `You'll get a buzz when ${me ? esc(me) + ' is' : "you're"} up or sitting. Tap the bell up top to mute.`}</p>
    <div class="stack">
      <button class="btn ${muted ? 'green' : 'plain'}" data-act="alerts-mute">${muted ? 'Unmute alerts' : 'Mute alerts'}</button>
      ${push.workerReady() ? '<button class="btn plain" data-act="alerts-test">Send me a test alert</button><p class="xs muted" style="margin:0 4px">It arrives about 10 seconds later, so lock your phone first to hear it the way you will on court.</p>' : '<p class="xs muted" style="margin:0 4px">Alerts start once the organizer finishes the push setup.</p>'}
      <button class="btn soft" data-act="alerts-off">Turn off alerts on this phone</button>
    </div>`;
}

// ---------- Actions ----------
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1800); }

async function mutate(fn, msg) {
  try {
    await G.update(cur => {
      const s = normalize(cur);
      if (s && s.day !== today()) return fn(null);
      return fn(s);
    });
    if (msg) toast(msg);
    push.nudge(gameId);
  } catch (e) { console.error(e); toast('Could not save. Check your connection.'); }
}

function splitNames(raw) { return raw.split(/[\n,;]+/).map(s => s.trim().replace(/\s+/g, ' ').slice(0, 30)).filter(Boolean); }

function startGame() {
  const names = draft.names;
  if (names.length < 4) return;
  const players = {};
  names.forEach((n, i) => { players[uid() + i] = { name: n, active: true, order: i }; });
  if (!isLocal() && !store.uid) { toast('Could not sign in. Check your connection and try again.'); return; }
  const grp = draft.groupId && findGroup(draft.groupId);
  const title = cleanCourt(draft.name) || defaultGameName(grp ? grp.name : draft.location);
  const s = { day: today(), location: draft.location, courts: draft.courts, name: title, players, rounds: [], createdAt: Date.now(), winBy: draft.winBy === 1 ? 1 : 2,
    ...(grp ? { group: grp.id } : {}), ...(me ? { host: me } : {}), ...(isLocal() ? {} : { owner: store.uid }) };
  replan(s, { includeCurrent: true });
  document.activeElement?.blur();
  const id = newGameId();
  store.transact(`games/${id}`, cur => (cur ? undefined : s))
    .then(() => {
      if (grp) {
        for (const n of names) { const p = inGroup(grp, n); if (p) p.last = s.day; }
        grp.place = draft.location; grp.courts = draft.courts; grp.winBy = s.winBy; saveGroups();
      }
      // Everyone in the game can enter scores from the start; the organizer can switch it off.
      if (!isLocal()) store.put(`access/${id}/allowAll`, true).catch(() => {});
      draft.names = []; draft.name = ''; draft.groupId = null; addHint = null; screen = null; hereFilter = '';
      openGame(id); tab = 'live'; render(true); window.scrollTo(0, 0); toast('Game on!'); push.nudge(id);
    })
    .catch(e => { console.error(e); toast('Could not save. Check your connection.'); });
}

document.addEventListener('click', e => {
  const t = e.target.closest('button, [data-score]');
  if (!t) { if (e.target.id === 'scrim') closeSheet(); return; }
  const d = t.dataset;
  if (d.tab) { tab = d.tab; lateHint = null; screen = null; window.scrollTo(0, 0); render(true); return; }
  if (d.nudgeKeep) { try { localStorage.setItem(NUDGE_KEY, d.nudgeKeep); } catch {} return render(true); }
  if (d.groupStart) return openHere(d.groupStart);
  if (d.groupEdit) { screen = { kind: 'group', gid: d.groupEdit, from: screen?.kind === 'here' ? 'here' : null }; groupHint = null; window.scrollTo(0, 0); return render(true); }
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
  if (d.courts) { draft.courts = +d.courts; return render(); }
  if (d.winBy) { draft.winBy = +d.winBy === 1 ? 1 : 2; return render(true); }
  if (d.gwinBy) { const g = findGroup(screen?.gid); if (g) { g.winBy = +d.gwinBy === 1 ? 1 : 2; saveGroups(); } return render(true); }
  if (d.del) { draft.names.splice(+d.del, 1); addHint = null; return render(); }
  if (t.id === 'me-chip') return openSheet({ type: 'me' });
  if (d.me) { setMe(d.me); push.refresh(store, me, gameId); claimSelf(); renderSheet(); render(true); return; }
  if (d.allowAll !== undefined) return store.put(`access/${gameId}/allowAll`, access.allowAll === true ? null : true).catch(() => toast('Could not save. Check your connection.'));
  if (d.allow) return store.put(`access/${gameId}/allowed/${d.allow}`, access.allowed?.[d.allow] === true ? null : true).catch(() => toast('Could not save. Check your connection.'));
  if (d.resetPhone) {
    const pid = d.resetPhone, uid = access.claims?.[pid];
    return store.update(`access/${gameId}`, { [`claims/${pid}`]: null, ...(uid ? { [`phones/${uid}`]: null, [`blocked/${uid}`]: true } : {}) })
      .then(() => toast(`Unlinked. The next phone that picks ${name(pid)} gets it.`)).catch(() => toast('Could not save. Check your connection.'));
  }
  if (d.theme) { setTheme(d.theme); renderSheet(); return; }
  if (t.id === 'bell') return bellTap();
  if (d.open) { openGame(d.open); tab = 'live'; window.scrollTo(0, 0); return render(true); }
  if (d.score) {
    const [ri, gi] = d.score.split(':').map(Number);
    const g = S?.rounds?.[ri]?.games?.[gi];
    if (!g) return;
    return openSheet(canScore() ? { type: 'score', ri, gi } : { type: 'locked' });
  }
  if (d.bump) { const [side, by] = d.bump.split(':'); sheetState[side] = Math.max(0, Math.min(99, (sheetState[side] ?? 0) + +by)); sheetState.force = false; return renderSheet(); }
  if (d.eleven) {
    const w = d.eleven, l = w === 'a' ? 'b' : 'a';
    sheetState[w] = 11;
    if (sheetState[l] == null || sheetState[l] > 9) sheetState[l] = 9;
    sheetState.force = false;
    renderSheet();
    const el = $(`#sheet input[data-side="${l}"]`); if (el) { el.focus(); el.select(); }
    return;
  }
  if (d.toggle) {
    const id = d.toggle;
    return mutate(s => { if (!s) return; s.players[id].active = !s.players[id].active; return replan(s, { includeCurrent: !anyScore(s.rounds) }); },
      S.players[id].active ? `${S.players[id].name} is out. Rounds re-planned.` : `${S.players[id].name} is back in.`);
  }
  if (d.liveWinBy) { const w = +d.liveWinBy === 1 ? 1 : 2; return mutate(s => { if (!s) return; s.winBy = w; return s; }, `Games are now win by ${w}`); }
  if (d.liveCourts) return mutate(s => { if (!s) return; s.courts = +d.liveCourts; return replan(s, { includeCurrent: !anyScore(s.rounds) }); }, 'Courts updated');

  switch (d.act) {
    case 'close': return closeSheet();
    case 'back': return goBack();
    case 'group-new': {
      const g = cleanGroup({ id: newGroupId(), name: '', place: homePlace(), courts: 2, players: [] });
      groups.push(g); saveGroups();
      screen = { kind: 'group', gid: g.id, isNew: true, from: screen?.kind === 'start' ? 'start' : null }; groupHint = null;
      window.scrollTo(0, 0); render(true);
      setTimeout(() => $('#grp-name')?.focus(), 50);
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
      openSheet({ type: 'newp', keep: true, value: '' });
      setTimeout(() => $('#newp-name')?.focus(), 80);
      return;
    }
    case 'newp-keep': {
      sheetState.keep = !sheetState.keep;
      sheetState.value = $('#newp-name')?.value || '';
      t.classList.toggle('off', !sheetState.keep); t.setAttribute('aria-pressed', String(sheetState.keep));
      return;
    }
    case 'start': return startGame();
    case 'reshuffle': return mutate(s => (s ? replan(s, { includeCurrent: !anyScore(s.rounds) }) : undefined), 'Rounds reshuffled');
    case 'reshuffle-current': return mutate(s => (s ? replan(s, { includeCurrent: true }) : undefined), 'Round reshuffled');
    case 'end': return openSheet({ type: 'confirm-end' });
    case 'options': return openSheet({ type: 'options' });
    case 'who': sheetState = null; return openSheet({ type: 'me' });
    case 'none-in': draft.names = []; addHint = null; return render();
    case 'alerts-on': return enableAlerts();
    case 'alerts-off': return runAlert(async () => { await push.disable(store); toast('Alerts turned off on this phone'); });
    case 'alerts-mute': return runAlert(async () => { await push.setMuted(store, alertStatus !== 'muted'); toast(alertStatus === 'muted' ? 'Alerts back on' : 'Alerts muted on this phone'); });
    case 'alerts-test': return runAlert(async () => {
      const r = await push.sendTest(10);
      toast(!r.ok ? 'Could not send a test alert' : r.delayed ? 'Lock your phone now. Test alert in about 10 seconds' : 'Test alert sent');
    });
    case 'restart': closeSheet(); return mutate(s => {
      if (!s) return;
      s.rounds = [];
      s.createdAt = Date.now();
      for (const p of Object.values(s.players)) p.active = p.active !== false;
      return replan(s, { includeCurrent: true });
    }, 'Fresh start, same crew').then(() => { tab = 'live'; window.scrollTo(0, 0); render(true); });
    case 'end-yes': {
      closeSheet();
      const id = gameId;
      openGame(null);
      return clearGame(id).then(() => toast('Game ended. See you next time!')).catch(() => toast('Could not save. Check your connection.'));
    }
    case 'start-page': screen = { kind: 'start' }; window.scrollTo(0, 0); return render(true);
    case 'lobby': screen = null; tab = 'home'; window.scrollTo(0, 0); return render(true);
    case 'new-game': screen = { kind: 'setup' }; draft.groupId = null; draft.name = ''; draft.names = []; addHint = null;
      draft.location = homePlace(); draft.winBy = 2; placeOpen = false; window.scrollTo(0, 0); return render(true);
    case 'share': return shareGame();
    case 'save-score': return saveScore();
    case 'clear-score': {
      const { ri, gi } = sheetState; closeSheet();
      return G.setPath(`rounds/${ri}/games/${gi}/score`, null).then(() => { toast('Score cleared'); push.nudge(gameId); })
        .catch(() => toast(denied()));
    }
  }
});

// ---------- Groups: moving between screens, sending a copy ----------
function openHere(gid) {
  const g = findGroup(gid);
  if (!g) return;
  openGame(null);
  screen = { kind: 'here', gid };
  draft.groupId = gid; draft.names = []; draft.courts = g.courts; hereFilter = '';
  // Only a place still on this phone's list is used; one removed in settings stays removed.
  // A group with no usual place uses the home court.
  const pi = g.place ? courtIndex(g.place) : -1;
  draft.location = pi === -1 ? homePlace() : courts[pi];
  draft.winBy = g.winBy === 1 ? 1 : 2;
  placeOpen = false;
  draft.name = '';
  window.scrollTo(0, 0);
  render(true);
}
// A group that never got a name or anyone in it is dropped; one with people but no name gets one.
function tidyGroup(g) {
  if (!g) return;
  if (!g.name && !g.players.length) { groups = groups.filter(x => x !== g); saveGroups(); return; }
  if (!g.name) { g.name = cleanCourt(g.place) || 'My group'; saveGroups(); }
}
function goBack() {
  document.activeElement?.blur?.();
  if (screen?.kind === 'group') {
    const g = findGroup(screen.gid);
    tidyGroup(g);
    if (screen.from === 'here' && findGroup(screen.gid)) { screen = { kind: 'here', gid: screen.gid }; return render(true); }
  }
  // Who's here, a one-off game and a new group all start from the Start a game page, so Back returns there.
  const toStart = screen?.kind === 'here' || screen?.kind === 'setup' || (screen?.kind === 'group' && screen.from === 'start');
  if (screen?.kind === 'here' || screen?.kind === 'setup') { draft.names = []; draft.groupId = null; draft.name = ''; addHint = null; }
  screen = toStart ? { kind: 'start' } : null; tab = 'home'; groupHint = null;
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
  if (scoreProblem(a, b) && !force) { sheetState.force = true; return renderSheet(); }
  const score = { a, b, at: Date.now(), ...(me ? { by: me } : {}) };
  closeSheet();
  G.setPath(`rounds/${ri}/games/${gi}/score`, score)
    .then(() => { toast('Score saved'); extendSoon(); push.nudge(gameId); })
    .catch(() => toast(denied()));
}
const denied = () => (navigator.onLine === false ? 'Could not save. Check your connection.' : 'Could not save. Only players in this game can enter scores.');

// Ending a game also removes who could edit it.
function clearGame(id) {
  if (isLocal()) return store.put(`games/${id}`, null);
  return store.put(`access/${id}`, null).catch(() => {}).then(() => store.put(`games/${id}`, null));
}

document.addEventListener('input', e => {
  const ds = e.target.dataset || {};
  if (ds.draftName !== undefined) { draft.name = e.target.value; return; }
  if (ds.groupName !== undefined) {
    const g = findGroup(screen?.gid);
    if (g) { g.name = cleanCourt(e.target.value); saveGroups(); }
    return;
  }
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
  const kind = e.target.dataset?.placePick;
  if (kind) {
    const v = e.target.value;
    if (v === NEW_PLACE) {
      const g = kind === 'group' ? findGroup(screen?.gid) : null;
      e.target.value = kind === 'group' ? (g?.place || '') : draft.location;
      openSheet({ type: 'place-new', for: kind });
      setTimeout(() => $('#place-new-name')?.focus(), 80);
      return;
    }
    setPlace(kind, v);
    return render(true);
  }
  if (e.target.dataset?.gameRename !== undefined) {
    const n = cleanCourt(e.target.value);
    if (!n || !S || n === S.name) { e.target.value = gameTitle(S); return; }
    return mutate(s => { if (!s) return; s.name = n; return s; }, 'Game renamed');
  }
  const i = e.target.dataset?.courtRename;
  if (i != null) renameCourt(+i, e.target.value);
});
document.addEventListener('keydown', e => {
  const ds = e.target.dataset || {};
  if (e.key === 'Enter' && (ds.courtRename != null || ds.gameRename !== undefined || ds.draftName !== undefined || ds.groupName !== undefined || ds.filter !== undefined)) e.target.blur();
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form;
  const input = f.querySelector('input'), raw = input.value;
  if (kind === 'draft-add') {
    // A name that's already on the list is held back, left in the box so a last initial can be added.
    let dupe = null;
    for (const n of splitNames(raw)) {
      const have = draft.names.find(x => sameName(x, n));
      if (have) dupe = dupe || have; else draft.names.push(n);
    }
    addHint = dupe;
    render(true);
    const box = $('#add-name');
    if (box) { box.value = dupe ? dupe + ' ' : ''; box.focus(); }
  } else if (kind === 'newp') {
    const g = findGroup(screen?.gid);
    const n = cleanPerson(raw);
    if (!g || !n) return;
    const dupe = inGroup(g, n)?.name || draft.names.find(x => sameName(x, n));
    if (dupe) { sheetState.dupe = dupe; sheetState.value = dupe + ' '; renderSheet(); const el = $('#newp-name'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } return; }
    draft.names.push(n);
    if (sheetState.keep) { g.players.push({ name: n, last: null }); saveGroups(); }
    closeSheet(); hereFilter = '';
    render(true);
    toast(`${n} added and ticked`);
  } else if (kind === 'paste') {
    importFromText(raw);
  } else if (kind === 'group-add') {
    const g = findGroup(screen?.gid);
    if (!g) return;
    let dupe = null;
    for (const n of splitNames(raw)) {
      const have = inGroup(g, n);
      if (have) dupe = dupe || have.name; else g.players.push({ name: n, last: null });
    }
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
    $('#add-court')?.focus();
  } else if (kind === 'me') {
    if (raw.trim()) { setMe(raw); push.refresh(store, me, gameId); claimSelf(); closeSheet(); render(true); }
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

function lateAdd(add) {
    mutate(s => {
      if (!s) return;
      let order = Object.keys(s.players).length;
      for (const n of add) {
        const existing = Object.values(s.players).find(p => sameName(p.name, n));
        if (existing) existing.active = true; else s.players[uid() + order] = { name: n, active: true, order: order++ };
      }
      return replan(s, { includeCurrent: !anyScore(s.rounds) });
    }, `${add.join(', ')} added to the rotation`);
}

document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !(document.activeElement?.tagName === 'INPUT' && $('#view').contains(document.activeElement))) render(); }, 0));

// ---------- Midnight reset ----------
function checkDay() {
  if (S && S.day !== today()) {
    const id = gameId, old = S;
    openGame(null);
    if (mayClear(old)) store.transact(`games/${id}`, cur => (cur && cur.day !== today() ? null : undefined)).catch(() => {});
    render();
  }
  cleanupOldGames();
}
// Yesterday's games get cleared by whichever phone notices first.
function cleanupOldGames() {
  for (const [id, g] of Object.entries(games)) {
    if (g && g.day && g.day !== today() && mayClear(g)) store.transact(`games/${id}`, cur => (cur && cur.day !== today() ? null : undefined)).catch(() => {});
  }
}

// ---------- Following a game ----------
function setUrlGame(id) {
  const u = new URL(location.href);
  if (id) u.searchParams.set('game', id); else u.searchParams.delete('game');
  u.searchParams.delete('code'); // links from the short-lived game-code version
  history.replaceState(null, '', u);
}
function openGame(id) {
  if (unwatchGame) { unwatchGame(); unwatchGame = null; }
  if (unwatchAccess) { unwatchAccess(); unwatchAccess = null; }
  access = {}; claimTried = null;
  gameId = id || null;
  S = null; hadSession = false;
  setUrlGame(gameId);
  try { if (gameId) localStorage.setItem(GAME_KEY, JSON.stringify({ id: gameId, day: today() })); else localStorage.removeItem(GAME_KEY); } catch {}
  if (!gameId) return;
  push.refresh(store, me, gameId);
  const watching = gameId;
  let seen = false;
  unwatchGame = store.watch(`games/${watching}`, raw => {
    if (watching !== gameId) return;
    const s = normalize(raw ? structuredClone(raw) : null);
    S = s && s.day === today() ? s : null;
    if (!S) {
      if (s && mayClear(s)) store.transact(`games/${watching}`, cur => (cur && cur.day !== today() ? null : undefined)).catch(() => {});
      toast(seen ? 'That game has ended' : 'That game isn\'t running anymore');
      openGame(null);
      tab = 'home';
      return render(true);
    }
    seen = true;
    const changedShape = !hadSession; hadSession = true;
    watchAccess();
    claimSelf();
    render(changedShape);
    extendSoon();
  });
}
async function shareGame() {
  const url = new URL(location.href);
  url.search = ''; url.hash = '';
  url.searchParams.set('game', gameId);
  const text = S ? `Dink&Duck: ${gameTitle(S)}${S.location && S.name && !sameName(S.name, S.location) ? ` at ${S.location}` : ''}` : 'Dink&Duck game';
  try {
    if (navigator.share) { await navigator.share({ title: 'Dink&Duck', text, url: url.href }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url.href); toast('Game link copied'); } catch { prompt('Copy this link', url.href); }
}
setInterval(checkDay, 30_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDay(); });

// ---------- Boot ----------
(async function boot() {
  renderBell();
  store = await createStore();
  try { localStorage.removeItem('dinkduck.roster'); localStorage.removeItem('dinkduck.groups'); } catch {} // old saved-names list (this device only mode)
  const sync = $('#sync');
  store.onConnection(on => { sync.className = 'dot ' + (store.mode === 'local' ? '' : on ? 'on' : 'off'); sync.title = store.mode === 'local' ? 'This device only' : on ? 'Live' : 'Offline'; });
  store.watch('games', v => { games = v || {}; cleanupOldGames(); if (!S || tab === 'live' || tab === 'home') render(); });
  // A ?game= link wins; otherwise reopen the game this phone followed earlier today.
  const params = new URL(location.href).searchParams;
  const fromUrl = params.get('game');
  const groupFromUrl = params.get('addgroup') ? parseGroupLink(location.href) : null;
  if (params.get('addgroup')) { const u = new URL(location.href); u.searchParams.delete('addgroup'); history.replaceState(null, '', u); }
  let last = null;
  try { last = JSON.parse(localStorage.getItem(GAME_KEY) || 'null'); } catch {}
  const start = fromUrl && /^[\w-]{4,40}$/.test(fromUrl) ? fromUrl : last && last.day === today() ? last.id : null;
  openGame(groupFromUrl ? null : start);
  if (gameId) tab = 'live';
  render();
  if (groupFromUrl) openSheet({ type: 'import', group: groupFromUrl });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  await refreshAlerts();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAlerts(); });
})();
