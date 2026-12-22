/**
 * Neo Toolkit — world finder (MAIN world, no UI).
 *
 * Walks short world names (2-4 chars of [A-Z0-9]) and classifies them:
 *
 *   rejected  the server answered world_join_reject (the name does not exist)
 *   locked    joined, and a LOCK block / area lock / worldLocked flag was found
 *   free      joined, settled, and nothing is locked
 *
 * Travel always goes through the client's own handlers (`/warp NAME` while in a
 * world, `onEnterWorld(NAME)` on the world list), because the client runs the
 * master -> auth -> join_world -> worker -> auth_ticket handshake and its own load
 * bookkeeping; a hand-written join cannot.
 *
 * Data comes from Neo.net (JSON + the binary NEOW v3 snapshot, decoded here only to
 * count lock types) and Neo.game (the loaded block grid, the travel handlers).
 * The visited-name bitset lives in chrome.storage behind the bridge, which listens
 * for `neo-find-mark`; this module only reports.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.finder) return;

  var LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  var DIGITS = '0123456789';
  var LOCK_RE = /(^|_)LOCK$/;
  var SETTLE_MS = 1500;
  var STABLE_MS = 700;
  var SYSTEMIC_REJECT = {
    BANNED: 1,
    GAME_BANNED: 1,
    CURSED: 1,
    MAINTENANCE: 1,
    PROTOCOL_OUTDATED: 1,
    TUTORIAL_REQUIRED: 1
  };

  function cfg() {
    return Neo.config.finder;
  }

  /** Name space built from the two checkboxes: letters, digits, or both. */
  function charset() {
    var f = cfg();
    var out = '';
    if (f.letters !== false) out += LETTERS;
    if (f.digits !== false) out += DIGITS;
    return out || LETTERS;
  }

  function totalFor(len) {
    return Math.pow(charset().length, len);
  }

  function nameAt(len, idx) {
    var cs = charset();
    var n = idx;
    var out = '';
    for (var i = 0; i < len; i += 1) {
      out = cs.charAt(n % cs.length) + out;
      n = Math.floor(n / cs.length);
    }
    return out;
  }

  // ---------------------------------------------------------------- snapshot

  var snap = {
    name: '',
    registry: null,
    width: 100,
    height: 60,
    locks: 0,
    blocks: 0,
    types: {},
    decoded: false,
    armed: false,
    at: 0,
    error: ''
  };

  function resetSnap(name) {
    snap.name = name || '';
    snap.locks = 0;
    snap.blocks = 0;
    snap.types = {};
    snap.decoded = false;
    snap.armed = false;
    snap.at = 0;
    snap.error = '';
  }

  function snapshotBase(b) {
    if (b.length >= 5 && b[1] === 0x4e && b[2] === 0x45 && b[3] === 0x4f && b[4] === 0x57) return 1;
    if (b.length >= 4 && b[0] === 0x4e && b[1] === 0x45 && b[2] === 0x4f && b[3] === 0x57) return 0;
    return -1;
  }

  /** NEOW v3: u32 magic, u8 version, u8 reserved, u16 count, then 11-byte runs. */
  function decodeSnapshot(b) {
    if (!snap.armed) return;
    var base = snapshotBase(b);
    if (base < 0) return;
    if (b[base + 4] !== 3) return;
    var dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    var blockCount = dv.getUint16(base + 6, false);
    if (blockCount === 0 || blockCount > 6000) return;
    var runStart = base + 8;
    var runBytes = b.length - runStart;
    if (runBytes <= 0 || runBytes % 11 !== 0) return;

    var reg = snap.registry && typeof snap.registry === 'object' ? snap.registry : null;
    var nameById = {};
    if (reg) {
      for (var name in reg) {
        if (Object.prototype.hasOwnProperty.call(reg, name)) nameById[reg[name]] = name;
      }
    }

    var locks = 0;
    var types = {};
    var expanded = 0;
    for (var off = runStart; off + 11 <= b.length; off += 11) {
      var len = dv.getUint16(off + 2, false);
      if (len < 1) return;
      expanded += len;
      if (expanded > 6000) return;
      var typeId = dv.getUint16(off + 4, false);
      var type = reg ? nameById[typeId] || (typeId === 0 ? 'AIR' : '') : '';
      if (type && LOCK_RE.test(type)) {
        locks += len;
        types[type] = (types[type] || 0) + len;
      }
    }
    if (expanded !== blockCount) {
      snap.error = 'snapshot block count mismatch';
      return;
    }
    snap.blocks = blockCount;
    snap.locks = locks;
    snap.types = types;
    snap.decoded = true;
    snap.at = Date.now();
    dirty = true;
  }

  Neo.net.onFrame(function (bytes) {
    if (!bytes || bytes.length < 5) return;
    if (bytes[0] !== 19 && bytes[0] !== 16) return;
    try {
      decodeSnapshot(bytes);
    } catch (e) {
      /* ignore malformed frames */
    }
  });

  // ---------------------------------------------------------------- messages

  var areaLocks = {};
  var joinOutcome = null;
  var netStats = { messages: 0, joined: 0, rejected: 0, lastType: '' };

  Neo.net.onMessage(function (m) {
    if (!m || !m.type) return;
    netStats.messages += 1;
    netStats.lastType = m.type;
    switch (m.type) {
      case 'world_joined': {
        netStats.joined += 1;
        var owner = m.ownership && (m.ownership.owner || m.ownership.ownerName);
        var locked = m.worldLocked === true || !!owner;
        var who = locked
          ? String(m.ownerName || (m.ownership && m.ownership.ownerName) ||
            (typeof owner === 'string' && owner !== 'true' ? owner : '') || '').trim().slice(0, 32)
          : '';
        scan.worldLocked = locked;
        scan.ownerName = who;
        joinOutcome = {
          kind: 'joined',
          worldName: String(m.worldName || scan.cand || '').toUpperCase(),
          locked: locked,
          ownerName: who,
          at: Date.now()
        };
        break;
      }
      case 'world_join_reject':
        netStats.rejected += 1;
        joinOutcome = {
          kind: 'rejected',
          worldName: String(m.worldName || scan.cand || '').toUpperCase(),
          reason: m.reasonCode || m.reason || 'UNKNOWN',
          at: Date.now()
        };
        break;
      case 'force_disconnect': {
        // a banned / cursed world drops the connection instead of rejecting the
        // join, and the client shows a blocking modal that eats every later warp:
        // record it, close the modal and move on instead of hanging here
        var code = String(m.reasonCode || m.reason || 'DISCONNECTED').toUpperCase();
        scan.disconnectedAt = Date.now();
        if (scan.running) {
          joinOutcome = {
            kind: 'banned',
            code: code,
            worldName: String(scan.cand || '').toUpperCase(),
            at: Date.now()
          };
          dismissBlockingModal();
        }
        break;
      }
      case 'area_lock_snapshot': {
        var wn = String(m.worldName || Neo.game.worldName() || scan.cand || '').toUpperCase();
        var list = m.locks || m.areaLocks || m.lockList || [];
        areaLocks[wn] = Array.isArray(list) ? list.length : 0;
        break;
      }
      case 'world_snapshot_meta':
        if (m.worldName && scan.cand && String(m.worldName).toUpperCase() !== scan.cand) break;
        snap.registry = m.registry && typeof m.registry === 'object' ? m.registry : snap.registry;
        snap.width = m.width || snap.width;
        snap.height = m.height || snap.height;
        if (m.worldName) snap.name = String(m.worldName).toUpperCase();
        snap.armed = true;
        break;
      default:
        break;
    }
  });

  // ---------------------------------------------------------------- scan

  var scan = {
    running: false,
    phase: 'idle',
    cand: '',
    index: 0,
    deadline: 0,
    nextAt: 0,
    startedAt: 0,
    free: 0,
    locked: 0,
    rejected: 0,
    timeouts: 0,
    fails: 0,
    retries: 0,
    visited: 0,
    foundName: '',
    enteringVia: '',
    loadStart: 0,
    worldLocked: false,
    ownerName: '',
    disconnectedAt: 0,
    tried: {},
    last: [],
    autoFocus: false,
    note: ''
  };

  var dirty = true;

  function mark(name, index, kind, info) {
    try {
      document.dispatchEvent(new CustomEvent('neo-find-mark', {
        detail: JSON.stringify({ name: name, index: index, length: cfg().length, kind: kind, info: info || {} })
      }));
    } catch (e) {
      /* ignore */
    }
  }

  function record(name, index, kind, info) {
    scan.visited += 1;
    if (kind === 'free') scan.free += 1;
    else if (kind === 'locked') scan.locked += 1;
    else if (kind === 'rejected') scan.rejected += 1;
    else if (kind === 'timeout') scan.timeouts += 1;
    scan.last.unshift({ name: name, kind: kind, at: Date.now(), info: info || {} });
    if (scan.last.length > 12) scan.last.length = 12;
    mark(name, index, kind, info);
    dirty = true;
  }

  /** Click the OK of the client's blocking "BANNED" modal so warps work again. */
  function dismissBlockingModal() {
    try {
      var buttons = document.querySelectorAll('button');
      for (var i = 0; i < buttons.length; i += 1) {
        var b = buttons[i];
        var label = String(b.textContent || '').trim();
        if (!/^(ok|okay|continue|got it|close)$/i.test(label)) continue;
        var box = b.parentElement;
        for (var depth = 0; box && depth < 4; depth += 1) {
          if (/BANNED|cursed|disconnected|kicked/i.test(String(box.textContent || ''))) {
            try {
              b.click();
            } catch (e) {
              /* ignore */
            }
            return true;
          }
          box = box.parentElement;
        }
      }
    } catch (e) {
      /* the modal is best effort: the scan continues without it */
    }
    return false;
  }

  function advance(delayMs) {
    Neo.save({ finder: { cursor: scan.index + 1 } });
    scan.phase = 'waiting';
    scan.nextAt = Date.now() + (delayMs === undefined ? cfg().delayMs : delayMs);
    joinOutcome = null;
    dirty = true;
  }

  function inDungeon() {
    return /^DUNGEON_/i.test(String(Neo.game.worldName() || ''));
  }

  function startScan() {
    if (scan.running) return;
    Neo.game.read(true);
    Neo.game.findHooks(true);
    var hooks = Neo.game.hooks;
    if (!hooks.sendChat && !hooks.enterWorld) {
      scan.note = 'open the world list or a world first (client UI not found)';
      return;
    }
    if (inDungeon()) {
      scan.note = 'you are in a dungeon — leave it first, /warp there only asks for confirmation';
      return;
    }
    var f = cfg();
    scan.running = true;
    scan.phase = 'idle';
    scan.startedAt = Date.now();
    scan.foundName = '';
    scan.fails = 0;
    scan.retries = 0;
    scan.enteringVia = '';
    scan.index = f.cursor | 0;
    scan.nextAt = Date.now();
    scan.note = '';
    joinOutcome = null;
    // the finder is the feature that suffered most from a hidden tab: the client's
    // join handshake runs from requestAnimationFrame, which Chrome stops completely
    if (f.background !== false && Neo.focus) {
      // remember whether this was our doing, so stopping the scan releases the
      // shim instead of leaving the tab forced "visible" forever
      scan.autoFocus = !Neo.config.misc.keepFocused;
      Neo.focus.enable();
    }
    Neo.save({ finder: { on: true, cursor: scan.index } });
    dirty = true;
  }

  function stopScan(reason) {
    scan.running = false;
    scan.phase = 'idle';
    scan.note = reason || 'stopped';
    if (scan.autoFocus && Neo.focus) Neo.focus.disable();
    scan.autoFocus = false;
    Neo.save({ finder: { on: false } });
    dirty = true;
  }

  function attemptEnter(name) {
    var hooks = Neo.game.findHooks(true);
    if (inDungeon()) {
      stopScan('stopped: in a dungeon — leave it first');
      return false;
    }
    resetSnap(name);
    joinOutcome = null;
    scan.enteringVia = '';
    scan.worldLocked = false;
    scan.ownerName = '';
    scan.loadStart = 0;
    scan.gridSig = '';
    scan.gridAt = 0;

    var socketOpen = true;
    try {
      socketOpen = !!(Neo.net.openSocket && Neo.net.openSocket());
    } catch (e) {
      socketOpen = false;
    }
    // after a force disconnect there is no socket to warp on: go through the world
    // list handler, which reconnects
    if (socketOpen && Neo.game.inWorld() && hooks.sendChat) {
      try {
        hooks.sendChat('/warp ' + name);
        scan.enteringVia = 'warp';
      } catch (e) {
        scan.note = 'warp failed: ' + (e && e.message ? e.message : e);
        return false;
      }
    } else if (hooks.enterWorld) {
      try {
        var r = hooks.enterWorld(name);
        if (r && typeof r.then === 'function') r.then(null, function () {});
        scan.enteringVia = 'enter';
      } catch (e) {
        scan.note = 'enterWorld failed: ' + (e && e.message ? e.message : e);
        return false;
      }
    } else if (hooks.sendChat) {
      try {
        hooks.sendChat('/warp ' + name);
        scan.enteringVia = 'warp';
      } catch (e) {
        scan.note = 'warp failed: ' + (e && e.message ? e.message : e);
        return false;
      }
    } else {
      scan.note = 'client join/warp control not found — open the world list or a world';
      return false;
    }

    scan.phase = 'entering';
    scan.deadline = Date.now() + 12000;
    Neo.game.reset();
    dirty = true;
    return true;
  }

  function nextIndex(total) {
    var f = cfg();
    if (!f.random) return f.cursor | 0;
    var idx = 0;
    for (var tries = 0; tries < 16; tries += 1) {
      idx = Math.floor(Math.random() * total);
      if (!scan.tried[idx]) break;
    }
    scan.tried[idx] = true;
    if (Object.keys(scan.tried).length > 8192) scan.tried = {};
    return idx;
  }

  function step() {
    var now = Date.now();
    if (!scan.running) {
      if (scan.phase === 'found') scan.note = 'staying in ' + scan.foundName + ' and waiting for instructions';
      return;
    }
    if (Neo.focus && Neo.focus.realHidden() && (!cfg().background || !Neo.focus.forced())) {
      scan.phase = 'paused-hidden';
      scan.note = 'paused: the tab is in the background (enable background mode to scan)';
      return;
    }
    if (scan.phase === 'paused-hidden') {
      scan.phase = 'waiting';
      scan.note = '';
    }

    if (scan.phase === 'idle' || scan.phase === 'entering') Neo.game.findHooks(false);
    if (now - Neo.game.at > 3000) Neo.game.read(false);

    // a force disconnect can arrive in any phase: the world we were heading for
    // (or already inside) just kicked us, so drop it either way — checked before
    // the waiting gate, or the scan would sit out the whole delay first
    if (joinOutcome && joinOutcome.kind === 'banned') {
      var code = joinOutcome.code;
      record(scan.cand, scan.index, 'rejected', { reason: code, banned: true });
      if (code === 'GAME_BANNED' || code === 'CURSED' || code === 'MAINTENANCE' || code === 'BANNED') {
        stopScan('stopped: the server says ' + code);
        return;
      }
      scan.fails = 0;
      scan.cand = '';
      joinOutcome = null;
      advance(Math.max(cfg().delayMs, 2500));
      return;
    }

    if (scan.phase === 'waiting') {
      if (now < scan.nextAt) return;
      scan.phase = 'idle';
    }

    if (scan.phase === 'idle') {
      Neo.game.read(false);
      var total = totalFor(cfg().length);
      if (cfg().random) {
        if (scan.visited >= total) {
          stopScan('done: visited all ' + total + ' names of length ' + cfg().length);
          return;
        }
      } else if (cfg().cursor >= total) {
        stopScan('done: all ' + total + ' names of length ' + cfg().length + ' were scanned');
        return;
      }
      scan.index = nextIndex(total);
      scan.cand = nameAt(cfg().length, scan.index);
      scan.retries = 0;
      if (!attemptEnter(scan.cand)) {
        scan.phase = 'waiting';
        scan.nextAt = now + 1000;
      }
      dirty = true;
      return;
    }

    if (scan.phase === 'entering') {
      if (joinOutcome && joinOutcome.kind === 'joined') {
        scan.phase = 'loading';
        scan.loadStart = now;
        if (joinOutcome.locked) {
          scan.worldLocked = true;
          scan.ownerName = joinOutcome.ownerName || scan.ownerName;
        }
        scan.deadline = now + 21000;
        dirty = true;
        return;
      }
      if (joinOutcome && joinOutcome.kind === 'rejected') {
        record(scan.cand, scan.index, 'rejected', { reason: joinOutcome.reason });
        if (SYSTEMIC_REJECT[joinOutcome.reason]) {
          stopScan('stopped: the server rejected joins with ' + joinOutcome.reason);
          return;
        }
        scan.fails = 0;
        advance();
        return;
      }
      if (now > scan.deadline) {
        if (scan.retries < 2) {
          scan.retries += 1;
          attemptEnter(scan.cand);
          return;
        }
        record(scan.cand, scan.index, 'timeout', { phase: 'join' });
        scan.fails += 1;
        if (scan.fails >= cfg().autoStopFailures) {
          stopScan('stopped after ' + scan.fails + ' timeouts in a row');
          return;
        }
        advance();
      }
      return;
    }

    if (scan.phase === 'loading') {
      Neo.game.read(false);
      var world = Neo.game.world;
      var fiberOk = !!(world && String(world.name || '').toUpperCase() === scan.cand &&
        Array.isArray(world.blocks) && world.blocks.length);
      // only a snapshot that names THIS world counts: an empty snap.name used to
      // match anything, and a stale snapshot is how a locked world looked free
      var snapOk = !!(snap.decoded && snap.blocks > 0 && String(snap.name || '').toUpperCase() === scan.cand);
      var haveGrid = fiberOk || snapOk;
      var area = areaLocks[scan.cand] || 0;

      if (haveGrid || scan.worldLocked || area) {
        var fiberLocks = fiberOk ? Neo.game.lockScan() : { count: 0, types: {}, tiles: [] };
        var snapLocks = snap.decoded ? snap.locks : 0;
        var blockLocks = Math.max(fiberLocks.count, snapLocks);
        var flagLock = scan.worldLocked ? 1 : 0;
        var lockTypes = {};
        var k;
        for (k in fiberLocks.types) {
          if (Object.prototype.hasOwnProperty.call(fiberLocks.types, k)) lockTypes[k] = fiberLocks.types[k];
        }
        for (k in snap.types) {
          if (Object.prototype.hasOwnProperty.call(snap.types, k)) lockTypes[k] = snap.types[k];
        }
        var info = {
          locks: Math.max(blockLocks, flagLock) + area,
          worldLocked: scan.worldLocked,
          ownerName: scan.ownerName || '',
          lockTypes: lockTypes,
          lockTiles: fiberLocks.tiles.slice(0, 6).map(function (t) {
            return t.x + ',' + t.y + ' ' + t.type;
          }),
          areaLocks: area,
          blocks: snap.decoded ? snap.blocks : blockCount(world),
          lastModified: (world && world.lastModified) || null,
          description: world ? String(world.description || '').slice(0, 120) : ''
        };
        scan.fails = 0;
        if (blockLocks + area + flagLock > 0) {
          record(scan.cand, scan.index, 'locked', info);
          advance();
          return;
        }
        if (haveGrid) {
          if (!settled(now, fiberOk, snapOk)) {
            // the grid is still growing, the snapshot has not decoded or the settle
            // window is open: a world is never called free before that
            dirty = true;
            return;
          }
          record(scan.cand, scan.index, 'free', info);
          scan.foundName = scan.cand;
          if (cfg().holdOnFind) {
            scan.running = false;
            scan.phase = 'found';
            scan.note = 'staying in ' + scan.cand + ' and waiting for instructions';
            Neo.save({ finder: { on: false, cursor: scan.index + 1 } });
            dirty = true;
          } else {
            advance();
          }
          return;
        }
      }
      if (now > scan.deadline) {
        record(scan.cand, scan.index, 'timeout', { phase: 'load', snap: snap.decoded ? snap.blocks : 0 });
        scan.fails += 1;
        if (scan.fails >= cfg().autoStopFailures) {
          stopScan('stopped after ' + scan.fails + ' timeouts in a row');
          return;
        }
        advance();
      }
      return;
    }
  }

  /**
   * A world may only be called free once its blocks have actually arrived: the join
   * message comes first, blocks stream in after it, and a slow or partial load must
   * read as "not verified yet", never as "free".
   */
  function settled(now, fiberOk, snapOk) {
    if (now - scan.loadStart < SETTLE_MS) return false;
    if (!snapOk && !fiberOk) return false;
    if (snap.error) return false;
    var world = Neo.game.world;
    var sig = fiberOk && world
      ? String(world.name || '').toUpperCase() + ':' + world.blocks.length + ':' + blockCount(world)
      : 'snap:' + snap.blocks;
    if (scan.gridSig !== sig) {
      scan.gridSig = sig;
      scan.gridAt = now;
      return false;
    }
    return now - scan.gridAt >= STABLE_MS;
  }

  function blockCount(world) {
    if (!world || !Array.isArray(world.blocks)) return 0;
    var n = 0;
    for (var y = 0; y < world.blocks.length; y += 1) {
      var row = world.blocks[y];
      if (!Array.isArray(row)) continue;
      for (var x = 0; x < row.length; x += 1) {
        if (row[x] && row[x].type && row[x].type !== 'AIR') n += 1;
      }
    }
    return n;
  }

  // ---------------------------------------------------------------- status

  function status() {
    var total = totalFor(cfg().length);
    var locks = 0;
    try {
      locks = Neo.game.lockScan().count;
    } catch (e) {
      locks = 0;
    }
    return {
      running: scan.running,
      phase: scan.phase,
      note: scan.note,
      length: cfg().length,
      cursor: cfg().cursor,
      total: total,
      charset: charset().length,
      digits: cfg().digits !== false,
      letters: cfg().letters !== false,
      space: charset(),
      random: !!cfg().random,
      percent: cfg().random
        ? Math.min(100, (scan.visited / total) * 100)
        : Math.min(100, (cfg().cursor / total) * 100),
      cand: scan.cand,
      found: scan.foundName,
      via: scan.enteringVia,
      counters: {
        free: scan.free,
        locked: scan.locked,
        rejected: scan.rejected,
        timeouts: scan.timeouts,
        visited: scan.visited
      },
      recent: scan.last.slice(0, 8),
      world: Neo.game.world
        ? { name: Neo.game.world.name, locks: locks, worldLocked: scan.worldLocked, ownerName: scan.ownerName }
        : null,
      snap: { decoded: snap.decoded, blocks: snap.blocks, locks: snap.locks, error: snap.error },
      net: netStats,
      at: Date.now()
    };
  }

  Neo.onConfig(function (c) {
    var want = !!(c.master && c.finder.on);
    if (want && !scan.running && scan.phase !== 'found') startScan();
    else if (!want && scan.running) stopScan('stopped by user');
    if (!want && scan.phase === 'found') scan.phase = 'idle';
    dirty = true;
  });

  var lastAutoStart = 0;
  var lastPumpAt = 0;

  function pump() {
    var now = Date.now();
    if (now - lastPumpAt < 180) return;
    lastPumpAt = now;
    // a scan started before the client UI was mounted must retry on its own:
    // no config change follows, so onConfig would never fire again
    if (Neo.config.master && Neo.config.finder.on && !scan.running && scan.phase === 'idle' &&
        now - lastAutoStart > 2500) {
      lastAutoStart = now;
      startScan();
    }
    try {
      step();
    } catch (e) {
      scan.note = 'error: ' + (e && e.message ? e.message : e);
    }
    Neo.patch('finder', status());
  }

  // the worker tick is not throttled in a hidden tab, so it is the authoritative
  // clock while the game is forced "visible"; the interval is only the fallback
  document.addEventListener('neo-tick', pump);
  setInterval(pump, 250);

  Neo.finder = {
    start: startScan,
    stop: function () {
      stopScan('stopped by user');
    },
    state: scan,
    status: status,
    reset: function (len) {
      scan.tried = {};
      Neo.save({ finder: { cursor: 0 } });
      mark('', -1, 'reset', { length: len || cfg().length });
      dirty = true;
    }
  };

  Neo.patch('finder', status());
})(typeof globalThis !== 'undefined' ? globalThis : this);
