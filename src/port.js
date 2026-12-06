// Ports: the small settlements that only make sense next to deep water. A
// port looks for a shore with a drop-off behind it, then builds a pier out
// over the sea, warehouses on the quayside and boats moored alongside.
//
// Pure logic (no THREE/DOM), derived from the seed alone, never saved.

import { hash2 } from './noise.js';
import { B } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL } from './worldgen.js';
import { Builder, plantTree } from './stamp.js';

const TAU = Math.PI * 2;

export const PORT_CELL_CHUNKS = 10;   // 160 blocks between port sites
export const PORT_CHANCE = 0.5;       // ... and most cells find no deep water
export const PORT_DEPTH = 5;          // water this deep counts as "deep"
const PIER_LEN = 22;
const PIER_HALF = 2;                  // the pier is five planks wide

// ------------------------------------------------------------------ names
const PORT_A = ['Gull', 'Salt', 'Whale', 'Anchor', 'Brine', 'Cormorant', 'Kelp',
  'Herring', 'Mist', 'Cod'];
const PORT_B = ['haven', 'quay', 'landing', 'wharf', 'cove', 'sound'];

const cache = new Map();

export function portAtCell(seed, gen, pcx, pcz) {
  const key = (seed | 0) + ':' + pcx + ',' + pcz;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const p = buildPort(seed | 0, gen, pcx, pcz);
  if (cache.size > 1024) cache.clear();
  cache.set(key, p);
  return p;
}

/** Ports whose grounds can reach the chunk (cx, cz). */
export function portsNearChunk(seed, gen, cx, cz, margin = 3) {
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const cell = PORT_CELL_CHUNKS * CHUNK_X;
  const pcx = Math.floor(ox / cell);
  const pcz = Math.floor(oz / cell);
  const out = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const p = portAtCell(seed, gen, pcx + dx, pcz + dz);
      if (!p) continue;
      if (p.x + p.r + margin < ox || p.x - p.r - margin > ox + CHUNK_X - 1) continue;
      if (p.z + p.r + margin < oz || p.z - p.r - margin > oz + CHUNK_Z - 1) continue;
      out.push(p);
    }
  }
  return out;
}

/** Nearest port to (x, z), or null. */
export function nearestPort(seed, gen, x, z, maxDist = 1536) {
  const cell = PORT_CELL_CHUNKS * CHUNK_X;
  const pcx = Math.floor(x / cell);
  const pcz = Math.floor(z / cell);
  const span = Math.max(1, Math.ceil(maxDist / cell));
  let best = null;
  let bestD = Infinity;
  for (let ring = 0; ring <= span; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const p = portAtCell(seed, gen, pcx + dx, pcz + dz);
        if (!p) continue;
        const d = Math.hypot(p.x - x, p.z - z);
        if (d < bestD) { bestD = d; best = p; }
      }
    }
  }
  return best && bestD <= maxDist ? { port: best, dist: bestD } : null;
}

const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

function buildPort(seed, gen, pcx, pcz) {
  if (hash2(pcx * 17 + 5, pcz * 19 - 3, seed ^ 0x6f708192) > PORT_CHANCE) return null;

  const cell = PORT_CELL_CHUNKS * CHUNK_X;
  const ox = pcx * cell + (cell >> 1);
  const oz = pcz * cell + (cell >> 1);

  let best = null;
  const half = cell >> 1;

  // Coarse pass first: a cell with no coastline in it cannot hold a port, and
  // most cells are pure inland. This keeps the expensive scan off the hot
  // path — chunk generation asks for nine port cells at a time.
  let coast = 0;
  for (let z = oz - half; z <= oz + half; z += 8) {
    for (let x = ox - half; x <= ox + half; x += 8) {
      const h = gen.naturalHeight(x, z);
      if (h >= SEA_LEVEL - 2 && h <= SEA_LEVEL + 8) coast++;
    }
  }
  if (coast < 6) return null;

  // Then search for a shore with a drop-off just offshore: good harbours are
  // rare, so the search has to be thorough.
  for (let z = oz - half; z <= oz + half && !best; z += 4) {
    for (let x = ox - half; x <= ox + half && !best; x += 4) {
      const h = gen.naturalHeight(x, z);
      if (h < SEA_LEVEL || h > SEA_LEVEL + 6) continue;   // a shoreline, not a hill
      const dir = deepSide(gen, x, z);
      if (!dir) continue;
      if (!levelBehind(gen, x, z, dir)) continue;
      best = { x, z, h, dir };
    }
  }
  if (!best) return null;

  const pseed = (hash2(best.x, best.z, seed ^ 0x92a3b4c5) * 0x7ffffffe) | 0;
  return {
    id: pcx + ',' + pcz,
    x: best.x,
    z: best.z,
    h: best.h,
    dir: best.dir,          // [dx, dz] pointing out to sea
    r: PIER_LEN + 16,
    seed: pseed,
    name: portName(pseed),
    blocked: null,
  };
}

function portName(pseed) {
  const a = PORT_A[Math.floor(hash2(pseed, 101, 0xb1b1) * PORT_A.length)];
  const b = PORT_B[Math.floor(hash2(pseed, 103, 0xc2c2) * PORT_B.length)];
  return a + ' ' + b.charAt(0).toUpperCase() + b.slice(1);
}

// Is there water this deep just offshore of (x, z)?
function deepSide(gen, x, z) {
  for (const [dx, dz] of DIRS) {
    for (let k = 3; k <= 10; k++) {
      const h = gen.naturalHeight(x + dx * k, z + dz * k);
      if (SEA_LEVEL - h >= PORT_DEPTH) return [dx, dz];
      if (h > SEA_LEVEL + 2) break;   // land again: no drop-off this way
    }
  }
  return null;
}

// The quayside needs somewhere to put the warehouses.
function levelBehind(gen, x, z, dir) {
  let min = 1e9;
  let max = -1e9;
  for (let t = 2; t <= 10; t += 2) {
    for (let s = -4; s <= 4; s += 2) {
      const px = x - dir[0] * t + dir[1] * s;
      const pz = z - dir[1] * t + dir[0] * s;
      const h = gen.naturalHeight(px, pz);
      if (h < SEA_LEVEL) return false;
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  return max - min <= 6;
}

/** Columns kept clear of trees and flowers around a port. */
export function portBlockedColumns(p) {
  if (p.blocked) return p.blocked;
  const s = new Set();
  for (let t = -6; t <= PIER_LEN + 4; t++) {
    for (let k = -PIER_HALF - 2; k <= PIER_HALF + 2; k++) {
      s.add((p.x + p.dir[0] * t + p.dir[1] * k) + ',' + (p.z + p.dir[1] * t + p.dir[0] * k));
    }
  }
  for (let dz = -8; dz <= 8; dz++) {
    for (let dx = -8; dx <= 8; dx++) s.add((p.x - p.dir[0] * dx) + ',' + (p.z - p.dir[1] * dx));
  }
  p.blocked = s;
  return s;
}

// --------------------------------------------------------------- stamping
export function stampPort(gen, data, cx, cz, p) {
  const b = new Builder(gen, data, cx, cz);
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const touches = (x0, x1, z0, z1) =>
    x1 >= ox && x0 < ox + CHUNK_X && z1 >= oz && z0 < oz + CHUNK_Z;

  const [dx, dz] = p.dir;
  // a point on the quay: `t` blocks out to sea, `k` across it
  const at = (t, k) => [p.x + dx * t + dz * k, p.z + dz * t - dx * k];

  if (!touches(p.x - 24, p.x + 24, p.z - 24, p.z + 24)) return;

  // ---- the quay: cobbles along the shore
  for (let t = -6; t <= 2; t++) {
    for (let k = -7; k <= 7; k++) {
      const [x, z] = at(t, k);
      b.put(x, p.h, z, B.COBBLE);
    }
  }

  // ---- the pier: a plank deck on posts, running out over the water
  const deck = Math.max(SEA_LEVEL + 1, p.h);
  for (let t = 0; t <= PIER_LEN; t++) {
    for (let k = -PIER_HALF; k <= PIER_HALF; k++) {
      const [x, z] = at(t, k);
      b.put(x, deck, z, B.PLANKS);
      if (t % 4 === 0) {
        // posts down into the water
        const floor = Math.max(gen.naturalHeight(x, z), deck - 10);
        for (let y = deck - 1; y > floor; y--) b.put(x, y, z, B.LOG);
      }
    }
    // railings at the far half
    if (t > PIER_LEN - 6) {
      for (const k of [-PIER_HALF - 1, PIER_HALF + 1]) {
        const [x, z] = at(t, k);
        b.put(x, deck + 1, z, B.LOG);
      }
    }
  }
  // crates, lamps and a hoist at the head of the pier
  for (const [t, k, n] of [[4, 1, 2], [9, -1, 1], [14, 1, 2], [PIER_LEN - 2, 0, 1]]) {
    const [x, z] = at(t, k);
    for (let i = 0; i < n; i++) b.put(x, deck + 1 + i, z, B.CRATE);
  }
  for (const t of [3, 11, 19]) {
    const [x, z] = at(t, PIER_HALF + 1);
    b.column(x, deck + 1, deck + 4, z, B.LOG);
    b.put(x, deck + 5, z, B.LAMP);
  }

  // ---- warehouses and huts on the shore
  const spots = [[-8, -5], [-9, 5], [-16, 0]];
  for (const [t, k] of spots) {
    const [x, z] = at(t, k);
    stampWarehouse(b, x, z, gen.surfaceHeight(x, z), hash2(x, z, p.seed) < 0.5);
  }

  // ---- boats moored alongside: three of them, at different berths
  for (const [t, k] of [[7, 4], [13, -4], [18, 4]]) {
    const [x, z] = at(t, k);
    stampBoat(b, x, z, p.dir, hash2(t, k, p.seed) < 0.5);
  }

  // a gull roost: a few dead trees and some grass behind the quay
  for (const [t, k] of [[-14, -8], [-12, 9], [-20, 3]]) {
    const [x, z] = at(t, k);
    const h = gen.surfaceHeight(x, z);
    if (h > SEA_LEVEL) plantTree(b, x, z, h, 4);
  }
}

/** A warehouse (or, for the small one, a fisherman's hut). */
function stampWarehouse(b, x, z, base, big) {
  const w = big ? 9 : 5;
  const d = big ? 7 : 5;
  const x0 = x - (w >> 1);
  const x1 = x0 + w - 1;
  const z0 = z - (d >> 1);
  const z1 = z0 + d - 1;
  b.gradeRect(x0 - 1, z0 - 1, x1 + 1, z1 + 1, base);
  b.slab(x0, z0, x1, z1, base, B.PLANKS);
  const h = big ? 5 : 4;
  for (let y = base + 1; y <= base + h; y++) {
    for (let zz = z0; zz <= z1; zz++) {
      for (let xx = x0; xx <= x1; xx++) {
        const edge = xx === x0 || xx === x1 || zz === z0 || zz === z1;
        b.put(xx, y, zz, edge ? B.PLANKS : B.AIR);
      }
    }
  }
  // big doors on the seaward side and a couple of windows
  b.air(x1, base + 1, z);
  b.air(x1, base + 2, z);
  b.air(x1, base + 3, z);
  b.air(x1, base + 4, z);
  for (const zz of [z0 + 1, z1 - 1]) {
    b.put(x0, base + 2, zz, B.GLASS);
  }
  // a shed roof, one slope
  for (let k = 0; k <= ((d + 1) >> 1); k++) {
    b.slab(x0 - 1, z0 - 1 + k, x1 + 1, z0 - 1 + k, base + h + 1 + Math.floor(k / 2), B.SLATE);
  }
  // stock inside
  for (let i = 0; i < (big ? 5 : 2); i++) {
    b.put(x0 + 1 + (i % 2), base + 1, z0 + 1 + Math.floor(i / 2), B.CRATE);
  }
  if (big) {
    b.put(x0 + 1, base + 3, z, B.LAMP);
    b.put(x1 - 1, base + 3, z1 - 1, B.LAMP);
  }
}

/**
 * A boat afloat: a plank hull sitting in the water with a gunwale above the
 * surface, a mast and a sail. `dir` is the heading, so boats moored on either
 * side of the pier face the right way.
 */
export function stampBoat(b, x, z, dir, flip) {
  const along = Math.abs(dir[0]) >= Math.abs(dir[1]);
  const sx = along ? 1 : 0;
  const sz = along ? 0 : 1;
  const s = flip ? -1 : 1;
  const at = (a, k) => [x + sx * a * s + sz * k, z + sz * a * s + sx * k];

  // hull: five long, three wide, the ends raised
  for (let a = -2; a <= 2; a++) {
    for (let k = -1; k <= 1; k++) {
      const end = Math.abs(a) === 2;
      const [bx, bz] = at(a, k);
      b.put(bx, SEA_LEVEL, bz, B.PLANKS);
      if (end || Math.abs(k) === 1) b.put(bx, SEA_LEVEL + 1, bz, B.PLANKS);
      if (end) b.put(bx, SEA_LEVEL + 2, bz, B.LOG);
    }
  }
  // mast, yard and sail
  const [mx, mz] = at(0, 0);
  b.column(mx, SEA_LEVEL + 1, SEA_LEVEL + 5, mz, B.LOG);
  const [y1x, y1z] = at(-1, 0);
  const [y2x, y2z] = at(1, 0);
  b.put(y1x, SEA_LEVEL + 4, y1z, B.LOG);
  b.put(y2x, SEA_LEVEL + 4, y2z, B.LOG);
  for (let a = -1; a <= 1; a++) {
    for (let hgt = 0; hgt <= 2; hgt++) {
      const [px, pz] = at(a, 1);   // the sail hangs off one side of the yard
      b.put(px, SEA_LEVEL + 2 + hgt, pz, B.SAIL);
    }
  }
}