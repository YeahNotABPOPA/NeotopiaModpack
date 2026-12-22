/**
 * Neo Toolkit — world cleaner (MAIN world).
 *
 * Empties a world in a predictable sweep: top-to-bottom, left-to-right. Lava and
 * other hazards are mined first (from a safe distance, never while standing in
 * them) so the rest of the sweep never has to walk next to a live lava tile.
 *
 * The cleaner never touches the world's structure by default: bedrock, locks,
 * portals, doors, signs, chests, spawners, gates and NPCs are preserved, and the
 * farm plan's `protect` tiles are honoured too. The bag is swept when it fills,
 * keeping the tools, the rod, the bait and the seeds.
 *
 * Movement is delegated to `Neo.actions.navigateNear` (AutoParkour), so a tile on
 * a ledge or behind a wall is reached instead of skipped.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.cleaner) return;

  var TILE = Neo.TILE || 32;
  var HAZARD_RE = /LAVA|SPIKES?|SPIKE_?TRAP|MAGMA|FIRE|FLAME|THORN|SAW|CACTUS/;
  var KEEP_RE = /SEED|ROD|BAIT|WRENCH|FIST|PHONE/;

  function cfg() {
    return Neo.config.cleaner || {};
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

  function key(x, y) {
    return x + ',' + y;
  }

  function compile(pattern, fallback) {
    // an empty alternative (`A||B`, or a cleared text box) would compile to "match
    // everything" and silently queue nothing / drop nothing. Strip them first.
    function clean(value) {
      return String(value == null ? '' : value).split('|').map(function (part) {
        return part.trim();
      }).filter(Boolean).join('|');
    }
    var source = clean(pattern) || clean(fallback) || '$^';
    try {
      return new RegExp(source, 'i');
    } catch (e) {
      try {
        return new RegExp(clean(fallback) || '$^', 'i');
      } catch (e2) {
        return new RegExp('$^');
      }
    }
  }

  function protectedSet() {
    var set = {};
    var plan = (Neo.config.farm && Neo.config.farm.plan) || {};
    var list = Array.isArray(plan.protect) ? plan.protect : [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && typeof list[i].x === 'number') set[key(list[i].x, list[i].y)] = true;
    }
    return set;
  }

  var state = {
    on: false,
    phase: 'idle',       // idle | sweep | drop | moving | done
    queue: [],
    index: 0,
    nav: false,
    navAt: 0,
    worldName: '',
    hitTarget: '',
    hits: 0,
    hitUntil: 0,
    lastHitAt: 0,
    lastDropAt: 0,
    lastTickAt: 0,
    lastBuildAt: 0,
    token: 0,
    error: null,
    note: '',
    skip: {},
    failCounts: {},
    givenUp: {},
    stats: { broken: 0, lava: 0, dropped: 0, picked: 0, failed: 0, leftHazard: 0, scanned: 0, cycles: 0 }
  };

  function emptyStats() {
    return { broken: 0, lava: 0, dropped: 0, picked: 0, failed: 0, leftHazard: 0, scanned: 0, cycles: 0 };
  }

  function blocked(k) {
    var until = state.skip[k];
    return !!until && until > Date.now();
  }

  function skipFor(k, ms) {
    state.skip[k] = Date.now() + (ms || 8000);
  }

  function removeQueued(k) {
    for (var i = state.queue.length - 1; i >= 0; i -= 1) {
      if (key(state.queue[i].x, state.queue[i].y) === k) state.queue.splice(i, 1);
    }
  }

  /**
   * A tile that cannot be walked to or does not break must not be retried forever
   * (and must not keep the sweep in a stalled "everything is skipped" state). It
   * gets three chances, then it is dropped from this run and counted as failed.
   */
  function failTile(k, x, y, why) {
    var tries = (state.failCounts[k] || 0) + 1;
    state.failCounts[k] = tries;
    if (tries >= 3) {
      state.givenUp[k] = true;
      removeQueued(k);
      state.stats.failed += 1;
      note('gave up on ' + x + ',' + y + ' (' + why + ', ' + tries + ' tries)');
      return;
    }
    skipFor(k, tries === 1 ? 9000 : 16000);
    note('skipped ' + x + ',' + y + ' (' + why + '), retry ' + tries + '/3');
  }

  function note(text, bad) {
    state.note = text || '';
    if (bad) state.error = text || '';
    else state.error = null;
  }

  // ---------------------------------------------------------------- queue

  /**
   * Every block the cleaner may remove, in sweep order. Hazards are flagged, but
   * they keep their place in the sweep: lava is only ever mined from within reach
   * (never walked to first), so queueing it at the front used to make the bot
   * cross the whole world for a tile it then failed to break.
   */
  function buildQueue() {
    var rows = grid();
    if (!rows) return [];
    var f = cfg();
    var preserve = compile(f.preserve, 'BEDROCK|(^|_)LOCK|PORTAL|DOOR|SIGN|CHEST|SPAWN|GATE|ENTRANCE|NPC|MONSTER|PLAYER');
    var keep = compile(String(f.keep || '') + '|SEED|ROD|BAIT|WRENCH|FIST|PHONE', KEEP_RE.source);
    var protect = protectedSet();
    var all = [];
    var lava = [];
    var width = 0;
    for (var r = 0; r < rows.length; r += 1) width = Math.max(width, rows[r] ? rows[r].length : 0);

    for (var y = 0; y < rows.length; y += 1) {
      var row = rows[y];
      if (!Array.isArray(row)) continue;
      for (var x = 0; x < row.length; x += 1) {
        var cell = row[x];
        var type = cell && typeof cell.type === 'string' ? cell.type : '';
        if (!type || type === 'AIR') continue;
        if (state.givenUp[key(x, y)]) continue;
        if (preserve.test(type)) continue;
        if (keep.test(type)) continue;
        if (protect[key(x, y)]) continue;
        var item = { x: x, y: y, type: type, lava: HAZARD_RE.test(type) };
        (item.lava ? lava : all).push(item);
      }
    }

    function order(list) {
      var s = f.sweepStyle !== undefined ? Number(f.sweepStyle) : 0;
      // style 1: staircase (diagonal from top-left)
      if (s === 1) {
        return list.sort(function (a, b) {
          var sa = a.x + a.y, sb = b.x + b.y;
          if (sa !== sb) return sa - sb;
          return a.x - b.x;
        });
      }
      // style 2: column-by-column (left-to-right, top-to-bottom per column)
      if (s === 2) {
        return list.sort(function (a, b) {
          if (a.x !== b.x) return a.x - b.x;
          return a.y - b.y;
        });
      }
      // style 0 (default): snake/boustrophedon — left-to-right on row 1,
      // right-to-left on row 2, left-to-right on row 3, etc.
      return list.sort(function (a, b) {
        if (a.y !== b.y) return a.y - b.y;
        // even rows (0-indexed): left to right; odd rows: right to left
        if (a.y % 2 === 0) return a.x - b.x;
        return b.x - a.x;
      });
    }

    var out = order(all.concat(lava));

    state.lastBuildAt = Date.now();
    state.stats.scanned = out.length;
    return out;
  }

  // ---------------------------------------------------------------- actions

  function slotsFull() {
    if (!Neo.player) return false;
    var snap = Neo.player.snapshot();
    return snap.slots.max > 0 && snap.slots.used >= snap.slots.max;
  }

  function dropTick() {
    var f = cfg();
    if (f.dropWhenFull === false) {
      state.phase = 'sweep';
      return;
    }
    // one drop per ~0.7 s; the server inventory lags and the same stack would be
    // sent again and again otherwise
    if (Date.now() - (state.lastDropAt || 0) < 700) return;
    var stack = Neo.actions.dropOne(KEEP_RE);
    if (stack) {
      state.lastDropAt = Date.now();
      state.stats.dropped += stack.count;
      note('dropped ' + stack.count + ' x ' + Neo.tileName(stack.type));
      return;
    }
    if (!slotsFull()) {
      state.phase = 'sweep';
      return;
    }
    note('bag full and nothing droppable: keep clearing', true);
    state.phase = 'sweep';
  }

  function approach(x, y, what) {
    if (Neo.actions.inReach(x, y, 3.1)) return false;
    var k = key(x, y);
    if (state.nav) {
      // never let a single unreachable tile eat the whole sweep: after a few
      // seconds the walk is dropped and the tile is retried or given up on
      if (Date.now() - (state.navAt || 0) > 7000) {
        if (Neo.parkour && Neo.parkour.busy()) Neo.parkour.stop();
        state.nav = false;
        failTile(k, x, y, 'the walk took too long');
      }
      return true;
    }
    state.nav = true;
    state.navAt = Date.now();
    var tok = state.token;
    note('walking to ' + what + ' ' + x + ',' + y);
    var ok = Neo.actions.navigateNear(x, y, function (err) {
      if (tok !== state.token) return;
      state.nav = false;
      if (err) failTile(k, x, y, err);
      state.phase = 'sweep';
    }, 6);
    if (!ok) {
      state.nav = false;
      return false;
    }
    return true;
  }

  /**
   * Lava in reach always goes first, so the bot never walks a route that ends next
   * to a live lava tile; the rest follows the sweep order. Tiles already in reach
   * always win, otherwise a far-away top row would stall the whole world.
   */
  function pickTarget() {
    if (!state.queue.length) return -1;
    var f = cfg();
    var i;
    if (f.lavaFirst !== false) {
      // a hazard is only touched from inside the reach radius (3 tiles). Breaking
      // it first then keeps the nearby lanes safe, and the bot never walks toward
      // lava that is far away.
      for (i = 0; i < state.queue.length; i += 1) {
        var lava = state.queue[i];
        if (!lava.lava || blocked(key(lava.x, lava.y))) continue;
        if (Neo.actions.inReach(lava.x, lava.y, 3.1)) return i;
      }
    }
    for (i = 0; i < state.queue.length; i += 1) {
      var near = state.queue[i];
      if (near.lava && f.lavaFirst !== false) continue;
      if (blocked(key(near.x, near.y))) continue;
      if (Neo.actions.inReach(near.x, near.y, 3.1)) return i;
    }
    // nothing in reach: walk to the closest of the next few sweep-order tiles,
    // but never to a hazard - hazards are reach-only
    var me = Neo.actions.playerTile();
    var best = -1;
    var bestD = Infinity;
    var limit = Math.min(state.queue.length, 80);
    for (i = 0; i < limit; i += 1) {
      var t = state.queue[i];
      if (t.lava) continue;
      if (blocked(key(t.x, t.y))) continue;
      var d = me ? Math.abs(t.x - me.x) + Math.abs(t.y - me.y) : i;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    return best;
  }

  function onlyHazardsLeft() {
    if (!state.queue.length) return false;
    for (var i = 0; i < state.queue.length; i += 1) {
      if (!state.queue[i].lava) return false;
    }
    return true;
  }

  function dropQueueEntry(index) {
    var t = state.queue[index];
    if (!t) return;
    // the tile may still show in the cached grid for a frame; do not hammer it
    skipFor(key(t.x, t.y), 1500);
    state.queue.splice(index, 1);
  }

  function resetRun(name) {
    // a new world means a new sweep: carrying the old queue, skips and counters
    // over left the cleaner "clearing" a world it had already finished
    state.worldName = name;
    state.queue = [];
    state.skip = {};
    state.failCounts = {};
    state.givenUp = {};
    state.hitTarget = '';
    state.hits = 0;
    state.hitUntil = 0;
    state.nav = false;
    state.phase = 'sweep';
    state.stats = emptyStats();
    if (Neo.parkour && Neo.parkour.busy()) Neo.parkour.stop();
  }

  function sweepTick(now) {
    var f = cfg();
    var w = world();
    if (!w || !Array.isArray(w.blocks) || !w.blocks.length) {
      // leaving/entering a world must not be mistaken for "nothing to clear"
      state.phase = 'waiting';
      note('waiting for a world');
      return;
    }
    var name = w.name || '';
    if (name && name !== state.worldName) resetRun(name);

    if (!state.queue.length) {
      state.queue = buildQueue();
      if (!state.queue.length) {
        state.phase = 'done';
        note('nothing to clear: every block matches the preserve/keep filters');
        return;
      }
      note('sweeping ' + name + ': ' + state.queue.length + ' blocks queued');
    }

    var blocksBrokenThisTick = 0;
    var maxBlocksPerTick = Number(f.blocksPerTick || 1);
    var hitDelay = Math.max(180, Number(f.hitDelayMs) || 260);
    var hitBudget = Math.max(1000, Number(f.hitBudgetMs) || 2500);

    // Break up to blocksPerTick blocks in this tick
    while (blocksBrokenThisTick < maxBlocksPerTick) {
      var index = pickTarget();
      if (index < 0) {
        // Nothing pickable right now
        if (state.queue.length) {
          if (onlyHazardsLeft()) {
            state.stats.leftHazard = state.queue.length;
            state.queue = [];
            state.phase = 'done';
            return;
          }
          state.phase = 'sweep';
          note('waiting: ' + state.queue.length + ' tile(s) skipped, retrying shortly');
          return;
        }
        state.phase = 'done';
        return;
      }
      var target = state.queue[index];
      var type = typeAt(target.x, target.y);
      if (!type || type === 'AIR') {
        dropQueueEntry(index);
        continue; // try next block in this same tick
      }

      // Walk to the block if needed (async, returns true if walking started)
      if (approach(target.x, target.y, 'the block')) return;

      if (!Neo.actions.inReach(target.x, target.y, 3.1)) {
        state.phase = 'sweep';
        return;
      }

      var k = key(target.x, target.y);
      // Respect hit delay between swings
      if (now - state.lastHitAt < hitDelay) return;
      state.lastHitAt = now;

      Neo.actions.mineHit(target.x, target.y);

      var gone = Neo.actions.isAir(target.x, target.y);
      if (!gone && now < (state.hitUntil || 0)) {
        // Block still alive but within time budget - will retry next tick
        return;
      }
      if (!gone) {
        // Time budget exceeded for this block - skip it
        failTile(k, target.x, target.y, 'survived hit budget');
        continue;
      }

      // Block broken!
      state.stats.broken += 1;
      if (target.lava) state.stats.lava += 1;
      skipFor(k, 2200);
      dropQueueEntry(index);
      blocksBrokenThisTick++;
      state.hitTarget = '';
      state.hits = 0;
      state.hitUntil = 0;

      if (f.pickup) {
        var got = Neo.actions.pickupNear(null, 42);
        if (got) state.stats.picked += got.count || 1;
      }
      note('cleared ' + (target.type ? Neo.tileName(target.type) : 'block') + ' at ' + target.x + ',' + target.y +
        ' · ' + state.stats.broken + ' done');
    }

    state.stats.cycles += 1;
  }

  function tick(now) {
    if (!state.on) return;
    if (state.error && now < (state.lastTickAt + 1200)) return;
    if (!Neo.game.inWorld()) {
      note('waiting for a world');
      return;
    }
    if (slotsFull() && cfg().dropWhenFull !== false && Neo.actions.droppable(KEEP_RE)) {
      state.phase = 'drop';
      dropTick();
      return;
    }
    if (state.phase === 'drop') {
      state.phase = 'sweep';
    }
    if (state.phase === 'done') {
      // never call a world finished from a stale read: entering another world
      // between the last sweep and this tick must reset the run and continue
      var check = Neo.game.read(true);
      var checkWorld = check && check.world ? check.world : null;
      var checkName = (checkWorld && checkWorld.name) || '';
      if (checkName && checkName !== state.worldName) {
        resetRun(checkName);
        state.queue = buildQueue();
      } else {
        note('world cleared: ' + state.stats.broken + ' blocks removed, ' + state.stats.lava +
          ' lava, ' + state.stats.failed + ' unreachable' +
          (state.stats.leftHazard ? ', ' + state.stats.leftHazard + ' hazard(s) out of reach' : ''));
        Neo.save({ cleaner: { on: false } });
        return;
      }
    }
    state.phase = 'sweep';
    try {
      sweepTick(now);
    } catch (e) {
      state.error = 'error: ' + (e && e.message ? e.message : e);
    }
    state.stats.cycles += 1;
  }

  // -------------------------------------------------------------- lifecycle

  function begin() {
    if (Neo.actions) Neo.actions.stopFishing();
    // force a fresh traversal: starting right after a world switch must not queue
    // the previous (already cleared) world from the 220 ms read cache
    var fresh = Neo.game.read(true);
    var startWorld = fresh && fresh.world ? fresh.world : null;
    state.on = true;
    state.token += 1;
    state.index = 0;
    state.nav = false;
    state.navAt = 0;
    state.worldName = (startWorld && startWorld.name) || '';
    state.queue = buildQueue();
    state.phase = 'sweep';
    state.error = null;
    state.hitTarget = '';
    state.hits = 0;
    state.hitUntil = 0;
    state.skip = {};
    state.failCounts = {};
    state.givenUp = {};
    state.stats = emptyStats();
    state.stats.scanned = state.queue.length;
    note(state.queue.length + ' blocks queued, lava is mined only within reach');
    Neo.patch('cleaner', status());
  }

  function halt() {
    state.on = false;
    state.token += 1;
    state.queue = [];
    state.nav = false;
    state.phase = 'idle';
    state.hitTarget = '';
    state.hits = 0;
    state.hitUntil = 0;
    state.skip = {};
    state.failCounts = {};
    state.givenUp = {};
    if (Neo.parkour && Neo.parkour.busy()) Neo.parkour.stop();
    Neo.patch('cleaner', status());
  }

  function start() {
    Neo.actions.stopFishing();
    Neo.save({ master: true, cleaner: { on: true } });
  }

  function stop() {
    Neo.save({ cleaner: { on: false } });
  }

  function status() {
    return {
      on: state.on,
      phase: state.phase,
      note: state.note,
      error: state.error,
      remaining: state.queue.length,
      scanned: state.stats.scanned,
      stats: state.stats,
      bag: Neo.player ? Neo.player.snapshot().slots : { used: 0, max: 10 },
      at: Date.now()
    };
  }

  Neo.onConfig(function (c) {
    var want = !!(c.master && c.cleaner && c.cleaner.on);
    if (want && !state.on) begin();
    else if (!want && state.on) halt();
  });

  function onTick() {
    if (!state.on) return;
    var now = Date.now();
    if (now - state.lastTickAt < 160) return;
    state.lastTickAt = now;
    tick(now);
    Neo.patch('cleaner', status());
  }

  document.addEventListener('neo-tick', onTick);
  setInterval(onTick, 220);
  setInterval(function () {
    if (!state.on) return;
    Neo.patch('cleaner', status());
  }, 900);

  Neo.net.onMessage(function (msg) {
    if (!msg || !msg.type || !state.on) return;
    if (msg.type === 'force_disconnect' || /captcha/i.test(msg.type) || /captcha/i.test(msg.reason || '')) {
      note('stopped: the server sent ' + (msg.reason || msg.type), true);
      stop();
    }
  });

  Neo.cleaner = {
    start: start,
    stop: stop,
    status: status,
    rebuild: function () {
      // a manual rebuild is also the way to retry the tiles the last sweep gave up on
      state.skip = {};
      state.failCounts = {};
      state.givenUp = {};
      state.hitTarget = '';
      state.hits = 0;
      state.hitUntil = 0;
      state.stats.leftHazard = 0;
      state.stats.failed = 0;
      state.queue = buildQueue();
      state.lastBuildAt = Date.now();
      Neo.patch('cleaner', status());
      return state.queue.length;
    },
    queue: function () {
      return state.queue;
    },
    state: state
  };

  Neo.patch('cleaner', status());
})(typeof globalThis !== 'undefined' ? globalThis : this);
