// Villages: deterministic site picking, layout, block stamping and the
// villager spawn points. Pure logic (no THREE/DOM), unit-testable.
//
// Everything is derived from the world seed alone, so the same world always
// grows the same village in the same place — and nothing about a village is
// ever written to the save (only player edits are).
//
// A village is a jittered grid of cells; each cell either hosts one site or
// not. A site is a flat, temperate, above-sea-level patch of grass holding a
// well, a cobbled crossroads, a few thatched houses and some hay bales.

import { hash2, mulberry32 } from './noise.js';
import { B } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL, TREE_LINE } from './worldgen.js';
import { Builder, furnishRoom } from './stamp.js';
import { cityAtCell, CITY_CELL_CHUNKS, CITY_RADIUS, CITY_BLEND } from './city.js';

const TAU = Math.PI * 2;

export const VILLAGE_CELL_CHUNKS = 6;  // 96 blocks between cell centres
export const VILLAGE_CHANCE = 0.8;     // fraction of cells that even try
export const VILLAGE_JITTER = 16;      // blocks a site may drift from its centre
export const VILLAGE_RADIUS = 24;      // a village never leaves this disc
export const VILLAGE_MAX_HOUSES = 6;
const WALL_H = 4;                      // wall courses above the floor
// Read lazily: worldgen imports us, so TREE_LINE is not initialised yet when
// this module is evaluated.
const siteMaxHeight = () => TREE_LINE - 4;   // below the forest line, like the trees
const SITE_MAX_RELIEF = 8;                  // how bumpy a site may be

// ------------------------------------------------------------------ names
const NAME_A = ['Ash', 'Bram', 'Cold', 'Elder', 'Fen', 'Gray', 'Hollow', 'Mill',
  'Nor', 'Oak', 'Pine', 'Red', 'Stone', 'Thorn', 'Wold', 'Wyn'];
const NAME_B = ['ford', 'ham', 'bury', 'wick', 'field', 'dale', 'holm', 'gate',
  'worth', 'brook', 'stead', 'barrow'];

// --------------------------------------------------------------- placement
const cache = new Map();

/**
 * The village in one cell, or null. Memoised: the terrain probe below is
 * ~600 surface samples, so it must never run twice for the same cell.
 */
export function villageAtCell(seed, gen, vcx, vcz) {
  const key = (seed | 0) + ':' + vcx + ',' + vcz;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  const v = buildVillage(seed | 0, gen, vcx, vcz);
  if (cache.size > 2048) cache.clear();
  cache.set(key, v);
  return v;
}

/** Villages whose disc can reach the chunk (cx, cz). */
export function villagesNearChunk(seed, gen, cx, cz, margin = 4) {
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const cell = VILLAGE_CELL_CHUNKS * CHUNK_X;
  const pcx = Math.floor(ox / cell);
  const pcz = Math.floor(oz / cell);
  const out = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const v = villageAtCell(seed, gen, pcx + dx, pcz + dz);
      if (!v) continue;
      if (v.x + v.r + margin < ox || v.x - v.r - margin > ox + CHUNK_X - 1) continue;
      if (v.z + v.r + margin < oz || v.z - v.r - margin > oz + CHUNK_Z - 1) continue;
      out.push(v);
    }
  }
  return out;
}

/** Nearest village to (x, z), or null. `maxDist` is in blocks. */
export function nearestVillage(seed, gen, x, z, maxDist = 640) {
  const cell = VILLAGE_CELL_CHUNKS * CHUNK_X;
  const pcx = Math.floor(x / cell);
  const pcz = Math.floor(z / cell);
  const span = Math.max(1, Math.ceil(maxDist / cell));
  let best = null;
  let bestD = Infinity;
  for (let ring = 0; ring <= span; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const v = villageAtCell(seed, gen, pcx + dx, pcz + dz);
        if (!v) continue;
        const d = Math.hypot(v.x - x, v.z - z);
        if (d < bestD) { bestD = d; best = v; }
      }
    }
  }
  return best && bestD <= maxDist ? { village: best, dist: bestD } : null;
}

/**
 * Is (x, z) inside a city's graded ground? Cities are bigger and rarer, so a
 * village that would land on one gets out of the way instead of the two of
 * them growing into each other.
 */
function coveredByCity(gen, x, z) {
  const cell = CITY_CELL_CHUNKS * CHUNK_X;
  const ccx = Math.floor(x / cell);
  const ccz = Math.floor(z / cell);
  const reach = CITY_RADIUS + CITY_BLEND + 8;
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const c = cityAtCell(gen.seed, gen, ccx + dx, ccz + dz);
      if (c && Math.hypot(c.x - x, c.z - z) < reach) return true;
    }
  }
  return false;
}

function buildVillage(seed, gen, vcx, vcz) {
  if (hash2(vcx, vcz, seed ^ 0x2f4a7c11) > VILLAGE_CHANCE) return null;

  const cell = VILLAGE_CELL_CHUNKS * CHUNK_X;
  const jx = Math.round((hash2(vcx + 17, vcz - 5, seed ^ 0x1c1c9a3) * 2 - 1) * VILLAGE_JITTER);
  const jz = Math.round((hash2(vcx - 23, vcz + 11, seed ^ 0x77aa01) * 2 - 1) * VILLAGE_JITTER);
  const cx = vcx * cell + (cell >> 1) + jx;
  const cz = vcz * cell + (cell >> 1) + jz;

  if (coveredByCity(gen, cx, cz)) return null;
  if (!flatSite(gen, cx, cz)) return null;

  const vseed = (hash2(cx, cz, seed ^ 0x51ab1e) * 0x7ffffffe) | 0;
  const houses = layoutHouses(vseed, gen, cx, cz);
  return {
    id: vcx + ',' + vcz,
    vcx, vcz,
    x: cx,
    z: cz,
    r: VILLAGE_RADIUS,
    seed: vseed,
    name: villageName(vseed),
    houses,
    hay: layoutHay(vseed, gen, cx, cz, houses),
    blocked: null, // columns kept clear of trees/plants, built on demand
  };
}

function villageName(vseed) {
  const a = NAME_A[Math.floor(hash2(vseed, 61, 0x5151) * NAME_A.length)];
  const b = NAME_B[Math.floor(hash2(vseed, 67, 0x5252) * NAME_B.length)];
  return a + b;
}

// A site needs level, temperate grassland: no shore, no mountain, no cold cap.
function flatSite(gen, cx, cz) {
  let min = 1e9;
  let max = -1e9;
  const R = VILLAGE_RADIUS;
  for (let dz = -R; dz <= R; dz += 2) {
    for (let dx = -R; dx <= R; dx += 2) {
      const h = gen.surfaceHeight(cx + dx, cz + dz);
      if (h < SEA_LEVEL + 2 || h > siteMaxHeight()) return false; // grass, never shore
      if (gen.biomeAt(cx + dx, cz + dz) < -0.5) return false;     // same rule as trees
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  // bumpy is fine: every building levels its own pad underneath
  return max - min <= SITE_MAX_RELIEF;
}

// ----------------------------------------------------------------- layout
function layoutHouses(vseed, gen, cx, cz) {
  const houses = [];
  const start = hash2(vseed, 1, 0x9e37) * TAU;
  for (let i = 0; i < 12 && houses.length < VILLAGE_MAX_HOUSES; i++) {
    const w = 5 + 2 * Math.floor(hash2(i, 3, vseed ^ 0x11) * 2); // 5 | 7
    const d = 5 + 2 * Math.floor(hash2(i, 5, vseed ^ 0x22) * 2);
    const ring = 11 + Math.floor(hash2(i, 7, vseed ^ 0x33) * 5);  // 11..15
    const a = start + (i / 12) * TAU + (hash2(i, 9, vseed ^ 0x44) - 0.5) * 0.4;
    const hx = cx + Math.round(Math.cos(a) * ring);
    const hz = cz + Math.round(Math.sin(a) * ring);
    if (!houseFits(gen, cx, cz, hx, hz, w, d, houses)) continue;
    houses.push({ x: hx, z: hz, w, d, door: doorSide(cx, cz, hx, hz) });
  }
  return houses;
}

function houseFits(gen, cx, cz, hx, hz, w, d, houses) {
  const x0 = hx - (w >> 1);
  const x1 = x0 + w - 1;
  const z0 = hz - (d >> 1);
  const z1 = z0 + d - 1;

  // inside the village disc, with room for the roof overhang
  for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) {
    if (Math.hypot(x - cx, z - cz) > VILLAGE_RADIUS - 3) return false;
  }
  // the plaza (and the well on it) stays clear
  if (x0 - 2 <= cx + 2 && x1 + 2 >= cx - 2 && z0 - 2 <= cz + 2 && z1 + 2 >= cz - 2) return false;
  // no neighbour within a street's width
  for (const o of houses) {
    const ox0 = o.x - (o.w >> 1) - 3;
    const oz0 = o.z - (o.d >> 1) - 3;
    if (x0 - 1 <= ox0 + o.w + 5 && x1 + 1 >= ox0 && z0 - 1 <= oz0 + o.d + 5 && z1 + 1 >= oz0) return false;
  }
  // the pad levels the ground, but it cannot level a cliff
  let min = 1e9;
  let max = -1e9;
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      const h = gen.surfaceHeight(x, z);
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  return max - min <= 2;
}

// The door goes on the wall facing the plaza.
function doorSide(cx, cz, hx, hz) {
  const dx = cx - hx;
  const dz = cz - hz;
  if (Math.abs(dx) >= Math.abs(dz)) return dx > 0 ? 'x1' : 'x0';
  return dz > 0 ? 'z1' : 'z0';
}

function layoutHay(vseed, gen, cx, cz, houses) {
  const out = [];
  const want = 3 + Math.floor(hash2(vseed, 21, 0x515) * 3); // 3..5 bales
  for (let i = 0; i < want * 4 && out.length < want; i++) {
    const a = hash2(i, 31, vseed ^ 0x77) * TAU;
    const r = 6 + hash2(i, 33, vseed ^ 0x88) * (VILLAGE_RADIUS - 11);
    const x = cx + Math.round(Math.cos(a) * r);
    const z = cz + Math.round(Math.sin(a) * r);
    if (Math.hypot(x - cx, z - cz) < 5) continue;             // keep the plaza clear
    if (onPath(cx, cz, VILLAGE_RADIUS, x, z)) continue;
    if (onHouseGround(houses, x, z)) continue;                 // and the buildings
    let clash = false;
    for (const o of out) if (Math.abs(o.x - x) < 3 && Math.abs(o.z - z) < 3) clash = true;
    if (clash) continue;
    out.push({
      x,
      z,
      h: 1 + Math.floor(hash2(i, 35, vseed ^ 0x99) * 2), // 1..2 stacked bales
      ground: gen.surfaceHeight(x, z),
    });
  }
  return out;
}

// Is (x, z) on the cobbled crossroads (5x5 plaza + four 1-wide arms)?
function onPath(cx, cz, r, x, z) {
  const dx = Math.abs(x - cx);
  const dz = Math.abs(z - cz);
  if (dx <= 2 && dz <= 2) return true;
  return (dx <= r && dz <= 1) || (dz <= r && dx <= 1);
}

// Is (x, z) under a house (plus a margin)? Used to keep bales out of the
// buildings; villagers use the blocked-column set instead.
function onHouseGround(houses, x, z, m = 2) {
  for (const h of houses) {
    if (Math.abs(x - h.x) <= (h.w >> 1) + m && Math.abs(z - h.z) <= (h.d >> 1) + m) return true;
  }
  return false;
}

/**
 * Columns a tree or a flower must not be planted on (buildings, roofs'
 * canopies, roads, bales). Built once per village, then cached on it.
 */
export function villageBlockedColumns(v) {
  if (v.blocked) return v.blocked;
  const s = new Set();
  const add = (x, z) => s.add(x + ',' + z);
  for (const h of v.houses) {
    const x0 = h.x - (h.w >> 1) - 3;
    const x1 = h.x + (h.w >> 1) + 3;
    const z0 = h.z - (h.d >> 1) - 3;
    const z1 = h.z + (h.d >> 1) + 3;
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) add(x, z);
    }
  }
  for (let d = -v.r; d <= v.r; d++) {
    add(v.x + d, v.z);
    add(v.x, v.z + d);
  }
  for (const b of v.hay) {
    add(b.x, b.z);
    add(b.x + 1, b.z);
    add(b.x, b.z + 1);
    add(b.x + 1, b.z + 1);
  }
  v.blocked = s;
  return s;
}

// -------------------------------------------------------------- stamping
/**
 * Write one village into a chunk. Only the blocks that fall inside the chunk
 * are written (`gen.set` clips), so a house straddling a border is finished
 * by whichever chunk owns each column — and both chunks agree on the pad
 * height because it comes from the terrain, not from the chunk.
 */
export function stampVillage(gen, data, cx, cz, v) {
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const touches = (x0, x1, z0, z1) =>
    x1 >= ox && x0 < ox + CHUNK_X && z1 >= oz && z0 < oz + CHUNK_Z;

  stampRoads(gen, data, cx, cz, v, ox, oz);
  stampWell(gen, data, cx, cz, v, touches);
  for (const h of v.houses) {
    if (touches(h.x - (h.w >> 1) - 1, h.x + (h.w >> 1) + 1, h.z - (h.d >> 1) - 1, h.z + (h.d >> 1) + 1)) {
      stampHouse(gen, data, cx, cz, h);
    }
  }
  for (const b of v.hay) {
    if (!touches(b.x, b.x + 1, b.z, b.z + 1)) continue;
    for (let k = 0; k < b.h; k++) gen.set(data, cx, cz, b.x, b.ground + 1 + k, b.z, B.HAY);
  }
}

function stampRoads(gen, data, cx, cz, v, ox, oz) {
  const put = (x, z) => {
    if (x < ox || x >= ox + CHUNK_X || z < oz || z >= oz + CHUNK_Z) return;
    gen.set(data, cx, cz, x, gen.surfaceHeight(x, z), z, B.COBBLE);
  };
  for (let z = v.z - 2; z <= v.z + 2; z++) {
    for (let x = v.x - 2; x <= v.x + 2; x++) put(x, z);
  }
  for (let d = 3; d <= v.r - 2; d++) {
    put(v.x + d, v.z); put(v.x - d, v.z);
    put(v.x, v.z + d); put(v.x, v.z - d);
  }
}

// A roofed well on the plaza: the village's front room.
function stampWell(gen, data, cx, cz, v, touches) {
  if (!touches(v.x - 1, v.x + 1, v.z - 1, v.z + 1)) return;
  const base = gen.surfaceHeight(v.x, v.z);
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      gen.set(data, cx, cz, v.x + dx, base, v.z + dz, B.COBBLE);
    }
  }
  for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    for (let k = 1; k <= 3; k++) gen.set(data, cx, cz, v.x + dx, base + k, v.z + dz, B.LOG);
  }
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      gen.set(data, cx, cz, v.x + dx, base + 4, v.z + dz, B.THATCH);
    }
  }
  gen.set(data, cx, cz, v.x, base + 5, v.z, B.THATCH);
}

function stampHouse(gen, data, cx, cz, h) {
  const b = new Builder(gen, data, cx, cz);
  const x0 = h.x - (h.w >> 1);
  const x1 = x0 + h.w - 1;
  const z0 = h.z - (h.d >> 1);
  const z1 = z0 + h.d - 1;
  const W = h.w + 2;
  const H = h.d + 2;

  // ---- level the pad (house + a one-block ring) up to its highest column
  const hs = new Int16Array(W * H);
  let base = 0;
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const s = gen.surfaceHeight(x0 - 1 + i, z0 - 1 + j);
      hs[j * W + i] = s;
      if (s > base) base = s;
    }
  }
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = x0 - 1 + i;
      const z = z0 - 1 + j;
      for (let y = hs[j * W + i] + 1; y <= base; y++) gen.set(data, cx, cz, x, y, z, B.DIRT);
    }
  }

  const edge = (x, z) => x === x0 || x === x1 || z === z0 || z === z1;
  const corner = (x, z) => (x === x0 || x === x1) && (z === z0 || z === z1);

  // ---- floor: planks inside, cobbles under the walls
  for (let z = z0; z <= z1; z++) {
    for (let x = x0; x <= x1; x++) {
      gen.set(data, cx, cz, x, base, z, edge(x, z) ? B.COBBLE : B.PLANKS);
    }
  }

  // ---- walls, hollow inside, log posts on the corners
  for (let y = base + 1; y <= base + WALL_H; y++) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        if (!edge(x, z)) { gen.set(data, cx, cz, x, y, z, B.AIR); continue; }
        gen.set(data, cx, cz, x, y, z, corner(x, z) ? B.LOG : B.PLANKS);
      }
    }
  }

  // ---- doorway: two courses of air, so both player and villager fit through
  const doorAt = { x0: [x0, h.z], x1: [x1, h.z], z0: [h.x, z0], z1: [h.x, z1] }[h.door];
  gen.set(data, cx, cz, doorAt[0], base + 1, doorAt[1], B.AIR);
  gen.set(data, cx, cz, doorAt[0], base + 2, doorAt[1], B.AIR);
  const out = { x0: [x0 - 1, h.z], x1: [x1 + 1, h.z], z0: [h.x, z0 - 1], z1: [h.x, z1 + 1] }[h.door];
  gen.set(data, cx, cz, out[0], base, out[1], B.COBBLE); // doorstep

  // ---- windows: a 1x2 pane in the middle of every wall but the door's
  for (const side of ['x0', 'x1', 'z0', 'z1']) {
    if (side === h.door) continue;
    const wx = side === 'x0' ? x0 : side === 'x1' ? x1 : h.x;
    const wz = side === 'z0' ? z0 : side === 'z1' ? z1 : h.z;
    gen.set(data, cx, cz, wx, base + 2, wz, B.GLASS);
    gen.set(data, cx, cz, wx, base + 3, wz, B.GLASS);
  }

  // ---- rooms. Every house is furnished; the big ones get a partition wall
  // splitting the back off as a bedroom, with a doorway in it and a corridor
  // down both sides so the front door always reaches every room.
  const rnd = mulberry32((h.x * 73856093) ^ (h.z * 19349663) ^ 0x51ed27);
  const inward = { x0: [x0 + 1, h.z], x1: [x1 - 1, h.z], z0: [h.x, z0 + 1], z1: [h.x, z1 - 1] }[h.door];
  const room = { x0: x0 + 1, z0: z0 + 1, x1: x1 - 1, z1: z1 - 1, base, door: { x: inward[0], z: inward[1] } };
  if (h.w >= 7 && h.d >= 7) {
    const midZ = h.z;
    for (let x = x0 + 2; x <= x1 - 2; x++) {
      for (let y = base + 1; y <= base + 4; y++) b.put(x, y, midZ, B.PLANKS);
    }
    const gapX = (x0 + x1) >> 1;
    b.air(gapX, base + 1, midZ);
    b.air(gapX, base + 2, midZ);
    furnishRoom(b, { ...room, z1: midZ - 1 }, 'house', rnd);
    furnishRoom(b, { ...room, z0: midZ + 1, door: null }, 'house', rnd);
  } else {
    furnishRoom(b, room, 'house', rnd);
  }
  // a hearth: a stone stack with a fire burning in it
  b.box(x1 - 1, base + 1, z1 - 1, x1 - 1, base + 2, z1 - 1, B.STONE_BRICK);
  b.put(x1 - 1, base + 1, z1 - 1, B.LAMP);

  // ---- stepped thatch roof, ridge along the long axis, one block of overhang
  const ridgeX = h.w >= h.d;
  const span = ridgeX ? h.d : h.w;
  const half = (span - 1) >> 1;
  for (let k = 0; k <= half; k++) {
    const y = base + WALL_H + 1 + k;
    if (ridgeX) {
      for (let z = z0 + k; z <= z1 - k; z++) {
        for (let x = x0 - 1; x <= x1 + 1; x++) gen.set(data, cx, cz, x, y, z, B.THATCH);
      }
    } else {
      for (let x = x0 + k; x <= x1 - k; x++) {
        for (let z = z0 - 1; z <= z1 + 1; z++) gen.set(data, cx, cz, x, y, z, B.THATCH);
      }
    }
  }

  // ---- chimney last, so it stands proud of the ridge
  const ridgeY = base + WALL_H + 1 + ((Math.min(h.w, h.d) - 1) >> 1);
  for (let y = base + 2; y <= ridgeY + 2; y++) b.put(x1 - 1, y, z0 + 1, B.STONE_BRICK);
}

// ------------------------------------------------------------- villager AI
/**
 * Deterministic villager spawn points for a village. Spots stay off the
 * buildings, the roads and the bales; `home` leashes the villager to the
 * village so the herd never wanders into the next valley.
 * @param gen world generator (used for surface heights)
 */
export function villagerSpawns(gen, v) {
  const blocked = villageBlockedColumns(v);
  const want = 9 + Math.floor(hash2(v.seed, 41, 0x111) * 7); // 9..15 villagers
  const out = [];
  for (let i = 0; i < want * 5 && out.length < want; i++) {
    const a = hash2(i, 43, v.seed ^ 0x1313) * TAU;
    const r = 3 + hash2(i, 47, v.seed ^ 0x1717) * (v.r - 7);
    const x = v.x + Math.round(Math.cos(a) * r);
    const z = v.z + Math.round(Math.sin(a) * r);
    if (blocked.has(x + ',' + z)) continue;
    out.push({
      x: x + 0.5,
      y: gen.surfaceHeight(x, z) + 1,
      z: z + 0.5,
      yaw: hash2(i, 51, v.seed ^ 0x1919) * TAU,
      home: { x: v.x + 0.5, z: v.z + 0.5, r: v.r - 3 },
    });
  }
  return out;
}