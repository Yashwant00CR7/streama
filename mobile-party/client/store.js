// Where the guest keeps pieces. Disk holds the whole movie, so going back never
// downloads twice. Memory is the fallback and keeps a window around the playhead.
import { CHUNK } from './sender.js';

const MEMORY_CHUNKS = 640; // 160 MB

const fileName = (movie) => `movie-${movie}.part`;

export async function openStore(movie, size) {
  try {
    await clearDisk(movie);
    const root = await navigator.storage.getDirectory();
    // A movie that is already partly here has its space set aside.
    const known = await root.getFileHandle(fileName(movie)).catch(() => null);
    const { quota = 0, usage = 0 } = await navigator.storage.estimate();
    if (known || quota - usage > size * 1.05) return await DiskStore.open(movie, size);
  } catch (err) {
    console.warn('disk storage unavailable', err);
  }
  return new MemoryStore();
}

// Deletes stored movies, except the one named.
export async function clearDisk(except) {
  try {
    const root = await navigator.storage.getDirectory();
    for await (const name of root.keys()) {
      if (name === fileName(except)) continue;
      await root.removeEntry(name).catch(() => {}); // in use by another tab
    }
  } catch { /* no private storage */ }
}

class DiskStore {
  static async open(movie, size) {
    const store = new DiskStore();
    store.ahead = Infinity;
    store.jobs = new Map();
    store.seq = 0;
    store.worker = new Worker('/store-worker.js');
    store.worker.onmessage = ({ data }) => {
      const job = store.jobs.get(data.id);
      store.jobs.delete(data.id);
      if (data.error) job.reject(new Error(data.error));
      else job.resolve(data.bytes);
    };
    try {
      const marks = new Uint8Array(await store.call({
        op: 'open', name: fileName(movie), size, total: Math.ceil(size / CHUNK),
      }));
      store.have = [...marks.keys()].filter((i) => marks[i]);
    } catch (err) {
      store.worker.terminate();
      throw err;
    }
    return store;
  }

  call(msg, transfer = []) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      this.worker.postMessage({ ...msg, id }, transfer);
    });
  }

  async put(index, bytes) {
    await this.call({ op: 'write', index, at: index * CHUNK, bytes: bytes.buffer }, [bytes.buffer]);
    return [];
  }

  async read(start, length) {
    return new Uint8Array(await this.call({ op: 'read', at: start, length }));
  }

  async close(keep = false) {
    try { await this.call({ op: 'close', keep }); } catch { /* already closed */ }
    this.worker.terminate();
    if (!keep) await clearDisk();
  }
}

export class MemoryStore {
  constructor(limit = MEMORY_CHUNKS) {
    this.limit = limit;
    this.ahead = Math.floor(limit * 0.75);
    this.chunks = new Map();
  }

  // Returns the pieces it had to forget.
  async put(index, bytes, head) {
    this.chunks.set(index, bytes);
    const gone = [];
    while (this.chunks.size > this.limit) {
      let worst = -1;
      let score = -1;
      for (const i of this.chunks.keys()) {
        if (i === index) continue;
        // Anything behind the playhead goes before anything ahead of it.
        const s = i < head ? 1e9 + head - i : i - head;
        if (s > score) { score = s; worst = i; }
      }
      this.chunks.delete(worst);
      gone.push(worst);
    }
    return gone;
  }

  async read(start, length) {
    const out = new Uint8Array(length);
    for (let done = 0; done < length;) {
      const pos = start + done;
      const chunk = this.chunks.get(Math.floor(pos / CHUNK));
      if (!chunk) throw new Error('Piece was forgotten');
      const from = pos % CHUNK;
      const part = chunk.subarray(from, Math.min(chunk.length, from + length - done));
      out.set(part, done);
      done += part.length;
    }
    return out;
  }

  async close() { this.chunks.clear(); }
}
