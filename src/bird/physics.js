/**
 * Neo Bird - exact physics model.
 *
 * Every constant and every line of the integration below is taken from the shipped
 * client (chunk-Da2aDxb_.js, `FlappyBirdGame`), not guessed:
 *
 *   const y = 24, k = 80, xe = .4, ye = -7, T = 44, Y = 130, $ = 2.5,
 *         ne = 1e3/60, Pe = 108, K = 60, Me = 320, X = 600;
 *
 *   t.birdVel += xe * 1;  t.birdY += t.birdVel * 1;
 *   if (t.birdY < y/2) { t.birdY = y/2; t.birdVel = 0; }
 *   if (t.birdY + y/2 >= n) -> death            (n = X - K = 540)
 *   spawn every Pe sim frames at x = Me + T, gapY = 105 + rng() * (n - 65 - 40 - 105)
 *   pipe.x -= $ each frame
 *   score when pipe.x + T/2 < k
 *   collision when  (k + y/2 - 3) > pipe.x  &&  (k - y/2 + 3) < pipe.x + T
 *                   && (birdY - y/2 + 3) < gapY - Y/2  ||  (birdY + y/2 - 3) > gapY + Y/2
 *
 * The jump handler writes birdVel = -7 directly (`r.birdVel = ye`), so a tap *sets*
 * the velocity instead of adding to it. A tap may land between two simulation
 * frames; its effect is what matters: the next frame integrates from -7.
 */
(function (root) {
  'use strict';

  var C = {
    GRAVITY: 0.4,        // xe  - px per frame, added to velocity before moving
    JUMP: -7,            // ye  - velocity written by the tap handler
    BIRD_SIZE: 24,       // y
    BIRD_X: 80,          // k
    PIPE_W: 44,          // T
    GAP: 130,            // Y
    PIPE_SPEED: 2.5,     // $
    SPAWN_FRAMES: 108,   // Pe
    SIM_MS: 1000 / 60,   // ne
    FIELD_W: 320,        // Me (logical canvas width)
    FIELD_H: 600,        // X  (logical canvas height)
    GROUND_H: 60,        // K
    HITBOX_INSET: 3,     // the "+3 / -3" in the collision test
    GAP_SLACK: 40        // gapY is picked in [105, n-65-40]
  };

  // --- derived geometry (identical arithmetic to the client) -----------------
  C.FLY_H = C.FIELD_H - C.GROUND_H;                    // 540  playable height
  C.CEIL = C.BIRD_SIZE / 2;                            // 12   bird is clamped here
  C.DEATH_Y = C.FLY_H - C.BIRD_SIZE / 2;               // 528  birdY + 12 >= 540 dies
  C.HIT_HALF = C.BIRD_SIZE / 2 - C.HITBOX_INSET;       // 9    hitbox half height
  C.COL_LEFT = C.BIRD_X - C.HIT_HALF;                  // 71
  C.COL_RIGHT = C.BIRD_X + C.HIT_HALF;                 // 89
  C.SAFE_HALF = C.GAP / 2 - C.HIT_HALF;                // 56   birdY must stay inside gapY +- 56
  C.SCORE_X = C.BIRD_X - C.PIPE_W / 2;                 // 58   pipe.x below this scores
  C.GAP_MIN = C.GAP / 2 + C.GAP_SLACK;                 // 105
  C.GAP_MAX = C.FLY_H - C.GAP / 2 - C.GAP_SLACK;       // 435
  C.SAFE_TOP = C.CEIL;
  C.SAFE_BOTTOM = C.DEATH_Y - 0.001;
  C.ARC = 58;                                          // rise of one jump from rest (57.8)

  /** One simulation frame. `tap` = the jump handler ran before this frame. */
  function step(y, v, tap) {
    if (tap) v = C.JUMP;
    v += C.GRAVITY;
    y += v;
    if (y < C.CEIL) { y = C.CEIL; v = 0; }
    return { y: y, v: v };
  }

  /** Vertical band (for birdY) that survives this gap. */
  function bandOf(gapY) {
    return { top: gapY - C.SAFE_HALF, bottom: gapY + C.SAFE_HALF };
  }

  /** True while a pipe at x overlaps the bird's hitbox column. */
  function overlaps(x) {
    return x < C.COL_RIGHT && x + C.PIPE_W > C.COL_LEFT;
  }

  /** True when a pipe at x scores for the first time. */
  function scores(x) {
    return x + C.PIPE_W / 2 < C.BIRD_X;
  }

  /**
   * Frames (relative to now) during which this pipe can kill the bird.
   * Walks the same float arithmetic as the render loop (`x -= 2.5`).
   */
  function windowFrames(x, horizon) {
    var start = -1, end = -1, px = x;
    for (var t = 0; t <= horizon; t += 1) {
      if (px < C.COL_RIGHT && px + C.PIPE_W > C.COL_LEFT) {
        if (start < 0) start = t;
        end = t;
      }
      if (start >= 0 && px + C.PIPE_W <= C.COL_LEFT) break;
      if (px < -C.PIPE_W - 40) break;
      px -= C.PIPE_SPEED;
    }
    return start < 0 ? null : { start: start, end: end };
  }

  /** Frames until the bird's column first touches this pipe (0 = already inside). */
  function framesTo(x, horizon) {
    var px = x;
    for (var t = 0; t <= horizon; t += 1) {
      if (overlaps(px)) return t;
      if (px + C.PIPE_W <= C.COL_LEFT) return -1;
      px -= C.PIPE_SPEED;
    }
    return -1;
  }

  /** Hard collision test, straight from the client's inner loop. */
  function collides(y, gapY) {
    return (y - C.BIRD_SIZE / 2 + C.HITBOX_INSET) < (gapY - C.GAP / 2) ||
           (y + C.BIRD_SIZE / 2 - C.HITBOX_INSET) > (gapY + C.GAP / 2);
  }

  /** True if the bird could not survive the current vertical position. */
  function dead(y) {
    return y + C.BIRD_SIZE / 2 >= C.FLY_H;
  }

  /** Free-fall trajectory (no taps) until it leaves the field. */
  function freeFall(y, v, frames) {
    var out = [y], s;
    for (var i = 0; i < frames; i += 1) {
      s = step(out[out.length - 1], v, false);
      v = s.v;
      out.push(s.y);
    }
    return out;
  }

  var API = {
    CONST: C,
    step: step,
    bandOf: bandOf,
    overlaps: overlaps,
    scores: scores,
    windowFrames: windowFrames,
    framesTo: framesTo,
    collides: collides,
    dead: dead,
    freeFall: freeFall
  };

  root.NeoBirdPhysics = API;
  if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof globalThis !== 'undefined' ? globalThis : this);
