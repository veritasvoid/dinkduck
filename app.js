import { planRounds } from './scheduler.js?v=4';
import { createStore } from './store.js?v=4';

// ---------- Constants ----------
const TZ = 'America/Phoenix';
const LOCATIONS = ['Barney Farms', 'Frontier Family Park'];
const ME_KEY = 'dinkduck.me';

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
let S = null;            // live session (normalized) or null
let tab = 'live';
let draft = { location: LOCATIONS[0], courts: 2, rounds: null, names: [] };
let me = (() => { try { return localStorage.getItem(ME_KEY) || ''; } catch { return ''; } })();
let sheetState = null;
let pendingRender = false;
let hadSession = false;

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
  const count = Math.max(0, (s.totalRounds || 0) - locked.length);
  const plan = count && players.length >= 4
    ? planRounds({ players, courts: s.courts, count, history: locked, seed: Date.now() })
    : [];
  s.rounds = [...locked, ...plan.map(r => ({ games: r.games.map(g => ({ ...g, score: null })), byes: r.byes }))];
  return s;
}

function patchLeavers(s, round, activeList) {
  const here = new Set(activeList);
  for (const g of round.games) {
    if (isScored(g)) continue;
    for (const side of ['a', 'b']) {
      g[side] = g[side].map(p => {
        if (here.has(p)) return p;
        const sub = round.byes.find(b => here.has(b));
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
  return { rows, played, top: played[0] || null, streak, scorer, biggest };
}

// ---------- Rendering ----------
function render(force = false) {
  const active = document.activeElement;
  if (!force && active && $('#view').contains(active) && active.tagName === 'INPUT') { pendingRender = true; return; }
  pendingRender = false;
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  $('#where').textContent = S ? `${S.location} · ${S.courts} court${S.courts > 1 ? 's' : ''}` : 'No game yet today';
  const meChip = $('#me-chip');
  meChip.hidden = !S;
  meChip.textContent = me ? `You: ${me}` : 'Who are you?';
  const v = $('#view');
  v.innerHTML = ({ live: viewLive, schedule: viewSchedule, standings: viewStandings, players: viewPlayers })[tab]();
  if (sheetState) renderSheet();
}

function teamNames(ids) { return ids.map(id => `<div>${esc(name(id))}</div>`).join(''); }

function gameCard(g, ri, gi, big = true) {
  const done = isScored(g);
  const aWin = done && g.score.a > g.score.b, bWin = done && g.score.b > g.score.a;
  const foot = done
    ? `Final${g.score.by ? ` · entered by ${esc(g.score.by)}` : ''}${g.score.at ? ` at ${clock(g.score.at)}` : ''}`
    : '<span class="tap">Tap to enter score</span>';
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
  <button class="btn" data-go="players">Start today's game</button>`;
}

function viewLive() {
  if (!S) return emptyState();
  const rounds = S.rounds;
  const ci = currentIndex(rounds);
  const total = rounds.length;
  const bar = `<div class="progress">${rounds.map((_, i) => `<b class="${i < ci ? 'done' : i === ci ? 'now' : ''}"></b>`).join('')}</div>`;
  if (!total) return `<div class="note">Add at least 4 players to build rounds.</div>`;
  if (ci >= total) {
    const { top } = computeStats(S);
    return `
    <div class="hero"><div><div class="caps">All ${total} rounds done</div><div class="xl b">That's a wrap</div></div></div>
    ${bar}
    ${top ? `<div class="card mvp pad pop"><div class="caps">Top performer</div><div class="xl b" style="margin-top:8px">${esc(name(top.id))}</div><div class="mvp-stats"><div><div class="lg b">${top.w}-${top.l}</div><div class="xs muted">Record</div></div><div><div class="lg b">${top.diff > 0 ? '+' : ''}${top.diff}</div><div class="xs muted">Point diff</div></div></div></div>` : ''}
    <div class="stack" style="margin-top:24px">
      <button class="btn" data-act="add-round">Play another round</button>
      <button class="btn plain" data-go="standings">See standings</button>
    </div>`;
  }
  const r = rounds[ci];
  const next = rounds[ci + 1];
  return `
  <div class="hero">
    <div><div class="live caps"><i></i>Live now</div><div class="xl b" style="margin-top:8px">Round ${ci + 1}</div></div>
    <div class="muted">of ${total}</div>
  </div>
  ${bar}
  <section class="stack">${r.games.map((g, gi) => gameCard(g, ci, gi)).join('')}</section>
  ${r.byes.length ? `<section><div class="sec-h"><span class="caps">Sitting out</span></div><div class="chips">${r.byes.map(p => `<span class="chip">${esc(name(p))}</span>`).join('')}</div></section>` : ''}
  ${next ? `<section><div class="sec-h"><span class="caps">Up next · Round ${ci + 2}</span></div>
    <div class="card pad">${next.games.map(g => `
      <div class="next-row"><div><div class="xs muted">Court ${g.court}</div><div class="b">${g.a.map(name).map(esc).join(' & ')}</div></div><span class="vs">vs</span><div style="text-align:right"><div class="xs muted">&nbsp;</div><div class="b">${g.b.map(name).map(esc).join(' & ')}</div></div></div>`).join('')}
      ${next.byes.length ? `<div class="next-row"><span class="xs muted">Sitting out</span><span class="xs b">${next.byes.map(name).map(esc).join(', ')}</span></div>` : ''}
    </div></section>` : ''}`;
}

function viewSchedule() {
  if (!S) return emptyState();
  const ci = currentIndex(S.rounds);
  if (!S.rounds.length) return `<div class="note">Add at least 4 players to build rounds.</div>`;
  return `<div class="sec-h"><span class="caps">All rounds</span><span class="xs muted">Tap a game to edit its score</span></div>
  <div class="stack">${S.rounds.map((r, ri) => `
    <div class="card round ${ri === ci ? 'now' : ri < ci ? 'past' : ''}">
      <div class="round-h"><span class="b">Round ${ri + 1}</span>${ri === ci ? '<span class="live caps"><i></i>Live</span>' : ri < ci ? '<span class="xs muted">Done</span>' : ''}</div>
      ${r.games.map((g, gi) => {
        const done = isScored(g);
        const aw = done && g.score.a > g.score.b;
        return `<button class="mini" data-score="${ri}:${gi}">
          <span class="xs muted" style="width:24px">C${g.court}</span>
          <span class="t"><div class="${aw ? 'w' : ''}">${g.a.map(name).map(esc).join(' & ')}</div><div class="${done && !aw ? 'w' : ''}">${g.b.map(name).map(esc).join(' & ')}</div></span>
          <span class="sc">${done ? `${g.score.a}<br>${g.score.b}` : '<span class="muted">–</span>'}</span>
        </button>`;
      }).join('')}
      ${r.byes.length ? `<div class="mini"><span class="xs muted">Sitting out: <b>${r.byes.map(name).map(esc).join(', ')}</b></span></div>` : ''}
    </div>`).join('')}</div>`;
}

function viewStandings() {
  if (!S) return emptyState();
  const { rows, top, streak, scorer, biggest, played } = computeStats(S);
  if (!played.length) return `
    <div class="empty"><div class="lg b">No scores yet</div><p class="muted">Standings fill in as soon as the first game is scored.</p></div>
    <button class="btn" data-go="live">Go to the court</button>`;
  const signed = n => (n > 0 ? `<span class="pos">+${n}</span>` : n < 0 ? `<span class="neg">${n}</span>` : '0');
  return `
  <section>
    <div class="card mvp pad pop">
      <div class="caps">Top performer today</div>
      <div class="xl b" style="margin-top:8px">${esc(name(top.id))}</div>
      <div class="mvp-stats">
        <div><div class="lg b">${top.w}-${top.l}</div><div class="xs muted">Record</div></div>
        <div><div class="lg b">${Math.round(top.pct * 100)}%</div><div class="xs muted">Win rate</div></div>
        <div><div class="lg b">${top.diff > 0 ? '+' : ''}${top.diff}</div><div class="xs muted">Point diff</div></div>
      </div>
    </div>
  </section>
  <section class="hl">
    ${streak && streak.best > 1 ? `<div class="card"><div class="caps">Hot streak</div><div class="lg b" style="margin-top:8px">${esc(name(streak.id))}</div><div class="xs muted">${streak.best} wins in a row</div></div>` : ''}
    ${scorer ? `<div class="card"><div class="caps">Most points</div><div class="lg b" style="margin-top:8px">${esc(name(scorer.id))}</div><div class="xs muted">${scorer.pf} points scored</div></div>` : ''}
    ${biggest ? `<div class="card" style="grid-column:1/-1"><div class="caps">Biggest win</div><div class="lg b" style="margin-top:8px">${biggest.a}-${biggest.b}</div><div class="xs muted">${biggest.win.map(name).map(esc).join(' & ')} in round ${biggest.round}</div></div>` : ''}
  </section>
  <section>
    <div class="sec-h"><span class="caps">Leaderboard</span><span class="xs muted">Ranked by win %, then point diff</span></div>
    <div class="card" style="overflow:hidden">
      <table class="table">
        <thead><tr><th>#</th><th>Player</th><th>W-L</th><th>Win %</th><th>+/-</th></tr></thead>
        <tbody>${rows.map((r, i) => `
          <tr class="${me && name(r.id) === me ? 'me' : ''}"><td>${i + 1}</td><td>${esc(name(r.id))}</td><td>${r.w}-${r.l}</td><td>${r.gp ? Math.round(r.pct * 100) + '%' : '–'}</td><td>${signed(r.diff)}</td></tr>`).join('')}
        </tbody>
      </table>
    </div>
  </section>`;
}

function viewSetup() {
  const n = draft.names.length;
  const rounds = draft.rounds ?? defaultRounds(n, draft.courts);
  const playing = Math.min(draft.courts, Math.floor(n / 4)) * 4;
  const per = n ? (rounds * playing) / n : 0;
  const lo = Math.floor(per), hi = Math.ceil(per);
  const tip = n < 4 ? 'Add at least 4 players.' :
    `Everyone plays ${lo === hi ? lo : `${lo} or ${hi}`} games${n > playing ? ` and sits out about ${Math.round(rounds - per)}` : ''}.` +
    (n === 9 && draft.courts === 2 && rounds === 9 ? ' Perfect rotation: everyone partners everyone once.' : '');
  return `
  <div class="hero"><div><div class="caps">New game day</div><div class="xl b" style="margin-top:8px">Set up</div></div></div>
  <section>
    <label class="caps">Location</label>
    <div class="seg">${LOCATIONS.map(l => `<button data-loc="${esc(l)}" class="${draft.location === l ? 'on' : ''}">${esc(l)}</button>`).join('')}</div>
  </section>
  <section>
    <label class="caps">Courts</label>
    <div class="seg">${[2, 1].map(c => `<button data-courts="${c}" class="${draft.courts === c ? 'on' : ''}">${c} court${c > 1 ? 's' : ''}</button>`).join('')}</div>
  </section>
  <section>
    <label class="caps" for="add-name">Players · ${n}</label>
    <form class="field" data-form="draft-add"><input id="add-name" name="n" placeholder="Add a name (or paste a list)" autocomplete="off" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    ${n ? `<div class="card" style="margin-top:12px"><ul class="plist">${draft.names.map((nm, i) => `<li><span class="num">${i + 1}</span><span class="nm">${esc(nm)}</span><button class="x" data-del="${i}" aria-label="Remove ${esc(nm)}">✕</button></li>`).join('')}</ul></div>` : ''}
  </section>
  <section>
    <label class="caps">Rounds</label>
    <div class="card pad">
      <div class="stepper"><button data-rounds="-1" aria-label="Fewer rounds">−</button><div class="val"><div class="xl b">${rounds}</div><div class="xs muted">rounds</div></div><button data-rounds="1" aria-label="More rounds">+</button></div>
      <div class="note" style="margin-top:16px">${tip} Games go to 11, win by 2.</div>
    </div>
  </section>
  <section><button class="btn" data-act="start" ${n < 4 ? 'disabled' : ''}>Start game</button></section>`;
}

function viewPlayers() {
  if (!S) return viewSetup();
  const st = computeStats(S);
  const byId = Object.fromEntries(st.rows.map(r => [r.id, r]));
  const ids = Object.entries(S.players).sort((a, b) => a[1].order - b[1].order).map(([id]) => id);
  const ci = currentIndex(S.rounds);
  const minRounds = Math.max(1, Math.min(S.rounds.length, ci + 1));
  return `
  <div class="hero"><div><div class="caps">${esc(S.location)}</div><div class="xl b" style="margin-top:8px">Players</div></div><div class="muted">${activeIds(S).length} here</div></div>
  <section>
    <label class="caps" for="late-name">Late arrival</label>
    <form class="field" data-form="late-add"><input id="late-name" name="n" placeholder="Name" autocomplete="off" enterkeyhint="done"><button class="btn green" type="submit">Add</button></form>
    <p class="xs muted" style="margin:8px 4px 0">New players go into the upcoming rounds. Players who already played keep their games.</p>
  </section>
  <section>
    <div class="card"><ul class="plist">${ids.map((id, i) => {
      const p = S.players[id], r = byId[id] || { gp: 0, sits: 0 };
      return `<li class="${p.active ? '' : 'gone'}"><span class="num">${i + 1}</span><span class="nm">${esc(p.name)}<div class="xs muted" style="font-weight:500">${r.gp} played · ${r.sits} sat</div></span>
        <button class="toggle ${p.active ? '' : 'off'}" data-toggle="${id}">${p.active ? 'Here' : 'Left'}</button></li>`;
    }).join('')}</ul></div>
    <p class="xs muted" style="margin:8px 4px 0">Tap “Here” when someone leaves early. Their upcoming games get re-planned.</p>
  </section>
  <section>
    <label class="caps">Courts</label>
    <div class="seg">${[2, 1].map(c => `<button data-live-courts="${c}" class="${S.courts === c ? 'on' : ''}">${c} court${c > 1 ? 's' : ''}</button>`).join('')}</div>
  </section>
  <section>
    <label class="caps">Rounds</label>
    <div class="card pad"><div class="stepper"><button data-live-rounds="-1" ${S.totalRounds <= minRounds ? 'disabled' : ''} aria-label="Fewer rounds">−</button><div class="val"><div class="xl b">${S.totalRounds}</div><div class="xs muted">rounds</div></div><button data-live-rounds="1" aria-label="More rounds">+</button></div></div>
  </section>
  <section class="stack">
    <button class="btn plain" data-act="reshuffle">${anyScore(S.rounds) ? 'Reshuffle upcoming rounds' : 'Reshuffle all rounds'}</button>
    ${S.rounds[ci] && !S.rounds[ci].games.some(isScored) && anyScore(S.rounds) ? `<button class="btn plain" data-act="reshuffle-current">Reshuffle round ${ci + 1} too</button>` : ''}
    <button class="btn soft" data-act="end">End today's game</button>
    <p class="xs muted" style="margin:0 4px">Everything clears on its own at midnight (Arizona time).</p>
  </section>`;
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
    const names = Object.values(S.players).sort((x, y) => x.order - y.order).map(p => p.name);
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
      <div style="margin-top:16px">
        <label class="caps">Entered by</label>
        <div class="chips">${names.map(n => `<button class="chip ${n === me ? 'sel' : 'ghost'}" data-me="${esc(n)}">${esc(n)}</button>`).join('')}</div>
      </div>
      <div class="stack" style="margin-top:24px">
        <button class="btn" id="save-score" data-act="save-score" ${a == null || b == null ? 'disabled' : ''}>${forcing && problem ? 'Save anyway' : 'Save score'}</button>
        ${isScored(g) ? `<button class="btn plain" data-act="clear-score">Clear this score</button><p class="xs muted" style="text-align:center;margin:0">Last entered by ${esc(g.score.by || 'someone')}${g.score.at ? ` at ${clock(g.score.at)}` : ''}</p>` : ''}
      </div>
    </div>`;
    if (focused) { const el = sh.querySelector(`input[data-side="${focused}"]`); if (el) { el.focus(); const v = el.value; el.setSelectionRange(v.length, v.length); } }
  } else if (sheetState.type === 'confirm-end') {
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="lg b">End today's game?</div>
      <p class="muted">This clears every player, score and round for everyone. It can't be undone.</p>
      <div class="stack"><button class="btn" data-act="end-yes">Yes, clear everything</button><button class="btn plain" data-act="close">Keep playing</button></div></div>`;
  } else if (sheetState.type === 'me') {
    const names = S ? Object.values(S.players).sort((x, y) => x.order - y.order).map(p => p.name) : [];
    sh.innerHTML = `<div class="wrap"><div class="grab"></div>
      <div class="lg b">Who are you?</div>
      <p class="muted">Your name goes next to scores you enter, so everyone knows who changed what.</p>
      <div class="chips">${names.map(n => `<button class="chip ${n === me ? 'sel' : 'ghost'}" data-me="${esc(n)}" data-close="1">${esc(n)}</button>`).join('')}</div>
      <form class="field" data-form="me" style="margin-top:16px"><input name="n" placeholder="Or type a name" value="${names.includes(me) ? '' : esc(me)}" autocomplete="off"><button class="btn green" type="submit">Save</button></form></div>`;
  }
}

// ---------- Actions ----------
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 1800); }
const setMe = n => { me = n.trim().slice(0, 30); try { localStorage.setItem(ME_KEY, me); } catch {} };

async function mutate(fn, msg) {
  try {
    await store.update(cur => {
      const s = normalize(cur);
      if (s && s.day !== today()) return fn(null);
      return fn(s);
    });
    if (msg) toast(msg);
  } catch (e) { console.error(e); toast('Could not save. Check your connection.'); }
}

function splitNames(raw) { return raw.split(/[\n,;]+/).map(s => s.trim().replace(/\s+/g, ' ').slice(0, 30)).filter(Boolean); }

function startGame() {
  const names = draft.names;
  if (names.length < 4) return;
  const players = {};
  names.forEach((n, i) => { players[uid() + i] = { name: n, active: true, order: i }; });
  const s = { day: today(), location: draft.location, courts: draft.courts, totalRounds: draft.rounds ?? defaultRounds(names.length, draft.courts), players, rounds: [], createdAt: Date.now() };
  replan(s, { includeCurrent: true });
  document.activeElement?.blur();
  mutate(cur => (cur ? undefined : s), 'Game on!').then(() => { tab = 'live'; render(true); });
}

document.addEventListener('click', e => {
  const t = e.target.closest('button, [data-score]');
  if (!t) { if (e.target.id === 'scrim') closeSheet(); return; }
  const d = t.dataset;
  if (d.tab) { tab = d.tab; window.scrollTo(0, 0); render(true); return; }
  if (d.go) { tab = d.go; window.scrollTo(0, 0); render(true); return; }
  if (t.id === 'me-chip') return openSheet({ type: 'me' });
  if (d.loc) { draft.location = d.loc; return render(); }
  if (d.courts) { draft.courts = +d.courts; return render(); }
  if (d.del) { draft.names.splice(+d.del, 1); return render(); }
  if (d.rounds) { const cur = draft.rounds ?? defaultRounds(draft.names.length, draft.courts); draft.rounds = Math.max(1, Math.min(30, cur + +d.rounds)); return render(); }
  if (d.score) { const [ri, gi] = d.score.split(':').map(Number); return openSheet({ type: 'score', ri, gi }); }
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
  if (d.me) { setMe(d.me); if (d.close) closeSheet(); else renderSheet(); render(); return; }
  if (d.toggle) {
    const id = d.toggle;
    return mutate(s => { if (!s) return; s.players[id].active = !s.players[id].active; return replan(s, { includeCurrent: !anyScore(s.rounds) }); },
      S.players[id].active ? `${S.players[id].name} is out. Rounds re-planned.` : `${S.players[id].name} is back in.`);
  }
  if (d.liveCourts) return mutate(s => { if (!s) return; s.courts = +d.liveCourts; return replan(s, { includeCurrent: !anyScore(s.rounds) }); }, 'Courts updated');
  if (d.liveRounds) return mutate(s => { if (!s) return; const ci = currentIndex(s.rounds); s.totalRounds = Math.max(Math.min(s.rounds.length, ci + 1), Math.min(30, (s.totalRounds || 0) + +d.liveRounds)); return replan(s); });

  switch (d.act) {
    case 'close': return closeSheet();
    case 'start': return startGame();
    case 'add-round': return mutate(s => { if (!s) return; s.totalRounds = s.rounds.length + 1; return replan(s); }, 'One more round!');
    case 'reshuffle': return mutate(s => (s ? replan(s, { includeCurrent: !anyScore(s.rounds) }) : undefined), 'Rounds reshuffled');
    case 'reshuffle-current': return mutate(s => (s ? replan(s, { includeCurrent: true }) : undefined), 'Round reshuffled');
    case 'end': return openSheet({ type: 'confirm-end' });
    case 'end-yes': closeSheet(); return mutate(() => null, 'Cleared. See you next time!').then(() => { tab = 'live'; render(true); });
    case 'save-score': return saveScore();
    case 'clear-score': {
      const { ri, gi } = sheetState; closeSheet();
      return store.setPath(`rounds/${ri}/games/${gi}/score`, null).then(() => toast('Score cleared'));
    }
  }
});

function saveScore() {
  const { ri, gi, a, b, force } = sheetState;
  if (a == null || b == null) return;
  if (scoreProblem(a, b) && !force) { sheetState.force = true; return renderSheet(); }
  if (!me) { /* still save; ask afterwards */ }
  const score = { a, b, by: me || 'someone', at: Date.now() };
  closeSheet();
  store.setPath(`rounds/${ri}/games/${gi}/score`, score)
    .then(() => { toast(a === b ? 'Saved' : 'Score saved'); if (!me) setTimeout(() => openSheet({ type: 'me' }), 400); })
    .catch(() => toast('Could not save. Check your connection.'));
}

document.addEventListener('input', e => {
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

document.addEventListener('submit', e => {
  e.preventDefault();
  const f = e.target, input = f.querySelector('input'), raw = input.value;
  const kind = f.dataset.form;
  if (kind === 'draft-add') {
    const add = splitNames(raw).filter(n => !draft.names.some(x => x.toLowerCase() === n.toLowerCase()));
    draft.names.push(...add);
    input.value = '';
    render(true);
    $('#add-name')?.focus();
  } else if (kind === 'late-add') {
    const add = splitNames(raw);
    input.value = ''; input.blur();
    if (!add.length) return;
    mutate(s => {
      if (!s) return;
      let order = Object.keys(s.players).length;
      for (const n of add) {
        const existing = Object.values(s.players).find(p => p.name.toLowerCase() === n.toLowerCase());
        if (existing) existing.active = true; else s.players[uid() + order] = { name: n, active: true, order: order++ };
      }
      return replan(s, { includeCurrent: !anyScore(s.rounds) });
    }, `${add.join(', ')} added to the rotation`);
  } else if (kind === 'me') {
    if (raw.trim()) { setMe(raw); closeSheet(); render(); }
  }
});

document.addEventListener('focusout', () => setTimeout(() => { if (pendingRender && !(document.activeElement?.tagName === 'INPUT' && $('#view').contains(document.activeElement))) render(); }, 0));

// ---------- Midnight reset ----------
function checkDay() {
  if (S && S.day !== today()) {
    S = null;
    store.update(cur => (cur && cur.day !== today() ? null : undefined)).catch(() => {});
    render();
  }
}
setInterval(checkDay, 30_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkDay(); });

// ---------- Boot ----------
(async function boot() {
  store = await createStore();
  const sync = $('#sync');
  store.onConnection(on => { sync.className = 'dot ' + (store.mode === 'local' ? '' : on ? 'on' : 'off'); sync.title = store.mode === 'local' ? 'This device only' : on ? 'Live' : 'Offline'; });
  store.subscribe(raw => {
    const s = normalize(raw ? structuredClone(raw) : null);
    S = s && s.day === today() ? s : null;
    if (s && !S) store.update(cur => (cur && cur.day !== today() ? null : undefined)).catch(() => {});
    if (!S && tab !== 'players' && tab !== 'live') tab = 'live';
    const changedShape = !!S !== hadSession; hadSession = !!S;
    render(changedShape);
  });
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
