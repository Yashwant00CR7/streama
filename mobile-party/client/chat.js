// Chat between the two phones. Messages go straight to the other phone. Each phone keeps its own
// copy until the room ends, so a reload doesn't lose them.
const MAX = 500;
const KEEP = 300;
export const CHAT = 'streama.chat';

export class Chat extends EventTarget {
  constructor(list, send, room) {
    super();
    this.list = list;
    this.send = send;
    this.unsent = new Map(); // until the other phone confirms them
    this.seen = new Set();
    this.room = room;
    this.log = [];
    this.restore();
  }

  restore() {
    let old;
    try { old = JSON.parse(localStorage.getItem(CHAT)); } catch { /* damaged */ }
    if (old?.room !== this.room || !Array.isArray(old.log)) return;
    this.log = old.log;
    for (const { id, text, mine, waiting } of this.log) {
      const row = this.add(text, mine);
      if (!mine) this.seen.add(id);
      if (!waiting) continue;
      row.classList.add('sending');
      this.unsent.set(id, { text, row });
    }
  }

  save() {
    this.log = this.log.slice(-KEEP);
    try {
      localStorage.setItem(CHAT, JSON.stringify({ room: this.room, log: this.log }));
    } catch { /* full; the chat still works */ }
  }

  post(text) {
    text = text.trim().slice(0, MAX);
    if (!text) return;
    const id = crypto.randomUUID();
    const row = this.add(text, true);
    row.classList.add('sending');
    this.unsent.set(id, { text, row });
    this.told = 0;
    this.log.push({ id, text, mine: true, waiting: true });
    this.save();
    this.send({ t: 'chat', id, text });
  }

  // Says that this person is typing, now and then while they are, and once when they stop.
  typing(on) {
    if (on ? Date.now() - (this.told ?? 0) < 2000 : !this.told) return;
    this.told = on ? Date.now() : 0;
    this.send({ t: 'typing', on });
  }

  // The other person. Fades by itself in case the link drops before they stop.
  theyType(on) {
    clearTimeout(this.quiet);
    if (on) this.quiet = setTimeout(() => this.theyType(false), 5000);
    this.dispatchEvent(new CustomEvent('typing', { detail: on }));
  }

  linkUp() {
    for (const [id, { text }] of this.unsent) this.send({ t: 'chat', id, text });
  }

  message(msg) {
    if (msg.t === 'typing') return this.theyType(!!msg.on);
    if (msg.t === 'got') {
      this.unsent.get(msg.id)?.row.classList.remove('sending');
      if (!this.unsent.delete(msg.id)) return;
      delete this.log.find((m) => m.id === msg.id)?.waiting;
      this.save();
      return;
    }
    this.send({ t: 'got', id: msg.id });
    if (this.seen.has(msg.id)) return; // sent again after a dropped link
    this.seen.add(msg.id);
    const text = String(msg.text).slice(0, MAX);
    this.theyType(false);
    this.log.push({ id: msg.id, text, mine: false });
    this.save();
    this.add(text, false);
    this.dispatchEvent(new CustomEvent('text', { detail: text }));
  }

  add(text, mine) {
    const row = document.createElement('li');
    row.textContent = text;
    row.classList.toggle('mine', mine);
    row.classList.toggle('emoji', /^\p{Extended_Pictographic}\uFE0F?$/u.test(text));
    this.list.append(row);
    this.list.scrollTop = this.list.scrollHeight;
    return row;
  }

  clear() {
    this.theyType(false);
    localStorage.removeItem(CHAT);
    this.log = [];
    this.unsent.clear();
    this.seen.clear();
    this.list.replaceChildren();
  }
}
