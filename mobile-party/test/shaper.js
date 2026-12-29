// A pretend mobile network between two browsers on one machine: delay, loss and a speed limit.
import dgram from 'node:dgram';

export class Shaper {
  constructor(options) {
    this.dirs = { host: { ...options }, guest: { ...options } }; // keyed by sender
    this.free = { host: 0, guest: 0 };
    this.last = { host: 0, guest: 0 };
    this.sockets = [];
    this.bytes = { host: 0, guest: 0 };
    this.cut = false;
  }

  set(options, who = ['host', 'guest']) { for (const w of [].concat(who)) Object.assign(this.dirs[w], options); }

  pass(from, size, deliver) {
    const { delay = 0, jitter = 0, loss = 0, mbps = 1000, queue = 250 } = this.dirs[from];
    if (this.cut || Math.random() < loss) return;
    const now = performance.now();
    const start = Math.max(now, this.free[from]);
    if (start - now > queue) return; // router queue is full
    this.free[from] = start + (size * 8) / (mbps * 1000);
    this.bytes[from] += size;
    // Delay varies but packets keep their order, as on a real radio link.
    const due = Math.max(this.last[from], this.free[from] + delay + Math.random() * jitter);
    this.last[from] = due;
    setTimeout(deliver, due - now);
  }

  // `receiver` is told about this candidate, so its packets reach `owner` through us.
  async wrap(candidate, receiver) {
    const f = candidate.split(' ');
    if (f[2].toLowerCase() !== 'udp' || !/^[\d.]+$/.test(f[4])) return null;
    const target = { ip: f[4], port: Number(f[5]) };
    const owner = receiver === 'host' ? 'guest' : 'host';
    const front = dgram.createSocket('udp4');
    this.sockets.push(front);
    const nat = new Map();
    front.on('message', (msg, src) => {
      const key = `${src.address}:${src.port}`;
      let back = nat.get(key);
      if (!back) {
        nat.set(key, (back = dgram.createSocket('udp4')));
        this.sockets.push(back);
        back.on('message', (reply) => this.pass(owner, reply.length, () => this.out(front, reply, src.port, src.address)));
      }
      this.pass(receiver, msg.length, () => this.out(back, msg, target.port, target.ip));
    });
    await new Promise((resolve) => front.bind(0, '127.0.0.1', resolve));
    f[4] = '127.0.0.1';
    f[5] = String(front.address().port);
    return f.join(' ');
  }

  out(socket, msg, port, ip) { try { socket.send(msg, port, ip); } catch { /* closed */ } }
  close() { for (const s of this.sockets) { try { s.close(); } catch { /* closed */ } } }
}
