/**
 * Neo Bird - game controller (MAIN world).
 *
 * Owns the state machine (idle -> ready -> waiting -> playing -> dying -> gameover),
 * the per-frame decision, the statistics and the status feed the popup reads.
 *
 * Timing: this runs on requestAnimationFrame. The game's own rAF callback was
 * registered earlier, so within a frame the game integrates first and we read the
 * post-frame state; a tap we issue therefore applies to the next simulation frame,
 * which is exactly what the predictor assumes.
 *
 * Every tap goes through the game's real click handler (a dispatched MouseEvent and,
 * if React does not pick it up, the component's own onClick). Nothing is faked: the
 * client sends `neophone_game_action` itself and the server replays the run.
 */
(function (root) {
  'use strict';

  if (root.__neoBirdController) return;

  var Tele = root.NeoBirdTelemetry;
  var Phys = root.NeoBirdPhysics;
  var Pred = root.NeoBirdPredictor;
  var C = Phys.CONST;

  // the toolkit owns persistence: this module only mirrors Neo.config.bird

  var cfg = {
    run: false,
    autoStart: true,
    autoRestart: true,
    autoOpen: true,
    collectibles: true,
    debug: false
  };

  var state = {
    running: false,
    phase: 'idle',
    ctx: null,
    ctxCheckedAt: 0,
    raf: 0,
    lastTickAt: 0,
    lastFrameNo: -1,
    frozenSince: 0,
    note: '',
    error: '',
    tapAt: 0,
    startAt: 0,
    restartAt: 0,
    openAt: 0,
    openTries: 0,
    taps: 0,
    sessionId: null,
    sessionStartScore: 0,
    sessionTaps: 0,
    localScore: 0,
    pending: null,
    maxStep: 1,
    stepWindow: [],
    modelErr: 0,
    audits: 0,
    blocked: 0,
    lastPlan: null,
    live: null,
    tailTimer: 0,
    stats: {
      sessions: 0,
      deaths: 0,
      confirmed: 0,
      collected: 0,
      best: 0,
      bestConfirmed: 0,
      scoreSum: 0,
      scoreCount: 0,
      lastScore: 0,
      lastStatus: '',
      lastPersonalBest: 0,
      collisionsFree: 0
    }
  };

  // ---------------------------------------------------------------- config

  function readCfg() {
    var Neo = root.Neo;
    var bird = (Neo && Neo.config.bird) || {};
    var wasRunning = cfg.run;
    cfg.run = !!(Neo && Neo.config.master && bird.on);
    cfg.autoStart = bird.autoStart !== false;
    cfg.autoRestart = bird.autoRestart !== false;
    cfg.autoOpen = bird.autoOpen !== false;
    cfg.collectibles = bird.collectibles !== false;
    // stop by itself once the record the user asked for is on the board (0 = never)
    cfg.targetBest = Math.max(0, Math.min(999, Math.round(Number(bird.targetBest) || 0)));
    cfg.debug = bird.debug === true;
    if (cfg.run && !wasRunning) start();
    else if (!cfg.run && wasRunning) stop();
  }

  // ---------------------------------------------------------------- helpers

  function now() { return (typeof performance !== 'undefined' ? performance.now() : Date.now()); }

  function fail(kind, msg) {
    state.error = kind + ': ' + msg;
  }

  function refreshCtx() {
    var t = now();
    if (state.ctx && state.ctx.host && state.ctx.host.isConnected && t - state.ctxCheckedAt < 400) {
      return state.ctx;
    }
    state.ctxCheckedAt = t;
    try {
      state.ctx = Tele.locate();
    } catch (e) {
      state.ctx = null;
      fail('telemetry', String(e && e.message || e));
    }
    return state.ctx;
  }

  function act(ctx, reason) {
    var t = now();
    if (t - state.tapAt < 70) return false;
    var ok = false;
    try {
      ok = Tele.tap(ctx);
    } catch (e) {
      fail('tap', String(e && e.message || e));
    }
    state.tapAt = t;
    if (ok) state.taps += 1;
    else fail('tap', 'handler did not react (' + reason + ')');
    return ok;
  }

  /**
   * Find and click the Neo Bird launcher when the game screen is not mounted.
   *
   * In the live client the launcher is the NeoPhone home screen: the app tiles are
   * `<button aria-label="Open Neo Bird app">` with **no text content at all** (the
   * icon is drawn with a canvas), and the phone itself has to be opened first via
   * `aria-label="Open NeoPhone"`. Matching textContent - the obvious approach - finds
   * nothing at all, so every label source is checked and the phone is opened first.
   */
  function labelOf(el) {
    return (el.getAttribute ? (el.getAttribute('aria-label') || '') : '') + ' ' +
      (el.getAttribute ? (el.getAttribute('title') || '') : '') + ' ' +
      (el.textContent || '');
  }

  function clickable(el) {
    var node = el;
    for (var d = 0; d < 4 && node && node.parentElement; d += 1) {
      if (node.tagName === 'BUTTON' || node.tagName === 'A' ||
          node.getAttribute('role') === 'button' || node.onclick) break;
      node = node.parentElement;
    }
    if (!node) return null;
    var rect = node.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return null;
    if (rect.bottom < 0 || rect.top > window.innerHeight) return null;
    return node;
  }

  function clickByLabel(re) {
    var nodes = document.querySelectorAll('button, [role="button"], a, [aria-label]');
    for (var i = 0; i < nodes.length; i += 1) {
      if (!re.test(labelOf(nodes[i]))) continue;
      var target = clickable(nodes[i]);
      if (!target) continue;
      try {
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
        return true;
      } catch (e) {
        /* try the next candidate */
      }
    }
    return false;
  }

  function tryOpenGame() {
    var t = now();
    if (!cfg.autoOpen || t - state.openAt < 1800 || state.openTries > 24) return false;
    state.openAt = t;
    state.openTries += 1;
    // the game screen sits inside the NeoPhone app: open the tile, and if the phone
    // is closed, open the phone first and let the next attempt click the tile
    if (clickByLabel(/neo\s*bird|\bflappy\b/i)) {
      state.note = 'opening Neo Bird';
      return true;
    }
    if (clickByLabel(/open\s+neophone/i)) {
      state.note = 'opening NeoPhone';
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- stats

  /** Reached the chosen record? Then the autopilot has nothing left to do. */
  function checkTarget() {
    if (!cfg.targetBest || !state.running) return;
    if (state.stats.best < cfg.targetBest) return;
    var best = state.stats.best;
    stop();
    state.note = 'target reached: best ' + best + ' / ' + cfg.targetBest;
    publish();
  }

  function noteSessionEnd(snap) {
    state.localScore = snap.score;
    state.stats.lastScore = snap.score;
    state.stats.scoreSum += snap.score;
    state.stats.scoreCount += 1;
    if (snap.score > state.stats.best) state.stats.best = snap.score;
    state.stats.collected += snap.collectedCount || 0;
    checkTarget();
    if (snap.endedByLimit) {
      state.stats.deaths += 0;
      state.note = 'run ended by the server time limit';
    } else {
      state.stats.deaths += 1;
      state.note = 'collision at ' + snap.score;
    }
  }

  /** Locate + snapshot, keep the session bookkeeping in sync. Read-only. */
  function readGame() {
    var ctx = refreshCtx();
    if (!ctx) return null;
    var snap = null;
    try {
      snap = Tele.snapshot(ctx);
    } catch (e) {
      fail('snapshot', String(e && e.message || e));
      state.ctx = null;
      return null;
    }
    if (!snap) { state.ctx = null; return null; }
    state.live = snap;
    syncSession(snap);
    if (snap.gameState === 'dying' && state.stats.lastStatus !== 'dying') {
      state.stats.lastStatus = 'dying';
      noteSessionEnd(snap);
    }
    return snap;
  }

  function syncSession(snap) {
    if (snap.sessionId !== state.sessionId) {
      if (snap.gameState === 'playing' && snap.sessionId) {
        state.sessionId = snap.sessionId;
        state.sessionStartScore = snap.score;
        state.sessionTaps = 0;
        state.stats.sessions += 1;
        state.note = 'session ' + String(snap.sessionId).slice(0, 8) + ' started';
      } else if (!snap.sessionId) {
        state.sessionId = null;
      }
    }
    if (snap.resultStatus === 'confirmed' && state.stats.lastStatus !== 'confirmed') {
      state.stats.lastStatus = 'confirmed';
      state.stats.confirmed += 1;
      if (snap.score > state.stats.bestConfirmed) state.stats.bestConfirmed = snap.score;
      if (snap.score !== state.localScore) {
        state.note = 'server confirmed ' + snap.score + ' (client ' + state.localScore + ')';
      } else {
        state.note = 'server confirmed ' + snap.score;
      }
      state.stats.lastPersonalBest = snap.lastKnownBest || 0;
      checkTarget();
    }
    if (snap.resultStatus === 'failed' && state.stats.lastStatus !== 'failed') {
      state.stats.lastStatus = 'failed';
      state.note = 'server did not record the score';
    }
    if (snap.resultStatus === 'idle') state.stats.lastStatus = 'idle';
  }

  // ---------------------------------------------------------------- one frame

  function tick(ts) {
    if (!state.running) return;
    state.raf = requestAnimationFrame(tick);
    state.lastTickAt = now();

    var snap = readGame();
    var ctx = state.ctx;
    if (!snap) {
      state.phase = 'nogame';
      tryOpenGame();
      maybePublish();
      return;
    }

    // ---- simulation step tracking (frame-rate robustness) ------------------
    var advanced = 0;
    if (snap.simulationFrame >= 0) {
      if (state.lastFrameNo >= 0 && snap.gameState === 'playing') {
        advanced = snap.simulationFrame - state.lastFrameNo;
        if (advanced > 0 && advanced < 60) {
          state.stepWindow.push(advanced);
          if (state.stepWindow.length > 180) state.stepWindow.shift();
        }
      }
      if (snap.gameState !== 'playing') state.stepWindow.length = 0;
      state.lastFrameNo = snap.simulationFrame;
    }
    if (state.stepWindow.length) {
      var m = 1;
      for (var i = 0; i < state.stepWindow.length; i += 1) {
        if (state.stepWindow[i] > m) m = state.stepWindow[i];
      }
      state.maxStep = Math.max(1, Math.min(4, m));
    }

    // ---- the game's own model check (predicted vs actual) ------------------
    if (state.pending) {
      var p = state.pending;
      var ran = snap.simulationFrame - p.frame;
      if (ran > 0 && ran < 30) {
        var ry = p.y, rv = p.v, st;
        for (var k = 0; k < ran; k += 1) {
          st = Phys.step(ry, rv, k === 0 && p.tapped);
          ry = st.y; rv = st.v;
          if (ry < C.CEIL) { ry = C.CEIL; rv = 0; }
        }
        var err = Math.abs(ry - snap.birdY);
        if (err > state.modelErr) state.modelErr = err;
      }
      state.pending = null;
    }

    state.phase = snap.gameState;

    // ---- act ---------------------------------------------------------------
    if (snap.gameState === 'playing') {
      if (state.frozenSince && now() - state.frozenSince > 1200) {
        state.note = 'simulation paused (tab hidden?)';
      }
      if (advanced === 0 && state.lastFrameNo >= 0) {
        if (!state.frozenSince) state.frozenSince = now();
      } else {
        state.frozenSince = 0;
      }
      if (snap.remainingMs > 0 && snap.remainingMs < 250) {
        state.note = 'time limit reached';
      } else {
        var pipes = [];
        var colByPipe = {};
        for (var ci = 0; ci < snap.collectibles.length; ci += 1) {
          var col = snap.collectibles[ci];
          if (!col.collected) colByPipe[col.pipeIndex] = true;
        }
        for (var pi = 0; pi < snap.pipes.length; pi += 1) {
          var pp = snap.pipes[pi];
          pipes.push({
            x: pp.x, gapY: pp.gapY, index: pp.index,
            collectible: !!colByPipe[pp.index]
          });
        }
        var options = {
          maxStep: state.maxStep,
          collectibles: cfg.collectibles,
          preview: !!cfg.debug
        };
        var plan;
        try {
          plan = Pred.plan({ birdY: snap.birdY, birdVel: snap.birdVel, pipes: pipes }, options);
        } catch (e) {
          fail('plan', String(e && e.message || e));
          maybePublish();
          return;
        }
        state.lastPlan = plan;
        state.lastY = snap.birdY;
        state.lastV = snap.birdVel;
        if (plan.blocked) state.blocked += 1;
        if (plan.minMargin < 0) state.audits += 1;
        // The model check must replay what actually happened: a tap can be dropped by
        // the 70 ms input gate, and pretending it landed would show a fake error.
        state.pending = { frame: snap.simulationFrame, y: snap.birdY, v: snap.birdVel, tapped: false };
        if (plan.tap && act(ctx, plan.reason)) {
          state.pending.tapped = true;
          state.sessionTaps += 1;
        }
      }
    } else if (snap.gameState === 'ready') {
      state.note = 'ready';
      if (cfg.autoStart && now() - state.startAt > 700) {
        state.startAt = now();
        act(ctx, 'start');
      }
    } else if (snap.gameState === 'waiting') {
      state.note = 'waiting for a server session';
      if (now() - state.startAt > 4000) {
        state.note = 'no session yet - is the game socket connected?';
      }
    } else if (snap.gameState === 'dying') {
      state.note = 'run over at ' + snap.score;
    } else if (snap.gameState === 'gameover') {
      if (cfg.autoRestart && now() - state.restartAt > 800) {
        state.restartAt = now();
        act(ctx, 'restart');
      } else if (!cfg.autoRestart) {
        state.note = 'game over - auto restart is off';
      }
    }

    maybePublish();
  }

  // ---------------------------------------------------------------- status

  var lastPublish = 0;

  function maybePublish() {
    var t = now();
    if (t - lastPublish < 220) return;
    lastPublish = t;
    publish();
  }

  function publish() {
    var rootEl = document.documentElement;
    if (!rootEl) return;
    var out = {
      ok: true,
      at: Date.now(),
      running: state.running,
      phase: state.running ? state.phase : 'idle',
      connected: !!(state.ctx && state.ctx.ref),
      note: state.note,
      error: state.error,
      cfg: cfg,
      stats: state.stats,
      live: state.live ? {
        state: state.live.gameState,
        score: state.live.score,
        pipes: state.live.score,
        collected: state.live.collectedCount || 0,
        y: Math.round(state.live.birdY * 10) / 10,
        v: Math.round(state.live.birdVel * 10) / 10,
        frame: state.live.simulationFrame,
        remainingMs: Math.round(state.live.remainingMs || 0),
        resultStatus: state.live.resultStatus,
        submitted: state.live.submitted
      } : null,
      engine: {
        taps: state.taps,
        maxStep: state.maxStep,
        modelErr: Math.round(state.modelErr * 100) / 100,
        blocked: state.blocked,
        risks: state.audits
      }
    };
    if (state.lastPlan && cfg.debug) {
      var plan = state.lastPlan;
      var traj = [];
      if (plan.traj) {
        for (var i = 0; i < plan.traj.length; i += 5) traj.push(Math.round(plan.traj[i] * 10) / 10);
      }
      out.debug = {
        y: Math.round((state.lastY || 0) * 10) / 10,
        v: Math.round((state.lastV || 0) * 100) / 100,
        hold: Math.round(plan.holdTarget * 10) / 10,
        framesToJump: plan.framesToJump,
        reason: plan.reason,
        margin: Math.round(plan.minMargin * 10) / 10,
        next: plan.nextPipe,
        traj: traj
      };
    } else if (state.lastPlan) {
      out.debug = null;
    }
    try {
      if (root.Neo && root.Neo.patch) root.Neo.patch('bird', out);
    } catch (e) {
      /* a serialisation hiccup must never kill the loop */
    }
  }

  // ---------------------------------------------------------------- lifecycle

  function start() {
    if (state.running) return;
    if (!Tele || !Pred || !Phys) {
      state.error = 'modules missing';
      publish();
      return;
    }
    if (state.tailTimer) {
      clearInterval(state.tailTimer);
      state.tailTimer = 0;
    }
    state.running = true;
    state.phase = 'starting';
    state.note = 'attached';
    state.error = '';
    state.maxStep = 1;
    state.stepWindow.length = 0;
    state.lastFrameNo = -1;
    state.frozenSince = 0;
    state.pending = null;
    state.modelErr = 0;
    state.taps = 0;
    state.sessionId = null;
    state.stats.lastStatus = 'idle';
    state.openTries = 0;
    state.startAt = 0;
    state.restartAt = 0;
    state.lastTickAt = now();
    publish();
    state.raf = requestAnimationFrame(tick);
  }

  function stop() {
    if (!state.running) return;
    state.running = false;
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
    state.phase = 'idle';
    state.note = 'stopped by user';
    state.lastPlan = null;
    state.pending = null;
    publish();
    // Keep watching for a moment: the bird is still falling and the server answer
    // ("score confirmed") arrives after the death, so the popup must not go blind.
    if (state.tailTimer) clearInterval(state.tailTimer);
    var until = now() + 20000;
    state.tailTimer = setInterval(function () {
      readGame();
      publish();
      if (now() > until || (state.live && state.live.resultStatus === 'confirmed')) {
        clearInterval(state.tailTimer);
        state.tailTimer = 0;
        publish();
      }
    }, 500);
  }

  // ---------------------------------------------------------------- boot

  var rootEl = document.documentElement;
  if (root.Neo && root.Neo.onConfig) root.Neo.onConfig(readCfg);
  else readCfg();
  if (!state.running) publish();

  root.__neoBirdController = {
    start: start,
    stop: stop,
    publish: publish,
    state: state,
    config: cfg
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
