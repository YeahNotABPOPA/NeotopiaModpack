import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';

const base = new URL('../', import.meta.url);
function runtime() {
  const events = new Map();
  const intervals = new Map();
  const attrs = new Map();
  let next = 1;
  let now = 10000;
  const document = {
    hidden: false, activeElement: null,
    documentElement: {
      getAttribute: k => attrs.get(k) ?? null,
      setAttribute: (k, v) => attrs.set(k, v)
    },
    addEventListener: (k, fn) => {
      if (!events.has(k)) events.set(k, []);
      events.get(k).push(fn);
    },
    dispatchEvent: e => (events.get(e.type) || []).forEach(fn => fn(e)),
  };
  const ctx = vm.createContext({
    document, console, ArrayBuffer, Uint8Array, DataView,
    Date: class extends Date { static now() { return now; } },
    setInterval: fn => { const id = next++; intervals.set(id, fn); return id; },
    clearInterval: id => intervals.delete(id),
    setTimeout: () => next++,
    CustomEvent: class { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
    KeyboardEvent: class { constructor(type, opts) { this.type = type; Object.assign(this, opts); } },
    addEventListener: document.addEventListener,
    dispatchEvent: document.dispatchEvent,
  });
  const load = name => vm.runInContext(fs.readFileSync(new URL(name, base), 'utf8'), ctx, { filename: name });
  load('src/shared.js');
  return { ctx, load, events, intervals, document, advance: ms => { now += ms; } };
}

test('manifest scripts exist and all extension JS parses', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('manifest.json', base)));
  for (const group of manifest.content_scripts) {
    for (const file of group.js) {
      assert.doesNotThrow(() => new vm.Script(fs.readFileSync(new URL(file, base), 'utf8'), { filename: file }));
    }
  }
  for (const file of ['popup.js', 'background.js']) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(new URL(file, base), 'utf8')));
  }
});

test('farm world painter and standalone HTML editor have been removed', () => {
  const hub = fs.readFileSync(new URL('src/hub.js', base), 'utf8');
  const farm = fs.readFileSync(new URL('src/auto-farm.js', base), 'utf8');
  for (const marker of ['drawMap(', 'nt-map-wrap', 'Import plan', 'Open HTML map']) {
    assert.equal(hub.includes(marker), false, marker);
  }
  assert.equal(farm.includes('function dump('), false);
  assert.equal(farm.includes('function openDump('), false);
});

test('config rejects prototype pollution', () => {
  const r = runtime();
  vm.runInContext(`Neo.save(JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}'))`, r.ctx);
  assert.equal(vm.runInContext('({}).polluted', r.ctx), undefined);
});

test('config repairs invalid module objects and species', () => {
  const { ctx } = runtime();
  ctx.Neo.save({ scanner: { species: [true] }, finder: null, visual: [] });
  assert.equal(ctx.Neo.config.scanner.species.length, 7);
  assert.equal(ctx.Neo.config.finder.length, 2);
  assert.equal(ctx.Neo.config.visual.on, true);
  ctx.Neo.save({ jumpLab: { impulse: 999 } });
  assert.equal(ctx.Neo.config.jumpLab, undefined);
});

test('livePlayer resolves the renderer ref, never a React player-state copy', () => {
  const r = runtime();
  const physical = { uid: 'me', maxHp: 100, pos: { x: 1, y: 2 }, vel: { x: 0, y: -7 } };
  const shown = { uid: 'me', maxHp: 100, pos: { x: 100, y: 200 }, vel: { x: 0, y: 0 } };
  const canvas = { width: 640, height: 480, isConnected: true };
  canvas.__reactFiber$test = {
    memoizedState: { memoizedState: { current: { playerRef: { current: physical } } },
      next: { memoizedState: shown, next: null } }
  };
  r.document.querySelectorAll = () => canvas.isConnected ? [canvas] : [];
  r.ctx.Neo.net = { onMessage() {} };
  r.load('src/game.js');
  assert.equal(r.ctx.Neo.game.read(true).me, shown);
  assert.equal(r.ctx.Neo.game.livePlayer(), physical);
  canvas.isConnected = false;
  assert.equal(r.ctx.Neo.game.livePlayer(), null);
});

test('Alt+B uses physical key with Russian layout and ignores repeats', () => {
  const r = runtime();
  let count = 0;
  r.document.addEventListener('neo-hub-toggle', () => count++);
  const event = { type: 'keydown', code: 'KeyB', key: 'и', altKey: true, preventDefault() {} };
  r.document.dispatchEvent(event);
  r.document.dispatchEvent({ ...event, repeat: true });
  assert.equal(count, 1);
});

function parkourRuntime() {
  const r = runtime();
  const grid = Array.from({ length: 10 }, (_, y) =>
    Array.from({ length: 10 }, () => ({ type: y === 6 ? 'DIRT' : 'AIR' })));
  const me = { pos: { x: 32, y: 166 }, vel: { x: 0, y: 0 }, isGrounded: true };
  r.ctx.Neo.game = { read: () => ({ world: { blocks: grid }, me }) };
  r.ctx.Neo.actions = { stopFishing() {} };
  r.load('src/parkour.js');
  return { ...r, me, grid };
}

test('planner jumps straight up through platforms and drops straight down through them', () => {
  const r = parkourRuntime();
  for (const y of [2, 4]) {
    for (let x = 0; x < 10; x++) r.grid[y][x] = { type: 'WOODEN_PLATFORM' };
  }
  const down = r.ctx.Neo.parkour.plan(r.grid, { x: 1, y: 1 }, { x: 1, y: 3 });
  assert.equal(down.length, 1);
  assert.equal(down[0].drop, true);
  assert.equal(down[0].x, 1);
  const up = r.ctx.Neo.parkour.plan(r.grid, { x: 1, y: 3 }, { x: 1, y: 1 });
  assert.equal(up.length, 1);
  assert.equal(up[0].jump, 1);
  assert.equal(up[0].x, 1);
});

test('platform descent sends a short S press and releases it before the lower landing', () => {
  const r = parkourRuntime(), keys = [];
  for (const y of [2, 4]) {
    for (let x = 0; x < 10; x++) r.grid[y][x] = { type: 'WOODEN_PLATFORM' };
  }
  for (const type of ['keydown', 'keyup']) r.document.addEventListener(type, e => keys.push([type, e.key]));
  r.me.pos = { x: 37, y: 38 };
  r.ctx.Neo.parkour.setGoal(1, 3);
  r.ctx.Neo.parkour.start();
  assert.ok(keys.some(e => e[0] === 'keydown' && e[1] === 's'));
  r.me.isGrounded = false;
  r.me.pos.y = 70;
  r.me.vel.y = 3;
  r.advance(80);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.ok(keys.some(e => e[0] === 'keyup' && e[1] === 's'));
  r.me.pos.y = 102;
  r.me.isGrounded = true;
  r.me.vel.y = 0;
  r.advance(20);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.equal(r.ctx.Neo.parkour.busy(), false);
  assert.equal(keys.filter(e => e[0] === 'keydown' && e[1] === 's').length, 1);
  assert.equal(keys.filter(e => e[0] === 'keydown' && e[1] === 'w').length, 0);
});

test('old platformPass=false does not turn a one-way platform into a wall', () => {
  const r = parkourRuntime();
  r.ctx.Neo.save({ move: { platformPass: false } });
  assert.equal(r.ctx.Neo.config.move.platformPass, undefined);
  // Also resist a legacy caller mutating the config without normalization.
  r.ctx.Neo.config.move.platformPass = false;
  for (let x = 0; x < 10; x++) {
    r.grid[2][x] = { type: 'WOODEN_PLATFORM' };
    r.grid[4][x] = { type: 'WOODEN_PLATFORM' };
  }
  assert.equal(r.ctx.Neo.parkour.plan(r.grid, { x: 1, y: 3 }, { x: 1, y: 1 })[0].jump, 1);
  assert.equal(r.ctx.Neo.parkour.plan(r.grid, { x: 1, y: 1 }, { x: 1, y: 3 })[0].drop, true);
});

test('sealed platform shaft permits vertical travel under a low ceiling, not through stone or hazards', () => {
  const r = parkourRuntime();
  const shaft = Array.from({ length: 6 }, (_, y) =>
    Array.from({ length: 3 }, (_, x) => ({
      type: x !== 1 || y === 0 || y === 5 ? 'DIRT' : y === 2 || y === 4 ? 'WOODEN_PLATFORM' : 'AIR'
    })));
  const up = r.ctx.Neo.parkour.plan(shaft, { x: 1, y: 3 }, { x: 1, y: 1 });
  assert.equal(up.length, 1);
  assert.equal(up[0].jump, 1);
  assert.equal(r.ctx.Neo.parkour.plan(shaft, { x: 1, y: 1 }, { x: 1, y: 3 })[0].drop, true);
  for (const type of ['DIRT', 'LAVA', 'SPIKES']) {
    shaft[2][1] = { type, meta: { isOpen: true } };
    assert.equal(r.ctx.Neo.parkour.plan(shaft, { x: 1, y: 3 }, { x: 1, y: 1 }), null, type);
    assert.equal(r.ctx.Neo.parkour.plan(shaft, { x: 1, y: 1 }, { x: 1, y: 3 }), null, type);
  }
});

test('platform drop waits for a physics response, releases after clearance and bounds missed-frame retries', () => {
  const r = parkourRuntime(), keys = [];
  for (const y of [2, 4]) for (let x = 0; x < 10; x++) r.grid[y][x] = { type: 'WOODEN_PLATFORM' };
  for (const type of ['keydown', 'keyup']) r.document.addEventListener(type, e => keys.push([type, e.key]));
  r.me.pos = { x: 37, y: 38 };
  r.ctx.Neo.parkour.setGoal(1, 3);
  r.ctx.Neo.parkour.start();
  r.advance(80);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.equal(keys.filter(e => e[0] === 'keyup' && e[1] === 's').length, 0,
    'do not release merely because 60 ms passed without a physics frame');
  for (const ms of [180, 160, 260, 160, 260, 160]) {
    r.advance(ms);
    r.document.dispatchEvent({ type: 'neo-tick' });
  }
  assert.equal(keys.filter(e => e[0] === 'keydown' && e[1] === 's').length, 3);
  assert.equal(r.ctx.Neo.parkour.busy(), false);
  assert.match(r.ctx.Neo.parkour.status().error, /drop not acknowledged/);
  assert.equal(keys.filter(e => e[0] === 'keyup' && e[1] === 's').length, 3);
});

test('open entrances and passable farm decorations do not wall off a route', () => {
  const r = parkourRuntime();
  for (const type of ['ENTRANCE', 'ART_CANVAS']) {
    for (let y = 0; y < 6; y++) r.grid[y][4] = { type, meta: { isOpen: true } };
    assert.ok(r.ctx.Neo.parkour.plan(r.grid, { x: 1, y: 5 }, { x: 7, y: 5 }));
    for (let y = 0; y < 6; y++) r.grid[y][4].meta.isOpen = false;
    assert.equal(r.ctx.Neo.parkour.plan(r.grid, { x: 1, y: 5 }, { x: 7, y: 5 }), null);
  }
  for (const type of ['TACKLE_BOX', 'BULLETIN_BOARD', 'PUNCH_JAMMER']) {
    for (let y = 0; y < 6; y++) r.grid[y][4] = { type };
    assert.ok(r.ctx.Neo.parkour.plan(r.grid, { x: 1, y: 5 }, { x: 7, y: 5 }));
  }
});

test('parkour cannot start while master is paused', () => {
  const r = parkourRuntime();
  r.ctx.Neo.save({ master: false });
  r.ctx.Neo.parkour.setGoal(5, 5);
  assert.equal(r.ctx.Neo.parkour.start(), false);
  assert.equal(r.ctx.Neo.parkour.busy(), false);
});

test('master immediately stops parkour and releases keys', () => {
  const r = parkourRuntime();
  const keys = [];
  r.document.addEventListener('keyup', e => keys.push(e.key));
  r.ctx.Neo.parkour.setGoal(5, 5);
  r.ctx.Neo.parkour.start();
  assert.equal(r.ctx.Neo.parkour.busy(), true);
  r.ctx.Neo.save({ master: false });
  assert.equal(r.ctx.Neo.parkour.busy(), false);
  assert.ok(keys.includes('d'));
});

test('replacing a route completes its previous callback exactly once', async () => {
  const r = parkourRuntime();
  const first = [], second = [];
  r.ctx.Neo.parkour.goTo(5, 5, e => first.push(e));
  r.ctx.Neo.parkour.goTo(7, 5, e => second.push(e));
  await Promise.resolve();
  assert.deepEqual(first, ['replaced by a new destination']);
  assert.equal(second.length, 0);
  r.ctx.Neo.parkour.stop();
  await Promise.resolve();
  assert.deepEqual(second, ['stopped']);
});

test('stuck watchdog eventually stops instead of resetting forever', () => {
  const r = parkourRuntime();
  r.ctx.Neo.parkour.setGoal(5, 5);
  r.ctx.Neo.parkour.start();
  for (let i = 0; i < 20 && r.ctx.Neo.parkour.busy(); i++) {
    r.advance(1300);
    r.document.dispatchEvent({ type: 'neo-tick' });
  }
  assert.equal(r.ctx.Neo.parkour.busy(), false);
  assert.match(r.ctx.Neo.parkour.status().error, /stuck/);
});

test('airborne player is not reported as arrived at a distant row', () => {
  const r = parkourRuntime();
  r.ctx.Neo.parkour.setGoal(5, 5);
  r.ctx.Neo.parkour.start();
  r.me.pos = { x: 5 * 32 + 5, y: 2 * 32 };
  r.me.isGrounded = false;
  r.advance(20);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.equal(r.ctx.Neo.parkour.busy(), true);
});

test('second jump leaves a released key state between physics ticks', () => {
  const r = parkourRuntime();
  r.grid[2][2] = { type: 'DIRT' };
  r.me.pos.x = 5;
  const keys = [];
  for (const type of ['keydown', 'keyup']) {
    r.document.addEventListener(type, e => { if (e.key === 'w') keys.push(type); });
  }
  r.ctx.Neo.parkour.setGoal(2, 1);
  r.ctx.Neo.parkour.start();
  assert.equal(r.ctx.Neo.parkour.path()[0].jump, 2, JSON.stringify(r.ctx.Neo.parkour.path()));
  r.me.pos.x = 37;
  r.advance(20);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.deepEqual(keys, ['keydown']);
  r.me.isGrounded = false;
  r.me.vel.y = -3;
  r.advance(150);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.deepEqual(keys, ['keydown'], 'do not cut the initial jump before the apex');
  r.me.vel.y = -0.5;
  r.advance(150);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.deepEqual(keys, ['keydown', 'keyup']);
  r.advance(40);
  r.document.dispatchEvent({ type: 'neo-tick' });
  assert.deepEqual(keys, ['keydown', 'keyup', 'keydown']);
});

function networkRuntime() {
  const r = runtime();
  class Socket {
    static OPEN = 1; static CLOSED = 3; static CLOSING = 2; static CONNECTING = 0;
    readyState = 1;
    listeners = {};
    sent = [];
    addEventListener(k, fn) { this.listeners[k] = fn; }
    send(data) { this.sent.push(data); }
    receive(data) { this.listeners.message({ data }); }
  }
  r.ctx.WebSocket = Socket;
  r.load('src/net.js');
  const ws = new r.ctx.WebSocket('wss://game.playneotopia.com/ws/master');
  return { ...r, ws };
}

test('passive outgoing JSON subscribers observe client sends without altering the wire', () => {
  const r = networkRuntime(), messages = [];
  r.ctx.Neo.net.onSend(() => { throw new Error('broken observer'); });
  const unsubscribe = r.ctx.Neo.net.onSend(msg => messages.push(msg));
  const packet = JSON.stringify({ type: 'punch', x: 2, y: 3 });
  r.ws.send(packet);
  assert.equal(r.ws.sent[0], packet);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].type, 'punch');
  unsubscribe();
  r.ws.send(packet);
  assert.equal(messages.length, 1);
  assert.equal(r.ws.sent.length, 2);
});

test('network hook only matches the game domain, not suffix lookalikes', () => {
  const r = networkRuntime();
  assert.equal(r.ctx.Neo.net.isGameUrl('wss://game.playneotopia.com/ws/master'), true);
  assert.equal(r.ctx.Neo.net.isGameUrl('wss://evilplayneotopia.com/ws/master'), false);
  assert.equal(r.ctx.Neo.net.isGameUrl('wss://playneotopia.com.attacker.test/ws/master'), false);
});

test('binary correction is decoded big-endian, including sliced views', () => {
  const r = networkRuntime();
  const messages = [];
  r.ctx.Neo.net.onMessage(m => messages.push(m));
  const buf = new Uint8Array(20);
  const dv = new DataView(buf.buffer, 4, 9);
  dv.setUint8(0, 6); dv.setFloat32(1, 123.5); dv.setFloat32(5, 456.25);
  r.ws.receive(buf.subarray(4, 13));
  assert.equal(messages[0].type, 'position_correction');
  assert.equal(messages[0].pos.x, 123.5);
  assert.equal(messages[0].pos.y, 456.25);
  assert.equal(r.ctx.Neo.net.position, null);
  r.ws.receive(new Uint8Array([6, 0]));
  assert.equal(messages.length, 1);
});

test('outgoing position remains unchanged and updates local snapshot', () => {
  const r = networkRuntime();
  const buf = new ArrayBuffer(24);
  const dv = new DataView(buf);
  dv.setUint8(0, 1); dv.setFloat32(7, 100); dv.setFloat32(11, 200);
  dv.setInt16(15, 5); dv.setInt16(17, -8);
  const original = Buffer.from(buf).toString('hex');
  r.ws.send(buf);
  assert.equal(Buffer.from(r.ws.sent[0]).toString('hex'), original);
  assert.equal(r.ctx.Neo.net.position.x, 100);
  assert.equal(r.ctx.Neo.net.velocity.y, -8);
});

test('pickup guard filters automatic client requests and explicit extension pickups only', () => {
  const r = networkRuntime();
  r.ctx.Neo.net.pickupGuard = id => id !== 'stored-seeds';
  r.ws.send(JSON.stringify({ type: 'pickup_item', id: 'stored-seeds' }));
  assert.equal(r.ctx.Neo.net.send({ type: 'pickup_item', id: 'stored-seeds' }), false);
  assert.equal(r.ws.sent.length, 0);
  r.ws.send(JSON.stringify({ type: 'pickup_item', id: 'field-blocks' }));
  r.ws.send(JSON.stringify({ type: 'position', pos: { x: 1, y: 2 } }));
  assert.equal(r.ws.sent.length, 2);
  r.ctx.Neo.net.pickupGuard = null;
  r.ws.send(JSON.stringify({ type: 'pickup_item', id: 'stored-seeds' }));
  assert.equal(r.ws.sent.length, 3);
});

test('inventory follows block acknowledgements, delta pickups and inventory versions', () => {
  const r = networkRuntime();
  r.ctx.Neo.game = { read: () => ({ me: null }) };
  r.load('src/player.js');
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryVersion: 10,
    inventory: [{ type: 'WOODEN_PLATFORM', count: 10 }] }));
  r.ws.receive(JSON.stringify({ type: 'block_ack', inventoryVersion: 11,
    inventory: [{ type: 'WOODEN_PLATFORM', count: 9 }] }));
  assert.equal(r.ctx.Neo.player.count('WOODEN_PLATFORM'), 9);
  r.ws.receive(JSON.stringify({ type: 'pickup_ack', opId: 'pick1', inventoryVersion: 12,
    itemType: 'WOODEN_PLATFORM_SEED', count: 3 }));
  r.ws.receive(JSON.stringify({ type: 'pickup_ack', opId: 'pick1', inventoryVersion: 12,
    itemType: 'WOODEN_PLATFORM_SEED', count: 3 }));
  assert.equal(r.ctx.Neo.player.count('WOODEN_PLATFORM_SEED'), 3);
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryVersion: 10,
    inventory: [{ type: 'WOODEN_PLATFORM', count: 10 }] }));
  assert.equal(r.ctx.Neo.player.count('WOODEN_PLATFORM'), 9);
  assert.equal(r.ctx.Neo.player.count('WOODEN_PLATFORM_SEED'), 3);
});

test('wire patches confirm dropping 73 seeds, picking them back up and planting', () => {
  const r = networkRuntime();
  r.ctx.Neo.game = { read: () => ({ me: null }) };
  r.load('src/player.js');
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 1, inventoryVersion: 10,
    inventory: [{ type: 'FIST', count: 1 }, { type: 'LAVA_SEED', count: 73 }] }));
  assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 73);
  r.ws.receive(JSON.stringify({ type: 'drop_ack', opId: 'drop73', inventoryWireId: 2,
    inventoryVersion: 11, itemType: 'LAVA_SEED', count: 73,
    inventoryPatch: { base: 1, length: 1, changes: [] } }));
  assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 0);
  r.ws.receive(JSON.stringify({ type: 'pickup_ack', opId: 'pick73', inventoryWireId: 3,
    inventoryVersion: 12, itemType: 'LAVA_SEED', count: 73,
    inventoryPatch: { base: 2, length: 2, changes: [[1, { type: 'LAVA_SEED', count: 73 }]] } }));
  assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 73, 'do not apply the pickup count twice');
  r.ws.receive(JSON.stringify({ type: 'block_ack', opId: 'plant1', inventoryWireId: 4,
    inventoryVersion: 13, inventoryPatch: {
      base: 3, length: 2, changes: [[1, { type: 'LAVA_SEED', count: 72 }]]
    } }));
  assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 72);
  assert.equal(r.ctx.Neo.player.snapshot().inventoryReady, true);
});

test('inventory baseline advances on every message type and is isolated from subscribers', () => {
  const r = networkRuntime(), messages = [];
  r.ctx.Neo.net.onMessage(m => messages.push(m));
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 1,
    inventory: [{ type: 'LAVA_SEED', count: 73, meta: { label: 'original' } }] }));
  messages[0].inventory[0].count = 999;
  messages[0].inventory[0].meta.label = 'mutated';
  r.ws.receive(JSON.stringify({ type: 'some_ack', inventoryWireId: 2,
    inventoryPatch: { base: 1, length: 1, changes: [] } }));
  assert.equal(messages[1].inventory[0].count, 73);
  assert.equal(messages[1].inventory[0].meta.label, 'original');
  r.ws.receive(JSON.stringify({ type: 'drop_ack', inventoryWireId: 3,
    inventoryPatch: { base: 2, length: 0, changes: [] } }));
  assert.equal(messages[2].inventory.length, 0);
});

test('invalid or missing inventory baseline never fabricates confirmation and can recover', () => {
  const r = networkRuntime(), messages = [];
  r.ctx.Neo.game = { read: () => ({ me: null }) };
  r.load('src/player.js');
  r.ctx.Neo.net.onMessage(m => messages.push(m));
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryVersion: 1,
    inventory: [{ type: 'LAVA_SEED', count: 73 }] }));
  r.ws.receive(JSON.stringify({ type: 'drop_ack', inventoryWireId: 2, inventoryVersion: 2,
    inventoryPatch: { base: 1, length: 0, changes: [] } }));
  assert.match(messages.at(-1).inventoryDecodeError, /baseline/);
  assert.equal(messages.at(-1).inventory, undefined);
  assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 73, 'do not guess a debit');
  assert.equal(r.ctx.Neo.player.snapshot().inventoryReady, false);
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 8,
    inventoryVersion: 3, inventory: [] }));
  assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 0);
  assert.equal(r.ctx.Neo.player.snapshot().inventoryReady, true);
});

test('wire inventory is per socket, and world join resets revisions', () => {
  const r = networkRuntime(), messages = [];
  r.ctx.Neo.net.onMessage(m => messages.push(m));
  const second = new r.ctx.WebSocket('wss://game.playneotopia.com/ws/world');
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 1,
    inventory: [{ type: 'LAVA_SEED', count: 73 }] }));
  second.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 1,
    inventory: [{ type: 'LAVA_SEED', count: 2 }] }));
  r.ws.receive(JSON.stringify({ type: 'drop_ack', inventoryWireId: 2,
    inventoryPatch: { base: 1, length: 1, changes: [] } }));
  assert.equal(messages.at(-1).inventory[0].count, 73);
  second.receive(JSON.stringify({ type: 'world_joined', inventoryWireId: 1, inventory: [] }));
  second.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 2,
    inventoryPatch: { base: 1, length: 0, changes: [] } }));
  assert.equal(messages.at(-1).inventory.length, 0);
  assert.equal(messages.at(-1).inventoryDecodeError, undefined);
});

test('malformed wire patches are rejected without overwriting the last known counts', () => {
  const cases = [
    { base: 99, length: 1, changes: [] },
    { base: 1, length: 401, changes: [] },
    { base: 1, length: 1, changes: [[0, { type: 'LAVA_SEED', count: 0 }], [0, { type: 'FIST', count: 1 }]] },
    { base: 1, length: 3, changes: [[2, { type: 'FIST', count: 1 }]] }
  ];
  for (const inventoryPatch of cases) {
    const r = networkRuntime();
    r.ctx.Neo.game = { read: () => ({ me: null }) };
    r.load('src/player.js');
    r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 1,
      inventory: [{ type: 'LAVA_SEED', count: 73 }] }));
    r.ws.receive(JSON.stringify({ type: 'drop_ack', inventoryWireId: 2, inventoryPatch }));
    assert.equal(r.ctx.Neo.net.stats.inventoryErrors, 1);
    assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 73);
    assert.equal(r.ctx.Neo.player.snapshot().inventoryReady, false);
  }
});

test('entering another world accepts its fresh lower inventory version', () => {
  const r = networkRuntime();
  r.ctx.Neo.game = { read: () => ({ me: null }) };
  r.load('src/player.js');
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 7, inventoryVersion: 90,
    inventory: [{ type: 'LAVA_SEED', count: 73 }] }));
  r.ws.receive(JSON.stringify({ type: 'world_joined', worldName: 'OTHER' }));
  assert.equal(r.ctx.Neo.player.snapshot().inventoryReady, false);
  r.ws.receive(JSON.stringify({ type: 'inventory_snapshot', inventoryWireId: 1, inventoryVersion: 1,
    inventory: [{ type: 'LAVA_SEED', count: 2 }] }));
  assert.equal(r.ctx.Neo.player.count('LAVA_SEED'), 2);
  assert.equal(r.ctx.Neo.player.snapshot().inventoryReady, true);
});

test('precise barn drops stay nearby and placing preserves existing background', () => {
  const r = networkRuntime();
  const rows = Array.from({ length: 5 }, () => Array.from({ length: 5 }, () =>
    ({ type: 'AIR', backgroundType: 'CAVE_BG', waterType: 'AIR' })));
  r.ctx.Neo.game = { read: () => ({ world: { blocks: rows },
    me: { pos: { x: 32, y: 32 } } }) };
  r.load('src/actions.js');
  assert.equal(r.ctx.Neo.actions.drop('WOODEN_PLATFORM', 3, { x: 40, y: 40 }), true);
  assert.equal(JSON.parse(r.ws.sent[0]).pos.x, 40);
  assert.equal(r.ctx.Neo.actions.drop('WOODEN_PLATFORM', 3, { x: 500, y: 500 }), false);
  assert.equal(r.ctx.Neo.actions.place(2, 1, 'WOODEN_PLATFORM'), true);
  assert.equal(JSON.parse(r.ws.sent[1]).block.backgroundType, 'CAVE_BG');
});

test('movement recorder is passive, bounded and returns isolated reports', () => {
  const r = networkRuntime();
  r.ctx.Neo.game = { read: () => ({ me: { pos: { x: 10, y: 20 }, vel: { x: 0, y: 0 }, isGrounded: true } }) };
  r.load('src/movement.js');
  r.ctx.Neo.movement.start();
  assert.equal(r.ctx.Neo.movement.status().samples, 1);
  const report = r.ctx.Neo.movement.report();
  report.samples[0].pos.x = 999;
  assert.equal(r.ctx.Neo.movement.report().samples[0].pos.x, 10);
  r.advance(120001);
  [...r.intervals.values()].forEach(fn => fn());
  assert.equal(r.ctx.Neo.movement.status().recording, false);
  assert.equal(r.ws.sent.length, 0);
});

test('stopped trace is not changed by later corrections or a new world profile', () => {
  const r = networkRuntime();
  r.ctx.Neo.game = { read: () => ({ me: { pos: { x: 10, y: 20 } } }) };
  r.load('src/movement.js');
  r.ws.receive(JSON.stringify({ type: 'world_joined', movementProfile: 'tuned-timed-v1' }));
  r.ctx.Neo.movement.start();
  r.ws.receive(JSON.stringify({ type: 'position_correction', pos: { x: 1, y: 2 } }));
  r.ctx.Neo.movement.stop();
  r.ws.receive(JSON.stringify({ type: 'position_correction', pos: { x: 3, y: 4 } }));
  r.ws.receive(JSON.stringify({ type: 'world_joined', movementProfile: 'legacy' }));
  const report = r.ctx.Neo.movement.report();
  assert.equal(report.profile, 'tuned-timed-v1');
  assert.equal(report.correctionsTotal, 1);
  assert.equal(report.corrections.length, 1);
});

test('hazard recording captures actual HP event names and death respawn, without identifiers', () => {
  const r = networkRuntime();
  r.ctx.Neo.game = { read: () => ({
    world: { name: 'TEST' },
    me: { uid: 'local', pos: { x: 10, y: 20 }, hp: 100, maxHp: 100,
      equipment: { hand: 'THORS_HAMMER', token: 'never-copy' } }
  }) };
  r.load('src/movement.js');
  r.ctx.Neo.movement.start();
  r.ws.receive(JSON.stringify({ type: 'hp_update', uid: 'other', hp: 0 }));
  r.ws.receive(JSON.stringify({ type: 'hp_update', uid: 'local', hp: 80, token: 'secret' }));
  r.ws.receive(JSON.stringify({ type: 'player_hp_update', hp: 60 }));
  r.ws.receive(JSON.stringify({ type: 'player_respawn', uid: 'local', worldName: 'TEST',
    death: true, hp: 100, pos: { x: 1, y: 2 }, holdMs: 500 }));
  r.ws.receive(JSON.stringify({ type: 'player_respawn', uid: 'local', worldName: 'OTHER',
    death: true, hp: 100, pos: { x: 3, y: 4 } }));
  const report = r.ctx.Neo.movement.report();
  assert.equal(report.events.length, 3);
  assert.equal(report.events[0].type, 'hp_update');
  assert.equal(report.events[0].hp, 80);
  assert.equal(report.events[2].death, true);
  assert.equal(report.events[0].equipment.hand, 'THORS_HAMMER');
  assert.equal(report.samples[0].hp, 100);
  assert.equal(JSON.stringify(report).includes('secret'), false);
  assert.equal(JSON.stringify(report).includes('never-copy'), false);
  assert.equal(JSON.stringify(report).includes('"uid"'), false);
  r.ctx.Neo.movement.stop();
  r.ws.receive(JSON.stringify({ type: 'hp_update', hp: 1 }));
  assert.equal(r.ctx.Neo.movement.report().events.length, 3);
});

test('hazard event recording is bounded to 500 retained events', () => {
  const r = networkRuntime();
  r.ctx.Neo.game = { read: () => ({ me: { uid: 'local', pos: { x: 0, y: 0 } } }) };
  r.load('src/movement.js');
  r.ctx.Neo.movement.start();
  for (let i = 0; i < 550; i++) {
    r.ws.receive(JSON.stringify({ type: 'hp_update', hp: 100 }));
  }
  const report = r.ctx.Neo.movement.report();
  assert.equal(report.events.length, 500);
  assert.equal(report.eventsTotal, 550);
});

function bridgeRuntime() {
  const r = runtime();
  const gets = [], writes = [];
  let listener;
  r.ctx.chrome = {
    storage: { local: {
      get: (keys, cb) => gets.push({ keys, cb }),
      set: data => writes.push(JSON.parse(JSON.stringify(data)))
    } },
    runtime: { onMessage: { addListener: fn => { listener = fn; } } }
  };
  r.load('bridge.js');
  return { ...r, gets, writes, request: (msg, cb = () => {}) => listener(msg, {}, cb) };
}

test('patch during storage load preserves saved settings and is persisted afterwards', () => {
  const r = bridgeRuntime();
  r.request({ cmd: 'patch', patch: { visual: { on: false } } });
  assert.equal(r.writes.length, 0);
  r.gets.find(g => g.keys.includes('neo.config')).cb({
    'neo.config': { scanner: { rareOnly: true }, visual: { opacity: 0.4, on: true } }
  });
  assert.equal(r.writes.length, 1);
  assert.equal(r.writes[0]['neo.config'].scanner.rareOnly, true);
  assert.equal(r.writes[0]['neo.config'].visual.on, false);
  assert.equal(r.writes[0]['neo.config'].visual.opacity, 0.4);
});

test('popup menu command opens rather than toggles', () => {
  const r = bridgeRuntime();
  let opened = 0, toggled = 0;
  r.document.addEventListener('neo-hub-open', () => opened++);
  r.document.addEventListener('neo-hub-toggle', () => toggled++);
  r.request({ cmd: 'hub' });
  r.request({ cmd: 'hub' });
  assert.equal(opened, 2);
  assert.equal(toggled, 0);
});
