# Streama phone to phone

Plays a movie stored on one phone, in sync, on another phone somewhere else. No laptop or
movie server is involved. This is steps 1 to 3 of `../MOBILE_STREAMING_PLAN.md`, for Android
Chrome on both sides, plus chat and a video call. iPhone is not built yet.

## Watch something

1. Open the site in Chrome. The first time on a phone, enter your room code. Then tap
   **Choose a movie** and pick a downloaded file.
2. Tap **Send the link**. It works once and expires after five minutes.
3. Your partner opens it in Chrome and taps **Join**. You tap **Let them in**.
4. Either of you can play, pause and jump. The first start waits until your partner's phone has
   15 seconds ready and can really play. If one phone has to load later, both wait.

Keep both screens on the movie. Locking a phone or switching apps pauses it for both. If a page
reloads, the guest taps **Rejoin** and the host chooses the same file again. The guest keeps the part of
the movie that already arrived; leaving or ending the room deletes it.

**Files:** MP4 with H.264 video and AAC sound is the safe choice. Other files work if Chrome on
*both* phones can play them. The sending phone needs an upload speed above the movie's bitrate:
roughly 3 Mbps for a 2 GB, two-hour movie, or 6 Mbps for 4 GB.

**Chat:** the speech bubble opens it. It stays closed until then and never makes the movie smaller.
Messages go straight to the other phone. Each phone keeps them through a reload and deletes them
when the room ends.

**Video call:** the camera button calls your partner, who can join with video, voice only, or not at
all. On a computer it stands beside the movie, or floats over it with the button on the partner's box. On phones it
floats over the corner. Neither camera nor microphone starts until its owner taps. Hiding the call keeps the voice.
Earphones stop the movie's sound from echoing back.

**Lock:** the padlock hides the controls so a stray touch can't pause or skip the movie.

## Put it online

It is one Cloudflare Worker that serves the page and introduces the phones. Use a personal account.

- **From a phone:** push this folder to your personal GitHub repository. In the Cloudflare
  dashboard open Workers, create one from that repository, and set the root directory to
  `mobile-party` and the deploy command to `npx wrangler deploy`.
- **From a computer:** `npm install`, then `npx wrangler login` and `npx wrangler deploy`.

### Who can start rooms

Starting a room needs the code in the Worker's `ROOM_CODE` secret. Set it with
`npx wrangler secret put ROOM_CODE`, or in the Cloudflare dashboard under the Worker's settings.
Until it is set, nobody can start a room. Joining by invite link never needs a code.

After entering the owner's code, **Let someone else stream movies** makes a personal access link for
each person and lets you remove them later. Removing someone stops new rooms, not one already open.
Changing `ROOM_CODE` doesn't remove the people you added.

If the site doesn't open on a phone, turn off any VPN on it first.

### Relay (on since 25 December 2026)

Some mobile networks block direct connections between phones. A relay fixes that. Create a TURN key
in Cloudflare under Realtime, then add `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` as secrets on the
Worker. Relayed movies count against Cloudflare's 1,000 GB monthly free allowance, then cost $0.05
per GB. Without the secrets, nothing is relayed and nothing is billed.

## How it works

| File | Job |
|---|---|
| `signaling/worker.js` | Rooms, room code, access list, one-time invites, host approval, passing connection details |
| `client/peer.js` | Direct WebRTC link: one control channel, 12 parallel data lanes |
| `client/sender.js` | Host reads the requested pieces from the local file |
| `client/fetcher.js` | Guest decides what to ask for next and fills the buffer |
| `client/store.js` | Guest keeps pieces in private browser storage, deleted when leaving |
| `client/sw.js` | Service worker that hands those pieces to Chrome's normal video player |
| `client/sync.js` | One shared timeline, small speed changes to correct drift |
| `client/call.js` | Video and voice call on its own connection |
| `client/chat.js` | Messages, sent again if the link drops before they arrive |
| `client/style.css`, `player.css` | Look of the first screens, and of the player, chat and call. Font: Inter 5 (OFL) |
| `client/emoji.js`, `emoji.json` | Emoji picker. The list is from emojibase-data 18.0.0 (MIT), up to Emoji 15 |

- **The original file is streamed, not a screen recording.** The guest's player makes ordinary
  byte-range requests and the service worker answers them from the other phone. This replaced the
  plan's Media Source approach because both phones run Chrome: it needs no conversion of the file,
  and jumping works like it does with a local file. iPhone support would need a fresh check.
- **Twelve lanes** because each WebRTC connection slows down sharply when packets are lost. With 1%
  loss and about 115 ms round trip, one lane carried 0.7 Mbps and twelve carried 8.9 Mbps.
- **The movie comes before the call.** During a call the guest loads two minutes ahead instead of the
  whole file, which leaves room for the call. If the movie runs short, the host's picture shrinks.
- **The room service never sees** the movie, its name, the playback commands, chat or calls. The two phones do
  learn each other's network address.

## Tests

`npm test` runs the piece-fetching checks. `npm run test:e2e` runs full sessions, chat and calls in two real Chrome
browsers over a simulated mobile network, and `npm run test:long` runs a nine-minute one. They need
Chrome (`CHROME=/path/to/chrome`), ffmpeg, and a test movie:

```sh
mkdir -p test/media
ffmpeg -f lavfi -i "testsrc2=s=640x360:r=24:d=720,noise=alls=40:allf=t" -f lavfi -i "sine=440:d=720" \
  -c:v libx264 -preset ultrafast -b:v 3800k -minrate 3800k -maxrate 3800k -bufsize 4M -g 96 \
  -pix_fmt yuv420p -c:a aac -b:a 160k test/media/movie.mp4
```

These do not replace the two-phone acceptance runs in the plan.
