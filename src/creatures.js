// Passive creatures: species table, deterministic chunk spawning, wander AI
// and simple AABB physics. Pure logic (no THREE/DOM), unit-testable.

import { hash2, clamp } from './noise.js';
import { B, BLOCKS } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL, WORLD_HEIGHT } from './worldgen.js';
import { villagerSpawns, villageAtCell, VILLAGE_CELL_CHUNKS } from './village.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- species
// width/height are the collision AABB; models are drawn a bit taller than
// the AABB in places (horns/comb are cosmetic).
// `weight: 0` keeps the villager out of the wild herd: it only spawns from a
// village (see villagerSpawns), never from chunkCreatureSpawns.
export const SPECIES = {
  sheep:   { key: 'sheep',   name: 'Sheep',   weight: 4, hp: 3, width: 0.75, height: 1.3,  speed: 1.5,  callRate: 0.85 },
  cow:     { key: 'cow',     name: 'Cow',     weight: 3, hp: 4, width: 0.9,  height: 1.45, speed: 1.35, callRate: 0.6 },
  pig:     { key: 'pig',     name: 'Pig',     weight: 3, hp: 3, width: 0.7,  height: 1.0,  speed: 1.7,  callRate: 1.15 },
  chicken: { key: 'chicken', name: 'Chicken', weight: 2, hp: 2, width: 0.45, height: 0.85, speed: 1.9,  callRate: 1.5, softFall: true },
  villager:{ key: 'villager',name: 'Villager',weight: 0, hp: 6, width: 0.6,  height: 1.8,  speed: 1.05, callRate: 0.8, humanoid: true },
};

export const SPECIES_LIST = Object.values(SPECIES);

// Flat colours used by the 3D models (mobmodels.js) and death poofs.
export const PALETTES = {
  sheep:   { body: 0xe9e7e1, head: 0xd8d0c2, leg: 0xb9b2a4, accent: 0x2e2a26 },
  cow:     { body: 0xe8e5df, patch: 0x2a241f, head: 0x2a241f, muzzle: 0xcbbfae, leg: 0x2a241f, udder: 0xe5b8b3, eye: 0xe8e2d0, horn: 0xd9d2c0 },
  pig:     { body: 0xe8a29e, head: 0xe8a29e, snout: 0xd98d89, leg: 0xdd9a96, accent: 0x2e2a26 },
  chicken: { body: 0xf0efe9, wing: 0xdcdad2, head: 0xf0efe9, beak: 0xe8a53c, comb: 0xd84b3c, leg: 0xd8a13c, accent: 0x2e2a26 },
  villager:{ body: 0x7a5a3c, robe: 0x69492f, skin: 0xd7a276, hair: 0x4a3423, leg: 0x3c3550, accent: 0x2e2a26, eye: 0xf2efe6 },
};

export function hexToRgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

export function speciesParticleColor(speciesKey) {
  return hexToRgb(PALETTES[speciesKey].body);
}

export function pickSpecies(r) {
  const total = SPECIES_LIST.reduce((s, d) => s + d.weight, 0);
  let t = clamp(r, 0, 0.999999) * total;
  for (const d of SPECIES_LIST) {
    t -= d.weight;
    if (t < 0) return d;
  }
  return SPECIES_LIST[SPECIES_LIST.length - 1];
}

// ------------------------------------------------------------- spawning
const SLOTS_PER_CHUNK = 6;
const SLOT_CHANCE = 0.62;

// Deterministic candidate spawn points for one chunk. Mirrors the worldgen
// rules: grass only (no beaches/snow caps), temperate biome, never a tree
// column. Position comes only from the seed, so the same world always
// produces the same animals.
export function chunkCreatureSpawns(seed, gen, cx, cz) {
  const out = [];
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  for (let slot = 0; slot < SLOTS_PER_CHUNK; slot++) {
    const r1 = hash2(cx * 4 + slot, cz * 4 - slot * 13, seed ^ 0x51ed270b);
    if (r1 > SLOT_CHANCE) continue;
    const r2 = hash2(cx * 4 - slot * 7, cz * 4 + slot, seed ^ 0x1f8b3cd5);
    const r3 = hash2(cx + slot * 31, cz - slot * 17, seed ^ 0x7a3c9e11);
    const wx = ox + Math.floor(r2 * CHUNK_X);
    const wz = oz + Math.floor(r3 * CHUNK_Z);
    const h = gen.surfaceHeight(wx, wz);
    if (h <= SEA_LEVEL + 1 || h >= 40) continue;   // need grassland
    if (gen.biomeAt(wx, wz) < -0.55) continue;     // same temperate rule as trees
    if (hash2(wx, wz, seed) <= 0.012) continue;    // tree column
    out.push({
      slot,
      x: wx + 0.5,
      y: h + 1,
      z: wz + 0.5,
      species: pickSpecies(hash2(wx + 7, wz - 3, seed ^ 0xbeef1234)),
      yaw: hash2(wx - 11, wz + 5, seed ^ 0x0dde55) * TAU,
    });
  }
  return out;
}

// ---------------------------------------------------------------- creature
export class Creature {
  /**
   * @param home optional { x, z, r } leash: the creature heads back towards
   *        it when it strays further than r blocks (villagers stay home).
   */
  constructor(id, species, x, y, z, yaw, home = null) {
    this.id = id;
    this.species = species;
    this.x = x;
    this.y = y; // feet
    this.z = z;
    this.yaw = yaw;
    this.home = home;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.onGround = false;
    this.hp = species.hp;
    this.state = 'idle';           // idle | wander | graze | panic
    this.stateT = 1 + Math.random() * 3;
    this.moveYaw = yaw;            // heading the AI wants to travel
    this.phase = Math.random() * TAU; // walk cycle
    this.moving = false;
    this.hurtT = 0;                // hit-flash timer (read by the renderer)
    this.callT = 6 + Math.random() * 18;
    this.wantHop = false;
  }

  /**
   * @param dt seconds (0 freezes the creature but keeps it valid)
   * @param getBlock (wx, wy, wz) => blockId
   */
  update(dt, getBlock) {
    if (dt <= 0) return;
    const sp = this.species;
    this.hurtT = Math.max(0, this.hurtT - dt);
    this.callT -= dt;
    this.stateT -= dt;
    this.steerHome();

    const solidAt = (x, y, z) => {
      if (y < 0) return true;
      if (y >= WORLD_HEIGHT) return false;
      const id = getBlock(x, y, z);
      // water acts as a wall for creatures: they refuse to swim. The probe
      // below still turns them around *before* contact (no hop-over-water).
      return id === B.WATER || BLOCKS[id].solid;
    };

    // embedded in terrain (e.g. a block was placed on us): rise until free
    let guard = 0;
    while (this.hits(solidAt) && guard++ < 4) this.y += 1;

    // ---- state machine
    if (this.state === 'panic') {
      if (this.stateT <= 0) {
        this.state = 'idle';
        this.stateT = 1 + Math.random() * 2;
      }
    } else if (this.stateT <= 0) {
      const r = Math.random();
      if (r < 0.42) {
        this.state = 'wander';
        this.moveYaw = this.pickWanderYaw();
        this.stateT = 2 + Math.random() * 3;
      } else if (r < 0.72) {
        this.state = 'graze';
        this.stateT = 2 + Math.random() * 2.5;
      } else {
        this.state = 'idle';
        this.stateT = 1.5 + Math.random() * 2.5;
      }
    }

    const isMoving = this.state === 'wander' || this.state === 'panic';
    let speed = 0;
    if (isMoving) {
      speed = sp.speed * (this.state === 'panic' ? 1.9 : 1);
      if (this.onGround) this.probe(solidAt, getBlock);
      // turn towards the travel heading (shortest arc)
      let d = this.moveYaw - this.yaw;
      while (d > Math.PI) d -= TAU;
      while (d < -Math.PI) d += TAU;
      this.yaw += clamp(d, -6 * dt, 6 * dt);
    }

    const dirX = -Math.sin(this.yaw);
    const dirZ = -Math.cos(this.yaw);
    const mx = isMoving ? dirX * speed : 0;
    const mz = isMoving ? dirZ * speed : 0;

    // snappy arcade accel on ground, weaker drift in the air
    const control = this.onGround ? 10 : 2.5;
    this.vx += (mx - this.vx) * Math.min(1, control * dt);
    this.vz += (mz - this.vz) * Math.min(1, control * dt);

    // hop over single-block obstacles
    if (this.wantHop && this.onGround) {
      this.vy = sp.softFall ? 5.5 : 7.8;
      this.wantHop = false;
    }

    // gravity — chickens flutter their way down
    if (sp.softFall) {
      this.vy -= 10 * dt;
      if (this.vy < -2.4) this.vy = -2.4;
    } else {
      this.vy -= 24 * dt;
      if (this.vy < -40) this.vy = -40;
    }

    // stranded in water: hop back out instead of pacing forever
    if (this.onGround && getBlock(Math.floor(this.x), Math.floor(this.y + 0.4), Math.floor(this.z)) === B.WATER) {
      this.vy = 8.2;
    }

    this.move(dt, solidAt);

    const hs = Math.hypot(this.vx, this.vz);
    this.moving = this.onGround && hs > 0.2;
    this.phase += dt * (this.moving ? 3 + hs * 2.6 : 1.5);
  }

  // Heading for the next wander: a random point around us, but a creature with
  // a home keeps aiming inside its leash (villagers never leave the village).
  pickWanderYaw() {
    if (!this.home || Math.random() < 0.35) return Math.random() * TAU;
    const a = Math.random() * TAU;
    const rr = Math.sqrt(Math.random()) * this.home.r * 0.75;
    const dx = this.home.x + Math.cos(a) * rr - this.x;
    const dz = this.home.z + Math.sin(a) * rr - this.z;
    const len = Math.hypot(dx, dz);
    if (len < 1) return Math.random() * TAU;
    return this.yawTo(dx, dz);
  }

  // Hard leash: past the radius, stop dithering and walk back home.
  steerHome() {
    if (!this.home) return;
    const dx = this.home.x - this.x;
    const dz = this.home.z - this.z;
    const d = Math.hypot(dx, dz);
    if (d <= this.home.r) return;
    this.state = 'wander';
    this.stateT = Math.max(this.stateT, 1);
    this.moveYaw = this.yawTo(dx, dz);
  }

  // Yaw that points at a delta, matching the -sin/-cos convention of move().
  yawTo(dx, dz) {
    const len = Math.hypot(dx, dz) || 1;
    return Math.atan2(-dx / len, -dz / len);
  }

  // Look one step ahead; turn away from walls, water and cliffs, hop steps.
  probe(solidAt, getBlock) {
    const hw = this.species.width / 2;
    const ax = this.x - Math.sin(this.yaw) * (hw + 0.35);
    const az = this.z - Math.cos(this.yaw) * (hw + 0.35);
    const fx = Math.floor(ax);
    const fz = Math.floor(az);
    const fy = Math.floor(this.y + 0.001);

    // water ahead
    if (getBlock(fx, fy, fz) === B.WATER || getBlock(fx, fy + 1, fz) === B.WATER) {
      this.newDir();
      return;
    }

    const footSolid = solidAt(fx, fy, fz);
    const midSolid = solidAt(fx, fy + 1, fz);
    if (footSolid && !midSolid && !solidAt(fx, fy + 2, fz)) {
      this.wantHop = true; // single-block step: hop up
      return;
    }
    if (footSolid || midSolid) {
      this.newDir(); // two-tall wall or overhang: turn around
      return;
    }

    // cliff ahead (no ground within three blocks)
    if (!solidAt(fx, fy - 1, fz) && !solidAt(fx, fy - 2, fz) && !solidAt(fx, fy - 3, fz)) {
      this.newDir();
    }
  }

  newDir() {
    this.moveYaw = this.pickWanderYaw();
    this.stateT = Math.min(this.stateT, 1 + Math.random() * 2);
    if (Math.random() < 0.2) {
      this.state = 'idle';
      this.stateT = 1 + Math.random() * 2;
    }
  }

  /**
   * Take a hit from a player standing at (threatX, threatZ).
   * @returns {'hit'|'died'}
   */
  hit(threatX, threatZ) {
    this.hp -= 1;
    this.hurtT = 0.3;
    if (this.hp <= 0) return 'died';
    this.state = 'panic';
    this.stateT = 3 + Math.random() * 2;
    const dx = this.x - threatX;
    const dz = this.z - threatZ;
    const len = Math.hypot(dx, dz) || 1;
    this.moveYaw = this.yawTo(dx, dz); // flee away from the threat
    return 'hit';
  }

  hits(solidAt) {
    const sp = this.species;
    const hw = sp.width / 2;
    const x0 = Math.floor(this.x - hw);
    const x1 = Math.floor(this.x + hw);
    const z0 = Math.floor(this.z - hw);
    const z1 = Math.floor(this.z + hw);
    const y0 = Math.floor(this.y + 0.001);
    const y1 = Math.floor(this.y + sp.height - 0.001);
    for (let yy = y0; yy <= y1; yy++) {
      for (let zz = z0; zz <= z1; zz++) {
        for (let xx = x0; xx <= x1; xx++) {
          if (solidAt(xx, yy, zz)) return true;
        }
      }
    }
    return false;
  }

  // Axis-separated swept movement, same scheme as the player.
  move(dt, solidAt) {
    const sp = this.species;
    const hw = sp.width / 2;
    const h = sp.height;
    const EPS = 0.001;

    this.x += this.vx * dt;
    if (this.hits(solidAt)) {
      if (this.vx > 0) this.x = Math.floor(this.x + hw) - hw - EPS;
      else if (this.vx < 0) this.x = Math.floor(this.x - hw) + 1 + hw + EPS;
      this.vx = 0;
    }

    this.z += this.vz * dt;
    if (this.hits(solidAt)) {
      if (this.vz > 0) this.z = Math.floor(this.z + hw) - hw - EPS;
      else if (this.vz < 0) this.z = Math.floor(this.z - hw) + 1 + hw + EPS;
      this.vz = 0;
    }

    this.y += this.vy * dt;
    this.onGround = false;
    if (this.hits(solidAt)) {
      if (this.vy < 0) {
        this.y = Math.floor(this.y) + 1 + EPS;
        this.onGround = true;
      } else if (this.vy > 0) {
        this.y = Math.floor(this.y + h) - h - EPS;
      }
      this.vy = 0;
    }

    // safety net (should not happen: cliffs and water are avoided)
    if (this.y < -30) {
      this.y = WORLD_HEIGHT + 2;
      this.vy = 0;
    }
  }
}

// ---------------------------------------------------------------- manager
export const SPAWN_RADIUS_CHUNKS = 3; // spawn ring around the player
export const DESPAWN_DISTANCE = 72;   // blocks
export const MAX_CREATURES = 20;
export const CALL_DISTANCE = 26;      // closer than this: play a call

// Villagers are their own little population: they come from villages, keep
// their own cap and linger a little longer than wild animals do.
export const VILLAGE_SPAWN_CELLS = 2;   // village cells scanned around the player
export const MAX_VILLAGERS = 16;
export const VILLAGER_DESPAWN_DISTANCE = 96;
// herds further out than this are left alone: they would only be born to be
// despawned again
export const VILLAGER_HERD_DISTANCE = VILLAGER_DESPAWN_DISTANCE + 24;

export class CreatureManager {
  constructor(seed, gen) {
    this.seed = seed | 0;
    this.gen = gen;
    this.creatures = new Map(); // id -> Creature
    this.calls = [];            // creatures that voiced this frame
    this.seen = new Set();      // chunks already attempted for spawning
    this.villagesSeen = new Set(); // villages already emptied of villagers
    this.villagerCount = 0;
  }

  /**
   * @param px,playerXZ player position
   * @param getBlock world accessor
   * @param dt simulation seconds (0 = spawn/despawn only)
   * @param chunkHasData (cx, cz) => boolean; spawning waits for chunk data
   */
  update(px, pz, getBlock, dt, chunkHasData) {
    const pcx = Math.floor(px / CHUNK_X);
    const pcz = Math.floor(pz / CHUNK_Z);

    // two populations, two caps: wildlife spawns in chunks, villagers only in
    // villages, so a big herd must not crowd the animals out
    let animals = 0;
    let villagers = 0;
    for (const c of this.creatures.values()) {
      if (c.species.humanoid) villagers++;
      else animals++;
    }

    // ---- spawn
    if (animals < MAX_CREATURES) {
      for (let dx = -SPAWN_RADIUS_CHUNKS; dx <= SPAWN_RADIUS_CHUNKS; dx++) {
        for (let dz = -SPAWN_RADIUS_CHUNKS; dz <= SPAWN_RADIUS_CHUNKS; dz++) {
          const cx = pcx + dx;
          const cz = pcz + dz;
          const key = cx + ',' + cz;
          if (this.seen.has(key)) continue;
          if (chunkHasData && !chunkHasData(cx, cz)) continue; // retry next frame
          this.seen.add(key);
          for (const s of chunkCreatureSpawns(this.seed, this.gen, cx, cz)) {
            if (animals >= MAX_CREATURES) break;
            if (!this.validSpawn(s, getBlock)) continue;
            const id = key + ':' + s.slot;
            if (this.creatures.has(id)) continue;
            this.creatures.set(id, new Creature(id, s.species, s.x, s.y, s.z, s.yaw));
            animals++;
          }
        }
      }
    }

    // forget chunks outside the ring so animals can respawn after a trip away
    const limit = SPAWN_RADIUS_CHUNKS + 1;
    for (const key of Array.from(this.seen)) {
      const p = key.split(',');
      if (Math.max(Math.abs(+p[0] - pcx), Math.abs(+p[1] - pcz)) > limit) this.seen.delete(key);
    }

    // ---- villagers: one herd per village, leashed to it
    this.spawnVillagers(px, pz, getBlock, chunkHasData, villagers);

    // ---- simulate + despawn
    this.calls.length = 0;
    let alive = 0;
    for (const [id, c] of this.creatures) {
      const dist = Math.hypot(c.x - px, c.z - pz);
      if (dist > (c.species.humanoid ? VILLAGER_DESPAWN_DISTANCE : DESPAWN_DISTANCE)) {
        this.creatures.delete(id);
        continue;
      }
      if (c.species.humanoid) alive++;
      c.update(dt, getBlock);
      if (c.callT <= 0) {
        c.callT = 8 + Math.random() * 16;
        if (dist < CALL_DISTANCE) this.calls.push(c);
      }
    }
    this.villagerCount = alive;
  }

  // Villagers come from villages, not from the wild spawn slots: scan the
  // village cells around the player and empty the ones we have not met yet.
  spawnVillagers(px, pz, getBlock, chunkHasData, known) {
    let villagers = known || 0;
    if (villagers >= MAX_VILLAGERS) {
      this.villagerCount = villagers;
      return;
    }

    const cell = VILLAGE_CELL_CHUNKS * CHUNK_X;
    const vpcx = Math.floor(px / cell);
    const vpcz = Math.floor(pz / cell);
    for (let dz = -VILLAGE_SPAWN_CELLS; dz <= VILLAGE_SPAWN_CELLS; dz++) {
      for (let dx = -VILLAGE_SPAWN_CELLS; dx <= VILLAGE_SPAWN_CELLS; dx++) {
        const v = villageAtCell(this.seed, this.gen, vpcx + dx, vpcz + dz);
        if (!v || this.villagesSeen.has(v.id)) continue;
        if (Math.hypot(v.x - px, v.z - pz) > VILLAGER_HERD_DISTANCE) continue;
        const vcx = Math.floor(v.x / CHUNK_X);
        const vcz = Math.floor(v.z / CHUNK_Z);
        if (chunkHasData && !chunkHasData(vcx, vcz)) continue; // retry next frame
        this.villagesSeen.add(v.id);
        const spots = villagerSpawns(this.gen, v);
        for (let i = 0; i < spots.length; i++) {
          if (villagers >= MAX_VILLAGERS) break;
          const s = spots[i];
          if (!this.validVillagerSpawn(s, getBlock)) continue;
          const id = 'v:' + v.id + ':' + i; // stable: same herd, same ids
          if (this.creatures.has(id)) continue;
          this.creatures.set(id, new Creature(id, SPECIES.villager, s.x, s.y, s.z, s.yaw, s.home));
          villagers++;
        }
      }
    }
    this.villagerCount = villagers;

    // forget villages we drove away from so their herd comes back
    const vlimit = VILLAGE_SPAWN_CELLS + 1;
    for (const id of Array.from(this.villagesSeen)) {
      const p = id.split(',');
      if (Math.max(Math.abs(+p[0] - vpcx), Math.abs(+p[1] - vpcz)) > vlimit) this.villagesSeen.delete(id);
    }
  }

  // Villagers spawn on roads and grass alike, so the grass-only rule used for
  // animals does not apply: any solid ground with two blocks of head room.
  validVillagerSpawn(s, getBlock) {
    if (!getBlock) return true;
    const x = Math.floor(s.x);
    const z = Math.floor(s.z);
    const h = Math.floor(s.y) - 1;
    const below = getBlock(x, h, z);
    if (below === B.AIR || below === B.WATER || !BLOCKS[below].solid) return false;
    return !BLOCKS[getBlock(x, h + 1, z)].solid && !BLOCKS[getBlock(x, h + 2, z)].solid;
  }

  validSpawn(s, getBlock) {
    if (!getBlock) return true;
    const h = Math.floor(s.y) - 1;
    if (getBlock(Math.floor(s.x), h, Math.floor(s.z)) !== B.GRASS) return false;
    const above = getBlock(Math.floor(s.x), h + 1, Math.floor(s.z));
    return !BLOCKS[above].solid;
  }

  remove(id) {
    this.creatures.delete(id);
  }
}

// ------------------------------------------------------------- raycast
// Ray vs creature AABB (slab method). dir must be normalized.
export function rayAABB(o, d, x0, y0, z0, x1, y1, z1) {
  let tmin = 0;
  let tmax = Infinity;

  if (Math.abs(d.x) < 1e-8) {
    if (o.x < x0 || o.x > x1) return null;
  } else {
    let t1 = (x0 - o.x) / d.x;
    let t2 = (x1 - o.x) / d.x;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (Math.abs(d.y) < 1e-8) {
    if (o.y < y0 || o.y > y1) return null;
  } else {
    let t1 = (y0 - o.y) / d.y;
    let t2 = (y1 - o.y) / d.y;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  if (Math.abs(d.z) < 1e-8) {
    if (o.z < z0 || o.z > z1) return null;
  } else {
    let t1 = (z0 - o.z) / d.z;
    let t2 = (z1 - o.z) / d.z;
    if (t1 > t2) { const t = t1; t1 = t2; t2 = t; }
    tmin = Math.max(tmin, t1);
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }

  return tmin;
}

/**
 * Closest creature along the ray, or null.
 * @param creatures Map<id, Creature>
 * @returns {{ t: number, creature: Creature } | null}
 */
export function raycastCreature(creatures, origin, dir, maxDist) {
  let best = null;
  for (const c of creatures.values()) {
    const hw = c.species.width / 2;
    const t = rayAABB(
      origin, dir,
      c.x - hw, c.y, c.z - hw,
      c.x + hw, c.y + c.species.height, c.z + hw
    );
    if (t !== null && t <= maxDist && (!best || t < best.t)) best = { t, creature: c };
  }
  return best;
}