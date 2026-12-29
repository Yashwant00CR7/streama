// Connection to the signaling room. Reconnects on its own until the room ends.
const FATAL = {
  4000: 'ended', 4001: 'replaced', 4003: 'denied', 4004: 'ended', 4005: 'expired', 4006: 'busy', 4007: 'declined',
};

const PROBLEMS = {
  401: 'That code isn’t right, or it no longer works.',
  403: 'Only the owner can do this.',
  429: 'Too many attempts. Wait a minute and try again.',
  503: 'No room code has been set up yet.',
};

async function post(path, code, extra) {
  let res;
  try {
    res = await fetch(path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, ...extra }),
    });
  } catch {
    throw new Error('No internet right now. Try again in a moment.');
  }
  if (res.ok) return res.json();
  throw Object.assign(new Error(PROBLEMS[res.status] ?? 'Something went wrong. Try again.'), { status: res.status });
}

export const checkCode = (code) => post('/api/code', code);
export const createRoom = (code) => post('/api/rooms', code);
export const managePeople = (code, change) => post('/api/people', code, change);

export class Room extends EventTarget {
  constructor(id, credential) {
    super();
    this.id = id;
    this.credential = credential; // { token } or { invite }
    this.tries = 0;
    this.closed = false;
    this.onOnline = () => { this.tries = 0; this.reopen(); };
    addEventListener('online', this.onOnline);
    this.open();
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  open() {
    if (this.closed) return;
    clearTimeout(this.retry);
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/api/rooms/${this.id}/ws`);
    this.ws = ws;
    this.heard = Date.now();
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', ...this.credential }));
    ws.onmessage = ({ data }) => {
      this.heard = Date.now();
      if (data === 'pong') return;
      const msg = JSON.parse(data);
      if (msg.t === 'welcome') { this.tries = 0; this.ready = true; }
      if (msg.t === 'admitted') this.credential = { token: msg.token };
      this.emit(msg.t, msg);
    };
    ws.onclose = ({ code }) => {
      if (this.ws !== ws) return;
      this.stopBeat();
      this.ready = false;
      if (FATAL[code]) {
        this.shut();
        this.emit('fatal', FATAL[code]);
        return;
      }
      this.retry = setTimeout(() => this.open(), Math.min(8000, 500 * 2 ** this.tries++));
    };
    this.stopBeat();
    this.beat = setInterval(() => {
      if (Date.now() - this.heard > 45000) return this.reopen();
      if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 20000);
  }

  // Replaces a socket that may be dead without waiting for the browser to notice.
  reopen() {
    if (this.closed) return;
    const old = this.ws;
    this.ready = false;
    this.open();
    old?.close();
  }

  send(msg) {
    if (!this.ready || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  stopBeat() { clearInterval(this.beat); }

  shut() {
    this.closed = true;
    this.ready = false;
    clearTimeout(this.retry);
    this.stopBeat();
    removeEventListener('online', this.onOnline);
    this.ws?.close();
  }
}
