// Weapons: the definition table, explosion craters, cave weapon caches and
// the humanoid drop roll. Pure logic (no THREE/DOM), unit-testable.
//
// Ammo is infinite — the only limit a weapon has is its `rate` (shots per
// second). Hitscan weapons break the block they hit and wound creatures;
// projectile weapons lob a shell that blasts a spherical crater wherever it
// lands. `radius` is that crater in blocks, and it climbs with the tier:
// a grenade digs a hole about nine blocks wide, a mini nuke levels a mountain.

import { hash2, clamp } from './noise.js';
import { CHUNK_X, CHUNK_Z, CAVE_LINE, SEA_LEVEL } from './worldgen.js';
import { B } from './blocks.js';

export const WEAPONS = {
  gun:        { key: 'gun',        name: 'Handgun',          tier: 1, mode: 'hitscan',     damage: 3, rate: 4,    auto: false, color: 0x9aa0a8 },
  rifle:      { key: 'rifle',      name: 'Rifle',            tier: 2, mode: 'hitscan',     damage: 5, rate: 3.2,  auto: false, color: 0x6d4a2f },
  machinegun: { key: 'machinegun', name: 'Machine Gun',      tier: 3, mode: 'hitscan',     damage: 2, rate: 11,   auto: true,  color: 0x3c4048 },
  grenade:    { key: 'grenade',    name: 'Grenade Launcher', tier: 4, mode: 'projectile', damage: 0, rate: 0.9,  auto: false, radius: 4.5, speed: 22, gravity: 14, color: 0x4a5d3a },
  rocket:     { key: 'rocket',     name: 'Rocket Launcher',  tier: 5, mode: 'projectile', damage: 0, rate: 0.7,  auto: false, radius: 7,   speed: 30, gravity: 3,  color: 0x556b2f },
  mininuke:   { key: 'mininuke',   name: 'Mini-Nuke Launcher', tier: 6, mode: 'projectile', damage: 0, rate: 0.25, auto: false, radius: 16, speed: 26, gravity: 8, color: 0xb03030 },
};

// Tier order: the hotbar lays them out this way, and the cave caches and
// drops lean on it (the better the weapon, the rarer it is).
export const WEAPON_LIST = Object.values(WEAPONS);

/**
 * The cells of a spherical crater centred on (x, y, z). Pure: returns the
 * list, the caller decides which of them it is allowed to destroy (bedrock,
 * unloaded chunks and the like are filtered at the call site).
 */
export function explosionCells(x, y, z, radius) {
  const r2 = radius * radius;
  const ri = Math.ceil(radius);
  const bx = Math.floor(x);
  const by = Math.floor(y);
  const bz = Math.floor(z);
  const out = [];
  for (let dy = -ri; dy <= ri; dy++) {
    for (let dz = -ri; dz <= ri; dz++) {
      for (let dx = -ri; dx <= ri; dx++) {
        if (dx * dx + dy * dy + dz * dz <= r2) out.push([bx + dx, by + dy, bz + dz]);
      }
    }
  }
  return out;
}

/**
 * Cells that water would flow into inside a blast crater.
 *
 * Without this, a rocket or a mini nuke fired over (or under) the sea leaves
 * a dry crater with a floating sheet of water for a ceiling. The general
 * flood (`floodWaterCells` in worldgen) is too greedy here — one underwater
 * shot would drain the whole connected cave system — so the flood is bounded
 * by the crater sphere itself: only air cells *inside* `cells` that connect
 * (through air) to water are returned, at or below sea level like everywhere
 * else. Water is never destroyed, so anything adjacent to the sphere can
 * feed it. Pure logic: returns the list of [x,y,z] cells to turn into water.
 */
export function floodCrater(getBlock, cells, max = 20000) {
  const key = (x, y, z) => x + ',' + y + ',' + z;
  const inside = new Set();
  for (const [x, y, z] of cells) inside.add(key(x, y, z));

  const seen = new Set();
  const queue = [];
  const out = [];
  let touchesWater = false;

  for (const [x, y, z] of cells) {
    if (y < 0 || y > SEA_LEVEL) continue; // never flood the open sky
    const k = key(x, y, z);
    if (seen.has(k) || getBlock(x, y, z) !== B.AIR) continue;
    seen.add(k);
    queue.push([x, y, z]);
  }

  while (queue.length > 0 && out.length < max) {
    const [x, y, z] = queue.shift();
    out.push([x, y, z]);
    const nb = [
      [x + 1, y, z], [x - 1, y, z],
      [x, y + 1, z], [x, y - 1, z],
      [x, y, z + 1], [x, y, z - 1],
    ];
    for (const [nx, ny, nz] of nb) {
      if (ny < 0 || ny > SEA_LEVEL) continue;
      const id = getBlock(nx, ny, nz);
      if (id === B.WATER) {
        touchesWater = true;
      } else if (id === B.AIR) {
        const k = key(nx, ny, nz);
        if (!inside.has(k) || seen.has(k)) continue; // the crater is the boundary
        seen.add(k);
        queue.push([nx, ny, nz]);
      }
    }
  }

  return touchesWater ? out : [];
}

// ------------------------------------------------------------ cave caches
// Weapons are stashed in caves: one roll per chunk, and when it comes up the
// cache sits in the highest cave cell of a candidate column that has a solid
// floor — close enough to the mountain's door to actually be findable.
// Rarer the better: a handgun stash is common, a mini nuke is a lottery win.
export const CAVE_CACHE_CHANCE = 0.16;

const CAVE_WEIGHTS = [
  ['gun', 30], ['rifle', 24], ['machinegun', 17],
  ['grenade', 12], ['rocket', 8], ['mininuke', 3],
];

function pickWeighted(table, r) {
  const total = table.reduce((s, [, w]) => s + w, 0);
  let t = clamp(r, 0, 0.999999) * total;
  for (const [k, w] of table) {
    t -= w;
    if (t < 0) return k;
  }
  return table[table.length - 1][0];
}

const caveCacheMemo = new Map();

/**
 * Weapon caches inside one chunk: `{ x, y, z, weapon }[]`, empty most of the
 * time. A pure function of the seed, memoised per `seed:cx,cz` like the other
 * settlement probes — the cave scan costs a few hundred noise samples, so it
 * is never run twice for the same chunk.
 */
export function chunkWeaponCaches(seed, gen, cx, cz) {
  const key = (seed | 0) + ':' + cx + ',' + cz;
  const hit = caveCacheMemo.get(key);
  if (hit !== undefined) return hit;

  const out = [];
  if (hash2(cx, cz, seed ^ 0x77eaa51) < CAVE_CACHE_CHANCE) {
    const caveOpen = (x, y, z, h) => gen.isCave(x, y, z, h) || gen.isCavern(x, y, z, h);
    for (let k = 0; k < 4 && out.length === 0; k++) {
      const r1 = hash2(cx * 3 + k, cz * 5 - k, seed ^ 0x2f6a11);
      const r2 = hash2(cx - k * 7, cz + k * 11, seed ^ 0x5c31d7);
      const wx = cx * CHUNK_X + Math.floor(r1 * CHUNK_X);
      const wz = cz * CHUNK_Z + Math.floor(hash2(cx + k * 13, cz - k * 3, seed ^ 0x19be53) * CHUNK_Z);
      const h = gen.surfaceHeight(wx, wz);
      if (h < CAVE_LINE) continue; // no caves under the meadows
      // the highest cave cell with solid floor underneath: easy to spot from
      // the door, and never floating over a bottomless shaft
      for (let y = h - 1; y > 3; y--) {
        if (!caveOpen(wx, y, wz, h)) continue;
        if (caveOpen(wx, y - 1, wz, h)) continue;
        out.push({
          x: wx + 0.5,
          y,
          z: wz + 0.5,
          weapon: pickWeighted(CAVE_WEIGHTS, hash2(wx, wz, seed ^ 0x4d11e7)),
        });
        break;
      }
    }
  }

  if (caveCacheMemo.size > 4096) caveCacheMemo.clear();
  caveCacheMemo.set(key, out);
  return out;
}

// ---------------------------------------------------------- humanoid drops
// Villagers and citizens sometimes drop their weapon when killed. The better
// the weapon, the rarer the drop, and a weapon the player already carries is
// never offered: one of each type, that is the rule.
export const HUMANOID_DROP_CHANCE = 0.35;

const DROP_WEIGHTS = [
  ['gun', 38], ['rifle', 26], ['machinegun', 16],
  ['grenade', 10], ['rocket', 7], ['mininuke', 3],
];

/**
 * @param r [0..1) roll
 * @param owned Set of weapon keys the player already carries
 * @returns the dropped weapon key, or null (all types already owned)
 */
export function rollHumanoidDrop(r, owned = new Set()) {
  const pool = DROP_WEIGHTS.filter(([k]) => !owned.has(k));
  if (!pool.length) return null;
  return pickWeighted(pool, r);
}