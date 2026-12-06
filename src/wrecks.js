// Shipwrecks: the debris of the boats that never made port. They only settle
// in the deep water — the ocean floor is shallow almost everywhere, so this is
// a rare sight even out at sea.
//
// Pure logic (no THREE/DOM), derived from the seed alone, never saved.

import { hash2 } from './noise.js';
import { B } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL } from './worldgen.js';
import { Builder } from './stamp.js';

export const WRECK_MIN_DEPTH = 16;   // nothing sinks in a tide pool
// Rares of the rare: 0.1% of the columns deep enough, which works out at about
// one wreck per 250x250 blocks of open ocean. At the old 2% you met one every
// fifty blocks and the sea stopped feeling empty.
export const WRECK_CHANCE = 0.001;
// A hull runs 7..10 blocks and a broken mast another 5, so a wreck started
// near a chunk border spills into its neighbour. Scan a margin, and let both
// chunks stamp the same wreck: each writes only the columns it owns, so the
// two halves fit together exactly (the layout is a pure function of the seed).
export const WRECK_MARGIN = 14;

/**
 * Wrecks in one chunk. Each is described by its bed column, so a wreck that
 * straddles a chunk border is finished by whichever chunk owns each column.
 */
export function chunkWrecks(seed, gen, cx, cz) {
  const out = [];
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  for (let wz = oz - WRECK_MARGIN; wz < oz + CHUNK_Z + WRECK_MARGIN; wz++) {
    for (let wx = ox - WRECK_MARGIN; wx < ox + CHUNK_X + WRECK_MARGIN; wx++) {
      // the coin flip first: it is nearly free, and only 2% of columns pass
      if (hash2(wx, wz, seed ^ 0x1e7c3d) > WRECK_CHANCE) continue;
      const h = gen.surfaceHeight(wx, wz);
      const depth = SEA_LEVEL - h;
      if (depth < WRECK_MIN_DEPTH) continue;
      // one wreck per patch of deep water: only the first column of a run
      // (going west and north) may host one, so wrecks do not pile up
      if (gen.surfaceHeight(wx - 1, wz) >= SEA_LEVEL - WRECK_MIN_DEPTH) continue;
      if (gen.surfaceHeight(wx, wz - 1) >= SEA_LEVEL - WRECK_MIN_DEPTH) continue;
      out.push({
        x: wx,
        z: wz,
        floor: h,
        yaw: hash2(wx + 3, wz - 7, seed ^ 0x2f8d4e) < 0.5 ? 'x' : 'z',
        tilt: hash2(wx - 5, wz + 2, seed ^ 0x3a9e5f),
        seed: (hash2(wx, wz, seed ^ 0x4bae60) * 0x7ffffffe) | 0,
      });
    }
  }
  return out;
}

/**
 * Write one wreck into a chunk: a broken hull lying on its side on the sea
 * floor, a snapped mast, scattered crates — and a little gold for whoever
 * finds it first.
 */
export function stampWreck(gen, data, cx, cz, w) {
  const b = new Builder(gen, data, cx, cz);
  const y = w.floor + 1;              // the wreck rests on the sand
  const along = w.yaw === 'x';
  const len = 7 + Math.floor(w.tilt * 4);   // 7..10 blocks of hull

  // hull: a keel with ribs, half buried, tilted so one end sticks up
  for (let i = 0; i < len; i++) {
    const lift = Math.round(i * w.tilt * 0.6);   // the bow rides up
    for (let k = -1; k <= 1; k++) {
      const x = along ? w.x + i : w.x;
      const z = along ? w.z : w.z + i;
      b.put(x, y + lift, z, B.PLANKS);                       // keel
      if (i % 2 === 0) {
        b.put(x, y + 1 + lift, z, B.LOG);                    // rib
        if (k !== 0 || i % 4 === 0) b.put(x, y + lift - 1, z, B.PLANKS);
      }
    }
    // the sides crumble towards the stern
    if (i > len - 4) {
      const x = along ? w.x + i : w.x + 1;
      const z = along ? w.z + 1 : w.z + i;
      if (w.tilt < 0.6) b.put(x, y + lift, z, B.PLANKS);
    }
  }

  // a snapped mast lying in the sand
  const mastX = along ? w.x + 2 : w.x - 1;
  const mastZ = along ? w.z - 1 : w.z + 2;
  for (let i = 0; i < 5; i++) {
    b.put(along ? mastX + i : mastX, y, along ? mastZ : mastZ + i, B.LOG);
  }
  b.put(along ? mastX + 4 : mastX, y, along ? mastZ : mastZ + 4, B.SAIL);

  // cargo: crates and a little gold, half swallowed by the sand
  const cargo = [
    [1, 1], [3, -1], [len - 2, 1],
  ];
  for (const [i, k] of cargo) {
    const x = along ? w.x + i : w.x + k;
    const z = along ? w.z + k : w.z + i;
    const lift = Math.round(i * w.tilt * 0.6);
    b.put(x, y + 1 + lift, z, B.CRATE);
  }
  const gx = along ? w.x + 2 : w.x;
  const gz = along ? w.z : w.z + 2;
  b.put(gx, y + 1, gz, B.GOLD_ORE);
  if (w.tilt > 0.5) b.put(gx + (along ? 1 : 0), y + 1, gz + (along ? 0 : 1), B.GOLD_ORE);
}
