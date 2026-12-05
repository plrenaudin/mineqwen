// Chunk mesher: converts voxel data into renderable geometry buckets.
// Pure logic (no THREE dependency) so it can be unit-tested in Node.

import { B, BLOCKS } from './blocks.js';
import { CHUNK_X, CHUNK_Z, WORLD_HEIGHT, chunkIndex } from './worldgen.js';

const ATLAS_TILES = 16; // 16x16 tiles of 16px in a 256x256 atlas
const UV_INSET = 0.01; // tile-space inset to avoid edge bleeding

// Face definitions. Corners are wound CCW as seen from outside (validates
// with cross((v1-v0),(v2-v1)) === normal). UVs put v=1 at the block top for
// side faces so side textures (grass side) render upright.
export const FACES = [
  {
    // +X
    dir: [1, 0, 0],
    corners: [
      [1, 0, 1], [1, 0, 0], [1, 1, 0], [1, 1, 1],
    ],
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  },
  {
    // -X
    dir: [-1, 0, 0],
    corners: [
      [0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0],
    ],
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  },
  {
    // +Y (top)
    dir: [0, 1, 0],
    corners: [
      [0, 1, 1], [1, 1, 1], [1, 1, 0], [0, 1, 0],
    ],
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  },
  {
    // -Y (bottom)
    dir: [0, -1, 0],
    corners: [
      [0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1],
    ],
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  },
  {
    // +Z
    dir: [0, 0, 1],
    corners: [
      [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
    ],
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  },
  {
    // -Z
    dir: [0, 0, -1],
    corners: [
      [1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0],
    ],
    uvs: [[0, 0], [1, 0], [1, 1], [0, 1]],
  },
];

// AO brightness by occlusion count (0..3)
const AO_LEVELS = [0.55, 0.72, 0.86, 1.0];

export function tileUV(tile) {
  const tx = tile % ATLAS_TILES;
  const ty = Math.floor(tile / ATLAS_TILES);
  const s = 1 / ATLAS_TILES;
  const u0 = (tx + UV_INSET) * s;
  const u1 = (tx + 1 - UV_INSET) * s;
  // THREE.CanvasTexture uploads with flipY = true: texture v=0 is the BOTTOM
  // row of the canvas. Tile row ty occupies canvas rows [ty*16, (ty+1)*16),
  // which in texture space is v in [1-(ty+1)/16, 1-ty/16].
  const vBottom = 1 - (ty + 1 - UV_INSET) * s;
  const vTop = 1 - (ty + UV_INSET) * s;
  return [
    [u0, vBottom], [u1, vBottom], [u1, vTop], [u0, vTop],
  ];
}

function faceVisible(selfId, nbId) {
  const nb = BLOCKS[nbId];
  if (nb.opaque) return false;
  if (nbId === selfId) {
    if (selfId === B.LEAVES) return true; // dense canopy visible through texture holes
    return false; // water-water / glass-glass: skip
  }
  if (selfId === B.WATER) return nbId === B.AIR || !!nb.plant;
  return true;
}

function texFor(def, faceIdx) {
  if (def.tex.all !== undefined) return def.tex.all;
  if (faceIdx === 2) return def.tex.top;
  if (faceIdx === 3) return def.tex.bottom;
  return def.tex.side;
}

class Bucket {
  constructor() {
    this.positions = [];
    this.normals = [];
    this.uvs = [];
    this.colors = [];
    this.indices = [];
    this.vcount = 0;
  }

  quad(corners, normal, uv, color) {
    const base = this.vcount;
    for (let i = 0; i < 4; i++) {
      this.positions.push(corners[i][0], corners[i][1], corners[i][2]);
      this.normals.push(normal[0], normal[1], normal[2]);
      this.uvs.push(uv[i][0], uv[i][1]);
      this.colors.push(color, color, color);
    }
    this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    this.vcount += 4;
  }

  isEmpty() {
    return this.vcount === 0;
  }
}

/**
 * Mesh a chunk.
 * @param getBlock (wx, wy, wz) => blockId  (world-space accessor)
 * @param occ (wx, wy, wz) => bool occludes AO (opaque blocks)
 * @param cx, cz chunk coords
 */
export function meshChunk(getBlock, occ, cx, cz) {
  const solid = new Bucket();
  const cutout = new Bucket();
  const water = new Bucket();
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;

  for (let y = 0; y < WORLD_HEIGHT; y++) {
    for (let lz = 0; lz < CHUNK_Z; lz++) {
      for (let lx = 0; lx < CHUNK_X; lx++) {
        const wx = ox + lx;
        const wz = oz + lz;
        const id = getBlock(wx, y, wz);
        if (id === B.AIR) continue;
        const def = BLOCKS[id];

        if (def.plant) {
          addPlant(cutout, wx, y, wz, texFor(def, 0));
          continue;
        }

        if (id === B.WATER) {
          addWater(water, getBlock, wx, y, wz, texFor(def, 0));
          continue;
        }

        const bucket = def.kind === 'cutout' ? cutout : solid;
        for (let f = 0; f < 6; f++) {
          const face = FACES[f];
          const nx = wx + face.dir[0];
          const ny = y + face.dir[1];
          const nz = wz + face.dir[2];
          const nb = getBlock(nx, ny, nz);
          if (!faceVisible(id, nb)) continue;

          const uv = tileUV(texFor(def, f));
          // Ambient occlusion per corner (cutout blocks skip AO)
          const useAO = def.kind !== 'cutout';
          const corners = [];
          const brights = [];
          for (let ci = 0; ci < 4; ci++) {
            const c = face.corners[ci];
            corners.push([wx + c[0], y + c[1], wz + c[2]]);
            brights.push(useAO ? cornerAO(occ, wx, y, wz, face, ci) : 1);
          }
          if (useAO) {
            const base = bucket.vcount;
            for (let i = 0; i < 4; i++) {
              const c = corners[i];
              bucket.positions.push(c[0], c[1], c[2]);
              bucket.normals.push(face.dir[0], face.dir[1], face.dir[2]);
              bucket.uvs.push(uv[i][0], uv[i][1]);
              const b = brights[i];
              bucket.colors.push(b, b, b);
            }
            bucket.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
            bucket.vcount += 4;
          } else {
            bucket.quad(corners, face.dir, uv, 1);
          }
        }
      }
    }
  }

  return { solid, cutout, water };
}

function cornerAO(occ, wx, y, wz, face, ci) {
  const [dx, dy, dz] = face.dir;
  const c = face.corners[ci];
  // Tangent axes: the two axes that are not the normal axis
  const nAxis = dx !== 0 ? 0 : dy !== 0 ? 1 : 2;
  const t1 = nAxis === 0 ? 1 : 0;
  const t2 = nAxis === 2 ? 1 : 2;
  const cornerVal = [c[0], c[1], c[2]];
  const s1 = cornerVal[t1] === 1 ? 1 : -1;
  const s2 = cornerVal[t2] === 1 ? 1 : -1;

  // Neighbour cell in front of the face
  const bx = wx + dx;
  const by = y + dy;
  const bz = wz + dz;

  const t1v = [0, 0, 0]; t1v[t1] = s1;
  const t2v = [0, 0, 0]; t2v[t2] = s2;

  const a = occ(bx + t1v[0], by + t1v[1], bz + t1v[2]) ? 1 : 0;
  const b = occ(bx + t2v[0], by + t2v[1], bz + t2v[2]) ? 1 : 0;
  const cc = occ(bx + t1v[0] + t2v[0], by + t1v[1] + t2v[1], bz + t1v[2] + t2v[2]) ? 1 : 0;

  const level = a && b ? 0 : 3 - (a + b + cc);
  return AO_LEVELS[level];
}

function addWater(water, getBlock, wx, y, wz, tile) {
  const above = getBlock(wx, y + 1, wz);
  const topH = above === B.WATER ? 1 : 0.875;
  const uv = tileUV(tile);

  for (let f = 0; f < 6; f++) {
    const face = FACES[f];
    const nb = getBlock(wx + face.dir[0], y + face.dir[1], wz + face.dir[2]);
    if (!faceVisible(B.WATER, nb)) continue;

    // Lower the top edge of side faces when the water surface is exposed
    const corners = face.corners.map((c) => {
      const cy = c[1] === 1 ? topH : 0;
      return [wx + c[0], y + cy, wz + c[2]];
    });
    water.quad(corners, face.dir, uv, 1);
  }
}

function addPlant(bucket, wx, y, wz, tile) {
  // Two crossed quads, inset slightly
  const a = 0.15, b = 0.85;
  const uv = tileUV(tile);
  const quads = [
    [
      [wx + a, y, wz + a], [wx + b, y, wz + b], [wx + b, y + 1, wz + b], [wx + a, y + 1, wz + a],
    ],
    [
      [wx + b, y, wz + a], [wx + a, y, wz + b], [wx + a, y + 1, wz + b], [wx + b, y + 1, wz + a],
    ],
  ];
  for (const q of quads) {
    // Winding doesn't matter: plants render double-sided
    bucket.quad(q, [0, 1, 0], uv, 1);
  }
}

export { chunkIndex };