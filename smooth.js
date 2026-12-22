// Smooth screens. app.js describes each screen as HTML; this puts it on the page.
//   patch:     changes only what's different, so whatever stays keeps its place, its focus and its transitions
//              (a tick fills in, a button lights up). What moved glides to its new spot, what's new fades in.
//   enter:     arriving on another screen: it slides in a little, from the right going deeper, from the left coming back.
//   melt, refade: changes that touch everything at once (light to dark, text size).
// Everything here is short and never holds up a tap. Phones set to reduce motion get the changes without the movement.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const GLIDE_MS = 240, APPEAR_MS = 220, ENTER_MS = 260;
export const isCalm = () => calm.matches || !Element.prototype.animate;

// ---------- Patch ----------
// Filled in by someone else (sun.js, lines.js, the time wheel), so left alone.
const OWN = '.sun, .dedication, .wheel';
// What an element is, so the same one is found again after a change. data-k names it outright.
const KEYS = ['k', 'n', 'pick', 'plan', 'open', 'groupStart', 'toggle', 'late', 'grm', 'act', 'form', 'side', 'day', 'month'];
function keyOf(el) {
  if (el.nodeType !== 1) return el.nodeName;
  if (el.id) return '#' + el.id;
  for (const k of KEYS) if (el.dataset?.[k] !== undefined) return `${el.nodeName}:${k}:${el.dataset[k]}`;
  return `${el.nodeName}.${(el.getAttribute('class') || '').split(' ')[0]}`;
}
function patchAttrs(el, to) {
  const gliding = el.classList.contains('gliding'); // motion.js is moving its highlight
  for (const { name } of [...el.attributes]) if (!to.hasAttribute(name)) el.removeAttribute(name);
  for (const { name, value } of [...to.attributes]) {
    const v = name === 'class' && gliding ? `${value} gliding` : value;
    if (el.getAttribute(name) !== v) el.setAttribute(name, v);
  }
}
function patchNode(el, to, added) {
  if (el.nodeType !== 1) { if (el.data !== to.data) el.data = to.data; return; }
  if (el.isEqualNode(to) && !el.querySelector('input, select') && !el.matches('input, select')) return;
  if (el.matches(OWN)) return;
  patchAttrs(el, to);
  if (el.nodeName === 'INPUT') {
    // A box with a saved value shows it. One without (text not added yet) keeps what's typed in it.
    const v = to.getAttribute('value');
    if (v !== null && el.value !== v) el.value = v;
    return;
  }
  patchKids(el, to, added);
  if (el.nodeName === 'SELECT') { const on = [...el.options].findIndex(o => o.hasAttribute('selected')); if (el.selectedIndex !== on && on !== -1) el.selectedIndex = on; }
}
function patchKids(el, to, added) {
  const old = new Map();
  for (const n of [...el.childNodes]) {
    if (n.nodeType === 1 && n.classList.contains('glide')) continue;
    const k = keyOf(n);
    if (old.has(k)) old.get(k).push(n); else old.set(k, [n]);
  }
  const plan = [...to.childNodes].map(n => [n, old.get(keyOf(n))?.shift()]);
  for (const list of old.values()) for (const n of list) n.remove();
  let at = el.firstChild;
  for (const [n, have] of plan) {
    while (at?.nodeType === 1 && at.classList.contains('glide')) at = at.nextSibling;
    if (!have) { el.insertBefore(n, at); if (n.nodeType === 1) added.push(n); continue; }
    if (have === at) at = at.nextSibling; else el.insertBefore(have, at); // staying put keeps the keyboard open
    patchNode(have, n, added);
  }
}

// ---------- Movement ----------
// The blocks worth following: sections of a screen, and the items of its lists.
const BLOCKS = '#view > :not(.startbar), .drop, .place-pick, .plist > li, .stack > *, .chips > *, .rows > *, .gcards > *, .courts-now > *, .hint, .note, .pts, #sheet .wrap > *';
const gliding = new WeakMap();
// Where a block is laid out, against its parent. Movement in progress doesn't count, so nothing is measured mid-glide.
function spot(el) {
  const up = el.parentElement, same = el.offsetParent === up.offsetParent;
  const top = el.offsetTop - (same ? up.offsetTop : 0), left = el.offsetLeft - (same ? up.offsetLeft : 0);
  return { top: up.id === 'view' ? top - window.scrollY : top, left };
}
const offBy = el => { if (gliding.get(el)?.playState !== 'running') return [0, 0]; const m = new DOMMatrixReadOnly(getComputedStyle(el).transform); return [m.m41, m.m42]; };
const near = el => { const r = el.getBoundingClientRect(); return r.bottom > -200 && r.top < innerHeight + 200; };
function glide(el, x, y) {
  const a = el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], { duration: GLIDE_MS, easing: EASE });
  gliding.get(el)?.cancel();
  gliding.set(el, a);
}
function appear(el) {
  el.animate([{ opacity: 0, transform: el.matches('.pts') ? 'scale(0.7)' : 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: APPEAR_MS, easing: EASE });
}

export function patch(root, html, { move = true } = {}) {
  const to = document.createElement('template');
  to.innerHTML = html;
  const still = isCalm() || !move;
  const before = still ? null : new Map([...root.querySelectorAll(BLOCKS)].map(el => [el, [spot(el), offBy(el)]]));
  const added = [];
  patchKids(root, to.content, added);
  if (still) return;
  const moves = [];
  for (const [el, [was, off]] of before) {
    if (!el.isConnected || !el.offsetParent) continue;
    const now = spot(el), x = was.left - now.left + off[0], y = was.top - now.top + off[1];
    if (Math.abs(x) + Math.abs(y) > 1) moves.push([el, x, y]);
  }
  for (const [el, x, y] of moves) if (near(el)) glide(el, x, y);
  for (const el of added) if (el.isConnected && el.matches(BLOCKS) && near(el)) appear(el);
}

// A whole new screen. dir: 1 going deeper, -1 coming back, 0 no movement (the phone already showed its own).
// `down` is how far to be scrolled: the top, except when coming back to where you were.
export function enter(root, html, dir, down = 0) {
  root.innerHTML = html;
  window.scrollTo(0, down);
  if (!dir || isCalm()) return;
  for (const el of root.children) {
    if (!near(el)) continue;
    // The bar with the Start button is pinned to the bottom, so it comes up from there, solid over the list behind it.
    el.animate(el.matches('.startbar') ? [{ transform: 'translateY(100%)' }, { transform: 'none' }]
      : [{ opacity: 0, transform: `translateX(${dir * 22}px)` }, { opacity: 1, offset: 0.7 }, { opacity: 1, transform: 'none' }], { duration: ENTER_MS, easing: EASE });
  }
}

// Light to dark: the colors in styles.css slide from one set to the other at the root, and everything drawn with them
// follows. The buttons' own color changes are off meanwhile, or they'd trail behind.
let melting = 0;
export function melt(change) {
  const root = document.documentElement;
  root.classList.add('melting');
  change();
  clearTimeout(melting);
  melting = setTimeout(() => root.classList.remove('melting'), 320);
}
// A change that moves everything at once, like the text size: the new layout fades up in place.
export function refade(els, change) {
  change();
  if (!isCalm()) for (const el of els) el?.animate([{ opacity: 0.25 }, { opacity: 1 }], { duration: 240, easing: 'ease-out' });
}
