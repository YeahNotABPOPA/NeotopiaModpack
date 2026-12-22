/**
 * Neo Toolkit — shared foundation (MAIN world, must be the first script).
 *
 * Everything the merged modules need to agree on lives here:
 *
 *   Neo.config    one config object for the whole extension (fishing, bird,
 *                 scanner, finder, visual, movement), mirrored from the
 *                 `data-neo-config` attribute the isolated-world bridge owns
 *   Neo.status    one status object the bridge mirrors to the popup
 *   Neo.camera    the game's own camera, captured from the canvas transform
 *   Neo.util      tile helpers used by every module
 *
 * Modules never talk to chrome.* and never patch WebSocket themselves (net.js does
 * that once). They read the config, patch their slice of the status and are done.
 */
(function (root) {
  'use strict';

  if (root.Neo && root.Neo.version) return;

  var TILE = 32;
  var WORLD_W = 100;
  var WORLD_H = 60;
  var CONFIG_ATTR = 'data-neo-config';
  var STATUS_ATTR = 'data-neo-status';

  // ------------------------------------------------------------------ config

  var DEFAULTS = {
    master: true,
    fishing: {
      on: false,
      walk: true,
      dropWhenFull: true,
      bait: null,
      rangeTiles: 4.5,
      standOffTiles: 1.6,
      walkSearchTiles: 400,
      idleBetweenCastsMs: 1200
    },
    bird: {
      on: false,
      autoStart: true,
      autoRestart: true,
      autoOpen: true,
      collectibles: true,
      targetBest: 0,
      debug: false
    },
    scanner: {
      on: true,
      drops: true,
      butterflies: true,
      entities: true,
      players: true,
      aggregate: true,
      rareOnly: false,
      species: [true, true, true, true, true, true, true]
    },
    finder: {
      on: false,
      length: 2,
      cursor: 0,
      random: false,
      digits: true,
      letters: true,
      delayMs: 2500,
      holdOnFind: true,
      autoStopFailures: 4,
      background: true
    },
    visual: {
      on: true,
      blocks: true,
      tracers: true,
      labels: true,
      drops: true,
      butterflies: true,
      entities: true,
      players: true,
      locks: true,
      water: false,
      hazards: true,
      keys: true,
      chests: true,
      fullbright: false,
      picked: '',
      range: 40,
      opacity: 0.85,
      pickMode: false,
      // ESP layers: a box/outline per category, and an independent tracer per category
      espPlayers: true,
      espEntities: true,
      espDrops: true,
      espKeys: true,
      espChests: true,
      tracerPlayers: true,
      tracerEntities: true,
      tracerDrops: true,
      tracerKeys: true,
      tracerChests: true,
      hitboxes: true,
      showNames: true,
      showItemIds: false,
      mouseCoords: true
    },
    misc: {
      unlimitedZoom: false,
      zoomFactor: 2,
      // permission for the background shim; it engages only while a bot module is
      // actually running (or forceBackground is on), so a minimised idle tab is
      // left alone and cannot be kept busy by the extension
      keepFocused: false,
      fakeVisibility: true,
      forceBackground: false
    },
    move: {
      swimEscape: true,
      autoParkour: false,
      parkourX: -1,
      parkourY: -1,
      parkourPicking: false,
      // One-way platform collision is a game rule, not a navigation option.
      debug: false
    },
    farm: {
      on: false,
      mode: 'recycle',
      layoutVersion: 0,
      captureRadius: 40,
      planWorld: '',
      lootSettleMs: 1500,
      seedType: '',
      grownType: '',
      growMs: 33000,
      plan: { break: [], plant: [], drop: [], protect: [] },
      collectTypes: [],
      dropThreshold: 200,
      keepSeeds: 40,
      dropWhenFull: true,
      pickup: true,
      maxHits: 4,
      hitDelayMs: 220,
      autoResume: true
    },
    cleaner: {
      on: false,
      preserve: 'BEDROCK|(^|_)LOCK|PORTAL|DOOR|SIGN|CHEST|SPAWN|GATE|ENTRANCE|NPC|MONSTER|PLAYER',
      lavaFirst: true,
      topDown: true,
      dropWhenFull: true,
      pickup: false,
      hitBudgetMs: 2500,
      maxHits: 40,
      hitDelayMs: 220,
      keep: 'FISHING_ROD|BAIT|WRENCH|FIST|PHONE',
      blocksPerTick: 1,
      sweepStyle: 0
    }
  };

  var listeners = [];
  var config = clone(DEFAULTS);
  var lastRaw = null;

  function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.map(function (v) {
        return clone(v);
      });
    }
    var out = {};
    for (var k in value) {
      if (Object.prototype.hasOwnProperty.call(value, k)) out[k] = clone(value[k]);
    }
    return out;
  }

  /** Deep merge that keeps arrays whole (species flags must not be merged by index). */
  function merge(base, patch) {
    if (!patch || typeof patch !== 'object') return base;
    for (var k in patch) {
      if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      var value = patch[k];
      if (value === undefined) continue;
      if (Array.isArray(value)) {
        base[k] = value.slice();
      } else if (value && typeof value === 'object' && base[k] && typeof base[k] === 'object') {
        merge(base[k], value);
      } else {
        base[k] = value;
      }
    }
    return base;
  }

  function normalize(cfg) {
    if (cfg.move && typeof cfg.move === 'object') delete cfg.move.platformPass;
    Object.keys(DEFAULTS).forEach(function (key) {
      if (DEFAULTS[key] && typeof DEFAULTS[key] === 'object' &&
          (!cfg[key] || typeof cfg[key] !== 'object' || Array.isArray(cfg[key]))) {
        cfg[key] = clone(DEFAULTS[key]);
      }
    });
    if (!Array.isArray(cfg.scanner.species) || cfg.scanner.species.length !== 7) {
      cfg.scanner.species = DEFAULTS.scanner.species.slice();
    }
    if (cfg.finder && [2, 3, 4, 5].indexOf(cfg.finder.length) < 0) cfg.finder.length = 2;
    if (cfg.finder) cfg.finder.cursor = Math.max(0, cfg.finder.cursor | 0);
    if (cfg.finder && !cfg.finder.digits && !cfg.finder.letters) cfg.finder.letters = true;
    if (cfg.misc && (!(cfg.misc.zoomFactor >= 1) || cfg.misc.zoomFactor > 3)) cfg.misc.zoomFactor = 2;
    if (cfg.bird && !(cfg.bird.targetBest >= 0)) cfg.bird.targetBest = 0;
    if (cfg.bird && cfg.bird.targetBest > 999) cfg.bird.targetBest = 999;
    // Remove obsolete experimental jump settings from saved configurations.
    delete cfg.jumpLab;
    if (cfg.farm) {
      if (cfg.farm.mode !== 'simple' && cfg.farm.mode !== 'recycle') cfg.farm.mode = 'recycle';
      delete cfg.farm.recycleBatch; // Processing now fills one complete row.
      cfg.farm.lootSettleMs = Math.max(800, Math.min(10000, Number(cfg.farm.lootSettleMs) || 1500));
      cfg.farm.captureRadius = Math.max(4, Math.min(400, Number(cfg.farm.captureRadius) || 40));
      if (!cfg.farm.plan || typeof cfg.farm.plan !== 'object') cfg.farm.plan = clone(DEFAULTS.farm.plan);
      ['break', 'plant', 'drop', 'protect'].forEach(function (key) {
        if (!Array.isArray(cfg.farm.plan[key])) cfg.farm.plan[key] = [];
      });
      if (!Array.isArray(cfg.farm.collectTypes)) cfg.farm.collectTypes = [];
      if (!(cfg.farm.growMs >= 0)) cfg.farm.growMs = 33000;
      if (!(cfg.farm.maxHits >= 1) || cfg.farm.maxHits > 12) cfg.farm.maxHits = 4;
    }
    if (cfg.cleaner && (!(cfg.cleaner.maxHits >= 1) || cfg.cleaner.maxHits > 60)) cfg.cleaner.maxHits = 40;
    return cfg;
  }

  function notify(patch) {
    for (var i = 0; i < listeners.length; i += 1) {
      try {
        listeners[i](config, patch || null);
      } catch (e) {
        /* one broken module must not break the bus */
      }
    }
  }

  function readAttr() {
    var el = document.documentElement;
    var raw = el ? el.getAttribute(CONFIG_ATTR) : null;
    if (!raw || raw === lastRaw) return;
    lastRaw = raw;
    var patch = null;
    try {
      patch = JSON.parse(raw);
    } catch (e) {
      return;
    }
    if (!patch || typeof patch !== 'object') return;
    merge(config, patch);
    normalize(config);
    notify(patch);
  }

  /** Merge locally and let the bridge persist + mirror it to the attribute. */
  function save(patch) {
    merge(config, patch);
    normalize(config);
    notify(patch);
    try {
      document.dispatchEvent(new CustomEvent('neo-cfg-save', { detail: JSON.stringify(patch) }));
    } catch (e) {
      /* ignore */
    }
  }

  function get(path, fallback) {
    var parts = String(path).split('.');
    var cur = config;
    for (var i = 0; i < parts.length; i += 1) {
      if (!cur || typeof cur !== 'object') return fallback;
      cur = cur[parts[i]];
    }
    return cur === undefined ? fallback : cur;
  }

  function onConfig(fn) {
    listeners.push(fn);
    try {
      fn(config, null);
    } catch (e) {
      /* ignore */
    }
    return function () {
      var i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  // ------------------------------------------------------------------ status

  var status = { at: 0, modules: {}, config: null };
  var statusTimer = 0;
  var lastPublished = 0;

  function patchStatus(name, value) {
    status.modules[name] = value;
    status.at = Date.now();
    if (statusTimer) return;
    statusTimer = setTimeout(function () {
      statusTimer = 0;
      publishStatus(false);
    }, 60);
  }

  function publishStatus(force) {
    var now = Date.now();
    if (!force && now - lastPublished < 350) return;
    lastPublished = now;
    var el = document.documentElement;
    if (!el) return;
    status.config = config;
    try {
      el.setAttribute(STATUS_ATTR, JSON.stringify(status));
    } catch (e) {
      /* a serialisation hiccup must never kill a module */
    }
  }

  // ------------------------------------------------------------------ camera

  /**
   * The client draws the world with `ctx.scale(zoom)` followed by
   * `ctx.translate(-camX + shake, -camY + shake)`, so the pair is the camera and
   * gives a pixel-exact overlay (it follows the smoothing and the clamp at the
   * world edges, which a player-centred guess cannot). Captured from the
   * prototype, before the game inlines any of it.
   */
  var cam = { zoom: 1, tx: 0, ty: 0, ratio: 1, at: 0, ok: false };
  var pendingScale = null;

  /**
   * Only the world canvas is a camera. The NeoPhone mini games draw on their own
   * canvas with their own scale/translate pair; recording those would throw the
   * overlay off the world.
   */
  function isWorldCanvas(el) {
    if (!el || el.__neoHud) return false;
    var g = Neo.game;
    if (g && g.canvasEl) return el === g.canvasEl;
    return true;
  }

  /** The world canvas, and only it, once game.js has identified it. */
  function worldCanvas(el) {
    var g = Neo.game;
    return !!(el && g && g.canvasEl && el === g.canvasEl);
  }

  /**
   * CSS px per device px, so the overlay can undo a backing-store change. The client
   * draws with `scale(dpr)` then `scale(zoom)`, so its zoom is already in CSS px: with
   * an untouched canvas the factor is exactly 1, and only unlimited zoom (which makes
   * the canvas k times wider than its box) scales it down.
   */
  function canvasRatio(el) {
    if (!el || !el.width || !el.getBoundingClientRect) return 1;
    var rect = el.getBoundingClientRect();
    if (!rect || !rect.width) return 1;
    var dpr = root.devicePixelRatio || 1;
    var ratio = (dpr * rect.width) / el.width;
    return ratio > 0.05 && ratio < 20 ? ratio : 1;
  }

  // ------------------------------------------------------- unlimited zoom

  /**
   * The renderer lays out the world for `canvas.width / dpr` CSS px of screen, so a
   * larger backing store with the same CSS box makes the client draw that much more
   * world and lets the browser scale it back down: a real zoom-out, without touching
   * the game's camera. Re-applied on every frame reset, because the client resets the
   * canvas size on its own resize.
   */
  var zState = { factor: 1, at: 0 };

  function zoomFactor() {
    var m = config.misc || {};
    if (!config.master || !m.unlimitedZoom) return 1;
    var k = Number(m.zoomFactor) || 2;
    return Math.max(1, Math.min(3, k));
  }

  function applyZoom(el) {
    var canvas = el || (Neo.game && Neo.game.canvasEl);
    if (!canvas || !canvas.getBoundingClientRect) return;
    var rect = canvas.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    var k = zoomFactor();
    var dpr = root.devicePixelRatio || 1;
    var w = Math.max(1, Math.round(rect.width * dpr * k));
    var h = Math.max(1, Math.round(rect.height * dpr * k));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    zState.factor = k;
    zState.at = Date.now();
  }

  // ------------------------------------------------------------ fullbright

  /**
   * The dungeon light is a separate canvas painted with a dark colour and punched
   * through with holes, then composited over the world. Mark such a canvas when it is
   * painted and skip that one composite: the dungeon keeps its art, minus the dark.
   */
  function darkFill(style) {
    if (typeof style !== 'string') return false;
    var m = /^rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/i.exec(style);
    if (m) return (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 < 96;
    var hex = /^#([0-9a-f]{6})$/i.exec(style);
    if (hex) {
      var v = parseInt(hex[1], 16);
      return (((v >> 16) & 255) + ((v >> 8) & 255) + (v & 255)) / 3 < 96;
    }
    return false;
  }

  function fullbright() {
    return !!(config.master && config.visual && config.visual.fullbright);
  }

  function patchCanvas() {
    var proto = root.CanvasRenderingContext2D && root.CanvasRenderingContext2D.prototype;
    if (!proto || proto.__neoPatched) return;
    var origScale = proto.scale;
    var origTranslate = proto.translate;
    var origFillRect = proto.fillRect;
    var origDrawImage = proto.drawImage;
    var origReset = proto.resetTransform;
    proto.scale = function (sx, sy) {
      var result = origScale.apply(this, arguments);
      if (isWorldCanvas(this.canvas)) {
        pendingScale = { zoom: Math.abs(sy || sx) || 1, ctx: this };
      }
      return result;
    };
    proto.translate = function (tx, ty) {
      if (isWorldCanvas(this.canvas) && pendingScale && pendingScale.ctx === this &&
          (Math.abs(tx) > 8 || Math.abs(ty) > 8)) {
        cam.tx = tx;
        cam.ty = ty;
        cam.zoom = pendingScale.zoom;
        cam.ratio = canvasRatio(this.canvas);
        cam.at = Date.now();
        cam.ok = true;
        pendingScale = null;
      }
      return origTranslate.apply(this, arguments);
    };
    proto.fillRect = function (x, y, w, h) {
      var el = this.canvas;
      // a full-canvas dark fill on an off-screen canvas is the shape of a light mask
      if (el && !worldCanvas(el) && w >= 64 && h >= 64 && Math.abs(x) <= 1 && Math.abs(y) <= 1 && darkFill(this.fillStyle)) {
        el.__neoDark = true;
      }
      return origFillRect.apply(this, arguments);
    };
    proto.drawImage = function (img) {
      if (fullbright() && img && img.__neoDark && worldCanvas(this.canvas)) return;
      return origDrawImage.apply(this, arguments);
    };
    proto.resetTransform = function () {
      // only touch the backing store while zoom-out is wanted, and once more when it
      // is switched off so the canvas goes back to the client's own size
      if (worldCanvas(this.canvas) && (zState.factor > 1 || zoomFactor() > 1)) applyZoom(this.canvas);
      return origReset.apply(this, arguments);
    };
    Object.defineProperty(proto, '__neoPatched', { value: true, enumerable: false });
  }

  patchCanvas();

  // ------------------------------------------------------------------ helpers

  function now() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  /** World px -> viewport px, or null while the camera is unknown/too stale. */
  function project(worldX, worldY, rect, staleMs) {
    if (!rect) return null;
    if (cam.ok && Date.now() - cam.at < (staleMs || 400)) {
      var css = cam.zoom * (cam.ratio || 1);
      return {
        x: rect.left + (worldX + cam.tx) * css,
        y: rect.top + (worldY + cam.ty) * css,
        zoom: css,
        exact: true
      };
    }
    // fallback: the client keeps the player near the centre of the view
    return null;
  }

  function tileName(name) {
    if (typeof NEO_ITEM_NAMES !== 'undefined' && NEO_ITEM_NAMES[name]) return NEO_ITEM_NAMES[name];
    return String(name || '').replace(/_/g, ' ').toLowerCase().replace(/^\w/, function (c) {
      return c.toUpperCase();
    });
  }

  var Neo = {
    version: '1.4.1',
    TILE: TILE,
    WORLD_W: WORLD_W,
    WORLD_H: WORLD_H,
    CONFIG_ATTR: CONFIG_ATTR,
    STATUS_ATTR: STATUS_ATTR,
    DEFAULTS: DEFAULTS,
    config: config,
    save: save,
    get: get,
    onConfig: onConfig,
    status: status,
    patch: patchStatus,
    publish: publishStatus,
    camera: cam,
    project: project,
    patchCanvas: patchCanvas,
    zoom: {
      factor: zoomFactor,
      apply: applyZoom,
      state: zState
    },
    fullbright: fullbright,
    tileName: tileName,
    clone: clone,
    merge: merge,
    now: now,
    clamp: clamp
  };

  root.Neo = Neo;

  var boot = function () {
    patchCanvas();
    readAttr();
    if (!lastRaw) publishStatus(true);
  };

  if (typeof MutationObserver === 'function' && document.documentElement) {
    try {
      new MutationObserver(readAttr).observe(document.documentElement, {
        attributes: true,
        attributeFilter: [CONFIG_ATTR]
      });
    } catch (e) {
      setInterval(readAttr, 500);
    }
  }
  setInterval(readAttr, 700);

  // Alt+B toggles the in-page menu
  root.addEventListener('keydown', function (ev) {
    if (ev.repeat) return;
    if (!ev.altKey || ev.ctrlKey || ev.metaKey) return;
    if (ev.code !== 'KeyB' && String(ev.key || '').toLowerCase() !== 'b') return;
    ev.preventDefault();
    try {
      document.dispatchEvent(new CustomEvent('neo-hub-toggle'));
    } catch (e) {
      /* ignore */
    }
  });

  boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);
