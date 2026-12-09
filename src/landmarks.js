// Wonders: one-of-a-kind megastructures. Pure logic (no THREE/DOM), derived
// from the seed alone, never saved.
//
// A wonder is not a settlement kind on a grid — there is exactly *one* of each
// per world. The types are numbered, and type i owns ring i around the origin
// at a seeded radius and angle, so no two wonders of the same kind can exist:
// once you have found the Colosseum, you will never find another. The ring
// walk samples seeded angles until the terrain fits the type (a lighthouse
// needs a coast, the Dark Tower a crag, the rest flat dry ground); if a ring
// finds nothing in 48 tries, that world simply lacks the wonder.
//
// Placement is memoised per `seed:type`, so neighbouring chunks always agree
// and a wonder straddling a chunk border is stamped by both halves.

import { hash2, mulberry32 } from './noise.js';
import { B } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL, TREE_LINE } from './worldgen.js';
import { Builder, furnishRoom, fountain } from './stamp.js';

const TAU = Math.PI * 2;
const ANGLE_STEPS = 48;   // angle samples per ring before giving up

// ------------------------------------------------------------- site probes
// All placement probes read `naturalHeight`: like the settlements, a wonder
// decides where to stand on the raw terrain, before anything is graded.

/** Flat, dry, temperate ground within `r` — the default wonder site. */
function dryFlat(gen, x, z, r, relief, minH = SEA_LEVEL + 3, maxH = TREE_LINE) {
  let min = 1e9;
  let max = -1e9;
  for (let dz = -r; dz <= r; dz += 3) {
    for (let dx = -r; dx <= r; dx += 3) {
      if (dx * dx + dz * dz > r * r) continue;
      const h = gen.naturalHeight(x + dx, z + dz);
      if (h < minH || h > maxH) return false;
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  return max - min <= relief;
}

/** A rocky rise for the Dark Tower: high, craggy, but not alpine. The tower
 *  tops out at base + 58, so the crag must stay under 62 or it hits the sky. */
function cragSite(gen, x, z) {
  return dryFlat(gen, x, z, 10, 22, SEA_LEVEL + 12, 62);
}

/** Low dry ground with deep water close by — a cape for the lighthouse. */
function coastSite(gen, x, z) {
  const h0 = gen.naturalHeight(x, z);
  if (h0 < SEA_LEVEL + 1 || h0 > SEA_LEVEL + 8) return false;
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    for (let k = 3; k <= 14; k++) {
      if (SEA_LEVEL - gen.naturalHeight(x + dx * k, z + dz * k) >= 6) break;
      if (k === 14) continue;
      return dryFlat(gen, x, z, 10, 5, SEA_LEVEL + 1, SEA_LEVEL + 10);
    }
  }
  return false;
}

/** Highest natural column near the site: the level a wonder's pad is cut to. */
function padBase(gen, x, z, r) {
  let base = -1e9;
  const rr = Math.min(r, 12);
  for (let dz = -rr; dz <= rr; dz += 2) {
    for (let dx = -rr; dx <= rr; dx += 2) {
      const h = gen.naturalHeight(x + dx, z + dz);
      if (h > base) base = h;
    }
  }
  return base;
}

// ------------------------------------------------------------ the wonder types
// `fits` decides whether a column of country can hold the type, `stamp`
// raises it. `r` is the site radius: the blocked-columns disc and the margin
// `landmarksNearChunk` uses. Every stamper grades its own pad first.

const TYPES = [
  { key: 'darktower', name: 'The Dark Tower', r: 15, fits: cragSite, stamp: stampDarkTower },
  { key: 'colosseum', name: 'The Great Arena', r: 27, fits: (g, x, z) => dryFlat(g, x, z, 24, 9), stamp: stampColosseum },
  { key: 'parthenon', name: 'The Marble Temple', r: 18, fits: (g, x, z) => dryFlat(g, x, z, 16, 6), stamp: stampParthenon },
  { key: 'pyramid', name: 'The Great Pyramid', r: 26, fits: (g, x, z) => dryFlat(g, x, z, 23, 6), stamp: stampPyramid },
  { key: 'pharos', name: 'The Pharos Lighthouse', r: 14, fits: coastSite, stamp: stampPharos },
  { key: 'stonehenge', name: 'The Standing Stones', r: 18, fits: (g, x, z) => dryFlat(g, x, z, 16, 6), stamp: stampStonehenge },
  { key: 'ziggurat', name: 'The Ziggurat', r: 26, fits: (g, x, z) => dryFlat(g, x, z, 14, 6), stamp: stampZiggurat },
  { key: 'colossus', name: 'The Colossus', r: 11, fits: (g, x, z) => dryFlat(g, x, z, 10, 6), stamp: stampColossus },
  { key: 'clocktower', name: 'The Great Clock Tower', r: 9, fits: (g, x, z) => dryFlat(g, x, z, 8, 6), stamp: stampClockTower },
  { key: 'rotunda', name: 'The Grand Rotunda', r: 18, fits: (g, x, z) => dryFlat(g, x, z, 16, 8), stamp: stampRotunda },
  { key: 'arch', name: 'The Triumphal Arch', r: 13, fits: (g, x, z) => dryFlat(g, x, z, 11, 6), stamp: stampArch },
  { key: 'windmill', name: 'The Great Windmill', r: 13, fits: (g, x, z) => dryFlat(g, x, z, 11, 8), stamp: stampWindmill },
];

export const LANDMARK_TYPES = TYPES;
export const LANDMARK_COUNT = TYPES.length;

// ---------------------------------------------------------------- placement
const cache = new Map();

/** Ring radius of wonder `i`: spread out, seeded, never overlapping. */
function ringRadius(i, seed) {
  return 1100 + i * 620 + Math.round((hash2(i * 3 + 1, i * 5 + 2, seed ^ 0x41) * 2 - 1) * 140);
}

/**
 * The one wonder of type `i` in this world, or null if no site fits. Pure
 * function of the seed, memoised: every chunk that asks for it gets the same
 * answer, which is what lets a wonder straddle a chunk border.
 */
export function landmarkAt(seed, gen, i) {
  if (i < 0 || i >= TYPES.length) return null;
  const key = (seed | 0) + ':' + i;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const lm = placeLandmark(seed | 0, gen, i);
  if (cache.size > 256) cache.clear();
  cache.set(key, lm);
  return lm;
}

function placeLandmark(seed, gen, i) {
  const type = TYPES[i];
  const R = ringRadius(i, seed);
  const a0 = hash2(i * 7 + 1, i * 11 + 3, seed ^ 0x51) * TAU;
  for (let k = 0; k < ANGLE_STEPS; k++) {
    const a = a0 + (k * TAU) / ANGLE_STEPS;
    const x = Math.round(Math.cos(a) * R);
    const z = Math.round(Math.sin(a) * R);
    if (!type.fits(gen, x, z)) continue;
    const wseed = (hash2(x, z, seed ^ 0x61) * 0x7ffffffe) | 0;
    return {
      id: 'w' + i,
      i,
      type: type.key,
      name: type.name,
      x,
      z,
      r: type.r,
      base: padBase(gen, x, z, type.r),
      seed: wseed,
      blocked: null,
    };
  }
  return null;
}

/** Wonders whose grounds can reach the chunk (cx, cz). */
export function landmarksNearChunk(seed, gen, cx, cz, margin = 5) {
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const out = [];
  for (let i = 0; i < TYPES.length; i++) {
    const lm = landmarkAt(seed, gen, i);
    if (!lm) continue;
    const R = lm.r + margin;
    if (lm.x + R < ox || lm.x - R > ox + CHUNK_X - 1) continue;
    if (lm.z + R < oz || lm.z - R > oz + CHUNK_Z - 1) continue;
    out.push(lm);
  }
  return out;
}

/** Nearest wonder to (x, z), or null. There is at most one of each kind. */
export function nearestLandmark(seed, gen, x, z, maxDist = 4096) {
  let best = null;
  let bestD = Infinity;
  for (let i = 0; i < TYPES.length; i++) {
    const lm = landmarkAt(seed, gen, i);
    if (!lm) continue;
    const d = Math.hypot(lm.x - x, lm.z - z);
    if (d < bestD) { bestD = d; best = lm; }
  }
  return best && bestD <= maxDist ? { landmark: best, dist: bestD } : null;
}

/** Columns kept clear of trees and flowers around a wonder. The stamper
 *  grades and paints this whole square, so nothing can stand inside it. */
export function landmarkBlockedColumns(lm) {
  if (lm.blocked) return lm.blocked;
  const s = new Set();
  const R = lm.r;
  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) s.add((lm.x + dx) + ',' + (lm.z + dz));
  }
  lm.blocked = s;
  return s;
}

// --------------------------------------------------------------- stamping
export function stampLandmark(gen, data, cx, cz, lm) {
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const R = lm.r + 6;
  if (lm.x + R < ox || lm.x - R > ox + CHUNK_X - 1) return;
  if (lm.z + R < oz || lm.z - R > oz + CHUNK_Z - 1) return;
  const b = new Builder(gen, data, cx, cz);
  TYPES[lm.i].stamp(b, lm);
}

// ------------------------------------------------------------- the Dark Tower
// A black tiered spire on a crag: four shrinking drums, a ladder up the
// middle, balconies between the tiers, and one burning eye looking out.
function stampDarkTower(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 15, z - 15, x + 15, z + 15, base);
  for (let dz = -15; dz <= 15; dz++) {
    for (let dx = -15; dx <= 15; dx++) b.put(x + dx, base, z + dz, B.COBBLE);
  }

  const TIERS = [[6, 16], [5, 12], [4, 10], [3, 8]];
  let y = base + 1;
  for (const [rad, courses] of TIERS) {
    for (let k = 0; k < courses; k++, y++) {
      for (let dz = -rad; dz <= rad; dz++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const cheb = Math.max(Math.abs(dx), Math.abs(dz));
          if (cheb < rad - 1) { b.air(x + dx, y, z + dz); continue; }
          let id = B.STONE_BRICK;
          if (k === 0 || k % 6 === 5) id = B.COBBLE;
          else if ((k === 3 || k === 4) &&
            ((Math.abs(dx) === rad - 1 && dz === 0) || (Math.abs(dz) === rad - 1 && dx === 0))) {
            id = B.GLASS;   // arrow slits on the cardinal faces
          }
          b.put(x + dx, y, z + dz, id);
        }
      }
    }
    // balcony: a wider ledge course, then merlons on it
    const ledge = rad + 1;
    for (let dz = -ledge; dz <= ledge; dz++) {
      for (let dx = -ledge; dx <= ledge; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ledge) continue;
        b.put(x + dx, y, z + dz, B.COBBLE);
        if ((dx + dz) % 2 === 0) b.put(x + dx, y + 1, z + dz, B.STONE_BRICK);
      }
    }
    y += 1;   // the next tier rises out of the merlon course
  }
  const top = y - 1;

  // the ladder up the middle of the hollow drum
  b.ladder(x, z, base + 1, top);

  // the eye: a glass panel with a lamp burning behind it, near the summit
  const eyeY = top - 8;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      b.put(x + dx, eyeY + dy, z + 3, dx === 0 && dy === 0 ? B.LAMP : B.GLASS);
    }
  }

  // spire and the fire on top
  for (let k = 0; k <= 6; k++) {
    const half = Math.max(0, 3 - Math.floor((k + 1) / 2));
    b.slab(x - half, z - half, x + half, z + half, top + 1 + k, B.COBBLE);
  }
  b.put(x, top + 8, z, B.LAMP);
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    b.put(x + sx * 4, base + 2, z + sz * 4, B.BANNER);
  }
}

// -------------------------------------------------------------- the Great Arena
// A ruined elliptical amphitheatre: two storeys of arcades on one side, a
// collapsed arc and rubble on the other, a sand arena in the middle.
function stampColosseum(b, lm) {
  const { x, z, base } = lm;
  const A = 23;
  const C = 17;
  const R = lm.r;
  b.gradeRect(x - R, z - R, x + R, z + R, base);

  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) {
      const d = Math.hypot(dx / A, dz / C);
      const px = x + dx;
      const pz = z + dz;

      // the arena floor and the podium ring around it
      if (d < 0.56) { b.put(px, base, pz, B.SAND); continue; }
      if (d < 0.64) { b.put(px, base, pz, B.MARBLE); b.put(px, base + 1, pz, B.MARBLE); continue; }
      if (d > 1.0) { b.put(px, base, pz, B.COBBLE); continue; }

      // the wall: two storeys, arcades below, windows above
      const ang = Math.atan2(dz, dx);
      const seg = Math.floor(((ang + Math.PI) / TAU) * 64) % 64;
      const gate = seg % 16 <= 1;                       // four entrances
      const ruined = ang > 1.9 && ang < 3.3;            // one side is gone
      let hmax = 15;
      if (ruined) {
        hmax = 2 + Math.floor(hash2(px, pz, lm.seed ^ 0x71) * 4);
        if (hash2(px, pz, lm.seed ^ 0x72) < 0.3) {
          b.put(px, base + 1, pz, B.COBBLE);            // rubble at the foot
          if (hash2(px, pz, lm.seed ^ 0x73) < 0.5) b.put(px, base + 2, pz, B.COBBLE);
        }
      }
      for (let k = 1; k <= hmax; k++) {
        const yy = base + k;
        if (gate && k <= 15) { b.air(px, yy, pz); continue; }
        if (k <= 7) {
          // arcade: openings every fourth segment, stone above them
          if (!ruined && (seg % 4 === 1 || seg % 4 === 2)) {
            if (k >= 6) b.put(px, yy, pz, B.STONE_BRICK);
            else b.air(px, yy, pz);
            continue;
          }
        } else if (k === 8) {
          // the string course between the storeys
        } else if (!ruined && seg % 4 === 2 && k >= 10 && k <= 13) {
          b.air(px, yy, pz);   // upper windows
          continue;
        }
        b.put(px, yy, pz, k === 8 ? B.COBBLE : B.STONE_BRICK);
      }
      // parapet, where the wall still stands
      if (!ruined && !gate && (seg % 2 === 0)) b.put(px, base + 16, pz, B.STONE_BRICK);
    }
  }
}

// ----------------------------------------------------------- the Marble Temple
// A Parthenon: three-step crepidoma, a peristyle of marble columns, a cella
// with a door on the east, and a slate gable roof.
function stampParthenon(b, lm) {
  const { x, z, base } = lm;
  const x0 = x - 14;
  const x1 = x + 14;
  const z0 = z - 9;
  const z1 = z + 9;
  const zc = z;
  b.gradeRect(x0 - 4, z0 - 9, x1 + 4, z1 + 9, base);
  b.slab(x0 - 4, z0 - 9, x1 + 4, z1 + 9, base, B.MARBLE);   // the precinct

  // crepidoma: three steps, then the floor
  for (let k = 0; k <= 3; k++) {
    b.slab(x0 + k, z0 + k, x1 - k, z1 - k, base + k, B.MARBLE);
  }
  const floorY = base + 3;
  const colTop = floorY + 9;

  // peristyle: columns every three blocks around the perimeter
  for (let cx = x0 + 1; cx <= x1 - 1; cx += 3) {
    for (const cz of [z0 + 1, z1 - 1]) {
      b.column(cx, floorY + 1, colTop, cz, B.MARBLE);
      b.put(cx, colTop + 1, cz, B.MARBLE);   // capital
    }
  }
  for (let cz = z0 + 4; cz <= z1 - 4; cz += 3) {
    for (const cx of [x0 + 1, x1 - 1]) {
      b.column(cx, floorY + 1, colTop, cz, B.MARBLE);
      b.put(cx, colTop + 1, cz, B.MARBLE);
    }
  }

  // entablature: a marble band over the columns
  const entY = colTop + 2;
  for (let dx = x0; dx <= x1; dx++) {
    for (let dz = z0; dz <= z1; dz++) {
      const edge = dx - x0 < 2 || x1 - dx < 2 || dz - z0 < 2 || z1 - dz < 2;
      if (edge) b.put(dx, entY, dz, B.MARBLE);
      else b.air(dx, entY, dz);
    }
  }

  // the cella: an inner room with a door on the east wall
  const cx0 = x0 + 5;
  const cx1 = x1 - 5;
  const cz0 = z0 + 5;
  const cz1 = z1 - 5;
  for (let yy = floorY + 1; yy <= colTop; yy++) {
    for (let dx = cx0; dx <= cx1; dx++) {
      for (let dz = cz0; dz <= cz1; dz++) {
        const edge = dx === cx0 || dx === cx1 || dz === cz0 || dz === cz1;
        if (!edge) { b.air(dx, yy, dz); continue; }
        if (dx === cx1 && Math.abs(dz - zc) <= 1 && yy <= floorY + 3) continue; // the door
        b.put(dx, yy, dz, B.MARBLE);
      }
    }
  }
  // the cult statue: a marble block with a lamp burning above it
  b.box(x - 1, floorY + 1, z - 1, x + 1, floorY + 3, z + 1, B.MARBLE);
  b.put(x, floorY + 4, z, B.LAMP);

  // the roof: a slate prism, ridge along the long axis
  const halfD = 9;
  for (let o = -halfD; o <= halfD; o++) {
    const ry = entY + 1 + Math.round((halfD - Math.abs(o)) * 0.8);
    b.slab(x0 - 1, zc + o, x1 + 1, zc + o, ry, B.SLATE);
  }
  // pediments: marble triangles closing the two ends
  for (let yy = entY + 1; yy <= entY + 8; yy++) {
    const hw = Math.floor(halfD - (yy - entY - 1) / 0.8);
    if (hw < 0) break;
    b.slab(x0, zc - hw, x0, zc + hw, yy, B.MARBLE);
    b.slab(x1, zc - hw, x1, zc + hw, yy, B.MARBLE);
  }
}

// ---------------------------------------------------------- the Great Pyramid
// Eleven stepped tiers of sand, a corridor cut into the south face and a
// ladder up the hollow middle to a lamp in the king's chamber.
function stampPyramid(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 26, z - 26, x + 26, z + 26, base);
  b.slab(x - 26, z - 26, x + 26, z + 26, base, B.SAND);

  for (let k = 0; k <= 10; k++) {
    const half = 22 - 2 * k;
    const y0 = base + 1 + 2 * k;
    for (let dz = -half; dz <= half; dz++) {
      for (let dx = -half; dx <= half; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz)) >= half - 1;
        if (!ring && k < 10) continue;   // hollow inside, solid at the cap
        b.put(x + dx, y0, z + dz, B.SAND);
        b.put(x + dx, y0 + 1, z + dz, B.SAND);
      }
    }
  }

  // the entrance: a corridor through the south face into the hollow middle
  for (let dz = -25; dz <= -19; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      b.air(x + dx, base + 1, z + dz);
      b.air(x + dx, base + 2, z + dz);
      b.air(x + dx, base + 3, z + dz);
    }
  }
  // and the way back down out: a ladder to the chamber
  b.ladder(x, z, base + 1, base + 19);
  b.put(x, base + 20, z, B.LAMP);
}

// --------------------------------------------------------- the Pharos Lighthouse
// A tapered marble tower on a rocky cape: a ladder to the glass lantern room,
// a lamp over the sea, and a keeper's cottage on the quay.
function stampPharos(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 14, z - 14, x + 14, z + 14, base);
  for (let dz = -14; dz <= 14; dz++) {
    for (let dx = -14; dx <= 14; dx++) b.put(x + dx, base, z + dz, B.COBBLE);
  }

  // the tower: half-width 4 easing to 2 over 26 courses
  const H = 26;
  for (let k = 0; k < H; k++) {
    const yy = base + 1 + k;
    const half = 4 - Math.floor(k / 9);
    for (let dz = -half; dz <= half; dz++) {
      for (let dx = -half; dx <= half; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz)) >= half - 0;
        if (!ring) { b.air(x + dx, yy, z + dz); continue; }
        b.put(x + dx, yy, z + dz, k % 9 === 8 ? B.STONE_BRICK : B.MARBLE);
      }
    }
  }
  const top = base + H;
  b.ladder(x, z, base + 1, top);

  // the lantern room: glass all round, a lamp in the middle, a slate cap
  for (let dz = -3; dz <= 3; dz++) {
    for (let dx = -3; dx <= 3; dx++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dz)) === 3;
      if (!ring) { b.air(x + dx, top + 1, z + dz); continue; }
      b.put(x + dx, top + 1, z + dz, B.GLASS);
      b.put(x + dx, top + 2, z + dz, B.GLASS);
      if ((dx + dz) % 3 === 0) b.put(x + dx, top + 1, z + dz, B.MARBLE);
    }
  }
  b.put(x, top + 2, z, B.LAMP);
  for (let k = 0; k <= 3; k++) {
    const half = 3 - k;
    b.slab(x - half, z - half, x + half, z + half, top + 4 + k, B.SLATE);
  }

  // the keeper's cottage on the quay
  const hx0 = x - 3;
  const hx1 = x + 3;
  const hz0 = z + 6;
  const hz1 = z + 9;
  b.slab(hx0 - 1, hz0 - 1, hx1 + 1, hz1 + 1, base, B.COBBLE);
  for (let yy = base + 1; yy <= base + 4; yy++) {
    for (let dx = hx0; dx <= hx1; dx++) {
      for (let dz = hz0; dz <= hz1; dz++) {
        const edge = dx === hx0 || dx === hx1 || dz === hz0 || dz === hz1;
        if (!edge) { b.air(dx, yy, dz); continue; }
        if (dz === hz0 && dx === x && yy <= base + 2) continue;   // the door
        b.put(dx, yy, dz, (dx === hx0 || dx === hx1) && (dz === hz0 || dz === hz1) ? B.LOG : B.PLANKS);
      }
    }
  }
  b.put(hx0, base + 2, hz0 + 1, B.GLASS);
  b.put(hx1, base + 2, hz1 - 1, B.GLASS);
  for (let k = 0; k <= 2; k++) {
    b.slab(hx0 - 1, hz0 + k, hx1 + 1, hz0 + k, base + 5 + k, B.THATCH);
    b.slab(hx0 - 1, hz1 - k, hx1 + 1, hz1 - k, base + 5 + k, B.THATCH);
  }
  furnishRoom(b, { x0: hx0 + 1, z0: hz0 + 1, x1: hx1 - 1, z1: hz1 - 1, base, door: { x, z: hz0 } }, 'house', mulberry32(lm.seed));
}

// --------------------------------------------------------- the Standing Stones
// A ring of weathered monoliths around an axis-aligned horseshoe of trilithons
// and an altar stone: the oldest wonder in the world.
function stampStonehenge(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 18, z - 18, x + 18, z + 18, base);
  for (let dz = -18; dz <= 18; dz++) {
    for (let dx = -18; dx <= 18; dx++) b.put(x + dx, base, z + dz, B.GRASS);
  }

  // the outer ring: sixteen monoliths of varying height
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * TAU;
    const px = x + Math.round(Math.cos(a) * 13);
    const pz = z + Math.round(Math.sin(a) * 13);
    const h = 5 + Math.floor(hash2(px, pz, lm.seed ^ 0x81) * 3);
    b.column(px, base + 1, base + h, pz, B.STONE);
  }

  // the inner horseshoe: four trilithons on the axes, facing the centre
  for (const [dx, dz] of [[7, 0], [-7, 0], [0, 7], [0, -7]]) {
    const along = dx === 0;
    for (const s of [-2, 2]) {
      const px = x + dx + (along ? s : 0);
      const pz = z + dz + (along ? 0 : s);
      b.column(px, base + 1, base + 7, pz, B.STONE);
    }
    for (let s = -2; s <= 2; s++) {
      b.put(x + dx + (along ? s : 0), base + 8, z + dz + (along ? 0 : s), B.STONE);
    }
  }

  // the altar stone, and a fallen one beside the ring
  b.slab(x - 1, z - 1, x + 1, z + 1, base + 1, B.STONE);
  b.put(x + 15, base + 1, z + 3, B.STONE);
  b.put(x + 15, base + 1, z + 4, B.STONE);
}

// ------------------------------------------------------------------ the Ziggurat
// Six brick tiers stepping up to a shrine, with a broad stepped ramp up the
// front and a lamp burning on the topmost platform.
function stampZiggurat(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 26, z - 26, x + 26, z + 26, base);
  for (let dz = -26; dz <= 26; dz++) {
    for (let dx = -26; dx <= 26; dx++) b.put(x + dx, base, z + dz, B.COBBLE);
  }

  // the tiers: solid boxes, each two blocks smaller on every side
  for (let k = 0; k <= 5; k++) {
    const half = 12 - 2 * k;
    const y0 = base + 1 + 3 * k;
    b.box(x - half, y0, z - half, x + half, y0 + 2, z + half, B.BRICK);
  }
  const topY = base + 16;

  // the ramp: a stepped causeway from the plain to the shrine platform
  for (let m = 0; m <= 21; m++) {
    const yy = base + 1 + Math.floor((m * 15) / 21);
    const pz = z - 23 + m;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = base; dy <= yy; dy++) b.put(x + dx, dy, pz, B.STONE_BRICK);
    }
  }

  // the shrine on top: walls, a door, a lamp and banners
  for (let yy = topY + 1; yy <= topY + 4; yy++) {
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const edge = Math.abs(dx) === 2 || Math.abs(dz) === 2;
        if (!edge) { b.air(x + dx, yy, z + dz); continue; }
        if (dz === -2 && dx === 0 && yy <= topY + 2) continue;   // the door
        if (yy === topY + 3 && (Math.abs(dx) === 2 || Math.abs(dz) === 2) && (dx + dz) % 2 === 0) {
          b.put(x + dx, yy, z + dz, B.GLASS);
          continue;
        }
        b.put(x + dx, yy, z + dz, B.BRICK);
      }
    }
  }
  b.slab(x - 2, z - 2, x + 2, z + 2, topY + 5, B.STONE_BRICK);
  b.put(x, topY + 1, z, B.LAMP);
  b.put(x - 2, topY + 5, z - 2, B.BANNER);
  b.put(x + 2, topY + 5, z + 2, B.BANNER);
}

// ------------------------------------------------------------------- the Colossus
// A marble giant on a brick pedestal: one arm raised in greeting, a gold crown,
// and banners at the foot of the stairs.
function stampColossus(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 11, z - 11, x + 11, z + 11, base);
  for (let dz = -11; dz <= 11; dz++) {
    for (let dx = -11; dx <= 11; dx++) b.put(x + dx, base, z + dz, B.COBBLE);
  }

  // the pedestal, with steps on the front
  b.box(x - 5, base + 1, z - 5, x + 5, base + 3, z + 5, B.STONE_BRICK);
  for (let k = 0; k <= 3; k++) {
    b.slab(x - 2, z + 6 + k, x + 2, z + 6 + k, base + 3 - k, B.STONE_BRICK);
  }
  b.put(x - 3, base + 2, z + 6, B.BANNER);
  b.put(x + 3, base + 2, z + 6, B.BANNER);

  // the figure, standing on the pedestal top
  const py = base + 4;
  // legs
  b.box(x - 3, py, z - 1, x - 2, py + 7, z + 1, B.MARBLE);
  b.box(x + 2, py, z - 1, x + 3, py + 7, z + 1, B.MARBLE);
  // torso
  b.box(x - 3, py + 8, z - 1, x + 3, py + 14, z + 1, B.MARBLE);
  // the lowered arm
  b.box(x - 5, py + 8, z - 1, x - 4, py + 12, z, B.MARBLE);
  // the raised arm, in greeting
  b.box(x + 4, py + 8, z - 1, x + 5, py + 17, z, B.MARBLE);
  b.box(x + 4, py + 18, z - 1, x + 5, py + 19, z, B.MARBLE);   // the fist
  // head, eyes and a crown of gold
  b.box(x - 1, py + 15, z - 1, x + 1, py + 17, z + 1, B.MARBLE);
  b.put(x - 1, py + 17, z + 1, B.GLASS);
  b.put(x + 1, py + 17, z + 1, B.GLASS);
  b.put(x, py + 18, z, B.GOLD_ORE);
  b.put(x - 1, py + 18, z, B.GOLD_ORE);
  b.put(x + 1, py + 18, z, B.GOLD_ORE);
}

// --------------------------------------------------------- the Great Clock Tower
// A brick shaft with clock faces of light on all four sides, a belfry, a slate
// spire, and a ladder all the way up.
function stampClockTower(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 9, z - 9, x + 9, z + 9, base);
  for (let dz = -9; dz <= 9; dz++) {
    for (let dx = -9; dx <= 9; dx++) b.put(x + dx, base, z + dz, B.COBBLE);
  }

  // the shaft: five by five, brick with stone corners
  const H = 32;
  for (let k = 0; k < H; k++) {
    const yy = base + 1 + k;
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz)) >= 1;
        if (!ring) { b.air(x + dx, yy, z + dz); continue; }
        const corner = Math.abs(dx) === 2 && Math.abs(dz) === 2;
        b.put(x + dx, yy, z + dz, corner || k % 8 === 7 ? B.STONE_BRICK : B.BRICK);
      }
    }
  }
  // the door and the ladder
  b.air(x, base + 1, z + 2);
  b.air(x, base + 2, z + 2);
  b.ladder(x, z, base + 1, base + H);

  // clock faces: a lit dial with stone hands on each of the four sides
  const cy = base + 24;
  for (let dy = -1; dy <= 1; dy++) {
    for (let d = -1; d <= 1; d++) {
      let id = B.SCREEN;
      if (dy === 0 && d === 0) id = B.LAMP;
      else if (dy === 0 || d === 0) id = B.STONE_BRICK;
      b.put(x + d, cy + dy, z + 2, id);
      b.put(x + d, cy + dy, z - 2, id);
      b.put(x + 2, cy + dy, z + d, id);
      b.put(x - 2, cy + dy, z + d, id);
    }
  }

  // the belfry, then the spire
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dz)) >= 1;
      if (!ring) { b.air(x + dx, base + H + 1, z + dz); continue; }
      b.put(x + dx, base + H + 1, z + dz, B.GLASS);
      b.put(x + dx, base + H + 2, z + dz, B.GLASS);
    }
  }
  b.put(x, base + H + 2, z, B.LAMP);
  for (let k = 0; k <= 6; k++) {
    const half = 3 - Math.floor((k + 1) / 2);
    b.slab(x - Math.max(0, half), z - Math.max(0, half), x + Math.max(0, half), z + Math.max(0, half),
      base + H + 3 + k, B.SLATE);
  }
  b.put(x, base + H + 10, z, B.BANNER);
}

// ----------------------------------------------------------- the Grand Rotunda
// A marble drum under a slate dome: a columned interior, a fountain at the
// centre and an oculus of glass at the top.
function stampRotunda(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 18, z - 18, x + 18, z + 18, base);
  for (let dz = -18; dz <= 18; dz++) {
    for (let dx = -18; dx <= 18; dx++) b.put(x + dx, base, z + dz, B.MARBLE);
  }

  // the drum: a marble wall, open to the sky inside
  const WALL = 11;
  for (let yy = base + 1; yy <= base + WALL; yy++) {
    for (let dz = -13; dz <= 13; dz++) {
      for (let dx = -13; dx <= 13; dx++) {
        const d2 = dx * dx + dz * dz;
        if (d2 < 100 || d2 > 169) continue;
        if (dz > 8 && Math.abs(dx) <= 1 && yy <= base + 4) continue;   // the door
        b.put(x + dx, yy, z + dz, B.MARBLE);
      }
    }
  }
  // columns inside, a fountain at the centre, lamps around
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU + TAU / 16;
    b.column(x + Math.round(Math.cos(a) * 8), base + 1, base + WALL, z + Math.round(Math.sin(a) * 8), B.MARBLE);
  }
  fountain(b, x, z, base);

  // the dome: slate discs shrinking to an oculus
  for (let k = 0; k <= 10; k++) {
    const r = Math.round(13 * Math.cos((k / 11) * (TAU / 4)));
    if (r < 1) break;
    for (let dz = -r; dz <= r; dz++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dz * dz > r * r) continue;
        b.put(x + dx, base + WALL + 1 + k, z + dz, B.SLATE);
      }
    }
  }
  const apex = base + WALL + 12;
  b.put(x, apex, z, B.GLASS);
}

// ---------------------------------------------------------- the Triumphal Arch
// A stone gateway: two piers, a stepped arch between them and an attic story
// with obelisks on top, banners on both faces.
function stampArch(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 13, z - 13, x + 13, z + 13, base);
  for (let dz = -13; dz <= 13; dz++) {
    for (let dx = -13; dx <= 13; dx++) b.put(x + dx, base, z + dz, B.COBBLE);
  }

  // the piers and the attic
  b.box(x - 8, base + 1, z - 3, x - 3, base + 16, z + 3, B.STONE_BRICK);
  b.box(x + 3, base + 1, z - 3, x + 8, base + 16, z + 3, B.STONE_BRICK);
  b.box(x - 8, base + 17, z - 3, x + 8, base + 20, z + 3, B.STONE_BRICK);

  // the opening: a stepped arch, highest in the middle, with spandrel stone
  // filling the curve up to the attic
  for (let dx = -2; dx <= 2; dx++) {
    const crown = base + 16 - Math.abs(dx);
    for (let dz = -3; dz <= 3; dz++) {
      for (let yy = base + 1; yy <= crown; yy++) b.air(x + dx, yy, z + dz);
      for (let yy = crown + 1; yy <= base + 16; yy++) b.put(x + dx, yy, z + dz, B.STONE_BRICK);
    }
  }

  // banners on both faces, obelisks on the attic
  for (const sx of [-5, 5]) {
    b.put(x + sx, base + 13, z - 3, B.BANNER);
    b.put(x + sx, base + 13, z + 3, B.BANNER);
  }
  for (const sx of [-7, 7]) {
    b.column(x + sx, base + 21, base + 23, z, B.MARBLE);
    b.put(x + sx, base + 24, z, B.GOLD_ORE);
  }
}

// ---------------------------------------------------------- the Great Windmill
// A plank tower with a slate cap and a wheel of sails: four arms of canvas
// crossing in front of the cap, a ladder inside and a door to the meadow.
function stampWindmill(b, lm) {
  const { x, z, base } = lm;
  b.gradeRect(x - 13, z - 13, x + 13, z + 13, base);
  for (let dz = -13; dz <= 13; dz++) {
    for (let dx = -13; dx <= 13; dx++) b.put(x + dx, base, z + dz, B.GRASS);
  }

  // the tower: half-width 3 easing to 2
  const H = 14;
  for (let k = 0; k < H; k++) {
    const yy = base + 1 + k;
    const half = k < 7 ? 3 : 2;
    for (let dz = -half; dz <= half; dz++) {
      for (let dx = -half; dx <= half; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz)) >= half - 0;
        if (!ring) { b.air(x + dx, yy, z + dz); continue; }
        b.put(x + dx, yy, z + dz, k < 2 ? B.BRICK : B.PLANKS);
      }
    }
  }
  // door, ladder and the cap
  b.air(x, base + 1, z + 3);
  b.air(x, base + 2, z + 3);
  b.ladder(x, z, base + 1, base + H);
  for (let k = 0; k <= 3; k++) {
    const half = 3 - k;
    b.slab(x - half, z - half, x + half, z + half, base + H + 1 + k, B.SLATE);
  }

  // the wheel: an axle out of the cap and four arms of sail
  const hubY = base + H + 1;
  const hubZ = z + 4;
  b.put(x, hubY, z + 3, B.LOG);
  b.put(x, hubY, hubZ, B.LOG);
  for (let k = 1; k <= 8; k++) {
    b.put(x + k, hubY + k, hubZ, B.SAIL);
    b.put(x - k, hubY + k, hubZ, B.SAIL);
    b.put(x + k, hubY - k, hubZ, B.SAIL);
    b.put(x - k, hubY - k, hubZ, B.SAIL);
  }
  b.put(x, hubY + 9, hubZ, B.SAIL);
  b.put(x, hubY - 9, hubZ, B.SAIL);
}