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

// The six faces' corners, flattened to 12 floats each, plus the unit vectors
// (dx,dy,dz). Flat arrays so the inner loop allocates nothing at all.
const FACE_DIR = new Int8Array(18);
const FACE_CORNER = new Float32Array(6 * 12);
FACES.forEach((f, i) => {
  FACE_DIR[i * 3] = f.dir[0];
  FACE_DIR[i * 3 + 1] = f.dir[1];
  FACE_DIR[i * 3 + 2] = f.dir[2];
  for (let c = 0; c < 4; c++) {
    FACE_CORNER[i * 12 + c * 3] = f.corners[c][0];
    FACE_CORNER[i * 12 + c * 3 + 1] = f.corners[c][1];
    FACE_CORNER[i * 12 + c * 3 + 2] = f.corners[c][2];
  }
});

// UVs per tile, laid out flat (u,v per corner) and built once: a meshing pass
// asks for a few thousand tiles and this is the difference between allocating
// ten thousand little arrays and not.
const UV_FLAT = new Float32Array(ATLAS_TILES * ATLAS_TILES * 8);
let uvReady = false;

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

function buildUVs() {
  if (uvReady) return;
  const s = 1 / ATLAS_TILES;
  for (let tile = 0; tile < ATLAS_TILES * ATLAS_TILES; tile++) {
    const tx = tile % ATLAS_TILES;
    const ty = Math.floor(tile / ATLAS_TILES);
    const u0 = (tx + UV_INSET) * s;
    const u1 = (tx + 1 - UV_INSET) * s;
    const vBottom = 1 - (ty + 1 - UV_INSET) * s;
    const vTop = 1 - (ty + UV_INSET) * s;
    const o = tile * 8;
    UV_FLAT[o] = u0; UV_FLAT[o + 1] = vBottom;
    UV_FLAT[o + 2] = u1; UV_FLAT[o + 3] = vBottom;
    UV_FLAT[o + 4] = u1; UV_FLAT[o + 5] = vTop;
    UV_FLAT[o + 6] = u0; UV_FLAT[o + 7] = vTop;
  }
  uvReady = true;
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

// A growable typed-array vertex buffer. Plain JS arrays with push() cost more
// than the whole rest of the mesher at this world size (a chunk is ~100k
// floats), so the buckets grow by doubling instead.
class Bucket {
  constructor() {
    this.cap = 256;              // vertices
    this.vcount = 0;
    this.icount = 0;
    this.positions = new Float32Array(this.cap * 3);
    this.normals = new Float32Array(this.cap * 3);
    this.uvs = new Float32Array(this.cap * 2);
    this.colors = new Float32Array(this.cap * 3);
    this.indices = new Uint32Array(this.cap * 2);   // an upper bound: 6 per quad
    this.nidx = 0;
  }

  grow(need) {
    if (need <= this.cap) return;
    let cap = this.cap;
    while (cap < need) cap *= 2;
    const grow = (src, size) => {
      const out = new (src.constructor)(cap * size);
      out.set(src.subarray(0, this.vcount * size));
      return out;
    };
    this.positions = grow(this.positions, 3);
    this.normals = grow(this.normals, 3);
    this.colors = grow(this.colors, 3);
    this.uvs = grow(this.uvs, 2);
    const idx = new Uint32Array(cap * 1.5);
    idx.set(this.indices.subarray(0, this.nidx));
    this.indices = idx;
    this.cap = cap;
  }

  /** @param corners flat [x0,y0,z0, x1,...] @param uvBase offset into UV_FLAT */
  quad(corners, nx, ny, nz, uvBase, color) {
    this.grow(this.vcount + 4);
    const v = this.vcount;
    for (let i = 0; i < 4; i++) {
      const p3 = (v + i) * 3;
      const p2 = (v + i) * 2;
      const c3 = i * 3;
      this.positions[p3] = corners[c3];
      this.positions[p3 + 1] = corners[c3 + 1];
      this.positions[p3 + 2] = corners[c3 + 2];
      this.normals[p3] = nx;
      this.normals[p3 + 1] = ny;
      this.normals[p3 + 2] = nz;
      this.colors[p3] = color;
      this.colors[p3 + 1] = color;
      this.colors[p3 + 2] = color;
      this.uvs[p2] = UV_FLAT[uvBase + i * 2];
      this.uvs[p2 + 1] = UV_FLAT[uvBase + i * 2 + 1];
    }
    const i6 = this.nidx;
    this.indices[i6] = v;
    this.indices[i6 + 1] = v + 1;
    this.indices[i6 + 2] = v + 2;
    this.indices[i6 + 3] = v;
    this.indices[i6 + 4] = v + 2;
    this.indices[i6 + 5] = v + 3;
    this.nidx += 6;
    this.vcount += 4;
  }

  isEmpty() {
    return this.vcount === 0;
  }

  /** Exact-size views, so the GPU only gets what was actually written. */
  out() {
    return {
      positions: this.positions.subarray(0, this.vcount * 3),
      normals: this.normals.subarray(0, this.vcount * 3),
      colors: this.colors.subarray(0, this.vcount * 3),
      uvs: this.uvs.subarray(0, this.vcount * 2),
      indices: this.indices.subarray(0, this.nidx),
      vcount: this.vcount,
      isEmpty: () => this.vcount === 0,
    };
  }
}

/**
 * Mesh a chunk.
 * @param getBlock (wx, wy, wz) => blockId  (world-space accessor; only asked
 *        about the eight neighbouring chunks and the sky above)
 * @param occ kept for callers that already have one; ambient occlusion reads the
 *        block table through the accessor instead (same answer, faster)
 * @param cx, cz chunk coords
 * @param data optional Uint8Array of this chunk: reading it directly skips a
 *        map lookup per voxel, which is most of the cost of meshing
 */
export function meshChunk(getBlock, occ, cx, cz, data) {
  // Before any face is written: the UV table is lazily built, and it used to be
  // built *after* the loop, so the first chunk of a session meshed with an empty
  // table — every UV came out 0, every face sampled the atlas corner and the
  // whole chunk rendered as one black patch until a block edit remeshed it.
  buildUVs();
  const solid = new Bucket();
  const cutout = new Bucket();
  const water = new Bucket();
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;

  // Inside-chunk reads go straight at the array; everything else falls back to
  // the world accessor. Same signature, one tenth of the map traffic.
  const at = (wx, wy, wz) => {
    if (!data) return getBlock(wx, wy, wz);
    const lx = wx - ox;
    const lz = wz - oz;
    if (lx < 0 || lx >= CHUNK_X || lz < 0 || lz >= CHUNK_Z || wy < 0 || wy >= WORLD_HEIGHT) {
      return getBlock(wx, wy, wz);
    }
    return data[chunkIndex(lx, wy, lz)];
  };

  // Nothing lives above the highest block (plus one layer of air for its top
  // face), so a chunk of plains does not pay for eighty layers of sky.
  let topY = WORLD_HEIGHT - 1;
  if (data) {
    const layer = CHUNK_X * CHUNK_Z;
    while (topY > 0) {
      let any = false;
      const base = topY * layer;
      for (let i = 0; i < layer; i++) {
        if (data[base + i] !== B.AIR) { any = true; break; }
      }
      if (any) break;
      topY--;
    }
  }

  for (let y = 0; y <= topY; y++) {
    for (let lz = 0; lz < CHUNK_Z; lz++) {
      for (let lx = 0; lx < CHUNK_X; lx++) {
        const wx = ox + lx;
        const wz = oz + lz;
        const id = at(wx, y, wz);
        if (id === B.AIR) continue;
        const def = BLOCKS[id];

        if (def.plant) {
          addPlant(cutout, wx, y, wz, texFor(def, 0));
          continue;
        }

        if (id === B.WATER) {
          addWater(water, at, wx, y, wz, texFor(def, 0));
          continue;
        }

        const bucket = def.kind === 'cutout' ? cutout : solid;
        const useAO = def.kind !== 'cutout';
        for (let f = 0; f < 6; f++) {
          const d3 = f * 3;
          const dx = FACE_DIR[d3];
          const dy = FACE_DIR[d3 + 1];
          const dz = FACE_DIR[d3 + 2];
          const nb = at(wx + dx, y + dy, wz + dz);
          if (!faceVisible(id, nb)) continue;

          const uvBase = texFor(def, f) * 8;
          const cBase = f * 12;
          bucket.grow(bucket.vcount + 4);
          const base = bucket.vcount;
          for (let ci = 0; ci < 4; ci++) {
            const c3 = cBase + ci * 3;
            const cx = FACE_CORNER[c3];
            const cy = FACE_CORNER[c3 + 1];
            const cz = FACE_CORNER[c3 + 2];
            const p3 = (base + ci) * 3;
            const p2 = (base + ci) * 2;
            bucket.positions[p3] = wx + cx;
            bucket.positions[p3 + 1] = y + cy;
            bucket.positions[p3 + 2] = wz + cz;
            bucket.normals[p3] = dx;
            bucket.normals[p3 + 1] = dy;
            bucket.normals[p3 + 2] = dz;
            bucket.uvs[p2] = UV_FLAT[uvBase + ci * 2];
            bucket.uvs[p2 + 1] = UV_FLAT[uvBase + ci * 2 + 1];
            // Ambient occlusion per corner (cutout blocks skip AO)
            const b = useAO ? cornerAO(at, wx, y, wz, f, ci) : 1;
            bucket.colors[p3] = b;
            bucket.colors[p3 + 1] = b;
            bucket.colors[p3 + 2] = b;
          }
          const i6 = bucket.nidx;
          bucket.indices[i6] = base;
          bucket.indices[i6 + 1] = base + 1;
          bucket.indices[i6 + 2] = base + 2;
          bucket.indices[i6 + 3] = base;
          bucket.indices[i6 + 4] = base + 2;
          bucket.indices[i6 + 5] = base + 3;
          bucket.nidx += 6;
          bucket.vcount += 4;
        }
      }
    }
  }

  return { solid: solid.out(), cutout: cutout.out(), water: water.out() };
}

function cornerAO(at, wx, y, wz, f, ci) {
  const d3 = f * 3;
  const dx = FACE_DIR[d3];
  const dy = FACE_DIR[d3 + 1];
  const dz = FACE_DIR[d3 + 2];
  const cBase = f * 12 + ci * 3;
  const cornerVal = [FACE_CORNER[cBase], FACE_CORNER[cBase + 1], FACE_CORNER[cBase + 2]];
  // Tangent axes: the two axes that are not the normal axis
  const nAxis = dx !== 0 ? 0 : dy !== 0 ? 1 : 2;
  const t1 = nAxis === 0 ? 1 : 0;
  const t2 = nAxis === 2 ? 1 : 2;
  const s1 = cornerVal[t1] === 1 ? 1 : -1;
  const s2 = cornerVal[t2] === 1 ? 1 : -1;

  // Neighbour cell in front of the face
  const bx = wx + dx;
  const by = y + dy;
  const bz = wz + dz;

  const t1v = [0, 0, 0]; t1v[t1] = s1;
  const t2v = [0, 0, 0]; t2v[t2] = s2;

  // A corner is darkened by the blocks touching it. These samples often land
  // just outside the chunk, so they go through the same accessor as the rest.
  const a = BLOCKS[at(bx + t1v[0], by + t1v[1], bz + t1v[2])].opaque ? 1 : 0;
  const b = BLOCKS[at(bx + t2v[0], by + t2v[1], bz + t2v[2])].opaque ? 1 : 0;
  const cc = BLOCKS[at(bx + t1v[0] + t2v[0], by + t1v[1] + t2v[1], bz + t2v[2] + t2v[2])].opaque ? 1 : 0;

  const level = a && b ? 0 : 3 - (a + b + cc);
  return AO_LEVELS[level];
}

const WATER_CORNERS = new Float32Array(12);

function addWater(water, at, wx, y, wz, tile) {
  const above = at(wx, y + 1, wz);
  const topH = above === B.WATER ? 1 : 0.875;
  const uvBase = tile * 8;

  for (let f = 0; f < 6; f++) {
    const d3 = f * 3;
    const nb = at(wx + FACE_DIR[d3], y + FACE_DIR[d3 + 1], wz + FACE_DIR[d3 + 2]);
    if (!faceVisible(B.WATER, nb)) continue;

    // Lower the top edge of side faces when the water surface is exposed
    const cBase = f * 12;
    for (let ci = 0; ci < 4; ci++) {
      const cy = FACE_CORNER[cBase + ci * 3 + 1] === 1 ? topH : 0;
      WATER_CORNERS[ci * 3] = wx + FACE_CORNER[cBase + ci * 3];
      WATER_CORNERS[ci * 3 + 1] = y + cy;
      WATER_CORNERS[ci * 3 + 2] = wz + FACE_CORNER[cBase + ci * 3 + 2];
    }
    water.quad(WATER_CORNERS, FACE_DIR[d3], FACE_DIR[d3 + 1], FACE_DIR[d3 + 2], uvBase, 1);
  }
}

const PLANT_CORNERS = new Float32Array(12);

function addPlant(bucket, wx, y, wz, tile) {
  // Two crossed quads, inset slightly. Winding doesn't matter: plants render
  // double-sided.
  const a = 0.15;
  const b = 0.85;
  const uvBase = tile * 8;
  const quads = [
    [[a, 0, a], [b, 0, b], [b, 1, b], [a, 1, a]],
    [[b, 0, a], [a, 0, b], [a, 1, b], [b, 1, a]],
  ];
  for (const q of quads) {
    for (let i = 0; i < 4; i++) {
      PLANT_CORNERS[i * 3] = wx + q[i][0];
      PLANT_CORNERS[i * 3 + 1] = y + q[i][1];
      PLANT_CORNERS[i * 3 + 2] = wz + q[i][2];
    }
    bucket.quad(PLANT_CORNERS, 0, 1, 0, uvBase, 1);
  }
}

export { chunkIndex };