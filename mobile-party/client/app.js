import { checkCode, createRoom, managePeople, Room } from './room.js';
import { Peer } from './peer.js';
import { CHUNK, Sender } from './sender.js';
import { Fetcher } from './fetcher.js';
import { clearDisk, openStore } from './store.js';
import { Sync } from './sync.js';
import { Call } from './call.js';
import { CHAT, Chat } from './chat.js';
import { Emoji } from './emoji.js';

const $ = (id) => document.getElementById(id);
const video = $('video');
const SESSION = 'streama.session';
const CODE = 'streama.code';
const OWNER = 'streama.owner'; // only decides what to show; the server checks every request
const CALL_AHEAD = 120; // seconds to load ahead during a call, leaving the rest of the link to the call
const FIRST_CUSHION = 15; // seconds of movie on the guest's phone before the first start

const app = {
  role: null, room: null, peer: null, sync: null, sender: null, fetcher: null,
  file: null, movie: null, session: null, partnerOnline: false, everUp: false, failures: 0,
  target: 6, partner: null, problem: null, blocked: false, side: true,
};
globalThis.streama = app;

// ---------- small helpers ----------

function show(id) {
  for (const s of ['home', 'people', 'invite', 'join', 'player']) $(s).hidden = s !== id;
}

// The first screen. Starting a new room needs the owner's code, which this phone remembers.
function home(text = '', bad = false) {
  const reopen = saved()?.role === 'host';
  const locked = !reopen && !localStorage.getItem(CODE);
  $('lock').hidden = !locked;
  $('pick').hidden = locked;
  $('file').disabled = locked;
  $('forget').hidden = !reopen;
  $('people-open').hidden = locked || !localStorage.getItem(OWNER);
  $('pick-label').textContent = reopen ? 'Choose the movie again' : 'Choose a movie';
  note('home-note', text, bad);
  show('home');
}

function note(id, text, bad = false) {
  $(id).textContent = text;
  $(id).classList.toggle('bad', bad);
}

function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor(s / 60) % 60).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
}

const once = (target, type, ms) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('timeout')), ms);
  target.addEventListener(type, () => { clearTimeout(timer); resolve(); }, { once: true });
  target.addEventListener('error', () => { clearTimeout(timer); reject(new Error('media')); }, { once: true });
});

const saved = () => {
  try {
    const old = JSON.parse(localStorage.getItem(SESSION));
    return /^[0-9a-f]{32}$/.test(old?.id) ? old : null; // rooms from the first version can't be reopened
  } catch { return null; }
};
function save(patch) {
  app.session = { ...app.session, ...patch };
  localStorage.setItem(SESSION, JSON.stringify(app.session));
}
function wipe() {
  localStorage.removeItem(CHAT);
  if (!app.fetcher) clearDisk(); // otherwise closing the fetcher does it
}
function forget() {
  app.session = null;
  localStorage.removeItem(SESSION);
}

async function keepAwake() {
  if (app.lock || document.hidden || $('player').hidden) return;
  try {
    app.lock = await navigator.wakeLock.request('screen');
    app.lock.addEventListener('release', () => { app.lock = null; });
  } catch { /* battery saver can refuse */ }
}

// ---------- host: choose and check the movie ----------

async function identify(file) {
  const head = await file.slice(0, CHUNK).arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', head));
  return `${file.size.toString(36)}-${[...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// Plays a moment silently and jumps near the end, so problems show up before anyone is invited.
async function check(file) {
  if (!file.size) throw new Error('This file is empty. If it’s in cloud storage, download it to this phone first.');
  if (app.url) URL.revokeObjectURL(app.url);
  app.url = URL.createObjectURL(file);
  video.muted = true;
  video.src = app.url;
  try {
    await once(video, 'loadedmetadata', 20000);
    if (!Number.isFinite(video.duration) || !video.videoWidth) throw new Error('media');
    await video.play();
    await new Promise((resolve) => setTimeout(resolve, 700));
    video.pause();
    const silent = video.webkitAudioDecodedByteCount === 0;
    video.currentTime = video.duration * 0.9;
    await once(video, 'seeked', 20000);
    video.currentTime = 0;
    await once(video, 'seeked', 20000);
    return { silent };
  } catch (err) {
    console.warn('movie check failed', err, video.error?.message);
    throw new Error('This phone’s browser can’t play that file. An MP4 with H.264 video and AAC sound works on every Android phone.');
  } finally {
    video.muted = false;
  }
}

$('file').addEventListener('change', async ({ target }) => {
  const file = target.files[0];
  target.value = '';
  if (!file || app.busy) return;
  app.busy = true;
  note('home-note', 'Checking the movie…');
  try {
    const { silent } = await check(file);
    const id = await identify(file);
    app.file = file;
    app.movie = {
      id, size: file.size, type: file.type || 'video/mp4', duration: video.duration,
      name: file.name.replace(/\.[^.]+$/, ''), boot: crypto.randomUUID(), silent,
    };
    app.role = 'host';
    const old = saved();
    if (old?.role === 'host') {
      app.session = old;
      openRoom(old.id, { token: old.token });
      startHost(old.movie === id ? old.pos : 0);
      save({ movie: id });
      if (old.joined) enterPlayer();
      else { showInvite(); app.wantInvite = true; }
    } else {
      const room = await createRoom(localStorage.getItem(CODE));
      save({ role: 'host', id: room.id, token: room.host, movie: id, pos: 0 });
      openRoom(room.id, { token: room.host });
      startHost(0);
      setInvite(room);
      showInvite();
    }
    note('home-note', '');
  } catch (err) {
    if (err.status === 401) forgetCode(); // it was changed or taken back
    home(err.message, true);
  } finally {
    app.busy = false;
  }
});

async function useCode(code) {
  const { owner } = await checkCode(code);
  localStorage.setItem(CODE, code);
  if (owner) localStorage.setItem(OWNER, '1');
  else localStorage.removeItem(OWNER);
}

function forgetCode() {
  localStorage.removeItem(CODE);
  localStorage.removeItem(OWNER);
}

$('lock').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('unlock').disabled = true;
  try {
    await useCode($('code').value.trim());
    $('code').value = '';
    home();
  } catch (err) {
    note('home-note', err.message, true);
  } finally {
    $('unlock').disabled = false;
  }
});

// ---------- owner: let others stream ----------

async function people(change) {
  note('people-note', change ? 'Saving…' : 'Loading…');
  try {
    const result = await managePeople(localStorage.getItem(CODE), change);
    $('people-list').replaceChildren(...result.people.map(({ id, name }) => {
      const row = document.createElement('li');
      const label = document.createElement('span');
      const remove = document.createElement('button');
      label.textContent = name;
      remove.textContent = 'Remove';
      remove.className = 'button small';
      remove.setAttribute('aria-label', `Remove ${name}`);
      remove.onclick = () => { if (confirm(`Stop ${name} from starting new rooms?`)) people({ remove: id }); };
      row.append(label, remove);
      return row;
    }));
    note('people-note', '');
    return result;
  } catch (err) {
    if (err.status === 401) { forgetCode(); home(err.message, true); }
    note('people-note', err.message, true);
    return null;
  }
}

function openPeople() {
  $('people-share').hidden = true;
  $('people-add').hidden = false;
  show('people');
  people();
}
$('people-open').addEventListener('click', openPeople);
$('people-back').addEventListener('click', () => home());
$('people-add').addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = $('person').value.trim();
  if (!name) return;
  const result = await people({ add: name });
  if (!result) return;
  if (!result.link) return note('people-note', 'The list is full. Remove someone first.', true);
  $('person').value = '';
  app.accessLink = `${location.origin}/#access=${result.link}`;
  $('people-share').textContent = `Send ${name} the link`;
  $('people-share').hidden = false;
  $('people-add').hidden = true;
  note('people-note', `Send this only to ${name}. It’s shown once, so send it before leaving this page.`);
});
$('people-share').addEventListener('click', () => {
  const label = $('people-share').textContent;
  shareLink($('people-share'), 'Stream your movies with Streama', app.accessLink, label);
});

function startHost(pos) {
  app.sender = new Sender(app.peer, () => {
    app.problem = 'This phone can no longer read the movie file. Reload the page and choose it again.';
    app.peer.send({ t: 'problem', text: 'Your partner’s phone can’t read the movie file any more. They need to choose it again.' });
    render();
  });
  app.sender.file = app.file;
  startSync();
  app.sync.duration = app.movie.duration;
  app.sync.state.pos = pos;
}

// ---------- host: invite ----------

function setInvite({ invite }) {
  // Count down from now: the two clocks may disagree.
  app.link = `${location.origin}/#join=${app.session.id}${invite}`;
  app.linkEnds = Date.now() + 5 * 60 * 1000;
  $('share').hidden = false;
  $('fresh').hidden = true;
  clearInterval(app.countdown);
  const tick = () => {
    const left = app.linkEnds - Date.now();
    if (left > 0) return note('invite-note', `The link works once and expires in ${clock(left / 1000)}. Keep this page open.`);
    clearInterval(app.countdown);
    $('share').hidden = true;
    $('fresh').hidden = false;
    note('invite-note', 'The link expired.');
  };
  app.countdown = setInterval(tick, 1000);
  tick();
}

function showInvite() {
  const { name, duration, silent } = app.movie;
  $('invite-movie').textContent = `${name}, ${clock(duration)}${silent ? '. No sound was found that this browser can play.' : ''}`;
  show('invite');
}

async function shareLink(button, title, url, label) {
  try {
    if (navigator.share) return await navigator.share({ title, url });
  } catch (err) {
    if (err.name === 'AbortError') return;
  }
  try {
    await navigator.clipboard.writeText(url);
    button.textContent = 'Link copied';
    setTimeout(() => { button.textContent = label; }, 2000);
  } catch {
    prompt('Copy this link', url);
  }
}
$('share').addEventListener('click', () => shareLink($('share'), 'Watch a movie with me', app.link, 'Send the link'));

function newLink() {
  if (!app.room?.send({ t: 'invite' })) return note('invite-note', 'No internet right now. Try again in a moment.', true);
  save({ joined: false });
  app.peer.teardown();
  // The next person must not get the last one's call or messages.
  app.call.reset();
  app.chat.clear();
  openChat(false);
  app.sync.linkDown();
}
$('fresh').addEventListener('click', newLink);
$('cancel').addEventListener('click', () => end());
$('forget').addEventListener('click', () => {
  const old = saved();
  forget();
  home();
  if (!old) return;
  const room = new Room(old.id, { token: old.token });
  room.addEventListener('welcome', () => { room.send({ t: 'end' }); });
  setTimeout(() => room.shut(), 8000);
});

$('admit').addEventListener('click', () => {
  $('knock').close();
  app.room.send({ t: 'answer', ok: true });
  save({ joined: true });
  clearInterval(app.countdown);
  enterPlayer();
});
$('deny').addEventListener('click', () => {
  $('knock').close();
  app.room.send({ t: 'answer', ok: false });
  app.room.send({ t: 'invite' });
});
$('knock').addEventListener('cancel', (event) => event.preventDefault());

// ---------- guest: join ----------

$('join-go').addEventListener('click', async () => {
  $('join-go').disabled = true;
  note('join-note', 'Connecting…');
  try {
    await startServiceWorker();
  } catch (err) {
    console.warn(err);
    $('join-go').disabled = false;
    return note('join-note', 'This browser can’t play a streamed movie. Open the link in Chrome, not in a private tab.', true);
  }
  app.role = 'guest';
  const old = app.session;
  openRoom(app.join.id, old ? { token: old.token } : { invite: app.join.invite });
  if (old) enterPlayer();
});

async function startServiceWorker() {
  if (!navigator.serviceWorker) throw new Error('no service worker');
  await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await once(navigator.serviceWorker, 'controllerchange', 8000);
  navigator.serviceWorker.onmessage = onMovieRead;
  // An idle worker is shut down after about 30 seconds; pings keep it up during long pauses.
  app.swPing = setInterval(() => navigator.serviceWorker.controller?.postMessage('ping'), 15000);
}

async function onMovieRead({ data, ports }) {
  if (data?.t !== 'read') return;
  const [port] = ports;
  try {
    if (!app.fetcher || data.movie !== app.movie.id) throw new Error('No movie');
    const part = await app.fetcher.read(data.start, data.end);
    port.postMessage({ ...part, size: app.movie.size, type: app.movie.type }, [part.bytes.buffer]);
  } catch (err) {
    port.postMessage({ error: String(err.message) });
  }
}

async function openMovie(movie) {
  const same = app.movie?.id === movie.id;
  const rebooted = app.movie?.boot !== movie.boot;
  app.movie = movie;
  app.problem = null;
  if (!app.sync) startSync();
  app.sync.duration = movie.duration;
  if (rebooted) Object.assign(app.sync, { state: null, epoch: -1 });
  app.sync.linkUp();
  if (same && app.fetcher) return app.fetcher.linkUp();
  if (same && app.opening) return;
  app.opening = true;
  await app.fetcher?.close();
  app.fetcher = null;
  const store = await openStore(movie.id, movie.size);
  app.opening = false;
  if (!app.peer) return store.close();
  app.fetcher = new Fetcher(movie.size, store, (msg) => app.peer?.send(msg));
  app.reloads = 0;
  app.loaded = false;
  if (app.peer.up) app.fetcher.linkUp();
  loadMovie();
}

function loadMovie() {
  app.reloads++;
  video.src = `/movie/${app.movie.id}/${app.reloads}`;
  video.load();
}

video.addEventListener('loadedmetadata', () => {
  if (app.role !== 'guest' || !app.fetcher) return;
  app.loaded = true;
  app.sync.epoch = -1; // a fresh player starts at zero, so place it again
  app.sync.tick();
});

video.addEventListener('error', () => {
  if (app.role !== 'guest' || !app.fetcher) return;
  console.warn('player error', video.error?.code, video.error?.message);
  if (!app.loaded && app.peer?.up && app.reloads >= 3) {
    app.problem = 'This phone can’t play that movie’s format.';
    app.peer.send({ t: 'problem', text: 'Your partner’s phone can’t play this movie’s format. An MP4 with H.264 video and AAC sound works on every Android phone.' });
    return render();
  }
  // A long outage makes the player give up. Load it again once the link is back.
  clearTimeout(app.reload);
  app.reload = setTimeout(function again() {
    if (!app.fetcher) return;
    if (app.peer?.up) loadMovie();
    else app.reload = setTimeout(again, 500);
  }, 1000);
});

function secondsAhead() {
  const { fetcher, movie } = app;
  if (!fetcher || !movie) return 0;
  let inPlayer = 0;
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= video.currentTime + 0.2 && video.buffered.end(i) > video.currentTime) {
      inPlayer = video.buffered.end(i) - video.currentTime;
    }
  }
  const bytes = fetcher.bytesAhead();
  if (fetcher.complete || fetcher.lastRead + bytes >= movie.size) return movie.duration - video.currentTime;
  return Math.min(movie.duration - video.currentTime, inPlayer + (bytes * movie.duration) / movie.size);
}

function enoughBuffered() {
  if (app.role === 'host') return true;
  const { movie, fetcher } = app;
  const left = movie.duration - video.currentTime;
  // The first start waits for a deep cushion. After that, a link with plenty to spare
  // needs little, so jumps stay quick.
  const fast = app.started && !app.stalls && fetcher?.rate > (1.7 * movie.size) / movie.duration;
  app.need = Math.min(fast ? 2.5 : app.started ? app.target : Math.max(FIRST_CUSHION, app.target), left - 0.5);
  return secondsAhead() >= app.need;
}

// ---------- shared: room, link, player ----------

function openRoom(id, credential) {
  const room = (app.room = new Room(id, credential));
  const peer = (app.peer = new Peer(app.role, (d) => room.send({ t: 'signal', d })));
  startTogether(peer, id);
  const on = (type, fn) => room.addEventListener(type, ({ detail }) => { if (app.room === room) fn(detail); });

  const connect = () => {
    if (peer.up || !app.partnerOnline) return;
    if (app.role === 'host') { if (!peer.lanes.length) peer.start(); }
    else room.send({ t: 'signal', d: { want: peer.gen } });
  };

  on('welcome', ({ peer: online, ice }) => {
    peer.ice = ice;
    app.partnerOnline = online;
    if (app.wantInvite) { app.wantInvite = false; room.send({ t: 'invite' }); }
    connect();
    render();
  });
  on('peer', ({ online }) => {
    app.partnerOnline = online;
    // The other page may be new, in which case the old link is dead but not yet noticed.
    connect();
    render();
  });
  on('signal', ({ d }) => peer.onSignal(d));
  on('invite', (msg) => { setInvite(msg); showInvite(); });
  on('knock', () => { if (!$('knock').open) $('knock').showModal(); });
  on('knock-gone', () => $('knock').close());
  on('waiting', () => note('join-note', 'Waiting for your partner to let you in…'));
  on('admitted', ({ token }) => {
    save({ role: 'guest', id, token });
    history.replaceState(null, '', '/');
    enterPlayer();
  });
  on('fatal', onFatal);

  const onPeer = (type, fn) => peer.addEventListener(type, ({ detail }) => { if (app.peer === peer) fn(detail); });
  onPeer('up', () => {
    app.everUp = true;
    app.failures = 0;
    // The final route is only known a moment after the first bytes flow.
    setTimeout(async () => { app.path = await peer.path().catch(() => null); render(); }, 3000);
    if (app.role === 'host') {
      peer.send({ t: 'movie', ...app.movie });
      app.sync.linkUp();
    }
    app.call.linkUp();
    app.chat.linkUp();
    render();
  });
  onPeer('down', () => {
    app.failures++;
    app.path = null;
    app.fetcher?.linkDown();
    app.sync?.linkDown();
    setTimeout(connect, 400);
    render();
  });
  onPeer('ctl', onMessage);
  onPeer('data', (buffer) => app.fetcher?.packet(buffer));
}

function onMessage(msg) {
  if (msg.t === 'movie' && app.role === 'guest') openMovie(msg);
  else if (msg.t === 'get' && app.role === 'host') app.sender.get(msg);
  else if (msg.t === 'dropped') app.fetcher?.dropped(msg.list);
  else if (msg.t === 'status') { app.partner = msg; render(); }
  else if (msg.t === 'problem') { app.problem = String(msg.text).slice(0, 300); render(); }
  else if (msg.t === 'bye') { app.partnerLeft = true; app.call.reset(); app.peer.drop(); render(); }
  else if (msg.t === 'call' || msg.t === 'rtc') app.call.message(msg);
  else if (msg.t === 'chat' || msg.t === 'got' || msg.t === 'typing') app.chat.message(msg);
  else app.sync?.message(msg);
}

function onFatal(reason) {
  const text = {
    ended: 'The room has ended.',
    replaced: 'This room is open in another tab.',
    denied: 'This link has already been used. Ask your partner for a new one.',
    expired: 'This link has expired. Ask your partner for a new one.',
    busy: 'Someone else is already waiting on this link. Ask your partner for a new one.',
    declined: 'Your partner didn’t let you in. Ask them for a new link.',
  }[reason];
  if (reason !== 'replaced') forget();
  cleanUp();
  home(text, true);
}

function startSync() {
  app.sync = new Sync(app.role, video, (msg) => app.peer?.send(msg), enoughBuffered);
  let wasRunning = false;
  app.sync.addEventListener('change', () => {
    const s = app.sync.state;
    // Our own phone ran dry: ask for a deeper cushion before starting again.
    if (app.role === 'guest' && wasRunning && s && !s.run && s.want && app.sync.linked && app.sync.localReady === false) {
      app.target = Math.min(120, app.target * 2);
      app.stalls = (app.stalls ?? 0) + 1;
    }
    wasRunning = !!s?.run;
    if (s?.run) app.started = true;
    if (app.role === 'host' && app.session) save({ pos: app.sync.position() });
    render();
  });
  app.sync.addEventListener('blocked', () => { app.blocked = true; render(); });
  app.sync.addEventListener('unblocked', () => { if (app.blocked) { app.blocked = false; render(); } });
  app.saver = setInterval(() => {
    if (app.role === 'host' && app.session && app.sync.state.run) save({ pos: app.sync.position() });
    if (app.role === 'guest' && app.peer.up) {
      if (app.fetcher) {
        const seconds = Math.max(CALL_AHEAD, 1.5 * (app.need || 0));
        const limit = app.call.connected ? Math.ceil((seconds * app.movie.size) / app.movie.duration / CHUNK) : Infinity;
        if (limit !== app.fetcher.limit) { app.fetcher.limit = limit; app.fetcher.fill(); }
        app.fetcher.sweep();
      }
      app.peer.send({ t: 'status', blocked: app.blocked, ahead: secondsAhead(), need: app.need, rate: app.fetcher?.rate ?? 0 });
    }
    if (app.role === 'host' && app.partner) {
      if (app.partner.ahead < 8) app.call.tight(true);
      else if (app.partner.ahead > 25) app.call.tight(false);
    }
    render();
  }, 1000);
}

function enterPlayer() {
  show('player');
  $('leave').setAttribute('aria-label', app.role === 'host' ? 'End the movie' : 'Leave the movie');
  if (keyboard) keyboard.overlaysContent = true;
  keepAwake();
  wake();
  render();
}

function cleanUp() {
  for (const t of ['countdown', 'saver', 'swPing']) clearInterval(app[t]);
  clearTimeout(app.reload);
  app.room?.shut();
  app.call?.reset();
  $('messages').replaceChildren();
  app.chat?.theyType(false);
  openChat(false);
  if (keyboard) keyboard.overlaysContent = false; // the other screens need their text boxes in view
  $('toast').hidden = true;
  app.sync?.close();
  app.peer?.close();
  // Another tab of this room may have taken over; then it goes on with what is stored.
  app.fetcher?.close(!!app.session);
  if (!app.session) wipe();
  video.removeAttribute('src');
  video.load();
  if (app.url) URL.revokeObjectURL(app.url);
  app.lock?.release();
  if ($('knock').open) $('knock').close();
  if (document.fullscreenElement) document.exitFullscreen();
  $('stage').classList.remove('locked', 'side');
  Object.assign(app, {
    role: null, room: null, peer: null, sync: null, sender: null, fetcher: null, file: null, movie: null, url: null,
    partnerOnline: false, everUp: false, failures: 0, target: 6, stalls: 0, partner: null, problem: null,
    blocked: false, started: false, need: 0, partnerLeft: false, path: null, opening: false, wantInvite: false,
    call: null, chat: null, tucked: false, side: true,
  });
}

function end() {
  app.peer?.send({ t: 'bye' });
  if (app.role === 'host') app.room?.send({ t: 'end' });
  forget();
  // Give the goodbye a moment to leave the phone.
  setTimeout(() => {
    cleanUp();
    home();
  }, 200);
}

// ---------- call and chat ----------

function startTogether(peer, id) {
  const call = (app.call = new Call(app.role, peer));
  $('them').srcObject = call.remote;
  call.addEventListener('change', () => { if (app.call === call) renderCall(); });
  call.addEventListener('note', ({ detail }) => toast(detail, 7000));
  call.addEventListener('ring', () => { app.tucked = false; navigator.vibrate?.([200, 100, 200]); });
  const chat = (app.chat = new Chat($('messages'), (msg) => peer.send(msg), id));
  chat.addEventListener('text', ({ detail }) => {
    if (!$('chat').hidden) return;
    $('unread').hidden = false;
    toast(detail, 5000, true);
  });
  chat.addEventListener('typing', ({ detail }) => {
    if (app.chat !== chat) return;
    $('typing').hidden = !detail;
    $('chat-open').classList.toggle('typing', detail);
  });
  renderCall();
}

function toast(text, ms, fromChat = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('chat', fromChat);
  el.hidden = false;
  clearTimeout(app.toasting);
  app.toasting = setTimeout(() => { el.hidden = true; }, ms);
}

function renderCall() {
  const { call } = app;
  const { mine, theirs } = call;
  const active = mine.in || !!call.asking;
  $('dock').hidden = !call.ringing && !active;
  $('ring').hidden = !call.ringing;
  $('mini').hidden = !active || !app.tucked;
  $('faces').hidden = $('call-buttons').hidden = !active || app.tucked;
  $('stage').classList.toggle('side', active && !app.tucked && app.side);
  $('side').setAttribute('aria-label', app.side ? 'Float the call over the movie' : 'Put the call beside the movie');
  $('call').classList.toggle('on', active);
  $('call').setAttribute('aria-label', active ? (app.tucked ? 'Show the call' : 'Hide the call') : 'Video call');

  const seen = call.connected && theirs.cam;
  $('them').hidden = !seen;
  $('them-note').textContent = !theirs.in ? 'Calling…'
    : !call.connected ? 'Connecting…'
      : [!theirs.cam && 'Camera off', !theirs.mic && 'Muted'].filter(Boolean).join(', ') || (seen ? '' : 'On the call');
  for (const dot of [$('mini').querySelector('.dot'), $('them').closest('.face').querySelector('.dot')]) {
    dot.className = `dot ${call.connected ? 'online' : 'calling'}`;
  }
  const { video: camera } = call.tracks;
  if ($('me').srcObject?.getTracks()[0] !== camera) $('me').srcObject = camera ? new MediaStream([camera]) : null;
  $('me').hidden = !camera;
  $('me').closest('.face').querySelector('.dot').className = `dot ${camera ? 'online' : ''}`;
  $('me-note').textContent = call.asking ? 'Starting camera…' : camera ? '' : 'Your camera is off';
  $('mic').setAttribute('aria-pressed', mine.mic);
  $('cam').setAttribute('aria-pressed', mine.cam);
}

function joinCall(camera) {
  if (!app.peer?.up) return toast('Wait until both phones are connected.', 4000);
  app.tucked = false;
  if (!localStorage.getItem('streama.earphones')) {
    localStorage.setItem('streama.earphones', '1');
    toast('Earphones work best, so your partner doesn’t hear the movie twice.', 7000);
  }
  app.call.join(camera);
}

$('call').addEventListener('click', () => {
  const { call } = app;
  if (!call.mine.in && !call.asking) return joinCall(true);
  app.tucked = !app.tucked;
  renderCall();
});
const tuck = (hide) => { app.tucked = hide; renderCall(); };
$('tuck').addEventListener('click', () => tuck(true));
$('expand').addEventListener('click', () => tuck(false));
$('side').addEventListener('click', () => { app.side = !app.side; renderCall(); });
$('mini-hang').addEventListener('click', () => app.call.leave());
$('answer').addEventListener('click', () => joinCall(true));
$('answer-voice').addEventListener('click', () => joinCall(false));
$('decline').addEventListener('click', () => app.call.decline());
$('hang').addEventListener('click', () => app.call.leave());
$('mic').addEventListener('click', () => app.call.toggle('audio'));
$('cam').addEventListener('click', () => app.call.toggle('video'));

function openChat(open) {
  $('chat').hidden = !open;
  $('stage').classList.toggle('chatting', open);
  $('chat-open').classList.toggle('on', open);
  $('unread').hidden = true;
  openEmoji(false);
  if (open) { $('toast').hidden = true; $('messages').scrollTop = $('messages').scrollHeight; }
}
$('chat-open').addEventListener('click', () => openChat($('chat').hidden));
$('chat-form').addEventListener('submit', (event) => {
  event.preventDefault();
  app.chat.post($('chat-text').value);
  $('chat-text').value = '';
});
// Keeps the keyboard up while sending.
$('chat-send').addEventListener('pointerdown', (event) => event.preventDefault());
$('reactions').addEventListener('click', ({ target }) => {
  if (target.closest('button')) app.chat.post(target.textContent);
});

const emoji = new Emoji($('emoji'), (picked) => {
  const box = $('chat-text');
  if (box.value.length + picked.length > box.maxLength) return;
  box.setRangeText(picked, box.selectionStart, box.selectionEnd, 'end');
  app.chat.typing(true);
});
function openEmoji(open) {
  $('emoji').hidden = !open;
  $('chat').classList.toggle('picking', open);
  $('emoji-open').setAttribute('aria-expanded', open);
  if (open) emoji.open();
  else $('messages').scrollTop = $('messages').scrollHeight;
}
$('chat-text').addEventListener('input', () => app.chat?.typing($('chat-text').value !== ''));
$('chat-text').addEventListener('focus', () => { if (!$('emoji').hidden) openEmoji(false); });
$('emoji-open').addEventListener('click', () => openEmoji($('emoji').hidden));

// The keyboard slides over the page, so the movie never changes size, and chat moves above it.
const keyboard = navigator.virtualKeyboard;
function liftChat(height) {
  $('stage').style.setProperty('--keyboard', `${height}px`);
  $('stage').classList.toggle('typing', height > 0);
}
// Turning the phone or opening the keyboard must not hide the newest message.
new ResizeObserver(() => { $('messages').scrollTop = $('messages').scrollHeight; }).observe($('messages'));
keyboard?.addEventListener('geometrychange', () => liftChat(keyboard.boundingRect.height));

// ---------- player screen ----------

function speed(bytes) { return `${((bytes * 8) / 1e6).toFixed(1)} Mbps`; }

function render() {
  if ($('player').hidden || !app.role) return;
  const { sync, movie, peer } = app;
  const s = sync?.state;
  const up = !!peer?.up;
  if (up) app.partnerLeft = false;

  let cover = '';
  let still = false;
  let action = null;
  if (app.problem) { cover = app.problem; still = true; }
  else if (app.partnerLeft) {
    cover = app.role === 'host' ? 'Your partner left.' : 'Your partner ended the movie.';
    still = true;
    if (app.role === 'host') action = ['Send a new link', newLink];
  } else if (!up) {
    if (!app.everUp && app.failures >= 3) {
      cover = 'These two networks are blocking a direct connection. Switch one phone between Wi-Fi and mobile data. Still trying…';
    } else if (!app.room?.ready) cover = 'Waiting for the internet…';
    else if (!app.partnerOnline) {
      cover = 'Waiting for your partner’s phone…';
      if (app.role === 'host') action = ['Send a new link', newLink];
    } else cover = app.everUp ? 'Reconnecting…' : 'Connecting the two phones…';
  } else if (app.blocked) { cover = ''; still = true; action = ['Tap to start', () => sync.unblock()]; }
  else if (app.role === 'host' && app.partner?.blocked) cover = 'Your partner needs to tap their screen to start.';
  else if (app.role === 'guest' && video.readyState < 1) cover = 'Opening the movie…';
  else if (s?.want && !s.run) {
    const g = app.role === 'guest' ? { ahead: secondsAhead(), need: app.need, rate: app.fetcher?.rate ?? 0 } : app.partner;
    const who = app.role === 'guest' ? 'Loading' : 'Your partner’s phone is loading';
    cover = `${who}…`;
    if (g?.need > g?.ahead) cover += ` ${Math.floor(g.ahead)} of ${Math.ceil(g.need)} seconds ready.`;
    if (movie && g?.rate && g.rate < (movie.size / movie.duration) * 0.95) {
      cover += ` The connection is ${speed(g.rate)} and this movie needs ${speed(movie.size / movie.duration)}, so expect pauses.`;
    }
  }
  $('cover').classList.toggle('on', !!cover || !!action);
  $('cover').classList.toggle('still', still);
  if ($('cover-text').textContent !== cover) $('cover-text').textContent = cover;
  $('cover-go').hidden = !action;
  if (action) { $('cover-go').textContent = action[0]; $('cover-go').onclick = action[1]; }

  $('title').textContent = movie?.name ?? '';
  const playing = !!s?.want;
  for (const button of [$('toggle'), $('play')]) {
    button.classList.toggle('playing', playing);
    button.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }
  const pos = sync?.position() ?? 0;
  if (!app.scrubbing) {
    $('time').textContent = clock(pos);
    $('seek').value = movie ? (pos / movie.duration) * 10000 : 0;
    fillTrack($('seek'));
  }
  $('length').textContent = clock(movie?.duration);
  const drift = Math.abs(sync?.drift ?? 0);
  $('badge').querySelector('.dot').classList.toggle('online', up);
  $('status').textContent = !up || !s ? 'Not connected' : s.run ? (drift < 0.3 ? 'In sync' : 'Catching up') : s.want ? 'Waiting for both phones' : 'Paused for both';
  const guest = app.role === 'guest' ? { ahead: secondsAhead() } : app.partner;
  $('speed').textContent = up && guest
    ? `${clock(guest.ahead)} loaded${app.role === 'host' ? ' on their phone' : ''}${app.path?.relay ? ', via relay' : ''}` : '';
  if (navigator.mediaSession) navigator.mediaSession.playbackState = s?.run ? 'playing' : 'paused';
  if (!playing || cover) wake();
}

// How much of a slider is coloured in.
function fillTrack(slider) {
  slider.style.setProperty('--done', `${(100 * slider.value) / slider.max}%`);
}

function wake() {
  $('stage').classList.remove('idle');
  clearTimeout(app.idle);
  app.idle = setTimeout(() => {
    if (app.sync?.state?.run && !app.scrubbing) $('stage').classList.add('idle');
  }, 3000);
}

const command = (a, pos) => { if (app.peer?.up) app.sync?.command(a, pos); };
const skip = (by) => command('seek', Math.max(0, app.sync.position() + by));

for (const id of ['toggle', 'play']) {
  $(id).addEventListener('click', () => command(app.sync?.state?.want ? 'pause' : 'play'));
}
$('back').addEventListener('click', () => skip(-10));
$('ahead').addEventListener('click', () => skip(10));
$('seek').addEventListener('input', () => {
  fillTrack($('seek'));
  app.scrubbing = true;
  $('time').textContent = clock(($('seek').value / 10000) * (app.movie?.duration ?? 0));
});
$('seek').addEventListener('change', () => {
  app.scrubbing = false;
  command('seek', ($('seek').value / 10000) * (app.movie?.duration ?? 0));
});
$('volume').addEventListener('input', () => {
  video.volume = $('volume').value / 100;
  video.muted = false;
  showSound();
});
$('mute').addEventListener('click', () => { video.muted = !video.muted; showSound(); });
function showSound() {
  $('mute').setAttribute('aria-pressed', video.muted || $('volume').value === '0');
  fillTrack($('volume'));
}
showSound();
// Stops stray touches from pausing or skipping the movie.
$('touch-lock').addEventListener('click', () => { $('stage').classList.add('locked'); openChat(false); wake(); });
$('touch-unlock').addEventListener('click', () => { $('stage').classList.remove('locked'); wake(); });
$('full').addEventListener('click', async () => {
  try {
    if (document.fullscreenElement) return await document.exitFullscreen();
    await $('stage').requestFullscreen({ navigationUI: 'hide' });
    await screen.orientation.lock('landscape');
  } catch { /* not every device can rotate */ }
});
$('leave').addEventListener('click', () => {
  if (confirm(app.role === 'host' ? 'End the movie for both of you?' : 'Leave the movie? You’ll need a new link to come back.')) end();
});
// On a computer, moving the mouse brings the controls and pointer back.
$('stage').addEventListener('pointermove', (event) => {
  if (event.pointerType === 'mouse' && (event.movementX || event.movementY)) wake();
});
$('frame').addEventListener('click', (event) => {
  if (event.target.closest('button, input')) return wake();
  if ($('stage').classList.contains('idle')) wake();
  else if (app.sync?.state?.run) $('stage').classList.add('idle');
});

if (navigator.mediaSession) {
  for (const [action, fn] of Object.entries({
    play: () => command('play'), pause: () => command('pause'),
    seekbackward: () => skip(-10), seekforward: () => skip(10), seekto: (d) => command('seek', d.seekTime),
  })) {
    try { navigator.mediaSession.setActionHandler(action, fn); } catch { /* unsupported action */ }
  }
}

document.addEventListener('visibilitychange', () => { if (!document.hidden) { keepAwake(); render(); } });
addEventListener('beforeunload', (event) => { if (app.role && app.session) event.preventDefault(); });
addEventListener('hashchange', () => { if (!app.role) begin(); });

// ---------- first screen ----------

function begin() {
  const link = /^#join=([0-9a-f]{32})([0-9a-f]{32})$/.exec(location.hash);
  const old = saved();
  if (link) {
    app.join = { id: link[1], invite: link[2] };
    app.session = null;
    return show('join');
  }
  const access = /^#access=([0-9a-f]{32})$/.exec(location.hash);
  if (access) {
    history.replaceState(null, '', '/');
    home('Checking your access…');
    useCode(access[1]).then(
      () => home('You can now start movie rooms on this phone.'),
      (err) => home(err.status === 401 ? 'This access link no longer works. Ask for a new one.' : `${err.message} Then open the link again.`, true),
    );
    return;
  }
  if (location.hash.startsWith('#join')) {
    return home('This invite link is incomplete. Ask your partner to send it again, and copy all of it.', true);
  }
  if (old?.role === 'guest') {
    app.session = old;
    app.join = { id: old.id };
    $('join-title').textContent = 'Go back to your movie';
    $('join-lead').textContent = 'You were watching with your partner.';
    $('join-go').textContent = 'Rejoin';
    return show('join');
  }
  home(old ? 'You have a room open. Choose the same movie to carry on where you left off.' : '');
}

// A guest who reloads keeps the chat and the part of the movie already here. Nothing else stays.
if (!saved()) wipe();
else if (saved().role !== 'guest') clearDisk();
begin();
