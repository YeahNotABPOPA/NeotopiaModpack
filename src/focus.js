/**
 * Neo Toolkit — background focus shim (MAIN world).
 *
 * Chrome throttles `requestAnimationFrame` to zero and clamps timers in a hidden
 * tab. The game client runs its join handshake, physics and render loop from rAF,
 * so a finder that keeps cycling names while the tab is in the background can sit
 * on "joining" forever: the client never processes the frames that complete the
 * world load.
 *
 * This module keeps the client alive while a bot module needs it:
 *
 *   - `document.hidden` / `visibilityState` / `hasFocus()` are reported as
 *     visible/focused, so the client's own "tab hidden" pause never fires;
 *   - window `blur` is swallowed while the tab really is hidden;
 *   - rAF callbacks are queued and driven by the bridge's Web Worker ticker
 *     (`neo-tick`), because worker timers are not throttled like page timers.
 *
 * Everything is gated by `misc.keepFocused` + `misc.fakeVisibility`, so turning
 * the feature off restores the page immediately.
 */
(function (root) {
  'use strict';

  var Neo = root.Neo;
  if (!Neo || Neo.focus) return;

  var doc = root.document;

  function cfg() {
    return Neo.config || {};
  }

  /**
   * Faking a visible tab keeps the game's own render/join loop running at full
   * speed, so it must never be armed "just because". It is on only while a module
   * that actually needs a background clock is running (finder / farm / cleaner),
   * or when the user explicitly asks for it.
   */
  function wanted() {
    var c = cfg();
    if (!c.master || !c.misc) return false;
    if (!c.misc.keepFocused || c.misc.fakeVisibility === false) return false;
    return !!((c.finder && c.finder.on) || (c.farm && c.farm.on) ||
      (c.cleaner && c.cleaner.on) || (Neo.parkour && Neo.parkour.busy()) || c.misc.forceBackground);
  }

  // --------------------------------------------------------- visibility

  function descriptorOf(name) {
    var node = doc;
    while (node) {
      var d = Object.getOwnPropertyDescriptor(node, name);
      if (d) return d;
      node = Object.getPrototypeOf(node);
    }
    return null;
  }

  var hiddenDesc = descriptorOf('hidden');
  var stateDesc = descriptorOf('visibilityState');

  function realHidden() {
    if (!hiddenDesc || !hiddenDesc.get) return !!doc.hidden;
    try {
      return !!hiddenDesc.get.call(doc);
    } catch (e) {
      return !!doc.hidden;
    }
  }

  function realState() {
    if (!stateDesc || !stateDesc.get) return doc.visibilityState;
    try {
      return stateDesc.get.call(doc);
    } catch (e) {
      return doc.visibilityState;
    }
  }

  var patched = false;

  function install() {
    if (patched) return true;
    if (!hiddenDesc || !hiddenDesc.get) return false;
    try {
      Object.defineProperty(doc, 'hidden', {
        configurable: true,
        enumerable: hiddenDesc.enumerable,
        get: function () {
          return wanted() ? false : hiddenDesc.get.call(this);
        }
      });
      if (stateDesc && stateDesc.get) {
        Object.defineProperty(doc, 'visibilityState', {
          configurable: true,
          enumerable: stateDesc.enumerable,
          get: function () {
            return wanted() ? 'visible' : stateDesc.get.call(this);
          }
        });
      }
      var origHasFocus = doc.hasFocus;
      doc.hasFocus = function () {
        if (wanted()) return true;
        return origHasFocus.apply(this, arguments);
      };
      patched = true;
      return true;
    } catch (e) {
      return false;
    }
  }

  // --------------------------------------------------------- rAF driver

  var origRaf = root.requestAnimationFrame;
  var origCaf = root.cancelAnimationFrame;
  var queue = new Map();      // synthetic id -> callback
  var nextId = 0x5e000000;
  var rafPatched = false;
  var lastFlush = 0;
  var drainScheduled = false;

  function needsDriver() {
    return wanted() && realHidden();
  }

  function installRaf() {
    if (rafPatched || typeof origRaf !== 'function') return;
    rafPatched = true;
    root.requestAnimationFrame = function (cb) {
      if (typeof cb !== 'function') return origRaf.call(root, cb);
      if (!needsDriver()) return origRaf.call(root, cb);
      var id = nextId;
      nextId = nextId >= 0x6fffffff ? 0x5e000000 : nextId + 1;
      queue.set(id, cb);
      // a runaway scheduler must not grow the queue without bound in a hidden tab
      if (queue.size > 600) {
        var drop = queue.size - 300;
        var it = queue.keys();
        while (drop > 0) {
          var old = it.next();
          if (old.done) break;
          queue.delete(old.value);
          drop -= 1;
        }
      }
      return id;
    };
    root.cancelAnimationFrame = function (id) {
      if (queue.has(id)) {
        queue.delete(id);
        return;
      }
      return origCaf.call(root, id);
    };
    Object.defineProperty(root.requestAnimationFrame, '__neoPatched', {
      value: true,
      enumerable: false
    });
  }

  /** Run the queued frames; the queue is already cleared, so re-scheduled frames land in the next pass. */
  function deliver(ts) {
    if (!queue.size) return;
    var callbacks = Array.from(queue.values());
    queue.clear();
    for (var i = 0; i < callbacks.length; i += 1) {
      try {
        callbacks[i](ts);
      } catch (e) {
        /* one broken frame must not stop the driver */
      }
    }
  }

  function flush() {
    if (!queue.size) return;
    var now = root.performance && root.performance.now ? root.performance.now() : Date.now();
    if (!needsDriver()) {
      // The tab is visible again (or the module stopped). Native rAF still works,
      // so hand the frames back to it instead of dropping them - losing them left
      // the game's loop dead after a minimise/unminimise cycle.
      if (drainScheduled) return;
      drainScheduled = true;
      try {
        origRaf.call(root, function (ts) {
          drainScheduled = false;
          deliver(ts);
        });
      } catch (e) {
        drainScheduled = false;
        deliver(now);
      }
      return;
    }
    // a frame that schedules another frame must not extend this loop forever
    if (now - lastFlush < 8) return;
    lastFlush = now;
    deliver(now);
  }

  // The bridge runs a Web Worker at 20-30 ms; these ticks are not throttled in a
  // background tab, so they are the only reliable clock the page still has.
  doc.addEventListener('neo-tick', flush);

  // The client reacts to the real visibility/blur events and pauses itself. If it
  // is forced visible, re-announce focus right after the event so its handlers read
  // the patched getters.
  var announcing = false;
  var announcedAt = 0;

  function announce() {
    // Re-entrancy guard: our own synthetic `visibilitychange` below hits this very
    // listener. Without the guard each dispatch queued another one forever, which
    // pinned the CPU and froze the tab as soon as it was minimised.
    if (announcing || !wanted() || !realHidden()) return;
    var now = Date.now();
    if (now - announcedAt < 120) return;
    announcedAt = now;
    announcing = true;
    try {
      root.dispatchEvent(new Event('focus'));
      doc.dispatchEvent(new Event('visibilitychange'));
    } catch (e) {
      /* ignore */
    } finally {
      announcing = false;
    }
  }

  doc.addEventListener('visibilitychange', function () {
    if (!realHidden()) flush();  // released the queued frames, see flush()
    else announce();
  }, true);
  root.addEventListener('focus', function () {
    // a real focus is enough: the driver can go back to native rAF
    if (!realHidden()) flush();
  }, true);
  root.addEventListener('blur', function (ev) {
    if (wanted() && realHidden()) {
      // do not let the client pause its loop because the tab lost DOM focus
      try {
        ev.stopImmediatePropagation();
      } catch (e) {
        /* ignore */
      }
    }
  }, true);
  root.addEventListener('pagehide', function (ev) {
    if (wanted() && realHidden()) {
      try {
        ev.stopImmediatePropagation();
      } catch (e) {
        /* ignore */
      }
    }
  }, true);

  // keep the worker ticker alive while the feature is on, even with nothing else
  // running: the game itself should keep simulating
  function ensurePatched() {
    if (wanted()) {
      install();
      installRaf();
    }
  }

  Neo.onConfig(function () {
    ensurePatched();
  });

  Neo.focus = {
    forced: function () {
      return wanted();
    },
    active: function () {
      return needsDriver();
    },
    realHidden: realHidden,
    realState: realState,
    /** Turn the shim on for a module (finder, farm, cleaner) without losing the user's toggle. */
    enable: function () {
      Neo.save({ misc: { keepFocused: true, fakeVisibility: true } });
      ensurePatched();
    },
    disable: function () {
      Neo.save({ misc: { keepFocused: false } });
    },
    flush: flush,
    tick: function () {
      ensurePatched();
      flush();
    }
  };

  ensurePatched();
  // a second safety net for the first seconds after document_start
  setInterval(function () {
    if (wanted()) install();
  }, 1500);
})(typeof globalThis !== 'undefined' ? globalThis : this);
