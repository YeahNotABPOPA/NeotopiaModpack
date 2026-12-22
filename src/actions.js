/**
 * Neo Toolkit — world actions (MAIN world).
 *
 * Thin wrappers around the packets the real client sends for mining, placing,
 * dropping and picking up. Mining and placing are `block_update` packets (break
 * sends an AIR block plus the old type, a seed is placed with the seed as
 * blockType and a TREE block), dropping uses `dropped_item` at the player's feet
 * and picking uses `pickup_item` by ground-drop id.
 *
 * Nothing here decides *what* to do: fishing, the auto farm and the world cleaner
 * ask for one action at a time and keep their own state machines.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.actions) return;

  var TILE = Neo.TILE || 32;
  var MAX_REACH = 3.4;             // tiles from the player's centre
  var pending = { place: null, drop: null, pickup: null, consume: null };

  function uid() {
    try {
      if (root.crypto && typeof root.crypto.randomUUID === 'function') return root.crypto.randomUUID();
    } catch (e) {
      /* ignore */
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0;
      var v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  function world() {
    var g = Neo.game.read(false);
    return g && g.world ? g.world : null;
  }

  function grid() {
    var w = world();
    return w && Array.isArray(w.blocks) ? w.blocks : null;
  }

  function cell(tx, ty) {
    var rows = grid();
    if (!rows || ty < 0 || ty >= rows.length) return null;
    var row = rows[ty];
    if (!row || tx < 0 || tx >= row.length) return null;
    return row[tx] || null;
  }

  function typeAt(tx, ty) {
    var c = cell(tx, ty);
    return c && typeof c.type === 'string' ? c.type : '';
  }

  function player() {
    var g = Neo.game.read(false);
    if (g && g.me && g.me.pos) return g.me.pos;
    return Neo.net.position;
  }

  function playerTile() {
    var p = player();
    if (!p) return null;
    return {
      x: Math.floor((p.x + 11) / TILE),
      y: Math.floor((p.y + 13) / TILE)
    };
  }

  /** Tile-centre distance in tiles, from the player's centre to the block centre. */
  function reach(tx, ty) {
    var p = player();
    if (!p) return Infinity;
    var dx = tx * TILE + TILE / 2 - (p.x + 11);
    var dy = ty * TILE + TILE / 2 - (p.y + 13);
    return Math.sqrt(dx * dx + dy * dy) / TILE;
  }

  function inReach(tx, ty, max) {
    return reach(tx, ty) <= (max === undefined ? MAX_REACH : max);
  }

  function send(msg) {
    return Neo.net.send(msg);
  }

  // --------------------------------------------------------------- mining

  function punch(tx, ty) {
    // `punch` is the entity/player hit packet; blocks are removed with the
    // block_update in mineHit(). Kept for callers that hit a mob at a tile.
    var sent = send({ type: 'expression', expressionId: 'punch' });
    sent = send({ type: 'punch', x: tx, y: ty }) || sent;
    return sent;
  }

  function isAir(tx, ty) {
    var type = typeAt(tx, ty);
    return !type || type === 'AIR';
  }

  /** One call = one click. The caller decides how many times and when to stop. */
  function mineHit(tx, ty) {
    if (!inReach(tx, ty)) return false;
    var c = cell(tx, ty);
    var type = c && typeof c.type === 'string' ? c.type : '';
    if (!type || type === 'AIR') return false;
    // the current client breaks blocks with a block_update whose block is AIR and
    // whose oldBlockType is the block being hit (a `punch` is for entities and does
    // nothing to a block). Backgrounds and water must be preserved, otherwise the
    // packet would also wipe the tile behind the block.
    var bg = (c && (c.backgroundType || c.background)) || 'AIR';
    var water = (c && (c.waterType || c.water)) || 'AIR';
    var opId = uid();
    pending.place = { opId: opId, type: type, x: tx, y: ty, at: Date.now() };
    return send({
      type: 'block_update',
      opId: opId,
      x: tx,
      y: ty,
      action: 'break',
      blockType: 'AIR',
      block: { type: 'AIR', health: 0, maxHealth: 0, backgroundType: bg, waterType: water },
      oldBlockType: type
    });
  }

  // --------------------------------------------------------------- placing

  function place(tx, ty, blockType, extra) {
    if (!blockType) return false;
    if (!isAir(tx, ty)) return false;
    if (!inReach(tx, ty)) return false;
    var payload = {};
    if (extra && typeof extra === 'object') {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) payload[k] = extra[k];
      }
    }
    payload.type = blockType;
    payload.health = payload.health === undefined ? 3 : payload.health;
    payload.maxHealth = payload.maxHealth === undefined ? payload.health : payload.maxHealth;
    var existing = cell(tx, ty);
    payload.backgroundType = payload.backgroundType || (existing && existing.backgroundType) || 'AIR';
    payload.waterType = payload.waterType || (existing && existing.waterType) || 'AIR';
    var opId = uid();
    pending.place = { opId: opId, type: blockType, x: tx, y: ty, at: Date.now() };
    return send({
      type: 'block_update',
      opId: opId,
      x: tx,
      y: ty,
      action: 'place',
      blockType: blockType,
      block: payload,
      oldBlockType: typeAt(tx, ty) || 'AIR'
    });
  }

  /**
   * Plant a seed. The client does not use `consume_item` for this: it sends a
   * `block_update` with `action: "place"`, the *seed* as `blockType` and a TREE
   * block carrying `meta.seedItemId` (the server turns it into the real crop).
   */
  function plant(tx, ty, seedType, growSeconds) {
    var seed = String(seedType || '').toUpperCase();
    if (!seed) return false;
    if (!isAir(tx, ty)) return false;
    if (!inReach(tx, ty)) return false;
    var grow = Math.max(1, Math.round(Number(growSeconds) || 60));
    var block = {
      type: 'TREE',
      health: 3,
      maxHealth: 3,
      meta: {
        seedItemId: seed,
        plantedAt: Date.now(),
        growTime: grow,
        seedColor: '#a16207'
      }
    };
    var opId = uid();
    pending.place = { opId: opId, type: seed, x: tx, y: ty, at: Date.now() };
    return send({
      type: 'block_update',
      opId: opId,
      x: tx,
      y: ty,
      action: 'place',
      blockType: seed,
      block: block,
      oldBlockType: typeAt(tx, ty) || 'AIR'
    });
  }

  // ------------------------------------------------------------- consumables

  /** Use a consumable (seeds are used through this packet, not block_update place). */
  function consume(itemType, tx, ty) {
    var type = String(itemType || '').toUpperCase();
    if (!type) return false;
    var opId = uid();
    pending.consume = { opId: opId, type: type, x: tx | 0, y: ty | 0, at: Date.now() };
    return send({
      type: 'consume_item',
      opId: opId,
      itemType: type,
      targetX: tx | 0,
      targetY: ty | 0
    });
  }

  /** Seed/consumable cooldown the client itself enforces (~800 ms). */
  function consumeReady() {
    return !pending.consume || Date.now() - pending.consume.at > 800;
  }

  // --------------------------------------------------------------- dropping

  function drop(itemType, count, position) {
    var type = String(itemType || '').toUpperCase();
    var n = Math.max(1, Math.floor(Number(count) || 1));
    if (!type) return false;
    var p = player();
    if (!p) return false;
    var pos = { x: p.x + 20, y: p.y };
    if (position) {
      if (!Number.isFinite(position.x) || !Number.isFinite(position.y) ||
          Math.hypot(position.x - p.x, position.y - p.y) > TILE * 1.5) return false;
      pos = { x: position.x, y: position.y };
    }
    var opId = uid();
    pending.drop = { opId: opId, type: type, count: n, at: Date.now() };
    return send({
      type: 'dropped_item',
      opId: opId,
      itemType: type,
      pos: pos,
      count: n
    });
  }

  /** First droppable stack that does not match `keep` (a RegExp or a string list). */
  function droppable(keep) {
    var p = Neo.player ? Neo.player.snapshot() : null;
    var inv = p ? p.inventory : {};
    var re = keep instanceof RegExp ? keep : null;
    for (var type in inv) {
      if (!Object.prototype.hasOwnProperty.call(inv, type)) continue;
      if (type === 'FIST' || type === 'WRENCH' || type === 'PHONE') continue;
      if (inv[type] <= 0) continue;
      if (re && re.test(type)) continue;
      if (!re && keep && String(keep).indexOf(type) !== -1) continue;
      return { type: type, count: inv[type] };
    }
    return null;
  }

  function dropOne(keep) {
    var stack = droppable(keep);
    if (!stack) return null;
    return drop(stack.type, stack.count) ? stack : null;
  }

  // --------------------------------------------------------------- picking

  function groundDrops() {
    var w = world();
    if (!w || !Array.isArray(w.droppedItems)) return [];
    return w.droppedItems;
  }

  function pickup(id) {
    if (!id) return false;
    if (Neo.net.canPickup && !Neo.net.canPickup(id)) return false;
    var opId = uid();
    pending.pickup = { id: String(id), opId: opId, at: Date.now() };
    return send({ type: 'pickup_item', opId: opId, id: id });
  }

  /** Nearest ground drop, optionally filtered by item type list. */
  function nearestDrop(types) {
    var list = groundDrops();
    var p = player();
    if (!p) return null;
    var want = null;
    if (Array.isArray(types) && types.length) {
      want = {};
      types.forEach(function (t) {
        want[String(t).toUpperCase()] = true;
      });
    }
    var best = null;
    var bestD = Infinity;
    for (var i = 0; i < list.length; i += 1) {
      var d = list[i];
      if (!d || d.id === undefined || d.id === null) continue;
      var type = String(d.itemType || d.type || '').toUpperCase();
      if (want && !want[type]) continue;
      var pos = d.pos || {};
      if (typeof pos.x !== 'number' || typeof pos.y !== 'number') continue;
      var dist = Math.hypot(pos.x - p.x, pos.y - p.y);
      if (dist < bestD) {
        bestD = dist;
        best = { id: d.id, type: type, count: d.count || 1, x: pos.x, y: pos.y, dist: dist };
      }
    }
    return best;
  }

  /** Pick up the nearest drop within range (the client allows ~1 tile). */
  function pickupNear(types, maxPx) {
    var d = nearestDrop(types);
    if (!d) return null;
    if (d.dist > (maxPx || 40)) return null;
    return pickup(d.id) ? d : null;
  }

  // ---------------------------------------------------------- navigation

  /** A standable tile within `radius` of a block, closest to the player first. */
  function standableNear(tx, ty, radius) {
    var rows = grid();
    if (!rows || !Neo.parkour) return null;
    var me = playerTile();
    var best = null;
    var bestScore = Infinity;
    for (var r = 0; r <= (radius || 4); r += 1) {
      for (var dy = -r; dy <= r; dy += 1) {
        for (var dx = -r; dx <= r; dx += 1) {
          if (r && Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
          var x = tx + dx;
          var y = ty + dy;
          if (!Neo.parkour.standable(rows, x, y)) continue;
          var score = dx * dx + dy * dy;
          if (me) score += Math.abs(x - me.x) + Math.abs(y - me.y) * 0.4;
          if (score < bestScore) {
            bestScore = score;
            best = { x: x, y: y };
          }
        }
      }
      if (best && r >= 1) break;
    }
    return best;
  }

  /**
   * Get within reach of a block, one step of a module state machine.
   * `cb(errorOrNull)` fires once. Returns false when there is nothing to walk to.
   */
  function navigateNear(tx, ty, cb, radius) {
    var done = typeof cb === 'function' ? cb : function () {};
    if (inReach(tx, ty, 3.1)) {
      Promise.resolve().then(function () { done(null); });
      return true;
    }
    if (!Neo.parkour) {
      Promise.resolve().then(function () { done('movement module missing'); });
      return false;
    }
    var spot = standableNear(tx, ty, radius === undefined ? 5 : radius);
    if (!spot) {
      Promise.resolve().then(function () { done('no standing tile near ' + tx + ',' + ty); });
      return false;
    }
    return Neo.parkour.goTo(spot.x, spot.y, done);
  }

  function stopFishing() {
    var on = !!(Neo.config && Neo.config.fishing && Neo.config.fishing.on);
    var bot = Neo.fishing && typeof Neo.fishing.bot === 'function' ? Neo.fishing.bot() : null;
    if (on) Neo.save({ fishing: { on: false } });
    // a bot can still be live while the flag reads off (or another tab turned it
    // off): stop it too, otherwise it keeps pressing the movement keys
    if (bot && Neo.fishing && typeof Neo.fishing.stop === 'function') Neo.fishing.stop();
  }

  Neo.net.onMessage(function (msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'block_ack' || msg.type === 'block_update_ack') {
      if (pending.place && (!msg.opId || msg.opId === pending.place.opId)) pending.place = null;
    }
    if (msg.type === 'drop_ack' && pending.drop && (!msg.opId || msg.opId === pending.drop.opId)) {
      pending.drop = null;
    }
    if (msg.type === 'pickup_ack' && pending.pickup && (!msg.opId || msg.opId === pending.pickup.opId)) {
      pending.pickup = null;
    }
    if ((msg.type === 'consume_ack' || msg.type === 'consume_reject') &&
        pending.consume && (!msg.opId || msg.opId === pending.consume.opId)) {
      pending.consume = null;
    }
  });

  Neo.actions = {
    uid: uid,
    TILE: TILE,
    MAX_REACH: MAX_REACH,
    world: world,
    grid: grid,
    cell: cell,
    typeAt: typeAt,
    player: player,
    playerTile: playerTile,
    reach: reach,
    inReach: inReach,
    punch: punch,
    mineHit: mineHit,
    isAir: isAir,
    consume: consume,
    consumeReady: consumeReady,
    place: place,
    plant: plant,
    drop: drop,
    dropOne: dropOne,
    droppable: droppable,
    groundDrops: groundDrops,
    pickup: pickup,
    nearestDrop: nearestDrop,
    pickupNear: pickupNear,
    standableNear: standableNear,
    navigateNear: navigateNear,
    stopFishing: stopFishing,
    pending: pending
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
