// Cities: settlements rarer than villages, but far bigger. A city is a grid
// of blocks divided by asphalt roads, with a plaza and fountain in the middle,
// parks, and one of every landmark — cinema, bank, shops, restaurants,
// hospital, hotel — each furnished inside and staffed by citizens.
//
// Pure logic (no THREE/DOM), unit-testable, and derived from the seed alone:
// nothing about a city is written to the save, so player edits always win.
//
// Unlike villages, cities *grade* their ground: the terrain inside the disc is
// flattened to a single level (feathering back into the landscape over a
// blend ring) as part of world generation, so `surfaceHeight` has to ask us.
// That is why city cells are on a clean grid with no jitter — the disc plus
// its blend ring has to stay inside its own cell, or a column near a border
// would need to know about two cities at once.

import { hash2, smoothstep, mulberry32 } from './noise.js';
import { B } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL, TREE_LINE } from './worldgen.js';
import { Builder, STYLE, furnishRoom, plantTree, fountain } from './stamp.js';


const TAU = Math.PI * 2;

export const CITY_CELL_CHUNKS = 14;  // 224 blocks between city centres
export const CITY_CHANCE = 0.5;      // fraction of cells that even try
export const CITY_RADIUS = 44;       // the flat disc
export const CITY_BLEND = 16;        // ring where the ground feathers out
export const CITY_PITCH = 16;        // road spacing: a city block is 13x13

const ROAD_HALF = 1;                 // roads are three blocks wide
const LANDINGS = ['cinema', 'bank', 'food', 'hospital', 'hotel'];

// ------------------------------------------------------------------ names
const CITY_A = ['Kings', 'Grey', 'Nova', 'Iron', 'Salt', 'Amber', 'North', 'Storm',
  'Raven', 'Gold', 'Winter', 'East', 'Bright', 'Fen', 'Wolf', 'Marble'];
const CITY_B = ['port', 'holm', 'grad', 'bury', 'field', 'haven', 'ford', 'gate',
  'wick', 'stead', 'mont', 'reach', 'cross', 'hall'];

// --------------------------------------------------------------- placement
const cache = new Map();
const building = new Set();   // cells under construction (recursion guard)

export function cityCellChunks() { return CITY_CELL_CHUNKS * CHUNK_X; }

/**
 * The city in one cell, or null. Memoised: the terrain probe is ~500 surface
 * samples, so it must never run twice for the same cell.
 */
export function cityAtCell(seed, gen, ccx, ccz) {
  const key = (seed | 0) + ':' + ccx + ',' + ccz;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  // A village probe inside buildCity calls back into surfaceHeight, which asks
  // us again: answer "no city here" rather than recursing forever.
  if (building.has(key)) return null;
  building.add(key);
  const c = buildCity(seed | 0, gen, ccx, ccz);
  building.delete(key);
  if (cache.size > 512) cache.clear();
  cache.set(key, c);
  return c;
}

/** Cities whose disc can reach the chunk (cx, cz). */
export function citiesNearChunk(seed, gen, cx, cz, margin = 3) {
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const cell = CITY_CELL_CHUNKS * CHUNK_X;
  const ccx = Math.floor(ox / cell);
  const ccz = Math.floor(oz / cell);
  const out = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const c = cityAtCell(seed, gen, ccx + dx, ccz + dz);
      if (!c) continue;
      if (c.x + c.r + margin < ox || c.x - c.r - margin > ox + CHUNK_X - 1) continue;
      if (c.z + c.r + margin < oz || c.z - c.r - margin > oz + CHUNK_Z - 1) continue;
      out.push(c);
    }
  }
  return out;
}

/** Nearest city to (x, z), or null. `maxDist` is in blocks. */
export function nearestCity(seed, gen, x, z, maxDist = 1024) {
  const cell = CITY_CELL_CHUNKS * CHUNK_X;
  const ccx = Math.floor(x / cell);
  const ccz = Math.floor(z / cell);
  const span = Math.max(1, Math.ceil(maxDist / cell));
  let best = null;
  let bestD = Infinity;
  for (let ring = 0; ring <= span; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const c = cityAtCell(seed, gen, ccx + dx, ccz + dz);
        if (!c) continue;
        const d = Math.hypot(c.x - x, c.z - z);
        if (d < bestD) { bestD = d; best = c; }
      }
    }
  }
  return best && bestD <= maxDist ? { city: best, dist: bestD } : null;
}

/**
 * The height a column should have once a city has graded it, or null when no
 * city covers it. Called from `WorldGen#surfaceHeight`, i.e. constantly —
 * keep it to one map hit and a couple of comparisons.
 */
export function cityGrade(seed, gen, wx, wz) {
  const cell = CITY_CELL_CHUNKS * CHUNK_X;
  const c = cityAtCell(seed, gen, Math.floor(wx / cell), Math.floor(wz / cell));
  if (!c) return null;
  const d = Math.hypot(wx - c.x, wz - c.z);
  if (d <= c.r) return c.base;
  if (d > c.r + c.blend) return null;
  const nat = gen.naturalHeight(wx, wz);
  const t = smoothstep(c.r, c.r + c.blend, d);
  return Math.max(SEA_LEVEL + 1, Math.round(c.base + (nat - c.base) * t));
}

function buildCity(seed, gen, ccx, ccz) {
  if (hash2(ccx * 3 + 1, ccz * 5 - 2, seed ^ 0x4b2c91e7) > CITY_CHANCE) return null;

  // A city sits dead centre in its cell: see the note at the top of the file.
  const cell = CITY_CELL_CHUNKS * CHUNK_X;
  const cx = ccx * cell + (cell >> 1);
  const cz = ccz * cell + (cell >> 1);

  if (!flatSite(gen, cx, cz)) return null;

  const cseed = (hash2(cx, cz, seed ^ 0x77aa31) * 0x7ffffffe) | 0;
  const city = {
    id: ccx + ',' + ccz,
    ccx, ccz,
    x: cx,
    z: cz,
    r: CITY_RADIUS,
    blend: CITY_BLEND,
    base: cityBase(gen, cx, cz),
    seed: cseed,
    name: cityName(cseed),
    plots: layoutPlots(cseed, gen, cx, cz),
    landmarks: [],
    blocked: null,
  };
  city.landmarks = placeLandmarks(city);
  return city;
}

function cityName(cseed) {
  const a = CITY_A[Math.floor(hash2(cseed, 71, 0x6161) * CITY_A.length)];
  const b = CITY_B[Math.floor(hash2(cseed, 73, 0x7272) * CITY_B.length)];
  return a + b;
}

// The city's level: the median height of its middle, so a handful of high or
// low columns cannot drag the whole town off a cliff.
function cityBase(gen, cx, cz) {
  const hs = [];
  for (let dz = -24; dz <= 24; dz += 2) {
    for (let dx = -24; dx <= 24; dx += 2) hs.push(gen.naturalHeight(cx + dx, cz + dz));
  }
  hs.sort((a, b) => a - b);
  return hs[hs.length >> 1];
}

// Cities need a lot of level, dry ground: rarer than villages for that alone.
function flatSite(gen, cx, cz) {
  let min = 1e9;
  let max = -1e9;
  for (let dz = -CITY_RADIUS; dz <= CITY_RADIUS; dz += 3) {
    for (let dx = -CITY_RADIUS; dx <= CITY_RADIUS; dx += 3) {
      const h = gen.naturalHeight(cx + dx, cz + dz);
      if (h < SEA_LEVEL + 3) return false;          // no city on a lagoon
      if (h > TREE_LINE - 6) return false;          // none up in the ranges
      if (h < min) min = h;
      if (h > max) max = h;
    }
  }
  return max - min <= 14;
}

// ------------------------------------------------------------------ layout
/**
 * The city blocks: a grid of 13x13 plots between the roads, each one either a
 * building (of some kind) or a park. The middle plot is the plaza.
 */
function layoutPlots(cseed, gen, cx, cz) {
  const plots = [];
  const n = 2;                       // plots at +/- pitch and +/- 2*pitch
  for (let gz = -n; gz <= n; gz++) {
    for (let gx = -n; gx <= n; gx++) {
      const px = cx + gx * CITY_PITCH;
      const pz = cz + gz * CITY_PITCH;
      if (Math.hypot(gx * CITY_PITCH, gz * CITY_PITCH) > CITY_RADIUS - 8) continue;
      const kind = gx === 0 && gz === 0 ? 'plaza'
        : hash2(gx * 13 + gz, gz * 7 - gx, cseed ^ 0x2b17) < 0.16 ? 'park'
          : 'block';
      plots.push({ gx, gz, x: px, z: pz, kind, building: null });
    }
  }
  // buildings for the plain blocks
  for (const p of plots) {
    if (p.kind !== 'block') continue;
    const r = hash2(p.x, p.z, cseed ^ 0x5151);
    const w = 9 + 2 * Math.floor(hash2(p.z, p.x, cseed ^ 0x6262) * 2);  // 9 | 11
    const d = 9 + 2 * Math.floor(hash2(p.x + 3, p.z - 5, cseed ^ 0x7373) * 2);
    const style = r < 0.3 ? 'timber' : r < 0.65 ? 'brick' : r < 0.85 ? 'concrete' : 'stone';
    const storeys = r > 0.85 ? 2 : 1;
    p.building = {
      x: p.x, z: p.z, w, d, style, storeys,
      kind: storeys > 1 ? 'office' : r < 0.3 ? 'house' : 'shop',
      sign: null,
    };
  }
  return plots;
}

// One of each landmark per city, on the biggest free plots.
function placeLandmarks(city) {
  const out = [];
  const free = city.plots.filter((p) => p.kind === 'block' && p.building);
  // spread them out: neighbours get a landmark next
  free.sort((a, b) => (Math.hypot(a.x - city.x, a.z - city.z)) - (Math.hypot(b.x - city.x, b.z - city.z)));
  const used = new Set();
  for (const kind of LANDINGS) {
    for (const p of free) {
      if (used.has(p)) continue;
      const spec = landmarkSpec(kind, p);
      if (!spec) continue;
      p.building = spec;
      p.kind = 'landmark';
      used.add(p);
      out.push(spec);
      break;
    }
  }
  return out;
}

function landmarkSpec(kind, plot) {
  const base = { x: plot.x, z: plot.z, style: 'concrete', sign: signFor(kind) };
  switch (kind) {
    case 'cinema':
      return { ...base, w: 11, d: 11, storeys: 1, kind: 'cinema', style: 'brick' };
    case 'bank':
      return { ...base, w: 11, d: 9, storeys: 2, kind: 'bank', style: 'marble' };
    case 'food':
      return { ...base, w: 9, d: 9, storeys: 1, kind: 'restaurant', style: 'brick' };
    case 'hospital':
      return { ...base, w: 11, d: 9, storeys: 2, kind: 'hospital', style: 'concrete' };
    case 'hotel':
      return { ...base, w: 9, d: 9, storeys: 3, kind: 'hotel', style: 'marble' };
    default:
      return null;
  }
}

function signFor(kind) {
  return {
    cinema: B.SIGN_CINEMA, bank: B.SIGN_BANK, food: B.SIGN_FOOD,
    hospital: B.SIGN_HOSPITAL, hotel: B.SIGN_HOTEL, shop: B.SIGN_SHOP,
  }[kind] || null;
}

/**
 * Columns a tree or a flower must not be planted on: every building footprint
 * (plus a margin for the roof), the plaza and the roads.
 */
export function cityBlockedColumns(c) {
  if (c.blocked) return c.blocked;
  const s = new Set();
  const add = (x, z) => s.add(x + ',' + z);
  for (const p of c.plots) {
    if (!p.building) continue;
    const { x, z, w, d } = p.building;
    for (let dz = -(d >> 1) - 2; dz <= (d >> 1) + 2; dz++) {
      for (let dx = -(w >> 1) - 2; dx <= (w >> 1) + 2; dx++) add(x + dx, z + dz);
    }
  }
  for (let dz = -4; dz <= 4; dz++) {
    for (let dx = -4; dx <= 4; dx++) add(c.x + dx, c.z + dz);
  }
  c.blocked = s;
  return s;
}

// --------------------------------------------------------------- stamping
/**
 * Write one city into a chunk. The ground is already graded (that happened in
 * `surfaceHeight`), so this only lays roads, plazas, parks and buildings.
 */
export function stampCity(gen, data, cx, cz, c) {
  const b = new Builder(gen, data, cx, cz);
  const base = c.base;
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  const touches = (x0, x1, z0, z1) =>
    x1 >= ox && x0 < ox + CHUNK_X && z1 >= oz && z0 < oz + CHUNK_Z;

  // ---- roads: three wide on the grid lines, concrete sidewalks either side
  const road = (x, z) => {
    if (Math.hypot(x - c.x, z - c.z) > c.r - 1) return;
    b.put(x, base, z, B.ASPHALT);
  };
  for (let g = -2; g <= 2; g++) {
    const line = g * CITY_PITCH;
    for (let t = -(c.r - 2); t <= c.r - 2; t++) {
      for (let w = -ROAD_HALF; w <= ROAD_HALF; w++) {
        if (touches(c.x + line + w, c.x + line + w, c.z + t, c.z + t)) road(c.x + line + w, c.z + t);
        if (touches(c.x + t, c.x + t, c.z + line + w, c.z + line + w)) road(c.x + t, c.z + line + w);
      }
      // sidewalks
      for (const side of [-ROAD_HALF - 1, ROAD_HALF + 1]) {
        if (touches(c.x + line + side, c.x + line + side, c.z + t, c.z + t)) {
          b.put(c.x + line + side, base, c.z + t, B.CONCRETE);
        }
        if (touches(c.x + t, c.x + t, c.z + line + side, c.z + line + side)) {
          b.put(c.x + t, base, c.z + line + side, B.CONCRETE);
        }
      }
    }
  }

  // ---- the plaza in the middle, with its fountain
  if (touches(c.x - 5, c.x + 5, c.z - 5, c.z + 5)) {
    for (let dz = -5; dz <= 5; dz++) {
      for (let dx = -5; dx <= 5; dx++) {
        const ring = Math.max(Math.abs(dx), Math.abs(dz)) >= 4;
        b.put(c.x + dx, base, c.z + dz, ring ? B.STONE_BRICK : B.MARBLE);
      }
    }
    fountain(b, c.x, c.z, base);
    for (const [dx, dz] of [[-4, 0], [4, 0], [0, -4], [0, 4]]) {
      b.lamppost(c.x + dx, c.z + dz, base, 4, B.STONE_BRICK);
    }
  }

  // ---- plots
  for (const p of c.plots) {
    if (p.kind === 'plaza' || !touches(p.x - 8, p.x + 8, p.z - 8, p.z + 8)) continue;
    if (p.building) {
      stampBuilding(b, p.building, base, c);
    } else if (p.kind === 'park') {
      stampPark(b, p, base, c);
    }
  }

  // ---- street lamps down every road
  for (let g = -2; g <= 2; g++) {
    const line = g * CITY_PITCH;
    for (let t = -(c.r - 6); t <= c.r - 6; t += 8) {
      if (touches(c.x + line + 2, c.x + line + 2, c.z + t, c.z + t)) {
        b.lamppost(c.x + line + 2, c.z + t, base, 4, B.STONE_BRICK);
      }
      if (touches(c.x + t, c.x + t, c.z + line + 2, c.z + line + 2)) {
        b.lamppost(c.x + t, c.z + line + 2, base, 4, B.STONE_BRICK);
      }
    }
  }
}

function stampPark(b, p, base, c) {
  for (let dz = -6; dz <= 6; dz++) {
    for (let dx = -6; dx <= 6; dx++) {
      b.put(p.x + dx, base, p.z + dz, B.GRASS);
    }
  }
  const rnd = hash2(p.x, p.z, c.seed ^ 0x3c3c);
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * TAU + rnd * TAU;
    const r = 2 + ((i * 7) % 3);
    plantTree(b, p.x + Math.round(Math.cos(a) * r), p.z + Math.round(Math.sin(a) * r), base, 5);
  }
  b.lamppost(p.x, p.z, base, 3, B.LOG);
  for (let i = 0; i < 6; i++) {
    const x = p.x - 5 + ((i * 5) % 11);
    const z = p.z - 5 + ((i * 3) % 11);
    b.ifAir(x, base + 1, z, i % 2 ? B.FLOWER_YELLOW : B.TALL_GRASS);
  }
}

/**
 * One city building: walls, windows, a door onto the nearest road, a flat
 * roof with a parapet, a furnished ground floor and (for the towers) stairs
 * and offices upstairs.
 */
function stampBuilding(b, spec, base, city) {
  const S = STYLE[spec.style] || STYLE.concrete;
  const { w, d, storeys } = spec;
  const x0 = spec.x - (w >> 1);
  const x1 = x0 + w - 1;
  const z0 = spec.z - (d >> 1);
  const z1 = z0 + d - 1;
  const FH = 4;                     // storey height: three clear + a slab
  const top = base + FH * storeys;

  // ---- floor and shell
  b.slab(x0, z0, x1, z1, base, S.floor);
  for (let s = 1; s <= storeys; s++) {
    const yLo = base + (s - 1) * FH + 1;
    const yHi = base + s * FH;
    for (let y = yLo; y <= yHi; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const edge = x === x0 || x === x1 || z === z0 || z === z1;
          const corner = (x === x0 || x === x1) && (z === z0 || z === z1);
          if (edge) {
            b.put(x, y, z, corner ? S.trim : S.wall);
          } else if (y === yHi) {
            b.put(x, y, z, s < storeys ? S.wall : B.AIR); // floor slab, or open to the roof
          } else {
            b.air(x, y, z);
          }
        }
      }
    }
    // windows: one per wall per storey, plus extras on the long walls
    const wy = base + (s - 1) * FH + 2;
    for (const [wx, wz] of [[x0, spec.z], [x1, spec.z], [spec.x, z0], [spec.x, z1]]) {
      b.put(wx, wy, wz, B.GLASS);
      if (s === 1) b.put(wx, wy + 1, wz, B.GLASS);
    }
    if (w >= 11) {
      b.put(x0, wy, spec.z - 3, B.GLASS);
      b.put(x1, wy, spec.z + 3, B.GLASS);
    }
  }

  // ---- the door faces the plaza (or the nearest road)
  const side = doorSide(city, spec);
  const door = b.doorway(x0, z0, x1, z1, base, side, S.step);

  // ---- roof: a slab with a parapet, slate for the tall ones
  const roofId = spec.style === 'timber' ? B.THATCH : B.SLATE;
  b.slab(x0 - 1, z0 - 1, x1 + 1, z1 + 1, top + 1, roofId);
  for (let x = x0 - 1; x <= x1 + 1; x++) {
    b.put(x, top + 2, z0 - 1, S.wall);
    b.put(x, top + 2, z1 + 1, S.wall);
  }
  for (let z = z0 - 1; z <= z1 + 1; z++) {
    b.put(x0 - 1, top + 2, z, S.wall);
    b.put(x1 + 1, top + 2, z, S.wall);
  }

  // ---- signage over the door
  if (spec.sign) {
    const at = { x0: [x0 - 1, spec.z], x1: [x1 + 1, spec.z], z0: [spec.x, z0 - 1], z1: [spec.x, z1 + 1] }[side];
    b.put(at[0], base + 4, at[1], spec.sign);
    b.put(at[0], base + 5, at[1], S.trim);
  }

  // ---- inside
  const rnd = mulberry(city, spec);
  // the stair core goes up first, so every floor is furnished around it
  const core = storeys > 1
    ? b.stairCore(b, { x0: x0 + 1, z0: z0 + 1, x1: x0 + 2, z1: z0 + FH },
      base, storeys, FH, S.trim)
    : null;
  furnishRoom(b, { x0: x0 + 1, z0: z0 + 1, x1: x1 - 1, z1: z1 - 1, base, door, keep: core ? core.keep : null }, spec.kind, rnd);
  for (let s = 1; s < storeys; s++) {
    furnishRoom(b, {
      x0: x0 + 1, z0: z0 + 1, x1: x1 - 1, z1: z1 - 1,
      base: base + s * FH, door: null, keep: core.keep,
    }, 'office', rnd);
  }
  // a lit sign of office inside: a lamp under every slab
  b.put(spec.x, base + FH - 1, spec.z, B.LAMP);
}

function doorSide(city, spec) {
  const dx = city.x - spec.x;
  const dz = city.z - spec.z;
  if (Math.abs(dx) >= Math.abs(dz)) return dx > 0 ? 'x1' : 'x0';
  return dz > 0 ? 'z1' : 'z0';
}

// Deterministic per building, so two chunks stamping the same house agree.
function mulberry(city, spec) {
  return mulberry32(((spec.x * 19349663) ^ (spec.z * 83492791) ^ (city.seed | 0)) | 0);
}

// ---------------------------------------------------------------- citizens
/**
 * Deterministic citizen spawn points: the sidewalks and plazas, never inside a
 * building. `home` leashes them to the city, like a villager to a village.
 */
export function citizenSpawns(gen, c) {
  const out = [];
  const want = 14 + Math.floor(hash2(c.seed, 81, 0x9191) * 9); // 14..22
  const home = { x: c.x + 0.5, z: c.z + 0.5, r: c.r - 4 };
  for (let i = 0; i < want * 8 && out.length < want; i++) {
    // pick a road line and a position along it: citizens live on the streets
    const g = Math.floor(hash2(i, 83, c.seed ^ 0xa1a1) * 5) - 2;
    const line = g * CITY_PITCH + (ROAD_HALF + 1) * (hash2(i, 87, c.seed ^ 0xb1b1) < 0.5 ? 1 : -1);
    const along = Math.round((hash2(i, 89, c.seed ^ 0xc1c1) * 2 - 1) * (c.r - 8));
    const alongZ = hash2(i, 91, c.seed ^ 0xd1d1) < 0.5;
    const x = alongZ ? c.x + along : c.x + line;
    const z = alongZ ? c.z + line : c.z + along;
    if (Math.hypot(x - c.x, z - c.z) > c.r - 2) continue;
    if (insideBuilding(c, x, z)) continue;
    const h = gen.surfaceHeight(x, z);
    if (h < SEA_LEVEL) continue;
    out.push({
      x: x + 0.5,
      y: h + 1,
      z: z + 0.5,
      yaw: hash2(i, 93, c.seed ^ 0xe1e1) * TAU,
      home,
    });
  }
  return out;
}

function insideBuilding(c, x, z) {
  for (const p of c.plots) {
    if (!p.building) continue;
    const { w, d } = p.building;
    if (Math.abs(x - p.building.x) <= (w >> 1) && Math.abs(z - p.building.z) <= (d >> 1)) return true;
  }
  return false;
}

