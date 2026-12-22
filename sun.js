// The sun over the logo on the home screen. It follows an arc from sunrise to sunset, and after dark a moon
// follows the same arc from sunset to sunrise. Times come from theme.js, so no location permission is needed.
// The sun's color goes by how high it really is in the sky right now, the way air colors the real one: red at the
// horizon, orange, gold, then pale yellow. So a winter noon stays more golden than a summer noon.
// Loaded in <head> so the arc is there from the first moment.
(function () {
  var W = 212, H = 114, R = 97, CX = W / 2, CY = H, RAD = Math.PI / 180; // matches .sun-arc in styles.css
  var HOUR = 3600000, DAY = 24 * HOUR;
  // [degrees above the horizon, color]. Dawn air is cleaner, so a rising sun is rosier and a setting one a deeper red.
  var HIGH = [[13, [253, 176, 38]], [22, [255, 205, 58]], [32, [255, 225, 105]], [50, [255, 240, 165]], [75, [255, 248, 210]]];
  var RISING = [[0, [240, 84, 92]], [3, [248, 112, 84]], [7, [252, 146, 62]]].concat(HIGH);
  var SETTING = [[0, [205, 32, 20]], [3, [230, 62, 24]], [7, [245, 116, 28]]].concat(HIGH);

  function colorAt(height, rising) {
    var s = rising ? RISING : SETTING;
    if (height <= s[0][0]) return s[0][1];
    for (var i = 1; i < s.length; i++) {
      if (height > s[i][0]) continue;
      var k = (height - s[i - 1][0]) / (s[i][0] - s[i - 1][0]);
      return s[i - 1][1].map(function (c, j) { return Math.round(c + (s[i][1][j] - c) * k); });
    }
    return s[s.length - 1][1];
  }
  // How high the sun is, in degrees, `p` of the way (0 to 1) from sunrise to sunset.
  function heightAt(p, sun, lat) {
    var noon = new Date((+sun.rise + +sun.set) / 2);
    var day = (noon - new Date(noon.getFullYear(), 0, 1)) / DAY;
    var tilt = -23.44 * Math.cos(2 * Math.PI * (day + 10) / 365.25);
    var half = (sun.set - sun.rise) / 2, turn = function (ms) { return Math.cos(ms / HOUR * 15 * RAD); };
    var s = Math.cos(lat * RAD) * Math.cos(tilt * RAD) * (turn((2 * p - 1) * half) - turn(half));
    return Math.asin(Math.max(-1, Math.min(1, s))) / RAD;
  }
  function sunColor(p, sun, lat) { return colorAt(heightAt(p, sun, lat), p < 0.5); }

  var css = function (c) { return 'rgb(' + c.join(',') + ')'; };
  var mix = function (c, to, k) { return c.map(function (v, i) { return Math.round(v + (to[i] - v) * k); }); };
  var clock = function (t) { return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(t); };
  function span(ms) { var m = Math.max(1, Math.round(ms / 60000)); return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'; }
  function on(p) { var a = Math.PI * (1 - p); return { x: CX + R * Math.cos(a), y: CY - R * Math.sin(a) }; }
  function arc(p) { var e = on(p); return 'M' + (CX - R) + ' ' + CY + 'A' + R + ' ' + R + ' 0 0 1 ' + e.x.toFixed(1) + ' ' + e.y.toFixed(1); }
  function label(side, name, value) { return '<span class="sun-l ' + side + '">' + name + '<b>' + value + '</b></span>'; }
  function draw(defs, trail, p, body, left, right, says) {
    var e = on(p);
    return '<svg class="sun-arc" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + says + '"><defs>' + defs + '</defs>' +
      '<path class="sun-path" d="' + arc(1) + '"/><path class="sun-trail" d="' + arc(p) + '" ' + trail + '/>' +
      '<g transform="translate(' + e.x.toFixed(1) + ' ' + e.y.toFixed(1) + ')">' + body + '</g></svg>' + left + right;
  }

  // The markup for one moment, or '' where the sun doesn't rise or set that day.
  function html(now) {
    var th = window.ddTheme, at = th.place(), lat = at[0];
    var times = function (days) { return th.sunTimes(new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 12), lat, at[1]); };
    var today = times(0);
    if (!today.rise) return '';
    if (now >= today.rise && now < today.set) {
      var p = (now - today.rise) / (today.set - today.rise), c = sunColor(p, today, lat), stops = '';
      // The trail keeps the colors the sun had on its way here.
      for (var i = 0; i <= 24; i++) {
        var q = i / 24;
        stops += '<stop offset="' + ((on(q).x - CX + R) / (2 * R)).toFixed(3) + '" stop-color="' + css(mix(sunColor(q, today, lat), [225, 120, 20], 0.25)) + '"/>';
      }
      var defs = '<linearGradient id="sun-t" gradientUnits="userSpaceOnUse" x1="' + (CX - R) + '" y1="0" x2="' + (CX + R) + '" y2="0">' + stops + '</linearGradient>' +
        '<radialGradient id="sun-f"><stop offset="0" stop-color="' + css(mix(c, [255, 255, 255], 0.45)) + '"/><stop offset="0.6" stop-color="' + css(c) + '"/><stop offset="1" stop-color="' + css(c) + '"/></radialGradient>' +
        '<radialGradient id="sun-g"><stop offset="0.45" stop-color="' + css(c) + '" stop-opacity="0.75"/><stop offset="1" stop-color="' + css(c) + '" stop-opacity="0"/></radialGradient>';
      var body = '<circle r="16" fill="url(#sun-g)"/><circle r="9" fill="url(#sun-f)" stroke="' + css(mix(c, [200, 90, 0], 0.45)) + '" stroke-width="1"/>';
      var left = span(today.set - now), set = clock(today.set);
      return draw(defs, 'stroke="url(#sun-t)"', p, body, label('l', 'Light left', left), label('r', 'Sunset', set), left + ' of daylight left. Sunset ' + set);
    }
    var from = now < today.rise ? times(-1).set : today.set, to = now < today.rise ? today.rise : times(1).rise;
    if (!from || !to) return '';
    var moon = '<path class="sun-moon" d="M2.5 -9.2A9.5 9.5 0 1 0 9.2 2.5A7.6 7.6 0 0 1 2.5 -9.2Z"/>';
    return draw('', 'data-night', (now - from) / (to - from), moon, label('l', 'Sunset', clock(from)), label('r', 'Sunrise', clock(to)),
      'The sun is down. Sunrise ' + clock(to));
  }

  // Put the current sky on the page, touching it only when it has changed.
  var shown = '';
  function show() {
    var el = document.querySelector('.sun'), h = '';
    if (!el) return;
    try { h = html(new Date()); } catch (e) { console.warn('sun', e); }
    if (h !== shown || !el.firstChild) el.innerHTML = shown = h;
  }
  setInterval(show, 15000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) show(); });
  window.ddSun = { show: show };
})();
