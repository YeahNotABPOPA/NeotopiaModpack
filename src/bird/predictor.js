/**
 * Neo Bird - predictive controller.
 *
 * Why the controller looks like this (all of it follows from the extracted loop):
 *
 *  - A tap *writes* vy = -7 (`r.birdVel = ye`), it does not add. So the bird cannot
 *    hover: every tap starts a full 57.8 px parabola and the smallest stable cycle is
 *    the whole arc. For the same reason climbing is instant (tap each frame =
 *    -6.6 px/frame) while descending is bound by gravity.
 *  - A pipe can kill the bird only while its box overlaps x in (27, 89) - 25 frames
 *    of travel - and the bird is safe while gapY-56 <= birdY <= gapY+56.
 *  - Two consecutive pipes are 108 frames apart, and the gap between their
 *    *collision windows* is 83 frames. Free fall covers 330 px (the largest possible
 *    gap jump) in ~42 frames from rest and climbing the same distance takes ~50, so
 *    the bird can always settle into the next gap before its pipe arrives.
 *
 * Therefore: hold the arc *inside* the next gap (its centre on the gap centre) and
 * never tap unless the free fall is about to leave that target. The tap is refused
 * when the arc it would start cannot fit through a gap the bird is still inside -
 * that single check is what stops the classic "climbs into the ceiling of the gap it
 * is still passing" death.
 */
(function (root) {
  'use strict';

  var Phys = root.NeoBirdPhysics;
  if (!Phys && typeof require === 'function') {
    try { Phys = require('./physics.js'); } catch (e) { /* browser main world */ }
  }
  var C = Phys.CONST;

  var DEFAULTS = {
    horizon: 300,         // frames the profile is built for (5 s)
    idleY: 250,           // hold altitude before the first gap is known
    arcPad: 6,            // extra headroom between the arc apex and the gap ceiling
    bottomMargin: 18,     // + 12 * (maxStep - 1) px above the gap floor
    groundMargin: 26,
    maxStep: 1,           // worst observed simulation frames per animation frame
    lookahead: 0,         // 0 = derive from maxStep
    collectibles: false,
    preview: false        // compute the closed-loop forecast (debug panel only)
  };

  var ARC_FRAMES = 40;    // rise + a little fall: the frames a single tap can lift the bird

  function opts(o) {
    var out = {}, k;
    for (k in DEFAULTS) out[k] = DEFAULTS[k];
    if (o) for (k in o) if (o[k] !== undefined) out[k] = o[k];
    out.maxStep = Math.max(1, Math.min(4, Math.round(out.maxStep) || 1));
    out.lookahead = out.lookahead || out.maxStep;
    out.bottomMargin = DEFAULTS.bottomMargin + 12 * (out.maxStep - 1);
    return out;
  }

  /**
   * Hold altitude for a gap. The arc a tap produces spans 58 px *below* the tap
   * point, so holding at gapY+29 centres the arc on the gap (27 px of clearance on
   * both sides). A collectible sits exactly on the gap centre, so with the toggle on
   * the hold point moves up to gapY+20 - still centred, better aligned with the
   * pickup radius (20 px) while the gap is crossed.
   */
  function aimFor(gapY, hasCollectible, o) {
    var lo = gapY - C.SAFE_HALF + C.ARC + o.arcPad;
    var hi = gapY + C.SAFE_HALF - o.bottomMargin;
    if (hi < lo) hi = lo;
    var base = gapY + (hasCollectible ? 20 : 29);
    return Math.max(lo, Math.min(hi, base));
  }

  function windowsOf(pipes, horizon, o) {
    var wins = [], i, p, w;
    for (i = 0; i < pipes.length; i += 1) {
      p = pipes[i];
      if (typeof p.x !== 'number' || typeof p.gapY !== 'number') continue;
      w = Phys.windowFrames(p.x, horizon);
      if (!w) continue;
      wins.push({
        start: w.start,
        end: w.end,
        gapY: p.gapY,
        index: p.index,
        aim: aimFor(p.gapY, !!p.collectible && o.collectibles, o)
      });
    }
    wins.sort(function (a, b) { return a.start - b.start; });
    return wins;
  }

  /**
   * Target altitude per frame: the hold point of the gap the bird is inside, or of
   * the next gap it will meet. A flat target, never a ramp from the current
   * altitude - a ramp follows the bird, so every arc apex reads as a violation and
   * the bird taps itself into the ceiling.
   */
  function buildLine(wins, horizon, o) {
    var line = new Float64Array(horizon + 1);
    var groundLimit = C.DEATH_Y - o.groundMargin;
    var lo = C.CEIL + 8;
    var t, k, pick, aim;
    for (t = 0; t <= horizon; t += 1) {
      pick = null;
      for (k = 0; k < wins.length; k += 1) {
        if (t >= wins[k].start && t <= wins[k].end) { pick = wins[k]; break; }
        if (wins[k].start > t && !pick) pick = wins[k];
      }
      if (!pick) {
        for (k = wins.length - 1; k >= 0; k -= 1) {
          if (wins[k].end < t) { pick = wins[k]; break; }
        }
      }
      aim = pick ? pick.aim : o.idleY;
      if (aim > groundLimit) aim = groundLimit;
      if (aim < lo) aim = lo;
      line[t] = aim;
    }
    return line;
  }

  /** Is the arc a tap starts *now* still inside every gap the bird is passing? */
  function arcSafe(y, v, wins, off) {
    var ay = y, av = v, t, i, s;
    for (t = 1; t <= ARC_FRAMES; t += 1) {
      s = Phys.step(ay, av, t === 1);
      ay = s.y; av = s.v;
      for (i = 0; i < wins.length; i += 1) {
        if (off + t >= wins[i].start && off + t <= wins[i].end) {
          if (ay < wins[i].gapY - C.SAFE_HALF + 0.5) return false;
        }
      }
    }
    return true;
  }

  /** The decision for the frame at `off`; the tap takes effect on frame off+1. */
  function decideAt(y, v, line, off, wins, horizon, o) {
    var t, s, yy = y, vv = v, need = -1;
    for (t = 1; t <= o.lookahead && off + t <= horizon; t += 1) {
      s = Phys.step(yy, vv, false);
      yy = s.y; vv = s.v;
      if (yy > line[off + t]) { need = t; break; }
    }
    if (need < 0) {
      // when does the free fall reach the target? (debug / "time to next jump")
      var far = -1;
      for (t = 1; off + t <= horizon; t += 1) {
        s = Phys.step(yy, vv, false);
        yy = s.y; vv = s.v;
        if (yy > line[off + t]) { far = t; break; }
        if (yy >= C.DEATH_Y) break;
      }
      return { tap: false, framesToJump: far, blocked: false };
    }
    var safe = arcSafe(y, v, wins, off);
    return { tap: safe, framesToJump: need, blocked: !safe };
  }

  /**
   * Decide one action and (optionally) forecast the whole closed loop.
   * @param {{birdY:number, birdVel:number, pipes:Array}} snap
   */
  function plan(snap, options) {
    var o = opts(options);
    var y0 = Number(snap.birdY) || 0;
    var v0 = Number(snap.birdVel) || 0;
    var H = o.horizon;
    var pipes = snap.pipes || [];
    var wins = windowsOf(pipes, H, o);
    var line = buildLine(wins, H, o);
    var d = decideAt(y0, v0, line, 0, wins, H, o);

    // ---- hard audit / forecast over the whole horizon -----------------------
    var traj = [y0];
    var py = y0, pv = v0, t, k, minMargin = Infinity, violation = 0, active, m;
    var taps = 0;
    for (t = 1; t <= H; t += 1) {
      var dd = t === 1 ? d : decideAt(py, pv, line, t - 1, wins, H, o);
      var st = Phys.step(py, pv, dd.tap);
      if (dd.tap) taps += 1;
      py = st.y; pv = st.v;
      traj.push(py);
      active = null;
      for (k = 0; k < wins.length; k += 1) {
        if (t >= wins[k].start && t <= wins[k].end) { active = wins[k]; break; }
      }
      if (active) {
        m = Math.min(py - (active.gapY - C.SAFE_HALF), (active.gapY + C.SAFE_HALF) - py);
        if (m < minMargin) minMargin = m;
      }
      if (py + C.BIRD_SIZE / 2 >= C.FLY_H) violation = Math.max(violation, 999);
    }
    if (!isFinite(minMargin)) minMargin = Math.min(py - C.CEIL, C.DEATH_Y - py);

    // ---- summary for the UI -------------------------------------------------
    var nextPipe = null;
    for (var i = 0; i < pipes.length; i += 1) {
      var p = pipes[i];
      if (p.x + C.PIPE_W > C.COL_LEFT) {
        var w = Phys.windowFrames(p.x, H);
        nextPipe = {
          index: p.index,
          x: p.x,
          gapY: p.gapY,
          distanceAhead: p.x - C.BIRD_X,
          gapTop: p.gapY - C.SAFE_HALF,
          gapBottom: p.gapY + C.SAFE_HALF,
          framesTo: w ? w.start : -1,
          framesOut: w ? w.end : -1,
          aim: aimFor(p.gapY, !!p.collectible && o.collectibles, o),
          collectible: !!p.collectible
        };
        break;
      }
    }

    var reason;
    if (d.tap) reason = 'tap: free fall reaches the hold alt in ' + d.framesToJump + 'f';
    else if (d.blocked) reason = 'hold: a tap would clip the gap ceiling';
    else if (d.framesToJump > 0) reason = 'coast: hold alt in ' + d.framesToJump + 'f';
    else reason = 'coast: no crossing in horizon';

    return {
      tap: d.tap,
      blocked: d.blocked,
      reason: reason,
      line: line,
      wins: wins,
      traj: o.preview ? traj : null,
      taps: taps,
      minMargin: minMargin,
      violation: violation,
      framesToJump: d.framesToJump,
      nextPipe: nextPipe,
      holdTarget: line[Math.min(o.lookahead, H)]
    };
  }

  var API = {
    DEFAULTS: DEFAULTS,
    ARC_FRAMES: ARC_FRAMES,
    aimFor: aimFor,
    windowsOf: windowsOf,
    buildLine: buildLine,
    arcSafe: arcSafe,
    decideAt: decideAt,
    plan: plan
  };

  root.NeoBirdPredictor = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
