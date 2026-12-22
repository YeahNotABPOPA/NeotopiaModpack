/**
 * Passive movement diagnostics. Never changes physics, keys or network frames.
 * Bounded position-only recordings: no tokens, chat or raw socket payloads.
 */
(function (root) {
  'use strict';
  var Neo = root.Neo;
  if (!Neo || Neo.movement) return;
  var recording = false;
  var samples = [];
  var corrections = [];
  var traceCorrections = [];
  var traceCount = 0;
  var traceProfile = 'unknown';
  var events = [];
  var eventCount = 0;
  var profile = 'unknown';
  var startedAt = 0;
  var timer = 0;
  var total = 0;

  function point(p) {
    return p && Number.isFinite(p.x) && Number.isFinite(p.y)
      ? { x: p.x, y: p.y } : null;
  }

  function sample() {
    if (!recording) return;
    // Hard limit: at most two minutes and 2400 samples.
    if (Date.now() - startedAt >= 120000 || samples.length >= 2400) {
      stop();
      return;
    }
    var g = Neo.game.read(false);
    var me = g && g.me;
    samples.push({
      t: Date.now() - startedAt,
      pos: point(me && me.pos),
      vel: point(me && me.vel),
      grounded: me ? me.isGrounded === true : null,
      hp: me && Number.isFinite(me.hp) ? me.hp : null,
      maxHp: me && Number.isFinite(me.maxHp) ? me.maxHp : null,
      ghost: me ? me.isGhost === true : null,
      sent: point(Neo.net.position),
      wire: Neo.net.positionMeta ? Neo.clone(Neo.net.positionMeta) : null,
      sentAgeMs: Neo.net.positionAt ? Date.now() - Neo.net.positionAt : null
    });
  }

  function status() {
    return {
      recording: recording, profile: profile, corrections: total,
      samples: samples.length, events: eventCount,
      last: corrections.length ? corrections[corrections.length - 1] : null
    };
  }

  function stop() {
    recording = false;
    if (timer) clearInterval(timer);
    timer = 0;
    Neo.patch('movement', status());
  }

  function start() {
    stop();
    samples = [];
    corrections = [];
    traceCorrections = [];
    traceCount = 0;
    traceProfile = profile;
    events = [];
    eventCount = 0;
    total = 0;
    startedAt = Date.now();
    recording = true;
    timer = setInterval(sample, 50);
    sample();
    Neo.patch('movement', status());
  }

  Neo.net.onMessage(function (msg) {
    if (msg.type === 'world_joined') {
      if (recording) stop(); // do not mix trials from different worlds
      profile = String(msg.movementProfile || 'legacy');
    } else if ([
      'hp_update', 'player_hp_update', 'player_respawn', 'player_death',
      'ghost_update', 'equipment_update', 'checkpoint_set'
    ].indexOf(msg.type) !== -1) {
      recordEvent(msg);
      return;
    } else if (msg.type !== 'position_correction') {
      return;
    }
    if (msg.type === 'position_correction' && point(msg.pos)) {
      total += 1;
      var g = Neo.game.read(false);
      var predicted = point(g && g.me && g.me.pos);
      var target = point(msg.pos);
      var correction = {
        t: startedAt ? Date.now() - startedAt : null,
        pos: target, predicted: predicted,
        distance: predicted ? Math.hypot(target.x - predicted.x, target.y - predicted.y) : null
      };
      corrections.push(correction);
      if (recording) {
        traceCount += 1;
        if (traceCorrections.length < 200) traceCorrections.push(correction);
      }
      if (corrections.length > 200) corrections.shift();
    }
    Neo.patch('movement', status());
  });

  function recordEvent(msg) {
    if (!recording) return;
    var g = Neo.game.read(false);
    var me = g && g.me;
    // Other players' death/teleport events are not evidence about this trial.
    if (msg.uid && (!me || msg.uid !== me.uid)) return;
    if (msg.worldName && g && g.world && g.world.name && msg.worldName !== g.world.name) return;
    eventCount += 1;
    if (events.length >= 500) return;
    var event = {
      t: Date.now() - startedAt, type: msg.type,
      predicted: point(me && me.pos),
      hpBefore: me && Number.isFinite(me.hp) ? me.hp : null
    };
    ['hp', 'maxHp', 'holdMs', 'x', 'y'].forEach(function (key) {
      if (Number.isFinite(msg[key])) event[key] = msg[key];
    });
    if (typeof msg.death === 'boolean') event.death = msg.death;
    if (typeof msg.isGhost === 'boolean') event.isGhost = msg.isGhost;
    ['reason', 'reasonCode'].forEach(function (key) {
      if (typeof msg[key] === 'string') event[key] = msg[key].slice(0, 80);
    });
    ['pos', 'from', 'respawnPos'].forEach(function (key) {
      if (point(msg[key])) event[key] = point(msg[key]);
    });
    // Snapshot only item IDs, not arbitrary metadata from the socket.
    var equipment = msg.type === 'equipment_update' ? msg.equipment : me && me.equipment;
    if (equipment && typeof equipment === 'object') {
      event.equipment = {};
      ['shoes', 'pants', 'shirt', 'neck', 'face', 'ear', 'hair', 'hat', 'hand', 'wing'].forEach(function (slot) {
        if (typeof equipment[slot] === 'string') event.equipment[slot] = equipment[slot].slice(0, 100);
      });
    }
    events.push(event);
    Neo.patch('movement', status());
  }

  Neo.movement = {
    start: start, stop: stop, status: status,
    report: function () {
      return Neo.clone({
        version: Neo.version, profile: traceProfile, startedAt: startedAt,
        recording: recording, correctionsTotal: traceCount,
        corrections: traceCorrections, samples: samples,
        eventsTotal: eventCount, events: events
      });
    }
  };
  Neo.patch('movement', status());
})(typeof globalThis !== 'undefined' ? globalThis : this);
