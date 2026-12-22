/**
 * Neo Bird - telemetry.
 *
 * The client registers "read-only telemetry" for the mini games with
 * `we("flappy", () => ({...}))`, imported from chunk-DmEZrA2b.js. That module is:
 *
 *     function u(n, e) {
 *       const r = t.useRef(e);
 *       r.current = e;
 *       t.useEffect(() => {}, [!1, n]);
 *     }
 *
 * i.e. the getter is stored in a ref and *never used* - there is no registry, no
 * window hook, nothing to read from the outside. It is dead code. So does it expose
 * state? No. (It also explains why the getter below only mentions birdY / the next
 * pipe: it was written for a NeoPhone overlay that was never wired up.)
 *
 * The state that the game actually simulates lives in one React ref inside
 * `FlappyBirdGame` (`m.current`): birdY, birdVel, every pipe, every collectible,
 * simulationFrame, the session and the deadline. It is reachable read-only through
 * the React fiber of the game's host element, which is what this module does.
 * Nothing is written back and no game function is replaced.
 */
(function (root) {
  'use strict';

  var HOST_SELECTOR = '[data-neoclash-host-game="flappy"]';
  var FIBER_KEYS = ['__reactFiber$', '__reactInternalInstance$'];
  var MAX_HOOKS = 64;
  var MAX_DEPTH = 40;

  function fiberOf(el) {
    if (!el) return null;
    for (var i = 0; i < FIBER_KEYS.length; i += 1) {
      var names = Object.getOwnPropertyNames(el);
      for (var j = 0; j < names.length; j += 1) {
        if (names[j].indexOf(FIBER_KEYS[i]) === 0) return el[names[j]];
      }
    }
    return null;
  }

  function looksLikeGameState(ref) {
    return ref && typeof ref === 'object' && 'birdY' in ref && 'pipes' in ref &&
      'gameState' in ref && 'simulationFrame' in ref;
  }

  /** Walk the hook list of a fiber and every ancestor looking for the game ref. */
  function findRef(fiber) {
    var depth = 0, f = fiber, hook, i;
    while (f && depth < MAX_DEPTH) {
      hook = f.memoizedState;
      i = 0;
      while (hook && i < MAX_HOOKS) {
        if (hook.memoizedState && looksLikeGameState(hook.memoizedState.current)) {
          return hook.memoizedState;
        }
        hook = hook.next;
        i += 1;
      }
      f = f.return;
      depth += 1;
    }
    return null;
  }

  function host() {
    return document.querySelector(HOST_SELECTOR);
  }

  /**
   * @returns {null|{ref, host, onClick, snapshot()}}
   */
  function locate() {
    var el = host();
    if (!el) return null;
    var fiber = fiberOf(el);
    if (!fiber) return null;
    var ref = findRef(fiber);
    if (!ref) return null;
    // the game's own tap handler: div.onClick -> me -> he(). Used as a fallback
    // when a synthesised click does not reach React's delegated listener.
    var onClick = null, f2 = fiber, d = 0;
    while (f2 && d < MAX_DEPTH && !onClick) {
      if (f2.memoizedProps && typeof f2.memoizedProps.onClick === 'function' &&
          f2.stateNode === el) {
        onClick = f2.memoizedProps.onClick;
      }
      f2 = f2.return;
      d += 1;
    }
    return { ref: ref, host: el, onClick: onClick };
  }

  /** Plain snapshot of the live game state (read-only). */
  function snapshot(ctx) {
    var r = ctx.ref.current;
    if (!r) return null;
    var pipes = [], i, p;
    for (i = 0; i < r.pipes.length; i += 1) {
      p = r.pipes[i];
      pipes.push({ x: p.x, gapY: p.gapY, index: p.index, scored: !!p.scored });
    }
    var cols = [];
    for (i = 0; i < r.collectibles.length; i += 1) {
      var c = r.collectibles[i];
      cols.push({ x: c.x, y: c.y, emoji: c.emoji, pipeIndex: c.pipeIndex, collected: !!c.collected });
    }
    var now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    return {
      gameState: r.gameState,
      birdY: r.birdY,
      birdVel: r.birdVel,
      score: r.score,
      sessionId: r.sessionId,
      simulationFrame: r.simulationFrame,
      pipes: pipes,
      collectibles: cols,
      collectedCount: r.collectedIndices ? r.collectedIndices.length : 0,
      collectedIndices: r.collectedIndices ? r.collectedIndices.slice() : [],
      submitted: !!r.submitted,
      resultStatus: r.resultStatus,
      endedByLimit: !!r.endedByLimit,
      maxRunMs: r.maxRunMs,
      remainingMs: r.runDeadlineAt > 0 ? Math.max(0, r.runDeadlineAt - now) : 0,
      lastKnownBest: r.lastKnownBest,
      canvasW: r.canvasW,
      canvasH: r.canvasH,
      actionSeq: r.actionSeq
    };
  }

  /** Send one real click/tap through React's delegated listener. */
  function tap(ctx) {
    var el = ctx.host;
    if (!el) return false;
    var before = ctx.ref.current ? ctx.ref.current.birdVel : null;
    var beforeState = ctx.ref.current ? ctx.ref.current.gameState : null;
    var rect = el.getBoundingClientRect();
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    var ev;
    try {
      ev = new MouseEvent('click', {
        bubbles: true, cancelable: true, view: window,
        clientX: x, clientY: y, button: 0
      });
    } catch (e) {
      ev = document.createEvent('MouseEvents');
      ev.initMouseEvent('click', true, true, window, 0, x, y, x, y, false, false, false, false, 0, null);
    }
    el.dispatchEvent(ev);
    var after = ctx.ref.current ? ctx.ref.current.birdVel : null;
    var afterState = ctx.ref.current ? ctx.ref.current.gameState : null;
    if (beforeState === 'playing' && after === -7 && before !== -7) return true;
    if (beforeState !== 'playing' && afterState !== beforeState) return true;
    // fallback: invoke the component's own onClick with a minimal event object
    if (ctx.onClick) {
      try {
        ctx.onClick({ preventDefault: function () {}, stopPropagation: function () {} });
        var third = ctx.ref.current ? ctx.ref.current.birdVel : null;
        var thirdState = ctx.ref.current ? ctx.ref.current.gameState : null;
        return (thirdState === 'playing' ? third === -7 : thirdState !== beforeState);
      } catch (e2) {
        return false;
      }
    }
    return false;
  }

  var API = { HOST_SELECTOR: HOST_SELECTOR, locate: locate, snapshot: snapshot, tap: tap, host: host };

  root.NeoBirdTelemetry = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
