// Host side: reads the pieces the guest asks for straight from the local file.
export const CHUNK = 256 * 1024;
const PIECE = 32 * 1024;
const HIGH_WATER = 64 * 1024; // per lane; small, so a seek is not stuck behind old data

export class Sender {
  constructor(peer, onError) {
    this.peer = peer;
    this.onError = onError;
    this.queue = [];
    this.file = null;
    this.sent = 0;
    peer.addEventListener('up', () => { this.queue = []; this.run = {}; });
    peer.addEventListener('down', () => { this.queue = []; this.run = {}; });
  }

  get({ list, drop }) {
    if (!this.file || !Array.isArray(list)) return;
    if (drop && this.queue.length) {
      this.peer.send({ t: 'dropped', list: this.queue });
      this.queue = [];
    }
    const last = Math.ceil(this.file.size / CHUNK);
    this.queue.push(...list.filter((i) => Number.isInteger(i) && i >= 0 && i < last));
    this.pump();
  }

  async pump() {
    const run = (this.run ??= {});
    if (this.pumping === run) return;
    this.pumping = run;
    try {
      let next = null;
      while (this.run === run && (next || this.queue.length)) {
        const job = next ?? this.read(this.queue.shift());
        next = null;
        const bytes = await job.bytes;
        // Read one ahead so the disk never holds up the network.
        if (this.run === run && this.queue.length) {
          next = this.read(this.queue.shift());
          next.bytes.catch(() => {});
        }
        for (let at = 0; at < bytes.byteLength; at += PIECE) {
          const lane = await this.lane(run);
          if (!lane) return;
          const part = bytes.subarray(at, at + PIECE);
          const packet = new Uint8Array(8 + part.length);
          const view = new DataView(packet.buffer);
          view.setUint32(0, job.index);
          view.setUint32(4, at);
          packet.set(part, 8);
          lane.send(packet);
          this.sent += part.length;
        }
      }
    } catch (err) {
      if (this.run === run) this.onError(err);
    } finally {
      if (this.pumping === run) this.pumping = null;
    }
  }

  read(index) {
    const start = index * CHUNK;
    const bytes = this.file.slice(start, start + CHUNK).arrayBuffer().then((b) => new Uint8Array(b));
    return { index, bytes };
  }

  async lane(run) {
    while (this.run === run) {
      const lane = this.peer.idleLane();
      if (lane && lane.bufferedAmount < HIGH_WATER) return lane;
      await new Promise((resolve) => {
        const done = () => { clearTimeout(timer); this.peer.removeEventListener('drain', done); resolve(); };
        const timer = setTimeout(done, 500);
        this.peer.addEventListener('drain', done);
      });
    }
    return null;
  }
}
