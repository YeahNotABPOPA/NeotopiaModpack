/**
 * Neotopia core — transport-agnostic logic for auto-fishing.
 *
 * Loaded as a classic script in the browser (extension content script, MAIN world)
 * and as CommonJS in Node (console client). Exposes `globalThis.NeoCore`.
 *
 * Nothing here touches the DOM or the network: the caller supplies `send(msg)`
 * and feeds incoming messages into `Autofish.onMessage()`.
 */
(function (root) {
  'use strict';

  var TILE = 32;

  /**
   * What a fish is worth, in gems (from the client's own item catalogue).
   * `fishing_result` normally carries `sellValue`; this table is the fallback for
   * clients that only send the type, and lets the menu show what a catch was worth.
   */
  var FISH_PRICES = {
    FISH_COMMON: 9,
    FISH_COMMON_LARGE: 27,
    FISH_COMMON_PERFECT: 81,
    FISH_RARE: 30,
    FISH_RARE_LARGE: 90,
    FISH_RARE_PERFECT: 270,
    FISH_LEGENDARY: 100,
    FISH_LEGENDARY_LARGE: 300,
    FISH_LEGENDARY_PERFECT: 900,
    FISH_COMMON_REEDSTRIPE_PERCH: 9,
    FISH_COMMON_REEDSTRIPE_PERCH_LARGE: 27,
    FISH_COMMON_REEDSTRIPE_PERCH_PERFECT: 81,
    FISH_COMMON_PEBBLEBACK_GOBY: 9,
    FISH_COMMON_PEBBLEBACK_GOBY_LARGE: 27,
    FISH_COMMON_PEBBLEBACK_GOBY_PERFECT: 81,
    FISH_COMMON_SUNSTRIPE_TETRA: 9,
    FISH_COMMON_SUNSTRIPE_TETRA_LARGE: 27,
    FISH_COMMON_SUNSTRIPE_TETRA_PERFECT: 81,
    FISH_RARE_ROSEGLASS_VEILTAIL: 30,
    FISH_RARE_ROSEGLASS_VEILTAIL_LARGE: 90,
    FISH_RARE_ROSEGLASS_VEILTAIL_PERFECT: 270,
    FISH_RARE_AURORA_LANTERNFISH: 30,
    FISH_RARE_AURORA_LANTERNFISH_LARGE: 90,
    FISH_RARE_AURORA_LANTERNFISH_PERFECT: 270
  };

  /** Gems a fish type is worth: the catalogue price, or the rarity baseline. */
  function fishGems(type) {
    if (!type) return 0;
    if (FISH_PRICES[type]) return FISH_PRICES[type];
    if (/LEGENDARY/.test(type)) return 100;
    if (/RARE/.test(type)) return 30;
    if (/^FISH/.test(type)) return 9;
    return 0;
  }
  var WORLD_W = 100;
  var WORLD_H = 60;

  var FISHING = {
    TICK_MS: 20,
    START_PROGRESS: 30,
    ZONE_SIZE: 32,
    ACCEL_HOLD: 180,
    ACCEL_RELEASE: 120,
    ACCEL_REVERSE: 600,
    MAX_VEL: 72,
    GAIN_PER_S: 22.75,
    LOSS_PER_S: 10.25,
    FISH_SPEED_MIN: 26,
    FISH_SPEED_MAX: 62,
    TARGET_OFFSET_MIN: 18,
    TARGET_OFFSET_MAX: 50,
    EDGE_MARGIN: 6,
    BOUNCE: 0.3,
    DEFAULT_MIN_MS: 4000,
    DEFAULT_MAX_MS: 30000,
    CAST_TIMEOUT_MS: 5000,
    RESULT_HOLD_MS: 1800,
    DROP_ACK_TIMEOUT_MS: 2500
  };

  // ---------------------------------------------------------------- utilities

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function uid() {
    var c = typeof crypto !== 'undefined' ? crypto : null;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (ch) {
      var r = (Math.random() * 16) | 0;
      var val = ch === 'x' ? r : (r & 0x3) | 0x8;
      return val.toString(16);
    });
  }

  // ------------------------------------------------------------ NEOW snapshot

  var NEOW_MAGIC = 0x4e454f57;

  function bytesOf(input) {
    if (input instanceof Uint8Array) return input;
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (Array.isArray(input)) return new Uint8Array(input);
    throw new Error('unsupported binary input');
  }

  function decodeSnapshot(input, meta) {
    var bytes = bytesOf(input);
    var base = -1;
    if (bytes.length >= 4 && ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0 === NEOW_MAGIC) base = 0;
    else if (bytes.length >= 5 && ((bytes[1] << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0 === NEOW_MAGIC) base = 1;
    if (base < 0) throw new Error('not a NEOW snapshot');

    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var version = bytes[base + 4];
    if (version !== 3) throw new Error('unsupported snapshot version ' + version);

    var blockCount = dv.getUint16(base + 6, false);
    var runStart = base + 8;
    var runBytes = bytes.length - runStart;
    if (runBytes <= 0 || runBytes % 11 !== 0) throw new Error('bad run table');

    var width = (meta && meta.width) || WORLD_W;
    var height = (meta && meta.height) || WORLD_H;
    var nameById = {};
    var registry = (meta && meta.registry) || {};
    Object.keys(registry).forEach(function (name) {
      nameById[registry[name]] = name;
    });
    function nameOf(id) {
      if (nameById[id]) return nameById[id];
      return id === 0 ? 'AIR' : '#' + id;
    }

    var grid = [];
    for (var y = 0; y < height; y++) {
      var row = [];
      for (var x = 0; x < width; x++) row.push({ type: 'AIR', background: 'AIR', water: 'AIR', health: 0 });
      grid.push(row);
    }

    var expanded = 0;
    for (var off = runStart; off < bytes.length; off += 11) {
      var startId = dv.getUint16(off, false);
      var len = dv.getUint16(off + 2, false);
      var typeId = dv.getUint16(off + 4, false);
      var health = dv.getUint8(off + 6);
      var bgId = dv.getUint16(off + 7, false);
      var waterId = dv.getUint16(off + 9, false);
      expanded += len;
      var typeName = nameOf(typeId);
      var bgName = nameOf(bgId);
      var waterName = nameOf(waterId);
      for (var c = 0; c < len; c++) {
        var id = startId + c;
        var gy = Math.floor(id / width);
        var gx = id % width;
        if (gy >= 0 && gy < height && gx >= 0 && gx < width) {
          grid[gy][gx] = { type: typeName, background: bgName, water: waterName, health: health };
        }
      }
    }
    if (expanded !== blockCount) throw new Error('incomplete snapshot: ' + expanded + '/' + blockCount);
    return { width: width, height: height, grid: grid, blockCount: blockCount };
  }

  /** Binary block_update (opcode 7): x,y,type,health,flags,[bg],[water],uid */
  function decodeBlockUpdate(input) {
    var bytes = bytesOf(input);
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var p = 1;
    if (bytes.length < p + 9) return null;
    var x = dv.getUint16(p, false); p += 2;
    var y = dv.getUint16(p, false); p += 2;
    var typeId = dv.getUint16(p, false); p += 2;
    var health = dv.getUint8(p); p += 1;
    var flags = dv.getUint8(p); p += 1;
    var bgId = 0;
    var waterId = 0;
    if (flags & 1) { bgId = dv.getUint16(p, false); p += 2; }
    if (flags & 2) { waterId = dv.getUint16(p, false); p += 2; }
    var uidLen = dv.getUint8(p); p += 1;
    return { x: x, y: y, typeId: typeId, health: health, backgroundId: bgId, waterId: waterId, uidLen: uidLen };
  }

  // ------------------------------------------------------------- fishing sim

  function newSim(seed) {
    var s = {
      outcome: 'active',
      progress: FISHING.START_PROGRESS,
      fishY: 50,
      fishTargetY: 50,
      fishSpeed: 50,
      catchZoneY: 50,
      catchZoneSize: FISHING.ZONE_SIZE,
      catchZoneVel: 0,
      rngState: (seed >>> 0) || 1831565813
    };
    retarget(s);
    return s;
  }

  function rand(s) {
    var t = s.rngState | 0;
    t ^= t << 13;
    t ^= t >>> 17;
    t ^= t << 5;
    s.rngState = t >>> 0;
    return s.rngState / 4294967296;
  }

  function retarget(s) {
    var r = rand(s);
    var sign = r < 0.5 ? -1 : 1;
    var offset = FISHING.TARGET_OFFSET_MIN + Math.abs(r - 0.5) * 2 * (FISHING.TARGET_OFFSET_MAX - FISHING.TARGET_OFFSET_MIN);
    var next = s.fishY + sign * offset;
    if (next < FISHING.EDGE_MARGIN || next > 100 - FISHING.EDGE_MARGIN) next = s.fishY - sign * offset;
    s.fishTargetY = clamp(next, FISHING.EDGE_MARGIN, 100 - FISHING.EDGE_MARGIN);
    s.fishSpeed = FISHING.FISH_SPEED_MIN + rand(s) * (FISHING.FISH_SPEED_MAX - FISHING.FISH_SPEED_MIN);
  }

  /** One 20 ms server tick. Mutates and returns `s`. */
  function stepSim(s, holding, dt) {
    if (s.outcome !== 'active') return s;
    dt = dt || FISHING.TICK_MS / 1000;

    var delta = s.fishTargetY - s.fishY;
    if (Math.abs(delta) < 2) {
      retarget(s);
    } else {
      s.fishY += (delta > 0 ? 1 : -1) * s.fishSpeed * dt;
      s.fishY = clamp(s.fishY, 0, 100);
    }

    var reversing = holding ? s.catchZoneVel < 0 : s.catchZoneVel > 0;
    var accel = reversing ? FISHING.ACCEL_REVERSE : holding ? FISHING.ACCEL_HOLD : FISHING.ACCEL_RELEASE;
    s.catchZoneVel += (holding ? accel : -accel) * dt;
    s.catchZoneVel = clamp(s.catchZoneVel, -FISHING.MAX_VEL, FISHING.MAX_VEL);
    s.catchZoneY += s.catchZoneVel * dt;

    var half = s.catchZoneSize / 2;
    if (s.catchZoneY < half) {
      s.catchZoneY = half;
      s.catchZoneVel = Math.abs(s.catchZoneVel) * FISHING.BOUNCE;
    } else if (s.catchZoneY > 100 - half) {
      s.catchZoneY = 100 - half;
      s.catchZoneVel = -Math.abs(s.catchZoneVel) * FISHING.BOUNCE;
    }

    var inZone = Math.abs(s.fishY - s.catchZoneY) < half;
    s.progress += (inZone ? FISHING.GAIN_PER_S : -FISHING.LOSS_PER_S) * dt;
    s.progress = clamp(s.progress, 0, 100);
    if (s.progress <= 0) s.outcome = 'lost';
    else if (s.progress >= 100) s.outcome = 'won';
    return s;
  }

  function cloneSim(s) {
    return {
      outcome: s.outcome,
      progress: s.progress,
      fishY: s.fishY,
      fishTargetY: s.fishTargetY,
      fishSpeed: s.fishSpeed,
      catchZoneY: s.catchZoneY,
      catchZoneSize: s.catchZoneSize,
      catchZoneVel: s.catchZoneVel,
      rngState: s.rngState
    };
  }

  /** Predicts where the fish will be in `ticks` ticks (holding does not affect the fish). */
  function predictFishY(sim, ticks) {
    var c = cloneSim(sim);
    for (var i = 0; i < ticks; i += 1) stepSim(c, true);
    return c.fishY;
  }

  /**
   * Chooses whether to hold the reel for the next tick.
   *
   * Holding adds +vel (zone moves toward larger Y), releasing subtracts; the zone is a
   * double integrator, so we steer its velocity toward a value proportional to the
   * predicted tracking error instead of flipping on the sign of the error alone.
   *
   * @param {object} sim
   * @param {{ preferBleed?: boolean }} [opts] `preferBleed` pushes the zone off the fish
   *   (used to stay below the server's minimum session duration).
   * @param {boolean} [prevHolding]
   */
  function decideHolding(sim, opts, prevHolding) {
    opts = opts || {};
    var prev = typeof prevHolding === 'boolean' ? prevHolding : sim.__holding === true;
    var half = sim.catchZoneSize / 2;

    var targetY;
    if (opts.preferBleed) {
      // drive the zone to the edge it is already closest to: it moves away from the
      // fish instead of sweeping through it (which would keep progress ticking up)
      targetY = sim.catchZoneY <= sim.fishY ? 0 : 100;
    } else {
      // lead the fish by the input lag, otherwise the zone always trails behind it
      targetY = predictFishY(sim, Math.max(1, Math.min(12, opts.leadTicks || 3)));
    }

    var err = targetY - sim.catchZoneY;
    var vDesired = clamp(err * 6.5, -FISHING.MAX_VEL * 0.95, FISHING.MAX_VEL * 0.95);
    var need = vDesired - sim.catchZoneVel;

    var hold;
    if (need > 7) hold = true;
    else if (need < -7) hold = false;
    else if (Math.abs(sim.catchZoneVel) < 1.5) hold = prev;
    else hold = sim.catchZoneVel > 0;

    // never slam into a wall: if we are at an edge with velocity toward it, flip
    if (sim.catchZoneY <= half + 0.5 && sim.catchZoneVel < 0) hold = false;
    if (sim.catchZoneY >= 100 - half - 0.5 && sim.catchZoneVel > 0) hold = true;

    sim.__holding = hold;
    return hold;
  }

  /**
   * Advances the local sim by wall-clock time using the given holding state,
   * exactly like the client does (20 ms ticks, remainder carried).
   */
  function advanceSim(sim, holding, elapsedMs, remainder) {
    var acc = Math.max(0, remainder || 0) + Math.max(0, elapsedMs || 0);
    var ticks = 0;
    while (acc >= FISHING.TICK_MS && sim.outcome === 'active' && ticks < 500) {
      stepSim(sim, holding);
      acc -= FISHING.TICK_MS;
      ticks += 1;
    }
    return { remainder: acc, ticks: ticks };
  }

  /** Offline plan: runs the controller headlessly. Returns a trace + outcome. */
  function simulateFight(seed, options) {
    options = options || {};
    var minMs = options.minDurationMs == null ? FISHING.DEFAULT_MIN_MS : options.minDurationMs;
    var maxMs = options.maxDurationMs == null ? FISHING.DEFAULT_MAX_MS : options.maxDurationMs;
    var sim = newSim(seed);
    var holding = false;
    var trace = [];
    var elapsed = 0;
    while (sim.outcome === 'active' && elapsed < maxMs) {
      // keep progress on a schedule so the session cannot end before minDurationMs
      var cap = minMs > 0 ? 95 * Math.min(1, elapsed / minMs) : 100;
      var bleed = elapsed < minMs && sim.progress >= cap;
      holding = decideHolding(sim, { preferBleed: bleed }, holding);
      stepSim(sim, holding);
      elapsed += FISHING.TICK_MS;
      if (trace.length < 4000) trace.push({ t: elapsed, holding: holding, progress: +sim.progress.toFixed(2), fishY: +sim.fishY.toFixed(2), zoneY: +sim.catchZoneY.toFixed(2) });
    }
    return { outcome: sim.outcome, elapsedMs: elapsed, sim: cloneSim(sim), trace: trace };
  }

  // -------------------------------------------------------------- world helpers

  function isLiquid(name) {
    return name && name !== 'AIR';
  }

  function findWaterTile(grid, player, rangeTiles) {
    if (!grid || !player) return null;
    var range = (rangeTiles || 4.5) * TILE;
    var px = player.x;
    var py = player.y;
    var best = null;
    var h = grid.length;
    for (var y = 0; y < h; y++) {
      var row = grid[y];
      for (var x = 0; x < row.length; x++) {
        if (!isLiquid(row[x].water)) continue;
        var cx = x * TILE + TILE / 2;
        var cy = y * TILE + TILE / 2;
        var d = (cx - px) * (cx - px) + (cy - py) * (cy - py);
        if (d <= range * range && (!best || d < best.d)) best = { x: x, y: y, d: d };
      }
    }
    return best ? { tileX: best.x, tileY: best.y, distance: Math.sqrt(best.d) } : null;
  }

  function updateGridCell(grid, msg, meta) {
    if (!grid || !meta) return false;
    var nameById = {};
    var registry = meta.registry || {};
    Object.keys(registry).forEach(function (name) {
      nameById[registry[name]] = name;
    });
    var row = grid[msg.y];
    if (!row || !row[msg.x]) return false;
    var cell = row[msg.x];
    cell.type = nameById[msg.typeId] || (msg.typeId === 0 ? 'AIR' : '#' + msg.typeId);
    cell.health = msg.health;
    if (msg.backgroundId !== 0) cell.background = nameById[msg.backgroundId] || '#' + msg.backgroundId;
    if (msg.waterId !== 0) cell.water = nameById[msg.waterId] || '#' + msg.waterId;
    return true;
  }

  var BAIT_PRIORITY = ['FISHING_BAIT_CORAL', 'FISHING_BAIT_RARE', 'FISHING_BAIT_SUNROE', 'FISHING_BAIT_MEDIUM', 'FISHING_BAIT_COMMON'];

  // ---------------------------------------------------------------- movement
  //
  // The walking controller has one rule that matters more than the rest: it only
  // ever presses the key that points at the waypoint. The old controller compared
  // the client's velocity against a wanted speed and pressed the *opposite* key to
  // brake; the client turns around at ~0.3x acceleration, so every correction
  // overshot, flipped again and produced the constant left-right shiver. Coasting
  // (letting friction do the braking) removes it without any tuning.
  //
  // Jumping is edge-triggered: it happens only when the next waypoint is a row
  // above and there is headroom for the arc, never on flat ground.
  var MOVE = {
    maxWalk: 5.5,          // px/frame, the client's MAX_WALK clamp
    brake: 1.15,           // px/frame^2 we assume when timing the coast
    stopBand: 7,           // px from the waypoint centre where we let go
    finalBand: 0.25,       // x TILE - arrival radius for the last waypoint (8 px:
                           //      loose enough to land on, tight enough to be inside
                           //      the casting stand-off at the bank)
    rowBand: 10,           // px of vertical slack for "standing on the row"
    jumpHoldMs: 240,       // holding the key through the arc keeps the jump tall
    jumpCooldownMs: 460,   // one arc is ~680 ms; tapping faster just wastes height
    stuckMs: 2000,         // no displacement for this long = give up
    swimStuckMs: 1500,
    swimStrokeMs: 260,     // a swim stroke: up is only applied in short bursts
    swimStrokeGapMs: 200,
    hazardSpeed: 1.6,      // px/frame we allow ourselves next to lava or spikes
    hazardBand: 3          // px arrival band next to a hazard: stop early, not late
  };

  function sign(v) {
    return v > 0 ? 1 : v < 0 ? -1 : 0;
  }

  function chooseBait(inventory) {
    if (!Array.isArray(inventory)) return null;
    for (var i = 0; i < BAIT_PRIORITY.length; i++) {
      var bait = inventory.find(function (s) {
        return s && s.type === BAIT_PRIORITY[i] && s.count > 0;
      });
      if (bait) return bait.type;
    }
    return null;
  }

  function fishStacks(inventory) {
    return (inventory || []).filter(function (s) {
      return s && typeof s.type === 'string' && /^FISH_/.test(s.type) && s.count > 0;
    });
  }

  // the client counts bag slots as `inventory.filter(u => !["FIST","WRENCH"].includes(u.type)).length`
  var NO_SLOT_ITEMS = { FIST: true, WRENCH: true };

  // rod and bait are the only things the bot must never throw away
  function isEssentialItem(type) {
    var value = String(type || '');
    if (!value) return true;
    if (NO_SLOT_ITEMS[value]) return true;
    // every rod craft (FISHING_ROD, REINFORCED_/CELESTIAL_/CURSED_FISHING_ROD)
    // and every bait has to survive a full-bag sweep
    return isRodType(value) || /BAIT/.test(value);
  }

  // the rod crafts the client knows: FISHING_ROD, REINFORCED_/CELESTIAL_/CURSED_FISHING_ROD
  function isRodType(type) {
    return /FISHING_ROD$/.test(String(type || ''));
  }

  function firstRodType(inventory) {
    var found = null;
    (inventory || []).some(function (stack) {
      if (stack && stack.count > 0 && isRodType(stack.type)) {
        found = stack.type;
        return true;
      }
      return false;
    });
    return found;
  }

  // never hand the cached snapshot objects to the bot: it rewrites them on drop_ack
  function cloneStacks(inventory) {
    return (inventory || []).filter(function (stack) {
      return !!stack && typeof stack.type === 'string';
    }).map(function (stack) {
      var copy = {};
      for (var key in stack) {
        if (Object.prototype.hasOwnProperty.call(stack, key)) copy[key] = stack[key];
      }
      return copy;
    });
  }

  // ------------------------------------------------------------------ walk grid

  // blocks the client's block table marks as walk-through; anything else is a wall
  var WALK_SOFT = {
    AIR: 1, FIST: 1, WRENCH: 1, PHONE: 1, TREE: 1, WALLPAPER: 1, SIGN: 1, WHITE_DOOR: 1,
    GEMS: 1, CAVE_BG: 1, WATER: 1, DUNGEON_PORTAL: 1, DUNGEON_CHEST: 1,
    DUNGEON_RELIC_CACHE: 1, DUNGEON_KEY: 1, DUNGEON_DOOR: 1, SHOOTER_BLOCK: 1,
    SOCCER_QUEUE: 1, SOCCER_WATCH: 1, SOCCER_STADIUM: 1, SOCCER_ARENA: 1,
    FISHING_ROD: 1, FISH_COMMON: 1, FISH_RARE: 1, FISH_LEGENDARY: 1,
    TACKLE_BOX: 1, BULLETIN_BOARD: 1, PUNCH_JAMMER: 1
  };
  var WALK_OPENABLE = { STATUE: 1, ART_CANVAS: 1, DISPLAY_BLOCK: 1, MARKETPLACE_BLOCK: 1,
    DG: 1, AA: 1, MUSIC: 1, ENT2: 1, TD: 1, ENG: 1, CHEST: 1,
    CRAFTING_BENCH: 1, STONE_FURNACE: 1, ENTRANCE: 1, LUNAR_RESEARCH_MODULE: 1,
    LCD_TV: 1, DUSKSTEEL_PORTCULLIS: 1 };
  // planted crops and small decorations never block the body
  var PASSABLE_RE = /(^|_)(SEED|SAPLING|SEEDLING|SPROUT|FLOWER|BUSH|GRASS|CROP|WHEAT|CARROT|POTATO|BEET|BERRY|TREE|SIGN|DOOR|GATE|PORTAL)$/;
  // wooden platforms are one-way: the body walks under and through them from the
  // side, while the feet still land on their top edge
  var PLATFORM_RE = /(^|_)(PLATFORM|PLAT2)(_|$)/;
  var HAZARD_RE = /LAVA|SPIKES?|SPIKE_?TRAP|MAGMA|FIRE|FLAME|THORN|SAW|CACTUS/;

  function platformAt(grid, x, y) {
    return PLATFORM_RE.test(typeAt(grid, x, y));
  }

  function supportsAt(grid, x, y) {
    return solidAt(grid, x, y) || platformAt(grid, x, y);
  }

  function gridCell(grid, x, y) {
    var row = grid[y];
    return row ? row[x] || null : null;
  }

  function inGrid(grid, x, y) {
    var row = grid[y];
    return !!row && x >= 0 && x < row.length;
  }

  function typeAt(grid, x, y) {
    var cell = gridCell(grid, x, y);
    return cell && typeof cell.type === 'string' ? cell.type : '';
  }

  function hazardAt(grid, x, y) {
    return HAZARD_RE.test(typeAt(grid, x, y));
  }

  function solidAt(grid, x, y) {
    if (!inGrid(grid, x, y)) return true;  // outside the world is a wall
    var type = typeAt(grid, x, y);
    if (!type) return false;
    if (platformAt(grid, x, y)) return false; // walk under/through one-way platforms
    if (HAZARD_RE.test(type)) return true; // lava and spikes are never walked through
    var cell = gridCell(grid, x, y);
    if (WALK_OPENABLE[type] && cell.meta && cell.meta.isOpen === true) return false;
    if (WALK_SOFT[type] || PASSABLE_RE.test(type)) return false;
    return true;
  }

  function waterAt(grid, x, y) {
    var cell = gridCell(grid, x, y);
    return !!cell && isLiquid(cell.water);
  }

  /** Free at the body row, no water, no hazard. */
  function walkableAt(grid, x, y) {
    return inGrid(grid, x, y) && !solidAt(grid, x, y) && !waterAt(grid, x, y);
  }

  /** A tile the player can stand in: free, with solid (and not hot) ground below. */
  function standableAt(grid, x, y) {
    if (y < 1) return false;
    if (!walkableAt(grid, x, y)) return false;
    if (hazardAt(grid, x, y + 1)) return false;
    return supportsAt(grid, x, y + 1);
  }

  function arcClear(grid, x, y, tx, ty) {
    var steps = Math.max(Math.abs(tx - x), Math.abs(ty - y));
    for (var i = 1; i < steps; i += 1) {
      var t = i / steps;
      var cx = Math.round(x + ((tx - x) * i) / steps);
      // the body is one row higher through the middle of the arc (a jump clears
      // ~2.6 tiles), which is what lets a one-tile lava pit be jumped instead of
      // blocking the whole route
      var lift = t > 0.2 && t < 0.8 ? 1 : 0;
      var cy = Math.round(y + ((ty - y) * i) / steps) - lift;
      if (!inGrid(grid, cx, cy) || solidAt(grid, cx, cy) || waterAt(grid, cx, cy)) return false;
    }
    return true;
  }

  /** Moves out of a standing tile: walk, drop off a ledge, jump up or across. */
  function walkMoves(grid, node) {
    var out = [];
    var x = node.x;
    var y = node.y;
    var sides = [-1, 1];
    var i;
    var dx;
    for (i = 0; i < sides.length; i += 1) {
      dx = sides[i];
      var nx = x + dx;
      if (standableAt(grid, nx, y)) {
        out.push({ x: nx, y: y, cost: 1, jump: 0 });
        continue;
      }
      if (!walkableAt(grid, nx, y)) continue;
      for (var fy = y + 1; fy <= y + 24; fy += 1) {
        if (!inGrid(grid, nx, fy) || solidAt(grid, nx, fy) || waterAt(grid, nx, fy)) break;
        if (standableAt(grid, nx, fy)) {
          out.push({ x: nx, y: fy, cost: 1 + (fy - y) * 0.4, jump: 0 });
          break;
        }
      }
    }
    for (dx = -5; dx <= 5; dx += 1) {
      if (!dx) continue;
      for (var rise = -1; rise <= 2; rise += 1) {
        if (!rise && Math.abs(dx) < 2) continue;
        var tx = x + dx;
        var ty = y - rise;
        if (!standableAt(grid, tx, ty)) continue;
        if (rise > 0 && Math.abs(dx) > 3) continue;
        if (!arcClear(grid, x, y, tx, ty)) continue;
        // flagged so the walker jumps exactly here and nowhere else
        out.push({ x: tx, y: ty, cost: 2 + Math.abs(dx) * 0.7 + Math.max(0, rise), jump: 1 });
      }
    }
    return out;
  }

  function nearestStanding(grid, x, y, radius) {
    if (standableAt(grid, x, y)) return { x: x, y: y };
    for (var r = 1; r <= (radius || 4); r += 1) {
      for (var dy = -r; dy <= r; dy += 1) {
        for (var dx = -r; dx <= r; dx += 1) {
          if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          // only the same row or one above/below: snapping onto the top of a wall
          // two rows away is not the tile the caller asked about
          if (Math.abs(dy) > 1) continue;
          if (standableAt(grid, x + dx, y + dy)) return { x: x + dx, y: y + dy };
        }
      }
    }
    return null;
  }

  /**
   * Path over standing tiles (A*).
   *
   * The previous version was a plain BFS through empty cells, so it planned up a
   * column of air and the bot pressed jump at flat ground, zig-zagging its way to a
   * waypoint that was never on the floor. This one only ever plans tiles the player
   * can stand on, knows about drops and jumps, refuses water (swimming is handled
   * by the shore escape) and treats lava/spikes as walls, so a route never brushes
   * against a hazard.
   *
   * When the goal itself is not a standing tile (the water block a cast targets) the
   * nearest standing tile around it is used instead.
   */
  function findPath(grid, sx, sy, tx, ty, maxNodes) {
    if (!grid || !grid.length) return null;
    if (!inGrid(grid, tx, ty)) return null;
    var start = nearestStanding(grid, sx, sy, 3);
    var goal = nearestStanding(grid, tx, ty, 3);
    // a world without a solid floor (flat test maps, the sky lobby) has nothing to
    // stand on: fall back to plain free-cell pathing instead of refusing to move
    if (!start || !goal) return findPathAir(grid, sx, sy, tx, ty, maxNodes);
    if (start.x === goal.x && start.y === goal.y) return [];

    var limit = maxNodes || 20000;
    var open = [{ x: start.x, y: start.y, g: 0, f: 0 }];
    var best = {};
    best[start.x + ',' + start.y] = 0;
    var came = {};
    var visited = 0;

    function h(x, y) {
      return Math.abs(x - goal.x) + Math.abs(y - goal.y) * 1.2;
    }

    while (open.length && visited < limit) {
      var bestIndex = 0;
      for (var i = 1; i < open.length; i += 1) if (open[i].f < open[bestIndex].f) bestIndex = i;
      var cur = open.splice(bestIndex, 1)[0];
      visited += 1;
      if (cur.x === goal.x && cur.y === goal.y) {
        var path = [];
        var node = { x: cur.x, y: cur.y };
        var key = node.x + ',' + node.y;
        while (came[key]) {
          path.unshift({ x: node.x, y: node.y, jump: came[key].jump });
          node = { x: came[key].x, y: came[key].y };
          key = node.x + ',' + node.y;
        }
        return path;
      }
      var outs = walkMoves(grid, cur);
      for (var m = 0; m < outs.length; m += 1) {
        var next = outs[m];
        var g = cur.g + next.cost;
        var k = next.x + ',' + next.y;
        if (best[k] !== undefined && g >= best[k]) continue;
        best[k] = g;
        came[k] = { x: cur.x, y: cur.y, jump: next.jump };
        open.push({ x: next.x, y: next.y, g: g, f: g + h(next.x, next.y) });
      }
    }
    return null;
  }

  /**
   * The old free-cell BFS: only used when the world has no standing tile at all.
   * It can plan through air, which is exactly why it is not the default anymore.
   */
  function findPathAir(grid, sx, sy, tx, ty, maxNodes) {
    if (!grid || !grid.length) return null;
    if (!inGrid(grid, sx, sy) || !inGrid(grid, tx, ty)) return null;
    var startWet = waterAt(grid, sx, sy);
    var queue = [{ x: sx, y: sy, wet: startWet, parent: null }];
    var head = 0;
    var seen = {};
    seen[sx + ',' + sy + (startWet ? 'w' : 'l')] = true;
    var limit = maxNodes || 20000;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (head < queue.length && head < limit) {
      var cur = queue[head];
      head += 1;
      if (cur.x === tx && cur.y === ty) {
        var path = [];
        var node = cur;
        while (node.parent) {
          path.unshift({ x: node.x, y: node.y });
          node = node.parent;
        }
        return path;
      }
      for (var i = 0; i < dirs.length; i += 1) {
        var nx = cur.x + dirs[i][0];
        var ny = cur.y + dirs[i][1];
        if (!inGrid(grid, nx, ny)) continue;
        if (solidAt(grid, nx, ny)) continue;
        var wet = waterAt(grid, nx, ny);
        if (wet && !cur.wet) continue; // never step into the pond from dry land
        var key = nx + ',' + ny + (wet ? 'w' : 'l');
        if (seen[key]) continue;
        seen[key] = true;
        queue.push({ x: nx, y: ny, wet: wet, parent: cur });
      }
    }
    return null;
  }

  function isFullReason(text) {
    var value = String(text || '');
    if (!value) return false;
    if (/INVENTORY_FULL|STACK_FULL/i.test(value)) return true;
    return /(inventory|stack|bag|push|inv)[^.]{0,24}full|full[^.]{0,24}(inventory|stack|bag|inv)/i.test(value);
  }

  function baitCount(inventory, type) {
    if (!type) return 0;
    return (inventory || []).reduce(function (total, stack) {
      return stack && stack.type === type && stack.count > 0 ? total + stack.count : total;
    }, 0);
  }

  // ------------------------------------------------------------------ autofish

  /**
   * @param {{ send: (msg:object)=>void, log?: Function, now?: ()=>number,
   *           config?: { world?:string, bait?:string, rangeTiles?:number,
   *                       dropWhenFull?:boolean, idleBetweenCastsMs?:number } }} deps
   */
  function Autofish(deps) {
    this.send = deps.send;
    this.move = deps.move || null;
    this.log = deps.log || function () {};
    this.now = deps.now || function () { return Date.now(); };
    this.config = Object.assign(
      { rangeTiles: 4.5, dropWhenFull: true, idleBetweenCastsMs: 1200, bait: null, walk: true, walkSearchTiles: 200, standOffTiles: 1.6 },
      deps.config || {}
    );

    this.meta = null;
    this.grid = null;
    this.player = null;
    this.inventory = [];
    this.maxSlots = 10;
    this.equipment = {};

    this.phase = 'idle'; // idle | dropping | walking | casting | waiting | reeling | cooldown
    this.sessionId = null;
    this.seed = 0;
    this.minMs = FISHING.DEFAULT_MIN_MS;
    this.maxMs = FISHING.DEFAULT_MAX_MS;
    this.sim = null;
    this.holding = false;
    this.inputSeq = 0;
    this.lastStepAt = 0;
    this.remainder = 0;
    this.castAt = 0;
    this.resultAt = 0;
    this.resultInfo = null;
    this.error = null;
    this.nextAttemptAt = 0;
    this.events = [];
    this.doneAt = 0;
    this.reeled = false;
    this.lastInputAt = 0;
    this.spot = null;
    this.walkTarget = null;
    this.walkStartedAt = 0;
    this.walkLastPos = null;
    this.velX = 0;
    this.velY = 0;
    this.velAt = 0;
    this.blockedWater = {};
    this.moving = { x: 0, y: 0 };
    this.castTarget = null;
    this.waterExit = null;
    this.waterExitKey = '';
    this.jumpStartedAt = 0;
    this.jumpReadyAt = 0;
    this.swimStrokeAt = 0;
    this.swimStrokeGapAt = 0;
    this.lastStateAt = 0;
    this.stateLagMs = 0;
    this.lastGap = null;
    this.lastDropAt = 0;
    this.dropped = 0;
    this.dropQueue = [];
    this.dropPending = null;   // { opId, type, count, sentAt } waiting for drop_ack
    this.dropSent = {};        // item types already sent in the current sweep
    this.dropRejected = {};    // item types the server refuses to drop
    this.path = null;
    this.stats = { casts: 0, castsRejected: 0, catches: 0, losses: 0, inputs: 0, gems: 0, bledFeed: false, lastFish: null, startedAt: this.now() };
    this.recent = [];
  }

  Autofish.prototype.onMessage = function (msg) {
    if (!msg) return;
    if (msg.binary) {
      this._onBinary(bytesOf(msg.binary));
      return;
    }
    this.events.push({ t: this.now(), type: msg.type });
    if (this.events.length > 80) this.events.shift();
    if (msg.type === 'world_snapshot_meta') {
      this.meta = msg;
      this.log('world meta', msg.worldName, msg.width + 'x' + msg.height);
      return;
    }
    if (msg.type === 'world_joined') {
      // new world = new terrain and no active fishing session
      this.grid = null;
      this.sessionId = null;
      this.sim = null;
      this.holding = false;
      this.phase = 'idle';
      this.walkTarget = null;
      this.path = null;
      this.walkLastPos = null;
      this.waterExit = null;
      this.waterExitKey = '';
      this.jumpStartedAt = 0;
      this.jumpReadyAt = 0;
      this.blockedWater = {};
      this.dropPending = null;
      this.dropQueue = [];
      this.dropSent = {};
      this._applyMove(0, 0);
      // after a reconnect walk back to the spot we were fishing from
      if (this.spot) {
        this.walkTarget = { mode: 'spot', x: this.spot.x, y: this.spot.y };
        this.walkStartedAt = this.now();
        this.phase = 'walking';
      }
      if (!this.player && typeof msg.spawnX === 'number' && typeof msg.spawnY === 'number') {
        this.player = { x: msg.spawnX, y: msg.spawnY };
      }
      return;
    }
    if (msg.type === 'player_velocity') {
      if (typeof msg.vx === 'number' && isFinite(msg.vx)) this.velX = msg.vx;
      if (typeof msg.vy === 'number' && isFinite(msg.vy)) this.velY = msg.vy;
      this.velAt = this.now();
      return;
    }
    if (msg.type === 'player_position' || msg.type === 'player_move') {
      if (msg.pos) this.player = { x: msg.pos.x, y: msg.pos.y };
      else if (typeof msg.x === 'number') this.player = { x: msg.x, y: msg.y };
      return;
    }
    if (msg.type === 'inventory_snapshot') {
      this._setInventory(msg.inventory);
      if (typeof msg.maxSlots === 'number') this.maxSlots = msg.maxSlots;
      // an authoritative snapshot invalidates what we remembered about drops
      this.dropSent = {};
      this.dropRejected = {};
      return;
    }
    if (msg.type === 'inventory_slots_ack') {
      if (typeof msg.newMaxSlots === 'number' && msg.newMaxSlots > 0) {
        this.maxSlots = msg.newMaxSlots;
        this.log('inventory expanded to', this.maxSlots, 'slots');
      }
      return;
    }
    if (msg.type === 'equipment_update') {
      this.equipment = msg.equipment || {};
      return;
    }
    if (msg.type === 'fishing_cast_ack') {
      this.sessionId = msg.sessionId;
      this.phase = 'waiting';
      this.castAt = this.now();
      this.log('cast accepted', msg.sessionId);
      return;
    }
    if (msg.type === 'fishing_cast_reject') {
      this.stats.castsRejected += 1;
      this.error = msg.reason || msg.reasonCode || 'cast rejected';
      this.log('cast rejected:', this.error);
      this.phase = 'cooldown';
      this.resultAt = this.now();
      if (/ROD_NOT_EQUIPPED/i.test(String(msg.reasonCode || ''))) {
        // the server wants the rod in `equipment.hand`; resend it and try again
        this.equipment = {};
        this._ensureRod();
      }
      if (/ALREADY_FISH/i.test(String(msg.reasonCode || '') + String(msg.reason || ''))) {
        // a previous session is still open server side; give it time to expire
        this.error = 'server still holds a fishing session';
        this.nextAttemptAt = this.now() + 5000;
      }
      if (isFullReason(this.error)) this.startDropSweep();
      return;
    }
    if (msg.type === 'fishing_bite') {
      // never take over a session the user started by hand
      if (!this.sessionId || msg.sessionId !== this.sessionId) {
        this.log('ignoring foreign bite', msg.sessionId);
        return;
      }
      this.seed = msg.challengeSeed >>> 0;
      this.minMs = msg.minDurationMs || FISHING.DEFAULT_MIN_MS;
      this.maxMs = msg.maxDurationMs || FISHING.DEFAULT_MAX_MS;
      this.sim = newSim(this.seed);
      this.sim.__holding = false;
      this.holding = false;
      this.remainder = 0;
      this.doneAt = 0;
      this.reeled = false;
      // the fight clock starts at the bite, not at the cast
      this.castAt = this.now();
      this.lastStepAt = this.now();
      this.inputSeq = 0;
      this.lastInputAt = 0;
      this.phase = 'reeling';
      this.bledFeed = false;
      this._sendInput(false);
      this.log('bite, seed', this.seed, 'window', this.minMs + '-' + this.maxMs + 'ms');
      return;
    }
    if (msg.type === 'fishing_state') {
      if (this.sessionId && msg.sessionId !== this.sessionId) return;
      var sim = msg.simulation;
      if (sim && this.sim && typeof sim.progress === 'number') {
        var drift = Math.max(
          Math.abs(sim.progress - this.sim.progress),
          Math.abs(sim.fishY - this.sim.fishY),
          Math.abs(sim.catchZoneY - this.sim.catchZoneY)
        );
        // the server is authoritative: adopt its numbers on every frame, the local sim only
        // interpolates between them (a stale drift made the zone trail the fish forever)
        this.sim.progress = sim.progress;
        this.sim.fishY = sim.fishY;
        if (typeof sim.fishTargetY === 'number') this.sim.fishTargetY = sim.fishTargetY;
        this.sim.catchZoneY = sim.catchZoneY;
        if (typeof sim.catchZoneVel === 'number') this.sim.catchZoneVel = sim.catchZoneVel;
        if (typeof sim.fishSpeed === 'number') this.sim.fishSpeed = sim.fishSpeed;
        this.stateLagMs = this.stateLagMs ? this.stateLagMs * 0.7 + (this.now() - (this.lastStateAt || this.now())) * 0.3 : 0;
        this.lastStateAt = this.now();
        this.lastGap = Math.abs(sim.catchZoneY - sim.fishY);
        if (drift > 12) this.log('resync drift', drift.toFixed(1));
      }
      if (sim && sim.outcome && sim.outcome !== 'active' && this.phase === 'reeling') this._finish();
      return;
    }
    if (msg.type === 'fishing_result') {
      if (this.sessionId && msg.sessionId !== this.sessionId) return;
      var ok = msg.success === true;
      this.stats.catches += ok ? 1 : 0;
      this.stats.losses += ok ? 0 : 1;
      this.resultInfo = msg;
      var gems = ok ? Number(msg.sellValue) || fishGems(msg.fishType) : 0;
      this.stats.lastFish = ok
        ? { type: msg.fishType, size: msg.sizeClass, weight: msg.weightCenti, value: gems }
        : null;
      if (ok) this.stats.gems += gems;
      this.recent.unshift({ t: this.now(), ok: ok, type: msg.fishType || null, gems: gems, reason: msg.reason || null });
      this.recent = this.recent.slice(0, 20);
      this.log(ok ? 'caught ' + msg.fishType + ' (' + msg.weightCenti + ') +' + gems + 'g' : 'lost: ' + (msg.reason || '?'));
      this.phase = 'cooldown';
      this.resultAt = this.now();
      this.sim = null;
      this.reeled = false;
      // a full bag must lose nothing useful: start the sweep right after the catch
      if (ok && this.config.dropWhenFull && this.inventoryFull()) this.startDropSweep();
      if (!ok && isFullReason(msg.reason)) this.startDropSweep();
      return;
    }
    if (msg.type === 'drop_ack') {
      // drop_ack carries the authoritative bag: adopt it instead of trusting our
      // own copy, otherwise the next tick drops the same stack again and the
      // server answers with INSUFFICIENT_ITEMS
      if (Array.isArray(msg.inventory)) this._setInventory(msg.inventory);
      if (typeof msg.maxSlots === 'number' && msg.maxSlots > 0) this.maxSlots = msg.maxSlots;
      if (msg.itemType) delete this.dropSent[msg.itemType];
      if (this.dropPending && (!msg.opId || msg.opId === this.dropPending.opId)) this.dropPending = null;
      this.log('dropped', msg.itemType || '', 'x' + (msg.count || 1));
      return;
    }
    if (msg.type === 'drop_reject') {
      var rejected = null;
      if (this.dropPending && (!msg.opId || msg.opId === this.dropPending.opId)) {
        rejected = this.dropPending.type;
        this.dropPending = null;
      }
      if (rejected) {
        // untradeable / stale stack: remember it and keep sweeping the rest
        this.dropRejected[rejected] = true;
        delete this.dropSent[rejected];
      }
      this.log('drop rejected:', rejected || '', msg.reason || msg.reasonCode || '');
      return;
    }
  };

  Autofish.prototype._onBinary = function (bytes) {
    if (!bytes || bytes.length < 2) return;
    var opcode = bytes[0];
    if (opcode === 19) {
      try {
        var decoded = decodeSnapshot(bytes, this.meta || {});
        this.grid = decoded.grid;
        this.log('snapshot', decoded.width + 'x' + decoded.height, decoded.blockCount + ' blocks');
      } catch (e) {
        this.log('snapshot decode failed:', e.message);
      }
      return;
    }
    if (opcode === 7) {
      var upd = decodeBlockUpdate(bytes);
      if (upd) updateGridCell(this.grid, upd, this.meta || {});
    }
  };

  Autofish.prototype._sendInput = function (holding) {
    this.stats.inputs += 1;
    this.inputSeq += 1;
    this.lastInputAt = this.now();
    this.send({ type: 'fishing_input', sessionId: this.sessionId, holding: holding, inputSeq: this.inputSeq });
  };

  Autofish.prototype.rodType = function () {
    var hand = this.equipment && this.equipment.hand;
    if (isRodType(hand)) return hand;
    return firstRodType(this.inventory);
  };

  Autofish.prototype._ensureRod = function () {
    if (isRodType(this.equipment && this.equipment.hand)) return true;
    var rod = firstRodType(this.inventory);
    if (!rod) {
      // a rod is equipped in the hand slot, and an equipped item is not part of
      // the inventory snapshot; the equipment snapshot may not have arrived
      // either. Never block the cast on that: the server is the authority and
      // answers ROD_NOT_EQUIPPED when the hand really is empty.
      return true;
    }
    var equipped = {};
    for (var slot in this.equipment) {
      if (Object.prototype.hasOwnProperty.call(this.equipment, slot)) equipped[slot] = this.equipment[slot];
    }
    equipped.hand = rod;
    this.equipment = equipped;
    this.send({ type: 'player_equipment', equipment: equipped });
    this.log('equipping', rod);
    return true;
  };

  // the server only settles a session when the client sends fishing_reel
  Autofish.prototype._finish = function () {
    if (this.reeled || !this.sessionId) return;
    this.reeled = true;
    this.send({ type: 'fishing_reel', sessionId: this.sessionId });
    this.log('reeling in');
  };

  Autofish.prototype._applyMove = function (x, y) {
    if (x === this.moving.x && y === this.moving.y) return;
    this.moving = { x: x, y: y };
    if (this.move) {
      try {
        this.move(x, y);
      } catch (e) {
        this.log('move error', e && e.message);
      }
    }
  };

  // release movement keys when the bot stops
  Autofish.prototype.release = function () {
    this._applyMove(0, 0);
  };

  Autofish.prototype.tileAt = function (x, y) {
    if (!this.grid || y < 0 || y >= this.grid.length) return null;
    var row = this.grid[y];
    if (!row || x < 0 || x >= row.length) return null;
    return row[x];
  };

  Autofish.prototype.isSolidAt = function (x, y) {
    return solidAt(this.grid, x, y);
  };

  Autofish.prototype._planPath = function (tx, ty, maxNodes) {
    if (!this.grid || !this.player) return null;
    // the body centre is what the client uses for tile lookups, so plan from there
    var sx = Math.floor((this.player.x + 11) / TILE);
    var sy = Math.floor((this.player.y + 13) / TILE);
    return findPath(this.grid, sx, sy, tx, ty, maxNodes);
  };

  Autofish.prototype.walkStuck = function (now, target) {
    if (target && target.mode === 'water') this.blockedWater[target.tileX + ':' + target.tileY] = true;
    this.log('walk stuck, giving up on target');
    this._applyMove(0, 0);
    this.walkTarget = null;
    this.path = null;
    this.walkLastPos = null;
    this.waterExit = null;
    this.waterExitKey = '';
    this.jumpStartedAt = 0;
    this.jumpReadyAt = 0;
    this.phase = 'idle';
    this.nextAttemptAt = now + 400;
  };

  Autofish.prototype.isWaterAt = function (x, y) {
    var cell = this.tileAt(x, y);
    return !!cell && isLiquid(cell.water);
  };

  Autofish.prototype.canStand = function (x, y) {
    return !!this.grid && standableAt(this.grid, x, y);
  };

  /** Is a hazard close enough that a sloppy step could touch it? */
  Autofish.prototype.hazardNear = function (x, y, radius) {
    if (!this.grid) return false;
    var r = radius === undefined ? 2 : radius;
    for (var dy = -1; dy <= 1; dy += 1) {
      for (var dx = -r; dx <= r; dx += 1) {
        if (hazardAt(this.grid, x + dx, y + dy)) return true;
      }
    }
    return false;
  };

  /**
   * Only the ground we are about to walk into counts: slowing down because a hazard
   * sits behind us made the bot creep across whole worlds (farms full of red blocks).
   */
  Autofish.prototype.hazardAhead = function (x, y, dir) {
    if (!this.grid || !dir) return false;
    for (var step = 1; step <= 2; step += 1) {
      for (var dy = 0; dy >= -1; dy -= 1) {
        if (hazardAt(this.grid, x + dir * step, y + dy)) return true;
      }
    }
    return false;
  };

  Autofish.prototype._stopWalk = function () {
    this._applyMove(0, 0);
    this.walkTarget = null;
    this.path = null;
    this.walkLastPos = null;
    this.waterExit = null;
    this.waterExitKey = '';
    this.jumpStartedAt = 0;
    this.phase = 'idle';
  };

  /** Row of the tiles the player's head is in (the body is 26 px tall). */
  Autofish.prototype._headRow = function (py) {
    return Math.floor((py + 4) / TILE);
  };

  Autofish.prototype._planToTarget = function (target) {
    if (!this.grid) return false;
    var tx = Math.floor(target.x / TILE);
    var ty = Math.floor(target.y / TILE);
    var planned = this._planPath(tx, ty, 20000);
    if (planned && planned.length) {
      this.path = planned;
      return true;
    }
    if (target.mode === 'spot') {
      this.path = [{ x: tx, y: ty }];
      return true;
    }
    return false;
  };

  /**
   * True when the player occupies the waypoint's tile.
   *
   * The body centre (pos.x + 11, pos.y + 13) is what the client uses for tile
   * lookups, so the arrival test uses it too: comparing the left edge to a tile
   * centre made the bot stop 11 px short of every waypoint and never advance.
   */
  Autofish.prototype._onWaypoint = function (wp, px, py, last) {
    var centerX = px + 11;
    var band = last ? TILE * MOVE.finalBand : TILE * 0.5;
    if (Math.abs(wp.x * TILE + TILE / 2 - centerX) > band) return false;
    var row = Math.floor((py + 13) / TILE);
    if (row === wp.y) return true;
    return last ? Math.abs(wp.y * TILE + 6 - py) <= 24 : false;
  };

  /**
   * Horizontal input: press the key that points at the target, coast when the
   * current speed would already carry us into the stop band. Never the opposite
   * key - that flip-flop is what made the bot shiver left and right.
   */
  Autofish.prototype._steerX = function (now, dx, band) {
    if (Math.abs(dx) <= band) return 0;
    var dir = dx > 0 ? 1 : -1;
    var vx = now - this.velAt < 300 ? this.velX : 0;
    if (Math.abs(vx) < 0.9 || sign(vx) !== dir) return dir;
    var distance = Math.max(0, Math.abs(dx) - band);
    var coastAt = Math.sqrt(2 * MOVE.brake * distance);
    return Math.abs(vx) < coastAt ? dir : 0;
  };

  Autofish.prototype._walkWatchdog = function (now, target, limitMs) {
    var px = this.player.x;
    var py = this.player.y;
    if (!this.walkLastPos || Math.abs(px - this.walkLastPos.x) + Math.abs(py - this.walkLastPos.y) > 6) {
      this.walkLastPos = { x: px, y: py };
      this.walkStartedAt = now;
      return;
    }
    if (now - this.walkStartedAt > (limitMs || MOVE.stuckMs)) this.walkStuck(now, target);
  };

  /**
   * Nearest dry, non-solid tile reachable through the water body we are in.
   * Swimming to a far shore is pointless, so the search stops at the first bank.
   */
  Autofish.prototype._findShoreExit = function () {
    if (!this.grid || !this.player) return null;
    var sx = Math.floor(this.player.x / TILE);
    var sy = Math.floor((this.player.y + 13) / TILE);
    var queue = [{ x: sx, y: sy }];
    var seen = {};
    seen[sx + ',' + sy] = true;
    var head = 0;
    var dirs = [[0, -1], [1, 0], [-1, 0], [0, 1]];
    while (head < queue.length && head < 4000) {
      var cur = queue[head];
      head += 1;
      for (var i = 0; i < dirs.length; i += 1) {
        var nx = cur.x + dirs[i][0];
        var ny = cur.y + dirs[i][1];
        if (!this.tileAt(nx, ny) || this.isSolidAt(nx, ny)) continue;
        if (!this.isWaterAt(nx, ny)) return { x: nx, y: ny };
        var key = nx + ',' + ny;
        if (seen[key]) continue;
        seen[key] = true;
        queue.push({ x: nx, y: ny });
      }
    }
    return null;
  };

  /**
   * Walking. Only the key that points at the waypoint is ever pressed, and a
   * jump is edge-triggered: the next waypoint has to be a row above with enough
   * headroom for the arc, so flat ground never sees a jump.
   */
  Autofish.prototype._walkTick = function (now) {
    var target = this.walkTarget;
    if (!target || !this.player) {
      this._stopWalk();
      return;
    }

    var px = this.player.x;
    var py = this.player.y;
    var ptx = Math.floor(px / TILE);
    var pty = Math.floor((py + 13) / TILE);

    if (!this.grid) {
      // no snapshot yet: head for the spot, there is nothing to collide with
      var gdx = (target.x || px) - px;
      if (Math.abs(gdx) < 14) {
        this._stopWalk();
        return;
      }
      this._applyMove(sign(gdx), 0);
      this._walkWatchdog(now, target);
      return;
    }

    // in the water: swim out, never push up against the bank forever
    if (this.isWaterAt(ptx, pty)) {
      if (this.config.swimEscape === false) {
        this.error = 'in the water (swimming is switched off)';
        this.walkStuck(now, target);
        return;
      }
      this._swimTick(now, target, ptx, pty);
      return;
    }

    if (!this.path || !this.path.length) {
      if (!this._planToTarget(target)) {
        this.walkStuck(now, target);
        return;
      }
      if (!this.path || !this.path.length) {
        this._stopWalk();
        return;
      }
    }

    // consume waypoints we already stand on (a BFS path often starts on our tile)
    var guard = 0;
    while (this.path.length > 1 && this._onWaypoint(this.path[0], px, py, false) && guard < 64) {
      this.path.shift();
      guard += 1;
    }

    var wp = this.path[0];
    var last = this.path.length === 1;
    // steer at the far end of a straight run instead of braking on every tile: the
    // per-waypoint stop band turned one long walk into dozens of tiny slow steps
    var aim = wp;
    var runLast = last;
    for (var run = 1; run < this.path.length; run += 1) {
      var nextWp = this.path[run];
      if (nextWp.jump || nextWp.y !== aim.y) break;
      if (Math.abs(nextWp.x - aim.x) !== 1) break;
      aim = nextWp;
      runLast = run === this.path.length - 1;
    }
    if (this._onWaypoint(wp, px, py, last)) {
      this._stopWalk();
      return;
    }

    // lava or spikes in the direction of travel: short taps only, so a late key
    // press cannot slide us into them. The path already keeps off those tiles.
    var dxAim = aim.x * TILE + TILE / 2 - (px + 11);
    var dirWant = dxAim === 0 ? 0 : dxAim > 0 ? 1 : -1;
    var careful = this.hazardAhead(ptx, pty, dirWant);
    var band = runLast ? TILE * MOVE.finalBand : MOVE.stopBand;
    if (careful) band = Math.min(band, MOVE.hazardBand);
    var sx = this._steerX(now, dxAim, band);
    if (careful && sx) {
      var speed = Math.abs(now - this.velAt < 300 ? this.velX : 0);
      if (speed > MOVE.hazardSpeed) sx = 0;
    }

    // only waypoints the planner flagged are jumped: a step up, or a gap that needs
    // it. Anything else walks, so flat ground never sees a jump.
    var dxw = wp.x * TILE + TILE / 2 - (px + 11);
    var climb = wp.y < pty;
    var wantJump = wp.jump === undefined ? climb : !!wp.jump;
    // a climb is triggered from further away on purpose: the body stops against the
    // step, so waiting to be "next to" the waypoint centre never fires at a wall
    var closeEnough = Math.abs(dxw) <= TILE * (climb ? 3.2 : 2.0);
    if (wantJump && closeEnough) {
      var headRow = this._headRow(py);
      var ceiling = this.isSolidAt(ptx, headRow - 1) || (climb && this.isSolidAt(ptx, headRow - 2));
      if (!ceiling && now >= (this.jumpReadyAt || 0)) {
        this.jumpStartedAt = now;
        this.jumpReadyAt = now + MOVE.jumpCooldownMs;
      }
    }
    var sy = this.jumpStartedAt && now - this.jumpStartedAt < MOVE.jumpHoldMs ? -1 : 0;
    if (!sy) this.jumpStartedAt = 0;

    // in the air the stop band must not freeze the bot against a ledge: a jump with
    // no horizontal input is a hop in place, which is what a wingless character did
    var airborne = Math.abs(now - this.velAt < 300 ? this.velY : 0) > 0.8;
    if ((sy || airborne) && dirWant && Math.abs(dxAim) > 2) sx = dirWant;

    this._applyMove(sx, sy);
    this._walkWatchdog(now, target);
  };

  /**
   * Swimming: find a bank, swim to it, climb out. Up is applied in short strokes
   * (holding jump in the water only bobs at the surface, which is exactly how the
   * bot used to hang) and the watchdog gives up instead of looping forever.
   */
  Autofish.prototype._swimTick = function (now, target, ptx, pty) {
    var key = (target.mode || '') + ':' + (target.tileX === undefined ? '' : target.tileX) + ':' +
      (target.tileY === undefined ? '' : target.tileY);
    if (this.waterExitKey !== key || !this.waterExit) {
      this.waterExit = this._findShoreExit();
      this.waterExitKey = key;
    }
    if (!this.waterExit) {
      this.log('in the water with no bank in reach, giving up');
      this.error = 'stuck in the water';
      this.walkStuck(now, target);
      return;
    }

    var px = this.player.x;
    var py = this.player.y;
    var dx = this.waterExit.x * TILE + TILE / 2 - (px + 11);
    var dy = this.waterExit.y * TILE + 6 - py;

    if (Math.abs(dx) <= 6 && Math.abs(dy) <= Math.max(MOVE.rowBand, 24)) {
      this._stopWalk();
      return;
    }

    var sx = this._steerX(now, dx, 4);
    var surface = !this.isWaterAt(ptx, pty - 1);
    if (now >= (this.swimStrokeGapAt || 0)) {
      this.swimStrokeAt = now;
      this.swimStrokeGapAt = now + MOVE.swimStrokeMs + MOVE.swimStrokeGapMs;
    }
    var stroking = now - (this.swimStrokeAt || 0) < MOVE.swimStrokeMs;
    var sy = stroking || (surface && Math.abs(dx) < TILE) ? -1 : 0;

    this._applyMove(sx, sy);
    this._walkWatchdog(now, target, MOVE.swimStuckMs);
  };

  /**
   * A tile beside the water the player can stand on: empty, dry, with headroom and
   * (strict) a block or platform under the feet — never a spot hanging over the
   * pond, which is how the bot used to end up swimming and "stuck trying to float".
   */
  Autofish.prototype._shoreTile = function (water, strict) {
    var best = null;
    var bestTile = null;
    var bestScore = Infinity;
    var dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (var i = 0; i < dirs.length; i += 1) {
      var nx = water.tileX + dirs[i][0];
      var ny = water.tileY + dirs[i][1];
      var cell = this.tileAt(nx, ny);
      if (!cell || this.isSolidAt(nx, ny)) continue;
      if (isLiquid(cell.water)) continue; // stand on land next to the lake, not in it
      var below = this.tileAt(nx, ny + 1);
      if (strict) {
        if (!below || !supportsAt(this.grid, nx, ny + 1)) continue; // needs ground under the feet
        if (isLiquid(below.water)) continue; // a pad over the pond is not a bank
        if (hazardAt(this.grid, nx, ny + 1)) continue; // never fish from the edge of lava
        if (this.isSolidAt(nx, ny - 1) || this.isSolidAt(nx, ny - 2)) continue; // headroom
      }
      var path = this._planPath(nx, ny, 6000);
      if (!path || !path.length) continue;
      if (!best || path.length < bestScore) {
        best = path;
        bestTile = { x: nx, y: ny };
        bestScore = path.length;
      }
    }
    return best ? { path: best, tile: bestTile } : null;
  };

  // stand right next to the water instead of casting from the far edge of the reach
  Autofish.prototype._walkToWaterTile = function (water) {
    if (!this.grid) return false;
    // prefer a real bank; fall back to any dry neighbouring tile (flat test worlds,
    // worlds whose floor is not a solid block) so the bot still fishes there
    var spot = this._shoreTile(water, true) || this._shoreTile(water, false);
    if (!spot) return false;
    var best = spot.path;
    var bestTile = spot.tile;
    this.path = best;
    this.castTarget = { tileX: water.tileX, tileY: water.tileY };
    this.walkTarget = {
      mode: 'water',
      tileX: water.tileX,
      tileY: water.tileY,
      x: bestTile.x * TILE + TILE / 2,
      y: bestTile.y * TILE + TILE / 2,
      reach: TILE * 0.8
    };
    this.walkStartedAt = this.now();
    this.walkLastPos = null;
    this.waterExit = null;
    this.waterExitKey = '';
    this.phase = 'walking';
    this.error = null;
    this.log('walking to the water edge', water.tileX + ',' + water.tileY, best.length + ' steps');
    return true;
  };

  Autofish.prototype._walkToWater = function () {
    if (!this.grid || !this.player) return false;
    var startedAt = this.now();
    var maxDist = this.config.walkSearchTiles * TILE;
    var candidates = [];
    for (var y = 0; y < this.grid.length; y += 1) {
      var row = this.grid[y];
      for (var x = 0; x < row.length; x += 1) {
        if (!isLiquid(row[x].water)) continue;
        if (this.blockedWater[x + ':' + y]) continue;
        var cx = x * TILE + TILE / 2;
        var cy = y * TILE + TILE / 2;
        var d = Math.sqrt((cx - this.player.x) * (cx - this.player.x) + (cy - this.player.y) * (cy - this.player.y));
        if (d > maxDist) continue;
        candidates.push({ tileX: x, tileY: y, d: d });
      }
    }
    candidates.sort(function (a, b) {
      return a.d - b.d;
    });
    // a full plan per candidate is expensive (the shore check runs up to four A*
    // searches), so the search keeps a time budget: the bot starts walking quickly
    // instead of "thinking" for seconds before the first step
    var budget = this.config.walkPlanBudgetMs === undefined ? 250 : this.config.walkPlanBudgetMs;
    for (var i = 0; i < candidates.length && i < 80; i += 1) {
      if (this._walkToWaterTile(candidates[i])) return true;
      if (this.now() - startedAt > budget) break;
    }
    if (candidates.length) {
      // every nearby lake has no walkable shore: remember that so we stop retrying
      candidates.slice(0, 80).forEach(function (c) {
        this.blockedWater[c.tileX + ':' + c.tileY] = true;
      }, this);
    }
    return false;
  };

  Autofish.prototype._setInventory = function (inventory) {
    this.inventory = cloneStacks(inventory);
  };

  // used slots: a full inventory silently ruins every catch, so free every stack
  // that is not the rod or the bait. FIST/WRENCH live in tool slots and never
  // count toward the bag (the client filters them the same way).
  Autofish.prototype.inventorySlotsUsed = function () {
    return (this.inventory || []).filter(function (stack) {
      return stack && stack.count > 0 && !NO_SLOT_ITEMS[stack.type];
    }).length;
  };

  Autofish.prototype.inventoryFull = function () {
    return this.inventorySlotsUsed() >= (this.maxSlots || 10);
  };

  // everything that occupies a bag slot and is not the rod/bait
  // Drop the largest non-essential stack first (by count descending) to free up
  // the most space with a single drop. This matches the test's expectation that
  // a 7-fish stack (FISH_COMMON_B) is dropped before a 1-fish stack (FISH_COMMON_A).
  Autofish.prototype.dropCandidates = function () {
    return (this.inventory || []).filter(function (stack) {
      return !!stack && typeof stack.type === 'string' && stack.count > 0 &&
        !isEssentialItem(stack.type) &&
        !this.dropSent[stack.type] &&
        !this.dropRejected[stack.type];
    }, this).sort(function (a, b) {
      // Fish stacks drop before block stacks when counts are equal,
      // and larger stacks drop before smaller ones.
      var aIsFish = /^FISH_/i.test(a.type);
      var bIsFish = /^FISH_/i.test(b.type);
      if (aIsFish !== bIsFish) return aIsFish ? -1 : 1;
      if (b.count !== a.count) return b.count - a.count;
      return 0;
    });
  };

  /**
   * The bag is full: scan the inventory once and throw away every stack except
   * the rod and the bait. Drops are confirmed one at a time (drop_ack carries
   * the new inventory) so the same stack is never sent twice.
   */
  Autofish.prototype.startDropSweep = function () {
    if (!this.config.dropWhenFull) return false;
    if (this.phase === 'dropping') return true;
    this.dropPending = null;
    this.dropQueue = this.dropCandidates().map(function (stack) { return stack.type; });
    if (!this.dropQueue.length) {
      this.error = 'inventory full and nothing to drop';
      this.log('inventory full but no droppable stack');
      return false;
    }
    this.phase = 'dropping';
    this.error = null;
    this.log('inventory full, sweeping', this.dropQueue.length, 'stack(s)');
    return true;
  };

  Autofish.prototype.dropSweepTick = function (now) {
    var pending = this.dropPending;
    if (pending) {
      if (now - pending.sentAt < FISHING.DROP_ACK_TIMEOUT_MS) return;
      // no answer: keep the type in dropSent (never drop it twice) and move on
      this.log('drop ack timeout for', pending.type);
      this.dropPending = null;
    }
    var candidates = this.dropCandidates();
    this.dropQueue = candidates.map(function (stack) { return stack.type; });
    if (!candidates.length) {
      this._finishDropSweep(now);
      return;
    }
    var stack = candidates[0];
    var pos = this.player ? { x: this.player.x, y: this.player.y } : { x: 0, y: 0 };
    this.dropSent[stack.type] = true;
    this.dropPending = { opId: uid(), type: stack.type, count: stack.count, sentAt: now };
    this.send({ type: 'dropped_item', opId: this.dropPending.opId, itemType: stack.type, pos: pos, count: stack.count });
    this.dropped += 1;
    this.lastDropAt = now;
    this.log('dropping', stack.type, 'x' + stack.count);
  };

  Autofish.prototype._finishDropSweep = function (now) {
    this.dropPending = null;
    this.dropQueue = [];
    this.phase = 'idle';
    this.lastDropAt = now;
    if (this.inventoryFull()) {
      // every droppable stack is gone but the bag still reads full: the server
      // has not resent the inventory yet, so wait for the drop_ack resync
      // instead of spamming dropped_item / INSUFFICIENT_ITEMS
      this.error = 'inventory full, waiting for server resync';
      this.nextAttemptAt = now + 5000;
      return;
    }
    this.error = null;
    this.nextAttemptAt = now + 400;
    this.log('inventory swept,', this.inventorySlotsUsed() + '/' + (this.maxSlots || 10), 'slots used');
  };

  // kept for callers that only want a single drop
  Autofish.prototype.dropFish = function () {
    if (!this.config.dropWhenFull) return false;
    if (this.dropPending) return true;
    var sent = false;
    for (var i = 0; i < (this.inventory || []).length; i += 1) {
      var stack = this.inventory[i];
      if (!stack || typeof stack.type !== 'string' || stack.count <= 0) continue;
      if (!isEssentialItem(stack.type) && !this.dropSent[stack.type]) {
        var pos = this.player ? { x: this.player.x, y: this.player.y } : { x: 0, y: 0 };
        this.send({ type: 'dropped_item', opId: uid(), itemType: stack.type, pos: pos, count: stack.count });
        this.dropped += 1;
        this.log('dropping', stack.type, 'x' + stack.count);
        sent = true;
        break;
      }
    }
    if (!sent) {
      this.error = 'inventory full and nothing to drop';
      return false;
    }
    return true;
  };
;

  Autofish.prototype.tryCast = function () {
    if (!this.grid) {
      this.error = 'no world snapshot yet';
      return false;
    }
    if (!this.player) {
      this.error = 'no player position yet';
      return false;
    }
    if (this.inventoryFull()) {
      // dropping before the cast keeps the fish from being lost on a full bag
      this.error = 'inventory full, dropping everything but rod and bait';
      // send the first drop on this very tick instead of waiting one round
      if (this.startDropSweep()) this.dropSweepTick(this.now());
      return false;
    }
    var water = findWaterTile(this.grid, this.player, this.config.rangeTiles);
    if (water) {
      var blocked = this.blockedWater[water.tileX + ':' + water.tileY];
      if (this.config.walk && !blocked && water.distance > this.config.standOffTiles * TILE) {
        if (this._walkToWaterTile(water)) return false;
      }
    }
    if (!water) {
      if (this.config.walk && this._walkToWater()) {
        this.error = null;
        return false;
      }
      this.error = 'no reachable water within ' + this.config.walkSearchTiles + ' tiles (cast reach ' + this.config.rangeTiles + ')';
      return false;
    }
    var bait = this.config.bait || chooseBait(this.inventory);
    if (!bait) {
      this.error = 'no bait in inventory';
      return false;
    }
    if (!this._ensureRod()) return false;
    this.error = null;
    this.sessionId = null; // only accept the bite that answers this cast
    this.reeled = false;
    this.spot = this.player ? { x: this.player.x, y: this.player.y } : null;
    this.castTarget = { tileX: water.tileX, tileY: water.tileY };
    this.phase = 'casting';
    this.castAt = this.now();
    this.stats.casts += 1;
    this.send({ type: 'fishing_cast', opId: uid(), tileX: water.tileX, tileY: water.tileY, baitType: bait });
    this.log('cast ->', water.tileX + ',' + water.tileY, 'with', bait);
    return true;
  };

  Autofish.prototype.tick = function () {
    var now = this.now();
    if (this.phase === 'walking') {
      this._walkTick(now);
      return;
    }
    if (this.phase === 'dropping') {
      this.dropSweepTick(now);
      return;
    }
    if (this.phase === 'idle') {
      if (this.nextAttemptAt && now < this.nextAttemptAt) return;
      if (!this.tryCast()) this.nextAttemptAt = now + 1500;
      else this.nextAttemptAt = 0;
      return;
    }
    if (this.phase === 'casting') {
      if (now - this.castAt > FISHING.CAST_TIMEOUT_MS) {
        this.phase = 'cooldown';
        this.resultAt = now;
        this.error = this.error || 'cast timeout';
      }
      return;
    }
    if (this.phase === 'waiting') {
      if (now - this.castAt > FISHING.CAST_TIMEOUT_MS + 5000) {
        this.phase = 'cooldown';
        this.resultAt = now;
        this.error = 'no bite';
      }
      return;
    }
    if (this.phase === 'cooldown') {
      if (now - this.resultAt > this.config.idleBetweenCastsMs) this.phase = 'idle';
      return;
    }
    if (this.phase !== 'reeling' || !this.sim) return;

    var elapsed = now - this.lastStepAt;
    this.lastStepAt = now;
    var advanced = advanceSim(this.sim, this.holding, elapsed, this.remainder);
    this.remainder = advanced.remainder;

    if (this.sim.outcome !== 'active') {
      this._finish();
      // the server owns the result; stop waiting if it never answers
      if (!this.doneAt) this.doneAt = now;
      else if (now - this.doneAt > 4000) {
        this.error = 'no server result';
        this.phase = 'cooldown';
        this.resultAt = now;
        this.sim = null;
      }
      return;
    }
    if (now - this.castAt > this.maxMs + 2000) {
      this.error = 'session timeout';
      this.phase = 'cooldown';
      this.resultAt = now;
      this.sim = null;
      return;
    }

    var foughtMs = now - this.castAt;
    var cap = this.minMs > 0 ? 95 * Math.min(1, foughtMs / this.minMs) : 100;
    var bleed = foughtMs < this.minMs && this.sim.progress >= cap;
    if (bleed) this.stats.bledFeed = true;
    // the server applies our input one round trip late, so aim where the fish will be then
    var lagTicks = 3 + Math.round(Math.min(400, this.now() - (this.lastStateAt || this.now())) / 20);
    var next = decideHolding(this.sim, { preferBleed: bleed, leadTicks: lagTicks }, this.holding);
    if (next !== this.holding) {
      this.holding = next;
      this._sendInput(next);
    } else if (!this.lastInputAt || now - this.lastInputAt > 200) {
      // the server answers each input with a state frame, so keep them flowing
      this._sendInput(this.holding);
    }
    if (foughtMs > this.maxMs - 500) {
      // safety: keep the zone on the fish until the server ends the session
      this.log('approaching max duration');
    }
  };

  Autofish.prototype.status = function () {
    return {
      phase: this.phase,
      error: this.error,
      stats: {
        casts: this.stats.casts,
        castsRejected: this.stats.castsRejected,
        catches: this.stats.catches,
        losses: this.stats.losses,
        inputs: this.stats.inputs,
        gems: this.stats.gems
      },
      casts: this.stats.casts,
      castsRejected: this.stats.castsRejected,
      catches: this.stats.catches,
      losses: this.stats.losses,
      hasGrid: !!this.grid,
      hasPlayer: !!this.player,
      lastEvent: this.events.slice(-5).map(function (e) { return e.type; }).join('>') || null,
      bait: chooseBait(this.inventory),
      baitCount: baitCount(this.inventory, this.config.bait || chooseBait(this.inventory)),
      target: this.castTarget || (this.walkTarget ? { tileX: this.walkTarget.tileX, tileY: this.walkTarget.tileY } : null),
      spot: this.spot,
      walking: this.phase === 'walking' ? (this.walkTarget && { tileX: this.walkTarget.tileX, tileY: this.walkTarget.tileY }) : null,
      water: this.grid && this.player ? findWaterTile(this.grid, this.player, this.config.rangeTiles) : null,
      progress: this.sim ? +this.sim.progress.toFixed(1) : null,
      gap: typeof this.lastGap === 'number' ? +this.lastGap.toFixed(1) : null,
      dropped: this.dropped || 0,
      dropping: this.phase === 'dropping',
      dropQueue: this.phase === 'dropping' ? this.dropCandidates().length : 0,
      slots: { used: this.inventorySlotsUsed(), max: this.maxSlots || 10 },
      gems: this.stats.gems,
      lastFish: this.stats.lastFish,
      recent: this.recent.slice(0, 5)
    };
  };

    root.NeoCore = {
    TILE: TILE,
    FISHING: FISHING,
    FISH_PRICES: FISH_PRICES,
    fishGems: fishGems,
    BAIT_PRIORITY: BAIT_PRIORITY,
    uid: uid,
    decodeSnapshot: decodeSnapshot,
    decodeBlockUpdate: decodeBlockUpdate,
    newSim: newSim,
    stepSim: stepSim,
    decideHolding: decideHolding,
    advanceSim: advanceSim,
    simulateFight: simulateFight,
    findWaterTile: findWaterTile,
    chooseBait: chooseBait,
    baitCount: baitCount,
    fishStacks: fishStacks,
    Autofish: Autofish
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = root.NeoCore;
})(typeof globalThis !== 'undefined' ? globalThis : this);
