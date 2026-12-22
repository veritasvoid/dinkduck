// Button motion. Two effects, both only while something is moving; at rest the look is plain CSS.
//   Pill glide:    on the bottom tabs and segmented switches the raised highlight slides to the new
//                  choice, front edge first with the back edge catching up.
//   Toggle squash: the knob on on/off switches stretches as it slides, then bounces into place.
// The screens are redrawn from scratch on every change, so this watches the page, remembers what each
// control last showed, and animates the difference. Phones set to reduce motion skip all of it.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const KNOB_TRAVEL = 28; // px, matches .toggle.sw:not(.off)::after in styles.css

// A damped spring going 0 to 1, sampled once per 60 Hz frame: [{ x, v }], v in units per second.
function spring(stiffness, damping, ms) {
  const out = [{ x: 0, v: 0 }], sub = 8, dt = 1 / 60 / sub;
  let x = 0, v = 0;
  for (let i = 1; i <= Math.round(ms / (1000 / 60)); i++) {
    for (let k = 0; k < sub; k++) { v += (stiffness * (1 - x) - damping * v) * dt; x += v * dt; }
    out.push({ x, v });
  }
  out[out.length - 1] = { x: 1, v: 0 };
  return out;
}
const GLIDE_MS = 500, KNOB_MS = 550;
const MAX_STRETCH = 1.3; // more than this and the pill's round ends look squashed
const LEAD = spring(430, 36, GLIDE_MS), TRAIL = spring(200, 26, GLIDE_MS);
const KNOB = spring(420, 24, KNOB_MS);

let pills = new Map();    // control key -> { on, run }, run = { from, to, start } while gliding
let switches = new Map(); // control key -> { on, start }

const place = el => ({ l: el.offsetLeft, r: el.offsetLeft + el.offsetWidth, t: el.offsetTop, h: el.offsetHeight });
const mix = (a, b, k) => a + (b - a) * k;
function pillAt(run, i) {
  const { from, to } = run, right = to.l >= from.l;
  const lead = LEAD[i].x, trail = TRAIL[i].x;
  return {
    l: mix(from.l, to.l, right ? trail : lead), r: mix(from.r, to.r, right ? lead : trail),
    t: mix(from.t, to.t, trail), h: mix(from.h, to.h, trail),
  };
}

function runPill(track, run) {
  track.querySelector(':scope > .glide')?.remove();
  const pill = document.createElement('i');
  pill.className = 'glide';
  pill.setAttribute('aria-hidden', 'true');
  track.append(pill);
  track.classList.add('gliding');
  // Laid out once at its final spot, then only moved and stretched, so the phone's graphics chip does the work.
  const { to } = run, w = to.r - to.l;
  Object.assign(pill.style, { left: `${to.l}px`, top: `${to.t}px`, width: `${w}px`, height: `${to.h}px` });
  const anim = pill.animate(LEAD.map((_, i) => {
    const p = pillAt(run, i), x = (p.l + p.r) / 2 - (to.l + to.r) / 2;
    return { transform: `translate(${x.toFixed(2)}px, ${(p.t - to.t).toFixed(2)}px) scaleX(${Math.min(MAX_STRETCH, (p.r - p.l) / w).toFixed(3)})` };
  }), { duration: GLIDE_MS, fill: 'forwards' });
  anim.currentTime = performance.now() - run.start; // picks up where it was if the screen was redrawn mid-glide
  anim.onfinish = () => { if (pill.isConnected) { pill.remove(); track.classList.remove('gliding'); } };
}

function scanPills() {
  const next = new Map(), now = performance.now();
  for (const track of document.querySelectorAll('nav.tabs .wrap, .seg')) {
    const btns = [...track.querySelectorAll(':scope > button')];
    const on = btns.findIndex(b => b.classList.contains('on'));
    if (on === -1) continue;
    const key = `${track.closest('#sheet') ? 'sheet' : 'page'}:${Object.keys(btns[0].dataset)[0]}`;
    const was = pills.get(key);
    let run = was?.run && now - was.run.start < GLIDE_MS ? was.run : null;
    if (was && was.on !== on && btns[was.on] && track.offsetWidth) {
      const from = run ? pillAt(run, Math.min(LEAD.length - 1, Math.floor((now - run.start) / (1000 / 60)))) : place(btns[was.on]);
      run = { from, to: place(btns[on]), start: now };
      runPill(track, run);
    } else if (run && !track.classList.contains('gliding')) {
      runPill(track, run);
    }
    next.set(key, { on, run });
  }
  pills = next;
}

function runKnob(btn, on, start) {
  const dir = on ? 1 : -1, last = KNOB.length - 1;
  const anim = btn.animate(KNOB.map(({ x, v }, i) => {
    const stretch = i === last ? 0 : Math.min(0.34, Math.abs(v) * 0.045);
    const at = (on ? 0 : KNOB_TRAVEL) + dir * KNOB_TRAVEL * x;
    return { transform: `translateX(${at.toFixed(2)}px) scale(${(1 + stretch).toFixed(3)}, ${(1 - stretch * 0.45).toFixed(3)})` };
  }), { duration: KNOB_MS, pseudoElement: '::after' });
  anim.currentTime = performance.now() - start;
}

const knobs = new WeakSet(); // buttons already animated for their current run
function scanSwitches() {
  const next = new Map(), now = performance.now();
  for (const btn of document.querySelectorAll('.toggle.sw, .toggle[data-allow-all]')) {
    const on = !btn.classList.contains('off');
    const key = btn.dataset.act || 'allow-all';
    const was = switches.get(key);
    let start = was?.start && now - was.start < KNOB_MS ? was.start : 0;
    if (was && was.on !== on) { start = now; knobs.delete(btn); btn.getAnimations({ subtree: true }).forEach(a => a.cancel()); }
    if (start && !knobs.has(btn)) { runKnob(btn, on, start); knobs.add(btn); }
    next.set(key, { on, start });
  }
  switches = next;
}

function scan() {
  if (calm.matches) { pills.clear(); switches.clear(); return; }
  try { scanPills(); scanSwitches(); } catch (e) { console.warn('motion', e); } // never let an effect break the app
}

// Runs right after each redraw and before the phone paints it, so nothing flashes.
if (window.MutationObserver && Element.prototype.animate) {
  new MutationObserver(scan).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  scan();
}
