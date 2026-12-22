// The line under the name on the home screen. A new one shows every 15 minutes, the same one on
// everybody's phone. Loaded in <head> so the right line is there from the first moment.
// Add or change lines freely; up to about 65 characters fits on two rows.
(function () {
  var EVERY = 15 * 60 * 1000;
  var LINES = [
    'Dedicated to Greg, who has lost points to inanimate objects.',
    'Greg called it out. The ball was still in the air.',
    'Greg says he\'s a 4.0. Greg also says he\'s five minutes away.',
    'Greg yelled “yours!” He was playing singles.',
    'Greg apologized to the net. They\'re working things out.',
    'Greg\'s knee can predict rain. It has never predicted a lob.',
    'Greg\'s warm-up is parking.',
    'Greg blamed the paddle. The paddle has been cleared of all wrongdoing.',
    'Greg covers his half of the court and, emotionally, yours.',
    'Greg\'s third shot drop is in its second year of development.',
  ];
  function line(now) { return LINES[Math.floor((now || Date.now()) / EVERY) % LINES.length]; }
  // Put the current line on the page, touching it only when it has changed.
  function show() {
    var el = document.querySelector('.dedication'), text = line();
    if (!el || el.textContent === text) return;
    var changing = !!el.textContent && el.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.textContent = text;
    if (changing) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, easing: 'ease-out' });
  }
  setInterval(show, 10000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) show(); });
  window.ddLines = { LINES: LINES, line: line, show: show };
})();
