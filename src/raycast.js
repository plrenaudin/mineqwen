// Voxel raycast (Amanatides & Woo grid traversal). Pure logic.

import { B, BLOCKS } from './blocks.js';
import { WORLD_HEIGHT } from './worldgen.js';

/**
 * Ray-march the voxel grid.
 * @param getBlock (wx, wy, wz) => id
 * @param origin {x,y,z}, dir normalized {x,y,z}
 * @param maxDist
 * @returns null | { x, y, z, nx, ny, nz }  (block hit + face normal)
 */
export function raycast(getBlock, origin, dir, maxDist = 6) {
  let x = Math.floor(origin.x);
  let y = Math.floor(origin.y);
  let z = Math.floor(origin.z);

  const stepX = dir.x > 0 ? 1 : -1;
  const stepY = dir.y > 0 ? 1 : -1;
  const stepZ = dir.z > 0 ? 1 : -1;

  const tDeltaX = dir.x !== 0 ? Math.abs(1 / dir.x) : Infinity;
  const tDeltaY = dir.y !== 0 ? Math.abs(1 / dir.y) : Infinity;
  const tDeltaZ = dir.z !== 0 ? Math.abs(1 / dir.z) : Infinity;

  const frac = (v) => v - Math.floor(v);
  let tMaxX = dir.x !== 0 ? ((stepX > 0 ? 1 - frac(origin.x) : frac(origin.x)) || 1e-9) * tDeltaX : Infinity;
  let tMaxY = dir.y !== 0 ? ((stepY > 0 ? 1 - frac(origin.y) : frac(origin.y)) || 1e-9) * tDeltaY : Infinity;
  let tMaxZ = dir.z !== 0 ? ((stepZ > 0 ? 1 - frac(origin.z) : frac(origin.z)) || 1e-9) * tDeltaZ : Infinity;

  let nx = 0, ny = 0, nz = 0;
  let t = 0;

  for (let i = 0; i < 256; i++) {
    const id = getBlock(x, y, z);
    if (id !== B.AIR && id !== B.WATER) {
      return { x, y, z, nx, ny, nz };
    }
    // advance
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      x += stepX;
      t = tMaxX;
      tMaxX += tDeltaX;
      nx = -stepX; ny = 0; nz = 0;
    } else if (tMaxY < tMaxZ) {
      y += stepY;
      t = tMaxY;
      tMaxY += tDeltaY;
      nx = 0; ny = -stepY; nz = 0;
    } else {
      z += stepZ;
      t = tMaxZ;
      tMaxZ += tDeltaZ;
      nx = 0; ny = 0; nz = -stepZ;
    }
    if (t > maxDist) break;
    // don't raycast outside the vertical world bounds
    if (y < 0 || y > WORLD_HEIGHT) break;
  }
  return null;
}

export function isTargetable(id) {
  return id !== B.AIR && id !== B.WATER;
}

export { BLOCKS };