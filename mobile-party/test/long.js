// Nine-minute session: steady playback, a long pause, a long outage, then the end of the movie.
// Run with: node test/long.js
import { party, serve, sleep } from './party.js';

const server = await serve();
const p = await party({ delay: 50, jitter: 15, loss: 0.005, mbps: 9 });
let failed = false;
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const step = async (name, fn) => {
  try { await fn(); say('ok', name); } catch (e) { failed = true; say('FAILED', name, e.message); }
};
await p.host.page.tap('#toggle');
await step('start', () => p.playing(20000));
await step('play for 5 min 40 s', async () => {
  let worst = 0;
  let halted = 0;
  await sleep(10000); // let the first few hundred ms of start-up difference settle
  for (let i = 0; i < 340; i++) {
    const [h, g] = await p.both();
    if (!h.run || !g.run) halted++;
    else worst = Math.max(worst, Math.abs(await p.drift()));
    if (i % 60 === 0) {
      const heap = await p.guest.page.evaluate(() => performance.memory.usedJSHeapSize);
      say(`t=${g.t.toFixed(0)} drift ${worst.toFixed(3)} pieces ${g.have} rate ${((g.bps * 8) / 1e6).toFixed(1)} heap ${(heap / 1e6).toFixed(0)} MB stalls ${g.stalls}`);
    }
    await sleep(1000);
  }
  if (halted || worst > 0.3) throw new Error(`halted ${halted}, worst drift ${worst}`);
});
await step('resume after a 60 s pause', async () => {
  await p.host.page.evaluate(() => document.getElementById('toggle').click());
  await sleep(60000);
  await p.guest.page.evaluate(() => document.getElementById('toggle').click());
  await p.playing(8000);
});
await step('resume after a 75 s outage', async () => {
  p.shaper.cut = true;
  await sleep(75000);
  p.shaper.cut = false;
  await p.playing(30000);
});
await step('reach the end and start again', async () => {
  await p.host.page.evaluate(() => {
    const el = document.getElementById('seek');
    el.value = 9930;
    el.dispatchEvent(new Event('input'));
    el.dispatchEvent(new Event('change'));
  });
  await sleep(500);
  await p.playing(20000);
  await sleep(9000);
  const s = await p.both();
  if (s.some((x) => x.want || x.t < 719)) throw new Error(JSON.stringify(s));
  await p.guest.page.evaluate(() => document.getElementById('toggle').click());
  await p.playing(20000);
  if ((await p.guest.state()).t > 20) throw new Error('did not restart');
});
say('browser messages', JSON.stringify([p.host.errors, p.guest.errors]));
await p.close();
server.stop();
process.exit(failed ? 1 : 0);
