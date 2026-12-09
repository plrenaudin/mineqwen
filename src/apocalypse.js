// The end of the world: when a dragon dies, the sky darkens and meteors rain
// down. Pure logic (no THREE/DOM): the schedule is a deterministic function
// of the seed and the player's position at the moment the dragon fell, and
// the module only ever answers "what is due now" — main.js owns the visuals.
//
// The order matters: the sky darkens *first* (DARKEN_DURATION), and the rain
// only starts once it is dark. The meteors then fall for a full minute.

import { mulberry32, clamp } from './noise.js';

export const METEOR_COUNT = 400;        // meteors in the whole rain
export const DARKEN_DURATION = 10;      // seconds for the sky to go out, before the rain
export const APOCALYPSE_DURATION = 60;  // seconds of rain, once it starts
export const METEOR_RADIUS = 7;         // crater size: exactly a rocket launcher
export const METEOR_SPREAD = 112;       // how far from the player they may fall
export const METEOR_FALL_TIME = 1.4;    // seconds from first sight to impact

/**
 * Build the rain. Times are evenly spaced with a jitter so the storm drums
 * instead of ticking; positions are uniform over a disc around (px, pz), so
 * the visible world takes the beating, not just the spot you were standing on.
 * `t` is the meteor's time within the rain itself; `appearT`/`impactT` are the
 * absolute times on the apocalypse clock (the rain waits for the darkening).
 * `mesh` is left null here and owned by the caller (main.js) once spawned.
 */
export function createApocalypse(seed, px, pz) {
  const rnd = mulberry32((seed ^ 0xa90c3e7) | 0);
  const schedule = [];
  for (let i = 0; i < METEOR_COUNT; i++) {
    const t = ((i + rnd()) / METEOR_COUNT) * APOCALYPSE_DURATION;
    const a = rnd() * Math.PI * 2;
    const r = Math.sqrt(rnd()) * METEOR_SPREAD; // sqrt: uniform over the disc
    schedule.push({
      t,
      appearT: DARKEN_DURATION + Math.max(0, t - METEOR_FALL_TIME),
      impactT: DARKEN_DURATION + t,
      x: px + Math.cos(a) * r,
      z: pz + Math.sin(a) * r,
      mesh: null,
      gy: 0,
    });
  }
  return { t: 0, schedule, nextSpawn: 0, nextImpact: 0, finished: false };
}

/** How dark the sky is, 0 … 1 (full over the darkening, then stays dark). */
export function apocalypseDarken(state) {
  return clamp(state.t / DARKEN_DURATION, 0, 1);
}

/**
 * Advance the clock and hand back what is due this frame. Nothing falls until
 * the sky is dark: the spawn/impact pointers simply have nothing to deliver
 * before `appearT`/`impactT` come round. Pure state mutation of `state`; the
 * arrays are the meteor objects themselves, in schedule order, so the caller
 * can attach visuals to them.
 */
export function stepApocalypse(state, dt) {
  const out = { spawns: [], impacts: [], finished: false };
  if (state.finished) return out;
  state.t = Math.min(DARKEN_DURATION + APOCALYPSE_DURATION, state.t + dt);
  while (state.nextSpawn < METEOR_COUNT && state.schedule[state.nextSpawn].appearT <= state.t) {
    out.spawns.push(state.schedule[state.nextSpawn++]);
  }
  while (state.nextImpact < METEOR_COUNT && state.schedule[state.nextImpact].impactT <= state.t) {
    out.impacts.push(state.schedule[state.nextImpact++]);
  }
  if (state.t >= DARKEN_DURATION + APOCALYPSE_DURATION) {
    state.finished = true;
    out.finished = true;
  }
  return out;
}