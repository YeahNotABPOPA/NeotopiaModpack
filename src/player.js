/**
 * Neo Toolkit — player / inventory snapshot (MAIN world, no UI).
 *
 * The dashboard needs the numbers the game already has: name, HP, gems, tile
 * coordinates, world and bag. The React state gives the live position and HP, the
 * socket gives the authoritative inventory and the server's gem balance. This
 * module merges both into one small snapshot the menu can read every refresh.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.player) return;

  var TILE = Neo.TILE || 32;
  var state = {
    name: '',
    gems: 0,
    inventory: {},
    slots: { used: 0, max: 10 },
    hp: null,
    maxHp: null,
    at: 0,
    inventoryReady: false,
    inventoryError: '',
    lastWorld: ''
  };
  var inventoryVersion = -1;
  var pickupOps = [];

  function num(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function applyInventory(list, gems, maxSlots, version) {
    if (Number.isSafeInteger(version) && version < inventoryVersion) return;
    if (Array.isArray(list)) {
      state.inventoryReady = true;
      state.inventoryError = '';
      if (Number.isSafeInteger(version)) inventoryVersion = version;
      state.inventory = {};
      for (var i = 0; i < list.length; i += 1) {
        var item = list[i];
        if (!item || !item.type) continue;
        var type = String(item.type).toUpperCase();
        var count = Number(item.count);
        if (!isFinite(count) || count <= 0) continue;
        state.inventory[type] = (state.inventory[type] || 0) + count;
      }
    }
    if (num(gems)) state.gems = Math.max(0, gems);
    if (num(maxSlots) && maxSlots > 0) state.slots.max = maxSlots;
    var used = 0;
    for (var type in state.inventory) {
      if (!Object.prototype.hasOwnProperty.call(state.inventory, type)) continue;
      if (type === 'FIST' || type === 'WRENCH') continue;
      if (state.inventory[type] > 0) used += 1;
    }
    state.slots.used = used;
    state.at = Date.now();
  }

  Neo.net.onMessage(function (msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'world_joined') {
      inventoryVersion = -1;
      pickupOps = [];
      state.inventoryReady = false;
      state.inventoryError = '';
      state.inventory = {};
      state.slots.used = 0;
    }
    if (msg.inventoryDecodeError) {
      state.inventoryReady = false;
      state.inventoryError = msg.inventoryDecodeError;
      return;
    }
    // Any acknowledgement may carry a full or wire-expanded inventory, not
    // only the small set of message names in the switch below.
    if (Array.isArray(msg.inventory) && !msg.pendingLoot) {
      applyInventory(msg.inventory, msg.gems, msg.maxSlots, msg.inventoryVersion);
    }
    switch (msg.type) {
      case 'world_joined':
        state.name = String(msg.name || msg.displayName || state.name || '');
        state.lastWorld = String(msg.worldName || state.lastWorld || '');
        if (num(msg.gems)) state.gems = msg.gems;
        if (num(msg.hp)) state.hp = msg.hp;
        if (num(msg.maxHp)) state.maxHp = msg.maxHp;
        break;
      case 'inventory_snapshot':
        applyInventory(msg.inventory, msg.gems, msg.maxSlots, msg.inventoryVersion);
        break;
      case 'pickup_ack':
        if (msg.pendingLoot) break;
        if (msg.opId && pickupOps.indexOf(msg.opId) !== -1) break;
        if (msg.opId) {
          pickupOps.push(msg.opId);
          if (pickupOps.length > 200) pickupOps.shift();
        }
        if (Array.isArray(msg.inventory)) {
          applyInventory(msg.inventory, msg.gems, msg.maxSlots, msg.inventoryVersion);
        } else if ((!Number.isSafeInteger(msg.inventoryVersion) || msg.inventoryVersion > inventoryVersion) &&
            typeof msg.itemType === 'string' && num(msg.count) && msg.count > 0) {
          if (msg.itemType !== 'GEMS') {
            var pickedType = msg.itemType.toUpperCase();
            state.inventory[pickedType] = (state.inventory[pickedType] || 0) + msg.count;
          }
          applyInventory(null, msg.gems, msg.maxSlots);
          if (Number.isSafeInteger(msg.inventoryVersion)) inventoryVersion = msg.inventoryVersion;
        }
        break;
      case 'drop_ack':
      case 'block_ack':
      case 'block_update_ack':
      case 'inventory_update':
        applyInventory(msg.inventory, msg.gems, msg.maxSlots, msg.inventoryVersion);
        break;
      case 'equipment_update':
        if (Array.isArray(msg.inventory)) applyInventory(msg.inventory, msg.gems, msg.maxSlots, msg.inventoryVersion);
        break;
      case 'player_health':
      case 'health_update':
        if (num(msg.hp)) state.hp = msg.hp;
        if (num(msg.maxHp)) state.maxHp = msg.maxHp;
        break;
      case 'player_damage':
        if (num(msg.hp)) state.hp = msg.hp;
        break;
      case 'auth_success':
        state.name = String(msg.canonicalName || msg.name || state.name || '');
        break;
      default:
        // some builds put gems straight on other ack messages
        if (num(msg.gems)) state.gems = Math.max(0, msg.gems);
        break;
    }
  });

  function pos() {
    var g = Neo.game.read(false);
    var me = g && g.me;
    if (me && me.pos) return { x: me.pos.x, y: me.pos.y, me: me };
    var p = Neo.net.position;
    return p ? { x: p.x, y: p.y, me: me || null } : null;
  }

  function hp() {
    var p = pos();
    var me = p && p.me;
    var value = me && num(me.hp) ? me.hp : state.hp;
    var max = me && num(me.maxHp) ? me.maxHp : state.maxHp;
    return { hp: num(value) ? value : null, maxHp: num(max) && max > 0 ? max : null };
  }

  function snapshot() {
    var g = Neo.game.read(false);
    var p = pos();
    var h = hp();
    var world = (g && g.world && g.world.name) || state.lastWorld || '';
    var tx = p ? Math.floor((p.x + 11) / TILE) : null;
    var ty = p ? Math.floor((p.y + 13) / TILE) : null;
    var itemGems = state.inventory.GEMS || 0;
    return {
      name: state.name || (p && p.me && (p.me.name || p.me.displayName)) || 'player',
      world: world,
      gems: Math.max(state.gems || 0, itemGems),
      serverGems: state.gems || 0,
      itemGems: itemGems,
      hp: h.hp,
      maxHp: h.maxHp,
      x: p ? p.x : null,
      y: p ? p.y : null,
      tileX: tx,
      tileY: ty,
      slots: state.slots,
      inventory: state.inventory,
      inventoryReady: state.inventoryReady,
      inventoryError: state.inventoryError,
      fishingGems: (Neo.status.modules.fishing && Neo.status.modules.fishing.stats &&
        Neo.status.modules.fishing.stats.gems) || 0,
      at: Date.now()
    };
  }

  function has(type) {
    return (state.inventory[String(type || '').toUpperCase()] || 0) > 0;
  }

  function count(type) {
    return state.inventory[String(type || '').toUpperCase()] || 0;
  }

  Neo.player = {
    state: state,
    snapshot: snapshot,
    pos: pos,
    hp: hp,
    applyInventory: applyInventory,
    count: count,
    has: has
  };

  setInterval(function () {
    Neo.patch('player', snapshot());
  }, 1100);
  Neo.patch('player', snapshot());
})(typeof globalThis !== 'undefined' ? globalThis : this);
