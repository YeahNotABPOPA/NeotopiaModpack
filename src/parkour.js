/**
 * Neo Toolkit — AutoParkour (MAIN world).
 *
 * A jump-aware planner plus a small driver, so the player can be sent to any tile
 * across ledges, gaps and up platforms:
 *
 *   plan      A* over "standable" tiles (free at the body row, ground underneath).
 *             A move is a walk, a drop off a ledge, a single jump (up to 2 rows and
 *             3 tiles across) or a double jump (up to 4 rows). Tiles between the
 *             start and the landing have to be clear, so it never plans a path
 *             through a wall, lava or spikes.
 *   drive     synthetic keydown/keyup, exactly like the fishing bot: the client runs
 *             its own physics, so pressing the real keys is the only honest input.
 *             Jump is edge-triggered (one press per jump, a second press for the
 *             double jump), and a watchdog replans instead of grinding into a wall.
 *
 * Physics from the client: tile 32 px, player 22x26, gravity 0.4, jump -8.2,
 * walk 5.5 px/frame — a single jump clears 2 rows, two jumps clear 4.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.parkour) return;

  var TILE = Neo.TILE || 32;
  var PLAYER_W = 22;
  var PLAYER_H = 26;

  // block table from the client (rev/ba.json): anything not listed here is a wall,
  // so an unknown dungeon variant is never treated as a hole to fall into
  var SOFT = {
    AIR: 1, FIST: 1, WRENCH: 1, PHONE: 1, TREE: 1, WALLPAPER: 1, SIGN: 1, WHITE_DOOR: 1,
    GEMS: 1, CAVE_BG: 1, WATER: 1, DUNGEON_PORTAL: 1, DUNGEON_CHEST: 1,
    DUNGEON_RELIC_CACHE: 1, DUNGEON_KEY: 1, DUNGEON_DOOR: 1, SHOOTER_BLOCK: 1,
    SOCCER_QUEUE: 1, SOCCER_WATCH: 1, SOCCER_STADIUM: 1, SOCCER_ARENA: 1,
    FISHING_ROD: 1, FISH_COMMON: 1, FISH_RARE: 1, FISH_LEGENDARY: 1,
    TACKLE_BOX: 1, BULLETIN_BOARD: 1, PUNCH_JAMMER: 1
  };
  // Explicit activatable solids from rev/cfg/items.json. Only a confirmed open
  // state makes these passable; never guess access to a closed entrance.
  var OPENABLE = { STATUE: 1, ART_CANVAS: 1, DISPLAY_BLOCK: 1, MARKETPLACE_BLOCK: 1,
    DG: 1, AA: 1, MUSIC: 1, ENT2: 1, TD: 1, ENG: 1, CHEST: 1,
    CRAFTING_BENCH: 1, STONE_FURNACE: 1, ENTRANCE: 1, LUNAR_RESEARCH_MODULE: 1,
    LCD_TV: 1, DUSKSTEEL_PORTCULLIS: 1 };
  var HAZARD_RE = /LAVA|SPIKES?|SPIKE_?TRAP|MAGMA|FIRE|FLAME|THORN|SAW|CACTUS/;
  // wooden platforms are one-way: the body passes through them from below and from
  // the side, but they still support the feet. Treating them as walls (the old
  // behaviour) made the planner refuse every route that walked under a platform.
  var PLATFORM_RE = /(^|_)(PLATFORM|PLAT2)(_|$)/;
  // the planner refuses to stand on a hazard even when some decoration is technically
  // walkable, so lava lakes are crossed the long way round or jumped over
  var HARD = { LAVA: 1, SPIKES: 1, BEDROCK: 1, WORLD_LOCK: 1 };

  // ------------------------------------------------------------- grid helpers

  function inside(grid, x, y) {
    var row = grid[y];
    return !!row && x >= 0 && x < row.length;
  }

  function typeAt(grid, x, y) {
    if (!inside(grid, x, y)) return '';
    var cell = grid[y][x];
    return cell && typeof cell.type === 'string' ? cell.type : '';
  }

  function isPlatform(grid, x, y) {
    if (!inside(grid, x, y)) return false;
    return PLATFORM_RE.test(typeAt(grid, x, y));
  }

  function isSolid(grid, x, y) {
    if (!inside(grid, x, y)) return true;      // outside the world is a wall
    var type = typeAt(grid, x, y);
    if (!type) return false;
    if (isPlatform(grid, x, y)) return false;  // pass-under platform
    if (HARD[type]) return true;
    if (HAZARD_RE.test(type)) return true;
    var cell = grid[y][x];
    if (OPENABLE[type] && cell.meta && cell.meta.isOpen === true) return false;
    if (SOFT[type]) return false;
    return true;
  }

  /** Feet support: a solid block or a platform below. */
  function supports(grid, x, y) {
    return isSolid(grid, x, y) || isPlatform(grid, x, y);
  }

  function isHazard(grid, x, y) {
    if (!inside(grid, x, y)) return false;
    return HAZARD_RE.test(typeAt(grid, x, y));
  }

  function blocked(grid, x, y) {
    return isSolid(grid, x, y) || isHazard(grid, x, y);
  }

  /**
   * A tile the player can stand in: free, with solid ground under the feet, and that
   * ground is not lava or spikes — standing on top of a hazard burns, so those
   * columns become walls the route has to jump over or walk around.
   */
  function standable(grid, x, y) {
    if (y < 1) return false;
    if (blocked(grid, x, y)) return false;
    if (isHazard(grid, x, y + 1)) return false;
    return supports(grid, x, y + 1);
  }

  /** Is a hazard close enough that a careless step could touch it? */
  function hazardNear(grid, x, y) {
    for (var dy = -1; dy <= 1; dy += 1) {
      for (var dx = -2; dx <= 2; dx += 1) {
        if (isHazard(grid, x + dx, y + dy)) return true;
      }
    }
    return false;
  }

  function clearColumn(grid, x, y, rows) {
    for (var i = 0; i < rows; i += 1) {
      if (blocked(grid, x, y - i)) return false;
    }
    return true;
  }

  /**
   * The arc of a jump: the columns between start and landing have to be open at the
   * body row for the first half and at the landing row for the second, which is a
   * good enough stand-in for the real collision without simulating every frame.
   */
  function arcClear(grid, x, y, tx, ty) {
    // A vertical jump through a one-way platform needs room for the body on
    // the landing tier, not an extra empty tile above it. A low ceiling may
    // stop the ascent and still let the feet land on the platform.
    if (tx === x && ty < y) return clearColumn(grid, x, y, y - ty + 1);
    var steps = Math.max(Math.abs(tx - x), Math.abs(ty - y));
    if (steps <= 1) return true;
    var rise = Math.max(1, y - ty);
    if (!clearColumn(grid, x, y, rise + 1)) return false;
    for (var i = 1; i < steps; i += 1) {
      var t = i / steps;
      var cx = Math.round(x + ((tx - x) * i) / steps);
      // one row higher through the middle: the jump arc clears a 1-tile pit of
      // lava or spikes instead of the route being walled off by it
      var lift = t > 0.2 && t < 0.8 ? 1 : 0;
      var cy = Math.round(y + ((ty - y) * i) / steps) - lift;
      if (!inside(grid, cx, cy) || blocked(grid, cx, cy)) return false;
      if (t < 0.5 && blocked(grid, cx, cy - 1)) return false;
    }
    return !blocked(grid, tx, ty) && !blocked(grid, tx, ty - 1);
  }

  var DIRS = [-1, 1];

  /** Every move out of a standing node: walk, drop, jump, double jump. */
  function moves(grid, node) {
    var out = [];
    var x = node.x;
    var y = node.y;
    var i;
    var dx;

    // A one-way platform is not a wall or an edge to walk around. The client's
    // Down/S input temporarily disables platform collision so we can descend.
    if (isPlatform(grid, x, y + 1)) {
      for (var below = y + 1; below < Math.min(grid.length - 1, y + 31); below += 1) {
        if (blocked(grid, x, below)) break;
        if (standable(grid, x, below)) {
          out.push({ x: x, y: below, cost: 0.8 + (below - y) * 0.3, jump: 0, drop: true });
          break;
        }
      }
    }

    for (i = 0; i < DIRS.length; i += 1) {
      dx = DIRS[i];
      var nx = x + dx;
      if (standable(grid, nx, y)) {
        out.push({ x: nx, y: y, cost: 1, jump: 0 });
        continue;
      }
      // step off the edge and fall until there is ground again
      if (blocked(grid, nx, y)) continue;
      for (var fy = y + 1; fy <= y + 30; fy += 1) {
        if (fy >= grid.length - 1) break;
        if (blocked(grid, nx, fy)) break;
        if (standable(grid, nx, fy)) {
          out.push({ x: nx, y: fy, cost: 1 + (fy - y) * 0.3, jump: 0 });
          break;
        }
      }
    }

    for (dx = -4; dx <= 4; dx += 1) {
      for (var rise = -1; rise <= 4; rise += 1) {
        if (!dx && rise <= 0) continue;
        if (!rise && Math.abs(dx) < 2) continue;   // that is a walk or a drop
        var tx = x + dx;
        var ty = y - rise;
        if (ty < 1) continue;
        if (!standable(grid, tx, ty)) continue;

        var dist = Math.abs(dx);
        if (rise <= 0) {
          // jump across a gap at the same height or downwards
          if (dist > 5) continue;
          if (!arcClear(grid, x, y, tx, ty)) continue;
          out.push({ x: tx, y: ty, cost: 2 + dist * 0.6, jump: dist >= 2 ? 1 : 1 });
        } else if (rise <= 2) {
          // a single jump clears two rows
          if (dist > 3) continue;
          if (!arcClear(grid, x, y, tx, ty)) continue;
          out.push({ x: tx, y: ty, cost: 2 + dist * 0.7 + rise, jump: 1 });
        } else {
          // three or four rows need the double jump
          if (dist > 3) continue;
          if (!clearColumn(grid, x, y, rise + 1)) continue;
          if (!standable(grid, tx, ty)) continue;
          if (!arcClear(grid, x, y, tx, ty)) continue;
          out.push({ x: tx, y: ty, cost: 3 + dist + rise * 1.2, jump: 2 });
        }
      }
    }
    return out;
  }

  function key(x, y) {
    return x + ',' + y;
  }

  /**
   * A* over standing tiles. Returns an array of {x, y, jump} waypoints (the start
   * excluded) or null when the goal cannot be reached.
   */
  function plan(grid, from, to, opts) {
    if (!grid || !grid.length || !from || !to) return null;
    var limit = (opts && opts.maxNodes) || 12000;
    var start = { x: from.x, y: from.y };
    if (!inside(grid, start.x, start.y)) return null;
    if (start.x === to.x && start.y === to.y) return [];

    var gScore = {};
    var came = {};
    var open = [{ x: start.x, y: start.y, g: 0, f: 0 }];
    gScore[key(start.x, start.y)] = 0;
    var expanded = 0;
    var closest = null;
    var closestH = Infinity;

    function h(x, y) {
      return Math.abs(x - to.x) + Math.abs(y - to.y) * 1.2;
    }

    function buildTo(node) {
      var path = [];
      var cur = { x: node.x, y: node.y };
      var curKey = key(cur.x, cur.y);
      var guard = 0;
      while (came[curKey] && guard < 4000) {
        path.unshift({ x: cur.x, y: cur.y, jump: came[curKey].jump, drop: !!came[curKey].drop });
        cur = { x: came[curKey].x, y: came[curKey].y };
        curKey = key(cur.x, cur.y);
        guard += 1;
      }
      return path;
    }

    while (open.length && expanded < limit) {
      // the open list stays tiny on a 100x60 world; a sort is cheaper than a heap
      open.sort(function (a, b) {
        return a.f - b.f;
      });
      var cur = open.shift();
      expanded += 1;
      var curH = h(cur.x, cur.y);
      if (curH < closestH) {
        closestH = curH;
        closest = { x: cur.x, y: cur.y };
      }
      if (cur.x === to.x && cur.y === to.y) return buildTo(cur);
      if (cur.g > (gScore[key(cur.x, cur.y)] || 0) + 0.0001) continue;
      var outs = moves(grid, cur);
      for (var i = 0; i < outs.length; i += 1) {
        var next = outs[i];
        var g = cur.g + next.cost;
        var k = key(next.x, next.y);
        if (gScore[k] !== undefined && g >= gScore[k]) continue;
        gScore[k] = g;
        came[k] = { x: cur.x, y: cur.y, jump: next.jump, drop: !!next.drop };
        open.push({ x: next.x, y: next.y, g: g, f: g + h(next.x, next.y) });
      }
    }
    // nothing reaches the goal: with `partial` we still walk to the closest tile we
    // can stand on, so an unreachable goal (a jump the client cannot make) becomes a
    // step towards it instead of a dead stop
    if (opts && opts.partial && closest && !(closest.x === start.x && closest.y === start.y)) {
      return buildTo(closest);
    }
    return null;
  }

  // ------------------------------------------------------------- keyboard

  var keysDown = {};

  function editableFocused() {
    var el = document.activeElement;
    if (!el) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ||
      el.isContentEditable === true;
  }

  function fireKey(type, name) {
    var code = name === 'a' || name === 'd' || name === 'w' || name === 's'
      ? 'Key' + name.toUpperCase() : 'Space';
    try {
      root.dispatchEvent(new KeyboardEvent(type, {
        key: name, code: code, bubbles: true, cancelable: true
      }));
    } catch (e) {
      /* ignore */
    }
  }

  function setKey(name, down) {
    if (!!keysDown[name] === !!down) return;
    keysDown[name] = !!down;
    fireKey(down ? 'keydown' : 'keyup', name);
  }

  function releaseKeys() {
    for (var name in keysDown) {
      if (keysDown[name]) fireKey('keyup', name);
      delete keysDown[name];
    }
  }

  root.addEventListener('blur', releaseKeys);
  root.addEventListener('beforeunload', releaseKeys);

  // ------------------------------------------------------------- state

  var state = {
    on: false,
    phase: 'idle',        // idle | planning | walking | done | error
    path: [],
    index: 0,
    goal: null,
    error: null,
    planAt: 0,
    attemptAt: 0,
    fails: 0,
    lastPos: null,
    stuckAt: 0,
    jumpAt: 0,
    jumpReleaseAt: 0,
    secondJumpAt: 0,
    secondJumpPressAt: 0,
    dropReleaseAt: 0,
    dropAtIndex: -1,
    dropOriginY: 0,
    dropStartedAt: 0,
    dropTryAt: 0,
    dropAttempts: 0,
    jumpRow: 0,
    partial: false,
    callback: null
  };

  var ticker = 0;

  function cfg() {
    return Neo.config.move || {};
  }

  function goal() {
    var f = cfg();
    if (f.parkourX == null || f.parkourY == null) return null;
    var x = Number(f.parkourX);
    var y = Number(f.parkourY);
    if (!(x >= 0) || !(y >= 0)) return null;   // -1 is "no goal picked yet"
    return { x: x | 0, y: y | 0 };
  }

  function me() {
    var live = Neo.game.livePlayer && Neo.game.livePlayer();
    if (live && live.pos) return live;
    var g = Neo.game.read(false);
    return g && g.me && g.me.pos ? g.me : null;
  }

  function world() {
    var g = Neo.game.read(false);
    return g && g.world ? g.world : null;
  }

  function rowOf(pos) {
    return Math.floor((pos.y + 13) / TILE);
  }

  function colOf(pos) {
    return Math.floor((pos.x + PLAYER_W / 2) / TILE);
  }

  /** Nearest tile a player can actually stand on, so a click on a wall still works. */
  function nearestStandable(grid, x, y) {
    if (standable(grid, x, y)) return { x: x, y: y };
    for (var r = 1; r <= 6; r += 1) {
      for (var dy = -r; dy <= r; dy += 1) {
        for (var dx = -r; dx <= r; dx += 1) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          if (standable(grid, x + dx, y + dy)) return { x: x + dx, y: y + dy };
        }
      }
    }
    return null;
  }

  // ------------------------------------------------------------- driver

  function steer(dx, band) {
    if (Math.abs(dx) <= band) {
      setKey('a', false);
      setKey('d', false);
      return;
    }
    var dir = dx > 0 ? 1 : -1;
    setKey('d', dir > 0);
    setKey('a', dir < 0);
  }

  function stopMoving() {
    state.dropReleaseAt = 0;
    state.dropAtIndex = -1;
    state.dropTryAt = 0;
    state.dropAttempts = 0;
    state.jumpReleaseAt = 0;
    state.secondJumpAt = 0;
    state.secondJumpPressAt = 0;
    setKey('a', false);
    setKey('d', false);
    setKey('w', false);
    setKey('s', false);
  }

  function replan(now, grid, pos) {
    var target = goal();
    if (!target) {
      stop('no goal: pick a tile first');
      return false;
    }
    var from = { x: colOf(pos), y: rowOf(pos) };
    var goalTile = nearestStandable(grid, target.x, target.y) || target;
    var path = plan(grid, from, goalTile, { maxNodes: 12000 });
    var partial = false;
    if (!path) {
      // the goal may need a jump the client cannot make: walk as close as we can
      // instead of refusing to move at all
      path = plan(grid, from, goalTile, { maxNodes: 12000, partial: true });
      partial = !!path;
    }
    if (!path) {
      // a module waiting for this walk must not hang on a dead route
      stop('no path from ' + from.x + ',' + from.y + ' to ' + goalTile.x + ',' + goalTile.y);
      return false;
    }
    state.partial = partial;
    state.path = path;
    state.index = 0;
    state.dropAtIndex = -1;
    state.goal = goalTile;
    state.phase = path.length ? 'walking' : 'done';
    state.error = partial ? 'goal unreachable: walking to the closest tile' : null;
    state.planAt = now;
    state.lastPos = { x: pos.x, y: pos.y };
    state.stuckAt = now;
    return true;
  }

  /** Arrived (or walked as close as the route allows): release the keys and stop. */
  function finish() {
    state.on = false;
    state.phase = 'done';
    state.path = [];
    state.index = 0;
    stopMoving();
    if (ticker) {
      clearInterval(ticker);
      ticker = 0;
    }
    complete(null);
    Neo.patch('parkour', status());
  }

  function stop(reason) {
    state.on = false;
    state.phase = reason ? 'error' : 'idle';
    state.error = reason || null;
    state.path = [];
    state.index = 0;
    stopMoving();
    if (ticker) {
      clearInterval(ticker);
      ticker = 0;
    }
    complete(reason || 'stopped');
    Neo.patch('parkour', status());
  }

  /** Fire the one-shot caller callback (auto farm / cleaner navigation). */
  function complete(error) {
    var cb = state.callback;
    state.callback = null;
    if (!cb) return;
    Promise.resolve().then(function () {
      try {
        cb(error || null);
      } catch (e) {
        /* ignore */
      }
    });
  }

  function tick() {
    if (!state.on) return;
    if (!Neo.config.master) {
      stop('toolkit paused');
      return;
    }
    var now = Date.now();
    if (document.hidden && !(Neo.focus && Neo.focus.active())) {
      stopMoving();
      return;
    }
    var g = world();
    var grid = g && g.blocks;
    var pos = me();
    if (!grid || !pos) {
      stopMoving();
      state.error = 'waiting for the world snapshot';
      return;
    }
    if (editableFocused()) {
      stopMoving();
      return;
    }

    if (state.phase === 'done') {
      finish();
      return;
    }
    if (state.phase !== 'walking') {
      if (now - state.planAt > 500) replan(now, grid, pos.pos);
      if (state.phase !== 'walking') return;
    }
    if (!state.path.length) {
      finish();
      return;
    }

    // progress watchdog: replan from here instead of pushing into the same wall
    if (!state.lastPos ||
      Math.abs(pos.pos.x - state.lastPos.x) + Math.abs(pos.pos.y - state.lastPos.y) > 6) {
      state.lastPos = { x: pos.pos.x, y: pos.pos.y };
      state.stuckAt = now;
    } else if (now - state.stuckAt > (state.dropAtIndex === state.index && state.dropAttempts ? 1800 : 1200)) {
      state.fails += 1;
      if (state.fails > 4) {
        stop('stuck at ' + colOf(pos.pos) + ',' + rowOf(pos.pos));
        return;
      }
      stopMoving();
      state.phase = 'planning';
      state.planAt = 0;
      return;
    }

    var wp = state.path[state.index];
    var centerX = pos.pos.x + PLAYER_W / 2;
    var row = rowOf(pos.pos);
    var aimX = wp.x * TILE + TILE / 2;
    var dx = aimX - centerX;
    var last = state.index === state.path.length - 1;

    if (Math.abs(dx) <= (last ? 10 : 8) && row === wp.y && pos.isGrounded === true) {
      if (last) {
        stopMoving();
        finish();
        return;
      }
      state.index += 1;
      wp = state.path[state.index];
      aimX = wp.x * TILE + TILE / 2;
      dx = aimX - centerX;
    }

    var rise = row - wp.y;            // positive: the waypoint is above us
    var gap = Math.abs(wp.x - colOf(pos.pos));
    var vx = pos.vel ? pos.vel.x : 0;
    var grounded = pos.isGrounded === true;

    if (state.dropReleaseAt && (now >= state.dropReleaseAt ||
        !grounded && now - state.dropStartedAt >= 35 && pos.pos.y + PLAYER_H > state.dropOriginY + 2)) {
      setKey('s', false);
      state.dropReleaseAt = 0;
      state.dropTryAt = now + 150;
    }
    if (wp.drop) {
      setKey('w', false);
      state.jumpReleaseAt = 0;
      state.secondJumpAt = 0;
      state.secondJumpPressAt = 0;
      steer(dx, 5);
      if (state.dropAtIndex !== state.index) {
        state.dropAtIndex = state.index;
        state.dropAttempts = 0;
        state.dropTryAt = 0;
      }
      if (grounded && !state.dropReleaseAt && now >= state.dropTryAt &&
          Math.abs(dx) <= 6 && Math.abs(vx) < 1.5) {
        if (state.dropAttempts >= 3) {
          stop('platform drop not acknowledged at ' + colOf(pos.pos) + ',' + row);
          return;
        }
        state.dropAttempts += 1;
        state.dropStartedAt = now;
        state.dropOriginY = pos.pos.y + PLAYER_H;
        state.dropReleaseAt = now + 250;
        setKey('s', true);
      }
      // Release as soon as the feet clear the source platform. A bounded retry
      // handles a missed input frame, without holding Down through the next tier.
      return;
    }
    setKey('s', false);

    var needJump = false;
    if (grounded && rise > 0 && Math.abs(dx) < TILE * 1.3) needJump = true;
    if (grounded && rise <= 0 && gap >= 2 && Math.abs(dx) < TILE * 2.2) needJump = true;

    if (needJump && now >= (state.jumpAt || 0)) {
      state.jumpAt = now + 450;
      state.jumpReleaseAt = now + 360;
      state.jumpRow = wp.y;
      state.secondJumpAt = wp.jump === 2 ? now + 450 : 0;
      setKey('w', true);
    } else if (state.jumpReleaseAt && now >= state.jumpReleaseAt) {
      state.jumpReleaseAt = 0;
      setKey('w', false);
    }
    // the second jump belongs at the apex: pressing at a fixed delay either wastes
    // the height (too early) or lands first (too late), so watch the vertical speed
    var apex = pos.vel && pos.vel.y > -1.5;
    if (state.secondJumpAt && !grounded && (apex || now >= state.secondJumpAt)) {
      state.secondJumpAt = 0;
      state.jumpReleaseAt = 0;
      setKey('w', false);
      // The client samples keys per physics tick: keyup + keydown in one task
      // is not an edge. Leave at least a frame for the released state.
      state.secondJumpPressAt = now + 35;
    } else if (state.secondJumpPressAt && now >= state.secondJumpPressAt) {
      state.secondJumpPressAt = 0;
      setKey('w', true);
      state.jumpAt = now + 350;
      state.jumpReleaseAt = now + 300;
    }

    var band = last ? 8 : (gap >= 2 ? 6 : 10);
    // next to lava or spikes: short taps only, so a late key press cannot slide us
    // into them. Never a jump either - the route already clears the hazard.
    var careful = hazardNear(grid, colOf(pos.pos), row);
    if (careful) {
      band = Math.min(band, 5);
      if (Math.abs(vx) > 1.6) {
        setKey('a', false);
        setKey('d', false);
      } else {
        steer(dx, band);
      }
      return;
    }
    steer(dx, band);
    if (Math.abs(dx) > TILE && Math.abs(vx) > 4.5 && Math.sign(vx) === Math.sign(dx)) {
      // already moving at full speed towards it: release so the jump keeps momentum
      steer(dx, 0);
    }
  }

  // One driver for both clocks: the 16 ms interval when the page is visible and
  // the bridge's worker tick when the tab is in the background (page timers are
  // clamped to once a second there, which is far too slow to steer a jump).
  var lastTickAt = 0;

  function onTick() {
    if (!state.on) return;
    var now = Date.now();
    if (now - lastTickAt < 14) return;
    lastTickAt = now;
    tick();
  }

  document.addEventListener('neo-tick', onTick);

  function status() {
    var picked = goal();
    return {
      on: state.on,
      phase: state.phase,
      error: state.error,
      // while walking, show the tile the planner actually aims at; while idle the
      // marker must still show the tile the user just clicked, otherwise the click
      // looks like it did nothing
      goal: state.on && state.goal ? state.goal : picked,
      pick: picked,
      steps: state.path.length,
      at: state.index,
      fails: state.fails,
      partial: state.partial
    };
  }

  function start() {
    if (state.on) return true;
    if (!Neo.config.master) {
      state.error = 'toolkit paused';
      state.phase = 'error';
      return false;
    }
    var pos = me();
    var g = world();
    if (!pos || !g || !g.blocks) {
      state.error = 'no world yet';
      state.phase = 'error';
      Neo.patch('parkour', status());
      return false;
    }
    if (!goal()) {
      state.error = 'no goal: pick a tile';
      state.phase = 'error';
      Neo.patch('parkour', status());
      return false;
    }
    // Both drivers press the same movement keys: fishing always yields, the walk
    // wins. This is unconditional because a fishing bot can still be live while
    // the flag reads off (switched off in another tab); refusing used to dead-lock
    // the farm and the cleaner, whose whole navigation goes through this module.
    if (Neo.actions && Neo.actions.stopFishing) Neo.actions.stopFishing();
    else if (Neo.config.fishing && Neo.config.fishing.on) Neo.save({ fishing: { on: false } });
    state.on = true;
    if (Neo.focus && Neo.focus.tick) Neo.focus.tick();
    state.phase = 'planning';
    state.path = [];
    state.index = 0;
    state.error = null;
    state.fails = 0;
    state.lastPos = null;
    state.planAt = 0;
    state.jumpAt = 0;
    state.jumpReleaseAt = 0;
    state.secondJumpAt = 0;
    state.secondJumpPressAt = 0;
    if (ticker) clearInterval(ticker);
    ticker = setInterval(onTick, 16);
    onTick();
    Neo.patch('parkour', status());
    return true;
  }

  function setGoal(tx, ty) {
    // store the tile the user actually clicked; the planner snaps to the nearest
    // standable tile for the walk, but the marker must move on every click
    Neo.save({ move: { parkourX: tx | 0, parkourY: ty | 0 } });
    Neo.publish(true);
    state.phase = 'planning';
    state.planAt = 0;
    state.path = [];
    state.error = null;
    state.goal = { x: tx | 0, y: ty | 0 };
    if (state.on) {
      var pos = me();
      var g = world();
      if (pos && g && g.blocks) replan(Date.now(), g.blocks, pos.pos);
    }
    Neo.patch('parkour', status());
  }

  function pick(on) {
    var next = on === undefined ? !Neo.config.move.parkourPicking : !!on;
    Neo.save({ move: { parkourPicking: next } });
    Neo.publish(true);
  }

  /**
   * Walk to a tile for another module (auto farm / world cleaner).
   *
   * `cb(errorOrNull)` fires exactly once: on arrival, on a dead route, or when the
   * walk is stopped/replaced. Modules use it to drive one step of their own state
   * machine instead of polling the driver.
   */
  function goTo(tx, ty, cb) {
    var done = typeof cb === 'function' ? cb : null;
    var g = world();
    var blocks = g && g.blocks;
    var pos = me();
    if (!pos || !blocks) {
      if (done) Promise.resolve().then(function () { done('no world yet'); });
      return false;
    }
    // the walk owns the movement keys; fishing is switched off instead of failing
    // the call (a stale flag or a live bot used to freeze the farm and the cleaner)
    if (Neo.actions && Neo.actions.stopFishing) Neo.actions.stopFishing();
    else if (Neo.config.fishing && Neo.config.fishing.on) Neo.save({ fishing: { on: false } });
    var spot = spotFor(blocks, tx | 0, ty | 0);
    // Notify the previous owner exactly once before installing the new callback.
    if (state.on) {
      stop('replaced by a new destination');
    }
    state.callback = done;
    Neo.save({ move: { parkourX: spot.x, parkourY: spot.y } });
    Neo.publish(true);
    state.phase = 'planning';
    state.planAt = 0;
    state.path = [];
    state.index = 0;
    state.goal = null;
    var ok = start();
    if (!ok) {
      var err = state.error || 'cannot start walking';
      // a dead route already fired the callback from stop(), so only report here
      // when it is still ours
      if (state.callback === done) {
        state.callback = null;
        if (done) Promise.resolve().then(function () { done(err); });
      }
      return false;
    }
    return true;
  }

  /** The tile the player would stand on for a click: the clicked tile when it is free,
   * otherwise the surface right above it (what a click on a stone floor means), and
   * only as a last resort the nearest standing tile. Never silently the row below.
   */
  function spotFor(grid, x, y) {
    if (!grid) return { x: x, y: y };
    if (standable(grid, x, y)) return { x: x, y: y };
    if (standable(grid, x, y - 1)) return { x: x, y: y - 1 };
    return nearestStandable(grid, x, y) || { x: x, y: y };
  }

  root.addEventListener('mousedown', function (ev) {
    if (!Neo.config.master || !Neo.config.move || !Neo.config.move.parkourPicking) return;
    if (ev.button !== 0) return;
    if (ev.target && ev.target.closest && ev.target.closest('#neo-toolkit')) return;
    var tile = Neo.visual && Neo.visual.tileAt ? Neo.visual.tileAt(ev.clientX, ev.clientY) : null;
    if (!tile) return;
    ev.preventDefault();
    ev.stopPropagation();
    var g = world();
    var spot = spotFor(g && g.blocks, tile.x, tile.y);
    setGoal(spot.x, spot.y);
  }, true);

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    if (!Neo.config.move || !Neo.config.move.parkourPicking) return;
    pick(false);
  }, true);

  Neo.parkour = {
    plan: plan,
    start: start,
    goTo: goTo,
    busy: function () {
      return !!state.on;
    },
    stop: function () {
      stop(null);
    },
    setGoal: setGoal,
    pick: pick,
    path: function () {
      return state.path;
    },
    status: status,
    standable: standable,
    solidAt: function (grid, x, y) {
      return isSolid(grid, x, y);
    },
    hazardAt: function (grid, x, y) {
      return isHazard(grid, x, y);
    }
  };
  Neo.onConfig(function () {
    if (!Neo.config.master && state.on) stop('toolkit paused');
  });
  void PLAYER_H;
})(typeof globalThis !== 'undefined' ? globalThis : this);
