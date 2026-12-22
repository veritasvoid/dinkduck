// The sun over the logo on the home screen. It follows an arc from sunrise to sunset, and after dark a moon
// follows the same arc from sunset to sunrise. Times come from theme.js, so no location permission is needed.
// The sun's color goes by how high it really is in the sky right now, the way air colors the real one: red at the
// horizon, orange, gold, then pale yellow. So a winter noon stays more golden than a summer noon.
// High up it has a white-hot middle and sharp rays; low down it swells, flattens and goes hazy, and it sinks behind
// the card's top edge. The moon shows its real phase. None of this looks at the light or dark theme: it's always the
// real time of day. It's a still picture redrawn as the minutes pass, so it costs no battery.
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
    return '<svg class="sun-arc" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + says + '"><defs>' + defs + '<clipPath id="sky"><rect x="-60" y="-60" width="' + (W + 120) + '" height="' + (H + 60) + '"/></clipPath></defs>' +
      '<path class="sun-path" d="' + arc(1) + '"/><path class="sun-trail" clip-path="url(#sky)" d="' + arc(p) + '" ' + trail + '/>' +
      '<g clip-path="url(#sky)"><g transform="translate(' + e.x.toFixed(1) + ' ' + e.y.toFixed(1) + ')">' + body + '</g></g></svg>' + left + right;
  }

  function radial(id, r, stops) {
    return '<radialGradient id="' + id + '" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="' + r + '">' + stops.map(function (s) {
      return '<stop offset="' + s[0] + '" stop-color="' + css(s[1]) + '" stop-opacity="' + s[2] + '"/>';
    }).join('') + '</radialGradient>';
  }
  // Tapered rays of uneven length, so they look like light and not like a cog wheel.
  function rays(r) {
    var d = '', len = [19, 9, 14, 7, 17, 10, 13, 8];
    for (var i = 0; i < 32; i++) {
      var a = i * 11.25 * RAD + 0.09, w = i % 2 ? 0.05 : 0.07, far = r + len[i % 8];
      var pt = function (ang, dist) { return (Math.cos(ang) * dist).toFixed(2) + ' ' + (Math.sin(ang) * dist).toFixed(2); };
      d += 'M' + pt(a - w, r - 1) + 'L' + pt(a, far) + 'L' + pt(a + w, r - 1) + 'Z';
    }
    return d;
  }
  // The sun itself, drawn around 0,0. `height` is in degrees above the horizon.
  function drawSun(c, height) {
    var k = Math.max(0, Math.min(1, height / 14)); k = k * k * (3 - 2 * k); // 0 on the horizon, 1 once it's well up
    var r = 12.5 - 2.5 * k;
    var core = mix(mix(c, [255, 200, 90], 0.7), [255, 255, 250], k), mid = mix(c, core, 0.45);
    var rim = mix(c, [235, 120, 0], 0.35 * k), glow = mix(c, [255, 165, 20], 0.45 * k);
    var defs = radial('sun-f', r, [[0, core, 1], [0.35 + 0.15 * k, core, 1], [0.78, mid, 1], [0.95, c, 1], [1, rim, 1]]) +
      radial('sun-g', 30, [[0, glow, 0.95], [0.34, glow, 0.8], [0.44, glow, 0.45], [0.6, glow, 0.2], [0.8, glow, 0.06], [1, glow, 0]]) +
      radial('sun-r', r + 18, [[0, glow, 1], [0.36, glow, 0.95], [0.6, glow, 0.45], [1, glow, 0]]);
    var body = '<circle r="30" fill="url(#sun-g)"/>' +
      '<path d="' + rays(r) + '" fill="url(#sun-r)" opacity="' + (0.95 * k).toFixed(2) + '"/>' +
      '<g transform="scale(1 ' + (0.88 + 0.12 * k).toFixed(3) + ')"><circle r="' + r.toFixed(2) + '" fill="url(#sun-f)"/></g>';
    // Bands of haze across a low sun
    if (k < 0.6) body += '<g fill="' + css(mix(c, [120, 20, 30], 0.35)) + '" opacity="' + (0.28 * (1 - k / 0.6)).toFixed(2) + '">' +
      '<ellipse cx="-2" cy="-1.2" rx="10.5" ry="0.55"/><ellipse cx="2.5" cy="2.4" rx="9.5" ry="0.8"/><ellipse cx="-1" cy="6" rx="7.5" ry="0.9"/></g>';
    return { defs: defs, body: body };
  }
  // The moon in tonight's phase (0 new, 0.5 full), counted from a known new moon.
  function drawMoon(now, lat) {
    var f = (((now - Date.UTC(2000, 0, 6, 18, 14)) / DAY / 29.530589) % 1 + 1) % 1, r = 10;
    var waxing = f < 0.5, w = waxing ? f : 1 - f, rx = Math.max(0.01, r * Math.abs(Math.cos(2 * Math.PI * w))).toFixed(2);
    var lit = 'M0 -' + r + 'A' + r + ' ' + r + ' 0 0 1 0 ' + r + 'A' + rx + ' ' + r + ' 0 0 ' + (w < 0.25 ? 0 : 1) + ' 0 -' + r + 'Z';
    var flip = waxing === lat >= 0 ? '' : ' transform="scale(-1 1)"'; // it fills from the right up north, from the left down south
    return { defs: radial('moon-f', r, [[0, [250, 250, 246], 1], [0.7, [232, 234, 238], 1], [1, [200, 206, 218], 1]]) + radial('moon-g', 24, [[0, [170, 185, 225], 0.5], [0.42, [170, 185, 225], 0.36], [1, [170, 185, 225], 0]]) +
        '<clipPath id="moon-c"><path d="' + lit + '"' + flip + '/></clipPath>',
      body: '<circle r="24" fill="url(#moon-g)"/><circle class="moon-dark" r="' + r + '"/><g clip-path="url(#moon-c)"><circle r="' + r + '" fill="url(#moon-f)"/>' +
        '<g fill="#8b94a8" opacity="0.5"><ellipse cx="-3.6" cy="-3.4" rx="3" ry="2.5"/><ellipse cx="2.2" cy="-4" rx="2.3" ry="1.9"/><ellipse cx="4.8" cy="-0.6" rx="1.8" ry="2.1"/><ellipse cx="-5" cy="1.8" rx="2.3" ry="3"/><circle cx="-0.6" cy="4.2" r="1.5"/><circle cx="3.6" cy="5" r="1"/></g></g><circle class="moon-rim" r="' + r + '"/>' };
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
      var defs = '<linearGradient id="sun-t" gradientUnits="userSpaceOnUse" x1="' + (CX - R) + '" y1="0" x2="' + (CX + R) + '" y2="0">' + stops + '</linearGradient>';
      var sun = drawSun(c, heightAt(p, today, lat));
      var left = span(today.set - now), set = clock(today.set);
      return draw(defs + sun.defs, 'stroke="url(#sun-t)"', p, sun.body, label('l', 'Light left', left), label('r', 'Sunset', set), left + ' of daylight left. Sunset ' + set);
    }
    var from = now < today.rise ? times(-1).set : today.set, to = now < today.rise ? today.rise : times(1).rise;
    if (!from || !to) return '';
    var moon = drawMoon(now, lat);
    return draw(moon.defs, 'data-night', (now - from) / (to - from), moon.body, label('l', 'Sunset', clock(from)), label('r', 'Sunrise', clock(to)),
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
