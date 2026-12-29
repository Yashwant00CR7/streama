# Streama • Share a movie from either phone

**Goal** — An Android phone or iPhone opens a local movie, invites one partner and starts watching together before the whole file transfers. Either platform must host or join, including same-platform pairs. Both people can control playback, chat and opt into voice or video.

**The work laptop stays off.** Use personal phones and personal accounts throughout setup, development, distribution, signaling, playback, debugging and testing. Use personal or hosted build runners (macOS for signed iOS builds), personal cloud accounts and phone-accessible test builds. Once distributed, users need only their phones and internet access. No Streama server, home computer, VPN, public tunnel or desktop launcher is required. Personal home hosting is an optional separate project and cannot satisfy this release gate.

## Architecture and decisions

- **Start with direct file streaming.** Use a WebRTC data channel to send the original compressed bytes on demand. Both phones decode locally. This avoids screen sharing, microphone capture of movie audio and continuous video re-encoding. Start with downloaded, unprotected MP4 containing H.264 video and AAC audio. Check file access, codec, duration and real seekability before inviting. Reject unsupported or cloud-only files with actionable guidance.
- **Prove the browser path first.** Serve a standalone HTTPS client from personal static hosting. Test Android Chrome and iPhone Safari as both sender and receiver. Host uses the file picker and local playback. Guest uses [Media Source Extensions](https://developer.mozilla.org/en-US/docs/Web/API/Media_Source_Extensions_API) or Managed Media Source where available. Probe actual MIME support and append, play and seek on device. Start with fragmented MP4, then test remuxing ordinary MP4 into timestamped fragments without re-encoding. Arbitrary file slices cannot simply be appended. Do not depend on [captureStream](https://developer.mozilla.org/en-US/docs/Web/API/HTMLMediaElement/captureStream), which has limited browser support.
- **Native path if any role fails.** Keep the wire protocol interoperable. Implement file access with the system document picker and random reads. Map guest player requests to peer byte ranges through [AVAssetResourceLoader](https://developer.apple.com/documentation/avfoundation/avassetresourceloader) on iOS and [Media3 DataSource](https://developer.android.com/reference/androidx/media3/datasource/DataSource) on Android. Prototype metadata reads at the end of MP4 files, cancellation and backward seeks early. Validate native WebRTC integration and audio routing. Budget personal signing and distribution separately. A hybrid or native client must pass the same four pairings.
- **Degraded mode only.** With explicit consent and sufficient storage, transfer a complete copy first or let both pick matching local copies, then synchronize. Explain retention and deletion. This cannot count as successful streaming. Foreground playback is the baseline. On suspension, pause together and offer rejoin.

## Build sequence and estimates

One developer, personal infrastructure, physical devices available. Estimates are engineering time, excluding account approval and store review. All paths below are proposed unless marked existing.

1. **Feasibility • 3–5 days.** In `mobile-party/client/`, test local reads, remote playback and sound over a minimal peer connection on two separate networks. Measure startup, memory, battery and heat for 30 minutes per direction. Require playback before full transfer and working random seek. Record browser and OS versions. Choose the native path immediately for unsupported roles.
2. **Private rooms • 2–3 days.** Build `mobile-party/signaling/` independently of Grails. A personal HTTPS/WSS endpoint (for example a Worker with one [Durable Object](https://developers.cloudflare.com/durable-objects/platform/pricing/) per room) exchanges offers, answers and ICE candidates. Issue random single-use invite links with five-minute expiry, keep the token in the URL fragment and redeem on an explicit Join tap. Require host approval, atomically admit one guest, and bind reconnect credentials to each role. Allow a full movie with renewable sessions, a short disconnect grace period and immediate revocation on End. Rate-limit attempts. Keep tokens, SDP, filenames, chat and media out of logs. No movie storage on the signaling service.
3. **Streaming and sync • 4–7 days.** Define versioned messages in `mobile-party/protocol/`. Use ICE with STUN to prefer direct connectivity and optional TURN for blocked paths. Send indexed, numbered chunks on a reliable channel with bounded queues, backpressure and a rolling buffer. Prioritize metadata and the next playable segment. Cancel stale requests on seek. Keep control messages on a separate channel and throttle bulk transfers so controls remain responsive.
   
   Both users can request play, pause or seek. Host serializes requests, increments a revision and sends position, state and a future start time after both report ready. Require a local playback tap on each phone. Estimate clock offset with round trips, compare playheads every two seconds, gently adjust speed for small errors and seek for errors above one second. Pause both on starvation. On reconnect, discard old revisions, restore a fresh snapshot and refill before resuming.
4. **Chat and calls • 3–5 days.** Send ephemeral text over a reliable peer channel. Add optional WebRTC microphone and camera tracks with separate consent, mute, camera toggle and hang-up. Keep movie audio local. Test headphones, speaker echo, Bluetooth, audio focus and incoming phone calls. Reduce camera bitrate or disable video first under congestion. Permission denial or hanging up must leave playback and chat working.
5. **Physical validation • 3–5 days.** Run the matrix below, record failures and repeat affected rows after fixes.

**Planning range** — About 1–2 weeks for a narrow streaming demo if browsers cooperate, 3–5 weeks for the tested browser prototype including calls. Allow an additional 4–8 weeks for both native clients if required, revising after the spike. A demo on one pairing is insufficient for release.

## Existing Streama touchpoints

Use existing code as a behavioral reference only. Under `grails-app/assets/javascripts/streama/`, review `services/watch-party-service.js` for heartbeat, buffering, chat and camera/mic negotiation, and `directives/watch-party-overlay-directive.js` for controls. Current WebRTC tracks carry calls. Movie delivery depends on `FileController.groovy`, and `services/socket-service.js` uses SockJS/STOMP with `WebsocketController.groovy`. Replace these dependencies in the standalone client. Translate guest-claim and expiry cases from `src/test/groovy/streama/WatchPartySessionServiceSpec.groovy` into independent room tests. No existing server process or credentials are needed.

## Free-first network budget

At 4 Mbps including audio, one two-hour transfer is **3.6 GB** before overhead. The host reads locally and uploads once. The guest downloads once. Target at least 6 Mbps sustained host upload for movie-only testing and measure peaks, seeks and call traffic separately. Direct peers use no TURN bandwidth but consume mobile data and can see each other’s network addresses. Only invite trusted partners.

Start with free static hosting and signaling quotas. Keep heartbeats peer-to-peer and monitor signaling requests and duration. [Cloudflare TURN](https://developers.cloudflare.com/realtime/turn/faq/) lists a shared 1,000 GB free allowance across TURN and SFU, then $0.05 per GB of billable egress. One 3.6 GB billed leg would cost about $0.18 beyond that allowance. Measure both directions, relay topology and calls. Verify current quotas and billing before enabling. Issue short-lived credentials server-side with renewal for long sessions. Track selected ICE pairs and relay bytes, reserve headroom and stop issuing relay access near budget. Alerts alone do not cap spending. Default to direct-only if zero spend cannot be assured. Explain connection failure and offer another network or matching local copies.

## Acceptance matrix

Use two physical iPhones and two physical Android phones across current and older supported OS versions. Record models, OS, browser/build, selected ICE path and data usage on personal devices. Keep the work laptop powered off for every run.

| Host | Guest | Separate networks for each full two-hour direct run |
|---|---|---|
| Android A | iPhone A | Home Wi-Fi → cellular |
| iPhone A | Android A | Cellular → unrelated Wi-Fi |
| Android A | Android B | Different cellular carriers |
| iPhone A | iPhone B | Two unrelated Wi-Fi networks |

- Start each row cold from an invite with a 4 Mbps movie stored only on the host. Verify a non-relay ICE pair, playback within 15 seconds of both being ready on adequate links, audible dialogue, bounded memory and no recurring stalls or thermal shutdown. Record startup bytes to prove progressive playback.
- In every row, exercise simultaneous controls, forward and backward seeks, buffering, chat, voice and video. Require drift ≤1 second within five seconds after both players are ready and during steady playback. Measure at least every ten minutes. Check battery, temperature and bytes at start and finish.
- Repeat cross-platform in both directions with forced TURN for two hours to verify renewal and costs within the approved free budget. Separately test relay disabled, exhausted quota, Wi-Fi/cellular handoff, lock, backgrounding, incoming calls and signaling restart. Require synchronized recovery or an explicit rejoin prompt. A relayed run cannot substitute for a direct run.
- Reject expired, replayed, revoked and third-party joins. Confirm ending the room closes channels, stops camera/mic, clears temporary buffers and prevents reconnect. Report unsupported roles as blockers.
