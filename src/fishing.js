/**
 * Neo Toolkit — auto-fishing driver (MAIN world).
 *
 * This is the original extension/main-world.js, minus its private WebSocket patch
 * (Neo.net owns that now) and minus its own toggle attribute (the toolkit config
 * owns that). The logic is unchanged:
 *
 *  - the 20 ms fishing fight runs in the page, the server is still the authority
 *  - movement is synthetic keydown/keyup, because the client runs its own physics
 *  - the world comes from the client's binary NEOW snapshot, replayed into the bot
 *    when it starts mid-session
 *  - `afk_state` is rewritten while the bot plays, so a background tab is not kicked
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  var Core = root.NeoCore;
  if (!Neo || Neo.fishing) return;

  var bot = null;
  var ticker = 0;
  var lastTickAt = 0;
  var lastHeartbeatAt = 0;
  var lastWorkerTickAt = 0;

  var cache = {
    joined: null,
    meta: null,
    snapshot: null,
    updates: [],
    inventory: null,
    equipment: null,
    position: null,
    velocity: null,
    pending: null
  };

  // ------------------------------------------------------------- keyboard

  var keysDown = {};
  var keysSyncDirty = false;

  function editableFocused() {
    var el = document.activeElement;
    if (!el) return false;
    return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' ||
      el.isContentEditable === true;
  }

  function fireKey(type, key) {
    var code = key === 'a' || key === 'd' || key === 'w' || key === 's'
      ? 'Key' + key.toUpperCase() : 'Space';
    try {
      root.dispatchEvent(new KeyboardEvent(type, { key: key, code: code, bubbles: true, cancelable: true }));
    } catch (e) {
      /* ignore */
    }
  }

  function setKey(key, down) {
    if (!!keysDown[key] === !!down) return;
    keysDown[key] = !!down;
    fireKey(down ? 'keydown' : 'keyup', key);
  }

  function releaseKeys() {
    for (var key in keysDown) {
      if (keysDown[key]) fireKey('keyup', key);
      delete keysDown[key];
    }
  }

  /** Core movement callback: x -1/0/1, y -1/0/1 (jump/down). */
  function move(x, y) {
    if (editableFocused()) {
      if (!keysSyncDirty) {
        releaseKeys();
        keysSyncDirty = true;
      }
      return;
    }
    if (keysSyncDirty) {
      releaseKeys();
      keysSyncDirty = false;
    }
    setKey('a', x < 0);
    setKey('d', x > 0);
    setKey('w', y < 0);
    setKey('s', y > 0);
  }

  root.addEventListener('beforeunload', releaseKeys);
  root.addEventListener('blur', function () {
    releaseKeys();
    keysSyncDirty = true;
  });

  // ------------------------------------------------------------- messages

  function feed(msg) {
    if (!bot || !msg) return;
    try {
      bot.onMessage(msg);
    } catch (e) {
      /* never let one bad frame kill the ticker */
    }
  }

  function cacheJson(msg) {
    if (!msg || !msg.type) return;
    switch (msg.type) {
      case 'world_joined':
        cache.joined = msg;
        cache.snapshot = null;
        cache.updates = [];
        cache.pending = null;
        break;
      case 'world_snapshot_meta':
        cache.meta = msg;
        break;
      case 'inventory_snapshot':
        cache.inventory = msg;
        break;
      case 'equipment_update':
        cache.equipment = msg;
        break;
      case 'world_transport_transition':
      case 'world_left':
        cache.joined = null;
        cache.meta = null;
        cache.snapshot = null;
        cache.updates = [];
        cache.position = null;
        cache.velocity = null;
        cache.pending = null;
        break;
      default:
        break;
    }
  }

  function notePosition(x, y) {
    if (!isFinite(x) || !isFinite(y)) return;
    cache.position = { type: 'player_position', pos: { x: x, y: y } };
    feed(cache.position);
  }

  function noteVelocity(vx, vy) {
    if (!isFinite(vx) || !isFinite(vy)) return;
    cache.velocity = { type: 'player_velocity', vx: vx, vy: vy };
    feed(cache.velocity);
  }

  function onJson(msg) {
    cacheJson(msg);
    if (msg && msg.type === 'world_snapshot_meta') {
      feed(msg);
      if (cache.pending) {
        var snap = cache.pending;
        cache.pending = null;
        feed({ binary: snap });
        for (var i = 0; i < cache.updates.length; i += 1) feed({ binary: cache.updates[i] });
      }
      return;
    }
    if (msg && msg.type === 'position' && msg.pos) notePosition(msg.pos.x, msg.pos.y);
    feed(msg);
  }

  function onFrame(bytes) {
    var op = bytes[0];
    if (op === 19 || op === 16) {
      cache.snapshot = bytes;
      cache.updates = [];
      if (!cache.meta) {
        // decoding without the registry turns every block into "#id", which hides
        // the water and with it the whole point of the bot
        cache.pending = bytes;
        return;
      }
      cache.pending = null;
      feed({ binary: bytes });
      return;
    }
    if (op === 7) {
      if (cache.updates.length > 2000) cache.updates.shift();
      cache.updates.push(bytes);
      feed({ binary: bytes });
      return;
    }
    if (op === 6 && bytes.length >= 9) {
      var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      notePosition(dv.getFloat32(1, false), dv.getFloat32(5, false));
    }
  }

  Neo.net.onMessage(onJson);
  Neo.net.onFrame(onFrame);

  var lastNetAt = 0;
  setInterval(function () {
    var pos = Neo.net.position;
    if (!pos || Neo.net.positionAt === lastNetAt) return;
    lastNetAt = Neo.net.positionAt;
    notePosition(pos.x, pos.y);
    if (Neo.net.velocity && Date.now() - Neo.net.velocityAt < 300) {
      noteVelocity(Neo.net.velocity.x, Neo.net.velocity.y);
    }
  }, 40);

  // ------------------------------------------------------------- lifecycle

  function replay() {
    if (cache.joined) feed(cache.joined);
    if (cache.meta) feed(cache.meta);
    if (cache.snapshot) {
      if (cache.meta) feed({ binary: cache.snapshot });
      else cache.pending = cache.snapshot;
    }
    for (var i = 0; i < cache.updates.length; i += 1) feed({ binary: cache.updates[i] });
    if (cache.inventory) feed(cache.inventory);
    if (cache.equipment) feed(cache.equipment);
    if (cache.position) feed(cache.position);
    if (cache.velocity) feed(cache.velocity);
  }

  function applyConfig() {
    if (!bot) return;
    var f = Neo.config.fishing;
    bot.config.walk = !!f.walk && !document.hidden;
    bot.config.dropWhenFull = !!f.dropWhenFull;
    bot.config.bait = f.bait || null;
    bot.config.rangeTiles = Number(f.rangeTiles) || 4.5;
    bot.config.standOffTiles = Number(f.standOffTiles) || 1.6;
    bot.config.walkSearchTiles = Number(f.walkSearchTiles) || 400;
    bot.config.idleBetweenCastsMs = Number(f.idleBetweenCastsMs) || 1200;
    bot.config.swimEscape = Neo.config.move.swimEscape !== false;
  }

  function start() {
    if (bot) return;
    if (!Core || !Core.Autofish) {
      Neo.patch('fishing', { phase: 'error', error: 'core missing' });
      return;
    }
    bot = new Core.Autofish({
      send: function (msg) {
        Neo.net.send(msg);
      },
      move: move,
      log: function () {},
      config: { dropWhenFull: true, idleBetweenCastsMs: 1200, walk: true, walkSearchTiles: 400 }
    });
    applyConfig();
    replay();
    lastTickAt = 0;
    lastHeartbeatAt = 0;
    lastWorkerTickAt = 0;
    Neo.net.suppressAfk = true;
    if (document.hidden) announce(false);
    publish();
  }

  function stop() {
    if (ticker) {
      clearInterval(ticker);
      ticker = 0;
    }
    bot = null;
    Neo.net.suppressAfk = false;
    releaseKeys();
    keysSyncDirty = false;
    if (document.hidden && Neo.net.openSocket()) announce(true);
    Neo.patch('fishing', { phase: 'off', error: null });
  }

  function announce(afk) {
    Neo.net.send({ type: 'afk_state', isAFK: !!afk, isTabHidden: !!afk && !!document.hidden });
  }

  function publish() {
    if (!bot) return;
    try {
      var st = bot.status();
      st.tab = document.hidden ? 'hidden' : 'visible';
      st.tick = 'web-worker';
      Neo.patch('fishing', st);
    } catch (e) {
      /* ignore */
    }
  }

  function abortWalkWhileHidden() {
    if (!bot || !document.hidden || bot.phase !== 'walking') return;
    // requestAnimationFrame is paused in a hidden tab, so the player cannot move:
    // drop the walk instead of queueing a target the client never reaches
    bot.release();
    bot.walkTarget = null;
    bot.path = null;
    bot.walkLastPos = null;
    bot.phase = 'idle';
    bot.nextAttemptAt = Date.now() + 2000;
    bot.error = null;
  }

  function tick() {
    if (!bot) return;
    var now = Date.now();
    if (now - lastTickAt < 10) return;
    lastTickAt = now;
    abortWalkWhileHidden();
    try {
      bot.tick();
    } catch (e) {
      /* keep ticking */
    }
    if (now - lastHeartbeatAt > 10000) {
      lastHeartbeatAt = now;
      Neo.net.send({ type: 'heartbeat' });
    }
    publish();
  }

  document.addEventListener('neo-tick', function () {
    lastWorkerTickAt = Date.now();
    tick();
  });

  setInterval(function () {
    // the worker is authoritative; step in only when it has gone silent, so the
    // bot still limps along in a hidden tab
    if (Date.now() - lastWorkerTickAt < 1000) return;
    tick();
  }, 20);

  document.addEventListener('visibilitychange', function () {
    if (!bot) return;
    if (document.hidden) {
      bot.config.walk = false;
      announce(false);
    } else {
      bot.config.walk = !!Neo.config.fishing.walk;
      bot.nextAttemptAt = 0;
      if (bot.phase === 'idle') bot.error = null;
    }
  });

  Neo.onConfig(function (cfg) {
    var want = !!(cfg.master && cfg.fishing.on);
    if (want && !bot) start();
    else if (!want && bot) stop();
    applyConfig();
  });

  Neo.fishing = {
    bot: function () {
      return bot;
    },
    start: start,
    stop: stop,
    tick: tick,
    status: publish
  };

  Neo.patch('fishing', { phase: 'off', error: null });
  publish();
})(typeof globalThis !== 'undefined' ? globalThis : this);
