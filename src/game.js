/**
 * Neo Toolkit — read-only view of the live game (MAIN world).
 *
 * The client keeps the world, the local player and the other players in React
 * hook refs. Three separate readers existed before (scanner, finder, and the
 * finder's hook search); merged they would walk the same fiber tree three times
 * per tick, so this module owns the traversal and everything else reads `Neo.game`.
 *
 *   Neo.game.world     { name, blocks, droppedItems, remotePlayers, width, height, ... }
 *   Neo.game.me        { pos, uid, maxHp, name, ... }
 *   Neo.game.peers     uid -> remote player
 *   Neo.game.canvas    the game's canvas element
 *   Neo.game.hooks     the client's own onSendChat / onEnterWorld (travel)
 *
 * Nothing is written back into the game.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.game) return;

  var game = {
    world: null,
    me: null,
    peers: null,
    canvasEl: null,
    hooks: { sendChat: null, enterWorld: null },
    at: 0,
    hooksAt: 0,
    error: ''
  };

  var READ_MS = 220;
  var HOOK_MS = 1200;
  var liveRef = null;
  var liveCanvas = null;

  // Explicit renderer handle, not an arbitrary React player-state copy.
  // Experimental physics callers must refuse to write when this is unavailable.
  function livePlayer() {
    var cv = canvas();
    if (!cv || cv.isConnected === false) return null;
    function valid(ref) {
      return ref && isPlayerState(ref.current) &&
        (!game.me || game.me.uid === ref.current.uid);
    }
    if (cv === liveCanvas && valid(liveRef)) return liveRef.current;
    liveRef = null;
    liveCanvas = cv;
    var node = fiberOf(cv), depth = 0;
    while (node && depth++ < 60) {
      var hook = node.memoizedState, count = 0;
      while (hook && count++ < 180) {
        var value = hook.memoizedState;
        var handle = value && value.current ? value.current : value;
        if (handle && valid(handle.playerRef)) {
          liveRef = handle.playerRef;
          return liveRef.current;
        }
        hook = hook.next;
      }
      node = node.return;
    }
    return null;
  }

  function fiberOf(el) {
    if (!el) return null;
    var names;
    try {
      names = Object.getOwnPropertyNames(el);
    } catch (e) {
      return null;
    }
    for (var i = 0; i < names.length; i += 1) {
      if (names[i].indexOf('__reactFiber$') === 0 || names[i].indexOf('__reactInternalInstance$') === 0) {
        return el[names[i]];
      }
    }
    return null;
  }

  function biggestCanvas() {
    var list = document.querySelectorAll('canvas');
    var best = null;
    var bestArea = 0;
    for (var i = 0; i < list.length; i += 1) {
      var c = list[i];
      if (c.__neoHud) continue;
      var area = (c.width || 0) * (c.height || 0);
      if (area > bestArea) {
        bestArea = area;
        best = c;
      }
    }
    return bestArea > 100000 ? best : null;
  }

  /** The game's canvas element (cached, re-resolved when it leaves the DOM). */
  function canvas() {
    if (game.canvasEl && game.canvasEl.isConnected !== false) return game.canvasEl;
    game.canvasEl = biggestCanvas();
    return game.canvasEl;
  }

  function isWorldState(obj) {
    return !!obj && typeof obj === 'object' && Array.isArray(obj.blocks) && !Array.isArray(obj);
  }

  function isPlayerState(obj) {
    return !!obj && typeof obj === 'object' && obj.pos && typeof obj.pos.x === 'number' &&
      obj.uid !== undefined && obj.maxHp !== undefined;
  }

  function isPeerMap(obj) {
    return !!obj && typeof obj === 'object' && !Array.isArray(obj) && obj.remotePlayers &&
      typeof obj.remotePlayers === 'object';
  }

  function read(force) {
    var now = Date.now();
    if (!force && now - game.at < READ_MS) return game;
    game.at = now;

    var cv = canvas();
    if (!cv) {
      game.world = null;
      game.me = null;
      game.peers = null;
      game.error = 'not in a world';
      return game;
    }
    var fiber = fiberOf(cv);
    if (!fiber) {
      game.error = 'no react fiber on the canvas';
      return game;
    }

    var world = null;
    var worldRank = -1;
    var me = null;
    var peers = null;

    /**
     * A hook's memoizedState is the value itself for `useState` and `{current}`
     * for `useRef`. The client has used both over time (the world moved from a ref
     * into `useState`), so both shapes are inspected. A world with blocks beats an
     * empty placeholder and a named world beats an unnamed one.
     */
    function consider(value) {
      if (!value || typeof value !== 'object') return;
      if (isWorldState(value)) {
        var rows = value.blocks;
        var rank = (rows.length ? 2 : 0) + (typeof value.name === 'string' && value.name ? 1 : 0);
        if (rank > worldRank) {
          worldRank = rank;
          world = value;
        }
      }
      if (!me && isPlayerState(value)) me = value;
      if (!peers && isPeerMap(value)) peers = value;
    }

    var depth = 0;
    var node = fiber;
    while (node && depth < 60) {
      var hook = node.memoizedState;
      var i = 0;
      while (hook && i < 180) {
        var state = hook.memoizedState;
        consider(state);
        if (state && typeof state === 'object' && state.current) consider(state.current);
        hook = hook.next;
        i += 1;
      }
      if (world && worldRank >= 2 && me && peers) break;
      node = node.return;
      depth += 1;
    }

    if (world) game.world = world;
    if (me) game.me = me;
    // the hook holds a wrapper: { remotePlayers: { uid: player } }
    if (peers) game.peers = peers.remotePlayers || peers;
    game.error = game.world ? '' : 'world state not found (is a world loaded?)';
    return game;
  }

  /**
   * The client's own travel handlers, read from memoizedProps. They are what makes
   * the finder safe: the client runs its own master -> auth -> join_world handshake
   * and bookkeeping, which a hand-written join cannot do.
   */
  function findHooks(force) {
    var now = Date.now();
    if (!force && game.hooksAt && now - game.hooksAt < HOOK_MS) return game.hooks;
    game.hooksAt = now;
    game.hooks.sendChat = null;
    game.hooks.enterWorld = null;

    var cv = canvas();
    var start = fiberOf(cv);
    if (!start) return game.hooks;
    var top = start;
    var up = 0;
    while (top.return && up < 600) {
      top = top.return;
      up += 1;
    }
    var stack = [top];
    if (top.alternate) stack.push(top.alternate);
    var seen = 0;
    while (stack.length && seen < 60000) {
      var node = stack.pop();
      seen += 1;
      var p = node.memoizedProps;
      if (p && typeof p === 'object') {
        if (!game.hooks.sendChat && typeof p.onSendChat === 'function') game.hooks.sendChat = p.onSendChat;
        if (!game.hooks.enterWorld && typeof p.onEnterWorld === 'function') game.hooks.enterWorld = p.onEnterWorld;
      }
      if (game.hooks.sendChat && game.hooks.enterWorld) break;
      if (node.child) stack.push(node.child);
      if (node.sibling) stack.push(node.sibling);
    }
    return game.hooks;
  }

  function inWorld() {
    read(false);
    return !!(game.world && Array.isArray(game.world.blocks) && game.world.blocks.length);
  }

  function worldName() {
    read(false);
    return (game.world && game.world.name) || '';
  }

  function myTile() {
    read(false);
    if (!game.me || !game.me.pos) return null;
    return {
      x: Math.floor((game.me.pos.x + 11) / Neo.TILE),
      y: Math.floor((game.me.pos.y + 13) / Neo.TILE)
    };
  }

  var LOCK_RE = /(^|_)LOCK$/;

  function lockScan() {
    read(false);
    var out = { count: 0, types: {}, tiles: [] };
    var blocks = game.world && game.world.blocks;
    if (!Array.isArray(blocks)) return out;
    for (var y = 0; y < blocks.length; y += 1) {
      var row = blocks[y];
      if (!Array.isArray(row)) continue;
      for (var x = 0; x < row.length; x += 1) {
        var b = row[x];
        if (!b || typeof b.type !== 'string' || !LOCK_RE.test(b.type)) continue;
        out.count += 1;
        out.types[b.type] = (out.types[b.type] || 0) + 1;
        if (out.tiles.length < 8) out.tiles.push({ x: x, y: y, type: b.type });
      }
    }
    return out;
  }

  function reset() {
    liveRef = null;
    liveCanvas = null;
    game.world = null;
    game.me = null;
    game.peers = null;
    game.at = 0;
    game.hooksAt = 0;
  }

  game.read = read;
  game.livePlayer = livePlayer;
  game.canvas = canvas;
  game.canvasEl = null;
  game.findHooks = findHooks;
  game.inWorld = inWorld;
  game.worldName = worldName;
  game.myTile = myTile;
  game.lockScan = lockScan;
  game.reset = reset;
  game.biggestCanvas = biggestCanvas;

  Neo.game = game;

  // world travel invalidates the cached widgets immediately
  Neo.net.onMessage(function (msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'world_joined' || msg.type === 'world_left' ||
        msg.type === 'world_transport_transition') {
      reset();
    }
  });
})(typeof globalThis !== 'undefined' ? globalThis : this);
