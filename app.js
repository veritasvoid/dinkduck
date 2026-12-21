import { planRounds } from './scheduler.js?v=11';
import { createStore } from './store.js?v=11';
import * as push from './push.js?v=12';

// ---------- Constants ----------
const TZ = 'America/Phoenix';
const ME_KEY = 'dinkduck.me'; // kept on this phone forever, survives the midnight reset
const THEME_KEY = 'dinkduck.theme'; // 'auto' | 'light' | 'dark', per phone
const COURTS_KEY = 'dinkduck.courts'; // the places this phone plays at, kept on the phone only
const COURT_MAX = 40;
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

// A finished score: first to 11, win by 2 (and a game past 11 ends at a 2-point lead).
function scoreProblem(a, b) {
  if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0) return 'Enter both scores.';
  const hi = Math.max(a, b), lo = Math.min(a, b);
  if (hi < 11) return 'Games go to 11.';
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
let tab = 'live';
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
let courtEdit = false;    // setup screen: rename / remove courts
let draft = { location: courts[0] || '', courts: 2, rounds: null, names: [] };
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
// Each phone signs in anonymously (store.uid). The phone that starts a game is its organizer and can
// change anything. Everyone else needs the 6-digit game code (it rides along in the organizer's Share
// link) and joins as one of the players; then they can enter the scores of their own games only.
// The database rules (database.rules.json) enforce the same thing; this just keeps the screens honest.
const CODES_KEY = 'dinkduck.codes'; // { gameId: { code, day } } for today's games this phone has a code for
let mySeat = null;        // player id this phone joined the current game as
let unwatchAccess = [];
let accessFor = null;     // game id the access setup already ran for
let seatTried = null;     // last automatic join attempt, so it isn't repeated on every update
const readCodes = () => { try { return JSON.parse(localStorage.getItem(CODES_KEY) || '{}') || {}; } catch { return {}; } };
function saveCode(id, code) {
  try {
    const c = readCodes();
    for (const k of Object.keys(c)) if (c[k]?.day !== today()) delete c[k];
    c[id] = { code, day: today() };
    localStorage.setItem(CODES_KEY, JSON.stringify(c));
  } catch {}
}
const knownCode = id => { const c = readCodes()[id]; return c && c.day === today() ? c.code : null; };
const newCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
const cleanCode = v => String(v || '').replace(/\D/g, '').slice(0, 6);
const isLocal = () => store?.mode === 'local';
// Games made before organizers existed have no owner; anyone can change those, as before.
const isOrganizer = (s = S) => isLocal() || (!!s && (!s.owner || s.owner === store?.uid));
const inGame = (g, pid) => !!pid && [...g.a, ...g.b].includes(pid);
const canScore = g => isOrganizer() || inGame(g, mySeat);
// Old games get cleared by whoever is allowed to (the organizer, or anyone once a day has passed).
const mayClear = g => isLocal() || !g.owner || g.owner === store?.uid || (g.createdAt || 0) < Date.now() - 86_400_000;
const playerByName = n => S && Object.keys(S.players).find(id => S.players[id].name.toLowerCase() === String(n).toLowerCase());

function takeSeat(pid, code) {
  const id = gameId;
  return store.put(`seats/${id}/${store.uid}`, { player: pid, ...(code ? { code } : {}) })
    .then(() => { if (id === gameId) { mySeat = pid; if (code) saveCode(id, code); } });
}
// Join automatically when this phone's name is in the game and it has the code (or started the game).
function autoSeat() {
  if (!S || isLocal() || !store.uid || !S.owner || !me) return;
  const pid = playerByName(me);
  if (!pid || pid === mySeat) return;
  const code = S.owner === store.uid ? null : knownCode(gameId);
  if (S.owner !== store.uid && !code) return;
  const key = `${gameId}:${pid}:${code}`;
  if (seatTried === key) return;
  seatTried = key;
  takeSeat(pid, code).then(() => render()).catch(e => console.warn('join failed', e));
}
// Runs once per game: the organizer's phone makes sure the game has a code; everyone watches their seat.
function setupAccess() {
  if (!S || isLocal() || !store.uid || accessFor === gameId) return;
  const id = gameId;
  accessFor = id;
  unwatchAccess.push(store.watch(`seats/${id}/${store.uid}`, v => { if (id === gameId) { mySeat = v?.player || null; render(); } }));
  if (S.owner === store.uid) {
    unwatchAccess.push(store.watch(`codes/${id}`, v => {
      if (id !== gameId) return;
      if (typeof v === 'string') { if (v !== knownCode(id)) { saveCode(id, v); render(); } return; }
      const c = knownCode(id) || newCode();
      saveCode(id, c);
      store.put(`codes/${id}`, c).catch(e => console.warn('code save failed', e));
    }));
  }
}
const todaysGames = () => Object.entries(games).filter(([, g]) => g && g.day === today() && g.players)
  .map(([id, g]) => ({ id, ...normalize(structuredClone(g)) })).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
let roster = {};          // everyone who has ever played: { key: { name, lastSeen, days } }, never auto-cleared
let rosterEdit = false;   // setup screen: show remove buttons on the roster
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

// ---------- Roster ----------
const rosterKey = n => n.trim().toLowerCase().replace(/[.#$\[\]\/\s]+/g, '_').slice(0, 40) || '_';
const rosterList = () => Object.entries(roster).filter(([, p]) => p && p.name)
  .sort(([, a], [, b]) => (b.lastSeen || '').localeCompare(a.lastSeen || '') || (b.days || 0) - (a.days || 0) || a.name.localeCompare(b.name))
  .map(([key, p]) => ({ key, ...p }));
// Adds new names to the roster and marks everyone as seen today.
function rememberPlayers(names) {
  const d = today();
  for (const n of names) {
    const key = rosterKey(n), cur = roster[key];
    if (cur && cur.lastSeen === d) continue;
    const entry = { name: cur?.name || n, lastSeen: d, days: (cur?.days || 0) + 1 };
    roster[key] = entry;
    store.put(`roster/${key}`, entry).catch(e => console.warn('roster save failed', e));
  }
}
// A short-lived build split the regulars into groups (dinkduck/groups). Fold every name back
// into the one shared list, keeping the most recent lastSeen and the higher day count, then drop the groups.
function foldGroupsIntoRoster(groups) {
  if (!groups || typeof groups !== 'object') return;
  const all = {};
  for (const g of Object.values(groups)) {
    for (const [key, p] of Object.entries((g && g.players) || {})) {
      if (!p || !p.name) continue;
      const cur = all[key];
      all[key] = !cur ? { ...p } : {
        name: cur.name,
        lastSeen: [cur.lastSeen || '', p.lastSeen || ''].sort().pop() || undefined,
        days: Math.max(cur.days || 0, p.days || 0),
      };
    }
  }
  Promise.all(Object.entries(all).map(([key, p]) => store.transact(`roster/${key}`, c => {
    const lastSeen = [c?.lastSeen || '', p.lastSeen || ''].sort().pop();
    return { name: c?.name || p.name, ...(lastSeen ? { lastSeen } : {}), days: Math.max(c?.days || 0, p.days || 0) };
  }))).then(() => store.put('groups', null)).catch(e => console.warn('group fold failed', e));
}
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
  .filter(([, p]) => FIXED_SIT_ROUND[(p.name || '').trim().toLowerCase()])
  .map(([id, p]) => [id, FIXED_SIT_ROUND[p.name.trim().toLowerCase()] - 1]));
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
  if (!isOrganizer() && !mySeat) return;
  extending = true;
  const job = isOrganizer()
    ? G.update(cur => { const s = normalize(cur); return s && s.day === today() ? extend(s) : undefined; })
    : appendRounds();
  job.catch(() => {}).finally(() => { extending = false; });
}
// A player's phone may only add new rounds (the rules refuse anything else), so write just those.
function appendRounds() {
  const from = S.rounds.length;
  const s = extend(structuredClone(S));
  if (!s) return Promise.resolve();
  const add = {};
  s.rounds.slice(from).forEach((r, k) => { add[`rounds/${from + k}`] = r; });
  return store.update(`games/${gameId}`, add);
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
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const n = todaysGames().length;
  $('#where').textContent = S ? S.location : n ? `${n} game${n === 1 ? '' : 's'} today` : 'No game yet today';
  const meChip = $('#me-chip');
  meChip.textContent = me ? me : 'Pick name';
  meChip.classList.toggle('sel', !!me);
  const v = $('#view');
  v.innerHTML = ({ live: viewLive, standings: viewStandings, players: viewPlayers })[tab]();
  if (sheetState) renderSheet();
}

function teamNames(ids) { return ids.map(id => `<div>${nm(id)}</div>`).join(''); }

function gameCard(g, ri, gi, big = true) {
  const done = isScored(g);
  const aWin = done && g.score.a > g.score.b, bWin = done && g.score.b > g.score.a;
  const foot = done
    ? `Final${g.score.at ? ` · ${clock(g.score.at)}` : ''}${g.score.by ? ` · ${esc(g.score.by)}` : ''}`
    : canScore(g) || !mySeat ? '<span class="tap">Tap to enter score</span>' : 'Players on this court enter the score';
  return `
  <button class="card game pop" data-score="${ri}:${gi}" aria-label="Court ${g.court} score">
    <div class="game-h"><span class="caps">Court ${g.court}</span>${done ? '' : '<span class="live xs b"><i></i>On court</span>'}</div>
    <div class="team ${aWin ? 'win' : ''}"><span class="swatch"></span><div class="names">${teamNames(g.a)}</div><div class="pts">${done ? g.score.a : '–'}</div></div>
    <div class="team tb ${bWin ? 'win' : ''}"><span class="swatch"></span><div class="names">${teamNames(g.b)}</div><div class="pts">${done ? g.score.b : '–'}</div></div>
    <div class="game-f">${foot}</div>
  </button>`;
}

function emptyState() {
  return `
  <div class="empty">
    <img src="icons/logo-512.png" alt="">
    <div class="lg b">No game on yet today</div>
    <p class="muted">Set up the courts and the crew, and everyone with the link sees the rounds live.</p>
  </div>
  <button class="btn" data-act="new-game">Start a game</button>`;
}

// Home: every game running today. Tap one to follow it, or start your own.
function viewLobby() {
  const list = todaysGames();
  if (!list.length) return emptyState();
  return `
  <div class="hero"><div><div class="caps">Today</div><div class="xl b" style="margin-top:8px">Live games</div></div><div class="muted">${list.length} running</div></div>
  <section class="stack">${list.map(g => {
    const players = Object.values(g.players);
    const here = players.filter(p => p.active !== false).length;
    const ci = currentIndex(g.rounds);
    const mineHere = me && players.some(p => p.name.toLowerCase() === me.toLowerCase());
    return `
    <button class="card lobby-game pop" data-open="${esc(g.id)}">
      <div class="lg-top"><span class="live caps"><i></i>Live</span><span class="xs muted">Started ${g.createdAt ? clock(g.createdAt) : 'today'}</span></div>
      <div class="lg b" style="margin-top:8px">${esc(g.location)}</div>
      <div class="lg-meta">
        <span><b>${here}</b> players</span><span><b>${g.courts}</b> court${g.courts === 1 ? '' : 's'}</span><span>Round <b>${Math.min(ci + 1, Math.max(g.rounds.length, 1))}</b></span>
      </div>
      <div class="lg-names xs muted">${players.slice(0, 8).map(p => esc(p.name)).join(', ')}${players.length > 8 ? ` +${players.length - 8}` : ''}</div>
      ${mineHere ? `<span class="pill green lg-you">You're in this one</span>` : ''}
    </button>`;
  }).join('')}</section>
  <section><button class="btn" data-act="new-game">Start a new game</button>
    <p class="xs muted" style="margin:8px 4px 0;text-align:center">Playing somewhere else? Start your own. Each game keeps its own rounds and standings.</p></section>`;
}

function viewLive() {
  if (!S) return gameId ? loading() : viewLobby();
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
  return `
  ${gameBar()}
  <div class="hero">
    <div><div class="live caps"><i></i>Live now</div><div class="xl b" style="margin-top:8px">Round ${ci + 1}</div></div>
    <div class="muted">${ci} played</div>
  </div>
  ${myLine}
  <section class="stack">${r.games.map((g, gi) => gameCard(g, ci, gi)).join('')}</section>
  ${r.byes.length ? `<section><div class="sec-h"><span class="caps">Sitting out</span></div><div class="chips">${r.byes.map(p => `<span class="chip">${nm(p)}</span>`).join('')}</div></section>` : ''}
  ${upcoming ? `<section><div class="sec-h"><span class="caps">Coming up</span><span class="xs muted">Changes if someone joins or leaves</span></div><div class="stack">${upcoming}</div></section>` : ''}
  ${done ? `<section><div class="sec-h"><span class="caps">Finished</span><span class="xs muted">Tap a game to fix its score</span></div><div class="stack">${done}</div></section>` : ''}
  ${isOrganizer() ? '<section><button class="btn soft" data-act="end">End day / reset game</button></section>' : ''}`;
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
    <button class="chip ghost" data-act="lobby"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>All games${others ? ` · ${others + 1}` : ''}</button>
    <button class="chip ghost" data-act="share"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>Share link</button>
  </div>`;
}

function viewStandings() {
  if (!S) return gameId ? loading() : viewLobby();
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

function viewSetup() {
  const n = draft.names.length;
  const picked = new Set(draft.names.map(x => x.toLowerCase()));
  const saved = rosterList();
  const savedNames = new Set(saved.map(p => p.name.toLowerCase()));
  // Typed-in names that aren't regulars yet show at the top, already ticked.
  const list = [...draft.names.filter(x => !savedNames.has(x.toLowerCase())).map(x => ({ key: rosterKey(x), name: x, isNew: true })), ...saved];
  return `
  <div class="hero"><div><div class="caps">New game day</div><div class="xl b" style="margin-top:8px">Set up</div></div></div>
  <section>
    <div class="sec-h"><label class="caps" style="margin:0">Location</label>
      ${courts.length ? `<span class="links"><button data-act="court-edit">${courtEdit ? 'Done' : 'Edit list'}</button></span>` : ''}</div>
    ${viewCourts()}
  </section>
  <section>
    <label class="caps">Courts</label>
    <div class="seg">${[2, 1].map(c => `<button data-courts="${c}" class="${draft.courts === c ? 'on' : ''}">${c} court${c > 1 ? 's' : ''}</button>`).join('')}</div>
  </section>
  <section>
    <div class="sec-h"><label class="caps" for="add-name" style="margin:0">Who's here · ${n}</label>
      ${list.length ? `<span class="links">${n < list.length ? '<button data-act="all-in">Select all</button>' : ''}${n ? '<button data-act="none-in">Clear</button>' : ''}<button data-act="roster-edit">${rosterEdit ? 'Done' : 'Edit list'}</button></span>` : ''}</div>
    <form class="field" data-form="draft-add"><input id="add-name" name="n" placeholder="${list.length ? 'Someone new? Add their name' : 'Add a name (or paste a list)'}" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${list.length ? `<div class="card roster" style="margin-top:12px"><ul class="plist">${list.map(p => {
      const on = picked.has(p.name.toLowerCase());
      const days = p.days || 1, last = shortDate(p.lastSeen);
      const meta = p.isNew ? 'New today' : `${days} game day${days === 1 ? '' : 's'} · ${last === 'Today' ? 'played today' : 'last played ' + last}`;
      return `<li class="${on ? 'in' : ''}">
        ${rosterEdit && !p.isNew
          ? `<span class="nm">${esc(p.name)}<div class="xs muted meta">${esc(meta)}</div></span><button class="x danger" data-unroster="${esc(p.key)}" aria-label="Remove ${esc(p.name)} from the list">✕</button>`
          : `<button class="pick" data-pick="${esc(p.name)}" aria-pressed="${on}"><span class="tick" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span><span class="nm">${esc(p.name)}<div class="xs muted meta">${esc(meta)}</div></span>${on ? `<span class="num">${draft.names.findIndex(x => x.toLowerCase() === p.name.toLowerCase()) + 1}</span>` : ''}</button>`}
      </li>`;
    }).join('')}</ul></div>` : ''}
    ${roster && Object.keys(roster).length ? '' : '<p class="xs muted" style="margin:8px 4px 0">Everyone you add is saved to your regulars list, so next time you just tick who showed up.</p>'}
  </section>
  <section><div class="note">Rounds keep coming, with everyone rotating in fairly, until you end the day. Games go to 11, win by 2.</div></section>
  <section><button class="btn" data-act="start" ${n < 4 || !draft.location ? 'disabled' : ''}>Start game</button>
    ${n >= 4 && !draft.location ? '<p class="xs muted" style="margin:8px 4px 0;text-align:center">Add where you\'re playing to start.</p>' : ''}</section>`;
}

// Location picker on the setup screen. Each phone keeps its own list of courts.
function viewCourts() {
  const addForm = ph => `<form class="field" data-form="court-add"${courts.length ? ' style="margin-top:12px"' : ''}><input id="add-court" name="c" maxlength="${COURT_MAX}" placeholder="${ph}" autocomplete="off" autocapitalize="words" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>`;
  if (!courts.length) return `${addForm('Add a court you play at')}
    <p class="xs muted" style="margin:8px 4px 0">Like "Riverside Park" or "Rec center". Saved on this phone, so next time it's one tap.</p>`;
  if (courtEdit) return `<div class="card roster"><ul class="plist">${courts.map((c, i) => `<li>
      <input class="court-name" data-court-rename="${i}" value="${esc(c)}" maxlength="${COURT_MAX}" aria-label="Rename ${esc(c)}" autocomplete="off" autocapitalize="words" enterkeyhint="done">
      <button class="x danger" data-court-del="${i}" aria-label="Remove ${esc(c)}">✕</button></li>`).join('')}</ul></div>
    ${addForm('Add another court')}
    <p class="xs muted" style="margin:8px 4px 0">Tap a name to rename it. These are saved on this phone only.</p>`;
  return `<div class="seg${courts.length > 2 ? ' wrap' : ''}">${courts.map(l => `<button data-loc="${esc(l)}" class="${draft.location === l ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>`;
}

function addCourt(raw) {
  const n = cleanCourt(raw);
  if (!n) return;
  const i = courtIndex(n);
  if (i === -1) { courts.push(n); saveCourts(); }
  draft.location = i === -1 ? n : courts[i];
}

function renameCourt(i, raw) {
  const old = courts[i], n = cleanCourt(raw);
  if (old == null) return;
  if (!n || n === old) return render();
  const j = courtIndex(n);
  if (j !== -1 && j !== i) { toast(`${courts[j]} is already on the list`); return render(); }
  courts[i] = n; saveCourts();
  if (draft.location === old) draft.location = n;
  render();
}

function viewPlayers() {
  if (!S) return gameId ? loading() : viewSetup();
  const st = computeStats(S);
  const byId = Object.fromEntries(st.rows.map(r => [r.id, r]));
  const ids = Object.entries(S.players).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
  const ci = currentIndex(S.rounds);
  const org = isOrganizer();
  const inSession = new Set(Object.values(S.players).map(p => p.name.toLowerCase()));
  const regulars = rosterList().filter(p => !inSession.has(p.name.toLowerCase()));
  return `
  ${gameBar()}
  <div class="hero"><div><div class="caps">${esc(S.location)}</div><div class="xl b" style="margin-top:8px">Players</div></div><div class="muted">${activeIds(S).length} here</div></div>
  ${accessCard()}
  ${!org ? '' : `<section>
    <label class="caps" for="late-name">Late arrival</label>
    <form class="field" data-form="late-add"><input id="late-name" name="n" placeholder="Name" autocomplete="off" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${regulars.length ? `<div class="chips" style="margin-top:12px">${regulars.slice(0, 12).map(p => `<button class="chip ghost add" data-late="${esc(p.name)}">+ ${esc(p.name)}</button>`).join('')}</div>` : ''}
    <p class="xs muted" style="margin:8px 4px 0">New players go into the upcoming rounds. Players who already played keep their games.</p>
  </section>`}
  <section>
    <div class="card"><ul class="plist">${ids.map((id, i) => {
      const p = S.players[id], r = byId[id] || { gp: 0, sits: 0 };
      return `<li class="${p.active ? '' : 'gone'}"><span class="num">${i + 1}</span><span class="nm">${esc(p.name)}<div class="xs muted" style="font-weight:500">${r.gp} played · ${r.sits} sat</div></span>
        ${org ? `<button class="toggle ${p.active ? '' : 'off'}" data-toggle="${id}">${p.active ? 'Here' : 'Left'}</button>` : `<span class="xs muted">${p.active ? 'Here' : 'Left'}</span>`}</li>`;
    }).join('')}</ul></div>
    ${org ? '<p class="xs muted" style="margin:8px 4px 0">Tap “Here” when someone leaves early. Their upcoming games get re-planned.</p>' : ''}
  </section>
  ${!org ? '' : `<section>
    <label class="caps">Courts</label>
    <div class="seg">${[2, 1].map(c => `<button data-live-courts="${c}" class="${S.courts === c ? 'on' : ''}">${c} court${c > 1 ? 's' : ''}</button>`).join('')}</div>
  </section>
  <section class="stack">
    <button class="btn plain" data-act="reshuffle">${anyScore(S.rounds) ? 'Reshuffle upcoming rounds' : 'Reshuffle all rounds'}</button>
    ${S.rounds[ci] && !S.rounds[ci].games.some(isScored) && anyScore(S.rounds) ? `<button class="btn plain" data-act="reshuffle-current">Reshuffle round ${ci + 1} too</button>` : ''}
    <button class="btn soft" data-act="end">End day / reset game</button>
    <p class="xs muted" style="margin:0 4px">Everything clears on its own at midnight (Arizona time).</p>
  </section>`}`;
}

// Players tab: the organizer sees the game code; everyone else sees what they can do and how to join.
function accessCard() {
  if (isLocal() || !S.owner) return '';
  if (S.owner === store.uid) {
    const code = knownCode(gameId);
    return `<section><div class="card pad"><div class="caps">Game code</div>
      <div class="xl b code" style="margin-top:8px">${code ? `${code.slice(0, 3)} ${code.slice(3)}` : '…'}</div>
      <p class="xs muted" style="margin:8px 0 0">Players need this code (or your Share link, which has it) to enter scores. Each player can only score their own games. You're the organizer on this phone, so you can fix any score and change players and rounds.</p></div></section>`;
  }
  const meP = mySeat && S.players[mySeat];
  return `<section><div class="note">${meP
    ? `You joined as <b>${esc(meP.name)}</b>. You can enter the scores of your own games.`
    : 'Only players in this game can enter scores. Tap a game you\'re in to join with the game code from the organizer.'}
    Adding or removing players and reshuffling rounds is done on the organizer's phone.</div></section>`;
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
  } else if (sheetState.type === 'join') {
    const { ri, gi } = sheetState;
    const g = S?.rounds?.[ri]?.games?.[gi];
    if (!g) return closeSheet();
    const close = '<button class="x" data-act="close" aria-label="Close">✕</button>';
    const head = t => `<div class="sheet-h"><div><div class="caps">Round ${ri + 1} · Court ${g.court}</div><div class="lg b" style="margin-top:4px">${t}</div></div>${close}</div>`;
    const who = [...g.a, ...g.b];
    if (mySeat && !inGame(g, mySeat)) {
      sh.innerHTML = `<div class="wrap"><div class="grab"></div>${head('Not your game')}
        <p class="muted">Only the players on this court can enter this score: <b>${who.map(id => esc(name(id))).join(', ')}</b>. The organizer can fix any score.</p>
        <div class="stack"><button class="btn plain" data-act="close">OK</button></div></div>`;
      return;
    }
    const needCode = !knownCode(gameId);
    const pick = sheetState.pick;
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>${head('Join to keep score')}
      <p class="muted" style="margin-top:0">Only the players in a game can enter its score. Which one are you?</p>
      <div class="chips">${who.map(id => `<button class="chip ${pick === id ? 'sel' : 'ghost'}" data-join-pick="${esc(id)}">${esc(name(id))}</button>`).join('')}</div>
      <form data-form="join" style="margin-top:16px">
        ${needCode ? `<label class="caps" for="join-code">Game code</label>
        <div class="field"><input id="join-code" name="c" inputmode="numeric" pattern="[0-9]*" maxlength="7" placeholder="6 digits from the organizer" value="${esc(sheetState.code || '')}" autocomplete="one-time-code"></div>
        <p class="xs muted" style="margin:8px 4px 0">The organizer's Players tab shows it. Opening their Share link fills it in.</p>` : ''}
        <div id="join-problem">${sheetState.problem ? `<div class="note red" style="margin-top:12px">${esc(sheetState.problem)}</div>` : ''}</div>
        <div class="stack" style="margin-top:20px"><button class="btn" type="submit" ${pick ? '' : 'disabled'}>${pick ? `Join as ${esc(name(pick))}` : 'Pick your name'}</button></div>
      </form></div>`;
  } else if (sheetState.type === 'confirm-end') {
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="lg b">End the day or start over?</div>
      <p class="muted">This changes it for everyone and can't be undone.</p>
      <div class="stack">
        <button class="btn" data-act="end-yes">End day: clear everything</button>
        <button class="btn green" data-act="restart">Start over with the same players</button>
        <button class="btn plain" data-act="close">Keep playing</button>
      </div></div>`;
  } else if (sheetState.type === 'me') {
    const names = S ? Object.values(S.players).sort((x, y) => x.order - y.order).map(p => p.name) : rosterList().slice(0, 16).map(p => p.name);
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="sheet-h"><div><div class="caps">This phone</div><div class="lg b" style="margin-top:4px">You &amp; your settings</div></div><button class="x" data-act="close" aria-label="Close">✕</button></div>
      <section class="set">
        <div class="set-h"><span class="b">Your name</span><span class="xs muted">Highlights your games${push.supported() ? ' and picks your alerts' : ''}</span></div>
        ${names.length ? `<div class="chips">${names.map(n => `<button class="chip ${me && n.toLowerCase() === me.toLowerCase() ? 'sel' : 'ghost'}" data-me="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
        <form class="field" data-form="me" style="margin-top:12px"><input name="n" placeholder="Or type your name" value="${esc(me)}" autocomplete="off" autocapitalize="words"><button class="btn green" type="submit">Save</button></form>
      </section>
      <section class="set" id="alerts">${alertsBlock()}</section>
      <section class="set">
        <div class="set-h"><span class="b">Appearance</span></div>
        <div class="seg">${[['auto', 'Auto'], ['light', 'Light'], ['dark', 'Dark']].map(([v, l]) => `<button data-theme="${v}" class="${theme === v ? 'on' : ''}">${l}</button>`).join('')}</div>
        ${theme === 'auto' ? `<p class="xs muted" style="margin-top:8px">${autoHint()}</p>` : ''}
      </section></div>`;
  }
}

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
  try { alertStatus = await push.status(); } catch { alertStatus = 'unsupported'; }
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
  const s = { day: today(), location: draft.location, courts: draft.courts, players, rounds: [], createdAt: Date.now(), ...(isLocal() ? {} : { owner: store.uid }) };
  replan(s, { includeCurrent: true });
  rememberPlayers(names);
  document.activeElement?.blur();
  const id = newGameId();
  if (!isLocal()) saveCode(id, newCode()); // the organizer's phone saves it to the database once the game is open
  store.transact(`games/${id}`, cur => (cur ? undefined : s))
    .then(() => { draft.names = []; openGame(id); tab = 'live'; render(true); window.scrollTo(0, 0); toast('Game on!'); push.nudge(id); })
    .catch(e => { console.error(e); toast('Could not save. Check your connection.'); });
}

document.addEventListener('click', e => {
  const t = e.target.closest('button, [data-score]');
  if (!t) { if (e.target.id === 'scrim') closeSheet(); return; }
  const d = t.dataset;
  if (d.tab) { tab = d.tab; window.scrollTo(0, 0); render(true); return; }
  if (d.go) { tab = d.go; window.scrollTo(0, 0); render(true); return; }
  if (d.loc) { draft.location = d.loc; return render(); }
  if (d.courtDel) {
    const [c] = courts.splice(+d.courtDel, 1);
    if (c == null) return;
    saveCourts();
    if (draft.location === c) draft.location = courts[0] || '';
    if (!courts.length) courtEdit = false;
    toast(`${c} removed`);
    return render(true);
  }
  if (d.courts) { draft.courts = +d.courts; return render(); }
  if (d.del) { draft.names.splice(+d.del, 1); return render(); }
  if (t.id === 'me-chip') return openSheet({ type: 'me' });
  if (d.me) { setMe(d.me); push.refresh(store, me, gameId); autoSeat(); renderSheet(); render(true); return; }
  if (d.joinPick) { sheetState.pick = d.joinPick; sheetState.problem = null; return renderSheet(); }
  if (d.pick) {
    const i = draft.names.findIndex(x => x.toLowerCase() === d.pick.toLowerCase());
    if (i === -1) draft.names.push(d.pick); else draft.names.splice(i, 1);
    return render();
  }
  if (d.unroster) {
    const p = roster[d.unroster];
    if (!p) return;
    delete roster[d.unroster];
    draft.names = draft.names.filter(x => x.toLowerCase() !== p.name.toLowerCase());
    store.put(`roster/${d.unroster}`, null).catch(() => {});
    toast(`${p.name} removed from regulars`);
    return render();
  }
  if (d.late) return lateAdd([d.late]);
  if (d.theme) { setTheme(d.theme); renderSheet(); return; }
  if (t.id === 'bell') return bellTap();
  if (d.open) { openGame(d.open); tab = 'live'; window.scrollTo(0, 0); return render(true); }
  if (d.score) {
    const [ri, gi] = d.score.split(':').map(Number);
    const g = S?.rounds?.[ri]?.games?.[gi];
    if (!g) return;
    if (canScore(g)) return openSheet({ type: 'score', ri, gi });
    return openSheet({ type: 'join', ri, gi, pick: inGame(g, playerByName(me)) ? playerByName(me) : null, code: '' });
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
  if (d.liveCourts) return mutate(s => { if (!s) return; s.courts = +d.liveCourts; return replan(s, { includeCurrent: !anyScore(s.rounds) }); }, 'Courts updated');

  switch (d.act) {
    case 'close': return closeSheet();
    case 'start': return startGame();
    case 'reshuffle': return mutate(s => (s ? replan(s, { includeCurrent: !anyScore(s.rounds) }) : undefined), 'Rounds reshuffled');
    case 'reshuffle-current': return mutate(s => (s ? replan(s, { includeCurrent: true }) : undefined), 'Round reshuffled');
    case 'end': return openSheet({ type: 'confirm-end' });
    case 'who': return openSheet({ type: 'me' });
    case 'all-in': {
      const have = new Set(draft.names.map(x => x.toLowerCase()));
      draft.names.push(...rosterList().map(p => p.name).filter(x => !have.has(x.toLowerCase())));
      return render();
    }
    case 'none-in': draft.names = []; return render();
    case 'roster-edit': rosterEdit = !rosterEdit; return render();
    case 'court-edit': courtEdit = !courtEdit; return render(true);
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
    case 'lobby': openGame(null); tab = 'live'; window.scrollTo(0, 0); return render(true);
    case 'new-game': openGame(null); tab = 'players';
      draft.location = courts.find(l => !todaysGames().some(g => g.location === l)) || (courts.includes(draft.location) ? draft.location : courts[0] || ''); window.scrollTo(0, 0); return render(true);
    case 'share': return shareGame();
    case 'save-score': return saveScore();
    case 'clear-score': {
      const { ri, gi } = sheetState; closeSheet();
      return G.setPath(`rounds/${ri}/games/${gi}/score`, null).then(() => { toast('Score cleared'); push.nudge(gameId); })
        .catch(() => toast(denied()));
    }
  }
});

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
const denied = () => (navigator.onLine === false ? 'Could not save. Check your connection.' : 'Could not save. Only players in this game can enter its score.');

// Joining from the "Join to keep score" sheet.
function joinGame() {
  const st = sheetState;
  if (!st || st.type !== 'join' || !st.pick || st.busy) return;
  const code = knownCode(gameId) || cleanCode(st.code);
  if (code.length !== 6) { st.problem = 'Enter the 6-digit game code.'; return renderSheet(); }
  st.busy = true;
  const { ri, gi, pick } = st;
  takeSeat(pick, code).then(() => {
    setMe(name(pick)); push.refresh(store, me, gameId);
    toast(`Joined as ${name(pick)}`);
    sheetState = null;
    openSheet({ type: 'score', ri, gi });
    render(true);
  }).catch(() => {
    st.busy = false;
    st.problem = navigator.onLine === false ? 'You look offline. Try again in a moment.' : 'That code didn\'t work. Check it with the organizer.';
    if (knownCode(gameId) === code && !cleanCode(st.code)) { try { const c = readCodes(); delete c[gameId]; localStorage.setItem(CODES_KEY, JSON.stringify(c)); } catch {} }
    if (sheetState === st) renderSheet();
  });
}

// Ending a game also removes its code and this phone's seat.
function clearGame(id) {
  if (isLocal()) return store.put(`games/${id}`, null);
  return Promise.all([store.put(`codes/${id}`, null), store.uid ? store.put(`seats/${id}/${store.uid}`, null) : null].map(p => p && p.catch(() => {})))
    .then(() => store.put(`games/${id}`, null));
}

document.addEventListener('input', e => {
  if (e.target.id === 'join-code' && sheetState?.type === 'join') { sheetState.code = e.target.value; return; }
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
  const i = e.target.dataset?.courtRename;
  if (i != null) renameCourt(+i, e.target.value);
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.dataset?.courtRename != null) e.target.blur();
});

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.form;
  if (kind === 'join') return joinGame();
  const input = f.querySelector('input'), raw = input.value;
  if (kind === 'draft-add') {
    const known = Object.fromEntries(rosterList().map(p => [p.name.toLowerCase(), p.name]));
    const add = splitNames(raw).map(n => known[n.toLowerCase()] || n).filter(n => !draft.names.some(x => x.toLowerCase() === n.toLowerCase()));
    draft.names.push(...add);
    input.value = '';
    render(true);
    $('#add-name')?.focus();
  } else if (kind === 'court-add') {
    input.value = '';
    addCourt(raw);
    render(true);
    if (courtEdit) $('#add-court')?.focus();
  } else if (kind === 'me') {
    if (raw.trim()) { setMe(raw); push.refresh(store, me, gameId); autoSeat(); closeSheet(); render(true); }
  } else if (kind === 'late-add') {
    const add = splitNames(raw);
    input.value = ''; input.blur();
    if (!add.length) return;
    lateAdd(add);
  }
});

function lateAdd(add) {
    rememberPlayers(add);
    mutate(s => {
      if (!s) return;
      let order = Object.keys(s.players).length;
      for (const n of add) {
        const existing = Object.values(s.players).find(p => p.name.toLowerCase() === n.toLowerCase());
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
  u.searchParams.delete('code'); // the code is saved on the phone; keep it out of screenshots of the address bar
  history.replaceState(null, '', u);
}
function openGame(id) {
  if (unwatchGame) { unwatchGame(); unwatchGame = null; }
  unwatchAccess.forEach(f => f()); unwatchAccess = [];
  mySeat = null; accessFor = null; seatTried = null;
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
      if (tab === 'standings') tab = 'live';
      return render(true);
    }
    seen = true;
    const changedShape = !hadSession; hadSession = true;
    setupAccess();
    autoSeat();
    render(changedShape);
    extendSoon();
  });
}
async function shareGame() {
  const url = new URL(location.href);
  url.search = ''; url.hash = '';
  url.searchParams.set('game', gameId);
  const code = !isLocal() && S?.owner && (S.owner === store.uid || mySeat) ? knownCode(gameId) : null;
  if (code) url.searchParams.set('code', code);
  const text = code ? `Dink&Duck game at ${S?.location || 'the courts'}. Open it to follow along and enter your scores.` : `Dink&Duck game at ${S?.location || 'the courts'}`;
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
  const sync = $('#sync');
  store.onConnection(on => { sync.className = 'dot ' + (store.mode === 'local' ? '' : on ? 'on' : 'off'); sync.title = store.mode === 'local' ? 'This device only' : on ? 'Live' : 'Offline'; });
  store.watch('games', v => { games = v || {}; cleanupOldGames(); if (!S || tab === 'live') render(); });
  store.watch('roster', v => { roster = v || {}; render(); });
  store.watch('groups', v => foldGroupsIntoRoster(v));
  // A ?game= link wins; otherwise reopen the game this phone followed earlier today.
  const params = new URL(location.href).searchParams;
  const fromUrl = params.get('game');
  if (fromUrl && /^[\w-]{4,40}$/.test(fromUrl) && /^\d{6}$/.test(params.get('code') || '')) saveCode(fromUrl, params.get('code'));
  let last = null;
  try { last = JSON.parse(localStorage.getItem(GAME_KEY) || 'null'); } catch {}
  const start = fromUrl && /^[\w-]{4,40}$/.test(fromUrl) ? fromUrl : last && last.day === today() ? last.id : null;
  openGame(start);
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  await refreshAlerts();
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAlerts(); });
})();
