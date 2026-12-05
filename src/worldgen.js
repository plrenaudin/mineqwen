// Deterministic chunk terrain generation. Pure logic, testable in Node.

import { Noise, hash2, smoothstep, clamp } from './noise.js';
import { B } from './blocks.js';
import { villagesNearChunk, stampVillage, villageBlockedColumns } from './village.js';

export const CHUNK_X = 16;
export const CHUNK_Z = 16;
export const WORLD_HEIGHT = 64;
export const SEA_LEVEL = 24;

export function chunkIndex(x, y, z) {
  // x: 0..15, z: 0..15, y: 0..63
  return (y * CHUNK_Z + z) * CHUNK_X + x;
}

export class WorldGen {
  constructor(seed) {
    this.seed = seed | 0;
    this.heightNoise = new Noise(seed);
    this.detailNoise = new Noise(seed ^ 0x5f3759df);
    this.caveNoise = new Noise(seed ^ 0x1b873593);
    this.biomeNoise = new Noise(seed ^ 0x9e3779b9);
  }

  // World-space surface height (top solid block y)
  surfaceHeight(wx, wz) {
    const n = this.heightNoise;
    const continent = n.fbm2(wx * 0.0035, wz * 0.0035, 4); // large landmasses
    const hills = n.fbm2(wx * 0.012 + 400, wz * 0.012 - 400, 4); // rolling hills
    const mount = this.detailNoise.fbm2(wx * 0.006 - 900, wz * 0.006 + 900, 3);

    let h = SEA_LEVEL + 2 + continent * 14 + hills * 6;

    // Mountains rise where the mountain noise is high
    const mMask = smoothstep(0.25, 0.7, mount);
    h += mMask * 22 * (0.6 + 0.4 * Math.max(0, hills));

    return clamp(Math.floor(h), 4, WORLD_HEIGHT - 12);
  }

  isCave(wx, wy, wz) {
    const c = this.caveNoise;
    const v = c.perlin3(wx * 0.045, wy * 0.06, wz * 0.045);
    const v2 = c.perlin3(wx * 0.09 + 100, wy * 0.11, wz * 0.09 - 100);
    // Two intersecting noise fields carve winding tunnels
    return Math.abs(v) < 0.08 && Math.abs(v2) < 0.08 && wy > 2 && wy < 48;
  }

  biomeAt(wx, wz) {
    // -1..1: cold <-> warm. Snow caps handled by altitude instead.
    return this.biomeNoise.fbm2(wx * 0.004 + 700, wz * 0.004 - 700, 2);
  }

  generateChunk(cx, cz) {
    const data = new Uint8Array(CHUNK_X * WORLD_HEIGHT * CHUNK_Z);
    const ox = cx * CHUNK_X;
    const oz = cz * CHUNK_Z;

    for (let lz = 0; lz < CHUNK_Z; lz++) {
      for (let lx = 0; lx < CHUNK_X; lx++) {
        const wx = ox + lx;
        const wz = oz + lz;
        const h = this.surfaceHeight(wx, wz);
        const beach = h <= SEA_LEVEL + 1;
        const snowy = h >= 42;

        for (let y = 0; y < WORLD_HEIGHT; y++) {
          let id = B.AIR;
          if (y === 0) {
            id = B.BEDROCK;
          } else if (y < h - 3) {
            id = B.STONE;
          } else if (y < h) {
            id = beach || snowy ? (beach ? B.SAND : B.STONE) : B.DIRT;
          } else if (y === h) {
            if (h < SEA_LEVEL) id = B.SAND; // sea floor
            else if (beach) id = B.SAND;
            else if (snowy) id = B.SNOW;
            else id = B.GRASS;
          } else if (y <= SEA_LEVEL) {
            id = B.WATER;
          }

          // Carve caves below the surface (never below sea level to keep oceans sealed)
          if (id === B.STONE && this.isCave(wx, y, wz)) id = B.AIR;

          if (id !== B.AIR) data[chunkIndex(lx, y, lz)] = id;
        }

        // Fill water up to sea level where the column is open
        // (handled above by y <= SEA_LEVEL branch)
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

    // Villages go down first: the columns they cover are then kept clear of
    // trees and flowers (canopies would otherwise grow through a roof).
    const villages = villagesNearChunk(this.seed, this, cx, cz);
    let built = null;
    if (villages.length > 0) {
      built = new Set();
      for (const v of villages) {
        stampVillage(this, data, cx, cz, v);
        for (const key of villageBlockedColumns(v)) built.add(key);
      }
    }
    const onBuilt = (wx, wz) => built !== null && built.has(wx + ',' + wz);

    for (let wz = oz - M; wz < oz + CHUNK_Z + M; wz++) {
      for (let wx = ox - M; wx < ox + CHUNK_X + M; wx++) {
        const r = hash2(wx, wz, this.seed);
        if (r > 0.012) continue; // ~1.2% of columns host a tree
        if (onBuilt(wx, wz)) continue;
        const h = this.surfaceHeight(wx, wz);
        if (h <= SEA_LEVEL + 1 || h >= 40) continue; // no trees on beaches/snow caps
        if (this.biomeAt(wx, wz) < -0.55) continue; // keep it temperate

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
        if (h <= SEA_LEVEL || h >= 40) continue;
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
      if (h > SEA_LEVEL + 1 && h < 40) return { x: wx + 0.5, y: h + 1, z: wz + 0.5 };
    }
  }
  return { x: 0.5, y: WORLD_HEIGHT - 8, z: 0.5 };
}