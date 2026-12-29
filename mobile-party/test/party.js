// Starts the real app in two separate browsers, joined through the shaper.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { Shaper } from './shaper.js';

export const URL_ = 'http://localhost:8787';
export const MOVIE = new URL('./media/movie.mp4', import.meta.url).pathname;
export const CODE = 'Test-Code 42';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function serve() {
  try { if ((await fetch(URL_)).ok) return { stop() {} }; } catch { /* start one */ }
  const proc = spawn('npx', ['wrangler', 'dev', '--port', '8787', '--var', `ROOM_CODE:${CODE}`], { stdio: 'pipe', detached: true, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } });
  let log = '';
  proc.stdout.on('data', (d) => { log += d; });
  proc.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(URL_)).ok) return { stop: () => process.kill(-proc.pid), log: () => log }; } catch { /* starting */ }
    await sleep(500);
  }
  throw new Error(`server did not start\n${log}`);
}

export async function until(what, fn, ms = 30000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await sleep(100);
  }
}

const LAUNCH = {
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--mute-audio'],
};
const PHONE = { viewport: { width: 412, height: 892 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true };

export class Phone {
  static async open(who, shaper) {
    const p = new Phone();
    p.who = who;
    p.errors = [];
    p.browser = await chromium.launch(LAUNCH);
    p.context = await p.browser.newContext(PHONE);
    await p.context.exposeFunction('__wrap', (c) => shaper.wrap(c, who));
    await p.context.addInitScript(() => {
      const add = RTCPeerConnection.prototype.addIceCandidate;
      RTCPeerConnection.prototype.addIceCandidate = async function (ice) {
        if (!ice?.candidate) return;
        const candidate = await window.__wrap(ice.candidate);
        if (candidate) return add.call(this, { ...ice, candidate });
      };
    });
    await p.newPage();
    return p;
  }

  async newPage() {
    this.page = await this.context.newPage();
    this.page.on('pageerror', (e) => this.errors.push(String(e)));
    this.page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) this.errors.push(m.text()); });
    this.page.on('dialog', (d) => d.accept());
  }

  state() {
    return this.page.evaluate(() => {
      const a = globalThis.streama;
      const v = document.getElementById('video');
      const s = a.sync?.state;
      return {
        wall: Date.now(), t: v.currentTime, paused: v.paused, ready: v.readyState, run: s?.run, want: s?.want, rate: v.playbackRate,
        up: a.peer?.up, stalls: a.stalls ?? 0, target: a.target, bps: a.fetcher?.rate, got: a.fetcher?.received, have: a.fetcher?.have.size,
        disk: a.fetcher ? a.fetcher.store.ahead === Infinity : null, cover: document.getElementById('cover-text').textContent,
        covered: document.getElementById('cover').classList.contains('on'), sound: v.webkitAudioDecodedByteCount,
      };
    });
  }
}

export async function enterCode(phone) {
  await phone.page.fill('#code', CODE);
  await phone.page.tap('#unlock');
  await until('code accepted', () => phone.page.isVisible('#pick'));
}

export async function party(options, movie = MOVIE, prepare) {
  const shaper = new Shaper(options);
  const host = await Phone.open('host', shaper);
  const guest = await Phone.open('guest', shaper);
  await prepare?.(guest, host);
  await host.page.goto(URL_);
  await enterCode(host);
  await host.page.setInputFiles('#file', movie);
  await until('invite screen', () => host.page.isVisible('#share'), 60000);
  const link = await host.page.evaluate(() => globalThis.streama.link);
  await guest.page.goto(link);
  await guest.page.tap('#join-go');
  await until('knock', () => host.page.isVisible('#admit'));
  const joined = Date.now();
  await host.page.tap('#admit');
  const p = {
    shaper, host, guest, link, joined,
    both: async () => Promise.all([host.state(), guest.state()]),
    drift: async () => {
      const [h, g] = await p.both();
      return g.t - h.t - (g.wall - h.wall) / 1000;
    },
    playing: (ms) => until('both playing', async () => {
      const [h, g] = await p.both();
      return h.run && g.run && !h.paused && !g.paused && h.ready >= 3 && g.ready >= 3;
    }, ms).catch(async (e) => { throw new Error(`${e.message}\n${JSON.stringify(await p.both(), null, 1)}`); }),
    async close() { await Promise.all([host.browser.close(), guest.browser.close()]); shaper.close(); },
  };
  return p;
}
