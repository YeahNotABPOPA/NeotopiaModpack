/**
 * Opt-in action recording, starting at the next world_joined.
 * Passive, memory-only, bounded; never stores raw packets, chat or credentials.
 */
(function (root) {
  'use strict';
  var Neo = root.Neo;
  if (!Neo || Neo.recorder) return;
  var armed = false, recording = false, trace = null, timer = 0, held = {};
  var MAX_MS = 15 * 60 * 1000, MAX_EVENTS = 12000, MAX_SAMPLES = 9000;
  var outgoing = ['punch', 'block_update', 'consume_item', 'dropped_item',
    'pickup_item', 'player_equipment'];
  var incoming = ['block_update', 'block_updates', 'inventory_update',
    'dropped_item', 'item_picked_up', 'item_removed', 'pickup_item',
    'operation_ack', 'operation_reject', 'action_ack', 'action_reject',
    'block_ack', 'block_update_ack', 'block_reject', 'block_update_reject',
    'drop_ack', 'drop_reject', 'pickup_ack', 'pickup_reject', 'consume_ack', 'consume_reject',
    'position_correction', 'equipment_update', 'player_death', 'player_respawn',
    'hp_update', 'player_hp_update', 'world_left', 'force_disconnect',
    'world_transport_transition'];
  function text(v) { return typeof v === 'string' ? v.slice(0, 100) : undefined; }
  function point(p) {
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
  }
  function item(v) {
    var out = {};
    ['type', 'itemType', 'seedItemId'].forEach(function (k) {
      if (text(v && v[k]) !== undefined) out[k] = text(v[k]);
    });
    ['x', 'y', 'count', 'health', 'maxHealth', 'plantedAt', 'growTime', 'growthStage'].forEach(function (k) {
      if (v && Number.isFinite(v[k])) out[k] = v[k];
    });
    if (v && point(v.pos)) out.pos = point(v.pos);
    if (v && v.meta) out.meta = {
      isOpen: typeof v.meta.isOpen === 'boolean' ? v.meta.isOpen : undefined,
      seedItemId: text(v.meta.seedItemId),
      plantedAt: Number.isFinite(v.meta.plantedAt) ? v.meta.plantedAt : null,
      growTime: Number.isFinite(v.meta.growTime) ? v.meta.growTime : null
    };
    return out;
  }
  function gear(value) {
    var out = {};
    ['shoes', 'pants', 'shirt', 'neck', 'face', 'ear', 'hair', 'hat', 'hand', 'wing'].forEach(function (k) {
      if (text(value && value[k]) !== undefined) out[k] = text(value[k]);
    });
    return out;
  }
  function status() {
    return { armed: armed, recording: recording, world: trace ? trace.world : '',
      samples: trace ? trace.samples.length : 0, events: trace ? trace.events.length : 0,
      durationMs: trace ? (recording ? Date.now() : trace.stoppedAt) - trace.startedAt : 0,
      reason: trace && trace.reason || '', mapReady: !!(trace && trace.map) };
  }
  function publish() { Neo.patch('recorder', status()); }
  function stop(reason) {
    armed = false;
    if (recording) {
      trace.stoppedAt = Date.now();
      trace.reason = reason || 'manual';
    }
    recording = false; held = {};
    if (timer) clearInterval(timer);
    timer = 0;
    publish();
  }
  function event(value) {
    if (!recording) return;
    if (Date.now() - trace.startedAt >= MAX_MS || trace.events.length >= MAX_EVENTS) {
      stop('recording limit'); return;
    }
    trace.events.push(Object.assign({ t: Date.now() - trace.startedAt }, value));
  }
  function sample() {
    if (!recording) return;
    if (Date.now() - trace.startedAt >= MAX_MS || trace.samples.length >= MAX_SAMPLES) {
      stop('15 minute/sample limit'); return;
    }
    var g = Neo.game.read(false) || {}, w = g.world;
    // The socket callback precedes React's world update. Never capture the old map.
    if (!w || w.name !== trace.world) return;
    if (!trace.map && !trace.mapOmitted && Array.isArray(w.blocks) && w.blocks.length) {
      var cells = w.blocks.reduce(function (n, row) { return n + (Array.isArray(row) ? row.length : 0); }, 0);
      if (cells <= 120000) trace.map = w.blocks.map(function (row) {
        return Array.isArray(row) ? row.map(item) : [];
      });
      else trace.mapOmitted = 'Map exceeds 120000 cells';
      trace.initialDrops = Array.isArray(w.droppedItems) ? w.droppedItems.slice(0, 2000).map(item) : [];
    }
    var p = Neo.game.livePlayer && Neo.game.livePlayer() || g.me;
    var st = Neo.player && Neo.player.state;
    var inventory = st && st.inventoryReady ? st.inventory : null;
    var inv = inventory ? Object.keys(inventory).slice(0, 400).map(function (type) {
      return { type: text(type), count: Number.isFinite(inventory[type]) ? inventory[type] : 0 };
    }) : null;
    var invKey = JSON.stringify(inv);
    if (invKey !== trace._inventory) {
      event({ direction: 'state', type: 'inventory', items: inv });
      trace._inventory = invKey;
    }
    if (!recording) return;
    trace.samples.push({ t: Date.now() - trace.startedAt,
      pos: point(p && p.pos), vel: point(p && p.vel),
      grounded: p ? p.isGrounded === true : null,
      hp: p && Number.isFinite(p.hp) ? p.hp : null,
      equipment: gear(p && p.equipment),
      sent: point(Neo.net.position), keys: Object.keys(held),
      farm: Neo.farmCycle ? Neo.farmCycle.status().phase : null });
    publish();
  }
  function begin(msg) {
    armed = false; recording = true; held = {};
    trace = { format: 'neo-actions-v1', version: Neo.version,
      world: text(msg.worldName) || '', profile: text(msg.movementProfile) || 'unknown',
      startedAt: Date.now(), stoppedAt: null, reason: '', map: null, samples: [], events: [] };
    event({ direction: 'in', type: 'world_joined' });
    if (Array.isArray(msg.inventory)) {
      event({ direction: 'in', type: 'inventory', items: msg.inventory.slice(0, 400).map(item) });
    }
    timer = setInterval(sample, 100);
    publish();
  }
  function packet(msg, direction) {
    if (!recording || !msg || typeof msg.type !== 'string') return;
    // Unknown messages can contribute a type only when inventory changes.
    if ((direction === 'out' ? outgoing : incoming).indexOf(msg.type) === -1 &&
        !(direction === 'in' && Array.isArray(msg.inventory))) return;
    var e = { direction: direction, type: text(msg.type) };
    ['x', 'y', 'count', 'hp', 'maxHp'].forEach(function (k) {
      if (Number.isFinite(msg[k])) e[k] = msg[k];
    });
    ['opId', 'itemType', 'reasonCode', 'action', 'blockType', 'oldBlockType', 'seedType'].forEach(function (k) {
      if (text(msg[k]) !== undefined) e[k] = text(msg[k]);
    });
    if (point(msg.pos)) e.pos = point(msg.pos);
    if (msg.block) e.block = item(msg.block);
    if (msg.equipment) e.equipment = gear(msg.equipment);
    if (Array.isArray(msg.inventory)) e.inventory = msg.inventory.slice(0, 400).map(item);
    if (Array.isArray(msg.blocks)) e.blocks = msg.blocks.slice(0, 1000).map(item);
    if (typeof msg.success === 'boolean') e.success = msg.success;
    if (typeof msg.accepted === 'boolean') e.accepted = msg.accepted;
    // Numeric/local drop IDs allow matching pick-up requests without player IDs.
    if (typeof msg.id === 'number' || typeof msg.id === 'string') e.id = String(msg.id).slice(0, 100);
    event(e);
  }
  Neo.net.onMessage(function (msg) {
    if (!msg) return;
    if (msg.type === 'world_joined') {
      if (armed) begin(msg);
      else if (recording) stop('next world entered');
      return;
    }
    packet(msg, 'in');
    if (recording && ['world_left', 'force_disconnect', 'world_transport_transition'].indexOf(msg.type) !== -1) {
      stop(msg.type);
    }
  });
  if (Neo.net.onSend) Neo.net.onSend(function (msg) { packet(msg, 'out'); });
  function key(ev, down) {
    if (!recording) return;
    var el = ev.target;
    if (down && el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) ||
        el.closest && el.closest('#neo-toolkit'))) return;
    if (['KeyA', 'KeyD', 'KeyW', 'KeyS', 'Space', 'ArrowUp', 'ArrowDown',
      'ArrowLeft', 'ArrowRight'].indexOf(ev.code) === -1) return;
    if (down === !!held[ev.code]) return;
    if (down) held[ev.code] = true; else delete held[ev.code];
    event({ direction: 'input', type: down ? 'keydown' : 'keyup', code: ev.code,
      synthetic: ev.isTrusted === false });
  }
  root.addEventListener('keydown', function (ev) { key(ev, true); }, true);
  root.addEventListener('keyup', function (ev) { key(ev, false); }, true);
  root.addEventListener('blur', function () {
    if (recording) event({ direction: 'input', type: 'blur' });
    held = {};
  });
  Neo.recorder = {
    arm: function () { stop('rearmed'); armed = true; publish(); },
    stop: function () { stop('manual'); },
    status: status, sample: sample,
    report: function () {
      var out = trace ? Neo.clone(trace) : null;
      if (out) delete out._inventory;
      return out;
    },
    download: function () {
      if (!trace) return;
      var url = URL.createObjectURL(new Blob([JSON.stringify(Neo.recorder.report())], { type: 'application/json' }));
      var a = document.createElement('a');
      a.href = url; a.download = 'neo-actions-' + trace.startedAt + '.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    }
  };
  publish();
})(typeof globalThis !== 'undefined' ? globalThis : this);
