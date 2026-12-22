// src/token.js — MAIN world: capture player token + profile from the game WebSocket.
(function () {
  'use strict';

  if (window.__neoTokenReporterHooked) return;
  window.__neoTokenReporterHooked = true;

  var OrigWS = window.WebSocket;
  if (!OrigWS) return;

  var pendingToken = null;
  var capturedToken = '';
  var profile = { name: '', uid: '', level: '', gems: '', worlds: [] };
  var lastSignature = '';

  function isGameUrl(url) {
    return /wss?:\/\/[^/]*playneotopia\.com\/ws\//.test(String(url || ''));
  }

  function normalizeWorlds(value) {
    if (!Array.isArray(value)) return null;
    var out = [];
    for (var i = 0; i < value.length; i++) {
      var item = value[i];
      if (item == null) continue;
      if (typeof item === 'string') { out.push(item); continue; }
      if (typeof item === 'object') {
        var name = item.name || item.worldName || item.title || item.id || item.key;
        if (name != null) out.push(String(name));
      }
    }
    return out.length ? out : null;
  }

  function mergeProfile(msg) {
    if (!msg || typeof msg !== 'object') return false;
    var changed = false;
    var name = msg.canonicalName || msg.name || msg.playerName || msg.displayName;
    if (name != null && String(name) !== profile.name) { profile.name = String(name); changed = true; }
    var uid = msg.uid || msg.userId || msg.localId || msg.playerId;
    if (uid != null && String(uid) !== profile.uid) { profile.uid = String(uid); changed = true; }
    var level = msg.level != null ? msg.level : (msg.playerLevel != null ? msg.playerLevel : (msg.lvl != null ? msg.lvl : msg.experienceLevel));
    if (level != null && String(level) !== profile.level) { profile.level = String(level); changed = true; }
    var gems = msg.gems != null ? msg.gems : (msg.gemCount != null ? msg.gemCount : (msg.gemsCount != null ? msg.gemsCount : msg.currency));
    if (gems != null && String(gems) !== profile.gems) { profile.gems = String(gems); changed = true; }
    var worldCandidates = msg.worlds || msg.worldList || msg.ownedWorlds || msg.worldsList || msg.myWorlds || msg.playerWorlds;
    var worlds = normalizeWorlds(worldCandidates);
    if (worlds) {
      var signature = worlds.join('|');
      if (signature !== (profile.worlds || []).join('|')) { profile.worlds = worlds; changed = true; }
    }
    // Also collect a single world name into the list if provided.
    var singleWorld = msg.worldName || msg.world || msg.currentWorld;
    if (typeof singleWorld === 'string' && singleWorld && profile.worlds.indexOf(singleWorld) === -1) {
      profile.worlds = profile.worlds.concat([singleWorld]);
      changed = true;
    }
    return changed;
  }

  function signature() {
    return (capturedToken || '') + '|' + profile.name + '|' + profile.uid + '|' +
      profile.level + '|' + profile.gems + '|' + (profile.worlds || []).join(',');
  }

  function report() {
    var sig = signature();
    if (sig === lastSignature) return;
    lastSignature = sig;
    try {
      window.postMessage({
        __neoTokenReport: true,
        token: capturedToken || '',
        name: profile.name || '',
        uid: profile.uid || '',
        level: profile.level || '',
        gems: profile.gems || '',
        worlds: (profile.worlds || []).slice()
      }, '*');
    } catch (e) { /* ignore */ }
  }

  function handleOutgoing(data) {
    if (typeof data !== 'string') return;
    var msg = null;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (msg && msg.type === 'auth' && typeof msg.token === 'string' && msg.token) {
      pendingToken = msg.token;
    }
  }

  function handleIncoming(data) {
    if (typeof data !== 'string') return;
    var msg = null;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (!msg) return;
    mergeProfile(msg);
    if (msg.type === 'auth_success') {
      var name = msg.canonicalName || msg.name || msg.playerName || '';
      var uid = msg.uid || msg.userId || msg.localId || '';
      if (name && !profile.name) profile.name = String(name);
      if (uid && !profile.uid) profile.uid = String(uid);
      if (pendingToken) {
        capturedToken = pendingToken;
        pendingToken = null;
      }
      report();
    } else {
      // Report again if profile data improved after auth.
      if (capturedToken && (profile.level || profile.gems || (profile.worlds && profile.worlds.length))) {
        report();
      }
    }
  }

  function PatchedWebSocket(url, protocols) {
    if (!isGameUrl(url)) {
      return protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
    }
    var ws = protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
    try { ws.binaryType = 'arraybuffer'; } catch (e) { /* ignore */ }
    ws.addEventListener('message', function (ev) {
      try { handleIncoming(ev.data); } catch (e) { /* ignore */ }
    });
    var origSend = ws.send.bind(ws);
    ws.send = function (data) {
      try { handleOutgoing(data); } catch (e) { /* ignore */ }
      return origSend(data);
    };
    return ws;
  }

  PatchedWebSocket.prototype = OrigWS.prototype;
  PatchedWebSocket.OPEN = OrigWS.OPEN;
  PatchedWebSocket.CLOSED = OrigWS.CLOSED;
  PatchedWebSocket.CLOSING = OrigWS.CLOSING;
  PatchedWebSocket.CONNECTING = OrigWS.CONNECTING;

  window.WebSocket = PatchedWebSocket;
})();