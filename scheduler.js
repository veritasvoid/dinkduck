// Dink&Duck fair-rotation scheduler.
// Goals, in order: spread sit-outs evenly (and give late arrivals games first),
// never repeat a partner if it can be avoided, and keep opponents balanced.

// Found by exhaustive search: round i, player i sits out.
const PERFECT_9 = [[[[1,2],[3,4]],[[5,6],[7,8]]],[[[0,2],[6,8]],[[3,5],[4,7]]],[[[0,1],[5,7]],[[3,8],[4,6]]],[[[0,4],[6,7]],[[1,5],[2,8]]],[[[0,3],[5,8]],[[1,7],[2,6]]],[[[0,6],[1,3]],[[2,7],[4,8]]],[[[0,5],[2,4]],[[1,8],[3,7]]],[[[0,8],[1,4]],[[2,5],[3,6]]],[[[0,7],[2,3]],[[1,6],[4,5]]]];

const key = (a, b) => (a < b ? a + '|' + b : b + '|' + a);

function makeStats(history) {
  const s = { partner: {}, opp: {}, games: {}, byes: {}, sat: {} }; // sat: round index -> who sat it out
  history.forEach((r, ri) => applyRound(s, r, ri));
  return s;
}

function applyRound(s, r, ri) {
  for (const g of r.games || []) {
    const [a1, a2] = g.a, [b1, b2] = g.b;
    s.partner[key(a1, a2)] = (s.partner[key(a1, a2)] || 0) + 1;
    s.partner[key(b1, b2)] = (s.partner[key(b1, b2)] || 0) + 1;
    for (const x of g.a) for (const y of g.b) s.opp[key(x, y)] = (s.opp[key(x, y)] || 0) + 1;
    for (const p of [...g.a, ...g.b]) s.games[p] = (s.games[p] || 0) + 1;
  }
  for (const p of r.byes || []) {
    s.byes[p] = (s.byes[p] || 0) + 1;
  }
  s.sat[ri] = new Set(r.byes || []);
}

function unapplyRound(s, r, ri) {
  for (const g of r.games) {
    s.partner[key(g.a[0], g.a[1])]--;
    s.partner[key(g.b[0], g.b[1])]--;
    for (const x of g.a) for (const y of g.b) s.opp[key(x, y)]--;
    for (const p of [...g.a, ...g.b]) s.games[p]--;
  }
  for (const p of r.byes) s.byes[p]--;
  delete s.sat[ri];
}

function shuffle(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// All ways to split `ps` (length 4*k) into k games of 2 vs 2.
function arrangements(ps) {
  const out = [];
  const pairings = [];
  (function match(rest, acc) {
    if (!rest.length) return pairings.push(acc);
    const [f, ...others] = rest;
    others.forEach((o, i) => match(others.filter((_, j) => j !== i), [...acc, [f, o]]));
  })(ps, []);
  for (const pr of pairings) {
    (function games(rest, acc) {
      if (!rest.length) return out.push(acc);
      const [f, ...others] = rest;
      others.forEach((o, i) => games(others.filter((_, j) => j !== i), [...acc, { a: f, b: o }]));
    })(pr, []);
  }
  return out;
}

const arrCache = new Map();
function arrangementsFor(ps) {
  // Cache by size using index placeholders, then map onto real ids.
  const n = ps.length;
  if (!arrCache.has(n)) arrCache.set(n, arrangements([...Array(n).keys()]));
  return arrCache.get(n).map(gs => gs.map(g => ({ a: [ps[g.a[0]], ps[g.a[1]]], b: [ps[g.b[0]], ps[g.b[1]]] })));
}

function roundCost(s, games) {
  let partnerRepeats = 0, opp = 0;
  for (const g of games) {
    partnerRepeats += (s.partner[key(g.a[0], g.a[1])] || 0) + (s.partner[key(g.b[0], g.b[1])] || 0);
    for (const x of g.a) for (const y of g.b) {
      const c = s.opp[key(x, y)] || 0;
      opp += c * c; // grows fast so repeat opponents get spread out
    }
  }
  return { partnerRepeats, opp, total: partnerRepeats * 1000 + opp };
}

// Who sits out this round: most games played sits first, then fewest byes,
// then whoever did not sit last round. Returns several tied options to explore.
// `fixedSits` maps a player id to the one round index (0-based) they sit out:
// that player sits in exactly that round and is never picked to sit otherwise.
function sitterOptions(s, players, nSit, roundIndex, rnd, maxOptions, fixedSits = {}) {
  if (nSit <= 0) return [[]];
  const forced = players.filter(p => fixedSits[p] === roundIndex).slice(0, nSit);
  const pool = players.filter(p => !(p in fixedSits));
  const left = Math.min(nSit - forced.length, pool.length);
  if (left <= 0) return [forced];
  return sitterOptionsFrom(s, pool, left, roundIndex, rnd, maxOptions).map(o => [...forced, ...o]);
}

function sitterOptionsFrom(s, players, nSit, roundIndex, rnd, maxOptions) {
  const satLast = p => !!s.sat[roundIndex - 1]?.has(p);
  // Exactly half sit each round (8 players on 1 court, 16 on 2): "never sit twice in a row" would lock
  // everyone into the same two halves all day. When all are level, one or two from each half trade places.
  if (roundIndex > 0 && players.length === 2 * nSit) {
    const rested = players.filter(satLast), tired = players.filter(p => !satLast(p));
    const level = players.every(p => (s.games[p] || 0) === (s.games[players[0]] || 0) && (s.byes[p] || 0) === (s.byes[players[0]] || 0));
    if (level && rested.length === nSit) {
      const trade = Math.max(1, Math.floor(nSit / 4));
      return Array.from({ length: maxOptions }, () => [...shuffle(tired, rnd).slice(trade), ...shuffle(rested, rnd).slice(0, trade)]);
    }
  }
  const score = p => [-(s.games[p] || 0), s.byes[p] || 0, satLast(p) ? 1 : 0];
  const cmp = (x, y) => { const a = score(x), b = score(y); for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
  const sorted = shuffle(players, rnd).sort(cmp);
  const boundary = sorted[nSit - 1];
  const sure = sorted.filter(p => cmp(p, boundary) < 0);
  const tied = sorted.filter(p => cmp(p, boundary) === 0);
  const need = nSit - sure.length;
  const opts = [];
  const seen = new Set();
  for (let t = 0; t < maxOptions * 3 && opts.length < maxOptions; t++) {
    const pick = shuffle(tied, rnd).slice(0, need).sort();
    const k = pick.join(',');
    if (seen.has(k)) continue;
    seen.add(k);
    opts.push([...sure, ...pick]);
  }
  return opts;
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Plan `count` new rounds after `history` for the active `players`.
 * Returns an array of { games: [{court, a:[id,id], b:[id,id]}], byes: [id] }.
 */
export function planRounds({ players, courts, count, history = [], seed = Date.now(), budgetMs = 300, fixedSits = {} }) {
  const rnd = mulberry32(seed);
  // Only keep fixed sit-outs for players who are here today.
  fixedSits = Object.fromEntries(Object.entries(fixedSits).filter(([p]) => players.includes(p)));
  // 9 players on 2 courts from a fresh start: use the known perfect schedule
  // (everyone sits once, partners everyone once, faces everyone twice).
  if (players.length === 9 && courts >= 2 && history.length === 0 && Object.values(fixedSits).every(r => r < 9)) {
    let ids = shuffle(players, rnd);
    // In the perfect schedule player slot i sits round i, so put fixed sitters in their slot.
    const fixed = Object.entries(fixedSits).filter(([, r]) => r >= 0 && r < 9);
    if (fixed.length) {
      const slots = Array(9).fill(null);
      for (const [p, r] of fixed) if (slots[r] === null) slots[r] = p;
      const placed = new Set(slots.filter(Boolean));
      const rest = ids.filter(p => !placed.has(p));
      ids = slots.map(x => x ?? rest.shift());
    }
    const perfect = PERFECT_9.map((t, i) => ({
      games: t.map(([A, B], c) => ({ court: c + 1, a: A.map(x => ids[x]), b: B.map(x => ids[x]) })),
      byes: [ids[i]],
    }));
    const head = perfect.slice(0, count);
    if (count <= 9) return head;
    return [...head, ...planRounds({ players, courts, count: count - 9, history: head, seed: seed + 1, budgetMs, fixedSits })];
  }
  const s = makeStats(history);
  const n = players.length;
  const playing = Math.min(courts, Math.floor(n / 4)) * 4;
  const nSit = n - playing;
  if (playing === 0) return Array.from({ length: count }, () => ({ games: [], byes: players.slice() }));

  // 3 or more courts: too many ways to split players to list them all, so use the swap search.
  if (playing >= 12) return planBySwaps({ s, players, nSit, playing, count, history, rnd, budgetMs, fixedSits });

  const deadline = Date.now() + budgetMs;
  let best = null, bestCost = Infinity, nodes = 0, dfsEnd = Infinity;
  const cur = [];

  function dfs(depth, costSoFar) {
    if (costSoFar >= bestCost) return;
    if (depth === count) {
      bestCost = costSoFar;
      best = cur.map(r => ({ games: r.games.map(g => ({ ...g })), byes: r.byes.slice() }));
      return;
    }
    if (Date.now() > dfsEnd && best) return;
    const ri = history.length + depth;
    const cands = [];
    for (const sit of sitterOptions(s, players, nSit, ri, rnd, nSit ? 6 : 1, fixedSits)) {
      const on = players.filter(p => !sit.includes(p));
      for (const games of arrangementsFor(shuffle(on, rnd))) {
        const c = roundCost(s, games);
        cands.push({ sit, games, c, noise: rnd() });
      }
    }
    cands.sort((x, y) => x.c.total - y.c.total || x.noise - y.noise);
    // Explore the cheapest few options; deeper search finds perfect schedules.
    const branch = cands.slice(0, depth < 2 ? 3 : 4);
    for (const cand of branch) {
      nodes++;
      const r = { games: cand.games.map((g, i) => ({ court: i + 1, a: g.a, b: g.b })), byes: cand.sit.slice() };
      applyRound(s, r, ri);
      cur.push(r);
      dfs(depth + 1, costSoFar + cand.c.total);
      cur.pop();
      unapplyRound(s, r, ri);
      if (bestCost === 0) return;
      if (Date.now() > dfsEnd && best) return;
    }
  }
  // Half the time budget: depth-first search (finds perfect schedules for fresh starts).
  const dfsDeadline = Date.now() + budgetMs / 2;
  const realDeadline = deadline;
  dfsEnd = dfsDeadline;
  dfs(0, 0);
  dfsEnd = Infinity;
  // Other half: many randomized greedy passes, keep the cheapest (good after late arrivals/leavers).
  while (bestCost > 0 && Date.now() < realDeadline) {
    const trial = [];
    let cost = 0;
    for (let d = 0; d < count && cost < bestCost; d++) {
      const ri = history.length + d;
      let pick = null;
      for (const sit of sitterOptions(s, players, nSit, ri, rnd, nSit ? 4 : 1, fixedSits)) {
        const on = players.filter(p => !sit.includes(p));
        for (const games of arrangementsFor(shuffle(on, rnd))) {
          const c = roundCost(s, games).total + rnd() * 0.9;
          if (!pick || c < pick.c) pick = { c, sit, games };
        }
      }
      const r = { games: pick.games.map((g, i) => ({ court: i + 1, a: g.a, b: g.b })), byes: pick.sit.slice() };
      cost += Math.floor(pick.c);
      applyRound(s, r, ri);
      trial.push(r);
    }
    for (let d = trial.length - 1; d >= 0; d--) unapplyRound(s, trial[d], history.length + d);
    if (trial.length === count && cost < bestCost) { bestCost = cost; best = trial; }
  }
  return best;
}

// Plan for 3+ courts. First pick who sits each round (same rules as above: most games sits first,
// then fewest sit-outs, not twice in a row, fixed sitters only in their round). Then start from
// random games and keep swapping two players in a round while it makes things fairer
// (simulated annealing): a repeat partner costs 1000, facing someone again costs more each time.
function planBySwaps({ s, players, nSit, playing, count, history, rnd, budgetMs, fixedSits }) {
  const n = players.length, idx = new Map(players.map((p, i) => [p, i]));
  const sits = [], slots = [];
  for (let d = 0; d < count; d++) {
    const ri = history.length + d;
    const sit = sitterOptions(s, players, nSit, ri, rnd, 1, fixedSits)[0];
    const on = shuffle(players.filter(p => !sit.includes(p)), rnd);
    const r = { games: [], byes: sit.slice() };
    for (let k = 0; k < playing / 4; k++) r.games.push({ a: [on[4 * k], on[4 * k + 1]], b: [on[4 * k + 2], on[4 * k + 3]] });
    applyRound(s, r, ri); // keeps games and sit-out counts up to date for the next round's pick
    sits.push(sit);
    slots.push(on.map(p => idx.get(p)));
  }
  // Partner and opponent counts from earlier rounds (for players still here).
  const P = new Int32Array(n * n), O = new Int32Array(n * n);
  const hist = makeStats(history);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    P[i * n + j] = hist.partner[key(players[i], players[j])] || 0;
    O[i * n + j] = hist.opp[key(players[i], players[j])] || 0;
  }
  const bump = (M, a, b, d, w) => {
    const i = a < b ? a * n + b : b * n + a, c = M[i];
    M[i] = c + d;
    if (w) return d > 0 ? w * c : -w * (c - 1);
    return d > 0 ? 2 * c + 1 : -(2 * c - 1);
  };
  const game = (r, k, d) => {
    const t = slots[r], b = 4 * k;
    let dc = bump(P, t[b], t[b + 1], d, 1000) + bump(P, t[b + 2], t[b + 3], d, 1000);
    for (let i = 0; i < 2; i++) for (let j = 2; j < 4; j++) dc += bump(O, t[b + i], t[b + j], d, 0);
    return dc;
  };
  let cost = 0;
  for (let r = 0; r < count; r++) for (let k = 0; k < playing / 4; k++) cost += game(r, k, 1);
  let best = cost, bestSlots = slots.map(t => t.slice());
  const t0 = Date.now(), end = t0 + budgetMs;
  let temp = 3;
  for (let it = 0; ; it++) {
    if ((it & 1023) === 0) {
      const now = Date.now();
      if (now >= end || best === 0) break;
      temp = 3 * (1 - (now - t0) / budgetMs) + 0.05;
    }
    const r = Math.floor(rnd() * count), t = slots[r];
    let i, j, both = false;
    if (rnd() < 0.5) {
      // Swap one player with another (changes partners and opponents).
      i = Math.floor(rnd() * playing);
      j = Math.floor(rnd() * (playing - 1));
      if (j >= i) j++;
      if ((i >> 2) === (j >> 2) && (i & 2) === (j & 2)) continue; // same team: nothing changes
    } else {
      // Swap a whole team with a team on another court (keeps partners, changes opponents).
      const ga = Math.floor(rnd() * (playing / 4));
      let gb = Math.floor(rnd() * (playing / 4 - 1));
      if (gb >= ga) gb++;
      i = 4 * ga + (rnd() < 0.5 ? 0 : 2);
      j = 4 * gb + (rnd() < 0.5 ? 0 : 2);
      both = true;
    }
    const ki = i >> 2, kj = j >> 2;
    const swap = () => { [t[i], t[j]] = [t[j], t[i]]; if (both) [t[i + 1], t[j + 1]] = [t[j + 1], t[i + 1]]; };
    let d = game(r, ki, -1) + (kj !== ki ? game(r, kj, -1) : 0);
    swap();
    d += game(r, ki, 1) + (kj !== ki ? game(r, kj, 1) : 0);
    if (d <= 0 || rnd() < Math.exp(-d / temp)) {
      cost += d;
      if (cost < best) { best = cost; bestSlots = slots.map(x => x.slice()); }
    } else {
      game(r, ki, -1); if (kj !== ki) game(r, kj, -1);
      swap();
      game(r, ki, 1); if (kj !== ki) game(r, kj, 1);
    }
  }
  return bestSlots.map((t, r) => ({
    games: Array.from({ length: playing / 4 }, (_, k) => ({
      court: k + 1, a: [players[t[4 * k]], players[t[4 * k + 1]]], b: [players[t[4 * k + 2]], players[t[4 * k + 3]]],
    })),
    byes: sits[r].slice(),
  }));
}

// Summary used by tests and the app's "fairness" note.
export function fairness(rounds, players) {
  const s = makeStats(rounds);
  const partnerRepeats = Object.values(s.partner).reduce((t, c) => t + Math.max(0, c - 1), 0);
  const games = players.map(p => s.games[p] || 0);
  const opps = [];
  for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) opps.push(s.opp[key(players[i], players[j])] || 0);
  return {
    partnerRepeats,
    gamesMin: Math.min(...games), gamesMax: Math.max(...games),
    oppMin: Math.min(...opps), oppMax: Math.max(...opps),
    byes: players.map(p => s.byes[p] || 0),
  };
}
