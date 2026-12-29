# HANDOFF.md — streama

## Goal and Current Direction
Local-first 2-person "Lovers Watch Party" streaming server built on [streamaserver/streama](https://github.com/streamaserver/streama) (`v1.11.3`, Grails 3.2.6 / Spring Boot 1.4.4 / AngularJS), running locally against Homebrew MySQL (`streama` database) with a personal GitHub fork at `Yashwant00CR7/streama` (`feat/lovers-watch-party` branch).

## Status Now
- **GitHub Fork & Branch:**
  - `origin` → `git@github-personal:streamaserver/streama.git` (read-only upstream)
  - `fork` → `git@github-personal:Yashwant00CR7/streama.git`
  - Active branch: `feat/lovers-watch-party` (local identity `Yashwant00CR7` / `10a19yashwant@gmail.com`).
- **Implemented Features (`feat/lovers-watch-party`):**
  1. **Local-First Settings (No TMDb Required):** `DefaultDataService.groovy` sets `TheMovieDB API key` `required: false` and updates existing DB rows on startup, so Settings saves cleanly for local media hosting.
  2. **Watch Party Signaling & Chat Backend:** `WebsocketController.watchPartySignal` (`/websocket/watchPartySignal.json`) + `apiService.websocket.sendSignal` + `socketService` STOMP broadcast on `/topic/playerSession/{id}`.
  3. **Lag-Resilient 2-Partner Sync Engine (`watchPartyService`):**
     - 2s `sync_heartbeat` with one-way transit compensation.
     - Deadband `< 350ms` (no jitter), soft `playbackRate` nudging (`0.96x`/`1.04x`) for `350ms–2.5s` drift (no seek stutter), and hard seek only for `> 2.5s`.
     - Coordinated **Lag-wait** (`buffer_wait` / `buffer_ready` on `waiting`/`playing` events with 12s safety timeout) so one partner's buffering auto-pauses the other.
  4. **WebRTC Video Call + Live Chat Overlay (`watchPartyOverlay`):**
     - Low-bandwidth constrained WebRTC (`480x360 @ 20fps`, ~350 kbps video / 48 kbps audio cap, echo cancellation) so the video call never starves the movie stream.
     - Floating PiP call dock (mute, camera toggle, hangup, minimize) + collapsible dark-glass chat drawer with quick reactions, unread badge, invite link copy, sync pill, and lag-wait toggle.
- **Verified in Chrome (`http://localhost:8080/#!/player/1?sessionId=lovers-party`):**
  - Added sample local video `Big Buck Bunny` (`/Users/ykanagaraj/Movies/BigBuckBunny.mp4`) via **Manage Content → Other Videos**.
  - Verified two-tab live sync (`In Sync` drift indicator), presence detection, and real-time chat + emoji reactions over STOMP WebSocket.
- **Runtime Environment:**
  - `temurin-8.jdk` (`x86_64` `1.8.0_514` via Rosetta 2) at `~/Library/Java/JavaVirtualMachines/temurin-8.jdk/Contents/Home`.
  - Homebrew `mysql` (`26.10.0.1_1`) running via `brew services` (`streama` DB).
  - Streama dev server running on `http://localhost:8080` (`./gradlew bootRun`).

## Decisions That Still Hold
- **Use `x86_64` Temurin JDK 8 (via Rosetta 2):** Required by Gradle 3.1 and `sass-asset-pipeline`'s `x86_64`-only `libjsass.dylib`.
- **Use Homebrew `mysql` (`26.10.0.1_1`):** `mysql@8.0` and `mysql@8.4` bottles link against `protobuf 36`, while Homebrew has `protobuf 37`.
- **Use AngularJS `$scope.ui` object for `ng-if` child-scope bindings:** Prevents `ng-if` from shadowing `chatInput` and `copiedInvite`.

## Change Log
- **2026-12-13:** Built `feat/lovers-watch-party` (local-first TMDb optional, `watchPartySignal` endpoint, lag-resilient `watchPartyService` sync + WebRTC call + chat overlay), verified 2-tab live chat & sync in Chrome with `BigBuckBunny.mp4`.
- **2026-12-13:** Forked to `Yashwant00CR7/streama`, installed Homebrew `mysql`, created `streama` DB, configured Chrome UI Settings.
- **2026-12-12:** Initial clone, JDK 8 setup, Gradle build, H2 verification.

## Key Files & Paths
- [WebsocketController.groovy](file:///Users/ykanagaraj/Downloads/Personal%20Projects/streama/grails-app/controllers/streama/WebsocketController.groovy) — `watchPartySignal` & `triggerPlayerAction` endpoints.
- [DefaultDataService.groovy](file:///Users/ykanagaraj/Downloads/Personal%20Projects/streama/grails-app/services/streama/DefaultDataService.groovy) — Makes `TheMovieDB API key` optional.
- [watch-party-service.js](file:///Users/ykanagaraj/Downloads/Personal%20Projects/streama/grails-app/assets/javascripts/streama/services/watch-party-service.js) — Drift-smoothing sync engine, lag-wait, chat, and WebRTC peer manager.
- [watch-party-overlay-directive.js](file:///Users/ykanagaraj/Downloads/Personal%20Projects/streama/grails-app/assets/javascripts/streama/directives/watch-party-overlay-directive.js) & [watch-party-overlay.tpl.htm](file:///Users/ykanagaraj/Downloads/Personal%20Projects/streama/grails-app/assets/javascripts/streama/templates/watch-party-overlay.tpl.htm) — PiP video call dock & live chat UI.
- [_watch-party.scss](file:///Users/ykanagaraj/Downloads/Personal%20Projects/streama/grails-app/assets/stylesheets/_watch-party.scss) — Watch Party glassmorphism styling.

## Next Steps
1. Review/commit changes on `feat/lovers-watch-party` and push to `fork` (`git push -u fork feat/lovers-watch-party`).
2. Add your local movies to `/Users/ykanagaraj/Movies` and add them under **Manage Content → Other Videos**, then click the Wi-Fi icon in the player (or share `?sessionId=...`) to watch together.
3. Note for remote internet (beyond `localhost`): WebRTC camera/mic requires HTTPS in browsers, and restrictive NATs may benefit from adding a TURN server to `ICE_SERVERS` in `watch-party-service.js`.
