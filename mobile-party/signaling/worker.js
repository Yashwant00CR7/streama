// Private rooms. This service only introduces the two phones to each other.
// Movie bytes, playback commands and file names never pass through it.
import { DurableObject } from 'cloudflare:workers';

const INVITE_MS = 5 * 60 * 1000;
const ROOM_IDLE_MS = 12 * 60 * 60 * 1000;
const MAX_MESSAGE = 64 * 1024;
const MAX_SOCKETS = 8;
const MAX_PEOPLE = 50;
const ROOM_ID = /^[0-9a-f]{32}$/;

// Letters and digits only: chat apps cut links that end in a dash or underscore.
const token = () => crypto.randomUUID().replaceAll('-', '');

// People type codes on phones, so case, spaces and dashes don't matter.
const plain = (code) => String(code ?? '').toLowerCase().replace(/[\s-]/g, '');

// Compares hashes, so the time taken says nothing about how close a guess was.
async function codeMatches(given, wanted) {
  const hash = (text) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(plain(text)));
  const [a, b] = await Promise.all([hash(given), hash(wanted)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

const refusal = (status, text) => ({ refused: new Response(text, { status }) });

// Who may start rooms: the owner, and people the owner gave access to.
// Joining needs an invite link and never a code.
async function identify(request, env, ip) {
  if (!plain(env.ROOM_CODE)) return refusal(503, 'No room code has been set up.');
  if (env.CODE_LIMIT && !(await env.CODE_LIMIT.limit({ key: ip })).success) {
    return refusal(429, 'Too many attempts. Wait a minute.');
  }
  const text = await request.text();
  let body;
  try { body = text.length < 1000 ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (typeof body?.code !== 'string') return refusal(401, 'Wrong code.');
  if (await codeMatches(body.code, env.ROOM_CODE)) return { owner: true, body };
  if (await people(env).allows(plain(body.code))) return { owner: false, body };
  return refusal(401, 'Wrong code.');
}

const people = (env) => env.ACCESS.get(env.ACCESS.idFromName('people'));

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get('cf-connecting-ip') ?? 'local';
    if (env.LIMIT && !(await env.LIMIT.limit({ key: ip })).success) {
      return new Response('Too many attempts. Wait a minute.', { status: 429 });
    }
    const action = request.method === 'POST' && /^\/api\/(code|rooms|people)$/.exec(url.pathname)?.[1];
    if (action) {
      const { refused, owner, body } = await identify(request, env, ip);
      if (refused) return refused;
      const reply = (data) => Response.json(data, { headers: { 'cache-control': 'no-store' } });
      if (action === 'code') return reply({ owner });
      if (action === 'people') {
        if (!owner) return new Response('Only the owner can do this.', { status: 403 });
        let link;
        if (typeof body.add === 'string') link = await people(env).add(body.add);
        if (typeof body.remove === 'string') await people(env).remove(body.remove);
        return reply({ link, people: await people(env).list() });
      }
      const id = token();
      const created = await env.ROOMS.get(env.ROOMS.idFromName(id)).create();
      return reply({ id, ...created });
    }
    const match = url.pathname.match(/^\/api\/rooms\/([^/]+)\/ws$/);
    if (match && ROOM_ID.test(match[1])) {
      if (request.headers.get('upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      if (request.headers.get('origin') !== url.origin) return new Response('Forbidden', { status: 403 });
      return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
    }
    return new Response('Not found', { status: 404 });
  },
};

// People the owner lets start their own rooms. Only hashes of their codes are kept.
export class Access extends DurableObject {
  async hash(code) {
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code)));
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async allows(code) {
    return (await this.ctx.storage.get(`person:${await this.hash(code)}`)) !== undefined;
  }

  async add(name) {
    if ((await this.list()).length >= MAX_PEOPLE) return null;
    const code = token();
    await this.ctx.storage.put(`person:${await this.hash(code)}`, { name: name.trim().slice(0, 40) || 'Someone', added: Date.now() });
    return code;
  }

  async remove(id) { await this.ctx.storage.delete(`person:${id}`); }

  async list() {
    const all = await this.ctx.storage.list({ prefix: 'person:' });
    return [...all].map(([key, { name, added }]) => ({ id: key.slice(7), name, added })).sort((a, b) => a.added - b.added);
  }
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async create() {
    const room = { host: token(), guest: null, invite: token(), inviteExpires: Date.now() + INVITE_MS };
    await this.save(room);
    return { host: room.host, invite: room.invite, inviteExpires: room.inviteExpires };
  }

  async save(room) {
    await this.ctx.storage.put('room', room);
    await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_MS);
  }

  async alarm() {
    if (this.find('host') || this.find('guest')) {
      await this.ctx.storage.setAlarm(Date.now() + ROOM_IDLE_MS);
    } else {
      await this.close();
    }
  }

  async close() {
    for (const ws of this.ctx.getWebSockets()) ws.close(4000, 'ended');
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  fetch() {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response('Room is busy', { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: null });
    return new Response(null, { status: 101, webSocket: client });
  }

  find(role, except) {
    return this.ctx.getWebSockets().find(
      (ws) => ws !== except && ws.readyState === WebSocket.OPEN && ws.deserializeAttachment()?.role === role,
    );
  }

  send(ws, message) {
    try { ws?.send(JSON.stringify(message)); } catch { /* closing */ }
  }

  async seat(ws, role) {
    const old = this.find(role, ws);
    if (old) {
      old.serializeAttachment({ role: null });
      old.close(4001, 'replaced');
    }
    ws.serializeAttachment({ role });
    const other = this.find(role === 'host' ? 'guest' : 'host');
    this.send(ws, { t: 'welcome', role, peer: !!other, ice: await this.iceServers() });
    this.send(other, { t: 'peer', online: true });
    if (role === 'host' && this.find('waiting')) this.send(ws, { t: 'knock' });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return ws.close(4002, 'bad message');
    let msg;
    try { msg = JSON.parse(raw); } catch { return ws.close(4002, 'bad message'); }
    const room = await this.ctx.storage.get('room');
    if (!room) return ws.close(4004, 'gone');
    const { role } = ws.deserializeAttachment() ?? {};

    if (!role) {
      if (msg.t !== 'auth') return ws.close(4003, 'denied');
      if (msg.token && msg.token === room.host) return this.seat(ws, 'host');
      if (msg.token && msg.token === room.guest) return this.seat(ws, 'guest');
      if (msg.invite && msg.invite === room.invite) {
        if (Date.now() > room.inviteExpires) return ws.close(4005, 'expired');
        const waiting = this.find('waiting');
        if (waiting) return ws.close(4006, 'busy');
        ws.serializeAttachment({ role: 'waiting' });
        this.send(ws, { t: 'waiting' });
        this.send(this.find('host'), { t: 'knock' });
        return;
      }
      return ws.close(4003, 'denied');
    }

    if (role === 'waiting') return;

    if (msg.t === 'signal') {
      this.send(this.find(role === 'host' ? 'guest' : 'host'), { t: 'signal', d: msg.d });
    } else if (role === 'host' && msg.t === 'answer') {
      const waiting = this.find('waiting');
      if (!waiting) return this.send(ws, { t: 'knock-gone' });
      // The invite is spent either way, so a link can never admit a second person.
      room.invite = null;
      if (msg.ok) room.guest = token();
      await this.save(room);
      if (!msg.ok) return waiting.close(4007, 'declined');
      this.send(waiting, { t: 'admitted', token: room.guest });
      await this.seat(waiting, 'guest');
    } else if (role === 'host' && msg.t === 'invite') {
      this.find('waiting')?.close(4005, 'expired');
      this.find('guest')?.close(4000, 'ended');
      Object.assign(room, { guest: null, invite: token(), inviteExpires: Date.now() + INVITE_MS });
      await this.save(room);
      this.send(ws, { t: 'invite', invite: room.invite, inviteExpires: room.inviteExpires });
    } else if (role === 'host' && msg.t === 'end') {
      await this.close();
    }
  }

  webSocketClose(ws) {
    const { role } = ws.deserializeAttachment() ?? {};
    try { ws.close(); } catch { /* already closed */ }
    if (role === 'waiting') this.send(this.find('host'), { t: 'knock-gone' });
    if (role === 'host' || role === 'guest') {
      if (!this.find(role, ws)) this.send(this.find(role === 'host' ? 'guest' : 'host'), { t: 'peer', online: false });
    }
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }

  // The relay is optional. Without its two secrets the phones connect directly or not at all.
  async iceServers() {
    const stun = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
    const { TURN_KEY_ID, TURN_KEY_API_TOKEN } = this.env;
    if (!TURN_KEY_ID || !TURN_KEY_API_TOKEN) return stun;
    try {
      const res = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${TURN_KEY_ID}/credentials/generate-ice-servers`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${TURN_KEY_API_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({ ttl: 6 * 60 * 60 }),
          signal: AbortSignal.timeout(4000),
        },
      );
      if (!res.ok) return stun;
      return (await res.json()).iceServers;
    } catch {
      return stun;
    }
  }
}
