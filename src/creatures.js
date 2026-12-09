// Passive creatures: species table, deterministic chunk spawning, wander AI
// and simple AABB physics. Pure logic (no THREE/DOM), unit-testable.
//
// Three populations live here: the wild land herd, the villagers (leashed to
// their village) and the sea life (see sealife.js). Each has its own cap, its
// own spawn ring and its own despawn distance.

import { hash2, clamp } from './noise.js';
import { B, BLOCKS } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL, WORLD_HEIGHT, TREE_LINE } from './worldgen.js';
import { villagerSpawns, villageAtCell, VILLAGE_CELL_CHUNKS } from './village.js';
import { cityAtCell, citizenSpawns, citiesNearChunk, cityBlockedColumns, CITY_CELL_CHUNKS } from './city.js';
import { SEA_SPECIES, SEA_PALETTES, chunkSeaSpawns, Swimmer, swimmerFits } from './sealife.js';
import { BIRD_SPECIES, DRAGON, SPECIES_AIR, BIRD_PALETTES, chunkBirdFlocks, dragonAt, Flyer, flyerFits, DRAGON_CELL_CHUNKS } from './birds.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- species
// width/height are the collision AABB; models are drawn a bit taller than
// the AABB in places (horns/comb are cosmetic).
// `weight: 0` keeps the villager out of the wild herd: it only spawns from a
// village (see villagerSpawns), never from chunkCreatureSpawns.
const LAND_SPECIES = {
  sheep:   { key: 'sheep',   name: 'Sheep',   weight: 4, hp: 3, width: 0.75, height: 1.3,  speed: 1.5,  callRate: 0.85 },
  cow:     { key: 'cow',     name: 'Cow',     weight: 3, hp: 4, width: 0.9,  height: 1.45, speed: 1.35, callRate: 0.6 },
  pig:     { key: 'pig',     name: 'Pig',     weight: 3, hp: 3, width: 0.7,  height: 1.0,  speed: 1.7,  callRate: 1.15 },
  chicken: { key: 'chicken', name: 'Chicken', weight: 2, hp: 2, width: 0.45, height: 0.85, speed: 1.9,  callRate: 1.5, softFall: true },
  villager:{ key: 'villager',name: 'Villager',weight: 0, hp: 6, width: 0.6,  height: 1.8,  speed: 1.05, callRate: 0.8, humanoid: true },
  citizen: { key: 'citizen', name: 'Citizen', weight: 0, hp: 6, width: 0.6,  height: 1.8,  speed: 1.2,  callRate: 0.7, humanoid: true },
};

// One table for everyone (the manager and the models look species up by key),
// but the herd picker only ever sees LAND_SPECIES: no fish on the grass and no
// sparrows in the ocean.
export const SPECIES = { ...LAND_SPECIES, ...SEA_SPECIES, ...SPECIES_AIR };
export const LAND_SPECIES_LIST = Object.values(LAND_SPECIES);

// Flat colours used by the 3D models (mobmodels.js) and death poofs. Sea
// species may ship several morphs: an array of palettes to pick from.
const LAND_PALETTES = {
  sheep:   { body: 0xe9e7e1, head: 0xd8d0c2, leg: 0xb9b2a4, accent: 0x2e2a26 },
  cow:     { body: 0xe8e5df, patch: 0x2a241f, head: 0x2a241f, muzzle: 0xcbbfae, leg: 0x2a241f, udder: 0xe5b8b3, eye: 0xe8e2d0, horn: 0xd9d2c0 },
  pig:     { body: 0xe8a29e, head: 0xe8a29e, snout: 0xd98d89, leg: 0xdd9a96, accent: 0x2e2a26 },
  chicken: { body: 0xf0efe9, wing: 0xdcdad2, head: 0xf0efe9, beak: 0xe8a53c, comb: 0xd84b3c, leg: 0xd8a13c, accent: 0x2e2a26 },
  villager:{ body: 0x7a5a3c, robe: 0x69492f, skin: 0xd7a276, hair: 0x4a3423, leg: 0x3c3550, accent: 0x2e2a26, eye: 0xf2efe6 },
  // City folk: a handful of outfits, picked per citizen from its spawn index.
  citizen: [
    { body: 0x35405c, robe: 0x2a3348, skin: 0xe0b18a, hair: 0x2e2620, leg: 0x23283a, accent: 0x1d2230, eye: 0xf2efe6 },
    { body: 0x8c3f4a, robe: 0xf0ece2, skin: 0xc98d63, hair: 0x5a3a22, leg: 0x4a3a30, accent: 0x2e2a26, eye: 0xf2efe6 },
    { body: 0x2f6b52, robe: 0xe8e4d8, skin: 0x8d5a3b, hair: 0x1d1712, leg: 0x33403a, accent: 0x22302a, eye: 0xf2efe6 },
    { body: 0xd8d2c4, robe: 0xb8484f, skin: 0xf0c9a4, hair: 0xc9a24a, leg: 0x6a6257, accent: 0x8a3a30, eye: 0xf2efe6 },
    { body: 0x4a4a52, robe: 0x2c2c34, skin: 0x6d4630, hair: 0x171310, leg: 0x26262c, accent: 0x1a1a20, eye: 0xf2efe6 },
    { body: 0xc4762e, robe: 0xf2ede0, skin: 0xd9a97e, hair: 0x6b4a2a, leg: 0x4c4238, accent: 0x8a5a20, eye: 0xf2efe6 },
  ],
};

export const PALETTES = { ...LAND_PALETTES, ...SEA_PALETTES, ...BIRD_PALETTES };

export function paletteFor(key, variant = 0) {
  const pal = PALETTES[key];
  return Array.isArray(pal) ? pal[variant % pal.length] : pal;
}

export function hexToRgb(hex) {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

export function speciesParticleColor(speciesKey, variant = 0) {
  return hexToRgb(paletteFor(speciesKey, variant).body);
}

export function pickSpecies(r) {
  const total = LAND_SPECIES_LIST.reduce((s, d) => s + d.weight, 0);
  let t = clamp(r, 0, 0.999999) * total;
  for (const d of LAND_SPECIES_LIST) {
    t -= d.weight;
    if (t < 0) return d;
  }
  return LAND_SPECIES_LIST[LAND_SPECIES_LIST.length - 1];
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
  // Farm animals do not belong in a city: the herd wanders the fields, and a
  // cow on the asphalt would look absurd. Cities are memoised, so this is a
  // set lookup per slot rather than a scan.
  const cities = citiesNearChunk(seed, gen, cx, cz, 1);
  const onStreet = cities.length ? (x, z) => cities.some((c) => {
    const b = cityBlockedColumns(c);
    return Math.abs(x - c.x) <= c.r && Math.abs(z - c.z) <= c.r &&
      b.has(x + ',' + z);
  }) : null;
  for (let slot = 0; slot < SLOTS_PER_CHUNK; slot++) {
    const r1 = hash2(cx * 4 + slot, cz * 4 - slot * 13, seed ^ 0x51ed270b);
    if (r1 > SLOT_CHANCE) continue;
    const r2 = hash2(cx * 4 - slot * 7, cz * 4 + slot, seed ^ 0x1f8b3cd5);
    const r3 = hash2(cx + slot * 31, cz - slot * 17, seed ^ 0x7a3c9e11);
    const wx = ox + Math.floor(r2 * CHUNK_X);
    const wz = oz + Math.floor(r3 * CHUNK_Z);
    const h = gen.surfaceHeight(wx, wz);
    if (h <= SEA_LEVEL + 1 || h >= TREE_LINE) continue;   // need grassland
    if (gen.biomeAt(wx, wz) < -0.55) continue;     // same temperate rule as trees
    if (hash2(wx, wz, seed) <= 0.012) continue;    // tree column
    if (onStreet && onStreet(wx, wz)) continue;    // not on a city street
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
  constructor(id, species, x, y, z, yaw, home = null, variant = 0) {
    this.id = id;
    this.species = species;
    this.x = x;
    this.y = y; // feet
    this.z = z;
    this.yaw = yaw;
    this.home = home;
    this.variant = variant;   // palette morph (bipeds and sea life)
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
   * @param dmg damage points: a bare hand is 1, a gun wounds for more
   * @returns {'hit'|'died'}
   */
  hit(threatX, threatZ, dmg = 1) {
    this.hp -= dmg;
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

// Sea life is a third population again. Its ring is tighter than the land one
// on purpose: underwater the fog stops at ~26 blocks, so fish scattered over a
// wide ring would all stay invisible.
export const SEA_SPAWN_RADIUS_CHUNKS = 2;
export const MAX_SEA_CREATURES = 24;
export const SEA_DESPAWN_DISTANCE = 56;

// City folk live in cities and keep to their streets, exactly like villagers
// keep to their village — same rules, bigger herd.
export const CITY_SPAWN_CELLS = 2;
export const MAX_CITIZENS = 40;
export const CITIZEN_DESPAWN_DISTANCE = 120;
export const CITIZEN_HERD_DISTANCE = CITIZEN_DESPAWN_DISTANCE + 32;

// Birds are the most numerous thing in the sky, but a cap of 36 packed it in:
// halved, a flock reads as a flock instead of a swarm. The ring stays wide so
// the sky is still busy at the horizon.
export const BIRD_SPAWN_RADIUS_CHUNKS = 4;
export const MAX_BIRDS = 18;
export const BIRD_DESPAWN_DISTANCE = 104;

// Dragons are a whole territory to themselves: one may be aloft at a time,
// and it is only ever visible from very far away.
export const DRAGON_SPAWN_CELLS = 1;
export const MAX_DRAGONS = 2;
export const DRAGON_DESPAWN_DISTANCE = 460;
// A territory only attracts a dragon from here in. The gap to the despawn
// distance is hysteresis: a dragon circles its territory at up to ~66 blocks,
// so without it one that flies off would be replaced the instant it despawns
// and you would get a dragon fading in and out at the horizon.
export const DRAGON_SPAWN_RANGE = DRAGON_DESPAWN_DISTANCE - 96;

export class CreatureManager {
  constructor(seed, gen) {
    this.seed = seed | 0;
    this.gen = gen;
    this.creatures = new Map(); // id -> Creature
    this.calls = [];            // creatures that voiced this frame
    this.stranded = [];         // swimmers that dried out this frame
    this.seen = new Set();      // chunks already attempted for spawning
    this.seenSea = new Set();   // ... and chunks attempted for sea life
    this.seenBirds = new Set(); // ... and chunks attempted for bird flocks
    this.citiesSeen = new Set();
    this.citizenCount = 0;
    this.birdCount = 0;
    this.dragonCount = 0;
    this.villagesSeen = new Set(); // villages already emptied of villagers
    this.villagerCount = 0;
    this.seaCount = 0;
    // Set when a dragon has died: the sky closes for good, no territory ever
    // gets its dragon back (the end of the world is a one-time event).
    this.dragonsDone = false;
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

    // three populations, three caps: wildlife spawns in chunks, villagers only
    // in villages and sea life only under water, so none crowds the others out
    let animals = 0;
    let villagers = 0;
    let sea = 0;
    let birds = 0;
    let dragons = 0;
    let citizens = 0;
    for (const c of this.creatures.values()) {
      if (c.species.key === 'citizen') citizens++;
      else if (c.species.dragon) dragons++;
      else if (c.species.flying) birds++;
      else if (c.species.humanoid) villagers++;
      else if (c.species.aquatic) sea++;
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

    // ---- sea life: shoals and pods in the water around us
    this.spawnSeaLife(px, pz, getBlock, chunkHasData, sea);

    // ---- city folk: one herd per city, leashed to its streets
    this.spawnCitizens(px, pz, getBlock, chunkHasData, citizens);

    // ---- the sky: flocks over the land and the sea, dragons over the peaks
    this.spawnBirds(px, pz, getBlock, chunkHasData, birds);
    this.spawnDragons(px, pz, chunkHasData);

    // ---- simulate + despawn
    this.calls.length = 0;
    this.stranded.length = 0;
    let alive = 0;
    let seaAlive = 0;
    let birdAlive = 0;
    let dragonAlive = 0;
    let citizenAlive = 0;
    for (const [id, c] of this.creatures) {
      const dist = Math.hypot(c.x - px, c.z - pz);
      // a dragon that has fallen stays where it fell, even out of range:
      // its corpse is the one landmark the end of the world leaves behind
      const fallen = c.species.dragon && c.hp <= 0;
      if (!fallen && dist > despawnDistance(c)) {
        this.creatures.delete(id);
        continue;
      }
      if (c.species.key === 'citizen') citizenAlive++;
      else if (c.species.humanoid) alive++;
      c.update(dt, getBlock);
      if (c.gone) {
        if (c.species.flying) {
          // shot out of the sky: nothing to strand, it just falls out of care
          this.creatures.delete(id);
        } else {
          // out of water for too long: it has flopped about long enough
          this.creatures.delete(id);
          this.stranded.push(c);
        }
        continue;
      }
      if (c.species.aquatic) seaAlive++;
      else if (c.species.dragon && c.hp > 0) dragonAlive++;
      else if (c.species.flying) birdAlive++;
      if (c.callT <= 0) {
        c.callT = 8 + Math.random() * 16;
        // a dragon roars whether or not you are close enough to hear it well
        const reach = c.species.dragon ? CALL_DISTANCE * 8 : CALL_DISTANCE;
        if (dist < reach) this.calls.push(c);
      }
    }
    this.villagerCount = alive;
    this.seaCount = seaAlive;
    this.birdCount = birdAlive;
    this.dragonCount = dragonAlive;
    this.citizenCount = citizenAlive;
  }

  // Villagers come from villages, not from the wild spawn slots: scan the
  // village cells around the player and empty the ones we have not met yet.
  spawnVillagers(px, pz, getBlock, chunkHasData, known) {
    let villagers = known || 0;
    const cell = VILLAGE_CELL_CHUNKS * CHUNK_X;
    this.pruneSettlements(this.villagesSeen, px, pz, cell, VILLAGER_HERD_DISTANCE);
    if (villagers >= MAX_VILLAGERS) {
      this.villagerCount = villagers;
      return;
    }

    const vpcx = Math.floor(px / cell);
    const vpcz = Math.floor(pz / cell);
    for (let dz = -VILLAGE_SPAWN_CELLS; dz <= VILLAGE_SPAWN_CELLS; dz++) {
      for (let dx = -VILLAGE_SPAWN_CELLS; dx <= VILLAGE_SPAWN_CELLS; dx++) {
        const v = villageAtCell(this.seed, this.gen, vpcx + dx, vpcz + dz);
        if (!v || this.villagesSeen.has(v.id)) continue;
        if (Math.hypot(v.x - px, v.z - pz) > VILLAGER_HERD_DISTANCE) continue;
        // Wait for every chunk the village covers: an unloaded chunk reads as
        // solid stone everywhere, so a spawn test against it always fails and
        // the herd would be marked as "spawned" without a single villager.
        if (!this.areaReady(v.x, v.z, v.r + 4, chunkHasData)) continue;
        const before = villagers;
        const spots = villagerSpawns(this.gen, v);
        for (let i = 0; i < spots.length; i++) {
          if (villagers >= MAX_VILLAGERS) break;
          const s = spots[i];
          if (!this.validVillagerSpawn(s, getBlock)) continue;
          const id = 'v:' + v.id + ':' + i; // stable: same herd, same ids
          if (this.creatures.has(id)) continue;
          this.creatures.set(id, new Creature(id, SPECIES.villager, s.x, s.y, s.z, s.yaw, s.home, i % 6));
          villagers++;
        }
        // Only remember the village once it has somebody in it. Marking it
        // seen while the herd cap was full would leave it empty forever.
        if (villagers > before || villagers < MAX_VILLAGERS) this.villagesSeen.add(v.id);
      }
    }
    this.villagerCount = villagers;
  }

  /**
   * Forget every settlement we have driven far enough away that its herd has
   * despawned, so the crowd comes back when we return. Measured against the
   * herd distance, not the cell grid: a village three cells off is still 250
   * blocks away, well past where its villagers live.
   */
  pruneSettlements(seen, px, pz, cell, maxDist) {
    for (const id of Array.from(seen)) {
      const p = id.split(',');
      const sx = (+p[0] + 0.5) * cell;
      const sz = (+p[1] + 0.5) * cell;
      if (Math.hypot(sx - px, sz - pz) > maxDist) seen.delete(id);
    }
  }

  // Fish never come from the grass slots: scan the chunks around the player
  // for water and empty the ones we have not met yet. Ids are stable
  // ('f:chunk:slot:member'), so the same shoal comes back after a trip away.
  spawnSeaLife(px, pz, getBlock, chunkHasData, known) {
    let sea = known || 0;
    if (sea >= MAX_SEA_CREATURES) {
      this.seaCount = sea;
      return;
    }

    const pcx = Math.floor(px / CHUNK_X);
    const pcz = Math.floor(pz / CHUNK_Z);
    for (let dz = -SEA_SPAWN_RADIUS_CHUNKS; dz <= SEA_SPAWN_RADIUS_CHUNKS; dz++) {
      for (let dx = -SEA_SPAWN_RADIUS_CHUNKS; dx <= SEA_SPAWN_RADIUS_CHUNKS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = cx + ',' + cz;
        if (this.seenSea.has(key)) continue;
        if (chunkHasData && !chunkHasData(cx, cz)) continue; // retry next frame
        this.seenSea.add(key);
        for (const s of chunkSeaSpawns(this.seed, this.gen, cx, cz)) {
          if (sea >= MAX_SEA_CREATURES) break;
          if (!this.validSeaSpawn(s, getBlock)) continue;
          const id = 'f:' + key + ':' + s.slot + ':' + s.member;
          if (this.creatures.has(id)) continue;
          const mob = new Swimmer(id, s.species, s.x, s.y, s.z, s.yaw, { home: s.home, variant: s.variant });
          this.creatures.set(id, mob);
          sea++;
        }
      }
    }
    this.seaCount = sea;

    // forget chunks we swam away from so the shoals come back
    const limit = SEA_SPAWN_RADIUS_CHUNKS + 1;
    for (const key of Array.from(this.seenSea)) {
      const p = key.split(',');
      if (Math.max(Math.abs(+p[0] - pcx), Math.abs(+p[1] - pcz)) > limit) this.seenSea.delete(key);
    }
  }

  // City folk come from cities, like villagers come from villages.
  spawnCitizens(px, pz, getBlock, chunkHasData, known) {
    let citizens = known || 0;
    const cell = CITY_CELL_CHUNKS * CHUNK_X;
    this.pruneSettlements(this.citiesSeen, px, pz, cell, CITIZEN_HERD_DISTANCE);
    if (citizens >= MAX_CITIZENS) {
      this.citizenCount = citizens;
      return;
    }

    const ccx = Math.floor(px / cell);
    const ccz = Math.floor(pz / cell);
    for (let dz = -CITY_SPAWN_CELLS; dz <= CITY_SPAWN_CELLS; dz++) {
      for (let dx = -CITY_SPAWN_CELLS; dx <= CITY_SPAWN_CELLS; dx++) {
        const c = cityAtCell(this.seed, this.gen, ccx + dx, ccz + dz);
        if (!c || this.citiesSeen.has(c.id)) continue;
        if (Math.hypot(c.x - px, c.z - pz) > CITIZEN_HERD_DISTANCE) continue;
        if (!this.areaReady(c.x, c.z, c.r + 4, chunkHasData)) continue; // retry
        const before = citizens;
        const spots = citizenSpawns(this.gen, c);
        for (let i = 0; i < spots.length; i++) {
          if (citizens >= MAX_CITIZENS) break;
          const s = spots[i];
          if (!this.validVillagerSpawn(s, getBlock)) continue;
          const id = 'c:' + c.id + ':' + i;   // stable: same city, same crowd
          if (this.creatures.has(id)) continue;
          this.creatures.set(id, new Creature(id, SPECIES.citizen, s.x, s.y, s.z, s.yaw, s.home, i % 6));
          citizens++;
        }
        if (citizens > before || citizens < MAX_CITIZENS) this.citiesSeen.add(c.id);
      }
    }
    this.citizenCount = citizens;
  }

  // Birds come from flocks scattered over every chunk: they need sky, not
  // grass, so the land rules do not apply to them at all.
  spawnBirds(px, pz, getBlock, chunkHasData, known) {
    let birds = known || 0;
    if (birds >= MAX_BIRDS) {
      this.birdCount = birds;
      return;
    }

    const pcx = Math.floor(px / CHUNK_X);
    const pcz = Math.floor(pz / CHUNK_Z);
    for (let dz = -BIRD_SPAWN_RADIUS_CHUNKS; dz <= BIRD_SPAWN_RADIUS_CHUNKS; dz++) {
      for (let dx = -BIRD_SPAWN_RADIUS_CHUNKS; dx <= BIRD_SPAWN_RADIUS_CHUNKS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        const key = cx + ',' + cz;
        if (this.seenBirds.has(key)) continue;
        if (chunkHasData && !chunkHasData(cx, cz)) continue; // retry next frame
        this.seenBirds.add(key);
        for (const s of chunkBirdFlocks(this.seed, this.gen, cx, cz)) {
          if (birds >= MAX_BIRDS) break;
          if (!flyerFits(s.x, s.y, s.z, s.species, getBlock)) continue;
          const id = 'b:' + key + ':' + s.slot + ':' + s.member;
          if (this.creatures.has(id)) continue;
          this.creatures.set(id, new Flyer(id, s.species, s.x, s.y, s.z, {
            home: s.home,
            variant: s.variant,
            phase: s.phase,
            yaw: s.yaw,
          }));
          birds++;
        }
      }
    }
    this.birdCount = birds;

    const limit = BIRD_SPAWN_RADIUS_CHUNKS + 1;
    for (const key of Array.from(this.seenBirds)) {
      const p = key.split(',');
      if (Math.max(Math.abs(+p[0] - pcx), Math.abs(+p[1] - pcz)) > limit) this.seenBirds.delete(key);
    }
  }

  // One dragon per territory, and only when the player is close enough to
  // share the sky with it.
  spawnDragons(px, pz, chunkHasData) {
    // the sky is closed: a dragon has died and no more will ever spawn
    if (this.dragonsDone) return;
    if (chunkHasData && !chunkHasData(Math.floor(px / CHUNK_X), Math.floor(pz / CHUNK_Z))) return;
    const cell = DRAGON_CELL_CHUNKS * CHUNK_X;

    // Territories that want a dragon, nearest first. "Wants" simply means no
    // dragon is flying for it: there is no bookkeeping to keep in sync, which
    // is how the old `dragonsSeen` set went stale and left the sky empty.
    // The order matters — with only MAX_DRAGONS slots, the dragon overhead has
    // to win against one a valley away.
    const want = [];
    for (let dz = -DRAGON_SPAWN_CELLS; dz <= DRAGON_SPAWN_CELLS; dz++) {
      for (let dx = -DRAGON_SPAWN_CELLS; dx <= DRAGON_SPAWN_CELLS; dx++) {
        const d = dragonAt(this.seed, this.gen, px + dx * cell, pz + dz * cell);
        if (!d) continue;
        const dist = Math.hypot(d.x - px, d.z - pz);
        if (dist > DRAGON_SPAWN_RANGE) continue;
        if (this.creatures.has('d:' + d.id)) continue;
        want.push({ d, id: 'd:' + d.id, dist });
      }
    }
    if (!want.length) return;
    want.sort((a, b) => a.dist - b.dist);

    // Whoever is aloft, farthest first: they are the ones to send home when a
    // nearer territory needs the slot.
    const aloft = [];
    for (const c of this.creatures.values()) {
      if (!c.species.dragon) continue;
      aloft.push({ c, dist: Math.hypot(c.x - px, c.z - pz) });
    }
    aloft.sort((a, b) => b.dist - a.dist);
    let slot = MAX_DRAGONS - aloft.length;
    let placed = 0;

    for (const w of want) {
      if (slot <= 0) {
        const far = aloft[0];
        // never evict something the player is closer to than the newcomer
        if (!far || far.dist < w.dist + 48) break;
        this.creatures.delete(far.c.id);
        aloft.shift();
        slot++;
      }
      this.creatures.set(w.id, new Flyer(w.id, SPECIES.dragon, w.d.x, w.d.y, w.d.z, {
        home: { x: w.d.x, y: w.d.y, z: w.d.z, r: w.d.r },
        variant: w.d.variant,
        yaw: 0,
      }));
      placed++;
      slot--;
    }
    // `aloft` no longer holds the ones we sent home
    this.dragonCount = aloft.length + placed;
  }

  // Villagers spawn on roads and grass alike, so the grass-only rule used for
  // animals does not apply: any solid ground with two blocks of head room.
  /**
   * True when every chunk overlapping a disc of `r` blocks around (x, z) has
   * been generated. Settlements are stamped once, from their centre chunk out,
   * so their NPCs can only be placed once all of it exists.
   * @param chunkHasData (cx, cz) => boolean
   */
  areaReady(x, z, r, chunkHasData) {
    if (!chunkHasData) return true;
    const x0 = Math.floor((x - r) / CHUNK_X);
    const x1 = Math.floor((x + r) / CHUNK_X);
    const z0 = Math.floor((z - r) / CHUNK_Z);
    const z1 = Math.floor((z + r) / CHUNK_Z);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        if (!chunkHasData(cx, cz)) return false;
      }
    }
    return true;
  }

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

  // Sea life: the candidates come from the seed, but only the world knows
  // whether the column really is water (edits, beaches, cave mouths). The
  // whole body has to fit inside water, so nothing spawns in the sea floor,
  // on a beach or in the open air.
  validSeaSpawn(s, getBlock) {
    if (!getBlock) return true;
    return swimmerFits(s.x, s.y, s.z, s.species, getBlock);
  }

  remove(id) {
    this.creatures.delete(id);
  }
}

function despawnDistance(c) {
  if (c.species.key === 'citizen') return CITIZEN_DESPAWN_DISTANCE;
  if (c.species.dragon) return DRAGON_DESPAWN_DISTANCE;
  if (c.species.flying) return BIRD_DESPAWN_DISTANCE;
  if (c.species.humanoid) return VILLAGER_DESPAWN_DISTANCE;
  if (c.species.aquatic) return SEA_DESPAWN_DISTANCE;
  return DESPAWN_DISTANCE;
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
    // flyers hang around their own centre (the rig hovers), so their box is
    // centred on y; everything else stands on it
    const y0 = c.species.flying ? c.y - c.species.height / 2 : c.y;
    const t = rayAABB(
      origin, dir,
      c.x - hw, y0, c.z - hw,
      c.x + hw, y0 + c.species.height, c.z + hw
    );
    if (t !== null && t <= maxDist && (!best || t < best.t)) best = { t, creature: c };
  }
  return best;
}