/**
 * Neo Toolkit — world scanner model (MAIN world, no UI).
 *
 * The original scanner had its own panel, radar and filters inside world-scan.js.
 * Merged, the panel is the toolkit menu and the radar is the visual overlay, so
 * this module is only the data:
 *
 *   drops       from the React world state (`droppedItems`), aggregated by type
 *   entities    other players (fiber), NPCs and monsters (socket)
 *   butterflies from the socket: butterfly_snapshot/spawn/despawn/batch_positions
 *
 * Everything is exposed through Neo.scan and a `scanner` status slice.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.scan) return;

  var butterflies = new Map();
  var byEntity = {};   // entityId (string) -> butterfly id, learned from spawns
  var npcs = [];
  var monsters = [];
  var worldName = '';
  var focus = null;
  var TILE = Neo.TILE;

  function num(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function butterflyOf(o) {
    if (!o || (!o.id && o.entityId == null)) return null;
    return {
      id: String(o.id != null ? o.id : o.entityId),
      entityId: o.entityId != null ? String(o.entityId) : '',
      speciesIdx: typeof o.speciesIdx === 'number' ? o.speciesIdx : -1,
      x: num(o.x) ? o.x : o.pos && num(o.pos.x) ? o.pos.x : 0,
      y: num(o.y) ? o.y : o.pos && num(o.pos.y) ? o.pos.y : 0,
      seenAt: Date.now()
    };
  }

  function setButterfly(o) {
    var b = butterflyOf(o);
    if (!b) return;
    butterflies.set(b.id, b);
    if (b.entityId) byEntity[b.entityId] = b.id;
  }

  /**
   * Positions for the butterfly batch (binary opcode 15): u8 count, then 6 bytes per
   * butterfly (u16 entityId, u16 x, u16 y). Matching by entityId matters: the id the
   * snapshot uses is not the entity id the batch sends.
   */
  function applyButterflyPositions(entries) {
    if (!entries || !entries.length) return;
    var now = Date.now();
    var claimed = {};
    var usedEntry = {};
    for (var i = 0; i < entries.length; i += 1) {
      var e = entries[i];
      var eid = String(e.entityId);
      var b = byEntity[eid] ? butterflies.get(byEntity[eid]) : null;
      if (!b) {
        butterflies.forEach(function (cand) {
          if (b) return;
          if (String(cand.entityId) === eid || String(cand.id) === eid) b = cand;
        });
      }
      if (!b) continue;
      moveButterfly(b, e.x, e.y, now);
      b.entityId = eid;
      byEntity[eid] = b.id;
      claimed[b.id] = true;
      usedEntry[i] = true;
    }
    // nothing matched: the server walks its own list in snapshot order, so pair the
    // leftovers up instead of leaving every tracer frozen at the spawn point
    var rest = [];
    butterflies.forEach(function (cand) {
      if (!claimed[cand.id]) rest.push(cand);
    });
    var free = [];
    for (var j = 0; j < entries.length; j += 1) if (!usedEntry[j]) free.push(entries[j]);
    if (rest.length && rest.length === free.length) {
      for (var k = 0; k < rest.length; k += 1) {
        moveButterfly(rest[k], free[k].x, free[k].y, now);
        rest[k].entityId = String(free[k].entityId);
        byEntity[String(free[k].entityId)] = rest[k].id;
      }
    }
  }

  var lastButterflyAt = 0;

  function moveButterfly(b, x, y, now) {
    lastButterflyAt = now;
    if (b.x === x && b.y === y) {
      b.seenAt = now;
      return;
    }
    b.px = b.x;
    b.py = b.y;
    b.x = x;
    b.y = y;
    b.movedAt = now;
    b.seenAt = now;
  }

  function setPositions(list) {
    var entries = [];
    for (var i = 0; i < list.length; i += 1) {
      var p = list[i];
      if (!p || !num(p.x) || !num(p.y)) continue;
      var key = p.entityId != null ? String(p.entityId) : p.id != null ? String(p.id) : '';
      if (!key) continue;
      entries.push({ entityId: key, x: p.x, y: p.y });
    }
    applyButterflyPositions(entries);
  }

  /** NPC / monster batches: u16 count, then 17 (npc) or 21 (monster) byte entries. */
  function applyPoolPositions(pool, entries) {
    if (!entries.length) return;
    var claimed = {};
    for (var i = 0; i < entries.length; i += 1) {
      var e = entries[i];
      var eid = String(e.entityId);
      var hit = null;
      for (var j = 0; j < pool.length; j += 1) {
        var cand = pool[j];
        if (!cand) continue;
        if (String(cand.id) === eid || String(cand.entityId) === eid) {
          hit = cand;
          break;
        }
      }
      if (hit) {
        hit.x = e.x;
        hit.y = e.y;
      }
    }
  }

  function normalizeEntity(o, kind) {
    if (!o || typeof o !== 'object') return null;
    var x = num(o.x) ? o.x : o.pos && num(o.pos.x) ? o.pos.x : null;
    var y = num(o.y) ? o.y : o.pos && num(o.pos.y) ? o.pos.y : null;
    if (x === null || y === null) return null;
    var id = o.id != null ? String(o.id) : o.uid != null ? String(o.uid) : o.entityId != null ? String(o.entityId) : '';
    var name = o.name || o.displayName || o.kind || o.type || o.npcType || o.monsterType || o.species || kind;
    return {
      id: id,
      kind: kind,
      name: String(name),
      level: o.level,
      hp: o.hp,
      maxHp: o.maxHp,
      x: x,
      y: y
    };
  }

  function handle(msg) {
    if (!msg) return;
    if (!Neo.config.master || !Neo.config.scanner.on) return;
    if (Array.isArray(msg)) {
      if (msg.length && msg[0] && typeof msg[0] === 'object' && 'x' in msg[0]) setPositions(msg);
      return;
    }
    var t = msg.type;
    if (!t) return;
    // any message carrying a butterfly list is a butterfly update: snapshot, world
    // snapshot and single spawns all land here, so a new message shape cannot leave
    // the tracer list empty
    if (Array.isArray(msg.butterflies) && msg.butterflies.length && t !== 'butterfly_batch_positions') {
      if (t === 'butterfly_snapshot' || t === 'world_snapshot') butterflies.clear();
      for (var bi = 0; bi < msg.butterflies.length; bi += 1) setButterfly(msg.butterflies[bi]);
      lastButterflyAt = Date.now();
      if (t === 'butterfly_snapshot' || t === 'world_snapshot') return;
    }
    if (msg.entries) {
      // the client dispatches `entries`, not `positions`, for its batches
      if (t === 'butterfly_batch_positions') return applyButterflyPositions(msg.entries);
      if (t === 'npc_batch_positions') return applyPoolPositions(npcs, msg.entries);
      if (t === 'monster_batch_positions') return applyPoolPositions(monsters, msg.entries);
    }

    if (t === 'butterfly_snapshot') {
      butterflies.clear();
      if (Array.isArray(msg.butterflies)) msg.butterflies.forEach(setButterfly);
      return;
    }
    if (t === 'butterfly_spawn') {
      setButterfly(msg.butterfly || msg);
      return;
    }
    if (t === 'butterfly_despawn') {
      var d = msg.butterfly || msg;
      if (d && d.id != null) butterflies.delete(String(d.id));
      return;
    }
    if (t === 'butterfly_batch_positions') {
      var list = Array.isArray(msg.positions) ? msg.positions
        : Array.isArray(msg.data) ? msg.data
        : Array.isArray(msg.butterflies) ? msg.butterflies
        : Array.isArray(msg.entries) ? msg.entries : null;
      if (list) setPositions(list);
      return;
    }
    if (t === 'npc_snapshot') {
      npcs = Array.isArray(msg.npcs) ? msg.npcs : [];
      return;
    }
    if (t === 'monster_snapshot') {
      monsters = Array.isArray(msg.monsters) ? msg.monsters : [];
      return;
    }
    if (t === 'npc_spawn' || t === 'npc_update') {
      var n = normalizeEntity(msg.npc || msg, 'npc');
      if (!n) return;
      var replaced = false;
      for (var i = 0; i < npcs.length; i += 1) {
        if (npcs[i] && String(npcs[i].id) === n.id) {
          npcs[i] = msg.npc || msg;
          replaced = true;
          break;
        }
      }
      if (!replaced) npcs.push(msg.npc || msg);
      return;
    }
    if (t === 'monster_spawn' || t === 'monster_update') {
      var m = normalizeEntity(msg.monster || msg, 'monster');
      if (!m) return;
      var hit = false;
      for (var j = 0; j < monsters.length; j += 1) {
        if (monsters[j] && String(monsters[j].id) === m.id) {
          monsters[j] = msg.monster || msg;
          hit = true;
          break;
        }
      }
      if (!hit) monsters.push(msg.monster || msg);
      return;
    }
    if (t === 'monster_batch_positions' || t === 'npc_batch_positions') {
      var arr = Array.isArray(msg.positions) ? msg.positions : Array.isArray(msg.data) ? msg.data : null;
      if (!arr) return;
      var pool = t === 'npc_batch_positions' ? npcs : monsters;
      for (var k = 0; k < arr.length; k += 1) {
        var p = arr[k] && (arr[k].monster || arr[k].npc || arr[k]);
        if (!p) continue;
        var pid = p.id != null ? String(p.id) : p.uid != null ? String(p.uid) : '';
        for (var q = 0; q < pool.length; q += 1) {
          if (pool[q] && String(pool[q].id) === pid && num(p.x) && num(p.y)) {
            pool[q].x = p.x;
            pool[q].y = p.y;
          }
        }
      }
      return;
    }
    if (t === 'bee_swarm') {
      if (Array.isArray(msg.bees)) {
        monsters = msg.bees.map(function (b) {
          return { id: b.id, kind: 'bee', name: 'Bee', x: b.x, y: b.y };
        });
      }
      return;
    }
    if (t === 'world_snapshot') {
      if (Array.isArray(msg.butterflies)) {
        butterflies.clear();
        msg.butterflies.forEach(setButterfly);
      }
      if (Array.isArray(msg.npcs)) npcs = msg.npcs;
      if (Array.isArray(msg.monsters)) monsters = msg.monsters;
      if (msg.worldName) worldName = String(msg.worldName);
      return;
    }
    if (t === 'world_joined') {
      worldName = String(msg.worldName || msg.name || worldName || '');
      return;
    }
    if (t === 'world_left' || t === 'world_transport_transition') {
      butterflies.clear();
      byEntity = {};
      npcs = [];
      monsters = [];
      focus = null;
      return;
    }
  }

  Neo.net.onMessage(handle);

  // the butterfly / NPC / monster batches are binary frames the client decodes
  // itself; those never show up as JSON, so they are decoded here too
  var OP_BUTTERFLY = 15;
  var OP_NPC = 13;
  var OP_MONSTER = 11;

  Neo.net.onFrame(function (bytes) {
    if (!bytes || bytes.length < 4) return;
    if (!Neo.config.master || !Neo.config.scanner.on) return;
    var op = bytes[0];
    if (op !== OP_BUTTERFLY && op !== OP_NPC && op !== OP_MONSTER) return;
    try {
      var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (op === OP_BUTTERFLY) {
        var count = dv.getUint8(1);
        if (!count || count > 200) return;
        var list = [];
        var off = 2;
        for (var i = 0; i < count && off + 6 <= bytes.length; i += 1) {
          list.push({
            entityId: String(dv.getUint16(off, false)),
            x: dv.getUint16(off + 2, false),
            y: dv.getUint16(off + 4, false)
          });
          off += 6;
        }
        applyButterflyPositions(list);
        return;
      }
      var total = dv.getUint16(1, false);
      if (!total || total > 200) return;
      var size = op === OP_MONSTER ? 21 : 17;
      var out = [];
      var at = 3;
      for (var k = 0; k < total && at + size <= bytes.length; k += 1) {
        out.push({
          entityId: String(dv.getUint32(at, false)),
          x: dv.getFloat32(at + 4, false),
          y: dv.getFloat32(at + 8, false)
        });
        at += size;
      }
      applyPoolPositions(op === OP_MONSTER ? monsters : npcs, out);
    } catch (e) {
      /* a malformed batch must never break the socket */
    }
  });

  function myPos() {
    var g = Neo.game.read(false);
    if (!g.me || !g.me.pos) {
      var pos = Neo.net.position;
      return pos ? { x: pos.x, y: pos.y } : null;
    }
    return { x: g.me.pos.x, y: g.me.pos.y };
  }

  function dist(x, y) {
    var p = myPos();
    if (!p) return null;
    var dx = x - p.x;
    var dy = y - p.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function speciesOf(idx) {
    if (typeof NEO_BUTTERFLIES === 'undefined') return null;
    return NEO_BUTTERFLIES[idx] || null;
  }

  function butterfliesList() {
    var cfg = Neo.config.scanner;
    var out = [];
    var now = Date.now();
    butterflies.forEach(function (b) {
      var sp = speciesOf(b.speciesIdx);
      var filtered = cfg.species[b.speciesIdx] !== false && (!cfg.rareOnly || (sp && sp.tier === 'ultra-rare'));
      // batches arrive a few times per second: glide to the new point instead of
      // jumping, so a tracer actually follows the butterfly
      var k = b.movedAt ? Math.min(1, (now - b.movedAt) / 140) : 1;
      var bx = b.px === undefined || b.px === null ? b.x : b.px + (b.x - b.px) * k;
      var by = b.py === undefined || b.py === null ? b.y : b.py + (b.y - b.py) * k;
      out.push({
        id: b.id,
        speciesIdx: b.speciesIdx,
        name: sp ? sp.name : 'Butterfly #' + b.speciesIdx,
        tier: sp ? sp.tier : 'unknown',
        colors: sp ? sp.colors : ['#94a3b8', '#cbd5e1', '#64748b', '#e2e8f0'],
        sprite: sp ? sp.sprite : '',
        x: bx,
        y: by,
        seenAt: b.seenAt,
        filtered: filtered,
        dist: dist(bx, by)
      });
    });
    out.sort(function (a, b) {
      if (a.dist === null) return 1;
      if (b.dist === null) return -1;
      return a.dist - b.dist;
    });
    return out;
  }

  function drops() {
    var world = Neo.game.read(false).world;
    if (!world || !Array.isArray(world.droppedItems)) return { stacks: [], total: 0, count: 0 };
    var groups = new Map();
    var total = 0;
    for (var i = 0; i < world.droppedItems.length; i += 1) {
      var d = world.droppedItems[i];
      if (!d || !d.type) continue;
      var count = num(d.count) && d.count > 0 ? d.count : 1;
      total += count;
      var g = groups.get(d.type);
      if (!g) {
        g = { type: d.type, name: Neo.tileName(d.type), total: 0, stacks: 0, x: 0, y: 0, nearest: null };
        groups.set(d.type, g);
      }
      g.total += count;
      g.stacks += 1;
      var dd = d.pos ? dist(d.pos.x, d.pos.y) : null;
      if (dd !== null && (g.nearest === null || dd < g.nearest)) {
        g.nearest = dd;
        g.x = d.pos.x;
        g.y = d.pos.y;
      }
    }
    var stacks = Array.from(groups.values());
    stacks.sort(function (a, b) {
      if (a.nearest === null) return 1;
      if (b.nearest === null) return -1;
      return a.nearest - b.nearest;
    });
    return { stacks: stacks, total: total, count: world.droppedItems.length };
  }

  function entities() {
    var g = Neo.game.read(false);
    var me = g.me && g.me.uid !== undefined ? String(g.me.uid) : '';
    var out = [];
    var peers = g.peers || g.world && g.world.remotePlayers || {};
    var wantPlayers = Neo.config.scanner.players !== false;
    for (var uid in peers) {
      if (!Object.prototype.hasOwnProperty.call(peers, uid)) continue;
      if (String(uid) === me) continue;
      if (!wantPlayers) break;
      var e = normalizeEntity(peers[uid], 'player');
      if (!e) continue;
      e.id = String(uid);
      e.dist = dist(e.x, e.y);
      out.push(e);
    }
    for (var i = 0; i < npcs.length; i += 1) {
      var n = normalizeEntity(npcs[i], 'npc');
      if (!n) continue;
      n.dist = dist(n.x, n.y);
      out.push(n);
    }
    for (var j = 0; j < monsters.length; j += 1) {
      var m = normalizeEntity(monsters[j], 'monster');
      if (!m) continue;
      m.dist = dist(m.x, m.y);
      out.push(m);
    }
    out.sort(function (a, b) {
      if (a.dist === null) return 1;
      if (b.dist === null) return -1;
      return a.dist - b.dist;
    });
    return out;
  }

  var api = {
    butterflies: butterfliesList,
    drops: drops,
    entities: entities,
    species: speciesOf,
    myPos: myPos,
    dist: dist,
    focus: function (id) {
      focus = id ? { id: String(id), at: Date.now() } : null;
    },
    focusOf: function () {
      return focus;
    },
    tiles: function (px) {
      return px === null ? null : px / TILE;
    },
    status: function () {
      var d = drops();
      var b = butterfliesList();
      var e = entities();
      return {
        world: (Neo.game.world && Neo.game.world.name) || worldName || '',
        hooked: Neo.net.stats.hooked,
        messages: Neo.net.stats.messages,
        drops: { stacks: d.stacks.length, total: d.total, count: d.count },
        butterflies: {
          total: b.length,
          mapped: Object.keys(byEntity).length,
          age: lastButterflyAt ? Math.round((Date.now() - lastButterflyAt) / 1000) : -1,
          nearest: b.length && b[0].dist !== null ? Math.round(b[0].dist / TILE) : null,
          shown: b.filter(function (x) {
            return x.filtered;
          }).length,
          rare: b.filter(function (x) {
            return x.tier === 'ultra-rare';
          }).length
        },
        entities: {
          total: e.length,
          players: e.filter(function (x) {
            return x.kind === 'player';
          }).length,
          npcs: e.filter(function (x) {
            return x.kind === 'npc';
          }).length,
          monsters: e.filter(function (x) {
            return x.kind === 'monster';
          }).length
        },
        topDrops: d.stacks.slice(0, 6).map(function (g) {
          return { name: g.name, total: g.total, stacks: g.stacks, dist: g.nearest === null ? null : Math.round(g.nearest / TILE) };
        }),
        list: b.slice(0, 8).map(function (x) {
          return { id: x.id, name: x.name, tier: x.tier, sprite: x.sprite, dist: x.dist === null ? null : Math.round(x.dist / TILE) };
        }),
        entityList: e.slice(0, 8).map(function (x) {
          return { name: x.name, kind: x.kind, dist: x.dist === null ? null : Math.round(x.dist / TILE) };
        }),
        error: Neo.game.error,
        at: Date.now()
      };
    }
  };

  Neo.scan = api;

  var last = 0;
  setInterval(function () {
    var t = Date.now();
    if (t - last < 900) return;
    last = t;
    Neo.patch('scanner', api.status());
  }, 400);
  Neo.patch('scanner', api.status());
})(typeof globalThis !== 'undefined' ? globalThis : this);
