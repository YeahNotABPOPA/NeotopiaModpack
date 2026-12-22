/**
 * Neo Toolkit — visual engine (MAIN world).
 *
 * Draws an overlay above the game canvas, never into it:
 *
 *   block highlights   locks, hazards, water, a chosen block type and the tiles the
 *                      user clicked (pick mode), each with an icon-free legend
 *                      colour and an optional name label
 *   tracers            a line from your player to every butterfly, drop, player,
 *                      NPC and monster within the configured range, with a label
 *                      and a distance in tiles; off-screen targets become an arrow
 *                      on the screen edge instead
 *   range ring         the radar radius, so the numbers in the list mean something
 *
 * Projection is exact: the client draws the world as
 * `ctx.scale(zoom); ctx.translate(-camX, -camY)`, and shared.js captures that pair
 * off the 2D context prototype. When the camera has not been seen yet (first
 * frames, or a build that inlines the transform) it falls back to centring the
 * player, which is where the client keeps them anyway.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.visual) return;

  var TILE = Neo.TILE;
  var HAZARDS = {
    LAVA: 1, MAGMA: 1, SPIKES: 1, DEATH_SPIKES: 1, DUNGEON_SPIKES: 1,
    BEEHIVE: 1, FIRE: 1, CAMPFIRE: 1
  };
  var LOCK_RE = /(^|_)LOCK$/;
  // dungeon content the user asked to see: keys, and every kind of chest
  var KEYS = { DUNGEON_KEY: 1, NETHER_FURY_KEY: 1, DUNGEON_ACCESS_KEY: 1 };
  var CHESTS = {
    CHEST: 1,
    DUNGEON_CHEST: 1,
    DUNGEON_RELIC_CACHE: 1,
    DUNGEON_RELIC_STORAGE_CHEST: 1,
    DUNGEON_TREASURE_STORAGE_CHEST: 1
  };

  var COLORS = {
    lock: '#f59e0b',
    key: '#facc15',
    chest: '#fb923c',
    hazard: '#ef4444',
    water: '#22d3ee',
    picked: '#a855f7',
    select: '#eab308',
    player: '#60a5fa',
    npc: '#a3e635',
    monster: '#f87171',
    drop: '#fbbf24',
    butterfly: '#f472b6',
    parkour: '#38bdf8',
    ring: 'rgba(148,163,184,.20)'
  };

  var canvas = null;
  var ctx = null;
  var picks = {};
  var hover = null;
  var pkHover = null;
  var mouse = null;
  var counts = { locks: 0, hazards: 0, water: 0, picked: 0, selected: 0, keys: 0, chests: 0 };
  var lastPublish = 0;
  var lastWorld = '';

  // ------------------------------------------------------------- projection

  function cameraOf(rect) {
    var cam = Neo.camera;
    if (cam.ok && Date.now() - cam.at < 400) {
      // the game's zoom is device px per world px; the overlay draws in CSS px, and
      // unlimited zoom enlarges the backing store, so scale by the canvas ratio
      return { x: -cam.tx, y: -cam.ty, zoom: (cam.zoom || 1) * (cam.ratio || 1), exact: true };
    }
    var g = Neo.game.read(false);
    var me = g.me;
    var zoom = 1;
    var cx = me ? me.pos.x + 11 : 0;
    var cy = me ? me.pos.y + 13 : 0;
    return { x: cx - rect.width / 2, y: cy - rect.height / 2, zoom: zoom, exact: false };
  }

  function makeProjector(rect) {
    var cam = cameraOf(rect);
    return function (worldX, worldY) {
      return {
        x: rect.left + (worldX - cam.x) * cam.zoom,
        y: rect.top + (worldY - cam.y) * cam.zoom,
        zoom: cam.zoom,
        exact: cam.exact
      };
    };
  }

  // ---------------------------------------------------------------- canvas

  function ensure() {
    if (canvas && (canvas.isConnected || canvas.parentNode)) return canvas;
    canvas = document.createElement('canvas');
    canvas.id = 'neo-visual';
    canvas.__neoHud = true;
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;' +
      'z-index:2147482000;margin:0;padding:0;';
    if (document.body) document.body.appendChild(canvas);
    else document.documentElement.appendChild(canvas);
    ctx = canvas.getContext('2d');
    return canvas;
  }

  function resize() {
    var dpr = Math.min(2, root.devicePixelRatio || 1);
    var w = Math.max(1, Math.round(root.innerWidth * dpr));
    var h = Math.max(1, Math.round(root.innerHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w: root.innerWidth, h: root.innerHeight };
  }

  function clear(view) {
    ctx.clearRect(0, 0, view.w, view.h);
  }

  // ---------------------------------------------------------------- drawing

  function roundRect(x, y, w, h, r) {
    var rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function label(text, x, y, color, align) {
    if (!text) return;
    ctx.font = '600 10px ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif';
    var w = ctx.measureText(text).width;
    var px = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x;
    var py = y - 11;
    ctx.fillStyle = 'rgba(2,6,23,.72)';
    roundRect(px - 4, py, w + 8, 14, 4);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.fillText(text, px, py + 10);
  }

  function blockName(name) {
    return Neo.tileName(name);
  }

  function classify(cell, cfg) {
    if (!cell) return null;
    var type = typeof cell.type === 'string' ? cell.type : '';
    if (cfg.locks && type && LOCK_RE.test(type)) return { kind: 'lock', color: COLORS.lock, name: blockName(type) };
    if (cfg.keys && type && KEYS[type]) return { kind: 'key', color: COLORS.key, name: 'Key' };
    if (cfg.chests && type && CHESTS[type]) return { kind: 'chest', color: COLORS.chest, name: blockName(type) };
    if (cfg.hazards && type && HAZARDS[type]) return { kind: 'hazard', color: COLORS.hazard, name: blockName(type) };
    if (cfg.water && cell.water && cell.water !== 'AIR') return { kind: 'water', color: COLORS.water, name: 'Water' };
    if (cfg.picked && type === cfg.picked) return { kind: 'picked', color: COLORS.picked, name: blockName(type) };
    return null;
  }

  function drawBlocks(project, rect, cfg, cam) {
    var g = Neo.game.read(false);
    var blocks = g.world && g.world.blocks;
    var tally = { locks: 0, hazards: 0, water: 0, picked: 0, selected: 0, keys: 0, chests: 0 };
    if (!Array.isArray(blocks)) return tally;

    var zoom = cam.zoom || 1;
    var tilePx = TILE * zoom;
    var x0 = Math.max(0, Math.floor(cam.x / TILE) - 1);
    var x1 = Math.min((blocks[0] || []).length - 1, Math.ceil((cam.x + rect.width / zoom) / TILE) + 1);
    var y0 = Math.max(0, Math.floor(cam.y / TILE) - 1);
    var y1 = Math.min(blocks.length - 1, Math.ceil((cam.y + rect.height / zoom) / TILE) + 1);

    var drawn = 0;
    ctx.lineWidth = 1.6;
    for (var y = y0; y <= y1 && drawn < 900; y += 1) {
      var row = blocks[y];
      if (!Array.isArray(row)) continue;
      for (var x = x0; x <= x1 && drawn < 900; x += 1) {
        var cell = row[x];
        if (!cell) continue;
        var type = typeof cell.type === 'string' ? cell.type : '';
        var water = cell.water && cell.water !== 'AIR';
        if (type && LOCK_RE.test(type)) tally.locks += 1;
        if (type && HAZARDS[type]) tally.hazards += 1;
        if (type && KEYS[type]) tally.keys += 1;
        if (type && CHESTS[type]) tally.chests += 1;
        if (water) tally.water += 1;
        if (cfg.picked && type === cfg.picked) tally.picked += 1;

        var hit = classify(cell, cfg);
        if (!hit) continue;
        var p = project(x * TILE, y * TILE);
        var size = TILE * (p.zoom || 1);
        ctx.globalAlpha = cfg.opacity === undefined ? 0.85 : Math.max(0.1, Math.min(1, cfg.opacity));
        ctx.fillStyle = hit.color + '33';
        ctx.fillRect(p.x, p.y, size, size);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = hit.color;
        ctx.strokeRect(p.x + 1, p.y + 1, size - 2, size - 2);
        if (cfg.labels && tilePx > 18 && zoom > 0.6) label(hit.name, p.x + 2, p.y + 13, hit.color);
        drawn += 1;
      }
    }
    // the user's own picks are always visible, even outside the tile window
    for (var key in picks) {
      if (!Object.prototype.hasOwnProperty.call(picks, key)) continue;
      if (!picks[key]) continue;
      tally.selected += 1;
      var parts = key.split(',');
      var tx = Number(parts[0]) * TILE;
      var ty = Number(parts[1]) * TILE;
      var ps = project(tx, ty);
      var ss = TILE * (ps.zoom || 1);
      ctx.save();
      ctx.setLineDash([5, 3]);
      ctx.strokeStyle = COLORS.select;
      ctx.lineWidth = 2;
      ctx.strokeRect(ps.x + 1.5, ps.y + 1.5, ss - 3, ss - 3);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(234,179,8,.12)';
      ctx.fillRect(ps.x, ps.y, ss, ss);
      if (cfg.labels) label(parts[0] + ',' + parts[1], ps.x + ss / 2, ps.y + ss - 2, COLORS.select, 'center');
      ctx.restore();
    }

    if (hover) {
      var hp = project(hover.x * TILE, hover.y * TILE);
      var hs = TILE * (hp.zoom || 1);
      ctx.strokeStyle = 'rgba(226,232,240,.85)';
      ctx.lineWidth = 1;
      ctx.strokeRect(hp.x + 0.5, hp.y + 0.5, hs - 1, hs - 1);
      label(hover.x + ',' + hover.y + (hover.type ? ' · ' + blockName(hover.type) : ''),
        hp.x + hs / 2, hp.y, '#e2e8f0', 'center');
    }
    return tally;
  }

  /**
   * The AutoParkour route: a line through the waypoints, dash marks on the jump
   * segments and a box on the goal, so the user can see where the bot is heading
   * before letting it move.
   */
  function drawParkour(project, rect) {
    var pk = Neo.parkour;
    if (!pk) return;
    var st = Neo.status.modules.parkour || {};
    var goal = st.goal;
    ctx.save();
    ctx.lineWidth = 2;
    if (goal) {
      var g = project(goal.x * TILE, goal.y * TILE);
      var size = Math.max(8, TILE * g.zoom);
      // filled tile + border: a 2 px outline alone was almost invisible on dark ground
      ctx.fillStyle = 'rgba(56,189,248,.22)';
      ctx.fillRect(g.x + 1, g.y + 1, size - 2, size - 2);
      ctx.strokeStyle = COLORS.parkour;
      ctx.strokeRect(g.x + 1, g.y + 1, size - 2, size - 2);
      // centre cross, so the tile still reads as a target when the camera is zoomed out
      var cx = g.x + size / 2;
      var cy = g.y + size / 2;
      var arm = Math.max(3, Math.min(7, size / 4));
      ctx.beginPath();
      ctx.moveTo(cx - arm, cy);
      ctx.lineTo(cx + arm, cy);
      ctx.moveTo(cx, cy - arm);
      ctx.lineTo(cx, cy + arm);
      ctx.stroke();
      label('goal', cx, g.y + size + 13, COLORS.parkour, 'center');
    }
    // the raw click, while the planner walks to a snapped standable tile instead
    var picked = st.pick;
    if (picked && (!goal || picked.x !== goal.x || picked.y !== goal.y)) {
      var q = project(picked.x * TILE, picked.y * TILE);
      var qs = Math.max(8, TILE * q.zoom);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(148,163,184,.95)';
      ctx.strokeRect(q.x + 1, q.y + 1, qs - 2, qs - 2);
      ctx.setLineDash([]);
      label('clicked', q.x + qs / 2, q.y + qs + 13, 'rgba(148,163,184,.95)', 'center');
    }
    var path = pk.path();
    if (path && path.length) {
      var prev = null;
      for (var i = 0; i < path.length; i += 1) {
        var wp = path[i];
        var p = project(wp.x * TILE + TILE / 2, wp.y * TILE + TILE);
        if (prev) {
          ctx.beginPath();
          ctx.setLineDash(wp.jump ? [5, 4] : []);
          ctx.strokeStyle = wp.jump ? '#fbbf24' : 'rgba(56,189,248,.8)';
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
        ctx.fillStyle = COLORS.parkour;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
        prev = p;
      }
    }
    ctx.restore();
    void rect;
  }

  /** The tile under the cursor while the parkour goal is being picked. */
  function drawPickHover(project) {
    if (!pkHover) return;
    var p = project(pkHover.x * TILE, pkHover.y * TILE);
    var size = Math.max(6, TILE * p.zoom);
    ctx.save();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#22d3ee';
    ctx.fillStyle = 'rgba(34,211,238,.20)';
    ctx.fillRect(p.x + 0.5, p.y + 0.5, size - 1, size - 1);
    ctx.strokeRect(p.x + 0.5, p.y + 0.5, size - 1, size - 1);
    ctx.restore();
    label(pkHover.x + ', ' + pkHover.y, p.x + size / 2, p.y - 1, '#22d3ee', 'center');
  }

  function drawRing(project, cfg) {
    var g = Neo.game.read(false);
    if (!g.me || !g.me.pos) return;
    var p = project(g.me.pos.x + 11, g.me.pos.y + 13);
    ctx.save();
    ctx.setLineDash([4, 6]);
    ctx.strokeStyle = COLORS.ring;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, Math.max(20, cfg.range) * TILE * (p.zoom || 1), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** One tracer, clamped to the screen edge when the target is off-screen. */
  function tracer(from, target, color, text, opts) {
    var vw = root.innerWidth;
    var vh = root.innerHeight;
    var pad = 12;
    var inside = target.x > pad && target.x < vw - pad && target.y > pad && target.y < vh - pad;
    var hx = target.x;
    var hy = target.y;
    if (!inside) {
      var dx = target.x - from.x;
      var dy = target.y - from.y;
      var len = Math.sqrt(dx * dx + dy * dy) || 1;
      var scale = Math.min(
        Math.abs(((dx > 0 ? vw - pad : pad) - from.x) / (dx || 0.0001)),
        Math.abs(((dy > 0 ? vh - pad : pad) - from.y) / (dy || 0.0001))
      );
      if (!isFinite(scale) || scale <= 0) scale = 1;
      hx = from.x + dx * scale;
      hy = from.y + dy * scale;
    }

    var gradient = ctx.createLinearGradient(from.x, from.y, hx, hy);
    gradient.addColorStop(0, 'rgba(226,232,240,.08)');
    gradient.addColorStop(1, color);
    ctx.strokeStyle = gradient;
    ctx.lineWidth = opts && opts.focus ? 2 : 1.1;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(hx, hy);
    ctx.stroke();

    if (inside) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(hx, hy, opts && opts.focus ? 5 : 3, 0, Math.PI * 2);
      ctx.fill();
      if (opts && opts.focus) {
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(hx, hy, 10, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      var ux = (target.x - from.x) / ((Math.hypot(target.x - from.x, target.y - from.y)) || 1);
      var uy = (target.y - from.y) / ((Math.hypot(target.x - from.x, target.y - from.y)) || 1);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(hx + ux * 8, hy + uy * 8);
      ctx.lineTo(hx - uy * 5, hy + ux * 5);
      ctx.lineTo(hx + uy * 5, hy - ux * 5);
      ctx.closePath();
      ctx.fill();
    }
    if (text) label(text, hx + 6, hy + 2, color);
  }

  function drawTracers(project, cfg) {
    var g = Neo.game.read(false);
    if (!g.me || !g.me.pos) return 0;
    var from = project(g.me.pos.x + 11, g.me.pos.y + 13);
    var rangePx = Math.max(6, cfg.range) * TILE;
    var focus = Neo.scan.focusOf();
    var focusId = focus ? focus.id : '';
    var drawn = 0;
    var limit = 64;

    function tiles(px) {
      return Math.round(px / TILE);
    }

    var scanner = Neo.config.scanner;
    if (cfg.butterflies && scanner.on && scanner.butterflies) {
      var list = Neo.scan.butterflies();
      for (var i = 0; i < list.length && drawn < limit; i += 1) {
        var b = list[i];
        if (!b.filtered) continue;
        if (b.dist !== null && b.dist > rangePx * 1.6) continue;
        tracer(from, project(b.x, b.y), (b.colors && b.colors[2]) || COLORS.butterfly,
          (cfg.labels ? b.name + ' · ' : '') + (b.dist === null ? '' : tiles(b.dist) + 't'),
          { focus: focusId && String(b.id) === focusId });
        drawn += 1;
      }
    }

    if (cfg.entities && scanner.on && scanner.entities) {
      var ents = Neo.scan.entities();
      for (var j = 0; j < ents.length && drawn < limit; j += 1) {
        var e = ents[j];
        if (e.dist !== null && e.dist > rangePx) continue;
        if (e.kind === 'player') {
          if (!(cfg.players && scanner.players && cfg.tracerPlayers)) continue;
        } else if (!cfg.tracerEntities) {
          continue;
        }
        var color = e.kind === 'player' ? COLORS.player : e.kind === 'monster' ? COLORS.monster : COLORS.npc;
        tracer(from, project(e.x + 11, e.y + 13), color,
          (cfg.labels ? e.kind + ' ' + e.name + ' · ' : '') + (e.dist === null ? '' : tiles(e.dist) + 't'));
        drawn += 1;
      }
    }

    if (cfg.drops && cfg.tracerDrops && scanner.on && scanner.drops) {
      var d = Neo.scan.drops();
      for (var k = 0; k < d.stacks.length && drawn < limit; k += 1) {
        var stack = d.stacks[k];
        if (stack.nearest === null || stack.nearest > rangePx) continue;
        tracer(from, project(stack.x + 11, stack.y + 11), COLORS.drop,
          (cfg.labels ? stack.name + ' x' + stack.total + ' · ' : '') + tiles(stack.nearest) + 't');
        drawn += 1;
      }
    }

    var special = specialTargets(cfg, rangePx);
    for (var s = 0; s < special.length && drawn < limit; s += 1) {
      var t = special[s];
      tracer(from, project(t.x, t.y), t.kind === 'key' ? COLORS.key : COLORS.chest,
        (cfg.labels ? t.label + ' · ' : '') + tiles(t.dist) + 't', { focus: t.kind === 'key' });
      drawn += 1;
    }
    return drawn;
  }

  /**
   * Every key and chest in the world grid, cached for a moment: the tiles do not
   * move, and walking the whole 100x60 grid every frame is wasted work.
   */
  var specialCache = { at: 0, world: '', keys: [], chests: [] };

  function scanSpecials() {
    var g = Neo.game.read(false);
    var blocks = g.world && g.world.blocks;
    if (!Array.isArray(blocks)) return specialCache;
    var now = Date.now();
    var world = (g.world.name || '') + ':' + blocks.length;
    if (specialCache.world === world && now - specialCache.at < 1500) return specialCache;
    var keys = [];
    var chests = [];
    for (var y = 0; y < blocks.length; y += 1) {
      var row = blocks[y];
      if (!Array.isArray(row)) continue;
      for (var x = 0; x < row.length; x += 1) {
        var cell = row[x];
        var type = cell && typeof cell.type === 'string' ? cell.type : '';
        if (!type) continue;
        var hit = null;
        if (KEYS[type]) hit = keys;
        else if (CHESTS[type]) hit = chests;
        if (!hit) continue;
        hit.push({
          kind: KEYS[type] ? 'key' : 'chest',
          type: type,
          x: x * TILE + TILE / 2,
          y: y * TILE + TILE / 2,
          label: KEYS[type] ? 'Key' : blockName(type)
        });
      }
    }
    specialCache = { at: now, world: world, keys: keys, chests: chests };
    return specialCache;
  }

  /** Key/chest tiles within the radar range, nearest first. */
  function specialList(cfg, rangePx) {
    var cache = scanSpecials();
    var me = Neo.game.read(false).me;
    var mx = me && me.pos ? me.pos.x + 11 : 0;
    var my = me && me.pos ? me.pos.y + 13 : 0;
    var out = [];
    function add(list) {
      for (var i = 0; i < list.length; i += 1) {
        var t = list[i];
        var dist = Math.sqrt((t.x - mx) * (t.x - mx) + (t.y - my) * (t.y - my));
        if (dist > rangePx) continue;
        out.push({ kind: t.kind, type: t.type, x: t.x, y: t.y, label: t.label, dist: dist });
      }
    }
    if (cfg.keys) add(cache.keys);
    if (cfg.chests) add(cache.chests);
    out.sort(function (a, b) {
      return a.dist - b.dist;
    });
    return out;
  }

  /** Nearest key and nearest chest, for the tracer layer. */
  function specialTargets(cfg, rangePx) {
    if ((!cfg.keys || !cfg.tracerKeys) && (!cfg.chests || !cfg.tracerChests)) return [];
    var list = specialList(cfg, rangePx);
    var out = [];
    var gotKey = false;
    var gotChest = false;
    for (var i = 0; i < list.length; i += 1) {
      var t = list[i];
      if (t.kind === 'key' && (!cfg.tracerKeys || gotKey)) continue;
      if (t.kind === 'chest' && (!cfg.tracerChests || gotChest)) continue;
      out.push(t);
      if (t.kind === 'key') gotKey = true;
      else gotChest = true;
      if (gotKey && gotChest) break;
    }
    return out;
  }

  // ---------------------------------------------------------------- esp

  /**
   * One box in world coordinates. Players, NPCs, monsters, drops, keys and chests
   * are all drawn from the same helper so every category looks and behaves the
   * same; `tag` is appended to the name when item ids are on.
   */
  function espBox(project, wx, wy, ww, wh, color, cfg, text, id) {
    var p = project(wx, wy);
    var z = p.zoom || 1;
    var w = Math.max(3, ww * z);
    var h = Math.max(3, wh * z);
    ctx.save();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = color;
    ctx.fillStyle = color + '22';
    ctx.fillRect(p.x, p.y, w, h);
    ctx.strokeRect(p.x + 0.5, p.y + 0.5, w - 1, h - 1);
    if (text && cfg.showNames) {
      label(text + (cfg.showItemIds && id ? ' · ' + id : ''), p.x + w / 2, p.y, color, 'center');
    }
    ctx.restore();
  }

  /** Boxes/outlines per category; each one has its own checkbox in the menu. */
  function drawEsp(project, cfg) {
    var g = Neo.game.read(false);
    if (!g.me || !g.me.pos) return 0;
    var rangePx = Math.max(6, cfg.range) * TILE;
    var drawn = 0;
    var limit = 90;

    if (cfg.espPlayers || cfg.espEntities) {
      var ents = Neo.scan.entities();
      for (var i = 0; i < ents.length && drawn < limit; i += 1) {
        var e = ents[i];
        if (e.dist !== null && e.dist > rangePx) continue;
        var isPlayer = e.kind === 'player';
        if (isPlayer ? !cfg.espPlayers : !cfg.espEntities) continue;
        var color = isPlayer ? COLORS.player : e.kind === 'monster' ? COLORS.monster : COLORS.npc;
        var name = isPlayer ? e.name : e.kind + ' ' + e.name;
        espBox(project, e.x, e.y, 22, 26, color, cfg, name, e.id || e.name);
        drawn += 1;
      }
    }

    if (cfg.espDrops && Neo.scan && Neo.scan.drops) {
      var d = Neo.scan.drops();
      for (var j = 0; j < d.stacks.length && drawn < limit; j += 1) {
        var stack = d.stacks[j];
        if (stack.nearest !== null && stack.nearest > rangePx) continue;
        espBox(project, stack.x + 4, stack.y + 4, 15, 15, COLORS.drop, cfg,
          stack.name + ' x' + stack.total, stack.type);
        drawn += 1;
      }
    }

    if (cfg.keys || cfg.chests) {
      var list = specialList(cfg, rangePx);
      for (var k = 0; k < list.length && drawn < limit; k += 1) {
        var t = list[k];
        if (t.kind === 'key' ? !cfg.espKeys : !cfg.espChests) continue;
        var c = t.kind === 'key' ? COLORS.key : COLORS.chest;
        espBox(project, t.x - TILE / 2, t.y - TILE / 2, TILE, TILE, c, cfg, t.label, t.type);
        drawn += 1;
      }
    }
    return drawn;
  }

  /** Exact body rectangles: the local player plus every entity around. */
  function drawHitboxes(project, cfg) {
    var g = Neo.game.read(false);
    if (!g.me || !g.me.pos) return;
    var rangePx = Math.max(6, cfg.range) * TILE;
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 2]);
    ctx.strokeStyle = 'rgba(255,255,255,.75)';
    var me = project(g.me.pos.x, g.me.pos.y);
    var z = me.zoom || 1;
    ctx.strokeRect(me.x + 0.5, me.y + 0.5, 22 * z, 26 * z);
    ctx.setLineDash([]);
    var ents = Neo.scan.entities();
    for (var i = 0; i < ents.length; i += 1) {
      var e = ents[i];
      if (e.dist !== null && e.dist > rangePx) continue;
      var p = project(e.x, e.y);
      ctx.strokeStyle = e.kind === 'player' ? 'rgba(96,165,250,.9)'
        : e.kind === 'monster' ? 'rgba(248,113,113,.9)' : 'rgba(163,230,53,.9)';
      ctx.strokeRect(p.x + 0.5, p.y + 0.5, 22 * (p.zoom || 1), 26 * (p.zoom || 1));
    }
    ctx.restore();
  }

  /** Tile coordinates and the block name under the mouse cursor. */
  function drawMouseCoords(cfg, rect) {
    if (!cfg.mouseCoords || !mouse) return;
    if (mouse.x < rect.left || mouse.y < rect.top ||
        mouse.x > rect.left + rect.width || mouse.y > rect.top + rect.height) return;
    var tile = tileAt(mouse.x, mouse.y);
    if (!tile) return;
    var text = tile.x + ', ' + tile.y;
    if (tile.type) text += ' · ' + blockName(tile.type);
    ctx.save();
    label(text, mouse.x + 14, mouse.y + 16, '#e2e8f0');
    ctx.restore();
  }


  function tileAt(clientX, clientY) {
    var cv = Neo.game.canvas();
    if (!cv) return null;
    var rect = cv.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    var cam = cameraOf(rect);
    var worldX = (clientX - rect.left) / cam.zoom + cam.x;
    var worldY = (clientY - rect.top) / cam.zoom + cam.y;
    if (worldX < 0 || worldY < 0) return null;
    var tx = Math.floor(worldX / TILE);
    var ty = Math.floor(worldY / TILE);
    var cell = null;
    var g = Neo.game.read(false);
    if (g.world && Array.isArray(g.world.blocks) && g.world.blocks[ty]) cell = g.world.blocks[ty][tx] || null;
    return { x: tx, y: ty, type: cell ? cell.type : '' };
  }

  function onDown(ev) {
    var cfg = Neo.config.visual;
    if (!cfg.on || !Neo.config.master) return;
    if (ev.button !== 0) return;
    var target = ev.target;
    if (target && target.closest && target.closest('#neo-toolkit')) return;
    if (!cfg.pickMode && !ev.shiftKey && !ev.altKey) return;
    var tile = tileAt(ev.clientX, ev.clientY);
    if (!tile) return;
    if (ev.altKey) {
      // alt-click learns a type so every matching block across the world lights up
      Neo.save({ visual: { picked: tile.type && tile.type !== 'AIR' ? tile.type : '' } });
      Neo.publish(true);
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    var key = tile.x + ',' + tile.y;
    if (picks[key]) delete picks[key];
    else picks[key] = true;
    hover = tile;
  }

  function onMove(ev) {
    mouse = { x: ev.clientX, y: ev.clientY, at: Date.now() };
    var picking = !!(Neo.config.move && Neo.config.move.parkourPicking);
    pkHover = picking ? tileAt(ev.clientX, ev.clientY) : null;
    if (!Neo.config.visual.pickMode) {
      if (hover) hover = null;
      return;
    }
    hover = tileAt(ev.clientX, ev.clientY);
  }

  // ---------------------------------------------------------------- loop

  var lastAt = 0;

  function frame() {
    requestAnimationFrame(frame);
    var cfg = Neo.config.visual;
    var pk = Neo.status.modules.parkour || {};
    // the parkour goal/pick marker is core feedback, not ESP: keep the overlay
    // alive for it even when the visuals module itself is switched off
    var pkOn = !!(Neo.config.move && (Neo.config.move.parkourPicking || pk.on)) || !!pk.goal;
    var hidden = document.visibilityState === 'hidden' && !(Neo.focus && Neo.focus.active());
    var on = (cfg.on || pkOn) && Neo.config.master && !hidden;
    if (!on) {
      if (canvas && ctx) {
        var v0 = resize();
        clear(v0);
      }
      return;
    }
    ensure();
    if (!ctx) return;

    var view = resize();
    clear(view);

    var cv = Neo.game.canvas();
    if (!cv) return;
    var rect = cv.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    var project = makeProjector(rect);
    var cam = cameraOf(rect);

    var world = Neo.game.read(false).world;
    if (world && world.name && world.name !== lastWorld) {
      lastWorld = world.name;
      picks = {};
    }

    var vis = !!cfg.on;
    if (vis && cfg.blocks) counts = drawBlocks(project, rect, cfg, cam);
    if (vis) drawRing(project, cfg);
    var traced = 0;
    if (vis && cfg.tracers) traced = drawTracers(project, cfg);
    var boxes = vis ? drawEsp(project, cfg) : {};
    if (vis && cfg.hitboxes) drawHitboxes(project, cfg);
    if (vis) drawMouseCoords(cfg, rect);
    if (Neo.config.master) drawParkour(project, rect);

    if (Neo.config.move && Neo.config.move.parkourPicking) {
      drawPickHover(project);
      ctx.fillStyle = 'rgba(56,189,248,.9)';
      ctx.font = '600 10px ui-sans-serif,system-ui';
      ctx.fillText('parkour — click a tile to set the goal, click again to move it, Esc cancels',
        12, root.innerHeight - 30);
    }

    if (vis && cfg.pickMode) {
      ctx.fillStyle = 'rgba(226,232,240,.75)';
      ctx.font = '600 10px ui-sans-serif,system-ui';
      ctx.fillText('pick mode — click a tile, alt+click to highlight its type', 12, root.innerHeight - 14);
    }

    var now = Date.now();
    if (now - lastPublish > 500) {
      lastPublish = now;
      Neo.patch('visual', {
        on: !!cfg.on,
        exact: !!cam.exact,
        zoom: Math.round((cam.zoom || 1) * 100) / 100,
        counts: counts,
        picks: Object.keys(picks).length,
        fullbright: !!Neo.config.visual.fullbright,
        zoomOut: Neo.zoom.factor(),
        picksList: Object.keys(picks).slice(0, 40),
        traced: traced,
        boxes: boxes,
        hitboxes: !!cfg.hitboxes,
        mouseCoords: !!cfg.mouseCoords,
        picked: Neo.config.visual.picked || ''
      });
    }
    lastAt = now;
  }

  root.addEventListener('mousedown', onDown, true);
  root.addEventListener('mousemove', onMove, true);
  Neo.net.onMessage(function (msg) {
    if (msg && (msg.type === 'world_joined' || msg.type === 'world_left')) {
      picks = {};
      hover = null;
    }
  });

  var api = {
    count: function () {
      return counts;
    },
    picks: function () {
      return Object.keys(picks);
    },
    pickList: function () {
      return Object.keys(picks).map(function (k) {
        var parts = k.split(',');
        return { x: Number(parts[0]), y: Number(parts[1]) };
      });
    },
    clear: function () {
      picks = {};
    },
    addPick: function (x, y) {
      picks[x + ',' + y] = true;
    },
    pickType: function (type) {
      Neo.save({ visual: { picked: type || '' } });
    },
    tileAt: tileAt,
    colors: COLORS
  };

  Neo.visual = api;
  ensure();
  requestAnimationFrame(frame);
})(typeof globalThis !== 'undefined' ? globalThis : this);
