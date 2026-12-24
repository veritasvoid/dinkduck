# Dink&Duck

Popcorn-style pickleball round robin for the crew. Dedicated to anyone who has lost points to inanimate objects.
The line under the name on the home screen changes every 15 minutes; edit the list in `lines.js`.

- Home screen: the logo, "Start a game", "Schedule one for later", today's live games and the ones coming up. "Start a game"
  opens a page with your groups (who's in each and when it last played), a one-off game, and a link to add a
  shared group.
  A sun travels over the logo from sunrise to sunset with the sunrise and sunset times beside it, and a moon
  takes over at night (`sun.js`). Its look goes by how high the real sun is (hazy red low down, gold, then white-hot with rays), and the moon shows its real phase, whichever theme is on.
  Times are worked out from the phone's time zone, no location needed. The alerts bell and settings sit either side of the logo.
- End the day: the organizer gets an End the day button at the very bottom of Courts. Once a full rotation is done it
  becomes a small End button beside whoever is sitting out (centered under the courts when nobody is), and stays there. The Home tab at the bottom always comes back here; Courts is the live round
- My places: each phone keeps its own list of places it plays at (add, rename, remove in settings,
  the gear button with your name), so a crew in another city never sees ours. Tap the house next to a place to
  make it your **home court**: it fills in on its own for a new game or group, and you pick another place from
  the dropdown when you play somewhere else
- Schedule a game for later: "Schedule one for later" on the home screen, or the **When** line while setting up a game. Pick a day
  (up to 90 days ahead) from the small calendar and a time from the wheel, both needed, and whoever is coming so far (one name is enough). It shows under Coming up for
  everyone, with a link to share. On the day the organizer opens it, ticks who's here and starts it; the rounds are made then.
  Players are added, or taken out with a tap on their name, right on the game's page and saved at once; leaving the setup screen with changes asks to save them.
  Only the organizer's phone can change, start or cancel it. One that never starts clears at midnight that day
- Several games at once: the home screen lists every game running today (location, players, round);
  tap one to follow it or start your own. A `?game=<id>` link jumps straight in
- Share, on Courts, Players and a scheduled game's page, shows a QR code that opens the game in the phone's browser when scanned,
  and a button to send the same link in a text. The code is made on the phone, with no outside service
- The logo on Home is a button: it presses in and a QR code for the app itself pops up, so it works with no game going.
  Tap anywhere to close it
- Live rounds, upcoming matchups, sit-outs and scores on everyone's phone
- The organizer lets players edit (one by one, or everyone in the game); others can only watch. Each score
  shows who entered it. Everyone can still watch. See "Who can change what" below
- 1 to 4 courts. Fair rotation: sit-outs spread evenly, no repeat partners when possible, opponents balanced
  (9 players on 2 courts over 9 rounds gets the perfect schedule)
- Late arrivals, early leavers and court changes re-plan only the rounds that haven't started. The round on court stays
  (if someone in it leaves, a player sitting out steps in). "Reshuffle" in Game options is the way to change it on purpose
- A game that can't be finished can be skipped from its score sheet; it counts for nobody. Ties can't be saved
- Weak signal: the app opens from its saved copy, shows the last version of your game, and keeps scores on the phone
  (marked "Waiting for signal") until they're sent, even if the app is closed in between. Adding players, courts and
  reshuffles need the live game
- Ending the day shows everyone the final standings before the game is gone
- My groups: each organizer keeps their own groups on their phone (Barney Farms, Greg's Frontier crew...).
  Tap Start a game, then your group, tick who's here, Start. A group remembers its usual place and courts and who
  played last. Newcomers can be added on the spot, for that game only (a group changes only in Edit group), and the rest of the group shows as one-tap late arrivals.
  "Send a copy to a helper" shares a link that adds the group to another phone (or paste it under
  "Add a group someone shared with you", e.g. into the home screen app on iPhone). Groups never go to the database.
- Same name twice: the place shows with a game's name, so "Tuesday" at Barney Farms and "Tuesday" at MN are easy to
  tell apart. A second game with the same name at the same place (or with no place) on the same day has to pick
  another name, and the app offers a free one
- Games to 11, win by 2 by default. Setting up a game (or a group) you can switch it to win by 1; the organizer
  can change it during the game with the switch under the round on the Courts tab
- Every game has a name: you type it when setting up (with or without a group), and the organizer can rename it
  in Game options on the Courts tab
- Players tab is just the names: add someone, or mark who left. Courts, reshuffle, who can edit and End day
  live in **Game options** on the Courts tab
- Standings for the day: record, win %, point diff, top performer, hot streak, biggest win
- Fun badges on the standings (Undefeated, Comeback Kid, Giant Slayer, Overtime Hero, ...)
- No saved player list: the organizer types who's playing for each game. Names stay with that game until it ends or
  clears at midnight, and nothing is kept for next time. Two players can't share a name in one game; the app asks
  for a last initial instead ("Mike B")
- Round alerts: "You're up on Court 2 with X vs. Y and Z" or "You're sitting this round", with a bell beside the settings button to turn them on and off.
  To switch them off for everyone, set `enabled: false` in `PUSH_CONFIG` (`config.js`): no bell and
  nothing sent. Phones that signed up stay signed up, so setting it back to `true` brings alerts back as they were
- Dark mode (Auto / Light / Dark, per phone). Auto follows the phone if it switches light/dark on its own, otherwise it goes dark from sunset to sunrise (worked out from the time zone, no location prompt)
- Text size (Small / Normal / Large, per phone) in settings. In `styles.css` every text size is its Normal size times `--ts`,
  so give new text a size the same way
- Games clear at midnight Arizona time
- Installable to the home screen (iPhone: Share > Add to Home Screen; Android: menu > Install app)

## Files

Plain static files, no build step. `scheduler.js` is the rotation logic, `app.js` the screens,
`planner.js` runs it in the background so the screen never freezes,
`smooth.js` screens sliding in, lists gliding to their new places and light melting into dark,
`motion.js` the button animations (tab and switch highlights that glide, on/off knobs that stretch),
`fonts/` Inter and Bricolage Grotesque (Open Font License), `store.js` the sync layer and anonymous sign-in, `push.js` the alerts on the phone, `config.js` the Firebase and push settings.
`vendor/firebase.js` is Firebase 13.5.1 (app, database, auth) bundled with esbuild.
`vendor/qrcode.js` is qrcode-generator 2.0.4 (MIT), which draws the Share QR code, bundled the same way.
`worker/push-worker.js` is the Cloudflare Worker that sends the alerts (not used by GitHub Pages).

## Live sync setup (Firebase, free tier)

1. Go to console.firebase.google.com and create a project (Analytics not needed).
2. Build > Realtime Database > Create database (pick the US location, start in locked mode).
3. In the database's Rules tab, paste the contents of `database.rules.json` and publish.
4. Project settings > General > Your apps > Web (</>) > register an app (no hosting).
5. Copy the `firebaseConfig` values into `config.js` (`FIREBASE_CONFIG = { ... }`).
   Make sure `databaseURL` is included.

Without a config the app runs on one device only, which is handy for trying it out.

Whenever `database.rules.json` changes (it did for multiple games, regulars, removing regulars, alerts, custom courts, score locking and 3 or 4 courts), paste it into
the Rules tab again and publish.

## Who can change what

No accounts and no codes. Each phone signs in to Firebase anonymously in the background and already
has a name picked (the name button at the top right, the same one used for alerts).

- **Organizer:** the phone that started the game. It can do everything, and it's the only one that can
  end or restart the game.
- **Letting players edit:** a new game starts with **Let everyone in this game edit** on. The organizer can turn it
  off in Game options on the Courts tab, and then tap **Can edit** next to the players who run
  things. Those players can enter and fix scores on any
  court and change the lineup (late arrivals, who left, courts, reshuffles) from their own phone.
- **Everyone else** (not let in, or not in the game) can watch but not change anything.

If a player's name is close to the phone's but it isn't clear which one it is (Tom and Tom P), the app asks "Are you Tom
or Tom P?" once in that game. The answer becomes the phone's name, for highlights, scores and alerts.

A phone is linked to a player when it opens the game with that player's name picked. **Two phones with
the same name:** the first phone to open the game as that player gets it; the second can only watch and
is told the name is taken. If that's the wrong phone (someone picked your name, or you switched
phones), the organizer taps **Reset phone** next to that player: the old phone is unlinked for the rest
of the game and the next phone that opens the game with that name gets it.

The database rules enforce this, not just the screens. Games started before an update keep working
until they clear at midnight.

"This phone" means this browser: Safari and the home screen app count as different phones, so start
and run a game from the home screen app.

Firebase needs **Anonymous** turned on under Authentication > Sign-in method (done), and the rules in
`database.rules.json` published whenever they change.

## Push alerts setup (Cloudflare Worker, free)

Alerts need three things: the key pair (already made), a Firebase service account (so the Worker can
read who's subscribed), and the Worker itself. Phones can turn alerts on before the Worker exists;
nothing is sent until step 4.

1. **Keys.** The VAPID public key is already in `config.js`. The private key is in the project file
   `dinkduck-private/vapid-keys.txt` (not in this repo; never commit it).
2. **Service account.** Firebase console > Project settings > Service accounts > Generate new private key.
   This downloads a JSON file. Keep it private.
3. **Worker.** At dash.cloudflare.com: Workers & Pages > Create > Create Worker, name it `dinkduck-push`,
   Deploy, then Edit code. Replace everything with the contents of `worker/push-worker.js` and Deploy.
   Then Settings > Variables and Secrets, add:
   - Secret `VAPID_PUBLIC_KEY` and secret `VAPID_PRIVATE_KEY` (from the key file)
   - Secret `FIREBASE_SERVICE_ACCOUNT` (paste the whole JSON file from step 2)
   - Text `FIREBASE_DB_URL` = `https://dinkduck-34cfa-default-rtdb.firebaseio.com`
   - Text `VAPID_SUBJECT` = `https://veritasvoid.github.io/dinkduck/`
   - Text `APP_ORIGIN` = `https://veritasvoid.github.io` (optional; only this site may call the Worker)
   Opening the Worker's URL should show `{"ok":true,"service":"dinkduck-push"}`.
4. **Connect.** Put the Worker URL in `config.js` > `PUSH_CONFIG.workerUrl`, bump the versions (below) and push.
5. **Phones.** iPhone (iOS 16.4+): Share > Add to Home Screen, open the app from the home screen,
   pick your name, tap the bell and allow notifications. Android: same from Chrome. "Send me a test alert", shown right after, checks it.

How it works: when someone saves a score or starts a game, the app pings the Worker with the game id.
The Worker reads that game, and alerts only players in it whose court or sit-out changed. Calling it
twice does nothing extra. The bell turns alerts off on that phone until it's tapped again.

### No sound on alerts

"Send me a test alert" goes out from the Worker about 10 seconds after the tap, so lock the phone
first. Phones often play an alert more quietly, or not at all, while you're looking at the app.
If a locked phone still shows the banner with no sound:
- **iPhone:** Settings > Notifications > Dink&Duck > turn on Sounds (and Lock Screen / Banners).
  Web apps on iPhone get their own entry there, and Sounds can be off even when everything else is on.
  iPhones don't vibrate for web app alerts apart from the system's own alert buzz, and the app can't
  pick a sound.
- **Android:** long-press the alert > Settings (or Settings > Apps > Dink&Duck or Chrome >
  Notifications) and set the category to "Alerting"/"Default", not "Silent". On Android 15+, also
  check Settings > Notifications > Notification cooldown, which softens repeat alerts from one app.

## Hosting (GitHub Pages)

Push these files to the root of a public repo, then Settings > Pages > Deploy from branch > `main` / root.

## Shipping an update
Bump the `?v=` number of every changed file wherever it's mentioned (index.html, app.js, planner.js, store.js, push.js, sw.js), and
always bump the cache name in sw.js. Phones keep saved copies of everything but the page itself, so a file changed without
a new number won't be picked up.

Phones that already have the app open pick the update up by themselves: coming back to the app checks for a new sw.js, saves
the new set in the background, then reloads to the same tab. It waits while someone is typing, has a sheet or setup screen
open, or has a save on its way (see "Updating itself" in app.js). It compares the `?v=` numbers in index.html, so a change to
index.html alone shows up the next time the app is opened from scratch.
