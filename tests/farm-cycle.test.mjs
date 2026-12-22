import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function fixture({ width = 18, height = 12 } = {}) {
  let now = 1_000_000, serial = 0, recycled = 0;
  const listeners = [], jobs = [], log = [];
  const inventory = {};
  const blocks = Array.from({ length: height }, () =>
    Array.from({ length: width }, () => ({ type: 'AIR' })));
  for (let x = 0; x < width; x++) blocks[10][x] = { type: 'DIRT', health: 3 };
  blocks[7][1] = { type: 'BARN_BLOCK', health: 5 };
  for (let x = 5; x <= 11; x++) blocks[7][x] = { type: 'WOODEN_PLATFORM', health: 3 };
  blocks[6][6] = { type: 'TREE', health: 2, meta: {
    seedItemId: 'WOODEN_PLATFORM_SEED', plantedAt: now - 200000, growTime: 178
  } };
  const world = { name: 'TEST', blocks, droppedItems: [] };
  const me = { pos: { x: 5 * 32 + 5, y: 7 * 32 - 26 }, isGrounded: true };
  const config = { master: true, farm: {
    on: false, mode: 'recycle', seedType: 'WOODEN_PLATFORM_SEED', grownType: 'WOODEN_PLATFORM',
    growMs: 33000, maxHits: 4, hitDelayMs: 220, lootSettleMs: 800,
    planWorld: '', plan: { break: [], plant: [], drop: [], protect: [] }
  } };
  function merge(base, patch) {
    for (const k of Object.keys(patch)) {
      if (patch[k] && typeof patch[k] === 'object' && !Array.isArray(patch[k])) {
        base[k] ||= {}; merge(base[k], patch[k]);
      } else base[k] = patch[k];
    }
  }
  const Neo = {
    TILE: 32, config,
    save: p => merge(config, p),
    game: { read: () => ({ world, me }) },
    player: {
      count: type => inventory[type] || 0,
      snapshot: () => ({ inventory, slots: { used: Object.values(inventory).filter(n => n > 0).length, max: 10 } })
    },
    net: { onMessage: fn => listeners.push(fn) },
    parkour: {
      busy: () => false, stop() {},
      standable: (rows, x, y) => !!rows[y]?.[x] &&
        ['AIR', 'TREE', 'WOODEN_PLATFORM'].includes(rows[y][x].type) &&
        !!rows[y + 1]?.[x] && !['AIR', 'TREE'].includes(rows[y + 1][x].type),
      goTo(x, y, done) {
        me.pos = { x: x * 32 + 5, y: (y + 1) * 32 - 26 };
        done(null); return true;
      }
    },
    farm: { stop() { config.farm.on = false; if (Neo.farmCycle) Neo.farmCycle.stop(); } }
  };
  function drop(type, count, x, y) {
    const existing = world.droppedItems.find(d => d.type === type && d.pos.x === x && d.pos.y === y);
    if (existing) { existing.count += count; return existing; }
    const d = { id: 'loot-' + (++serial), type, count, pos: { x, y } };
    world.droppedItems.push(d);
    return d;
  }
  const actions = {
    pending: {},
    groundDrops: () => world.droppedItems,
    player: () => me.pos,
    playerTile: () => ({ x: Math.floor((me.pos.x + 11) / 32), y: Math.floor((me.pos.y + 13) / 32) }),
    inReach: (x, y, reach = 3.4) => Math.hypot(x * 32 + 16 - me.pos.x - 11, y * 32 + 16 - me.pos.y - 13) <= reach * 32,
    navigateNear(x, y, done) {
      me.pos = { x: (x - 1) * 32 + 5, y: (y + 1) * 32 - 26 };
      done(null); return true;
    },
    mineHit(x, y) {
      const opId = 'op-' + (++serial);
      actions.pending.place = { opId };
      log.push({ kind: 'mine', x, y, type: blocks[y][x].type });
      jobs.push(() => {
        const c = blocks[y][x];
        c.health--;
        if (c.health <= 0) {
          blocks[y][x] = { type: 'AIR' };
          if (c.type === 'TREE') {
            drop(config.farm.grownType, 2, x * 32 + 8, (y + 1) * 32 - 16);
            drop(config.farm.seedType, 1, x * 32 + 8, (y + 1) * 32 - 16);
          } else {
            recycled++;
            if (recycled <= 2) drop(config.farm.grownType, 1, x * 32 + 8, (y + 1) * 32 - 16);
            drop(config.farm.seedType, 2, x * 32 + 8, (y + 1) * 32 - 16);
          }
        }
        emit({ type: 'block_ack', opId, x, y });
      });
      return true;
    },
    place(x, y, type) {
      const opId = 'op-' + (++serial);
      actions.pending.place = { opId };
      log.push({ kind: 'place', x, y, type });
      jobs.push(() => {
        inventory[type]--; blocks[y][x] = { type, health: 2 };
        emit({ type: 'block_ack', opId, x, y });
      });
      return true;
    },
    plant(x, y, type, growTime) {
      const opId = 'op-' + (++serial);
      actions.pending.place = { opId };
      log.push({ kind: 'plant', x, y, type });
      jobs.push(() => {
        inventory[type]--;
        blocks[y][x] = { type: 'TREE', health: 2, meta: { seedItemId: type, plantedAt: now, growTime } };
        emit({ type: 'block_ack', opId, x, y });
      });
      return true;
    },
    drop(type, count, pos) {
      const opId = 'op-' + (++serial);
      actions.pending.drop = { opId };
      log.push({ kind: 'drop', type, count, pos });
      jobs.push(() => {
        inventory[type] -= count;
        drop(type, count, pos.x, pos.y);
        emit({ type: 'drop_ack', opId });
      });
      return true;
    },
    pickup(id) {
      if (!Neo.net.pickupGuard(id)) return false;
      const opId = 'op-' + (++serial);
      actions.pending.pickup = { opId };
      const d = world.droppedItems.find(d => d.id === id);
      log.push({ kind: 'pickup', type: d.type, id, phase: Neo.farmCycle.status().phase, pos: d.pos });
      jobs.push(() => {
        const amount = Math.min(d.count, 200 - (inventory[d.type] || 0));
        inventory[d.type] = (inventory[d.type] || 0) + amount;
        d.count -= amount;
        if (!d.count) world.droppedItems.splice(world.droppedItems.indexOf(d), 1);
        emit({ type: 'pickup_ack', opId, id });
      });
      return true;
    }
  };
  Neo.actions = actions;
  const context = vm.createContext({
    Neo, console, Date: class extends Date { static now() { return now; } }
  });
  vm.runInContext(fs.readFileSync(new URL('../src/farm-cycle.js', import.meta.url), 'utf8'), context);
  function emit(msg) { listeners.forEach(fn => fn(msg)); }
  function step(respond = true, ms = 250) {
    now += ms;
    Neo.farmCycle.tick(now);
    if (respond) jobs.splice(0).forEach(fn => fn());
  }
  function setup() { assert.equal(Neo.farmCycle.capture(), true); Neo.farmCycle.start(); }
  return { Neo, world, blocks, inventory, me, log, jobs, step, setup, emit, drop,
    advance: ms => { now += ms; } };
}

test('capture protects all foundations, selects only cells above platforms and reads real growTime', () => {
  const r = fixture();
  r.setup();
  const p = r.Neo.config.farm.plan;
  assert.equal(r.Neo.config.farm.growMs, 178000);
  assert.ok(p.protect.some(c => c.x === 1 && c.y === 7));
  assert.ok(p.protect.some(c => c.x === 6 && c.y === 7));
  assert.ok(p.plant.every(c => c.y === 6 && c.x >= 5 && c.x <= 11));
});

test('full cycle harvests, stores both resources, recycles all blocks, then plants and waits', () => {
  const r = fixture();
  r.setup();
  for (let i = 0; i < 800 && r.Neo.farmCycle.status().phase !== 'wait'; i++) r.step();
  const st = r.Neo.farmCycle.status();
  assert.equal(st.error, null, st.error);
  assert.equal(st.phase, 'wait', JSON.stringify(st));
  assert.ok(st.stats.harvested >= 1);
  assert.ok(st.stats.broken >= 3);
  assert.ok(st.stats.planted > 0);
  assert.equal(r.inventory.WOODEN_PLATFORM || 0, 0);
  assert.equal(r.world.droppedItems.filter(d => d.type === 'WOODEN_PLATFORM').length, 0);
  assert.ok(r.log.some(e => e.kind === 'drop' && e.type === 'WOODEN_PLATFORM'));
  assert.ok(r.log.some(e => e.kind === 'drop' && e.type === 'WOODEN_PLATFORM_SEED'));
  const firstPlant = r.log.findIndex(e => e.kind === 'plant');
  const lastBreak = r.log.map(e => e.kind).lastIndexOf('mine');
  assert.ok(firstPlant > lastBreak, 'do not sow before recycling has finished');
  assert.ok(r.log.filter(e => e.kind === 'mine').every(e => e.y === 6 && e.x >= 5));
  assert.equal(r.blocks[7][1].type, 'BARN_BLOCK');
  for (let x = 5; x <= 11; x++) assert.equal(r.blocks[7][x].type, 'WOODEN_PLATFORM');
  r.advance(180000);
  r.step();
  assert.equal(r.Neo.farmCycle.status().phase, 'harvest');
  assert.equal(r.Neo.farmCycle.status().stats.cycles, 1);
});

test('unripe trees are never mined', () => {
  const r = fixture();
  r.blocks[6][6].meta.plantedAt = 999999;
  r.setup();
  for (let i = 0; i < 30; i++) r.step();
  assert.equal(r.log.filter(e => e.kind === 'mine').length, 0);
  assert.equal(r.Neo.farmCycle.status().phase, 'wait');
});

test('seed-only inventory goes directly to planting without a depot drop round trip', () => {
  const r = fixture();
  r.blocks[6][6] = { type: 'AIR' };
  r.inventory.WOODEN_PLATFORM_SEED = 4;
  r.setup();
  for (let i = 0; i < 150 && r.Neo.farmCycle.status().phase !== 'wait'; i++) r.step();
  assert.equal(r.Neo.farmCycle.status().error, null);
  assert.equal(r.Neo.farmCycle.status().phase, 'wait');
  assert.equal(r.log.filter(e => e.kind === 'plant').length, 4);
  assert.equal(r.log.filter(e => e.kind === 'drop').length, 0);
});

test('planting reserves the depot tier for processing when another planting tier exists', () => {
  const r = fixture();
  r.blocks[6][6] = { type: 'AIR' };
  r.blocks[3][5] = { type: 'WOODEN_PLATFORM' };
  r.inventory.WOODEN_PLATFORM_SEED = 1;
  r.setup();
  assert.equal(r.Neo.config.farm.plan.plant[0].y, 2, 'top row appears first in captured plan');
  for (let i = 0; i < 30 && !r.log.some(e => e.kind === 'plant'); i++) r.step();
  const planted = r.log.find(e => e.kind === 'plant');
  assert.ok(planted);
  assert.equal(planted.y, 2);
  assert.equal(planted.x, 5);
});

test('restart can retrieve already-dropped seeds from the barn and plant them', () => {
  const r = fixture();
  r.blocks[6][6] = { type: 'AIR' };
  r.drop('WOODEN_PLATFORM_SEED', 4, 1 * 32 + 8, 7 * 32 - 16);
  r.setup();
  for (let i = 0; i < 150 && r.Neo.farmCycle.status().phase !== 'wait'; i++) r.step();
  assert.equal(r.Neo.farmCycle.status().error, null);
  assert.equal(r.log.filter(e => e.kind === 'plant').length, 4);
  assert.equal(r.log.filter(e => e.kind === 'drop').length, 0);
});

test('farm waits for a synchronized initial inventory before taking any action', () => {
  const r = fixture(), snapshot = r.Neo.player.snapshot;
  let ready = false;
  r.Neo.player.snapshot = () => ({ ...snapshot(), inventoryReady: ready });
  r.Neo.farmCycle.start();
  for (let i = 0; i < 40; i++) r.step();
  assert.equal(r.log.length, 0);
  assert.match(r.Neo.farmCycle.status().note, /initial inventory/);
  ready = true;
  r.step();
  assert.ok(r.log.some(e => e.kind === 'mine'));
});

test('rejected operation stops without repeating destructive requests', () => {
  const r = fixture();
  r.setup();
  r.Neo.config.farm.on = true;
  r.step(false);
  const opId = r.Neo.actions.pending.place.opId;
  r.emit({ type: 'block_reject', opId, reason: 'ACCESS_DENIED' });
  for (let i = 0; i < 10; i++) r.step(false);
  assert.match(r.Neo.farmCycle.status().error, /ACCESS_DENIED/);
  assert.equal(r.log.length, 1);
  assert.equal(r.Neo.config.farm.on, false);
});

test('missing acknowledgement / state update times out without duplicate requests', () => {
  const r = fixture();
  r.setup();
  r.step(false);
  for (let i = 0; i < 40; i++) r.step(false);
  assert.equal(r.log.length, 1);
  assert.match(r.Neo.farmCycle.status().error, /confirmation/);
});

test('placement waits for both world state and inventory debit before mining', () => {
  const r = fixture();
  r.setup();
  for (let i = 0; i < 300; i++) {
    r.step(false);
    if (r.log.at(-1)?.kind === 'place') break;
    r.jobs.splice(0).forEach(fn => fn());
  }
  const placement = r.log.at(-1);
  assert.equal(placement.kind, 'place');
  r.blocks[placement.y][placement.x] = { type: 'WOODEN_PLATFORM', health: 3 };
  const length = r.log.length;
  r.step(false);
  assert.equal(r.log.length, length);
  assert.equal(r.Neo.farmCycle.status().phase, 'process-place');
  r.inventory.WOODEN_PLATFORM--;
  r.jobs.splice(0);
  r.step(false);
  assert.equal(r.Neo.farmCycle.status().phase, 'process-place', 'confirmed placement continues filling the row');
  assert.equal(r.log.filter(e => e.kind === 'mine').length,
    r.log.slice(0, length).filter(e => e.kind === 'mine').length, 'no premature break');
});

test('world changes and removed foundation stop the cycle', () => {
  const r = fixture();
  r.setup();
  r.world.name = 'OTHER';
  r.step();
  assert.match(r.Neo.farmCycle.status().error, /this world/);
  assert.equal(r.log.length, 0);
  const r2 = fixture();
  r2.setup();
  r2.blocks[7][6] = { type: 'AIR' };
  r2.step();
  assert.match(r2.Neo.farmCycle.status().error, /platforms/);
  assert.equal(r2.log.length, 0);
});

test('barn seed auto-pickup is blocked until seed-fetch, and Stop releases guard', () => {
  const r = fixture();
  r.setup();
  r.step(false); // initialize and begin first harvest action
  const d = r.drop('WOODEN_PLATFORM_SEED', 20, 1 * 32 + 8, 7 * 32 - 16);
  assert.equal(r.Neo.farmCycle.allowPickup(d.id), false);
  const field = r.drop('WOODEN_PLATFORM_SEED', 1, 6 * 32 + 8, 7 * 32 - 16);
  assert.equal(r.Neo.farmCycle.allowPickup(field.id), true);
  r.Neo.farmCycle.stop();
  assert.equal(r.Neo.farmCycle.allowPickup(d.id), true);
});

test('manual plans cannot target platform foundations or unrelated blocks', () => {
  const r = fixture();
  r.setup();
  r.Neo.config.farm.plan.plant.push({ x: 6, y: 7 });
  r.step();
  assert.match(r.Neo.farmCycle.status().error, /protected|platforms/);
  assert.equal(r.log.length, 0);
});

test('separate barn depots automatically select the nearest clear depot', () => {
  const r = fixture();
  r.blocks[7][15] = { type: 'BARN_BLOCK' };
  assert.equal(r.Neo.farmCycle.capture(), true);
  assert.equal(r.Neo.config.farm.plan.drop[0].x, 1);
  assert.equal(r.Neo.farmCycle.depotStatus().found, 2);
});

test('Start builds a platform plan and discovers the depot without any painting or capture', () => {
  const r = fixture();
  r.Neo.farmCycle.start();
  r.step();
  assert.equal(r.Neo.farmCycle.status().error, null);
  assert.equal(r.Neo.config.farm.planWorld, 'TEST');
  assert.equal(r.Neo.farmCycle.status().dropSpot.x, 1);
  assert.ok(r.log.some(e => e.kind === 'mine'));
});

test('automatic startup infers the unique tree seed and previews captured work cells', () => {
  const r = fixture();
  r.Neo.config.farm.seedType = '';
  r.Neo.config.farm.grownType = '';
  assert.equal(r.Neo.farmCycle.capture(), true);
  assert.equal(r.Neo.config.farm.seedType, 'WOODEN_PLATFORM_SEED');
  assert.equal(r.Neo.farmCycle.status().plantable, 7);
  assert.equal(r.Neo.farmCycle.status().grown, 1);
});

test('missing or stale Drop mark falls back to live barn discovery', () => {
  for (const marked of [[], [{ x: 17, y: 3 }]]) {
    const r = fixture();
    r.setup();
    r.Neo.config.farm.plan.drop = marked;
    r.step();
    assert.equal(r.Neo.farmCycle.status().error, null);
    assert.equal(r.Neo.farmCycle.status().dropSpot.x, 1);
  }
});

test('blocked barn is skipped in favor of a clear depot, even outside capture radius', () => {
  const r = fixture();
  r.blocks[6][1] = { type: 'STONE', health: 4 };
  r.blocks[7][15] = { type: 'BARN_BLOCK' };
  r.Neo.config.farm.captureRadius = 4;
  assert.equal(r.Neo.farmCycle.capture(), true);
  const info = r.Neo.farmCycle.depotStatus();
  assert.equal(info.found, 2);
  assert.equal(info.available, 1);
  assert.equal(info.selected.x, 15);
});

test('missing barn and blocked headroom have distinct actionable errors', () => {
  const missing = fixture();
  missing.blocks[7][1] = { type: 'AIR' };
  assert.equal(missing.Neo.farmCycle.capture(), false);
  assert.match(missing.Neo.farmCycle.status().setupError, /not found/);
  const blocked = fixture();
  blocked.blocks[6][1] = { type: 'STONE' };
  blocked.Neo.farmCycle.start();
  blocked.step();
  assert.match(blocked.Neo.farmCycle.status().error, /directly above/);
  assert.equal(blocked.log.length, 0);
});

test('seed pickup guard covers all adjacent barn tiles, but not a separate depot', () => {
  const r = fixture();
  r.blocks[7][2] = { type: 'BARN_BLOCK' };
  r.blocks[7][15] = { type: 'BARN_BLOCK' };
  r.setup();
  r.step(false);
  const left = r.drop('WOODEN_PLATFORM_SEED', 1, 1 * 32 + 8, 7 * 32 - 16);
  const right = r.drop('WOODEN_PLATFORM_SEED', 1, 2 * 32 + 8, 7 * 32 - 16);
  const other = r.drop('WOODEN_PLATFORM_SEED', 1, 15 * 32 + 8, 7 * 32 - 16);
  assert.equal(r.Neo.farmCycle.allowPickup(left.id), false);
  assert.equal(r.Neo.farmCycle.allowPickup(right.id), false);
  assert.equal(r.Neo.farmCycle.allowPickup(other.id), true);
});

test('capture expands a nearby platform run to its full width but excludes distant islands', () => {
  const r = fixture();
  r.blocks[7][16] = { type: 'WOODEN_PLATFORM', health: 3 };
  r.Neo.config.farm.captureRadius = 4;
  assert.equal(r.Neo.farmCycle.capture(), true);
  const p = r.Neo.config.farm.plan;
  assert.ok(p.plant.length > 0);
  assert.ok(p.plant.some(c => c.x === 11), 'connected row is not cut at the radius boundary');
  assert.ok(p.plant.every(c => c.y === 6 && c.x >= 5 && c.x <= 11));
  assert.ok(p.break.every(c => c.y === 6 && c.x >= 5 && c.x <= 11));
  assert.ok(!p.protect.some(c => c.x === 16));
});

test('restart recycles blocks left on the work cells instead of refusing the plan', () => {
  const r = fixture();
  r.blocks[6][6] = { type: 'WOODEN_PLATFORM', health: 2 };
  assert.equal(r.Neo.farmCycle.capture(), true);
  const p = r.Neo.config.farm.plan;
  assert.ok(p.break.some(c => c.x === 6 && c.y === 6));
  assert.ok(!p.plant.some(c => c.x === 6 && c.y === 6));
  r.Neo.farmCycle.start();
  for (let i = 0; i < 800 && r.Neo.farmCycle.status().phase !== 'wait'; i++) r.step();
  const st = r.Neo.farmCycle.status();
  assert.equal(st.error, null, st.error);
  assert.equal(st.phase, 'wait', JSON.stringify(st));
  assert.ok(r.log.some(e => e.kind === 'mine' && e.x === 6 && e.y === 6 && e.type === 'WOODEN_PLATFORM'));
  assert.equal(r.inventory.WOODEN_PLATFORM || 0, 0);
});

test('processing fills multiple cells before breaking them in reverse order', () => {
  const r = fixture();
  r.blocks[6][6] = { type: 'AIR' };
  r.inventory.WOODEN_PLATFORM = 4;
  r.setup();
  for (let i = 0; i < 400 && r.log.filter(e => e.kind === 'mine').length < 8; i++) r.step();
  assert.equal(r.Neo.farmCycle.status().error, null);
  const firstMine = r.log.findIndex(e => e.kind === 'mine');
  const placed = r.log.slice(0, firstMine).filter(e => e.kind === 'place').map(e => e.x);
  assert.equal(placed.length, 4, 'all four blocks are placed before any breaking');
  assert.deepEqual(placed, [...placed].sort((a, b) => a - b));
  const mined = r.log.slice(firstMine).filter(e => e.kind === 'mine').map(e => e.x);
  assert.deepEqual([...new Set(mined)], [...placed].reverse());
});

test('separate tiers keep processing blocks out of the planting rows', () => {
  const r = fixture();
  r.blocks[6][6] = { type: 'AIR' };
  for (let x = 5; x <= 11; x++) r.blocks[3][x] = { type: 'WOODEN_PLATFORM', health: 3 };
  r.inventory.WOODEN_PLATFORM = 3;
  r.setup();
  for (let i = 0; i < 1000 && r.Neo.farmCycle.status().phase !== 'wait'; i++) r.step();
  assert.equal(r.Neo.farmCycle.status().error, null);
  assert.ok(r.log.some(e => e.kind === 'place'));
  assert.ok(r.log.some(e => e.kind === 'plant'));
  assert.ok(r.log.filter(e => e.kind === 'place').every(e => e.y === 6));
  assert.ok(r.log.filter(e => e.kind === 'plant').every(e => e.y === 2));
});

test('harvest unloads a full stack and resumes the same target instead of stalling on pickup', () => {
  const r = fixture();
  r.inventory.WOODEN_PLATFORM = 200;
  r.setup();
  for (let i = 0; i < 80 && !r.log.some(e => e.kind === 'mine'); i++) r.step();
  assert.equal(r.Neo.farmCycle.status().error, null);
  const drop = r.log.findIndex(e => e.kind === 'drop');
  const mine = r.log.findIndex(e => e.kind === 'mine');
  assert.ok(drop >= 0 && mine > drop);
  assert.equal(r.log[drop].count, 200);
  assert.equal(r.log[mine].x, 6);
  assert.equal(r.log[mine].y, 6);
});

test('unloading during a partially broken tree resumes that tree and preserves the hit budget', () => {
  const r = fixture();
  r.setup(); r.step();
  assert.equal(r.blocks[6][6].health, 1);
  r.inventory.WOODEN_PLATFORM = 200;
  for (let i = 0; i < 80 && r.log.filter(e => e.kind === 'mine').length < 2; i++) r.step();
  const hits = r.log.filter(e => e.kind === 'mine');
  assert.equal(r.Neo.farmCycle.status().error, null);
  assert.equal(hits.length, 2);
  assert.ok(hits.every(e => e.x === 6 && e.y === 6));
  assert.ok(r.log.some(e => e.kind === 'drop' && e.count === 200));
  assert.equal(r.blocks[6][6].type, 'AIR');
});

test('an old clipped automatic plan is recaptured once for the row-based layout', () => {
  const r = fixture();
  r.setup();
  r.Neo.config.farm.layoutVersion = 0;
  r.Neo.config.farm.plan.plant = [{ x: 5, y: 6 }];
  r.Neo.config.farm.plan.break = [];
  r.step();
  assert.equal(r.Neo.config.farm.layoutVersion, 2);
  assert.ok(r.Neo.config.farm.plan.plant.some(p => p.x === 11));
  assert.ok(r.Neo.config.farm.plan.break.some(p => p.x === 6));
  assert.equal(r.Neo.farmCycle.status().error, null);
});

test('explicit rescan chooses the nearest depot instead of keeping an old remote depot', () => {
  const r = fixture();
  r.blocks[7][15] = { type: 'BARN_BLOCK', health: 5 };
  r.Neo.config.farm.planWorld = 'TEST';
  r.Neo.config.farm.plan.drop = [{ x: 15, y: 7 }];
  assert.equal(r.Neo.farmCycle.capture(), true);
  assert.equal(r.Neo.config.farm.plan.drop[0].x, 1);
});

test('pickup guard blocks full field stacks as well as depot stacks', () => {
  const r = fixture();
  r.setup(); r.step(false);
  const d = r.drop('WOODEN_PLATFORM', 10, 6 * 32 + 8, 7 * 32 - 16);
  r.inventory.WOODEN_PLATFORM = 200;
  assert.equal(r.Neo.farmCycle.allowPickup(d.id), false);
  r.inventory.WOODEN_PLATFORM = 199;
  assert.equal(r.Neo.farmCycle.allowPickup(d.id), true);
});

test('planting finishes a selected tier in one direction before switching tiers', () => {
  const r = fixture();
  r.blocks[6][6] = { type: 'AIR' };
  for (const y of [2, 4]) {
    for (let x = 5; x <= 8; x++) r.blocks[y + 1][x] = { type: 'WOODEN_PLATFORM', health: 3 };
  }
  r.inventory.WOODEN_PLATFORM_SEED = 8;
  r.setup();
  for (let i = 0; i < 250 && r.log.filter(e => e.kind === 'plant').length < 8; i++) r.step();
  const planted = r.log.filter(e => e.kind === 'plant');
  assert.equal(planted.length, 8);
  assert.equal(new Set(planted.slice(0, 4).map(e => e.y)).size, 1);
  assert.equal(new Set(planted.slice(4).map(e => e.y)).size, 1);
  assert.notEqual(planted[0].y, planted[4].y);
  for (const group of [planted.slice(0, 4), planted.slice(4)]) {
    const xs = group.map(e => e.x);
    assert.ok(xs.every((x, i) => !i || x > xs[i - 1]) ||
      xs.every((x, i) => !i || x < xs[i - 1]));
  }
});

function recordedLayout() {
  // Portable geometry distilled from the user's WLZ trace (not a private
  // Downloads dependency). Long 100-wide tiers and the lower two-tile depot.
  const r = fixture({ width: 100, height: 60 });
  for (const row of r.blocks) for (let x = 0; x < row.length; x++) row[x] = { type: 'AIR' };
  for (const y of [37, 39, 41, 43, 45, 47, 49, 51, 53, 55, 57]) {
    for (let x = y >= 55 ? 12 : 8; x <= 99; x++) r.blocks[y][x] = { type: 'WOODEN_PLATFORM', health: 3 };
  }
  r.blocks[37][9] = { type: 'BARN_BLOCK', health: 5 };
  r.blocks[55][10] = r.blocks[55][11] = { type: 'BARN_BLOCK', health: 5 };
  r.me.pos = { x: 32, y: 1862 };
  r.Neo.config.farm.seedType = 'LAVA_SEED';
  r.Neo.config.farm.grownType = 'LAVA';
  return r;
}

test('recorded WLZ layout captures the complete 88-cell lower row and reserves it for processing', () => {
  const r = recordedLayout();
  r.setup(); r.step();
  const st = r.Neo.farmCycle.status();
  assert.equal(st.error, null);
  assert.equal(st.dropSpot.y, 55);
  assert.equal(st.processingRow, 54);
  assert.equal(st.processingCells, 88);
  assert.ok(r.Neo.config.farm.plan.plant.some(p => p.x === 99 && p.y === 54));
  assert.equal(st.sharedTier, false);
});

test('recorded WLZ layout places from the lower walkway and completes a reverse pass', () => {
  const r = recordedLayout(), positions = [];
  r.inventory.LAVA = 6;
  const place = r.Neo.actions.place;
  r.Neo.actions.place = (...args) => { positions.push(r.Neo.actions.playerTile()); return place(...args); };
  r.setup();
  for (let i = 0; i < 700 && !r.log.some(e => e.kind === 'plant'); i++) r.step();
  assert.equal(r.Neo.farmCycle.status().error, null);
  assert.ok(positions.length >= 6);
  assert.ok(positions.every(p => p.y === 56), 'use the lower walkway, never the lava row');
  const firstMine = r.log.findIndex(e => e.kind === 'mine');
  const placed = r.log.slice(0, firstMine).filter(e => e.kind === 'place');
  assert.deepEqual(placed.map(e => e.x), [12, 13, 14, 15, 16, 17]);
  const mines = r.log.filter(e => e.kind === 'mine').slice(0, 12);
  assert.deepEqual([...new Set(mines.map(e => e.x))], [17, 16, 15, 14, 13, 12]);
  const planted = r.log.filter(e => e.kind === 'plant');
  assert.ok(planted.length > 0);
  assert.ok(planted.every(e => e.y < 54), 'do not sow on the processor or its lower walkway');
});
