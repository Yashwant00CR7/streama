import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Fetcher } from '../client/fetcher.js';
import { MemoryStore } from '../client/store.js';
import { CHUNK } from '../client/sender.js';

const SIZE = CHUNK * 100 + 500;
const piece = (f, index, at = 0, length = f.length(index)) => {
  const packet = new Uint8Array(8 + length).fill(index % 251, 8);
  const view = new DataView(packet.buffer);
  view.setUint32(0, index);
  view.setUint32(4, at);
  return packet.buffer;
};
const make = (limit) => {
  const sent = [];
  const f = new Fetcher(SIZE, new MemoryStore(limit), (m) => sent.push(m));
  f.linkUp();
  return { f, sent };
};

test('a read waits for its piece and returns the right bytes', async () => {
  const { f } = make();
  const read = f.read(100, 199);
  await f.packet(piece(f, 0));
  const { start, end, bytes } = await read;
  assert.deepEqual([start, end, bytes.length, bytes[0]], [100, 199, 100, 0]);
});

test('a jump asks for the new place first and drops the old queue', async () => {
  const { f, sent } = make();
  f.read(50 * CHUNK).catch(() => {});
  assert.equal(sent.at(-1).list[0], 50);
  assert.equal(sent.at(-1).drop, true);
});

test('a read abandoned by a jump does not move the playhead when it finishes late', async () => {
  const { f } = make();
  const old = f.read(10 * CHUNK);
  const now = f.read(50 * CHUNK);
  await f.packet(piece(f, 50));
  await now;
  await f.packet(piece(f, 51));
  await f.packet(piece(f, 10));
  await old;
  assert.ok(f.bytesAhead() > 0);
});

test('pieces lost with a dead lane are asked for again, and repeats are harmless', async () => {
  const { f, sent } = make();
  await f.packet(piece(f, 0, 0, 1000));
  f.asked.set(0, Date.now() - 9000);
  f.sweep();
  assert.ok(sent.at(-1).list.includes(0));
  await f.packet(piece(f, 0, 0, 1000));
  assert.equal(f.have.has(0), false);
  await f.packet(piece(f, 0, 1000, CHUNK - 1000));
  assert.equal(f.have.has(0), true);
});

test('the short last piece and out-of-range reads', async () => {
  const { f } = make();
  const read = f.read(100 * CHUNK);
  await f.packet(piece(f, 100));
  assert.equal((await read).bytes.length, 500);
  await assert.rejects(f.read(SIZE));
});

test('memory stays bounded and keeps what is just ahead', async () => {
  const { f } = make(10);
  f.head = 20;
  for (let i = 15; i < 35; i++) await f.packet(piece(f, i));
  assert.equal(f.have.size, 10);
  assert.ok([20, 21, 22, 23].every((i) => f.have.has(i)));
});
