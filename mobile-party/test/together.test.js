// Chat and calls beside a playing movie. Chrome's built-in fake camera and microphone stand in for real ones.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { MOVIE, party, serve, sleep, until } from './party.js';

let server;
before(async () => { server = await serve(); });
after(() => server.stop());

const session = (name, options, fn, prepare) => test(name, { timeout: 170000 }, async (t) => {
  const p = await party(options, MOVIE, prepare);
  t.after(() => p.close());
  await until('linked', async () => (await p.both()).every((s) => s.up));
  await fn(p, t);
});

const call = (phone) => phone.page.evaluate(async () => {
  const { call: c } = globalThis.streama;
  const them = document.getElementById('them');
  const stats = c.pc ? [...(await c.pc.getStats()).values()] : [];
  const of = (type, kind) => stats.find((s) => s.type === type && s.kind === kind) ?? {};
  return {
    mine: c.mine, theirs: c.theirs, on: c.connected, ring: c.ringing, live: Object.values(c.tracks).filter((t) => t.readyState === 'live').length,
    frames: of('inbound-rtp', 'video').framesDecoded ?? 0, energy: of('inbound-rtp', 'audio').totalAudioEnergy ?? 0,
    lost: of('inbound-rtp', 'audio').packetsLost ?? 0, heard: of('inbound-rtp', 'audio').packetsReceived ?? 0,
    hidden: of('inbound-rtp', 'audio').concealedSamples ?? 0, samples: of('inbound-rtp', 'audio').totalSamplesReceived ?? 1,
    rtt: stats.find((s) => s.type === 'candidate-pair' && s.nominated)?.currentRoundTripTime,
    playing: !them.paused, picture: !them.hidden && them.videoWidth, note: document.getElementById('them-note').textContent,
    toast: document.getElementById('toast').hidden ? '' : document.getElementById('toast').textContent,
  };
});
const calls = (p) => Promise.all([call(p.host), call(p.guest)]);

async function talk(p, from = 'host') {
  const to = from === 'host' ? 'guest' : 'host';
  await p[from].page.tap('#call');
  await until('ringing', async () => (await call(p[to])).ring, 8000);
  await p[to].page.tap('#answer');
  await seeing(p);
}

// The controls fade while the movie plays, so touch the screen first, as a person would.
async function press(phone, button) {
  if (await phone.page.evaluate(() => document.getElementById('stage').classList.contains('idle'))) await phone.page.touchscreen.tap(20, 600);
  await phone.page.tap(button);
}

const seeing = (p, ms = 20000) => until('both see and hear', async () => {
  const c = await calls(p);
  return c.every((x) => x.on && x.picture && x.playing && x.frames > 5 && x.energy > 0) && c;
}, ms).catch(async (e) => { throw new Error(`${e.message} ${JSON.stringify(await calls(p))}`); });

const lines = (phone) => phone.page.$$eval('#messages li', (els) => els.map((e) => `${e.className}:${e.textContent}`));
async function say(phone, text) {
  await phone.page.fill('#chat-text', text);
  await phone.page.press('#chat-text', 'Enter');
}

session('chat works both ways and survives a dropped link', { delay: 40, mbps: 12 }, async (p) => {
  await p.host.page.tap('#chat-open');
  await say(p.host, '<b>hi</b>');
  await until('toast', async () => (await call(p.guest)).toast === '<b>hi</b>');
  assert.equal(await p.guest.page.isVisible('#unread'), true);
  await p.guest.page.tap('#chat-open');
  assert.equal(await p.guest.page.isVisible('#unread'), false);
  await p.guest.page.tap('#emoji-open');
  await p.guest.page.tap('#reactions button');
  await until('reaction', async () => (await lines(p.host)).some((l) => l.includes('emoji') && l.includes('❤️')));
  p.shaper.cut = true;
  await until('link lost', async () => !(await p.host.state()).up, 20000);
  await say(p.host, 'still there?');
  assert.ok((await lines(p.host)).at(-1).includes('sending'));
  p.shaper.cut = false;
  await until('delivered', async () => !(await lines(p.host)).at(-1).includes('sending'), 30000);
  await sleep(500);
  assert.equal((await lines(p.guest)).filter((l) => l.endsWith('still there?')).length, 1);
});

session('a call runs beside the movie', { delay: 40, mbps: 12 }, async (p, t) => {
  await p.host.page.tap('#toggle');
  await p.playing();
  await p.host.page.tap('#call');
  await until('ringing', async () => (await call(p.guest)).ring);
  assert.equal((await call(p.guest)).live, 0, 'no camera before answering');
  assert.equal((await call(p.host)).on, false);
  await p.guest.page.tap('#answer');
  await seeing(p);
  assert.ok((await p.both()).every((s) => s.run), 'the movie never stopped');
  let worst = 0;
  for (let i = 0; i < 20; i++) {
    const [h, g] = await p.both();
    assert.ok(h.run && g.run);
    worst = Math.max(worst, Math.abs(g.t - h.t - (g.wall - h.wall) / 1000));
    await sleep(500);
  }
  const [h, g] = await calls(p);
  t.diagnostic(`drift ${Math.round(worst * 1000)} ms, call rtt ${h.rtt}, concealed ${(100 * g.hidden / g.samples).toFixed(1)}%`);
  assert.ok(worst < 0.3);

  await press(p.guest, '#cam');
  await until('camera off', async () => { const c = await call(p.host); return !c.picture && c.note.includes('Camera off'); });
  assert.equal((await call(p.guest)).live, 1, 'the camera is really released');
  await press(p.guest, '#mic');
  await until('muted', async () => (await call(p.host)).note.includes('Muted'));
  await sleep(1000); // what was already on its way
  const before = (await call(p.host)).energy;
  await sleep(1500);
  assert.ok((await call(p.host)).energy - before < 1e-4, 'silent');
  await press(p.guest, '#cam');
  await press(p.guest, '#mic');
  await until('picture back', async () => { const c = await call(p.host); return c.picture && !c.note; });

  // Straight clicks: the controls may have faded out by now.
  const callButton = () => p.guest.page.evaluate(() => document.getElementById('call').click());
  await callButton();
  assert.equal(await p.guest.page.isVisible('#faces'), false);
  assert.equal(await p.guest.page.isVisible('#mini'), true);
  assert.ok((await call(p.guest)).on && (await call(p.guest)).playing, 'hiding keeps the voice');
  await callButton();
  await press(p.host, '#hang');
  await until('ended for both', async () => (await calls(p)).every((c) => !c.mine.in && !c.on && c.live === 0));
  assert.ok((await p.both()).every((s) => s.run && !s.paused));
  await talk(p, 'guest');
  assert.deepEqual([...p.host.errors, ...p.guest.errors], []);
});

session('declining, calling at once and voice only', { delay: 40, mbps: 12 }, async (p) => {
  await p.host.page.tap('#call');
  await until('ringing', async () => (await call(p.guest)).ring);
  await p.guest.page.tap('#decline');
  await until('told', async () => { const c = await call(p.host); return !c.mine.in && c.toast.includes('can’t talk'); });
  assert.equal((await call(p.host)).live, 0);
  await Promise.all([p.host.page.tap('#call'), p.guest.page.tap('#call')]);
  await seeing(p);
  await p.guest.page.tap('#hang');
  await until('over', async () => (await calls(p)).every((c) => !c.mine.in));
  await p.host.page.tap('#call');
  await until('ringing again', async () => (await call(p.guest)).ring);
  await p.guest.page.tap('#answer-voice');
  await until('voice', async () => { const c = await call(p.host); return c.on && c.energy > 0 && c.note.includes('Camera off'); });
});

session('a refused camera explains itself and leaves the movie alone', { delay: 40, mbps: 12 }, async (p) => {
  await p.host.page.tap('#toggle');
  await p.playing();
  await p.guest.page.tap('#call');
  await until('explained', async () => (await call(p.guest)).toast.includes('allowed'));
  assert.equal((await call(p.guest)).mine.in, false);
  assert.ok((await p.both()).every((s) => s.run));
}, (guest) => guest.context.addInitScript(() => {
  navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); };
}));

session('the call comes back after a dropped link, and ends when a page reloads', { delay: 40, mbps: 12 }, async (p) => {
  await talk(p);
  p.shaper.cut = true;
  await until('link lost', async () => (await p.both()).every((s) => !s.up), 20000);
  await sleep(15000);
  p.shaper.cut = false;
  await seeing(p, 60000);
  await p.guest.page.reload();
  await p.guest.page.tap('#join-go');
  await until('ended', async () => (await calls(p)).every((c) => !c.mine.in && c.live === 0), 40000);
  await talk(p);
});

session('a new link shows the next person nothing from the last one', { delay: 20, mbps: 12 }, async (p) => {
  await p.host.page.tap('#chat-open');
  await say(p.host, 'just for you');
  await talk(p);
  await p.guest.page.tap('#leave');
  await p.host.page.tap('#cover-go', { timeout: 30000 });
  await until('clean', async () => (await lines(p.host)).length === 0 && !(await call(p.host)).mine.in && (await call(p.host)).live === 0);
});

session('lossy mobile data carries the movie and the call', { delay: 50, jitter: 15, loss: 0.01, mbps: 9 }, async (p, t) => {
  await p.host.page.tap('#toggle');
  await p.playing();
  await talk(p);
  await sleep(3000);
  const start = await call(p.guest);
  await sleep(45000);
  const end = await call(p.guest);
  const g = await p.guest.state();
  t.diagnostic(`stalls ${g.stalls}, voice patched ${(100 * (end.hidden - start.hidden) / (end.samples - start.samples)).toFixed(1)}%, ${((end.frames - start.frames) / 45).toFixed(1)} fps, rtt ${end.rtt}`);
  assert.equal(g.stalls, 0);
  assert.ok(end.on && end.frames > start.frames);
});

session('chat and the emoji picker never shrink the movie', { delay: 40, mbps: 12 }, async (p) => {
  const { page } = p.guest;
  // The size of the picture itself, without black bars.
  const picture = () => page.$eval('#video', (v) => {
    const scale = Math.min(v.clientWidth / v.videoWidth, v.clientHeight / v.videoHeight);
    return Math.round(v.videoWidth * scale);
  });
  await until('video', async () => (await p.guest.state()).ready >= 1);
  for (const size of [{ width: 412, height: 892 }, { width: 892, height: 412 }]) {
    await page.setViewportSize(size);
    const full = await picture();
    await page.tap('#chat-open');
    assert.equal(await picture(), full, 'chat open');
    await page.tap('#emoji-open');
    await page.waitForSelector('.emoji-grid button');
    assert.equal(await picture(), full, 'picker open');
    await page.evaluate(() => {
      const s = document.getElementById('stage');
      s.classList.add('typing');
      s.style.setProperty('--keyboard', `${Math.round(innerHeight * 0.4)}px`);
    });
    assert.equal(await picture(), full, 'keyboard open');
    await page.evaluate(() => {
      const s = document.getElementById('stage');
      s.classList.remove('typing');
      s.style.removeProperty('--keyboard');
    });
    await page.tap('#emoji-open');
    await page.tap('#chat-open');
  }
  await page.setViewportSize({ width: 412, height: 892 });
  await page.tap('#chat-open');
  await page.fill('#chat-text', 'good');
  await page.tap('#emoji-open');
  await page.fill('#emoji input', 'thumbs up');
  await page.tap('.emoji-top button');
  await page.tap('.emoji-grid button');
  await page.tap('#chat-send');
  await until('sent', async () => (await lines(p.host)).some((l) => l.endsWith('good👍🏻')));
  await page.fill('#emoji input', '');
  assert.equal(await page.textContent('.emoji-body h3'), 'Recent');
  assert.ok((await page.$$('.emoji-grid button')).length > 1800);
  await page.fill('#emoji input', 'zzzz');
  assert.ok((await page.textContent('.emoji-body')).includes('No emoji'));
  assert.deepEqual(p.guest.errors, []);
});

session('a reload keeps the chat and the loaded part of the movie', { delay: 40, mbps: 12 }, async (p) => {
  await p.host.page.tap('#chat-open');
  await p.guest.page.tap('#chat-open');
  await say(p.host, 'from host');
  await until('first', async () => (await lines(p.guest)).length === 1);
  await say(p.guest, 'from guest');
  await until('both have both', async () => (await lines(p.host)).length === 2 && (await lines(p.guest)).length === 2);
  await p.host.page.tap('#toggle');
  await p.playing();
  await until('some movie', async () => (await p.guest.state()).have > 60);
  p.shaper.cut = true; // whatever is there after the reload came from the phone itself
  await sleep(1000);
  const { have } = await p.guest.state();
  await say(p.guest, 'unsent');
  await p.guest.page.reload();
  p.shaper.cut = false;
  await p.guest.page.tap('#join-go');
  await until('kept', async () => (await p.guest.state()).have >= have, 20000);
  const { got } = await p.guest.state();
  assert.ok(got < have * 256 * 1024 * 0.7, `downloaded ${got} again`);
  await until('unsent delivered', async () => (await lines(p.host)).filter((l) => l.endsWith('unsent')).length === 1);
  assert.deepEqual((await lines(p.guest)).map((l) => l.split(':')[1]), ['from host', 'from guest', 'unsent']);
  assert.equal((await p.guest.state()).disk, true);
  await p.playing(40000);
  const ok = await p.guest.page.evaluate(async (path) => {
    // The stored bytes are the movie's bytes.
    const { fetcher, movie } = globalThis.streama;
    const { bytes } = await fetcher.read(5 * 262144, 6 * 262144 - 1);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].join() + (path ?? movie.size);
  });
  const { createHash } = await import('node:crypto');
  const { open } = await import('node:fs/promises');
  const file = await open(MOVIE);
  const part = Buffer.alloc(262144);
  await file.read(part, 0, part.length, 5 * 262144);
  const { size } = await file.stat();
  await file.close();
  assert.equal(ok, [...createHash('sha256').update(part).digest()].join() + size);

  await p.host.page.reload();
  await p.host.page.setInputFiles('#file', MOVIE);
  await until('host chat back', async () => (await lines(p.host)).length === 3, 20000);
  await p.guest.page.tap('#leave');
  await until('all gone', () => p.guest.page.evaluate(async () => {
    const names = [];
    for await (const n of (await navigator.storage.getDirectory()).keys()) names.push(n);
    return !names.length && !localStorage.getItem('streama.chat');
  }), 8000);
});

session('the mouse pointer hides during the movie and comes back when moved', { delay: 40, mbps: 12 }, async (p) => {
  const { page } = p.guest;
  await p.host.page.tap('#toggle');
  await p.playing();
  const pointer = () => page.$eval('#video', (v) => getComputedStyle(v).cursor);
  await page.mouse.move(100, 300);
  await page.mouse.move(120, 320);
  assert.notEqual(await pointer(), 'none');
  await until('hidden', async () => (await pointer()) === 'none', 6000);
  await page.mouse.move(200, 400);
  await until('back', async () => (await pointer()) !== 'none', 1000);
});

session('each person sees when the other is typing', { delay: 40, mbps: 12 }, async (p) => {
  const { host, guest } = p;
  await host.page.tap('#chat-open');
  await guest.page.tap('#chat-open');
  const shown = () => guest.page.isVisible('#typing');
  assert.equal(await shown(), false);
  await host.page.fill('#chat-text', 'he');
  await until('typing', shown, 2000);
  assert.equal(await host.page.isVisible('#typing'), false, 'not shown to the one typing');
  await host.page.press('#chat-text', 'Enter');
  await until('gone with the message', async () => !(await shown()) && (await lines(guest)).length === 1, 2000);
  await host.page.fill('#chat-text', 'changed my');
  await until('typing again', shown, 2000);
  await host.page.fill('#chat-text', '');
  await until('gone when emptied', async () => !(await shown()), 2000);
  await host.page.fill('#chat-text', 'walked away');
  await until('typing once more', shown, 2000);
  await until('gone after a pause', async () => !(await shown()), 7000);
  assert.deepEqual([...host.errors, ...guest.errors], []);
});

session('on a computer the call stands beside the movie, and the lock blocks touches', { delay: 40, mbps: 12 }, async (p) => {
  const { page } = p.guest;
  await page.setViewportSize({ width: 1280, height: 720 });
  const box = (id) => page.locator(id).boundingBox();
  const apart = async (a, b) => {
    const [x, y] = [await box(a), await box(b)];
    return x.x + x.width <= y.x || y.x + y.width <= x.x || x.y + x.height <= y.y || y.y + y.height <= x.y;
  };
  await talk(p);
  await page.click('#chat-open');
  await sleep(400);
  for (const part of ['#dock', '#chat']) assert.ok(await apart('#frame', part), `${part} is beside the movie`);
  assert.ok(await apart('#dock', '#chat'));
  await page.click('#side');
  await sleep(400);
  assert.equal((await box('#frame')).width, 1280, 'floating gives the movie the whole width');
  assert.ok(await apart('#dock', '#chat'));
  await page.setViewportSize({ width: 800, height: 340 });
  await sleep(400);
  assert.ok(await apart('#dock', '#chat'));

  await page.click('#touch-lock');
  await sleep(400);
  assert.equal(await page.isVisible('#toggle'), false);
  assert.equal(await page.isVisible('#hang'), false);
  await page.click('#touch-unlock');
  await page.click('#tuck');
  await page.click('#mini-hang');
  await until('ended for both', async () => (await calls(p)).every((c) => !c.mine.in && !c.on));
  assert.equal(await page.isVisible('#dock'), false);
});
