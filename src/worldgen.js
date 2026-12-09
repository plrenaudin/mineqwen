// Deterministic chunk terrain generation. Pure logic, testable in Node.
//
// The world is tall: 128 blocks with the sea at 44, so the ocean floor can
// sit forty blocks under the waves and the mountains can reach a hundred and
// ten. Everything else in the game reads SEA_LEVEL / WORLD_HEIGHT / the tree
// and snow lines from here, so retuning the relief means retuning them
// together.

import { Noise, hash2, smoothstep, clamp } from './noise.js';
import { B } from './blocks.js';
import { villagesNearChunk, stampVillage, villageBlockedColumns } from './village.js';
import { citiesNearChunk, stampCity, cityGrade, cityBlockedColumns } from './city.js';
import { castlesNearChunk, stampCastle, castleBlockedColumns } from './castle.js';
import { portsNearChunk, stampPort, portBlockedColumns } from './port.js';
import { landmarksNearChunk, stampLandmark, landmarkBlockedColumns } from './landmarks.js';
import { chunkWrecks, stampWreck } from './wrecks.js';

export const CHUNK_X = 16;
export const CHUNK_Z = 16;
export const WORLD_HEIGHT = 128;
export const SEA_LEVEL = 44;
export const TREE_LINE = 78;   // no forest above this: bare alpine rock
export const SNOW_LINE = 96;   // snow caps above this
export const ROCK_TOP = WORLD_HEIGHT - 8;
export const CAVE_CEILING = 108;   // no caves (or caverns) above this
// Caves are a mountain thing: nothing is hollowed out under the meadows, so a
// cave you find is always under high country and has a door you can see.
export const CAVE_LINE = TREE_LINE - 8;

export function chunkIndex(x, y, z) {
  // x: 0..15, z: 0..15, y: 0..127
  return (y * CHUNK_Z + z) * CHUNK_X + x;
}

// ------------------------------------------------------------- cave doors
// A mountain has exactly one way in. The ranges used to be honeycombed: every
// cavern that reached the top layer of a peak broke through as well, which was
// 692 holes over five by five chunks. Now the door is *chosen* — the best
// candidate column of a fixed cell of country, and nothing else is opened.
//
// Cells are on the chunk grid and disjoint, so the answer is a pure function
// of the seed no matter which chunk asks for it, and neighbouring chunks always
// agree. The candidate probe reads the terrain once per column, so it is
// memoised per chunk: ~250 samples, and never run twice.
export const MOUTH_CELL_CHUNKS = 5;   // 80 blocks of range per door

const candidatesCache = new Map();
const doorCache = new Map();

/**
 * Would (wx, wy, wz) be hollow? The carve rule of `generateChunk`, without
 * generating anything — the door probe has to ask the same question the mesher
 * will later answer.
 */
function caveAt(gen, wx, wy, wz) {
  const h = gen.surfaceHeight(wx, wz);
  if (wy < 2 || wy >= h) return false;
  return gen.isCave(wx, wy, wz, h) || gen.isCavern(wx, wy, wz, h);
}

/** Columns of one chunk where a cave reaches the top layer: door candidates. */
function caveDoorColumns(seed, gen, cx, cz) {
  const key = (seed | 0) + ':' + cx + ',' + cz;
  const hit = candidatesCache.get(key);
  if (hit !== undefined) return hit;
  const out = [];
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  for (let lz = 0; lz < CHUNK_Z; lz++) {
    for (let lx = 0; lx < CHUNK_X; lx++) {
      const wx = ox + lx;
      const wz = oz + lz;
      const h = gen.surfaceHeight(wx, wz);
      // a door belongs on a rocky summit: below the tree line the surface is
      // dirt and grass, which no cave would break through anyway
      if (h < TREE_LINE || h >= ROCK_TOP) continue;
      if (!caveAt(gen, wx, h - 1, wz)) continue;
      // A cavern is a room and a tunnel is a crack. Doors go in rooms when there
      // is a choice, and a door into a two-block crack is a door into a dead
      // end, so the pocket is counted before it is offered: air below and
      // beside the first courses under the surface.
      const room = gen.isCavern(wx, h - 1, wz, h);
      let open = 0;
      for (let dy = 1; dy <= 3; dy++) {
        for (const [ax, az] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
          if (caveAt(gen, wx + ax, h - dy, wz + az)) open++;
        }
      }
      if (open < 5) continue;
      // rooms first, then the highest ground; the hash only breaks ties
      out.push({ x: wx, z: wz, score: (room ? 1000 : 0) + h + open * 2 + hash2(wx, wz, seed ^ 0x3d11e7) * 0.9 });
    }
  }
  if (candidatesCache.size > 4096) candidatesCache.clear();
  candidatesCache.set(key, out);
  return out;
}

/**
 * The one door of the cell containing chunk (cx, cz), in world coordinates, or
 * null. Every chunk of the cell aggregates the same 11×11 chunks and so gets
 * the same answer, which is what lets a door straddling a chunk border be opened
 * exactly once. The first chunk of a cell pays for the whole scan (~2.5k terrain
 * samples, about a millisecond); the other twenty-four chunks hit the cache.
 */
export function caveDoor(seed, gen, cx, cz) {
  const key = (seed | 0) + ':' + cx + ',' + cz;
  const hit = doorCache.get(key);
  if (hit !== undefined) return hit;
  const ccx = Math.floor(cx / MOUTH_CELL_CHUNKS);
  const ccz = Math.floor(cz / MOUTH_CELL_CHUNKS);
  const cellKey = (seed | 0) + ':' + ccx + ',' + ccz;
  let best = doorCache.get(cellKey);
  if (best === undefined) {
    best = null;
    for (let dz = -MOUTH_CELL_CHUNKS; dz <= MOUTH_CELL_CHUNKS; dz++) {
      for (let dx = -MOUTH_CELL_CHUNKS; dx <= MOUTH_CELL_CHUNKS; dx++) {
        for (const c of caveDoorColumns(seed, gen, ccx * MOUTH_CELL_CHUNKS + dx, ccz * MOUTH_CELL_CHUNKS + dz)) {
          if (!best || c.score > best.score) best = c;
        }
      }
    }
    doorCache.set(cellKey, best);
    if (doorCache.size > 512) doorCache.clear();
  }
  // only the chunk that owns the winning column opens it
  const mine = best
    && best.x >= cx * CHUNK_X && best.x < (cx + 1) * CHUNK_X
    && best.z >= cz * CHUNK_Z && best.z < (cz + 1) * CHUNK_Z
    ? best
    : null;
  doorCache.set(key, mine);
  if (doorCache.size > 4096) doorCache.clear();
  return mine;
}

export class WorldGen {
  constructor(seed) {
    this.seed = seed | 0;
    this.heightNoise = new Noise(seed);
    this.detailNoise = new Noise(seed ^ 0x5f3759df);
    this.caveNoise = new Noise(seed ^ 0x1b873593);
    this.cavernNoise = new Noise(seed ^ 0x2c9d4a71);
    this.biomeNoise = new Noise(seed ^ 0x9e3779b9);
  }

  /**
   * Raw terrain, before any settlement levels its ground. Everything that
   * *decides* where to build (villages, cities, castles) probes this: the
   * graded height would otherwise feed back into its own placement.
   */
  naturalHeight(wx, wz) {
    const n = this.heightNoise;
    const cont = n.fbm2(wx * 0.0016, wz * 0.0016, 4);        // landmasses
    const hills = n.fbm2(wx * 0.011 + 400, wz * 0.011 - 400, 4); // rolling hills
    const mount = this.detailNoise.fbm2(wx * 0.0042 - 900, wz * 0.0042 + 900, 3);

    // The shelf: plains sit a few blocks above the water, continents swing
    // well above and below it.
    let h = SEA_LEVEL + 3 + cont * 58 + hills * 9;

    // Abyssal basins: where the continent noise really dives, the shelf drops
    // away into water nobody has seen the floor of.
    h -= smoothstep(0.15, 0.44, -cont) * 36;

    // Mountains are rare and sharp: the mask is squared, so only the top of
    // the noise actually raises rock, and they stack on the high ground.
    const m = smoothstep(0.11, 0.38, mount);
    h += m * m * 56 * (0.55 + 0.45 * clamp(hills * 3.2, -1, 1));

    // A little craggy detail so peaks are not smooth domes.
    h += this.detailNoise.fbm2(wx * 0.03 - 60, wz * 0.03 + 60, 2) * (2 + m * 5);

    return clamp(Math.floor(h), 5, ROCK_TOP);
  }

  /**
   * World-space surface height (top solid block y) *after* the settlements
   * that grade their ground have had their say. Roads, pads, NPCs and the
   * spawn rules all see this one.
   */
  surfaceHeight(wx, wz) {
    const h = this.naturalHeight(wx, wz);
    const city = cityGrade(this.seed, this, wx, wz);
    return city === null ? h : city;
  }

  /**
   * Winding tunnels. Only in the ranges: the meadows are solid rock all the way
   * down, so every cave in the world belongs to a mountain.
   */
  isCave(wx, wy, wz, surface) {
    if (surface < CAVE_LINE) return false;
    const c = this.caveNoise;
    const v = c.perlin3(wx * 0.045, wy * 0.06, wz * 0.045);
    if (Math.abs(v) >= 0.08) return false;
    const v2 = c.perlin3(wx * 0.09 + 100, wy * 0.11, wz * 0.09 - 100);
    // Two intersecting noise fields carve winding tunnels
    return Math.abs(v2) < 0.08 && wy > 2 && wy < CAVE_CEILING;
  }

  /**
   * Big rooms, but only in mountain country: a lower frequency field with a
   * much higher threshold, so it leaves a handful of caverns per range rather
   * than honeycombing the whole world.
   */
  isCavern(wx, wy, wz, surface) {
    if (surface < CAVE_LINE) return false;
    const c = this.cavernNoise;
    const v = c.perlin3(wx * 0.026, wy * 0.038, wz * 0.026);
    if (v < 0.3) return false;
    // up to the last layer of rock: `generateChunk` turns that into a mouth
    return wy > 4 && wy < surface && wy < CAVE_CEILING;
  }

  /** Ore veins: clumpy (evaluated on a 3-block lattice) and depth-gated. */
  oreAt(wx, wy, wz, surface) {
    if (wy > surface - 4 || wy < 3) return B.STONE;
    const gx = wx >> 1, gy = wy >> 1, gz = wz >> 1;
    const r = hash2(gx * 7 + gy * 13, gz * 11 - gy * 3, this.seed ^ 0x51e5b3);
    const depth = surface - wy;
    if (depth > 18 && r < 0.006) return B.GOLD_ORE;
    if (r < 0.016) return B.COAL_ORE;
    return B.STONE;
  }

  biomeAt(wx, wz) {
    // -1..1: cold <-> warm. Snow caps handled by altitude instead.
    return this.biomeNoise.fbm2(wx * 0.004 + 700, wz * 0.004 - 700, 2);
  }

  generateChunk(cx, cz) {
    const data = new Uint8Array(CHUNK_X * WORLD_HEIGHT * CHUNK_Z);
    const ox = cx * CHUNK_X;
    const oz = cz * CHUNK_Z;
    const door = caveDoor(this.seed, this, cx, cz);
    const atDoor = (wx, wz) => door !== null && door.x === wx && door.z === wz;

    for (let lz = 0; lz < CHUNK_Z; lz++) {
      for (let lx = 0; lx < CHUNK_X; lx++) {
        const wx = ox + lx;
        const wz = oz + lz;
        const h = this.surfaceHeight(wx, wz);
        const beach = h <= SEA_LEVEL + 1;
        const alpine = h >= TREE_LINE;   // bare rock above the forest
        const snowy = h >= SNOW_LINE;
        const isDoor = atDoor(wx, wz);

        for (let y = 0; y <= h; y++) {
          let id = B.AIR;
          if (y <= 1) {
            id = B.BEDROCK;
          } else if (y < h - 3) {
            id = this.oreAt(wx, y, wz, h);
          } else if (y < h) {
            id = beach || alpine || snowy ? B.STONE : B.DIRT;
          } else {
            // the surface itself
            if (h < SEA_LEVEL) id = B.SAND;              // sea floor
            else if (beach) id = B.SAND;
            else if (snowy) id = B.SNOW;
            else if (alpine) id = B.STONE;
            else id = B.GRASS;
          }

          // Carve caves: winding tunnels under the ranges, big rooms in the
          // peaks. Only stone is a candidate, so the sea floor and the sky stay
          // put — and the top layer only gives way at the door, so a cave that
          // grazes a summit does not punch a second hole in it.
          if (id === B.STONE || id === B.COAL_ORE || id === B.GOLD_ORE) {
            const open = y === h ? isDoor : true;
            if (open && (this.isCave(wx, y, wz, h) || this.isCavern(wx, y, wz, h))) id = B.AIR;
          }

          if (id !== B.AIR) data[chunkIndex(lx, y, lz)] = id;
        }

        // The door. A cavern that reaches the top layer of a peak is opened up
        // here — but only at the one column the cell chose, which is what turns
        // "the ranges are full of holes" into "the mountain has an entrance".
        if (isDoor && (alpine || snowy)) {
          const below = data[chunkIndex(lx, h - 1, lz)];
          if (below === B.AIR && data[chunkIndex(lx, h, lz)] !== B.AIR) {
            data[chunkIndex(lx, h, lz)] = B.AIR;
          }
        }

        // Water fills the column up to sea level
        for (let y = h + 1; y <= SEA_LEVEL; y++) {
          data[chunkIndex(lx, y, lz)] = B.WATER;
        }
      }
    }

    this.decorateChunk(data, cx, cz);
    return data;
  }

  // Trees/flowers may straddle chunk borders: we scan a margin of world columns
  // around this chunk and stamp anything that overlaps it.
  decorateChunk(data, cx, cz) {
    const ox = cx * CHUNK_X;
    const oz = cz * CHUNK_Z;
    const M = 4; // margin for tree canopies

    // Built things go down first: the columns they cover are then kept clear
    // of trees and flowers (a canopy growing through a city roof looks awful).
    const built = new Set();
    const cities = citiesNearChunk(this.seed, this, cx, cz);
    for (const c of cities) {
      stampCity(this, data, cx, cz, c);
      for (const key of cityBlockedColumns(c)) built.add(key);
    }
    const castles = castlesNearChunk(this.seed, this, cx, cz);
    for (const c of castles) {
      stampCastle(this, data, cx, cz, c);
      for (const key of castleBlockedColumns(c)) built.add(key);
    }
    const ports = portsNearChunk(this.seed, this, cx, cz);
    for (const p of ports) {
      stampPort(this, data, cx, cz, p);
      for (const key of portBlockedColumns(p)) built.add(key);
    }
    for (const w of chunkWrecks(this.seed, this, cx, cz)) {
      stampWreck(this, data, cx, cz, w);
    }

    // Villages go next: same deal, their columns are kept clear too.
    const villages = villagesNearChunk(this.seed, this, cx, cz);
    for (const v of villages) {
      stampVillage(this, data, cx, cz, v);
      for (const key of villageBlockedColumns(v)) built.add(key);
    }

    // Wonders go last of the built things — they are stamped over whatever a
    // settlement got to first — and their grounds are kept clear as well.
    const landmarks = landmarksNearChunk(this.seed, this, cx, cz);
    for (const lm of landmarks) {
      stampLandmark(this, data, cx, cz, lm);
      for (const key of landmarkBlockedColumns(lm)) built.add(key);
    }
    const onBuilt = (wx, wz) => built.has(wx + ',' + wz);
    // A tree's canopy reaches three blocks past its trunk, so a trunk may only
    // stand where no built column is anywhere near it: no leaves over a roof.
    const nearBuilt = (wx, wz) => {
      for (let dz = -3; dz <= 3; dz++) {
        for (let dx = -3; dx <= 3; dx++) {
          if (built.has((wx + dx) + ',' + (wz + dz))) return true;
        }
      }
      return false;
    };

    for (let wz = oz - M; wz < oz + CHUNK_Z + M; wz++) {
      for (let wx = ox - M; wx < ox + CHUNK_X + M; wx++) {
        const r = hash2(wx, wz, this.seed);
        if (r > 0.012) continue; // ~1.2% of columns host a tree
        if (nearBuilt(wx, wz)) continue;
        const h = this.surfaceHeight(wx, wz);
        if (h <= SEA_LEVEL + 1 || h >= TREE_LINE) continue; // no beach/alpine forest
        if (this.biomeAt(wx, wz) < -0.55) continue; // keep it temperate
        // a cave mouth is not ground: nothing grows over a hole in the hillside
        if (this.getBlockLocal(data, wx - ox, h, wz - oz) === B.AIR) continue;

        const trunkH = 4 + Math.floor(hash2(wx, wz, this.seed ^ 0xabcdef) * 3); // 4..6
        const topY = h + trunkH;

        // Canopy: two 5x5 slabs + cap
        for (let dy = -2; dy <= 1; dy++) {
          const radius = dy <= -1 ? 2 : 1;
          for (let dx = -radius; dx <= radius; dx++) {
            for (let dz = -radius; dz <= radius; dz++) {
              if (dx === 0 && dz === 0 && dy <= 0) continue; // trunk space
              // Clip corners on the widest layer for a rounder look
              if (radius === 2 && Math.abs(dx) === 2 && Math.abs(dz) === 2 && hash2(wx + dx, wz + dz, 7) < 0.5) continue;
              this.setIfAir(data, cx, cz, wx + dx, topY + dy, wz + dz, B.LEAVES);
            }
          }
        }
        this.setIfAir(data, cx, cz, wx, topY + 1, wz, B.LEAVES);
        // Trunk
        for (let y = h + 1; y <= topY; y++) {
          this.set(data, cx, cz, wx, y, wz, B.LOG);
        }
        // Roots sit on grass
        this.set(data, cx, cz, wx, h, wz, B.DIRT);
      }
    }

    // Ground cover: flowers & tall grass (only inside this chunk)
    for (let lz = 0; lz < CHUNK_Z; lz++) {
      for (let lx = 0; lx < CHUNK_X; lx++) {
        const wx = ox + lx;
        const wz = oz + lz;
        const r = hash2(wx, wz, this.seed ^ 0x77aa13);
        const h = this.surfaceHeight(wx, wz);
        if (h <= SEA_LEVEL || h >= TREE_LINE) continue;
        if (this.getBlockLocal(data, lx, h, lz) !== B.GRASS) continue;
        if (onBuilt(wx, wz)) continue;
        if (r < 0.06) {
          this.setIfAir(data, cx, cz, wx, h + 1, wz, r < 0.02 ? B.FLOWER_RED : r < 0.04 ? B.FLOWER_YELLOW : B.TALL_GRASS);
        }
      }
    }
  }

  getBlockLocal(data, lx, y, lz) {
    if (y < 0 || y >= WORLD_HEIGHT || lx < 0 || lx >= CHUNK_X || lz < 0 || lz >= CHUNK_Z) return B.AIR;
    return data[chunkIndex(lx, y, lz)];
  }

  set(data, cx, cz, wx, y, wz, id) {
    const lx = wx - cx * CHUNK_X;
    const lz = wz - cz * CHUNK_Z;
    if (lx < 0 || lx >= CHUNK_X || lz < 0 || lz >= CHUNK_Z || y < 0 || y >= WORLD_HEIGHT) return;
    data[chunkIndex(lx, y, lz)] = id;
  }

  setIfAir(data, cx, cz, wx, y, wz, id) {
    const lx = wx - cx * CHUNK_X;
    const lz = wz - cz * CHUNK_Z;
    if (lx < 0 || lx >= CHUNK_X || lz < 0 || lz >= CHUNK_Z || y < 0 || y >= WORLD_HEIGHT) return;
    const i = chunkIndex(lx, y, lz);
    if (data[i] === B.AIR || data[i] === B.TALL_GRASS || data[i] === B.FLOWER_RED || data[i] === B.FLOWER_YELLOW) {
      data[i] = id;
    }
  }
}

/**
 * Cells that sea water would flood into when a block is broken at (x0,y0,z0).
 *
 * Without this, breaking a block under water leaves a dry pocket and the
 * water above it grows a bottom face - a floating sheet of water that reads
 * as a second layer. We flood the connected air pocket instead.
 *
 * Pure logic: returns the list of [x,y,z] cells to turn into water (the
 * caller applies them). Only pockets at or below sea level that touch water
 * are flooded, so shore holes and sky never get sucked in. Bounded by `max`
 * so a tunnel into a huge cave can't fill the world in one click.
 */
export function floodWaterCells(getBlock, x0, y0, z0, max = 256) {
  if (y0 > SEA_LEVEL || getBlock(x0, y0, z0) !== B.AIR) return [];

  const key = (x, y, z) => x + ',' + y + ',' + z;
  const seen = new Set([key(x0, y0, z0)]);
  const queue = [[x0, y0, z0]];
  const cells = [];
  let touchesWater = false;

  while (queue.length > 0) {
    const [x, y, z] = queue.shift();
    cells.push([x, y, z]);
    const nb = [
      [x + 1, y, z], [x - 1, y, z],
      [x, y + 1, z], [x, y - 1, z],
      [x, y, z + 1], [x, y, z - 1],
    ];
    for (const [nx, ny, nz] of nb) {
      if (ny < 0 || ny > SEA_LEVEL) continue; // never flood the open sky
      const id = getBlock(nx, ny, nz);
      if (id === B.WATER) {
        touchesWater = true;
      } else if (id === B.AIR && !seen.has(key(nx, ny, nz))) {
        seen.add(key(nx, ny, nz));
        queue.push([nx, ny, nz]);
      }
    }
  }

  return touchesWater ? cells.slice(0, max) : [];
}

// Find a safe spawn: first grass column near origin above sea level
export function findSpawn(gen) {
  for (let r = 0; r < 40; r++) {
    for (let a = 0; a < 8; a++) {
      const wx = Math.round(Math.cos((a / 8) * Math.PI * 2) * r * 4);
      const wz = Math.round(Math.sin((a / 8) * Math.PI * 2) * r * 4);
      const h = gen.surfaceHeight(wx, wz);
      if (h > SEA_LEVEL + 1 && h < TREE_LINE) return { x: wx + 0.5, y: h + 1, z: wz + 0.5 };
    }
  }
  return { x: 0.5, y: WORLD_HEIGHT - 8, z: 0.5 };
}