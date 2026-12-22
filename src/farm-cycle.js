/**
 * Platform farm: harvest -> collect -> barn -> recycle blocks -> sow -> wait.
 * Only explicit plan cells are writable. Foundation platforms and barn are never
 * mining targets. Every inventory-changing action waits for server state.
 */
(function (root) {
  'use strict';
  var Neo = root.Neo;
  if (!Neo || Neo.farmCycle) return;
  var T = Neo.TILE || 32;
  var s = { running: false, phase: 'idle', error: null, note: '', pending: null,
    nav: false, generation: 0, initialized: false, cells: [], barn: null,
    world: '', signature: '', target: null, hits: 0, batch: 0, quietUntil: 0,
    nextAt: 0, afterDeposit: 'block-fetch', stats: null, setupError: '',
    processing: [], planting: [], sweeps: {}, processingRow: null };

  function cfg() { return Neo.config.farm || {}; }
  function game() { return Neo.game.read(false); }
  function world() { return game().world; }
  function type(x, y) {
    var row = world() && world().blocks && world().blocks[y];
    return row && row[x] && row[x].type || 'AIR';
  }
  function cell(x, y) {
    var w = world();
    return w && w.blocks[y] && w.blocks[y][x];
  }
  function seed() { return String(cfg().seedType || '').toUpperCase(); }
  function crop() { return String(cfg().grownType || seed().replace(/_SEED$/, '')).toUpperCase(); }
  function count(item) { return Neo.player ? Neo.player.count(item) : 0; }
  function key(c) { return c.x + ',' + c.y; }
  function nearestCells(list) {
    var here = Neo.actions.playerTile();
    if (!here) return list;
    return list.sort(function (a, b) {
      var da = Math.abs(a.x - here.x) + Math.abs(a.y - here.y) * 2;
      var db = Math.abs(b.x - here.x) + Math.abs(b.y - here.y) * 2;
      return da - db || Math.abs(a.y - here.y) - Math.abs(b.y - here.y) || a.x - b.x;
    });
  }
  // Finish the selected tier before moving to another one. Start at its nearer
  // end, not at an arbitrary middle cell, and preserve direction across unloads.
  function rowCells(list, stage) {
    if (!list.length) return list;
    var here = Neo.actions.playerTile() || { x: 0, y: 0 };
    var sweep = s.sweeps[stage], rows = {};
    list.forEach(function (p) { (rows[p.y] || (rows[p.y] = [])).push(p); });
    if (!sweep || !rows[sweep.y]) {
      var best = null, score = Infinity;
      Object.keys(rows).forEach(function (y) {
        var xs = rows[y].map(function (p) { return p.x; });
        var left = Math.min.apply(Math, xs), right = Math.max.apply(Math, xs);
        var distance = Math.abs(Number(y) - here.y) * 4 +
          Math.min(Math.abs(left - here.x), Math.abs(right - here.x));
        if (distance < score) {
          score = distance;
          best = { y: Number(y), dir: Math.abs(left - here.x) <= Math.abs(right - here.x) ? 1 : -1 };
        }
      });
      sweep = s.sweeps[stage] = best;
    }
    return rows[sweep.y].sort(function (a, b) { return (a.x - b.x) * sweep.dir; });
  }
  function splitZones() {
    var rows = {};
    s.cells.forEach(function (p) { (rows[p.y] || (rows[p.y] = [])).push(p); });
    var ys = Object.keys(rows).map(Number).sort(function (a, b) {
      return Math.abs(a - (s.barn.y - 1)) - Math.abs(b - (s.barn.y - 1)) ||
        rows[b].length - rows[a].length || b - a;
    });
    s.processingRow = ys[0];
    s.processing = rows[ys[0]] || [];
    var upper = s.cells.filter(function (p) { return p.y < s.processingRow; });
    // Keep lower walkways clear when planting tiers exist above the processor.
    s.planting = upper.length ? upper : ys.length > 1
      ? s.cells.filter(function (p) { return p.y !== ys[0]; }) : s.cells.slice();
  }
  function reverseProcessing() {
    var sweep = s.sweeps.fill;
    if (sweep) s.sweeps.break = { y: sweep.y, dir: -sweep.dir };
    s.target = null; s.hits = 0; s.phase = 'process-break';
  }
  function approachPlacement(p) {
    var here = Neo.actions.playerTile(), rows = world().blocks;
    // In the demonstrated layout, fill from the lower walkway, two tiles below
    // the work row. Do not walk through the newly placed hazardous material.
    if (Neo.parkour.standable(rows, p.x, p.y + 2)) {
      if (!here || here.y !== p.y + 2 || !Neo.actions.inReach(p.x, p.y, 3.1)) {
        return move(p.x, p.y + 2, true);
      }
      return false;
    }
    if (here && here.x === p.x && here.y === p.y) {
      var dir = s.sweeps.fill && s.sweeps.fill.dir || 1;
      var alternatives = [p.x - dir, p.x + dir];
      for (var i = 0; i < alternatives.length; i += 1) {
        if (Neo.parkour.standable(rows, alternatives[i], p.y)) {
          return move(alternatives[i], p.y, true);
        }
      }
      fail('No safe standing position to place at ' + key(p));
      return true;
    }
    return move(p.x, p.y, false);
  }
  function signature() {
    return JSON.stringify([seed(), crop(), cfg().planWorld, cfg().plan]);
  }
  function freshStats() {
    return { planted: 0, harvested: 0, broken: 0, picked: 0, dropped: 0, cycles: 0 };
  }
  function fail(reason) {
    s.error = reason;
    s.note = reason;
    s.phase = 'error';
    s.running = false;
    s.generation += 1;
    s.nav = false;
    if (Neo.parkour && Neo.parkour.busy()) Neo.parkour.stop();
    // A failed cycle is stopped, not still shown as running with Start disabled.
    if (cfg().on) Neo.save({ farm: { on: false } });
  }
  function isTree(c) {
    return !!c && c.type === 'TREE' && c.meta && c.meta.seedItemId === seed();
  }
  function ready(c, now) {
    if (!isTree(c)) return false;
    var m = c.meta;
    var at = Number(m.plantedAt || m.lastGrownAt || 0);
    return at > 0
      ? now - at >= Math.max(1000, (Number(m.growTime) || Number(cfg().growMs) / 1000 || 60) * 1000)
      : Number(m.growthStage) >= 4;
  }
  function playerTile() {
    var me = game().me;
    if (!me || !me.pos) return null;
    return { x: Math.floor((me.pos.x + 11) / T), y: Math.floor((me.pos.y + 13) / T) };
  }
  function captureRadius() {
    return Math.max(4, Math.min(400, Number(cfg().captureRadius) || 40));
  }
  function findDepot(ignoreSaved) {
    var w = world(), barns = [], available = [], me = playerTile();
    if (!w || !Array.isArray(w.blocks)) {
      return { found: 0, available: 0, selected: null, error: 'Waiting for the world grid' };
    }
    w.blocks.forEach(function (row, y) {
      if (!Array.isArray(row)) return;
      row.forEach(function (c, x) {
        if (!c || c.type !== 'BARN_BLOCK') return;
        var b = { x: x, y: y };
        barns.push(b);
        if (y > 0 && type(x, y - 1) === 'AIR') available.push(b);
      });
    });
    var old = !ignoreSaved && cfg().planWorld === w.name && cfg().plan && cfg().plan.drop && cfg().plan.drop[0];
    function preferred(b) {
      return old && b.x === old.x && (b.y === old.y || b.y === old.y + 1);
    }
    available.sort(function (a, b) {
      if (!!preferred(a) !== !!preferred(b)) return preferred(a) ? -1 : 1;
      var da = me ? Math.abs(a.x - me.x) + Math.abs(a.y - 1 - me.y) : a.y * 1000 + a.x;
      var db = me ? Math.abs(b.x - me.x) + Math.abs(b.y - 1 - me.y) : b.y * 1000 + b.x;
      return da - db || a.y - b.y || a.x - b.x;
    });
    var selected = available[0] || null;
    if (selected) {
      // Adjacent barn tiles form one physical depot. Loot can merge/settle on
      // either tile, not necessarily on the tile chosen for dropping.
      var left = selected.x, right = selected.x;
      while (available.some(function (b) { return b.y === selected.y && b.x === left - 1; })) left -= 1;
      while (available.some(function (b) { return b.y === selected.y && b.x === right + 1; })) right += 1;
      selected.tiles = available.filter(function (b) {
        return b.y === selected.y && b.x >= left && b.x <= right;
      }).map(function (b) { return { x: b.x, y: b.y }; });
    }
    return { found: barns.length, available: available.length, selected: selected,
      error: !barns.length ? 'BARN_BLOCK not found in the loaded world'
        : !available.length ? 'BARN_BLOCK found, but every depot has a block directly above it' : '' };
  }
  function nearBarn(d, barn) {
    var b = barn || s.barn;
    return !!b && (b.tiles || [b]).some(function (tile) {
      return Math.abs(d.x + 8 - (tile.x * T + 16)) <= T * 0.8 &&
        Math.abs(d.y + 8 - tile.y * T) <= T * 0.9;
    });
  }
  function resources(where, wanted) {
    return Neo.actions.groundDrops().map(function (d) {
      return { id: d.id, type: String(d.itemType || d.type || '').toUpperCase(),
        count: d.count || 1, x: d.pos && d.pos.x, y: d.pos && d.pos.y };
    }).filter(function (d) {
      if (d.id == null || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return false;
      if (wanted ? d.type !== wanted : d.type !== seed() && d.type !== crop()) return false;
      if (where === 'barn') return nearBarn(d);
      return !nearBarn(d) && s.cells.some(function (p) {
        return Math.abs(d.x + 8 - (p.x * T + 16)) <= T * 1.8 &&
          Math.abs(d.y + 8 - (p.y * T + 16)) <= T * 1.8;
      });
    });
  }
  function settle(now) {
    s.quietUntil = now + Math.max(800, Math.min(10000, Number(cfg().lootSettleMs) || 1500));
  }
  function move(x, y, exact) {
    if (s.nav) return true;
    var me = game().me;
    if (exact && me && me.pos && me.isGrounded &&
        Math.abs(me.pos.x + 11 - (x * T + 16)) <= 10 &&
        Math.floor((me.pos.y + 13) / T) === y) return false;
    if (!exact && Neo.actions.inReach(x, y, 3.1)) return false;
    s.nav = true;
    var gen = s.generation;
    var done = function (err) {
      if (gen !== s.generation) return;
      s.nav = false;
      if (err) fail('Cannot reach ' + x + ',' + y + ': ' + err);
      else {
        var end = game().me;
        var arrived = exact ? end && end.pos && end.isGrounded &&
          Math.abs(end.pos.x + 11 - (x * T + 16)) <= 10 &&
          Math.floor((end.pos.y + 13) / T) === y : Neo.actions.inReach(x, y, 3.1);
        if (!arrived) fail('Route ended short of ' + x + ',' + y);
      }
    };
    var ok = exact
      ? Neo.parkour && Neo.parkour.goTo(x, y, done)
      : Neo.actions.navigateNear(x, y, done, 3);
    if (!ok) { s.nav = false; fail('No route to ' + x + ',' + y); }
    return true;
  }
  function operation(kind, item, target, send, done) {
    var before = item ? count(item) : 0;
    var c = target && cell(target.x, target.y);
    var health = c && c.health;
    if (!send()) { fail('Could not send ' + kind); return; }
    var p = Neo.actions.pending[kind === 'mine' || kind === 'plant' ? 'place' : kind];
    s.pending = { kind: kind, item: item, target: target, before: before,
      health: health, at: Date.now(), opId: p && p.opId, done: done, ack: false };
    s.note = 'Waiting for ' + kind + ' confirmation';
  }
  function pending(now) {
    var p = s.pending;
    if (!p) return false;
    var c = p.target && cell(p.target.x, p.target.y);
    var empty = p.target && type(p.target.x, p.target.y) === 'AIR';
    var ok = p.kind === 'drop' ? count(p.item) <= p.before - p.target.count
      : p.kind === 'pickup' ? count(p.item) > p.before
      : p.kind === 'place' ? type(p.target.x, p.target.y) === p.item && count(p.item) < p.before
      : p.kind === 'plant' ? isTree(c) && count(p.item) < p.before
      : empty || (c && Number.isFinite(c.health) && c.health < p.health) || p.ack;
    if (ok) {
      s.pending = null;
      s.nextAt = now + Math.max(180, Number(cfg().hitDelayMs) || 220);
      if (p.done) p.done();
    } else if (now - p.at > 8000) {
      fail('No server confirmation for ' + p.kind + '; stopped to avoid duplicate actions');
    }
    return true;
  }
  function pick(d) {
    var me = game().me;
    if (!me || !me.pos) return false;
    var close = Math.abs(me.pos.x + 11 - (d.x + 8)) < 16 &&
      Math.abs(me.pos.y + 13 - (d.y + 8)) < 21;
    if (!close) {
      var rows = world().blocks, best = null, score = Infinity;
      for (var y = Math.floor(d.y / T) - 1; y <= Math.floor(d.y / T) + 1; y += 1) {
        for (var x = Math.floor(d.x / T) - 1; x <= Math.floor(d.x / T) + 1; x += 1) {
          if (!Neo.parkour.standable(rows, x, y)) continue;
          var px = x * T + 16, py = (y + 1) * T - 13;
          if (Math.abs(px - d.x - 8) >= 16 || Math.abs(py - d.y - 8) >= 21) continue;
          var dist = Math.abs(px - me.pos.x - 11) + Math.abs(py - me.pos.y - 13);
          if (dist < score) { score = dist; best = { x: x, y: y }; }
        }
      }
      if (!best) { fail('No pickup position for loot at ' + Math.floor(d.x / T) + ',' + Math.floor(d.y / T)); return true; }
      move(best.x, best.y, true);
      return true;
    }
    operation('pickup', d.type, { id: d.id }, function () {
      return Neo.actions.pickup(d.id);
    }, function () { s.stats.picked += 1; settle(Date.now()); });
    return true;
  }
  function gather(where, wanted) {
    var list = resources(where, wanted), me = Neo.actions.player();
    if (!me) return false;
    list.sort(function (a, b) {
      return Math.hypot(a.x - me.x, a.y - me.y) - Math.hypot(b.x - me.x, b.y - me.y);
    });
    if (!list.length) return false;
    var slots = Neo.player.snapshot().slots;
    if (count(list[0].type) >= 200) {
      if (where === 'field') deposit(s.phase);
      else fail('Farm stack is full; unload before fetching more');
      return true;
    }
    if (slots.max > 0 && slots.used >= slots.max && !count(list[0].type)) {
      if (where === 'field' && (count(seed()) || count(crop()))) deposit(s.phase);
      else fail('No inventory slot for farm loot; free a slot before restarting');
      return true;
    }
    return pick(list[0]);
  }
  function safe(p) {
    var protect = cfg().plan && cfg().plan.protect || [];
    return s.cells.some(function (c) { return key(c) === key(p); }) &&
      type(p.x, p.y + 1) === 'WOODEN_PLATFORM' &&
      !protect.some(function (c) { return key(c) === key(p); }) &&
      !nearBarn({ x: p.x * T + 8, y: (p.y + 1) * T - 16 });
  }
  function mine(p, tree, now) {
    if (!safe(p)) { fail('Work cell/support changed; refusing to mine'); return; }
    if (move(p.x, p.y, false)) return;
    var c = cell(p.x, p.y);
    if (tree ? !ready(c, now) : type(p.x, p.y) !== crop()) {
      fail('Mining target changed; refusing to break another block');
      return;
    }
    if (!s.target || key(s.target) !== key(p)) { s.target = p; s.hits = 0; }
    if (s.hits >= Math.max(1, Number(cfg().maxHits) || 4)) {
      fail('Hit limit reached at ' + key(p) + '; check permissions / max hits');
      return;
    }
    s.hits += 1;
    operation('mine', null, p, function () { return Neo.actions.mineHit(p.x, p.y); });
  }
  function deposit(next) {
    s.phase = 'deposit';
    s.afterDeposit = next;
  }
  function initialize() {
    var w = world(), f = cfg(), p = f.plan || {};
    if (!w || !w.name) return false;
    if (f.planWorld && f.planWorld !== w.name) {
      fail('Saved farm belongs to another world; rescan in this world first'); return false;
    }
    if (!seed() || f.layoutVersion !== 2 || f.planWorld !== w.name || !(p.plant || []).length && !(p.break || []).length) {
      if (!capture(true)) { fail(s.setupError); return false; }
      f = cfg(); p = f.plan || {};
    }
    if (!seed() || !crop() || seed() === crop()) { fail('Choose a seed type first'); return false; }
    if (f.planWorld !== w.name) { fail('Capture a platform plan in this world first'); return false; }
    var depot = findDepot();
    if (!depot.selected) { fail(depot.error); return false; }
    s.barn = depot.selected;
    var seen = {};
    s.cells = (p.plant || []).concat(p.break || []).filter(function (c) {
      if (!c || !Number.isInteger(c.x) || !Number.isInteger(c.y) || seen[key(c)]) return false;
      seen[key(c)] = true;
      return true;
    });
    if (!s.cells.length) { fail('No work cells: use Capture platforms'); return false; }
    var bad = s.cells.filter(function (c) {
      var t = type(c.x, c.y);
      return !safe(c) || (t !== 'AIR' && t !== crop() && !isTree(cell(c.x, c.y)));
    })[0];
    if (bad) { fail('Plan cell ' + bad.x + ',' + bad.y + ' is protected, occupied by ' +
      (type(bad.x, bad.y) || 'AIR') + ' or has no platforms under it; recapture it'); return false; }
    s.world = w.name;
    splitZones();
    s.signature = signature();
    s.initialized = true;
    return true;
  }
  function tick(now) {
    if (!s.running) return;
    var inventory = Neo.player && Neo.player.snapshot();
    if (inventory && inventory.inventoryReady === false) {
      if (inventory.inventoryError) {
        fail('Inventory sync lost: ' + inventory.inventoryError + '. Re-enter the world, then restart the farm.');
      } else {
        s.note = 'Waiting for the initial inventory snapshot';
      }
      return;
    }
    if (!s.initialized && !initialize()) return;
    if (!world() || world().name !== s.world) { fail('World changed; recapture before continuing'); return; }
    if (s.signature !== signature()) { fail('Farm plan/crop changed; restart the farm'); return; }
    if (!Neo.config.master) { stop(); return; }
    if (s.nav || pending(now) || now < s.nextAt) return;
    if (type(s.barn.x, s.barn.y) !== 'BARN_BLOCK') { fail('Warehouse removed'); return; }
    var blockCount = count(crop()), seedCount = count(seed());
    if (['harvest', 'process-break', 'process-collect'].indexOf(s.phase) !== -1 &&
        (blockCount >= 200 || seedCount >= 200)) {
      deposit(s.phase);
      return;
    }
    s.note = s.phase;
    if (s.phase === 'harvest') {
      if (s.target && type(s.target.x, s.target.y) === 'AIR') {
        s.stats.harvested += 1; s.target = null; s.hits = 0; settle(now);
      }
      var trees = rowCells(s.cells.filter(function (p) { return ready(cell(p.x, p.y), now); }), 'harvest');
      if (trees.length) { mine(trees[0], true, now); return; }
      // Blocks left on the work cells by an interrupted cycle are recycled
      // before anything is sown, so a restart never refuses the plan.
      var leftover = nearestCells(s.cells.filter(function (p) { return type(p.x, p.y) === crop(); }));
      if (leftover.length) {
        s.target = leftover[0]; s.hits = 0; s.phase = 'process-break'; return;
      }
      if (gather('field')) return;
      if (now < s.quietUntil) return;
      if (blockCount || resources('barn', crop()).length || resources('field', crop()).length) {
        deposit('block-fetch');
      } else {
        // Seeds already in the bag can be sown directly. Do not drop them only
        // to pick them up again when there is no material left to recycle.
        s.phase = 'seed-fetch';
      }
    } else if (s.phase === 'deposit') {
      if (move(s.barn.x, s.barn.y - 1, true)) return;
      var item = seedCount > 0 ? seed() : blockCount > 0 ? crop() : '';
      if (item) {
        var amount = count(item);
        operation('drop', item, { count: amount }, function () {
          return Neo.actions.drop(item, amount, { x: s.barn.x * T + 8, y: s.barn.y * T - 16 });
        }, function () { s.stats.dropped += amount; settle(Date.now()); });
        return;
      }
      if (now < s.quietUntil) return;
      s.batch = 0;
      s.phase = s.afterDeposit;
    } else if (s.phase === 'block-fetch') {
      if (blockCount > 0) { s.phase = 'process-place'; return; }
      if (gather('barn', crop())) return;
      if (gather('field', crop())) return;
      if (now < s.quietUntil) return;
      s.phase = 'seed-fetch';
    } else if (s.phase === 'process-place') {
      if (!blockCount && !resources('barn', crop()).length && !resources('field', crop()).length) {
        s.phase = 'seed-fetch'; return;
      }
      if (!blockCount) { reverseProcessing(); return; }
      var candidates = s.processing.filter(function (p) {
        return safe(p) && type(p.x, p.y) === 'AIR';
      });
      var work = rowCells(candidates, 'fill')[0];
      if (!work) {
        if (s.processing.some(function (p) { return type(p.x, p.y) === crop(); })) {
          reverseProcessing(); return;
        }
        fail('No free processing cell above a platform; check the reserved processing tier'); return;
      }
      if (approachPlacement(work)) return;
      s.target = work; s.hits = 0;
      operation('place', crop(), work, function () { return Neo.actions.place(work.x, work.y, crop()); },
        function () {
          // Fill the row before starting its reverse breaking pass.
          if (!count(crop()) || !s.processing.some(function (p) { return safe(p) && type(p.x, p.y) === 'AIR'; })) {
            reverseProcessing();
          }
        });
    } else if (s.phase === 'process-break') {
      if (s.target && type(s.target.x, s.target.y) === 'AIR') {
        s.stats.broken += 1; s.batch += 1; s.target = null; s.hits = 0;
        settle(now);
      }
      if (!s.target) {
        s.target = rowCells(s.cells.filter(function (p) { return type(p.x, p.y) === crop(); }), 'break')[0];
        s.hits = 0;
      }
      if (!s.target) { s.phase = 'process-collect'; return; }
      mine(s.target, false, now);
    } else if (s.phase === 'process-collect') {
      if (gather('field')) return;
      if (now < s.quietUntil) return;
      delete s.sweeps.fill;
      delete s.sweeps.break;
      if (seedCount > 0 && (blockCount || resources('barn', crop()).length)) {
        deposit('block-fetch');
      } else s.phase = 'block-fetch';
    } else if (s.phase === 'seed-fetch') {
      if (blockCount || resources('barn', crop()).length || resources('field', crop()).length) {
        s.phase = 'block-fetch'; return;
      }
      if (seedCount) { s.phase = 'plant'; return; }
      if (gather('barn', seed())) return;
      s.phase = 'wait';
    } else if (s.phase === 'plant') {
      if (blockCount) { deposit('block-fetch'); return; }
      var empty = rowCells(s.planting.filter(function (p) { return safe(p) && type(p.x, p.y) === 'AIR'; }), 'plant');
      if (!empty.length) { deposit('wait'); return; }
      if (!seedCount) { s.phase = 'seed-fetch'; return; }
      var target = empty[0];
      if (move(target.x, target.y, false)) return;
      operation('plant', seed(), target, function () {
        return Neo.actions.plant(target.x, target.y, seed(),
          Math.max(1, Math.round((Number(cfg().growMs) || 33000) / 1000)));
      }, function () { s.stats.planted += 1; });
    } else if (s.phase === 'wait') {
      var mature = s.cells.some(function (p) { return ready(cell(p.x, p.y), now); });
      if (mature) { s.phase = 'harvest'; s.stats.cycles += 1; return; }
      var growing = s.cells.some(function (p) { return isTree(cell(p.x, p.y)); });
      s.note = growing ? 'Waiting for server-confirmed tree growth' : 'No seeds or trees; add seeds to the barn';
    }
  }
  function start() {
    stop();
    s.running = true; s.initialized = false; s.error = null; s.phase = 'harvest';
    s.note = 'Checking platform plan'; s.pending = null; s.target = null;
    s.hits = 0; s.batch = 0; s.quietUntil = 0; s.nextAt = 0; s.stats = freshStats();
    s.sweeps = {}; s.processing = []; s.planting = []; s.processingRow = null;
  }
  function stop() {
    s.running = false; s.generation += 1; s.nav = false;
    if (!s.error) { s.phase = 'idle'; s.note = 'Stopped'; }
    if (Neo.parkour && Neo.parkour.busy()) Neo.parkour.stop();
  }
  function allowPickup(id) {
    if (!s.running || !Neo.config.master || cfg().mode !== 'recycle' || !s.barn) return true;
    var d = Neo.actions.groundDrops().find(function (drop) { return String(drop.id) === String(id); });
    if (!d || !d.pos) return true;
    var item = String(d.itemType || d.type || '').toUpperCase();
    if ((item === seed() || item === crop()) && count(item) >= 200) return false;
    if (!nearBarn({ x: d.pos.x, y: d.pos.y })) return true;
    if (item === seed()) return s.phase === 'seed-fetch';
    if (item === crop()) return s.phase === 'block-fetch' && count(crop()) < 200;
    return true;
  }
  function capture(keepRunning) {
    if (!keepRunning && Neo.farm) Neo.farm.stop();
    s.setupError = '';
    function unavailable(reason) {
      s.setupError = reason;
      if (!keepRunning) { s.error = reason; s.note = reason; s.phase = 'error'; }
      if (Neo.patch && Neo.farm && Neo.farm.status) Neo.patch('farm', Neo.farm.status());
      return false;
    }
    var w = world();
    if (!w || !w.blocks || !w.name) return unavailable('Waiting for the world grid');
    var depot = findDepot(true);
    if (!depot.selected) return unavailable(depot.error);
    var b = depot.selected;
    var p = { break: [], plant: [], drop: [], protect: [] }, seedTypes = {};
    w.blocks.forEach(function (row, y) {
      if (!Array.isArray(row)) return;
      row.forEach(function (c, x) {
        if (!c) return;
        if (c.type === 'TREE' && c.meta && c.meta.seedItemId) seedTypes[c.meta.seedItemId] = true;
      });
    });
    if (!Object.keys(seedTypes).length && Neo.player) {
      var inventory = Neo.player.snapshot().inventory || {};
      Object.keys(inventory).forEach(function (id) {
        if (/_SEED$/.test(id) && inventory[id] > 0) seedTypes[id] = true;
      });
    }
    var chosen = seed() || (Object.keys(seedTypes).length === 1 ? Object.keys(seedTypes)[0] : '');
    if (!chosen) return unavailable('Choose one seed type; the world/bag has no unique crop');
    // Radius selects nearby platform runs, but never cuts a connected row in
    // half. A separate distant platform island is still outside the farm.
    var radius = captureRadius(), me = playerTile();
    var grown = (seed() && crop()) || chosen.replace(/_SEED$/, '');
    var included = {};
    w.blocks.forEach(function (row, y) {
      if (!Array.isArray(row) || me && Math.abs(y - me.y) > radius) return;
      for (var x = 0; x < row.length; x += 1) {
        if (type(x, y) !== 'WOODEN_PLATFORM' || type(x, y + 1) === 'WOODEN_PLATFORM') continue;
        var first = x;
        while (x + 1 < row.length && type(x + 1, y) === 'WOODEN_PLATFORM' &&
            type(x + 1, y + 1) !== 'WOODEN_PLATFORM') x += 1;
        if (!me || first <= me.x + radius && x >= me.x - radius) {
          for (var col = first; col <= x; col += 1) included[col + ',' + y] = true;
        }
      }
    });
    w.blocks.forEach(function (row, y) {
      if (!Array.isArray(row)) return;
      row.forEach(function (c, x) {
        if (!c) return;
        if (c.type !== 'BARN_BLOCK' && !included[x + ',' + y]) return;
        // A platform resting on another platform is a placed work block, not a
        // foundation: it stays recyclable and never becomes a new work cell.
        var stacked = type(x, y + 1) === 'WOODEN_PLATFORM';
        if (c.type === 'BARN_BLOCK' || (c.type === 'WOODEN_PLATFORM' && !stacked)) {
          p.protect.push({ x: x, y: y });
        }
        if (c.type !== 'WOODEN_PLATFORM' || stacked || y < 1) return;
        var above = cell(x, y - 1);
        if (nearBarn({ x: x * T + 8, y: y * T - 16 }, b)) return;
        var spot = { x: x, y: y - 1 };
        if (above && above.type !== 'AIR') {
          // Trees I set up are the harvest; blocks left by an interrupted cycle
          // join the recycling batch instead of blocking the plan.
          if (above.type === 'TREE' && above.meta && above.meta.seedItemId === chosen) p.break.push(spot);
          else if (grown && above.type === grown) p.break.push(spot);
          return;
        }
        p.plant.push(spot);
      });
    });
    p.drop = [{ x: b.x, y: b.y }];
    if (!p.plant.length && !p.break.length) {
      return unavailable('No matching trees/free cells above WOODEN_PLATFORM within ' + radius + ' tiles');
    }
    var growth = 0;
    w.blocks.forEach(function (row) {
      if (!Array.isArray(row)) return;
      row.forEach(function (c) {
        if (c && c.type === 'TREE' && c.meta && c.meta.seedItemId === chosen &&
            Number(c.meta.growTime) > 0) growth = Number(c.meta.growTime) * 1000;
      });
    });
    Neo.save({ farm: { mode: 'recycle', plan: p, planWorld: w.name,
      seedType: chosen, grownType: crop() || chosen.replace(/_SEED$/, ''), layoutVersion: 2,
      growMs: growth || Number(cfg().growMs) || 33000 } });
    s.error = null;
    s.barn = b;
    s.cells = p.plant.concat(p.break);
    splitZones();
    s.note = 'Found depot at ' + b.x + ',' + b.y + ' and ' +
      (p.plant.length + p.break.length) + ' work cells';
    if (!keepRunning) s.phase = 'idle';
    if (Neo.patch && Neo.farm && Neo.farm.status) Neo.patch('farm', Neo.farm.status());
    return true;
  }
  Neo.net.pickupGuard = allowPickup;
  Neo.net.onMessage(function (msg) {
    var p = s.pending;
    if (!s.running || !msg || !msg.type) return;
    if (msg.inventoryDecodeError) {
      fail('Inventory sync lost: ' + msg.inventoryDecodeError + '. Re-enter the world, then restart the farm.');
      return;
    }
    if (!p) return;
    var matches = msg.opId ? msg.opId === p.opId
      : p.target && (msg.id != null ? String(msg.id) === String(p.target.id)
        : msg.x != null && msg.x === p.target.x && msg.y === p.target.y);
    if (!matches) return;
    if (/_reject$/.test(msg.type)) {
      // The game's own proximity pickup may have won the race. A confirmed
      // inventory increase is success, even if our redundant request is rejected.
      if (p.kind === 'pickup' && count(p.item) > p.before) { pending(Date.now()); return; }
      fail(msg.type + ': ' + (msg.reason || 'rejected')); return;
    }
    if ((msg.type === 'block_ack' || msg.type === 'block_update_ack') && p.kind === 'mine') p.ack = true;
  });
  Neo.farmCycle = {
    start: start, stop: stop, tick: tick, capture: capture,
    depotStatus: findDepot,
    ready: ready, allowPickup: allowPickup,
    status: function () {
      var depot = findDepot();
      var planted = s.cells.filter(function (p) { return isTree(cell(p.x, p.y)); }).length;
      return { on: s.running, mode: 'recycle', phase: s.phase, error: s.error, note: s.note,
        seedType: seed(), grownType: crop(), seeds: count(seed()), blocks: count(crop()),
        planted: planted, grown: s.cells.filter(function (p) { return ready(cell(p.x, p.y), Date.now()); }).length,
         plantable: s.cells.length, dropSpot: s.initialized && s.running ? s.barn : depot.selected,
         processingRow: s.processingRow, processingCells: s.processing.length,
         plantingCells: s.planting.length, sharedTier: s.processing.length > 0 && s.planting.length === s.cells.length,
        depot: depot, setupError: s.setupError, stats: s.stats || freshStats(),
        bag: Neo.player ? Neo.player.snapshot().slots : { used: 0, max: 0 } };
    }
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
