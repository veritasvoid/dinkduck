# Dink&Duck

Popcorn-style pickleball round robin for the crew. Dedicated to Greg, the only guy who can lose a point to the net.

- Live rounds, upcoming matchups, sit-outs and scores on everyone's phone
- Anyone with the link can enter or fix a score; each score shows who entered it
- Fair rotation: sit-outs spread evenly, no repeat partners when possible, opponents balanced
  (9 players on 2 courts over 9 rounds gets the perfect schedule)
- Late arrivals and early leavers re-plan only the rounds that haven't started
- Games to 11, win by 2
- Standings for the day: record, win %, point diff, top performer, hot streak, biggest win
- Everything clears at midnight Arizona time
- Installable to the home screen (iPhone: Share > Add to Home Screen; Android: menu > Install app)

## Files

Plain static files, no build step. `scheduler.js` is the rotation logic, `app.js` the screens,
`store.js` the sync layer, `config.js` the Firebase settings.

## Live sync setup (Firebase, free tier)

1. Go to console.firebase.google.com and create a project (Analytics not needed).
2. Build > Realtime Database > Create database (pick the US location, start in locked mode).
3. In the database's Rules tab, paste the contents of `database.rules.json` and publish.
4. Project settings > General > Your apps > Web (</>) > register an app (no hosting).
5. Copy the `firebaseConfig` values into `config.js` (`FIREBASE_CONFIG = { ... }`).
   Make sure `databaseURL` is included.

Without a config the app runs on one device only, which is handy for trying it out.

## Hosting (GitHub Pages)

Push these files to the root of a public repo, then Settings > Pages > Deploy from branch > `main` / root.

## Shipping an update
Bump the `?v=` number in index.html, app.js, store.js and sw.js (and the cache name in sw.js) so phones pick up the new files.
