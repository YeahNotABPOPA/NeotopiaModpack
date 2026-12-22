import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

test('real socket tap + player + actions + farm continue through patch-only drop/pickup/plant ACKs', () => {
  let now = 1_000_000;
  const attrs = new Map();
  class Socket {
    static OPEN = 1; static CLOSED = 3; static CLOSING = 2; static CONNECTING = 0;
    readyState = 1;
    listeners = {};
    sent = [];
    addEventListener(type, fn) { this.listeners[type] = fn; }
    send(data) { this.sent.push(data); }
    receive(message) { this.listeners.message({ data: JSON.stringify(message) }); }
  }
  const context = vm.createContext({
    console, ArrayBuffer, Uint8Array, DataView, WebSocket: Socket,
    Date: class extends Date { static now() { return now; } },
    setInterval: () => 1, clearInterval() {}, setTimeout: () => 1,
    addEventListener() {},
    CustomEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } },
    document: {
      activeElement: null,
      documentElement: {
        getAttribute: key => attrs.get(key) || null,
        setAttribute: (key, value) => attrs.set(key, value)
      },
      addEventListener() {}, dispatchEvent() {}
    }
  });
  function load(file) {
    vm.runInContext(fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), context);
  }
  load('shared.js');
  load('net.js');
  const Neo = context.Neo;
  const socket = new context.WebSocket('wss://game.playneotopia.com/ws/master');
  const blocks = Array.from({ length: 12 }, () =>
    Array.from({ length: 18 }, () => ({ type: 'AIR' })));
  blocks[7][1] = { type: 'BARN_BLOCK' };
  blocks[7][2] = { type: 'BARN_BLOCK' };
  for (let x = 5; x <= 8; x++) blocks[7][x] = { type: 'WOODEN_PLATFORM' };
  const world = { name: 'WIRE_TEST', blocks, droppedItems: [] };
  const me = { uid: 'local', pos: { x: 165, y: 198 }, isGrounded: true };
  Neo.game = { read: () => ({ world, me }) };
  Neo.parkour = {
    busy: () => false, stop() {},
    standable(rows, x, y) {
      return !!rows[y]?.[x] && ['AIR', 'TREE'].includes(rows[y][x].type) &&
        !!rows[y + 1]?.[x] && ['WOODEN_PLATFORM', 'BARN_BLOCK'].includes(rows[y + 1][x].type);
    },
    goTo(x, y, done) {
      me.pos = { x: x * 32 + 5, y: (y + 1) * 32 - 26 };
      done(null);
      return true;
    }
  };
  load('actions.js');
  load('player.js');
  load('farm-cycle.js');
  Neo.save({ farm: { mode: 'recycle', seedType: 'LAVA_SEED', grownType: 'LAVA',
    captureRadius: 40, growMs: 30000, lootSettleMs: 800 } });

  let slots = [{ type: 'FIST', count: 1 }, { type: 'WRENCH', count: 1 },
    { type: 'LAVA', count: 1 }, { type: 'LAVA_SEED', count: 73 }];
  let previous = structuredClone(slots), revision = 1, dropId = 0;
  const operations = [], incoming = [];
  socket.receive({ type: 'world_joined', worldName: world.name });
  socket.receive({ type: 'inventory_snapshot', inventoryWireId: revision,
    inventoryVersion: revision, inventory: slots });
  function itemCount(type) { return slots.find(s => s.type === type)?.count || 0; }
  function add(type, delta) {
    let item = slots.find(s => s.type === type);
    if (!item) { item = { type, count: 0 }; slots.push(item); }
    item.count += delta;
    assert.ok(item.count >= 0);
    slots = slots.filter(s => s.count > 0);
  }
  function ack(fields) {
    const changes = slots.flatMap((slot, i) =>
      JSON.stringify(slot) === JSON.stringify(previous[i]) ? [] : [[i, structuredClone(slot)]]);
    const message = { ...fields, inventoryWireId: revision + 1, inventoryVersion: revision + 1,
      inventoryPatch: { base: revision, length: slots.length, changes } };
    incoming.push(message);
    socket.receive(message);
    previous = structuredClone(slots);
    revision++;
  }
  function loot(type, count, pos) {
    world.droppedItems.push({ id: 'loot' + (++dropId), type, count, pos: { ...pos } });
  }
  function respond(packet) {
    operations.push(packet);
    if (packet.type === 'dropped_item') {
      add(packet.itemType, -packet.count);
      loot(packet.itemType, packet.count, packet.pos);
      ack({ type: 'drop_ack', opId: packet.opId, itemType: packet.itemType,
        count: packet.count, pos: packet.pos });
    } else if (packet.type === 'pickup_item') {
      const d = world.droppedItems.find(d => d.id === packet.id);
      assert.ok(d, 'pickup must reference an existing drop');
      add(d.type, d.count);
      world.droppedItems.splice(world.droppedItems.indexOf(d), 1);
      ack({ type: 'pickup_ack', opId: packet.opId, id: d.id, itemType: d.type, count: d.count });
    } else if (packet.type === 'block_update') {
      if (packet.action === 'place') {
        add(packet.blockType, -1);
        blocks[packet.y][packet.x] = structuredClone(packet.block);
      } else {
        assert.equal(blocks[packet.y][packet.x].type, 'LAVA');
        blocks[packet.y][packet.x] = { type: 'AIR' };
        loot('LAVA_SEED', 1, { x: packet.x * 32 + 8, y: (packet.y + 1) * 32 - 16 });
      }
      ack({ type: 'block_ack', opId: packet.opId, x: packet.x, y: packet.y,
        block: structuredClone(blocks[packet.y][packet.x]) });
    } else assert.fail('unexpected operation ' + packet.type);
  }
  Neo.farmCycle.start();
  for (let i = 0; i < 500 && Neo.farmCycle.status().phase !== 'wait'; i++) {
    now += 250;
    Neo.farmCycle.tick(now);
    socket.sent.splice(0).forEach(text => respond(JSON.parse(text)));
    assert.equal(Neo.farmCycle.status().error, null, JSON.stringify(Neo.farmCycle.status()));
  }
  const status = Neo.farmCycle.status();
  assert.equal(status.phase, 'wait');
  assert.equal(status.planted, 4);
  assert.equal(itemCount('LAVA'), 0);
  assert.equal(Neo.player.count('LAVA_SEED'), itemCount('LAVA_SEED'));
  assert.equal(Neo.player.count('LAVA_SEED'), 0);
  assert.equal(world.droppedItems.filter(d => d.type === 'LAVA_SEED').reduce((n, d) => n + d.count, 0), 70);
  assert.ok(operations.some(p => p.type === 'dropped_item' && p.count === 73));
  assert.ok(incoming.filter(m => m.type === 'drop_ack').every(m => !('inventory' in m)));
  assert.equal(Neo.net.stats.inventoryErrors, 0);
});
