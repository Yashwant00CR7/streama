// Full sessions: two separate Chrome browsers, the real signaling service, a simulated mobile network.
// Needs test/media/movie.mp4 (see README).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { CODE, MOVIE, URL_, enterCode, party, serve, sleep, until } from './party.js';

let server;
before(async () => { server = await serve(); });
after(() => server.stop());

const session = (name, options, fn) => test(name, { timeout: 170000 }, async (t) => {
  const p = await party(options);
  t.after(() => p.close());
  await fn(p, t);
});

// Largest gap between the two players while both run.
async function watch(p, ms) {
  let worst = 0;
  for (const end = Date.now() + ms; Date.now() < end;) {
    const [h, g] = await p.both();
    if (h.run && g.run && !h.paused && !g.paused) {
      worst = Math.max(worst, Math.abs(g.t - h.t - (g.wall - h.wall) / 1000));
    }
    await sleep(500);
  }
  return worst;
}

const seekTo = (phone, s) => phone.page.evaluate((x) => {
  const el = document.getElementById('seek');
  el.value = (x / globalThis.streama.movie.duration) * 10000;
  el.dispatchEvent(new Event('input'));
  el.dispatchEvent(new Event('change'));
}, s);

const press = (phone, id) => phone.page.evaluate((x) => document.getElementById(x).click(), id);

session('starts early, stays in sync, both can control', { delay: 40, mbps: 12 }, async (p, t) => {
  await until('guest player', async () => (await p.guest.state()).ready >= 3, 15000);
  await p.host.page.tap('#toggle');
  await p.playing(15000);
  t.diagnostic(`playing ${Date.now() - p.joined} ms after letting the guest in`);
  const { got } = await p.guest.state();
  assert.ok(got < 30e6, 'plays long before the whole file has arrived');
  await sleep(2500);
  const drift = await watch(p, 10000);
  t.diagnostic(`worst drift ${Math.round(drift * 1000)} ms`);
  assert.ok(drift < 0.25);

  await press(p.guest, 'toggle');
  await until('both paused', async () => (await p.both()).every((s) => s.paused && !s.want), 2000);
  await sleep(600);
  const [h, g] = await p.both();
  assert.ok(Math.abs(h.t - g.t) < 0.35);
  await press(p.guest, 'toggle');
  await p.playing();

  for (const [who, to] of [['guest', 500], ['host', 250], ['guest', 5]]) {
    const at = Date.now();
    await seekTo(p[who], to);
    await sleep(300);
    await p.playing(15000);
    const s = await p.guest.state();
    t.diagnostic(`${who} jumped to ${to}s, both playing again after ${Date.now() - at} ms`);
    assert.ok(s.t >= to - 1 && s.t < to + 16, `at ${s.t}`);
  }
  await sleep(2500);
  assert.ok((await watch(p, 5000)) < 0.25);
  assert.ok((await p.both()).every((s) => s.sound > 0));
  assert.deepEqual([...p.host.errors, ...p.guest.errors], []);
});

session('phone interruption pauses both', { delay: 40, mbps: 12 }, async (p) => {
  await p.host.page.tap('#toggle');
  await p.playing();
  // What Android does when a call comes in or the screen locks.
  await p.guest.page.evaluate(() => document.getElementById('video').pause());
  await until('host paused', async () => { const s = await p.host.state(); return s.paused && !s.want; }, 2000);
  await press(p.host, 'toggle');
  await p.playing();
});

session('lossy mobile data plays without stalls', { delay: 50, jitter: 15, loss: 0.01, mbps: 9 }, async (p, t) => {
  await p.host.page.tap('#toggle');
  await p.playing();
  await sleep(2500);
  const drift = await watch(p, 45000);
  const g = await p.guest.state();
  t.diagnostic(`rate ${((g.bps * 8) / 1e6).toFixed(1)} Mbps, stalls ${g.stalls}, worst drift ${Math.round(drift * 1000)} ms`);
  assert.equal(g.stalls, 0);
  assert.ok(drift < 0.3);
});

session('slow link pauses both together and says why', { delay: 50, mbps: 2.5 }, async (p, t) => {
  await p.host.page.tap('#toggle');
  await p.playing(60000);
  const [h] = await until('both paused with the reason', async () => {
    const s = await p.both();
    return s[0].cover.includes('Mbps') && s.every((x) => x.paused && x.want) && s;
  }, 60000);
  t.diagnostic(h.cover);
  await p.playing(60000);
});

session('survives a dropped connection', { delay: 40, mbps: 12 }, async (p, t) => {
  await p.host.page.tap('#toggle');
  await p.playing();
  await sleep(8000);
  p.shaper.cut = true;
  await sleep(3000);
  assert.ok((await p.both()).every((s) => s.run), 'a short gap is hidden by the buffer');
  p.shaper.cut = false;
  await sleep(4000);
  assert.ok((await p.both()).every((s) => s.run && s.up));
  p.shaper.cut = true;
  await until('noticed', async () => (await p.both()).every((s) => !s.up && s.paused), 20000);
  await sleep(20000);
  p.shaper.cut = false;
  const at = Date.now();
  await p.playing(30000);
  t.diagnostic(`playing ${Date.now() - at} ms after the network came back`);
  await sleep(2500);
  assert.ok((await watch(p, 4000)) < 0.3);
});

session('either page can reload and carry on', { delay: 40, mbps: 12 }, async (p, t) => {
  await p.host.page.tap('#toggle');
  await p.playing();
  await seekTo(p.host, 300);
  await sleep(500);
  await p.playing();
  await p.guest.page.reload();
  await p.guest.page.tap('#join-go');
  await p.playing(40000);
  assert.ok((await p.guest.state()).t > 299);
  t.diagnostic('guest is back');
  await sleep(2000);
  await p.host.page.reload();
  await p.host.page.setInputFiles('#file', MOVIE);
  await until('host player', () => p.host.page.isVisible('#toggle'));
  await until('guest linked', async () => (await p.both()).every((s) => s.up), 30000);
  await sleep(1000);
  await press(p.host, 'toggle');
  await p.playing(30000);
  const [h, g] = await p.both();
  assert.ok(h.t > 299 && g.t > 299, `${h.t} ${g.t}`);
});

session('the link admits one person only, and ending closes the room', { delay: 20, mbps: 12 }, async (p) => {
  const page = await (await p.guest.browser.newContext()).newPage();
  await page.goto(p.link);
  await page.click('#join-go');
  await until('refused', async () => (await page.textContent('#home-note')).includes('already been used'));
  await p.host.page.tap('#leave');
  await until('guest sees the end', async () => !(await p.guest.page.isVisible('#player')) || (await p.guest.state()).cover.includes('ended'));
  await sleep(500);
  await p.guest.page.goto(URL_);
  assert.equal(await p.guest.page.evaluate(() => localStorage.getItem('streama.session')), null);
});

test('declining spends the link', { timeout: 60000 }, async (t) => {
  const { Phone } = await import('./party.js');
  const { Shaper } = await import('./shaper.js');
  const shaper = new Shaper({});
  const host = await Phone.open('host', shaper);
  const guest = await Phone.open('guest', shaper);
  t.after(() => Promise.all([host.browser.close(), guest.browser.close()]));
  await host.page.goto(URL_);
  await enterCode(host);
  await host.page.setInputFiles('#file', MOVIE);
  await until('invite', () => host.page.isVisible('#share'));
  const link = () => host.page.evaluate(() => globalThis.streama.link);
  const first = await link();
  await guest.page.goto(first);
  await guest.page.tap('#join-go');
  await until('knock', () => host.page.isVisible('#deny'));
  await host.page.tap('#deny');
  await until('declined', async () => (await guest.page.textContent('#home-note')).includes('didn’t let you in'));
  await until('new link', async () => (await link()) !== first);
});

test('plays from memory when storage is short', { timeout: 90000 }, async (t) => {
  const p = await party({ delay: 40, mbps: 12 }, MOVIE, (guest) => guest.context.addInitScript(() => {
    navigator.storage.estimate = async () => ({ quota: 1000, usage: 0 });
  }));
  t.after(() => p.close());
  await p.host.page.tap('#toggle');
  await p.playing();
  assert.equal((await p.guest.state()).disk, false);
  await p.guest.page.evaluate(() => { globalThis.streama.fetcher.store.limit = 40; globalThis.streama.fetcher.store.ahead = 30; });
  await sleep(15000);
  await seekTo(p.host, 400);
  await sleep(500);
  await p.playing();
  await seekTo(p.host, 2);
  await sleep(500);
  await p.playing();
  assert.ok((await p.guest.state()).have <= 40);
});

test('nobody starts until the guest really can', { timeout: 90000 }, async (t) => {
  // The guest's browser refuses to play until the screen is tapped.
  const p = await party({ delay: 40, mbps: 12 }, MOVIE, (guest) => guest.context.addInitScript(() => {
    const { play } = HTMLMediaElement.prototype;
    globalThis.refuse = true;
    HTMLMediaElement.prototype.play = function () {
      return globalThis.refuse ? Promise.reject(new DOMException('tap first', 'NotAllowedError')) : play.call(this);
    };
  }));
  t.after(() => p.close());
  await p.host.page.tap('#toggle');
  await until('guest asked to tap', () => p.guest.page.isVisible('#cover-go'), 20000);
  for (let i = 0; i < 30; i++) {
    const h = await p.host.state();
    assert.ok(!h.run && h.t < 0.4, `host moved to ${h.t}`);
    await sleep(100);
  }
  await p.guest.page.evaluate(() => { globalThis.refuse = false; });
  await p.guest.page.tap('#cover-go');
  await p.playing(15000);
  const [h, g] = await p.both();
  assert.ok(Math.abs(h.t - g.t) < 0.5);
});

test('a guest player that freezes takes the host with it', { timeout: 90000 }, async (t) => {
  const p = await party({ delay: 40, mbps: 12 });
  t.after(() => p.close());
  await p.host.page.tap('#toggle');
  await p.playing();
  await sleep(3000);
  await p.guest.page.evaluate(() => {
    const v = document.getElementById('video');
    v.pause = () => {};
    HTMLMediaElement.prototype.pause.call(v);
    Object.defineProperty(v, 'seeking', { get: () => false, configurable: true });
    v.play = () => new Promise(() => {});
  });
  await until('host stopped too', async () => (await p.host.state()).paused, 3000);
});

test('a cut-off invite link says so', { timeout: 60000 }, async (t) => {
  const { Phone } = await import('./party.js');
  const { Shaper } = await import('./shaper.js');
  const phone = await Phone.open('guest', new Shaper({}));
  t.after(() => phone.browser.close());
  await phone.page.goto(`${URL_}/#join=abc123`);
  await until('told', async () => (await phone.page.textContent('#home-note')).includes('incomplete'));
});

test('only the code opens a room, and guests never need it', { timeout: 60000 }, async (t) => {
  const post = (path, body) => fetch(URL_ + path, { method: 'POST', body });
  for (const body of [undefined, '{}', '{"code":""}', '{"code":"wrong"}', '{"code":["x"]}', 'nonsense']) {
    assert.equal((await post('/api/rooms', body)).status, 401, String(body));
  }
  const { Phone } = await import('./party.js');
  const { Shaper } = await import('./shaper.js');
  const phone = await Phone.open('host', new Shaper({}));
  t.after(() => phone.browser.close());
  await phone.page.goto(URL_);
  assert.equal(await phone.page.isVisible('#pick'), false);
  await phone.page.fill('#code', 'wrong');
  await phone.page.tap('#unlock');
  await until('refused', async () => (await phone.page.textContent('#home-note')).includes('isn’t right'));
  await phone.page.fill('#code', CODE.toUpperCase().replace('-', ''));
  await phone.page.tap('#unlock');
  await until('accepted', () => phone.page.isVisible('#pick'));
  await phone.page.reload();
  assert.equal(await phone.page.isVisible('#pick'), true, 'remembered on this phone');
  // The owner changed the code since.
  await phone.page.evaluate(() => localStorage.setItem('streama.code', 'old'));
  await phone.page.setInputFiles('#file', MOVIE);
  await until('asked again', () => phone.page.isVisible('#code'), 20000);
});

test('the owner can give someone access and take it back', { timeout: 60000 }, async (t) => {
  const { Phone } = await import('./party.js');
  const { Shaper } = await import('./shaper.js');
  const owner = await Phone.open('host', new Shaper({}));
  const friend = await Phone.open('guest', new Shaper({}));
  t.after(() => Promise.all([owner.browser.close(), friend.browser.close()]));
  await owner.page.goto(URL_);
  await enterCode(owner);
  await owner.page.tap('#people-open');
  await owner.page.fill('#person', '<b>Asha</b>');
  await owner.page.tap('#people-add button');
  await until('link', () => owner.page.isVisible('#people-share'));
  const link = await owner.page.evaluate(() => globalThis.streama.accessLink);
  await friend.page.goto(link);
  await until('friend unlocked', async () => (await friend.page.textContent('#home-note')).includes('You can now'));
  assert.equal(await friend.page.isVisible('#people-open'), false);
  const code = link.split('=')[1];
  const post = (path, body) => fetch(URL_ + path, { method: 'POST', body: JSON.stringify(body) });
  assert.equal((await post('/api/people', { code })).status, 403);
  await friend.page.setInputFiles('#file', MOVIE);
  await until('friend has a room', () => friend.page.isVisible('#share'), 20000);
  const row = owner.page.locator('#people-list li', { hasText: '<b>Asha</b>' }).last();
  await row.locator('button').tap();
  await until('removed', async () => (await post('/api/rooms', { code })).status === 401);
});
