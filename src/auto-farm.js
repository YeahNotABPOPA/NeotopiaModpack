/**
 * Neo Toolkit — smart auto farm (MAIN world).
 *
 * A generic plant -> wait -> harvest loop driven by a farm plan instead of a
 * hard-coded crop:
 *
 *   break    tiles the bot should mine every cycle (the grown crop)
 *   plant    tiles where a seed is placed
 *   drop     where an overflowing bag is emptied (kept seeds stay in the bag)
 *   protect  tiles the bot must never break or place on
 *
 * Everything else is discovered from the live world grid: seed types in the bag
 * (or in the world), the grown block they turn into, plantable air tiles next to
 * the player, hazards, and the current bag pressure. Public races are the reason
 * the seed/overflow handling exists: the community lava farm keeps 40 seeds and
 * dumps the rest, so a full bag never blocks the next cycle.
 *
 * The full platform cycle discovers its work cells and barn automatically.
 * There is no world painter or standalone map editor.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.farm) return;

  var TILE = Neo.TILE || 32;
  var HAZARD_RE = /LAVA|SPIKES?|SPIKE_?TRAP|MAGMA|FIRE|FLAME|THORN|SAW|CACTUS/;
  var SEED_RE = /(^|_)SEED$/;
  var KEEP_RE = /SEED|ROD|BAIT|WRENCH|FIST|PHONE/;
  var DROP_KEEP_RE = /SEED|ROD|BAIT|WRENCH|FIST|PHONE/;

  function cfg() {
    return Neo.config.farm || {};
  }

  function world() {
    var g = Neo.game.read(false);
    return g && g.world ? g.world : null;
  }

  function grid() {
    var w = world();
    return w && Array.isArray(w.blocks) ? w.blocks : null;
  }

  function cellAt(x, y) {
    var rows = grid();
    if (!rows || y < 0 || y >= rows.length) return null;
    var row = rows[y];
    if (!row || x < 0 || x >= row.length) return null;
    return row[x] || null;
  }

  function typeAt(x, y) {
    var c = cellAt(x, y);
    return c && typeof c.type === 'string' ? c.type : '';
  }

  function waterAt(x, y) {
    var c = cellAt(x, y);
    return !!(c && c.water && c.water !== 'AIR');
  }

  function playerTile() {
    var g = Neo.game.read(false);
    var p = g.me && g.me.pos ? g.me.pos : Neo.net.position;
    if (!p) return null;
    return { x: Math.floor((p.x + 11) / TILE), y: Math.floor((p.y + 13) / TILE) };
  }

  function key(x, y) {
    return x + ',' + y;
  }

  // --------------------------------------------------------------- plan

  function plan() {
    var p = cfg().plan || {};
    var out = { break: [], plant: [], drop: [], protect: [] };
    ['break', 'plant', 'drop', 'protect'].forEach(function (kind) {
      var list = Array.isArray(p[kind]) ? p[kind] : [];
      for (var i = 0; i < list.length; i += 1) {
        var c = list[i];
        if (!c || typeof c.x !== 'number' || typeof c.y !== 'number') continue;
        out[kind].push({ x: c.x | 0, y: c.y | 0 });
      }
    });
    return out;
  }

  function planSet(kind) {
    var set = {};
    var list = plan()[kind] || [];
    for (var i = 0; i < list.length; i += 1) set[key(list[i].x, list[i].y)] = true;
    return set;
  }

  function savePlan(next) {
    Neo.save({
      farm: {
        plan: {
          break: next.break || [],
          plant: next.plant || [],
          drop: next.drop || [],
          protect: next.protect || []
        }
      }
    });
  }

  function setCell(kind, x, y) {
    if (!kind) return;
    var p = plan();
    if (!p[kind]) return;
    // one cell belongs to exactly one plan layer
    ['break', 'plant', 'drop', 'protect'].forEach(function (other) {
      p[other] = p[other].filter(function (c) {
        return !(c.x === x && c.y === y) || other === kind;
      });
    });
    var list = p[kind];
    var at = -1;
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].x === x && list[i].y === y) {
        at = i;
        break;
      }
    }
    if (at >= 0) list.splice(at, 1);   // clicking the same layer erases
    else list.push({ x: x | 0, y: y | 0 });
    savePlan(p);
  }

  function eraseCell(x, y) {
    var p = plan();
    ['break', 'plant', 'drop', 'protect'].forEach(function (kind) {
      p[kind] = p[kind].filter(function (c) {
        return !(c.x === x && c.y === y);
      });
    });
    savePlan(p);
  }

  function clearPlan() {
    savePlan({});
  }

  // -------------------------------------------------------------- analysis

  var cache = { at: 0, world: '', types: '', data: null };

  function isProtected(x, y, protect) {
    return !!(protect && protect[key(x, y)]);
  }

  function plantableAt(x, y, protect) {
    if (typeAt(x, y) && typeAt(x, y) !== 'AIR') return false;
    if (waterAt(x, y)) return false;
    if (isProtected(x, y, protect)) return false;
    var below = typeAt(x, y + 1);
    if (!below || below === 'AIR') return false; // needs ground under the seed
    if (HAZARD_RE.test(below)) return false;
    if (HAZARD_RE.test(typeAt(x, y - 1))) return false;
    return true;
  }

  /**
   * One grid walk per camera-friendly interval: type counts, plantable tiles and
   * every grown/planned target. The menu and the state machine both read this.
   */
  function analyze(force) {
    var rows = grid();
    if (!rows) return null;
    var f = cfg();
    var w = world();
    var seedType = String(f.seedType || '').toUpperCase();
    var grownType = String(f.grownType || '').toUpperCase();
    var worldKey = (w && w.name ? w.name : '') + ':' + rows.length;
    var typeKey = seedType + '|' + grownType;
    var now = Date.now();
    if (!force && cache.world === worldKey && cache.types === typeKey && now - cache.at < 1200) {
      return cache.data;
    }

    var p = plan();
    var protect = {};
    for (var pi = 0; pi < p.protect.length; pi += 1) protect[key(p.protect[pi].x, p.protect[pi].y)] = true;
    var breakSet = {};
    for (var bi = 0; bi < p.break.length; bi += 1) breakSet[key(p.break[bi].x, p.break[bi].y)] = true;

    var counts = {};
    var grown = [];
    var plantable = [];
    var hazards = 0;
    var player = playerTile();
    var growBase = grownType || (seedType ? seedType.replace(SEED_RE, '') : '');

    for (var y = 0; y < rows.length; y += 1) {
      var row = rows[y];
      if (!Array.isArray(row)) continue;
      for (var x = 0; x < row.length; x += 1) {
        var cell = row[x];
        var type = cell && typeof cell.type === 'string' ? cell.type : '';
        if (!type || type === 'AIR') {
          if (plantable.length < 600 && plantableAt(x, y, protect)) plantable.push({ x: x, y: y });
          continue;
        }
        counts[type] = (counts[type] || 0) + 1;
        if (HAZARD_RE.test(type)) {
          hazards += 1;
          continue;
        }
        if (growBase && type === growBase && !isProtected(x, y, protect)) grown.push({ x: x, y: y });
        else if (breakSet[key(x, y)] && !isProtected(x, y, protect)) grown.push({ x: x, y: y });
      }
    }

    var plantByDist = plantable.slice().sort(function (a, b) {
      if (!player) return 0;
      var da = Math.abs(a.x - player.x) + Math.abs(a.y - player.y);
      var db = Math.abs(b.x - player.x) + Math.abs(b.y - player.y);
      return da - db;
    });
    var grownByDist = grown.slice().sort(function (a, b) {
      if (!player) return 0;
      var da = Math.abs(a.x - player.x) + Math.abs(a.y - player.y);
      var db = Math.abs(b.x - player.x) + Math.abs(b.y - player.y);
      return da - db;
    });

    var inventory = Neo.player ? Neo.player.snapshot().inventory : {};
    var seeds = [];
    for (var invType in inventory) {
      if (!Object.prototype.hasOwnProperty.call(inventory, invType)) continue;
      if (!SEED_RE.test(invType)) continue;
      seeds.push({ type: invType, count: inventory[invType] });
    }
    for (var gridType in counts) {
      if (!SEED_RE.test(gridType)) continue;
      var known = false;
      for (var si = 0; si < seeds.length; si += 1) if (seeds[si].type === gridType) known = true;
      if (!known) seeds.push({ type: gridType, count: counts[gridType] });
    }
    seeds.sort(function (a, b) {
      return b.count - a.count;
    });

    var types = Object.keys(counts).sort(function (a, b) {
      return counts[b] - counts[a];
    });

    var data = {
      at: now,
      world: worldKey,
      seedType: seedType,
      grownType: growBase,
      types: types,
      counts: counts,
      seeds: seeds,
      grown: grownByDist,
      grownCount: grown.length,
      plantable: plantByDist,
      plantableCount: plantable.length,
      hazards: hazards,
      player: player,
      protect: protect,
      plan: p,
      drop: p.drop[0] || null
    };
    cache = { at: now, world: worldKey, types: typeKey, data: data };
    return data;
  }

  // --------------------------------------------------------------- state

  var state = {
    on: false,
    phase: 'idle',      // idle | harvest | plant | drop | wait | collect
    error: null,
    note: '',
    token: 0,
    nav: false,
    planted: [],
    hitTarget: '',
    hits: 0,
    lastHitAt: 0,
    lastPlantAt: 0,
    lastTickAt: 0,
    waitFrom: 0,
    startedAt: 0,
    skip: {},
    stats: { planted: 0, harvested: 0, broken: 0, picked: 0, dropped: 0, cycles: 0, wasted: 0 }
  };

  function blocked(keyName) {
    var until = state.skip[keyName];
    return !!until && until > Date.now();
  }

  function skipFor(keyName, ms) {
    state.skip[keyName] = Date.now() + (ms || 6000);
  }

  function note(text, bad) {
    state.note = text || '';
    if (bad) state.error = text || '';
    else state.error = null;
  }

  function fail(text) {
    state.error = text;
    note(text, true);
    state.phase = 'idle';
    state.waitFrom = Date.now() + 2500;
  }

  function seedsInBag(seedType) {
    if (!Neo.player) return 0;
    return Neo.player.count(seedType);
  }

  function slotsFull() {
    if (!Neo.player) return false;
    var snap = Neo.player.snapshot();
    return snap.slots.max > 0 && snap.slots.used >= snap.slots.max;
  }

  function prunePlanted(now) {
    var life = Math.max(15000, (Number(cfg().growMs) || 33000) * 2.5);
    state.planted = state.planted.filter(function (p) {
      return now - p.at < life;
    });
  }

  /**
   * Walk within reach of something once; the callback re-enters `idle` so the next
   * tick re-evaluates instead of chaining states through promises.
   */
  function approach(x, y, what) {
    if (Neo.actions.inReach(x, y, 3.1)) return false;
    if (state.nav) return true;
    state.nav = true;
    var tok = state.token;
    note('walking to ' + what + ' ' + x + ',' + y);
    var ok = Neo.actions.navigateNear(x, y, function (err) {
      if (tok !== state.token) return;
      state.nav = false;
      if (err) {
        skipFor(key(x, y), 9000);
        note('cannot reach ' + what + ': ' + err, false);
      }
      state.phase = 'idle';
    }, 6);
    if (!ok) {
      state.nav = false;
      return false;
    }
    return true;
  }

  // --------------------------------------------------------------- actions

  function dropTick(now) {
    var f = cfg();
    var seedType = String(f.seedType || '').toUpperCase();
    var seedCount = seedsInBag(seedType);
    var overSeeds = seedCount > Math.max(1, Number(f.dropThreshold) || 200);
    var full = slotsFull();
    if (!overSeeds && !full) {
      state.phase = 'idle';
      return;
    }
    var dropCell = plan().drop[0];
    if (dropCell && !Neo.actions.inReach(dropCell.x, dropCell.y, 3.4)) {
      if (approach(dropCell.x, dropCell.y, 'the drop spot')) return;
      // no reachable drop spot: fall back to dropping at the feet
    }

    // seeds over the threshold go first, but a stack is never emptied completely:
    // the next cycle needs a seed stock
    if (overSeeds && seedCount > 0) {
      var keep = Math.max(1, Number(f.keepSeeds) || 40);
      var excess = seedCount - keep;
      if (excess > 0) {
        if (Neo.actions.drop(seedType, excess)) {
          state.stats.dropped += excess;
          note('dropped ' + excess + ' excess seeds');
          return;
        }
      }
    }

    var stack = Neo.actions.dropOne(DROP_KEEP_RE);
    if (stack) {
      state.stats.dropped += stack.count;
      note('dropped ' + stack.count + ' x ' + Neo.tileName(stack.type));
      return;
    }
    // the only thing left is seeds and essentials: drop a seed stack over the
    // threshold, otherwise stop and wait for the server inventory to resync
    if (seedCount > 0) {
      var n = Math.max(1, seedCount - Math.max(1, Number(f.keepSeeds) || 40));
      if (Neo.actions.drop(seedType, n)) {
        state.stats.dropped += n;
        note('dropped ' + n + ' seeds to free the bag');
        return;
      }
    }
    fail('bag full, nothing droppable left');
    void now;
  }

  function harvestTick(now) {
    var data = analyze();
    if (!data) return;
    var list = data.grown;
    if (!list.length) {
      state.phase = 'idle';
      return;
    }
    var fit = null;
    for (var i = 0; i < list.length; i += 1) {
      if (!blocked(key(list[i].x, list[i].y))) {
        fit = list[i];
        break;
      }
    }
    if (!fit) {
      fail('every crop tile is unreachable');
      return;
    }
    if (approach(fit.x, fit.y, 'the crop')) return;

    var k = key(fit.x, fit.y);
    if (!Neo.actions.inReach(fit.x, fit.y, 3.1)) {
      state.phase = 'idle';
      return;
    }
    if (state.hitTarget !== k) {
      state.hitTarget = k;
      state.hits = 0;
    }
    var delay = Math.max(180, Number(cfg().hitDelayMs) || 220);
    if (now - state.lastHitAt < delay) return;
    state.lastHitAt = now;
    Neo.actions.mineHit(fit.x, fit.y);
    state.hits += 1;
    var maxHits = Math.max(1, Math.min(24, Number(cfg().maxHits) || 8));
    var gone = Neo.actions.isAir(fit.x, fit.y);
    if (gone || state.hits >= maxHits) {
      state.hitTarget = '';
      state.hits = 0;
      state.phase = 'idle';
      if (!gone) {
        skipFor(k, 5000);
        note('crop did not break after ' + maxHits + ' punches', true);
        return;
      }
      state.stats.broken += 1;
      state.stats.harvested += 1;
      skipFor(k, 2500);
      state.planted = state.planted.filter(function (p) {
        return Math.abs(p.x - fit.x) > 1 || Math.abs(p.y - fit.y) > 1;
      });
      note('harvested ' + (data.grownType || Neo.actions.typeAt(fit.x, fit.y) || 'crop'));
      if (Neo.actions.pickupNear(collectTypes(), 42)) state.stats.picked += 1;
    }
  }

  function collectTypes() {
    var f = cfg();
    var types = [];
    if (f.seedType) types.push(String(f.seedType).toUpperCase());
    if (f.grownType) types.push(String(f.grownType).toUpperCase());
    if (Array.isArray(f.collectTypes)) {
      f.collectTypes.forEach(function (t) {
        if (t) types.push(String(t).toUpperCase());
      });
    }
    return types;
  }

  function collectTick() {
    var f = cfg();
    if (f.pickup === false) return false;
    var got = Neo.actions.pickupNear(collectTypes(), 42);
    if (got) {
      state.stats.picked += got.count || 1;
      note('picked up ' + Neo.tileName(got.type) + ' x' + (got.count || 1));
      return true;
    }
    // a just-harvested stack often lands a tile away: fetch it when nothing else
    // needs doing, otherwise the drops pile up until the bag fills
    var d = Neo.actions.nearestDrop(collectTypes());
    if (d && d.dist <= 7 * TILE && state.phase === 'idle' && !state.nav) {
      approach(Math.floor(d.x / TILE), Math.floor(d.y / TILE), 'a dropped item');
      return true;
    }
    return false;
  }

  function plantedNear(x, y, radius) {
    for (var i = 0; i < state.planted.length; i += 1) {
      var p = state.planted[i];
      if (Math.abs(p.x - x) <= radius && Math.abs(p.y - y) <= radius) return true;
    }
    return false;
  }

  function plantTick() {
    var f = cfg();
    var seedType = String(f.seedType || '').toUpperCase();
    if (!seedType) {
      fail('no seed type: pick one in the farm menu');
      return;
    }
    var seeds = seedsInBag(seedType);
    if (seeds <= 0) {
      state.phase = 'idle';
      return;
    }
    var data = analyze();
    if (!data) return;
    var p = data.plan;
    var target = null;
    for (var i = 0; i < p.plant.length; i += 1) {
      var c = p.plant[i];
      if (blocked(key(c.x, c.y))) continue;
      if (!typeAt(c.x, c.y)) {
        target = c;
        break;
      }
    }
    if (!target) {
      // no plan: plant the closest free tile that has ground under it, with a
      // one-tile gap so the crops do not grow into a single impenetrable wall
      for (var j = 0; j < data.plantable.length; j += 1) {
        var cand = data.plantable[j];
        if (blocked(key(cand.x, cand.y))) continue;
        if (plantedNear(cand.x, cand.y, 0)) continue;
        var me = data.player;
        if (me && cand.x === me.x && cand.y === me.y) continue;
        target = cand;
        break;
      }
    }
    if (!target) {
      fail('no free tile to plant on');
      return;
    }
    if (approach(target.x, target.y, 'the planting tile')) return;
    if (!Neo.actions.isAir(target.x, target.y)) {
      skipFor(key(target.x, target.y), 4000);
      state.phase = 'idle';
      return;
    }
    // the client plants with a block_update whose blockType is the seed and whose
    // block is a TREE with meta.seedItemId; consume_item is only for consumables
    var now = Date.now();
    if (now - (state.lastPlantAt || 0) < 500) return;
    var growSeconds = Math.max(1, Math.round((Number(cfg().growMs) || 33000) / 1000));
    var sent = Neo.actions.plant
      ? Neo.actions.plant(target.x, target.y, seedType, growSeconds)
      : Neo.actions.place(target.x, target.y, seedType);
    if (sent) {
      state.lastPlantAt = now;
      state.stats.planted += 1;
      state.planted.push({ x: target.x, y: target.y, at: now });
      skipFor(key(target.x, target.y), 3000);
      note('planted ' + Neo.tileName(seedType) + ' at ' + target.x + ',' + target.y);
    } else {
      skipFor(key(target.x, target.y), 4000);
      note('could not plant the seed (out of reach or blocked)', false);
    }
    state.phase = 'idle';
  }

  function waitTick(now) {
    var f = cfg();
    prunePlanted(now);
    var growMs = Math.max(1000, Number(f.growMs) || 33000);
    var data = analyze();
    if (data && data.grown.length) {
      state.phase = 'idle';
      return;
    }
    if (!state.planted.length) {
      state.phase = 'idle';
      return;
    }
    var youngest = now;
    for (var i = 0; i < state.planted.length; i += 1) youngest = Math.min(youngest, state.planted[i].at);
    var age = now - youngest;
    if (age < growMs) {
      note('waiting for the crop to grow: ' + Math.max(0, Math.round((growMs - age) / 1000)) + 's');
      return;
    }
    if (age > growMs * 2.5) {
      // the server never turned the seeds into the expected block: keep going
      state.stats.wasted += state.planted.length;
      state.planted = [];
      note('crops did not grow into ' + (data && data.grownType ? Neo.tileName(data.grownType) : 'the grown block'), false);
      state.phase = 'idle';
      return;
    }
    note('waiting for the server to update the crop blocks');
  }

  function cycle(now) {
    var f = cfg();
    var data = analyze();
    if (!data) {
      note('waiting for a world snapshot');
      return;
    }
    var seedType = String(f.seedType || '').toUpperCase();
    var grownType = String(f.grownType || seedType.replace(SEED_RE, '')).toUpperCase();
    if (seedType && grownType !== f.grownType) Neo.save({ farm: { grownType: grownType } });
    if (!seedType) {
      // auto-detect the only thing that looks like a seed in the bag or world
      var guess = data.seeds[0];
      if (guess) {
        Neo.save({ farm: { seedType: guess.type, grownType: guess.type.replace(SEED_RE, '') } });
        note('using seed ' + Neo.tileName(guess.type));
      } else {
        note('no seeds found: put a seed type in the bag or pick one below', true);
      }
      return;
    }

    if (state.nav) return;

    if (f.dropWhenFull !== false && (slotsFull() || seedsInBag(seedType) > (Number(f.dropThreshold) || 200))) {
      state.phase = 'drop';
      dropTick(now);
      return;
    }

    if (data.grown.length) {
      // harvest before planting: the harvest frees tiles and may drop seeds
      state.phase = 'harvest';
      harvestTick(now);
      return;
    }

    var seeds = seedsInBag(seedType);
    var maxPlanted = Math.max(1, data.plan.plant.length || 6);
    prunePlanted(now);
    if (seeds > 0 && state.planted.length < maxPlanted) {
      state.phase = 'plant';
      plantTick();
      return;
    }

    if (collectTick()) {
      state.phase = 'collect';
      return;
    }

    if (state.planted.length) {
      state.phase = 'wait';
      waitTick(now);
      return;
    }

    if (seeds > 0) {
      // the bag already holds a full batch of planted crops and the tiles have not
      // appeared yet: wait one growth window before trying again
      if (now > (state.waitFrom || 0)) {
        state.waitFrom = now + 4000;
        note('crops are not ready yet: retrying planting in a moment');
      } else {
        state.phase = 'wait';
      }
      return;
    }

    state.phase = 'idle';
    note('nothing to do: no seeds, no grown crops');
  }

  function tick(now) {
    if (!state.on) return;
    if (state.error && now < (state.waitFrom || 0)) return;
    if (!Neo.game.inWorld()) {
      note('waiting for a world');
      return;
    }
    if (state.mode === 'recycle' && Neo.farmCycle) {
      try { Neo.farmCycle.tick(now); }
      catch (e) {
        Neo.farmCycle.stop();
        state.error = 'Farm cycle error: ' + (e && e.message ? e.message : e);
      }
      return;
    }
    try {
      cycle(now);
    } catch (e) {
      state.error = 'error: ' + (e && e.message ? e.message : e);
    }
    state.stats.cycles += 1;
  }

  // --------------------------------------------------------------- plan auto

  function autoPlan() {
    if (cfg().mode === 'recycle' && Neo.farmCycle) return Neo.farmCycle.capture();
    var data = analyze(true);
    if (!data) return false;
    var me = data.player;
    var next = { break: [], plant: [], drop: [], protect: [] };

    // break: every grown tile the analysis found
    for (var i = 0; i < Math.min(200, data.grown.length); i += 1) {
      next.break.push({ x: data.grown[i].x, y: data.grown[i].y });
    }

    // plant: the closest free tiles with support, one tile apart
    var used = {};
    for (var j = 0; j < data.plantable.length && next.plant.length < 12; j += 1) {
      var c = data.plantable[j];
      if (me && Math.abs(c.x - me.x) > 10) continue;
      if (used[c.x + ':' + c.y]) continue;
      var close = false;
      for (var k = 0; k < next.plant.length; k += 1) {
        if (Math.abs(next.plant[k].x - c.x) < 2 && Math.abs(next.plant[k].y - c.y) < 2) close = true;
      }
      if (close) continue;
      used[c.x + ':' + c.y] = true;
      next.plant.push({ x: c.x, y: c.y });
    }

    if (me) {
      next.drop.push({ x: me.x, y: me.y });
      for (var dy = -2; dy <= 2; dy += 1) {
        for (var dx = -2; dx <= 2; dx += 1) {
          next.protect.push({ x: me.x + dx, y: me.y + dy });
        }
      }
    }
    savePlan(next);
    return true;
  }

  // --------------------------------------------------------------- lifecycle

  function begin() {
    // both drivers press movement keys: fishing has to yield first, whichever
    // path switched the farm on (menu, popup or a saved config)
    state.on = true;
    state.mode = cfg().mode || 'recycle';
    if (Neo.actions) Neo.actions.stopFishing();
    if ((Neo.config.cleaner && Neo.config.cleaner.on) || (Neo.config.finder && Neo.config.finder.on)) {
      Neo.save({ cleaner: { on: false }, finder: { on: false } });
    }
    state.token += 1;
    state.nav = false;
    state.phase = 'idle';
    state.error = null;
    state.note = 'starting';
    state.planted = [];
    state.hitTarget = '';
    state.hits = 0;
    state.startedAt = Date.now();
    state.waitFrom = 0;
    state.stats = { planted: 0, harvested: 0, broken: 0, picked: 0, dropped: 0, cycles: 0, wasted: 0 };
    if (state.mode === 'recycle' && Neo.farmCycle) Neo.farmCycle.start();
    analyze(true);
    Neo.patch('farm', status());
  }

  function halt() {
    if (Neo.farmCycle) Neo.farmCycle.stop();
    state.on = false;
    state.token += 1;
    state.phase = 'idle';
    state.note = 'stopped';
    state.nav = false;
    state.hitTarget = '';
    state.hits = 0;
    if (Neo.parkour && Neo.parkour.busy()) Neo.parkour.stop();
    Neo.patch('farm', status());
  }

  function start() {
    // both drivers press movement keys: fishing has to yield first
    Neo.actions.stopFishing();
    Neo.save({ master: true, farm: { on: true } });
  }

  function stop() {
    Neo.save({ farm: { on: false } });
  }

  function status() {
    if ((state.on ? state.mode : cfg().mode) === 'recycle' && Neo.farmCycle) {
      var cycleStatus = Neo.farmCycle.status();
      cycleStatus.on = state.on;
      if (state.error) cycleStatus.error = state.error;
      return cycleStatus;
    }
    var data = null;
    try {
      data = analyze(false);
    } catch (e) {
      data = null;
    }
    var f = cfg();
    var seedType = String(f.seedType || '').toUpperCase();
    var planted = state.planted.length;
    return {
      on: state.on,
      phase: state.phase,
      note: state.note,
      error: state.error,
      seedType: seedType,
      grownType: String(f.grownType || (seedType ? seedType.replace(SEED_RE, '') : '')).toUpperCase(),
      seeds: seedType && Neo.player ? Neo.player.count(seedType) : 0,
      planted: planted,
      grown: data ? data.grownCount : 0,
      plantable: data ? data.plantableCount : 0,
      hazards: data ? data.hazards : 0,
      dropSpot: data && data.drop ? data.drop : null,
      bag: Neo.player ? Neo.player.snapshot().slots : { used: 0, max: 10 },
      stats: state.stats,
      at: Date.now()
    };
  }

  Neo.onConfig(function (c) {
    if (state.on && state.mode !== c.farm.mode) {
      halt();
      Neo.save({ farm: { on: false } });
      return;
    }
    var want = !!(c.master && c.farm && c.farm.on);
    if (want && !state.on) begin();
    else if (!want && state.on) halt();
  });

  function onTick() {
    if (!state.on) return;
    var now = Date.now();
    if (now - state.lastTickAt < 160) return;
    state.lastTickAt = now;
    tick(now);
    Neo.patch('farm', status());
  }

  document.addEventListener('neo-tick', onTick);
  setInterval(onTick, 220);
  setInterval(function () {
    if (!state.on) return;
    Neo.patch('farm', status());
  }, 900);

  Neo.net.onMessage(function (msg) {
    if (!msg || !msg.type || !state.on) return;
    if (msg.type === 'force_disconnect' || /captcha/i.test(msg.type) || /captcha/i.test(msg.reason || '')) {
      fail('stopped: the server sent ' + (msg.reason || msg.type));
      stop();
    }
  });

  Neo.farm = {
    start: start,
    stop: stop,
    status: status,
    analyze: analyze,
    plan: plan,
    setCell: setCell,
    eraseCell: eraseCell,
    clearPlan: clearPlan,
    autoPlan: autoPlan,
    types: function () {
      var data = analyze(true);
      return data ? data.types : [];
    },
    startWith: function (seedType) {
      var seed = String(seedType || '').toUpperCase();
      if (seed) {
        Neo.actions.stopFishing();
        Neo.save({
          master: true,
          farm: { on: true, seedType: seed, grownType: seed.replace(SEED_RE, '') }
        });
      }
    },
    state: state
  };

  Neo.patch('farm', status());
})(typeof globalThis !== 'undefined' ? globalThis : this);
