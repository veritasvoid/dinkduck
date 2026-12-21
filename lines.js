// The line under the name on the home screen. A new one shows every 15 minutes, the same one on
// everybody's phone. Loaded in <head> so the right line is there from the first moment.
// Add or change lines freely; up to about 65 characters fits on two rows.
(function () {
  var EVERY = 15 * 60 * 1000;
  var LINES = [
    'Dedicated to anyone who has lost points to inanimate objects.',
    'It was out. It\'s always out.',
    'For everyone who\'s been personally attacked by the net.',
    'Dink responsibly. Duck immediately.',
    'One more game, said everyone, four games ago.',
    'Proudly sponsored by the net, undefeated since forever.',
    'Stay out of the kitchen. Yes, you.',
    'The ball has holes. So does our defense.',
    'Where the net always wins and the excuses never end.',
    'Zero, zero, two. Wait, who\'s serving?',
    'Powered by sore knees and unreasonable confidence.',
    '“Yours!” The last word before every lost point.',
    'Come for the exercise, stay for the arguments.',
    'My paddle is fine. It\'s the wind.',
    'If you can\'t beat them, blame your partner.',
    'Soft hands, loud opinions.',
    'Warning: lobs may cause sudden regret.',
    'Nice shot! Sure, we believe you meant that.',
    'Nobody remembers the score. Somebody check the app.',
    'Eat, sleep, dink, apologize to your partner.',
  ];
  function line(now) { return LINES[Math.floor((now || Date.now()) / EVERY) % LINES.length]; }
  // Put the current line on the page, touching it only when it has changed.
  function show() {
    var el = document.querySelector('.dedication'), text = line();
    if (el && el.textContent !== text) el.textContent = text;
  }
  setInterval(show, 10000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) show(); });
  window.ddLines = { LINES: LINES, line: line, show: show };
})();
