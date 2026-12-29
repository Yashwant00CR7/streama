// Keeps both players on one timeline. The host owns the state; either person can change it.
// Movie position is always "pos at host-clock time `at`", never a stream of play/pause events.
const LEAD_MS = 350;
const HARD_SEEK_S = 1;
const STALL_MS = 500;

export class Sync extends EventTarget {
  /**
   * @param {'host'|'guest'} role
   * @param {HTMLVideoElement} video
   * @param {(msg: object) => void} send
   * @param {(running: boolean) => boolean} buffered whether enough of the movie is on hand
   */
  constructor(role, video, send, buffered) {
    super();
    this.role = role;
    this.video = video;
    this.send = send;
    this.buffered = buffered;
    this.offset = 0; // host clock minus this clock
    this.pings = [];
    this.epoch = -1; // last seek applied to this player
    this.ready = { host: false, guest: false };
    this.linked = false;
    this.state = role === 'host' ? { rev: 0, epoch: 0, want: false, run: false, pos: 0, at: 0 } : null;
    this.off = new AbortController();
    const on = (type, fn) => video.addEventListener(type, fn, { signal: this.off.signal });
    on('pause', () => this.onPause());
    on('loadstart', () => { this.primed = false; });
    for (const type of ['canplay', 'seeked', 'waiting', 'loadedmetadata', 'playing']) on(type, () => this.tick());
    this.timer = setInterval(() => this.tick(), 200);
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  now() { return Date.now() + this.offset; }

  position(s = this.state, now = this.now()) {
    if (!s) return 0;
    const pos = s.run ? s.pos + Math.max(0, now - s.at) / 1000 : s.pos;
    return Math.min(pos, this.duration ?? Infinity);
  }

  // ---- commands from either person ----

  command(a, pos) {
    if (this.role === 'guest') return this.send({ t: 'cmd', a, pos });
    this.hostCommand(a, pos);
  }

  hostCommand(a, pos) {
    const s = this.state;
    const here = this.position();
    if (a === 'play') {
      if (s.want) return;
      if (this.duration && here >= this.duration - 0.3) this.jump(0);
      s.want = true;
    } else if (a === 'pause') {
      if (!s.want) return;
      Object.assign(s, { want: false, run: false, pos: here });
    } else if (a === 'seek' && Number.isFinite(pos)) {
      this.jump(Math.max(0, Math.min(pos, (this.duration ?? Infinity) - 0.1)));
    } else return;
    this.publish();
    this.evaluate();
  }

  jump(pos) {
    Object.assign(this.state, { run: false, pos, epoch: this.state.epoch + 1 });
    this.ready = { host: false, guest: false };
  }

  publish() {
    this.state.rev++;
    this.send({ t: 'state', ...this.state });
    this.emit('change');
    this.tick();
  }

  // Host: run only while both phones have picture and sound ready.
  evaluate() {
    const s = this.state;
    const both = this.linked && this.ready.host && this.ready.guest;
    if (s.want && s.run && !both) {
      let pos = this.position();
      // Go back to where the stalled phone stopped, so nobody misses a line.
      if (this.linked && Number.isFinite(this.stalledAt)) pos = Math.max(pos - 3, Math.min(pos, this.stalledAt));
      Object.assign(s, { run: false, pos });
      this.publish();
    } else if (s.want && !s.run && both) {
      Object.assign(s, { run: true, at: this.now() + LEAD_MS });
      this.publish();
    }
  }

  // ---- messages ----

  message(msg) {
    if (msg.t === 'state' && this.role === 'guest') {
      if (this.state && msg.rev < this.state.rev) return;
      this.state = msg;
      this.reported = null;
      this.emit('change');
      this.tick();
    } else if (msg.t === 'ready' && this.role === 'host') {
      if (msg.epoch !== this.state.epoch) return;
      this.ready.guest = msg.ok;
      this.stalledAt = msg.ok ? NaN : msg.at;
      this.evaluate();
    } else if (msg.t === 'cmd' && this.role === 'host') {
      this.hostCommand(msg.a, msg.pos);
      this.emit('partner', msg.a);
    } else if (msg.t === 'ping') {
      this.send({ t: 'pong', a: msg.a, b: Date.now() });
    } else if (msg.t === 'pong') {
      const now = Date.now();
      this.pings.push({ rtt: now - msg.a, offset: msg.b - (msg.a + now) / 2 });
      if (this.pings.length > 12) this.pings.shift();
      this.best = this.pings.reduce((a, b) => (b.rtt < a.rtt ? b : a));
      if (this.role === 'guest') this.offset = this.best.offset;
    }
  }

  linkUp() {
    this.linked = true;
    this.pings = [];
    this.reported = null;
    if (this.role === 'host') {
      this.ready.guest = false;
      this.send({ t: 'state', ...this.state });
    }
    let n = 0;
    const ping = () => {
      this.send({ t: 'ping', a: Date.now() });
      this.pinger = setTimeout(ping, n++ < 8 ? 250 : 2000);
    };
    clearTimeout(this.pinger);
    ping();
    this.emit('change');
  }

  linkDown() {
    this.linked = false;
    clearTimeout(this.pinger);
    if (this.role === 'host') {
      this.ready.guest = false;
      this.stalledAt = NaN;
      this.evaluate();
    } else if (this.state?.run) {
      this.state = { ...this.state, run: false, pos: this.position() };
    }
    this.emit('change');
    this.tick();
  }

  // ---- this phone's player ----

  onPause() {
    if (this.quiet || this.video.ended || !this.state?.run || this.video.seeking) return;
    if (this.video.error || this.video.readyState < 1) return;
    // Android paused us: the screen locked, a call came in, or the app went to the background.
    this.command('pause');
    this.emit('interrupted');
  }

  pause() {
    if (this.video.paused) return;
    this.quiet = true;
    this.video.pause();
    setTimeout(() => { this.quiet = false; }, 100);
  }

  // Plays a silent moment before we ever say "ready". A loaded movie is no proof that this
  // phone can start it: the browser may demand a tap, or the decoder may need a second.
  async prime() {
    if (this.priming || this.blocked) return;
    this.priming = true;
    const { video } = this;
    const from = video.currentTime;
    const { volume } = video;
    video.volume = 0;
    try {
      await video.play();
      for (let i = 0; i < 100 && video.currentTime < from + 0.05 && !video.paused; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      this.primed = video.currentTime >= from + 0.05;
    } catch (err) {
      if (err.name === 'NotAllowedError') this.block();
    } finally {
      this.pause();
      video.volume = volume;
      if (this.primed) video.currentTime = this.position();
      this.priming = false;
    }
    this.tick();
  }

  block() {
    this.blocked = true;
    this.emit('blocked');
    this.report(false);
  }

  // Must be called from a tap.
  unblock() {
    this.blocked = false;
    this.emit('unblocked');
    this.prime();
  }

  async play() {
    if (this.starting) return;
    this.starting = true;
    try {
      await this.video.play();
    } catch (err) {
      if (err.name === 'NotAllowedError') this.block();
    } finally {
      this.starting = false;
    }
  }

  tick() {
    const { video, state: s } = this;
    if (!s || video.readyState < 1 || this.priming) return this.report(false);
    if (this.role === 'host' && s.run && this.duration && this.position() >= this.duration - 0.05) {
      Object.assign(s, { want: false, run: false, pos: this.duration });
      return this.publish();
    }
    const now = this.now();
    if (s.epoch !== this.epoch) {
      this.epoch = s.epoch;
      this.lowSince = null;
      this.pause();
      video.currentTime = this.position(s, now);
    }
    if (s.run && now >= s.at) {
      if (video.paused && !video.ended) this.play();
      this.steer(video.currentTime - this.position(s, now));
    } else {
      this.pause();
      video.playbackRate = 1;
      this.drift = null;
      if (s.run) {
        clearTimeout(this.starter);
        this.starter = setTimeout(() => this.tick(), Math.max(0, s.at - now));
      } else if (!video.seeking && !video.ended && Math.abs(video.currentTime - s.pos) > 0.3) {
        video.currentTime = s.pos;
      }
    }
    this.report(this.isReady(s));
  }

  steer(drift) {
    const { video } = this;
    if (video.seeking || video.readyState < 3 || video.paused) return;
    this.drift = drift;
    if (Math.abs(drift) > HARD_SEEK_S) {
      if (Date.now() - (this.lastJump ?? 0) < 3000) return;
      this.lastJump = Date.now();
      video.currentTime = this.position() + 0.15;
      return;
    }
    const nudging = video.playbackRate !== 1;
    if (Math.abs(drift) > (nudging ? 0.02 : 0.07)) {
      video.playbackRate = 1 - Math.max(-0.1, Math.min(0.1, drift * 0.4));
    } else {
      video.playbackRate = 1;
    }
  }

  isReady(s) {
    const { video } = this;
    if (video.error || this.blocked) return false;
    const picture = !video.seeking && video.readyState >= 3;
    if (s.run) {
      const moving = video.ended || this.now() < s.at || (!video.paused && video.currentTime !== this.lastTime);
      this.lastTime = video.currentTime;
      if (picture && moving) { this.lowSince = null; return true; }
      // Short dips right after a start or a nudge are normal.
      this.lowSince ??= Date.now();
      return Date.now() - this.lowSince < STALL_MS;
    }
    this.lowSince = null;
    if (picture || video.ended) {
      this.idleSince = null;
      if (!this.buffered()) return false;
      if (this.primed || video.ended) return true;
      this.prime();
      return false;
    }
    // Some phones stop loading a paused video early to save data. Once the bytes are
    // here, let it run; playing makes the browser load the rest.
    if (video.seeking || !this.buffered()) { this.idleSince = null; return false; }
    this.idleSince ??= Date.now();
    return Date.now() - this.idleSince > 3000;
  }

  report(ok) {
    if (this.role === 'host') {
      if (this.ready.host === ok) return;
      this.ready.host = ok;
      if (!ok) this.stalledAt = NaN;
      this.evaluate();
      this.emit('change');
      return;
    }
    const key = `${this.epoch}:${ok}`;
    if (!this.state || !this.linked || this.reported === key) return;
    this.reported = key;
    this.localReady = ok;
    this.send({ t: 'ready', ok, epoch: this.epoch, at: this.video.currentTime });
    this.emit('change');
  }

  close() {
    this.off.abort();
    clearInterval(this.timer);
    clearTimeout(this.pinger);
    clearTimeout(this.starter);
  }
}
