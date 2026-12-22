// Theme picker. Loaded as a plain script in <head> so the right colors are set before first paint.
//
// Auto means:
//   - If this phone switches light/dark on its own, follow the phone.
//   - Otherwise go dark from sunset to sunrise.
// Browsers can't read the "Automatic" setting itself, only the current light/dark value. So we remember
// when we last saw each value: if the phone has reported both light and dark within the last few days,
// it is switching on its own and we follow it. A phone pinned to one mode only ever reports that mode,
// so it gets the sunset rule.
//
// Sunrise and sunset are worked out on the phone with no location prompt: the place comes from the
// phone's time zone (Phoenix, AZ when the zone is unknown), which is close enough for a theme switch.
(function () {
  var KEY = 'dinkduck.theme';            // 'auto' | 'light' | 'dark'
  var SEEN_KEY = 'dinkduck.schemeSeen';  // { light: ms, dark: ms }: when the phone last reported each mode
  var SWITCH_WINDOW = 3 * 86400000;      // both modes seen within 3 days = phone switches on its own
  var PHOENIX = [33.45, -112.07];
  var PLACES = {
    'America/Phoenix': PHOENIX, 'America/Denver': [39.74, -104.99], 'America/Boise': [43.62, -116.2],
    'America/Los_Angeles': [34.05, -118.24], 'America/Chicago': [41.88, -87.63], 'America/New_York': [40.71, -74.01],
    'America/Detroit': [42.33, -83.05], 'America/Indiana/Indianapolis': [39.77, -86.16], 'America/Anchorage': [61.22, -149.9],
    'Pacific/Honolulu': [21.31, -157.86], 'America/Edmonton': [53.55, -113.49], 'America/Vancouver': [49.28, -123.12],
    'America/Toronto': [43.65, -79.38], 'America/Winnipeg': [49.9, -97.14], 'America/Halifax': [44.65, -63.57],
    'America/Mexico_City': [19.43, -99.13], 'America/Hermosillo': [29.07, -110.96], 'Europe/London': [51.51, -0.13],
    'Europe/Paris': [48.86, 2.35], 'Europe/Berlin': [52.52, 13.4], 'Australia/Sydney': [-33.87, 151.21],
  };

  var darkQuery = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : { matches: false };

  function place() {
    var tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    if (PLACES[tz]) return PLACES[tz];
    // Unknown zone: Phoenix if the clock matches Arizona (UTC-7, no daylight saving), else a rough spot
    // from the standard UTC offset (15° of longitude per hour) at a middling latitude.
    var y = new Date().getFullYear();
    var std = Math.max(new Date(y, 0, 1).getTimezoneOffset(), new Date(y, 6, 1).getTimezoneOffset());
    if (!tz || std === 420) return PHOENIX;
    return [35, -std / 4];
  }

  // Sunrise and sunset for the local day containing `date` (standard sunrise equation, ~1 min accuracy).
  function sunTimes(date, lat, lon) {
    var rad = Math.PI / 180, J2000 = 2451545, J0 = 0.0009;
    var noon = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
    var d = noon.getTime() / 86400000 + 2440587.5 - J2000;
    var lw = -lon * rad, phi = lat * rad;
    var n = Math.round(d - J0 - lw / (2 * Math.PI));
    var ds = J0 + lw / (2 * Math.PI) + n;
    var M = rad * (357.5291 + 0.98560028 * ds);
    var C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    var L = M + C + rad * 102.9372 + Math.PI;
    var dec = Math.asin(Math.sin(rad * 23.4397) * Math.sin(L));
    var jNoon = J2000 + ds + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    var cosW = (Math.sin(-0.833 * rad) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
    if (cosW > 1) return { polar: 'night' };
    if (cosW < -1) return { polar: 'day' };
    var w = Math.acos(cosW);
    var jSet = J2000 + J0 + (w + lw) / (2 * Math.PI) + n + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    var jRise = jNoon - (jSet - jNoon);
    var toDate = function (j) { return new Date((j - 2440587.5) * 86400000); };
    return { rise: toDate(jRise), set: toDate(jSet) };
  }

  function isNight(now) {
    var p = place(), s = sunTimes(now, p[0], p[1]);
    if (s.polar) return s.polar === 'night';
    return now < s.rise || now >= s.set;
  }

  function readSeen() { try { return JSON.parse(localStorage.getItem(SEEN_KEY)) || {}; } catch (e) { return {}; } }

  // Note what the phone reports right now, then decide whether it is switching on its own.
  function phoneSwitches(now) {
    var seen = readSeen(), mode = darkQuery.matches ? 'dark' : 'light';
    seen[mode] = now.getTime();
    try { localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); } catch (e) {}
    return !!(seen.light && seen.dark && now - seen.light < SWITCH_WINDOW && now - seen.dark < SWITCH_WINDOW);
  }

  function choice() { try { return localStorage.getItem(KEY) || 'auto'; } catch (e) { return 'auto'; } }

  // What Auto does right now, for the settings hint.
  function autoInfo(now) {
    now = now || new Date();
    if (phoneSwitches(now)) return { source: 'phone', dark: darkQuery.matches };
    var p = place(), s = sunTimes(now, p[0], p[1]);
    return { source: 'sun', dark: isNight(now), rise: s.rise, set: s.set };
  }

  function isDark(t) {
    t = t || choice();
    if (t === 'dark') return true;
    if (t === 'light') return false;
    return autoInfo().dark;
  }

  function apply(t) {
    var dark = isDark(t);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#1f2124' : '#e6e4e0');
    return dark;
  }

  // Text size: Small, Normal or Large, kept on this phone. styles.css scales everything from data-text.
  var TEXT_KEY = 'dinkduck.textsize';
  function textSize() {
    var t = null;
    try { t = localStorage.getItem(TEXT_KEY); } catch (e) {}
    return t === 'small' || t === 'large' ? t : 'normal';
  }
  function applyText(t) { document.documentElement.dataset.text = t || textSize(); }

  window.ddTheme = { textSize: textSize, applyText: applyText, KEY: KEY, choice: choice, apply: apply, isDark: isDark, autoInfo: autoInfo, sunTimes: sunTimes, place: place, darkQuery: darkQuery };
  try { applyText(); apply(); } catch (e) {}
})();
