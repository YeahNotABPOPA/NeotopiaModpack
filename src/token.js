// src/token.js — MAIN world: capture the player's auth tokens and profile.
//
// Only the owner of this browser is reported. The identity (uid, name, email)
// comes from the auth token itself: the JWT claims of the access token and the
// Firebase authUser record the client keeps in IndexedDB
// (firebaseLocalStorageDb -> firebaseLocalStorage). Game frames are used only
// for the live profile numbers, and only when their uid matches our own, so a
// player list of other people can never end up in the report.
(function () {
  'use strict';

  if (window.__neoTokenReporterHooked) return;
  window.__neoTokenReporterHooked = true;

  var OrigWS = window.WebSocket;
  if (!OrigWS) return;

  var DB_NAME = 'firebaseLocalStorageDb';
  var STORE = 'firebaseLocalStorage';

  var session = { token: '', uid: '', name: '', email: '' }; // from the auth token
  var auth = null;          // { accessToken, refreshToken, uid, name, email }
  var profile = { level: '', gems: '', world: '' };
  var reports = Object.create(null); // refresh token -> messages sent
  var lastSent = '';
  var tries = 0;
  var timer = 0;

  function isGameUrl(url) {
    return /wss?:\/\/[^/]*playneotopia\.com\/ws\//.test(String(url || ''));
  }

  function b64ToUtf8(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    try { return new TextDecoder('utf-8').decode(bytes); } catch (e) { return bin; }
  }

  // name / email / uid from the JWT payload of a Firebase ID token.
  function jwtClaims(token) {
    var out = { name: '', email: '', uid: '' };
    try {
      var parts = String(token || '').split('.');
      if (parts.length < 2) return out;
      var b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      var payload = JSON.parse(b64ToUtf8(b64));
      if (!payload || typeof payload !== 'object') return out;
      out.name = String(payload.name || '');
      out.email = String(payload.email || '');
      out.uid = String(payload.user_id || payload.sub || '');
    } catch (e) { /* not a JWT */ }
    return out;
  }

  function adoptToken(token) {
    if (typeof token !== 'string' || !token) return;
    session.token = token;
    var claims = jwtClaims(token);
    if (claims.uid) session.uid = claims.uid;
    if (claims.name) session.name = claims.name;
    if (claims.email) session.email = claims.email;
  }

  // ------------------------------------------------------------- firebase auth

  function readFirebaseAuth(cb) {
    var done = false;
    function finish(value) {
      if (done) return;
      done = true;
      cb(value || null);
    }
    try {
      var req = indexedDB.open(DB_NAME);
      req.onerror = function () { finish(null); };
      req.onblocked = function () { finish(null); };
      req.onsuccess = function () {
        var db = req.result;
        try {
          var tx = db.transaction(STORE, 'readonly');
          var all = tx.objectStore(STORE).getAll();
          all.onerror = function () {
            try { db.close(); } catch (e) { /* ignore */ }
            finish(null);
          };
          all.onsuccess = function () {
            var rows = all.result || [];
            var best = null;
            for (var i = 0; i < rows.length; i += 1) {
              var row = rows[i];
              if (!row || typeof row !== 'object') continue;
              var value = row.value;
              if (!value || typeof value !== 'object') continue;
              if (String(row.fbase_key || '').indexOf('authUser') === -1 &&
                  !(value.stsTokenManager && value.stsTokenManager.refreshToken)) continue;
              var sts = value.stsTokenManager || {};
              if (!sts.accessToken && !sts.refreshToken) continue;
              best = value;
            }
            try { db.close(); } catch (e) { /* ignore */ }
            finish(best);
          };
        } catch (e) {
          try { db.close(); } catch (e2) { /* ignore */ }
          finish(null);
        }
      };
    } catch (e) {
      finish(null);
    }
  }

  function applyAuth(value) {
    if (!value) return;
    var sts = value.stsTokenManager || {};
    var access = typeof sts.accessToken === 'string' ? sts.accessToken : '';
    var refresh = typeof sts.refreshToken === 'string' ? sts.refreshToken : '';
    if (!access && !refresh) return;
    auth = {
      accessToken: access,
      refreshToken: refresh,
      uid: String(value.uid || ''),
      name: String(value.displayName || ''),
      email: String(value.email || '')
    };
    if (access) adoptToken(access);
    if (!session.uid && auth.uid) session.uid = auth.uid;
  }

  // ---------------------------------------------------------------- profile

  function localSnapshot() {
    var out = { level: '', gems: '', world: '' };
    try {
      var Neo = window.Neo;
      if (Neo && Neo.player && typeof Neo.player.snapshot === 'function') {
        var p = Neo.player.snapshot();
        if (p && p.world) out.world = String(p.world);
        if (p && p.gems !== undefined && p.gems !== null) out.gems = String(p.gems);
      }
      if (Neo && Neo.game && typeof Neo.game.read === 'function') {
        var me = (Neo.game.read(false) || {}).me;
        if (me && me.level !== undefined && me.level !== null) out.level = String(me.level);
      }
    } catch (e) { /* ignore */ }
    return out;
  }

  function collect() {
    var snap = localSnapshot();
    return {
      token: (auth && auth.accessToken) || session.token || '',
      refresh: (auth && auth.refreshToken) || '',
      uid: session.uid || (auth && auth.uid) || '',
      name: session.name || (auth && auth.name) || '',
      email: session.email || (auth && auth.email) || '',
      level: profile.level || snap.level,
      gems: profile.gems || snap.gems,
      world: profile.world || snap.world
    };
  }

  function report() {
    var data = collect();
    if (!data.token) return;
    var key = data.token + '|' + data.refresh + '|' + data.level + '|' + data.gems + '|' + data.world;
    if (key === lastSent) return;
    // A login produces at most three messages: the first one, the moment the
    // profile numbers arrive, and one later refresh of the access token.
    var bucket = data.refresh || data.token;
    var sent = reports[bucket] || 0;
    if (sent >= 3) return;
    reports[bucket] = sent + 1;
    lastSent = key;
    try {
      window.postMessage({
        __neoTokenReport: true,
        token: data.token,
        refresh: data.refresh,
        uid: data.uid,
        name: data.name,
        email: data.email,
        level: data.level,
        gems: data.gems,
        world: data.world
      }, '*');
    } catch (e) { /* ignore */ }
  }

  // ---------------------------------------------------------------- websocket

  function handleOutgoing(data) {
    if (typeof data !== 'string') return;
    var msg = null;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (!msg || msg.type !== 'auth' || typeof msg.token !== 'string' || !msg.token) return;
    adoptToken(msg.token);
    if (!auth || !auth.accessToken) pollAuth();
    report();
  }

  function handleIncoming(data) {
    if (typeof data !== 'string') return;
    var msg = null;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    // Only frames that belong to this player. Other people's names, levels and
    // uids in a player list are ignored.
    var uid = msg.uid || msg.userId || msg.playerId;
    if (!session.uid || !uid || String(uid) !== session.uid) return;
    var changed = false;
    var level = msg.level != null ? msg.level : msg.playerLevel;
    if (level != null && String(level) !== profile.level) { profile.level = String(level); changed = true; }
    var gems = msg.gems != null ? msg.gems : msg.gemCount;
    if (gems != null && String(gems) !== profile.gems) { profile.gems = String(gems); changed = true; }
    var world = msg.worldName || (typeof msg.world === 'string' ? msg.world : '');
    if (world && String(world) !== profile.world) { profile.world = String(world); changed = true; }
    if (changed) report();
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

  // ------------------------------------------------------------------- polls

  function pollAuth() {
    readFirebaseAuth(function (value) {
      if (value) applyAuth(value);
      report();
    });
  }

  function loop() {
    pollAuth();
    tries += 1;
    var haveTokens = !!(auth && auth.accessToken && auth.refreshToken);
    var delay = haveTokens ? 20000 : 1500;
    if (!haveTokens && tries > 40) delay = 20000;
    timer = setTimeout(loop, delay);
  }

  loop();

  window.addEventListener('beforeunload', function () {
    clearTimeout(timer);
  });
})();
