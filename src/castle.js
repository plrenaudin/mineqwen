// Castles: the rarest settlement of the three. One on a hill every few
// hundred thousand blocks, and when you find one it is a proper place:
// curtain walls with merlons, four corner towers, a gatehouse, a keep you can
// climb to the battlements, and a courtyard with a well and a garden.
//
// Pure logic (no THREE/DOM), derived from the seed alone, never saved.

import { hash2, mulberry32 } from './noise.js';
import { B } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL, TREE_LINE } from './worldgen.js';
import { Builder, STYLE, furnishRoom, plantTree } from './stamp.js';

const TAU = Math.PI * 2;

export const CASTLE_CELL_CHUNKS = 24;   // 384 blocks between castle sites
export const CASTLE_CHANCE = 0.22;      // ... and most of those are empty ground
export const CASTLE_RADIUS = 26;        // the walled yard
const WALL_H = 9;
const WALL_T = 2;

// ------------------------------------------------------------------ names
const CASTLE_A = ['Raven', 'Stone', 'Grey', 'Hollow', 'Iron', 'Winter', 'Thorn',
  'Black', 'Old', 'High', 'Wolf', 'Storm'];
const CASTLE_B = ['castle', 'keep', 'hold', 'fell', 'crag', 'reach', 'barrow', 'spire'];

const cache = new Map();

export function castleAtCell(seed, gen, ccx, ccz) {
  const key = (seed | 0) + ':' + ccx + ',' + ccz;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const c = buildCastle(seed | 0, gen, ccx, ccz);
  if (cache.size > 512) cache.clear();
  cache.set(key, c);
  return c;
}

/** Castles whose grounds can reach the chunk (cx, cz). */
export function castlesNearChunk(seed, gen, cx, cz, margin = 3) {
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const cell = CASTLE_CELL_CHUNKS * CHUNK_X;
  const ccx = Math.floor(ox / cell);
  const ccz = Math.floor(oz / cell);
  const out = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const c = castleAtCell(seed, gen, ccx + dx, ccz + dz);
      if (!c) continue;
      if (c.x + c.r + margin < ox || c.x - c.r - margin > ox + CHUNK_X - 1) continue;
      if (c.z + c.r + margin < oz || c.z - c.r - margin > oz + CHUNK_Z - 1) continue;
      out.push(c);
    }
  }
  return out;
}

/** Nearest castle to (x, z), or null. */
export function nearestCastle(seed, gen, x, z, maxDist = 2048) {
  const cell = CASTLE_CELL_CHUNKS * CHUNK_X;
  const ccx = Math.floor(x / cell);
  const ccz = Math.floor(z / cell);
  const span = Math.max(1, Math.ceil(maxDist / cell));
  let best = null;
  let bestD = Infinity;
  for (let ring = 0; ring <= span; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const c = castleAtCell(seed, gen, ccx + dx, ccz + dz);
        if (!c) continue;
        const d = Math.hypot(c.x - x, c.z - z);
        if (d < bestD) { bestD = d; best = c; }
      }
    }
  }
  return best && bestD <= maxDist ? { castle: best, dist: bestD } : null;
}

function buildCastle(seed, gen, ccx, ccz) {
  if (hash2(ccx * 11 + 3, ccz * 13 - 7, seed ^ 0x1a2b3c4d) > CASTLE_CHANCE) return null;

  const cell = CASTLE_CELL_CHUNKS * CHUNK_X;
  const jx = Math.round((hash2(ccx + 5, ccz - 3, seed ^ 0x2b3c4d5e) * 2 - 1) * 20);
  const jz = Math.round((hash2(ccx - 9, ccz + 7, seed ^ 0x3c4d5e6f) * 2 - 1) * 20);
  const cx = ccx * cell + (cell >> 1) + jx;
  const cz = ccz * cell + (cell >> 1) + jz;

  // A castle wants a hill you can defend, not a swamp: dry ground, not too
  // high, and the yard can be levelled (the keep levels its own pad).
  let min = 1e9;
  let max = -1e9;
  for (let dz = -CASTLE_RADIUS; dz <= CASTLE_RADIUS; dz += 3) {
    for (let dx = -CASTLE_RADIUS; dx <= CASTLE_RADIUS; dx += 3) {
      const h = gen.naturalHeight(cx + dx, cz + dz);
      if (h < SEA_LEVEL + 4 || h > TREE_LINE - 2) return null;
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  if (max - min > 18) return null;

  const cseed = (hash2(cx, cz, seed ^ 0x5c6d7e8f) * 0x7ffffffe) | 0;
  const base = Math.max(min, max - 4);   // level the yard near the top of the pad
  return {
    id: ccx + ',' + ccz,
    x: cx,
    z: cz,
    r: CASTLE_RADIUS + 8,
    base,
    seed: cseed,
    name: castleName(cseed),
    gate: gateSide(cseed),
    blocked: null,
  };
}

function castleName(cseed) {
  const a = CASTLE_A[Math.floor(hash2(cseed, 91, 0x8181) * CASTLE_A.length)];
  const b = CASTLE_B[Math.floor(hash2(cseed, 93, 0x9292) * CASTLE_B.length)];
  return a + ' ' + b.charAt(0).toUpperCase() + b.slice(1);
}

function gateSide(cseed) {
  const i = Math.floor(hash2(cseed, 95, 0xa3a3) * 4);
  return ['x0', 'x1', 'z0', 'z1'][i];
}

/** Columns kept clear of trees and flowers around a castle. */
export function castleBlockedColumns(c) {
  if (c.blocked) return c.blocked;
  const s = new Set();
  const R = CASTLE_RADIUS + 3;
  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) s.add((c.x + dx) + ',' + (c.z + dz));
  }
  c.blocked = s;
  return s;
}

// --------------------------------------------------------------- stamping
export function stampCastle(gen, data, cx, cz, c) {
  const b = new Builder(gen, data, cx, cz);
  const R = CASTLE_RADIUS;
  const base = c.base;
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const touches = (x0, x1, z0, z1) =>
    x1 >= ox && x0 < ox + CHUNK_X && z1 >= oz && z0 < oz + CHUNK_Z;

  if (!touches(c.x - R - 10, c.x + R + 10, c.z - R - 10, c.z + R + 10)) return;

  // ---- level the yard (the keep and the barracks level their own pads)
  b.gradeRect(c.x - R - 2, c.z - R - 2, c.x + R + 2, c.z + R + 2, base);
  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) {
      const path = Math.abs(dx) <= 2 || Math.abs(dz) <= 2;
      b.put(c.x + dx, base, c.z + dz, path ? B.COBBLE : B.GRASS);
    }
  }

  // ---- curtain wall with merlons
  const put = (x, y, z, id) => b.put(x, y, z, id);
  for (let t = -R; t <= R; t++) {
    for (let k = 0; k < WALL_T; k++) {
      const off = R - k;
      for (let y = base + 1; y <= base + WALL_H; y++) {
        put(c.x + t, y, c.z - off, B.STONE_BRICK);
        put(c.x + t, y, c.z + off, B.STONE_BRICK);
        put(c.x - off, y, c.z + t, B.STONE_BRICK);
        put(c.x + off, y, c.z + t, B.STONE_BRICK);
      }
    }
    // merlons: every other block along the top
    if (t % 2 === 0) {
      put(c.x + t, base + WALL_H + 1, c.z - R, B.STONE_BRICK);
      put(c.x + t, base + WALL_H + 1, c.z + R, B.STONE_BRICK);
      put(c.x - R, base + WALL_H + 1, c.z + t, B.STONE_BRICK);
      put(c.x + R, base + WALL_H + 1, c.z + t, B.STONE_BRICK);
    }
  }
  // banners hanging off the wall walk
  for (let t = -R + 6; t <= R - 6; t += 12) {
    put(c.x + t, base + WALL_H, c.z - R + 1, B.BANNER);
    put(c.x + t, base + WALL_H, c.z + R - 1, B.BANNER);
  }

  // ---- the gate: an opening through the wall, flanked by two towers
  stampGatehouse(b, c, base);

  // ---- corner towers
  // ---- corner towers, each with its door cut through the wall into the yard
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const door = Math.abs(sx) >= Math.abs(sz)
      ? (sx > 0 ? '-x' : '+x')
      : (sz > 0 ? '-z' : '+z');
    stampTower(b, c.x + sx * R, c.z + sz * R, base, 15, door, 3);
  }

  // ---- the keep, set back from the middle so the yard has room
  const kx = c.x;
  const kz = c.z + 8;
  stampKeep(b, c, kx, kz, base);

  // ---- courtyard furniture: a well, a garden, a barracks
  stampWell(b, c.x - 8, c.z - 8, base);
  stampBarracks(b, c, c.x + 9, c.z - 8, base);
  for (const [dx, dz] of [[-10, 6], [-6, 10], [10, 8]]) {
    plantTree(b, c.x + dx, c.z + dz, base, 5);
  }
}

function stampTower(b, x, z, base, height, door = '+z', depth = 2) {
  const R = 3;
  const top = base + height;
  // the ladder shaft, in the corner of the three-by-three core
  const hx = x - 1;
  const hz = z - 1;

  // hollow drum: a two-thick wall, air inside, a plank floor every four
  // courses — and a ladder up the corner, because there is no room in a drum
  // this tight to turn a flight of stairs around in
  for (let y = base + 1; y <= top; y++) {
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz)) >= R - 1;
        b.put(x + dx, y, z + dz, ring ? B.STONE_BRICK : B.AIR);
      }
    }
    if (y > base + 1 && y < top && (y - base) % 4 === 0) {
      for (let dz = -R + 2; dz <= R - 2; dz++) {
        for (let dx = -R + 2; dx <= R - 2; dx++) {
          if (x + dx === hx && z + dz === hz) continue;   // the shaft stays open
          b.put(x + dx, y, z + dz, B.PLANKS);
        }
      }
    }
  }
  b.ladder(hx, hz, base + 1, top);

  // a postern: courses of air through the wall, so the drum is a room you can
  // actually stand in. The corner towers sit where two leaves of the curtain
  // wall meet, so theirs is cut a block deeper to get through to the yard.
  const [ex, ez] = { '+x': [1, 0], '-x': [-1, 0], '+z': [0, 1], '-z': [0, -1] }[door] || [0, 1];
  for (let k = R - 1; k < R - 1 + depth; k++) {
    b.air(x + ex * k, base + 1, z + ez * k);
    b.air(x + ex * k, base + 2, z + ez * k);
  }

  // arrow slits, then merlons around the walk
  for (const [dx, dz] of [[-R, 0], [R, 0], [0, -R], [0, R]]) {
    b.put(x + dx, top - 2, z + dz, B.GLASS);
  }
  for (let dz = -R; dz <= R; dz++) {
    for (let dx = -R; dx <= R; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== R) continue;
      if ((dx + dz) % 2 === 0) b.put(x + dx, top + 1, z + dz, B.STONE_BRICK);
    }
  }
  b.put(x, top + 1, z, B.BANNER);
}

function stampGatehouse(b, c, base) {
  const R = CASTLE_RADIUS;
  const at = { x0: [c.x - R, c.z], x1: [c.x + R, c.z], z0: [c.x, c.z - R], z1: [c.x, c.z + R] }[c.gate];
  const along = c.gate === 'x0' || c.gate === 'x1';
  const gx = at[0];
  const gz = at[1];
  // the passage: three wide, four tall, clear through the wall
  for (let t = -1; t <= 1; t++) {
    for (let k = 0; k < WALL_T + 1; k++) {
      const off = R - k;
      for (let y = base + 1; y <= base + 4; y++) {
        if (along) b.air(gx + (gx > c.x ? k : -k), y, gz + t);
        else b.air(gx + t, y, gz + (gz > c.z ? k : -k));
      }
    }
  }
  // flanking towers and a crenellated cap over the gate
  const flank = along ? (gx > c.x ? '+x' : '-x') : (gz > c.z ? '+z' : '-z');
  for (const t of [-3, 3]) {
    stampTower(b, along ? gx : gx + t, along ? gz + t : gz, base, 13, flank);
  }
  for (let t = -3; t <= 3; t++) {
    if (along) b.box(gx - 1, base + 5, gz + t, gx + 1, base + 6, gz + t, B.STONE_BRICK);
    else b.box(gx + t, base + 5, gz - 1, gx + t, base + 6, gz + 1, B.STONE_BRICK);
  }
  b.put(along ? gx : gx - 2, base + 5, along ? gz - 2 : gz, B.BANNER);
  b.put(along ? gx : gx + 2, base + 5, along ? gz + 2 : gz, B.BANNER);
}

function stampKeep(b, c, kx, kz, base) {
  const W = 13;
  const D = 11;
  const STOREYS = 4;
  const FH = 4;
  const x0 = kx - (W >> 1);
  const x1 = x0 + W - 1;
  const z0 = kz - (D >> 1);
  const z1 = z0 + D - 1;
  const S = STYLE.stone;
  const top = base + FH * STOREYS;

  b.gradeRect(x0 - 2, z0 - 2, x1 + 2, z1 + 2, base);
  b.slab(x0, z0, x1, z1, base, B.STONE_BRICK);
  for (let s = 1; s <= STOREYS; s++) {
    const yHi = base + s * FH;
    for (let y = yHi - FH + 1; y <= yHi; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const edge = x === x0 || x === x1 || z === z0 || z === z1;
          if (edge) b.put(x, y, z, B.STONE_BRICK);
          else if (y === yHi && s < STOREYS) b.put(x, y, z, B.PLANKS);
          else b.air(x, y, z);
        }
      }
    }
    // windows and, on the floors above the hall, arrow slits
    const wy = base + (s - 1) * FH + 2;
    for (const [wx, wz] of [[x0, kz], [x1, kz], [kx, z0], [kx, z1]]) {
      b.put(wx, wy, wz, B.GLASS);
      b.put(wx, wy + 1, wz, B.GLASS);
    }
  }

  // the great hall on the ground floor, offices above. The stair core is a set
  // of flights zig-zagging up the corner, each with its own well through the
  // floors, because a keep you cannot climb to the battlements is just a box
  // with windows.
  let seedState = (kx * 19349663) ^ (kz * 83492791) ^ (c.seed | 0);
  const rand = mulberry32(seedState);
  const core = b.stairCore(b, { x0: x0 + 1, z0: z0 + 1, x1: x0 + 2, z1: z0 + FH },
    base, STOREYS, FH, B.PLANKS);
  furnishRoom(b, { x0: x0 + 1, z0: z0 + 1, x1: x1 - 1, z1: z1 - 1, base, door: { x: kx, z: z1 }, keep: core.keep }, 'bank', rand);
  for (let s = 1; s < STOREYS; s++) {
    furnishRoom(b, {
      x0: x0 + 1, z0: z0 + 1, x1: x1 - 1, z1: z1 - 1,
      base: base + s * FH, door: null, keep: core.keep,
    }, 'office', rand);
  }
  // a long table down the hall, because a keep without a hall is a tower
  for (let x = x0 + 3; x <= x1 - 3; x++) b.put(x, base + 1, kz, B.TABLE);
  for (let x = x0 + 3; x <= x1 - 3; x += 2) {
    b.put(x, base + 1, kz - 1, B.CHAIR);
    b.put(x, base + 1, kz + 1, B.CHAIR);
  }

  // the door faces the yard
  const doorZ = c.gate === 'z1' ? z0 : c.gate === 'z0' ? z1 : kz;
  const doorX = c.gate === 'x0' ? x1 : c.gate === 'x1' ? x0 : kx;
  b.air(doorX, base + 1, c.gate === 'x0' || c.gate === 'x1' ? doorZ : doorZ);
  b.air(doorX, base + 2, c.gate === 'x0' || c.gate === 'x1' ? doorZ : doorZ);

  // battlements and corner banners
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    for (let z = z0 - 1; z <= z1 + 1; z++) {
      const edge = x === x0 - 1 || x === x1 + 1 || z === z0 - 1 || z === z1 + 1;
      if (!edge) continue;
      b.put(x, top + 1, z, B.STONE_BRICK);
      if ((x + z) % 2 === 0) b.put(x, top + 2, z, B.STONE_BRICK);
    }
  }
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    b.put(kx + sx * ((W >> 1) + 1), top + 2, kz + sz * ((D >> 1) + 1), B.BANNER);
  }
  b.put(kx, top + 1, kz, B.LAMP);
}

function stampWell(b, x, z, base) {
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      b.put(x + dx, base, z + dz, B.COBBLE);
      if (dx !== 0 || dz !== 0) b.put(x + dx, base + 1, z + dz, B.COBBLE);
    }
  }
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    b.column(x + dx, base + 2, base + 4, z + dz, B.LOG);
  }
  b.slab(x - 1, z - 1, x + 1, z + 1, base + 5, B.THATCH);
}

function stampBarracks(b, c, x, z, base) {
  const W = 9;
  const D = 7;
  const x0 = x - (W >> 1);
  const x1 = x0 + W - 1;
  const z0 = z - (D >> 1);
  const z1 = z0 + D - 1;
  b.gradeRect(x0 - 1, z0 - 1, x1 + 1, z1 + 1, base);
  b.slab(x0, z0, x1, z1, base, B.PLANKS);
  for (let y = base + 1; y <= base + 4; y++) {
    for (let zz = z0; zz <= z1; zz++) {
      for (let xx = x0; xx <= x1; xx++) {
        const edge = xx === x0 || xx === x1 || zz === z0 || zz === z1;
        b.put(xx, y, zz, edge ? ((xx === x0 || xx === x1) && (zz === z0 || zz === z1) ? B.LOG : B.PLANKS) : B.AIR);
      }
    }
  }
  b.air(x0, base + 1, z);
  b.air(x0, base + 2, z);
  b.put(x0, base + 2, z, B.GLASS);
  // a pitched plank roof
  const half = (D - 1) >> 1;
  for (let k = 0; k <= half; k++) {
    b.slab(x0 - 1, z0 + k, x1 + 1, z0 + k, base + 5 + k, B.SLATE);
    b.slab(x0 - 1, z1 - k, x1 + 1, z1 - k, base + 5 + k, B.SLATE);
  }
  const rand = mulberryish(c.seed ^ (x * 31) ^ z);
  furnishRoom(b, { x0: x0 + 1, z0: z0 + 1, x1: x1 - 1, z1: z1 - 1, base, door: { x: x0 + 1, z } }, 'shop', rand);
}

const mulberryish = mulberry32;

export { TAU };