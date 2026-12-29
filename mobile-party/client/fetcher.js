// Guest side: decides which pieces to ask for, and answers the video player's reads.
import { CHUNK } from './sender.js';
import { MemoryStore } from './store.js';

const MIN_WINDOW = 3;
const MAX_WINDOW = 48;
const LOST_MS = 8000;
const MAX_READ = 1024 * 1024;

export class Fetcher {
  constructor(size, store, send) {
    this.size = size;
    this.total = Math.ceil(size / CHUNK);
    this.store = store;
    this.send = send;
    this.have = new Set(store.have); // pieces kept from before a reload
    this.asked = new Map(); // piece -> when we asked or last heard about it
    this.partial = new Map();
    this.waiters = new Map();
    this.head = 0;
    this.lastRead = 0;
    this.rate = 0; // bytes per second
    this.received = 0;
    this.samples = [];
    this.online = false;
    this.limit = Infinity; // pieces to keep ahead, set during a call to leave it room
  }

  length(index) { return Math.min(CHUNK, this.size - index * CHUNK); }

  linkUp() {
    this.asked.clear();
    this.partial.clear();
    this.samples = [];
    this.online = true;
    this.fill();
  }

  linkDown() {
    this.online = false;
    this.asked.clear();
    this.partial.clear();
  }

  dropped(list) {
    for (const i of list) this.asked.delete(i);
    this.fill();
  }

  // One lane can die while the rest carry on. Ask again for whatever it was holding.
  sweep() {
    const now = Date.now();
    let lost = false;
    for (const [i, at] of this.asked) {
      if (now - at > LOST_MS && now - this.lastPacket < 2000) { this.asked.delete(i); lost = true; }
    }
    if (lost) this.fill(true);
  }

  // About a second and a half of traffic in flight: enough to keep the link full,
  // little enough that a seek is answered quickly.
  window() {
    return Math.max(MIN_WINDOW, Math.min(MAX_WINDOW, Math.ceil((this.rate * 1.5) / CHUNK)));
  }

  fill(urgent = false) {
    if (!this.online || this.closed) return;
    const list = [];
    const want = (i) => {
      if (i < this.total && !this.have.has(i) && !this.asked.has(i) && !list.includes(i)) list.push(i);
    };
    // Newest read first: after a seek, that is the one on screen.
    for (const i of [...this.waiters.keys()].reverse()) want(i);
    const drop = urgent && list.length > 0;
    const room = drop ? this.window() : this.window() - this.asked.size;
    const end = Math.min(this.total, this.head + Math.min(this.store.ahead, this.limit));
    for (let i = this.head; i < end && list.length < room; i++) want(i);
    // Holding back on purpose says nothing about how fast the link is.
    this.paced = end < this.total && list.length < room;
    if (!list.length) return;
    const now = Date.now();
    for (const i of list) this.asked.set(i, now);
    this.send({ t: 'get', list, drop });
  }

  async packet(buffer) {
    if (this.closed || buffer.byteLength <= 8) return;
    const view = new DataView(buffer);
    const index = view.getUint32(0);
    const at = view.getUint32(4);
    const part = new Uint8Array(buffer, 8);
    this.lastPacket = Date.now();
    this.measure(part.length);
    if (index >= this.total || this.have.has(index)) return;
    const length = this.length(index);
    if (at + part.length > length) return;
    let job = this.partial.get(index);
    if (!job) this.partial.set(index, (job = { bytes: new Uint8Array(length), got: 0, seen: new Set() }));
    if (job.seen.has(at)) return; // sent twice after a lane went quiet
    job.seen.add(at);
    job.bytes.set(part, at);
    job.got += part.length;
    this.asked.set(index, Date.now());
    if (job.got < length) return;
    this.partial.delete(index);
    await this.keep(index, job.bytes);
  }

  async keep(index, bytes) {
    try {
      const gone = await this.store.put(index, bytes, this.head);
      for (const i of gone) this.have.delete(i);
    } catch (err) {
      if (this.closed) return;
      this.toMemory(err);
      return;
    }
    this.asked.delete(index);
    this.have.add(index);
    this.waiters.get(index)?.resolve();
    this.waiters.delete(index);
    this.fill();
  }

  // The phone ran out of storage mid-movie. Carry on with a window in memory.
  toMemory(err) {
    if (this.store instanceof MemoryStore) throw err;
    console.warn('switching to memory', err);
    this.store.close();
    this.store = new MemoryStore();
    this.have.clear();
    this.asked.clear();
    this.partial.clear();
    this.fill(true);
  }

  measure(bytes) {
    const now = performance.now();
    this.received += bytes;
    if (this.paced) { this.samples = []; return; }
    // An idle gap says nothing about how fast the link is.
    if (this.lastByte && now - this.lastByte > 1500) this.samples = [];
    this.lastByte = now;
    const last = this.samples.at(-1);
    if (last && now - last.at < 100) last.bytes += bytes;
    else this.samples.push({ at: now, bytes });
    while (this.samples.length > 1 && now - this.samples[0].at > 4000) this.samples.shift();
    const span = now - this.samples[0].at;
    if (span > 400) this.rate = (this.samples.reduce((sum, s) => sum + s.bytes, 0) * 1000) / span;
  }

  wait(index) {
    let waiter = this.waiters.get(index);
    if (!waiter) {
      waiter = {};
      waiter.promise = new Promise((resolve, reject) => Object.assign(waiter, { resolve, reject }));
      waiter.promise.catch(() => {});
      this.waiters.set(index, waiter);
    }
    return waiter.promise;
  }

  // Answers one byte-range read with whatever is on hand from `start`, waiting only for the first piece.
  async read(start, end = this.size - 1) {
    if (start >= this.size || start < 0) throw new Error('Out of range');
    const first = Math.floor(start / CHUNK);
    this.head = first;
    const turn = (this.turn = (this.turn ?? 0) + 1);
    for (let tries = 0; ; tries++) {
      if (!this.have.has(first)) {
        const ready = this.wait(first);
        this.fill(!this.asked.has(first));
        await ready;
      }
      let last = first;
      const stop = Math.min(end, start + MAX_READ - 1);
      while (last < Math.floor(stop / CHUNK) && this.have.has(last + 1)) last++;
      const to = Math.min(stop, (last + 1) * CHUNK - 1, this.size - 1);
      try {
        const bytes = await this.store.read(start, to - start + 1);
        // A read abandoned by a seek can finish late; it must not move our idea of the playhead.
        if (turn === this.turn) this.lastRead = to + 1;
        this.fill();
        return { start, end: to, bytes };
      } catch (err) {
        if (this.closed || tries > 3) throw err;
        this.have.delete(first);
      }
    }
  }

  // Bytes already here, directly after the last thing the player read.
  bytesAhead() {
    let i = Math.floor(this.lastRead / CHUNK);
    const from = i;
    while (this.have.has(i)) i++;
    if (i === from) return 0;
    return Math.max(0, Math.min(this.size, i * CHUNK) - this.lastRead);
  }

  get complete() { return this.have.size === this.total; }

  async close(keep) {
    this.closed = true;
    for (const waiter of this.waiters.values()) waiter.reject(new Error('Closed'));
    this.waiters.clear();
    await this.store.close(keep);
  }
}
