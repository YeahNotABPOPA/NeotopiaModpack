/**
 * Neo Toolkit — the single network hook (MAIN world).
 *
 * Three of the original extensions each replaced window.WebSocket at
 * document_start. Merged, they would chain three patches onto one socket, so this
 * module owns the only one and fans the frames out:
 *
 *   Neo.net.onMessage(fn)   JSON frames, parsed once
 *   Neo.net.onFrame(fn)     binary frames as Uint8Array (opcode is bytes[0])
 *   Neo.net.send(msg)       JSON send on the live game socket
 *   Neo.net.position        last known player position + velocity
 *
 * It also keeps the client's own 20 Hz position frame (opcode 1) and rewrites the
 * `afk_state` announcements while a module asks for it (fishing in a hidden tab).
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.net) return;

  var OrigWS = root.WebSocket;
  var jsonListeners = [];
  var frameListeners = [];
  var sendListeners = [];
  var sockets = [];
  var stats = { messages: 0, hooked: false, lastType: '', lastAt: 0, frames: 0, inventoryErrors: 0 };

  var net = {
    stats: stats,
    suppressAfk: false,
    position: null,
    velocity: null,
    positionAt: 0,
    velocityAt: 0
  };

  function isGameUrl(url) {
    return /^wss?:\/\/(?:[a-z0-9-]+\.)*playneotopia\.com(?::\d+)?\/ws\//i.test(String(url || ''));
  }

  function openSocket() {
    for (var i = sockets.length - 1; i >= 0; i -= 1) {
      if (sockets[i] && sockets[i].readyState === 1) return sockets[i];
    }
    return null;
  }

  function send(msg) {
    if (msg && typeof msg === 'object' && msg.type === 'pickup_item' && !canPickup(msg.id)) return false;
    var ws = openSocket();
    if (!ws) return false;
    try {
      ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
      return true;
    } catch (e) {
      return false;
    }
  }

  function canPickup(id) {
    if (typeof net.pickupGuard !== 'function') return true;
    try { return net.pickupGuard(id) !== false; } catch (e) { return false; }
  }

  function onMessage(fn) {
    jsonListeners.push(fn);
    return function () {
      var i = jsonListeners.indexOf(fn);
      if (i >= 0) jsonListeners.splice(i, 1);
    };
  }

  function onFrame(fn) {
    frameListeners.push(fn);
    return function () {
      var i = frameListeners.indexOf(fn);
      if (i >= 0) frameListeners.splice(i, 1);
    };
  }

  function notePosition(x, y) {
    if (!isFinite(x) || !isFinite(y)) return;
    net.position = { x: x, y: y };
    net.positionAt = Date.now();
  }

  function noteVelocity(vx, vy) {
    if (!isFinite(vx) || !isFinite(vy)) return;
    net.velocity = { x: vx, y: vy };
    net.velocityAt = Date.now();
  }

  // The client expands these wire patches before delivering messages to its
  // handlers (saved client: inventoryWire.apply). Our socket tap runs BEFORE
  // that expansion, so each socket needs its own independent baseline too.
  function expandInventory(msg, wire) {
    if (msg.type === 'world_joined') {
      wire.id = 0;
      wire.inventory = null;
    }
    if (msg.inventoryWireId === undefined && msg.inventoryPatch === undefined) return msg;
    var id = msg.inventoryWireId, next;
    if (!Number.isSafeInteger(id) || id < 1) throw new Error('Invalid inventory wire revision');
    if (msg.inventoryPatch !== undefined) {
      var patch = msg.inventoryPatch;
      if (!patch || patch.base !== wire.id || id !== wire.id + 1 || !wire.inventory ||
          !Number.isInteger(patch.length) || patch.length < 0 || patch.length > 400 ||
          !Array.isArray(patch.changes) || patch.changes.length > 400 || msg.inventory !== undefined) {
        throw new Error('Inventory baseline missing');
      }
      next = wire.inventory.slice(0, patch.length);
      var seen = {};
      for (var i = 0; i < patch.changes.length; i += 1) {
        var change = patch.changes[i];
        if (!Array.isArray(change) || change.length !== 2 || !Number.isInteger(change[0]) ||
            change[0] < 0 || change[0] >= patch.length || seen[change[0]] ||
            !change[1] || typeof change[1] !== 'object' || Array.isArray(change[1])) {
          throw new Error('Invalid inventory patch');
        }
        seen[change[0]] = true;
        next[change[0]] = change[1];
      }
      if (next.length !== patch.length) throw new Error('Incomplete inventory patch');
      for (var slot = 0; slot < next.length; slot += 1) {
        if (!next[slot]) throw new Error('Inventory patch hole');
      }
    } else {
      if (!Array.isArray(msg.inventory) || msg.inventory.length > 400) {
        throw new Error('Invalid inventory baseline');
      }
      next = msg.inventory;
    }
    wire.id = id;
    wire.inventory = Neo.clone(next);
    return Object.assign({}, msg, { inventory: next });
  }

  function dispatchJson(msg, wire) {
    if (!msg || typeof msg !== 'object') return;
    if (wire) {
      try {
        msg = expandInventory(msg, wire);
      } catch (e) {
        wire.id = 0;
        wire.inventory = null;
        stats.inventoryErrors += 1;
        // Do not invent counts or interfere with the game's own resync logic.
        // Subscribers can stop safely; the original server message is untouched.
        msg = Object.assign({}, msg, { inventoryDecodeError: e.message });
        delete msg.inventory;
      }
    }
    if (msg.type) {
      stats.messages += 1;
      stats.lastType = msg.type;
      stats.lastAt = Date.now();
    }
    for (var i = 0; i < jsonListeners.length; i += 1) {
      try {
        jsonListeners[i](msg);
      } catch (e) {
        /* one broken subscriber must not break the socket */
      }
    }
  }

  function dispatchFrame(bytes) {
    stats.frames += 1;
    // Server opcode 6 is a correction, not the client's outgoing position layout.
    if (bytes.length >= 9 && bytes[0] === 6) {
      var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      var x = dv.getFloat32(1, false);
      var y = dv.getFloat32(5, false);
      if (isFinite(x) && isFinite(y)) {
        dispatchJson({ type: 'position_correction', pos: { x: x, y: y } });
      }
    }
    for (var i = 0; i < frameListeners.length; i += 1) {
      try {
        frameListeners[i](bytes);
      } catch (e) {
        /* ignore */
      }
    }
  }

  function onIncoming(data, wire) {
    if (typeof data === 'string') {
      if (data.charCodeAt(0) !== 123) return; // JSON objects only
      var msg = null;
      try {
        msg = JSON.parse(data);
      } catch (e) {
        return;
      }
      dispatchJson(msg, wire);
      return;
    }
    var bytes = null;
    try {
      if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
      else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } catch (e) {
      bytes = null;
    }
    if (bytes && bytes.length >= 2) dispatchFrame(bytes);
    else if (data && typeof data.arrayBuffer === 'function') {
      data.arrayBuffer().then(function (buf) {
        try {
          dispatchFrame(new Uint8Array(buf));
        } catch (e) {
          /* ignore */
        }
      }, function () {});
    }
  }

  function onOutgoing(data) {
    if (typeof data === 'string') {
      if (data.indexOf('"position"') !== -1) {
        try {
          var msg = JSON.parse(data);
          if (msg && msg.type === 'position' && msg.pos) notePosition(msg.pos.x, msg.pos.y);
        } catch (e) {
          /* ignore */
        }
      }
      return null;
    }
    if (ArrayBuffer.isView(data) || data instanceof ArrayBuffer) {
      var bytes = data instanceof ArrayBuffer ? new Uint8Array(data)
        : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (bytes.length >= 19 && bytes[0] === 1) {
        try {
          var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          notePosition(dv.getFloat32(7, false), dv.getFloat32(11, false));
          noteVelocity(dv.getInt16(15, false), dv.getInt16(17, false));
          if (bytes.length >= 24) {
            net.positionMeta = {
              seq: dv.getUint32(3, false),
              flags: dv.getUint8(19),
              clock: dv.getUint32(20, false)
            };
          }
        } catch (e) {
          /* ignore */
        }
      }
    }
    return null;
  }

  function rewriteAfk(data) {
    if (!net.suppressAfk || typeof data !== 'string' || data.indexOf('"afk_state"') === -1) return null;
    var msg = null;
    try {
      msg = JSON.parse(data);
    } catch (e) {
      return null;
    }
    if (!msg || msg.type !== 'afk_state') return null;
    msg.isAFK = false;
    msg.isTabHidden = false;
    return JSON.stringify(msg);
  }

  function install() {
    if (!OrigWS || OrigWS.__neoNetPatched) return;
    function PatchedWebSocket(url, protocols) {
      var ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
      if (!isGameUrl(url)) return ws;
      try {
        ws.binaryType = 'arraybuffer';
      } catch (e) {
        /* ignore */
      }
      var inventoryWire = { id: 0, inventory: null };
      ws.addEventListener('message', function (ev) {
        try {
          onIncoming(ev.data, inventoryWire);
        } catch (e) {
          /* ignore */
        }
      });
      var origSend = ws.send.bind(ws);
      ws.send = function (data) {
        try {
          if (typeof data === 'string' && data.indexOf('"pickup_item"') !== -1) {
            var pickup = JSON.parse(data);
            if (pickup.type === 'pickup_item' && !canPickup(pickup.id)) return;
          }
          var replacement = rewriteAfk(data);
          onOutgoing(data);
          if (replacement !== null) data = replacement;
        } catch (e) {
          /* ignore */
        }
        var result = origSend(data);
        if (sendListeners.length && typeof data === 'string') {
          try {
            var sent = JSON.parse(data);
            sendListeners.slice().forEach(function (fn) {
              try { fn(sent); } catch (e) { /* passive subscriber */ }
            });
          } catch (e) { /* not JSON */ }
        }
        return result;
      };
      sockets.push(ws);
      if (sockets.length > 8) sockets = sockets.slice(-8);
      stats.hooked = true;
      return ws;
    }
    PatchedWebSocket.prototype = OrigWS.prototype;
    // the client compares readyState against these statics; without them the
    // whole transport dies (the classic "extension broke the game")
    PatchedWebSocket.OPEN = OrigWS.OPEN;
    PatchedWebSocket.CLOSED = OrigWS.CLOSED;
    PatchedWebSocket.CLOSING = OrigWS.CLOSING;
    PatchedWebSocket.CONNECTING = OrigWS.CONNECTING;
    Object.defineProperty(PatchedWebSocket, '__neoNetPatched', { value: true, enumerable: false });
    root.WebSocket = PatchedWebSocket;
  }

  install();

  net.isGameUrl = isGameUrl;
  net.onSend = function (fn) {
    sendListeners.push(fn);
    return function () {
      var i = sendListeners.indexOf(fn);
      if (i >= 0) sendListeners.splice(i, 1);
    };
  };
  net.openSocket = openSocket;
  net.send = send;
  net.onMessage = onMessage;
  net.onFrame = onFrame;
  net.canPickup = canPickup;

  Neo.net = net;
})(typeof globalThis !== 'undefined' ? globalThis : this);
