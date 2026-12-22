import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function fixture() {
  let now = 1000;
  const messages = [], sends = [], handlers = {}, timers = new Map();
  const game = { world: { name: 'OLD', blocks: [[{ type: 'AIR' }]] },
    me: { pos: { x: 32, y: 10 }, vel: { x: 0, y: 1 }, isGrounded: false } };
  const Neo = { version: 'test', clone: v => JSON.parse(JSON.stringify(v)), patch() {},
    game: { read: () => game }, player: { state: { inventoryReady: true, inventory: { SEED: 4 } } },
    net: { onMessage: f => messages.push(f), onSend: f => sends.push(f), position: null } };
  const ctx = vm.createContext({ Neo, console,
    Date: class extends Date { static now() { return now; } },
    setInterval: f => { timers.set(1, f); return 1; }, clearInterval: id => timers.delete(id),
    addEventListener: (type, fn) => { (handlers[type] ||= []).push(fn); }
  });
  vm.runInContext(fs.readFileSync(new URL('../src/session-recorder.js', import.meta.url), 'utf8'), ctx);
  return { Neo, game, timers,
    msg: msg => messages.forEach(f => f(msg)),
    send: msg => sends.forEach(f => f(msg)),
    key: (type, extra = {}) => (handlers[type] || []).forEach(f => f({
      code: 'Space', target: { tagName: 'CANVAS' }, isTrusted: true, ...extra
    })),
    tick: (ms = 100) => { now += ms; Neo.recorder.sample(); } };
}

test('recorder is inert until armed and starts exactly at the next world entry', () => {
  const r = fixture();
  r.msg({ type: 'world_joined', worldName: 'TEST' });
  assert.equal(r.Neo.recorder.report(), null);
  r.Neo.recorder.arm();
  assert.equal(r.Neo.recorder.status().armed, true);
  r.msg({ type: 'world_joined', worldName: 'TEST', token: 'SECRET',
    inventory: [{ type: 'SEED', count: 4, token: 'SECRET' }] });
  assert.equal(r.Neo.recorder.status().recording, true);
  r.tick();
  assert.equal(r.Neo.recorder.report().map, null, 'old React world is not captured');
  r.game.world = { name: 'TEST', blocks: [[{ type: 'WOODEN_PLATFORM', owner: 'SECRET' }]] };
  r.tick();
  const report = r.Neo.recorder.report();
  assert.equal(report.events[0].t, 0);
  assert.equal(report.map[0][0].type, 'WOODEN_PLATFORM');
  assert.equal(report.samples.length, 1);
  assert.equal(JSON.stringify(report).includes('SECRET'), false);
  report.map[0][0].type = 'CHANGED';
  assert.equal(r.Neo.recorder.report().map[0][0].type, 'WOODEN_PLATFORM');
});

test('records actions and confirmations but not chat, tokens, or typed text', () => {
  const r = fixture();
  r.Neo.recorder.arm(); r.msg({ type: 'world_joined', worldName: 'OLD' });
  r.send({ type: 'chat', message: 'SECRET' });
  r.send({ type: 'block_update', x: 2, y: 3, action: 'plant', token: 'SECRET',
    block: { type: 'TREE', meta: { seedItemId: 'SEED', private: 'SECRET' } } });
  r.msg({ type: 'block_ack', accepted: true, x: 2, y: 3, token: 'SECRET' });
  r.key('keydown', { target: { tagName: 'INPUT' } });
  r.key('keydown');
  r.key('keydown', { repeat: true });
  r.key('keyup', { target: { tagName: 'INPUT' } });
  r.tick();
  const report = r.Neo.recorder.report();
  assert.equal(report.events.filter(e => e.direction === 'out').length, 1);
  assert.equal(report.events.find(e => e.type === 'block_update').action, 'plant');
  assert.equal(report.events.find(e => e.type === 'block_ack').accepted, true);
  assert.equal(report.events.filter(e => e.type === 'keydown').length, 1);
  assert.equal(report.samples[0].keys.length, 0);
  assert.equal(JSON.stringify(report).includes('SECRET'), false);
});

test('stops on world change and preserves the previous trace until a newly armed entry', () => {
  const r = fixture();
  r.Neo.recorder.arm(); r.msg({ type: 'world_joined', worldName: 'OLD' }); r.tick();
  r.msg({ type: 'world_joined', worldName: 'NEXT' });
  const report = JSON.stringify(r.Neo.recorder.report());
  r.tick(); r.send({ type: 'punch', x: 5 });
  assert.equal(JSON.stringify(r.Neo.recorder.report()), report);
  assert.equal(r.timers.size, 0);
  r.Neo.recorder.arm();
  assert.equal(JSON.stringify(r.Neo.recorder.report()), report);
  r.msg({ type: 'world_joined', worldName: 'NEXT' });
  assert.equal(r.Neo.recorder.report().world, 'NEXT');
});

test('recording has a hard time and event limit', () => {
  const r = fixture();
  r.Neo.recorder.arm(); r.msg({ type: 'world_joined', worldName: 'OLD' });
  r.tick(900000);
  assert.equal(r.Neo.recorder.status().recording, false);
  r.Neo.recorder.arm(); r.msg({ type: 'world_joined', worldName: 'OLD' });
  for (let i = 0; i < 12002; i++) r.send({ type: 'punch', x: 1, y: 2 });
  assert.equal(r.Neo.recorder.status().recording, false);
  assert.equal(r.Neo.recorder.report().events.length, 12000);
});
