// Sea life: aquatic species table, deterministic ocean spawning and the 3D
// swim AI (fish shoals, squid, octopuses, dolphin pods). Pure logic
// (no THREE/DOM), unit-testable.
//
// Like the villages, nothing about sea life is ever saved: it is regenerated
// from the seed every time and player edits always win — drain a lagoon and
// its fish flop about on the sand for a few seconds, then leave.
//
// Species live in their own table. creatures.js merges it into SPECIES and
// PALETTES for the manager and the models, but the land herd picker only ever
// sees the land table, so a fish can never wander onto the grass.

import { hash2, clamp } from './noise.js';
import { B, BLOCKS } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL } from './worldgen.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- species
// width/height are the collision AABB (the models are drawn to fill it).
// depth: preferred depth in the water column, 0 = sea floor, 1 = surface.
// minDepth: water shallower than this holds no species that needs it.
export const SEA_SPECIES = {
  fish:    { key: 'fish',    name: 'Fish',    aquatic: true, weight: 6, hp: 1, width: 0.5, height: 0.4,  speed: 1.85, callRate: 1.8, depth: 0.45, minDepth: 2, school: 3 },
  squid:   { key: 'squid',   name: 'Squid',   aquatic: true, weight: 3, hp: 2, width: 0.7, height: 0.9,  speed: 1.25, callRate: 1.1, depth: 0.6,  minDepth: 3, school: 2, jets: true },
  octopus: { key: 'octopus', name: 'Octopus', aquatic: true, weight: 2, hp: 3, width: 0.8, height: 0.6,  speed: 0.95, callRate: 0.8, depth: 0.14, minDepth: 3, benthic: true },
  dolphin: { key: 'dolphin', name: 'Dolphin', aquatic: true, weight: 1, hp: 5, width: 0.9, height: 0.8,  speed: 2.7,  callRate: 0.7, depth: 0.82, minDepth: 3, pod: 2, breaches: true },
};

const SEA_LIST = Object.values(SEA_SPECIES);

// Colour morphs per species: a shoal of one colour reads as a paint pot.
// An array means "pick one variant"; a plain object is the only palette.
export const SEA_PALETTES = {
  fish: [
    { body: 0xe07a3c, fin: 0xf2c14e, belly: 0xf6e7cf, eye: 0x241f1c }, // coral
    { body: 0x4f8fd0, fin: 0x9ad4f0, belly: 0xdfeaf5, eye: 0x1b2028 }, // reef blue
    { body: 0x8fbf4a, fin: 0xd7e86a, belly: 0xeef3d2, eye: 0x22271a }, // olive
    { body: 0xd9d3c7, fin: 0xb0a798, belly: 0xf3efe6, eye: 0x2b2723 }, // silver
    { body: 0xc45c8a, fin: 0xf0a0bf, belly: 0xf7e2ea, eye: 0x2a1c22 }, // rosy
  ],
  squid: { body: 0xd98a7a, fin: 0xeab5a4, mantle: 0xc2705f, eye: 0xf2efe6, accent: 0x8d4a3c },
  octopus: [
    { body: 0xb5544a, fin: 0xd98a7a, mantle: 0x9c4438, eye: 0xf4ead6, accent: 0x6d2f27 }, // rust
    { body: 0x7a5f9e, fin: 0xa98fc7, mantle: 0x644a86, eye: 0xf4ead6, accent: 0x42305c }, // violet
    { body: 0x4f8a76, fin: 0x7fb59f, mantle: 0x3d6f5e, eye: 0xf4ead6, accent: 0x2a4c40 }, // kelp
  ],
  dolphin: { body: 0x7f8c9c, fin: 0x66717f, belly: 0xe2e7ec, eye: 0x1e2228, accent: 0x59636f },
};

/**
 * Weighted species pick for a column of the given water depth, or null when
 * the water is too shallow for anything (a 1-block puddle stays empty).
 */
export function pickSeaSpecies(depth, r) {
  let total = 0;
  let fallback = null;
  for (const sp of SEA_LIST) {
    if (sp.minDepth > depth) continue;
    total += sp.weight;
    fallback = sp;
  }
  if (total <= 0) return null;
  let t = clamp(r, 0, 0.999999) * total;
  for (const sp of SEA_LIST) {
    if (sp.minDepth > depth) continue;
    t -= sp.weight;
    if (t < 0) return sp;
  }
  return fallback;
}

// ------------------------------------------------------------- spawning
const SEA_SLOTS_PER_CHUNK = 6;
const SEA_SLOT_CHANCE = 0.6;
const SCHOOL_SPREAD = 1.8;   // how far a shoal/pod member drifts from its centre

/**
 * Deterministic sea-life candidates for one chunk: a slot either tries or it
 * does not, and the column it lands on decides the species (nothing survives
 * in a puddle). Fish shoal and dolphins pod, so one slot can hand back a
 * whole group sharing a leash.
 * @param gen terrain generator (surfaceHeight only)
 * @returns Array<{ slot, member, x, y, z, yaw, species, variant, home }>
 */
export function chunkSeaSpawns(seed, gen, cx, cz) {
  const out = [];
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  for (let slot = 0; slot < SEA_SLOTS_PER_CHUNK; slot++) {
    const r1 = hash2(cx * 5 + slot, cz * 5 - slot * 11, seed ^ 0x2c9e1f77);
    if (r1 > SEA_SLOT_CHANCE) continue;
    const r2 = hash2(cx * 5 - slot * 3, cz * 5 + slot * 7, seed ^ 0x41a7c2d9);
    const r3 = hash2(cx + slot * 29, cz - slot * 19, seed ^ 0x9b3f5e71);
    const wx = ox + Math.floor(r2 * CHUNK_X);
    const wz = oz + Math.floor(r3 * CHUNK_Z);

    const h = gen.surfaceHeight(wx, wz);
    const depth = SEA_LEVEL - h;              // water fills h+1 .. SEA_LEVEL
    const species = pickSeaSpecies(depth, hash2(wx + 3, wz - 7, seed ^ 0x5bd1a0f3));
    if (!species) continue;

    const members = species.school || species.pod || 1;
    const yaw0 = hash2(wx - 13, wz + 2, seed ^ 0x0dde55) * TAU;
    const home = members > 1 ? { x: wx + 0.5, y: 0, z: wz + 0.5, r: 4 + members } : null;
    const baseY = seaDepthY(species, h + 1, SEA_LEVEL + 1, hash2(wx + 11, wz + 17, seed ^ 0x6c2b9d13));
    if (home) home.y = baseY;

    for (let m = 0; m < members; m++) {
      const a = yaw0 + (m / members) * TAU;
      const spread = m === 0 ? 0 : 0.7 + hash2(wx + m * 31, wz - m * 7, seed ^ 0x11b3c7) * SCHOOL_SPREAD;
      const r4 = hash2(wx + m, wz + m * 5, seed ^ 0x77aa13);
      // A shoal only forms where the whole group is under water, deep enough
      // for the species: walk the members inwards until one lands on a sea
      // column (same terrain rule worldgen fills water with), otherwise swim
      // right next to the leader.
      const sea = (h) => h < SEA_LEVEL && SEA_LEVEL - h >= species.minDepth;
      let mx = wx + 0.5 + Math.cos(a) * spread;
      let mz = wz + 0.5 + Math.sin(a) * spread;
      let mh = gen.surfaceHeight(Math.floor(mx), Math.floor(mz));
      for (let t = 0; t < 4 && !sea(mh); t++) {
        const k = 1 - (t + 1) * 0.25;
        mx = wx + 0.5 + Math.cos(a) * spread * k;
        mz = wz + 0.5 + Math.sin(a) * spread * k;
        mh = gen.surfaceHeight(Math.floor(mx), Math.floor(mz));
      }
      const low = mh + 1;
      const top = SEA_LEVEL + 1;
      out.push({
        slot,
        member: m,
        x: mx,
        y: clamp(baseY + (mh === h ? (r4 - 0.5) * 0.6 : 0), low, top - species.height),
        z: mz,
        yaw: yaw0 + (r4 - 0.5) * 1.2,
        species,
        variant: variantFor(species.key, r4),
        home,
      });
    }
  }
  return out;
}

// Feet position that puts the body at the species' preferred depth (plus a
// little individual variation, so a shoal never lines up in one plane).
function seaDepthY(species, low, top, r) {
  const span = Math.max(0, top - low - species.height);
  const t = clamp(species.depth + (r - 0.5) * 0.25, 0, 1);
  return clamp(low + t * span, low, low + span);
}

function variantFor(key, r) {
  const pal = SEA_PALETTES[key];
  return Array.isArray(pal) ? Math.floor(clamp(r, 0, 0.999999) * pal.length) : 0;
}

/**
 * Would an AABB of this species fit at (x, y, z)? Every cell the body covers
 * has to be water (plants are decoration and pass through): this is what
 * keeps spawns out of the sea floor, the beach and the open air.
 * @param getBlock (wx, wy, wz) => blockId
 */
export function swimmerFits(x, y, z, species, getBlock) {
  return !bodyBlocked(x, y, z, species, (bx, by, bz) => !swimmable(getBlock(bx, by, bz)));
}

// Does the species' AABB at (x, y, z) overlap a cell `blocked` rejects?
function bodyBlocked(x, y, z, species, blocked) {
  const hw = species.width / 2;
  const x0 = Math.floor(x - hw);
  const x1 = Math.floor(x + hw);
  const z0 = Math.floor(z - hw);
  const z1 = Math.floor(z + hw);
  const y0 = Math.floor(y + 0.001);
  const y1 = Math.floor(y + species.height - 0.001);
  for (let yy = y0; yy <= y1; yy++) {
    for (let zz = z0; zz <= z1; zz++) {
      for (let xx = x0; xx <= x1; xx++) {
        if (blocked(xx, yy, zz)) return true;
      }
    }
  }
  return false;
}

// Water, or a plant standing in it: the only cells a fish may occupy.
function swimmable(id) {
  return id === B.WATER || (!!BLOCKS[id] && BLOCKS[id].plant);
}

/**
 * Nearest column holding at least `minDepth` blocks of water — i.e. somewhere
 * sea life actually spawns. Pure logic, used by the debug hook and the tests.
 * @returns {{ x: number, z: number, floorY: number, depth: number } | null}
 */
export function nearestSea(gen, px, pz, minDepth = 3, maxDist = 640) {
  for (let r = 4; r <= maxDist; r += 4) {
    const steps = Math.max(12, Math.round(r)); // a ring roughly one block apart
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * TAU;
      const x = Math.round(px + Math.cos(a) * r);
      const z = Math.round(pz + Math.sin(a) * r);
      const h = gen.surfaceHeight(x, z);
      const depth = SEA_LEVEL - h;
      if (depth >= minDepth) return { x, z, floorY: h, depth };
    }
  }
  return null;
}

// ---------------------------------------------------------------- swimmer
const DRY_LIMIT = 6;      // seconds a stranded swimmer flops before it leaves
const BREACH_LIFT = 6.4;  // how hard a dolphin throws itself out of the water
const BREACH_GRAVITY = 10;
const MAX_SCAN = 10;      // how far up/down the water column is probed
const UNSTICK = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 2, 0], [0, 0, 0]];

/**
 * A fish/squid/octopus/dolphin: neutral buoyancy, no gravity, and a body that
 * refuses to occupy anything but water. Same AABB sweep as the land animals,
 * but in three dimensions and with a heading pitch on top of the yaw.
 */
export class Swimmer {
  /**
   * @param opts { home, variant } — `home` is a { x, y, z, r } leash that
   *        keeps a shoal or a pod together, `variant` picks a colour morph.
   * @param getBlock (wx, wy, wz) => blockId
   */
  constructor(id, species, x, y, z, yaw, opts = {}) {
    this.id = id;
    this.species = species;
    this.x = x;
    this.y = y; // bottom of the AABB
    this.z = z;
    this.yaw = yaw;
    this.pitch = 0;            // heading, + = climbing
    this.variant = opts.variant | 0;
    this.home = opts.home || null;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.hp = species.hp;
    this.state = 'cruise';     // cruise | hover | rest | panic | breach
    this.stateT = 1 + Math.random() * 3;
    this.moveYaw = yaw;
    this.movePitch = 0;
    this.phase = Math.random() * TAU; // swim cycle
    this.moving = false;
    this.hurtT = 0;            // hit-flash timer (read by the renderer)
    this.callT = 10 + Math.random() * 22;
    this.gone = false;         // stranded for too long: the manager drops it
    this.dryT = 0;             // seconds spent out of water
    this.breaching = false;    // airborne over the surface (dolphins only)
    this.breachT = 0;
    this.breachY = y;          // waterline a leap started from
    this.onGround = false;
    this.wantVX = 0;
    this.wantVY = 0;
    this.wantVZ = 0;
    // cached water column: only feeds the depth-keeping steer, so refreshing
    // it a few times a second is plenty (and cheap)
    this.floorY = Math.floor(y);
    this.ceilY = Math.floor(y);
    this.bandT = 0;
  }

  /**
   * @param dt seconds (0 freezes the swimmer but keeps it valid)
   * @param getBlock (wx, wy, wz) => blockId
   */
  update(dt, getBlock) {
    if (dt <= 0) return;
    const sp = this.species;
    this.hurtT = Math.max(0, this.hurtT - dt);
    this.callT -= dt;
    this.stateT -= dt;

    this.bandT -= dt;
    if (this.bandT <= 0) {
      this.refreshBand(getBlock);
      this.bandT = 0.4;
    }

    // ---- out of water? (the sea was drained, or a block was placed on us)
    const midY = Math.floor(this.y + sp.height * 0.5);
    const dry = getBlock(Math.floor(this.x), midY, Math.floor(this.z)) !== B.WATER;
    if (dry && !this.breaching) {
      this.dryT += dt;
      if (this.dryT > DRY_LIMIT) {
        this.gone = true;
        return;
      }
      this.flop(dt, getBlock);
      return;
    }
    this.dryT = Math.max(0, this.dryT - dt * 2);

    // A leap is committed: no state changes, no leash and no depth keeping
    // until it is back in the water.
    const leaping = this.state === 'breach';
    if (!leaping) {
      this.steerHome();
      this.think(dt);
    }

    // ---- heading: ease towards where the AI wants to go (shortest arc)
    let d = this.moveYaw - this.yaw;
    while (d > Math.PI) d -= TAU;
    while (d < -Math.PI) d += TAU;
    this.yaw += clamp(d, -5 * dt, 5 * dt);

    // ---- depth keeping: aim at the species' band in the water column
    const aim = clamp(Math.atan2(this.aimFeetY() - this.y, 3), -0.75, 0.75);
    this.movePitch += (aim - this.movePitch) * Math.min(1, 1.6 * dt);
    this.pitch += (this.movePitch - this.pitch) * Math.min(1, 4 * dt);

    if (leaping) {
      // ballistic, and nearly vertical: a leap throws the dolphin up, not
      // sideways, so it always drops back into the water it left
      this.vy -= BREACH_GRAVITY * dt;
      const damp = 1 - Math.min(1, 4 * dt);
      this.vx *= damp;
      this.vz *= damp;
      this.move(dt, getBlock, 'leap');
      this.breachT -= dt;
      // the leap only ends back at the waterline it left from, so a dolphin is
      // never left flopping in mid air over the sea
      if (this.breachT <= -3 || (this.vy < 0 && this.y <= this.breachY)) {
        this.breaching = false;
        this.state = 'cruise';
        this.stateT = 1 + Math.random() * 2;
      }
      this.moving = true;
      this.phase += dt * 7;
      return;
    }

    const cruising = this.state === 'cruise' || this.state === 'panic';
    if (cruising && this.onGround) this.probe(getBlock);

    let speed = 0;
    if (this.state === 'cruise') speed = sp.speed;
    else if (this.state === 'panic') speed = sp.jets ? 3.4 : sp.speed * 1.9;
    else if (this.state === 'hover') speed = sp.speed * 0.3;
    // 'rest' (benthic) drifts nowhere: the octopus sits on the sea floor

    const cp = Math.cos(this.pitch);
    this.wantVX = -Math.sin(this.yaw) * cp * speed;
    this.wantVZ = -Math.cos(this.yaw) * cp * speed;
    this.wantVY = Math.sin(this.pitch) * speed * 0.9;

    // ---- integrate (water is draggy: responsive, but never snappy)
    const control = 3.4;
    this.vx += (this.wantVX - this.vx) * Math.min(1, control * dt);
    this.vy += (this.wantVY - this.vy) * Math.min(1, control * dt);
    this.vz += (this.wantVZ - this.vz) * Math.min(1, control * dt);
    this.move(dt, getBlock, false);

    const hs = Math.hypot(this.vx, this.vz) + Math.abs(this.vy);
    this.moving = hs > 0.15;
    this.phase += dt * (this.moving ? 2.2 + hs * 2.4 : 1.1);
  }

  // Stranded on the deck: flip about until the manager gives up on us.
  flop(dt, getBlock) {
    this.moving = false;
    this.wantVX = this.wantVY = this.wantVZ = 0;
    this.phase += dt * 14;
    this.vy -= 20 * dt;
    if (this.onGround && Math.random() < dt * 4) this.vy = 2.4;
    this.move(dt, getBlock, 'land'); // on sand a fish only meets solids
  }

  // ---- state machine
  think(dt) {
    const sp = this.species;
    if (this.state === 'panic') {
      if (this.stateT <= 0) {
        this.state = 'cruise';
        this.stateT = 1 + Math.random() * 2;
      }
      return;
    }
    if (this.stateT > 0) return;

    if (sp.breaches && this.canBreach()) return this.startBreach();

    const r = Math.random();
    this.moveYaw = this.pickWanderYaw();
    this.movePitch = (Math.random() - 0.5) * 0.5;
    if (sp.benthic) {
      // an octopus spends most of its time parked on the sea floor
      this.state = r < 0.34 ? 'cruise' : r < 0.6 ? 'hover' : 'rest';
      this.stateT = this.state === 'rest' ? 2.5 + Math.random() * 5
        : this.state === 'hover' ? 1.5 + Math.random() * 2.5 : 2 + Math.random() * 3;
    } else {
      this.state = r < 0.62 ? 'cruise' : 'hover';
      this.stateT = this.state === 'hover' ? 1.5 + Math.random() * 2.5 : 2 + Math.random() * 3;
    }
  }

  // A dolphin only leaps from just under the surface, where there is water to
  // leap back into.
  canBreach() {
    const sp = this.species;
    if (this.breaching || this.dryT > 0) return false;
    if (this.ceilY - this.floorY + 1 < sp.minDepth) return false;
    if (this.y + sp.height < this.ceilY - 0.6) return false; // not at the top
    return Math.random() < 0.3;
  }

  startBreach() {
    this.state = 'breach';
    this.breaching = true;
    this.breachT = 1.6;
    this.breachY = this.y;
    this.vy = BREACH_LIFT;
    this.stateT = 2;
  }

  // Water column around us: the lowest and the highest water cell. Cheap and
  // only used to aim for a depth, so a stale answer is harmless.
  refreshBand(getBlock) {
    const x = Math.floor(this.x);
    const z = Math.floor(this.z);
    let low = Math.floor(this.y);
    let high = low;
    let guard = 0;
    while (low > 1 && getBlock(x, low - 1, z) === B.WATER && guard++ < MAX_SCAN) low--;
    guard = 0;
    while (high < SEA_LEVEL && getBlock(x, high + 1, z) === B.WATER && guard++ < MAX_SCAN) high++;
    this.floorY = low;
    this.ceilY = high;
  }

  // Feet position that sits the body at the species' preferred depth.
  aimFeetY() {
    const sp = this.species;
    const low = this.floorY;
    const span = Math.max(0, this.ceilY + 1 - low - sp.height);
    const bob = Math.sin(this.phase * 0.4) * 0.08;
    return clamp(low + clamp(sp.depth, 0, 1) * span + bob, low, low + span);
  }

  // Heading for the next leg: a random point around us, but a shoal member
  // keeps aiming inside the school (a dolphin never swims off its pod).
  pickWanderYaw() {
    const h = this.home;
    if (!h || Math.random() < 0.3) return Math.random() * TAU;
    const a = Math.random() * TAU;
    const rr = Math.sqrt(Math.random()) * h.r * 0.7;
    const dx = h.x + Math.cos(a) * rr - this.x;
    const dz = h.z + Math.sin(a) * rr - this.z;
    if (Math.hypot(dx, dz) < 0.5) return Math.random() * TAU;
    return this.yawTo(dx, dz);
  }

  // Hard leash: past the radius, stop dithering and swim back to the school.
  steerHome() {
    const h = this.home;
    if (!h) return;
    const dx = h.x - this.x;
    const dy = h.y - this.y;
    const dz = h.z - this.z;
    if (Math.hypot(dx, dy, dz) <= h.r) return;
    this.state = 'cruise';
    this.stateT = Math.max(this.stateT, 1);
    this.moveYaw = this.yawTo(dx, dz);
  }

  // Yaw that points at a delta, matching the -sin/-cos convention of the move.
  yawTo(dx, dz) {
    const len = Math.hypot(dx, dz) || 1;
    return Math.atan2(-dx / len, -dz / len);
  }

  // Look one step ahead; turn away from walls, the sea floor and the surface.
  probe(getBlock) {
    const sp = this.species;
    const reach = sp.width / 2 + 0.3;
    const hx = Math.floor(this.x - Math.sin(this.yaw) * reach);
    const hz = Math.floor(this.z - Math.cos(this.yaw) * reach);
    const hy = Math.floor(this.y + sp.height * 0.5 + Math.sin(this.pitch) * 0.35);
    if (!this.blocked(hx, hy, hz, getBlock, false)) return;
    this.newDir();
    if (hy <= this.floorY) this.movePitch = 0.7;          // dragging along the bottom
    else if (hy >= this.ceilY) this.movePitch = -0.7;     // pressed against the surface
    else this.movePitch = (Math.random() - 0.5) * 0.6;
  }

  newDir() {
    this.moveYaw = this.pickWanderYaw();
    this.stateT = Math.min(this.stateT, 0.8 + Math.random() * 1.6);
    if (this.species.benthic && Math.random() < 0.5) {
      this.state = 'rest';
      this.stateT = 1 + Math.random() * 3;
    }
  }

  /**
   * Take a hit from a player at (threatX, threatZ, threatY).
   * @param dmg damage points (a blast wounds for far more than a hand)
   * @returns {'hit'|'died'}
   */
  hit(threatX, threatZ, threatY, dmg = 1) {
    this.hp -= dmg;
    this.hurtT = 0.35;
    if (this.hp <= 0) return 'died';
    this.state = 'panic';
    this.stateT = 3 + Math.random() * 2;
    const dx = this.x - threatX;
    const dy = this.y - (threatY === undefined ? this.y : threatY);
    const dz = this.z - threatZ;
    const flat = Math.hypot(dx, dz) || 1;
    this.moveYaw = this.yawTo(dx, dz);                     // flee away from it
    this.movePitch = clamp(Math.atan2(dy, flat), -0.7, 0.7);
    return 'hit';
  }

  inWater(getBlock) {
    return getBlock(
      Math.floor(this.x),
      Math.floor(this.y + this.species.height * 0.5),
      Math.floor(this.z)
    ) === B.WATER;
  }

  /**
   * Would a cell stop us? Anything that is not water does, air included — a
   * fish cannot leave the sea — unless it is mid-breach or on dry land.
   */
  blocked(x, y, z, getBlock, air = 'water') {
    const id = getBlock(Math.floor(x), Math.floor(y), Math.floor(z));
    if (swimmable(id)) return false;
    if (air === 'land') return !!BLOCKS[id] && BLOCKS[id].solid;
    // a leap only carries it into the air *above* the surface: never sideways
    // through the wall of the cove it is in
    if (air === 'leap' && Math.floor(y) > this.ceilY) return !!BLOCKS[id] && BLOCKS[id].solid;
    return true;
  }

  hitsAt(x, y, z, getBlock, air = 'water') {
    return bodyBlocked(x, y, z, this.species,
      (bx, by, bz) => this.blocked(bx, by, bz, getBlock, air));
  }

  hits(getBlock, air = 'water') {
    return this.hitsAt(this.x, this.y, this.z, getBlock, air);
  }

  // Embedded (the player walled us in): step towards clear water, one block at
  // a time, rather than freezing inside the block forever.
  unstick(getBlock) {
    for (const [dx, dy, dz] of UNSTICK) {
      const nx = this.x + dx;
      const ny = this.y + dy;
      const nz = this.z + dz;
      if (!this.hitsAt(nx, ny, nz, getBlock)) {
        this.x = nx;
        this.y = ny;
        this.z = nz;
        this.vy = 0;
        return true;
      }
    }
    return false;
  }

  /**
   * Axis-separated swept movement, same scheme as the player and the animals.
   * @param air which air a body may occupy: 'water' (never), 'leap' (only
   *        above the surface) or 'land' (a stranded swimmer flopping about).
   */
  move(dt, getBlock, air = 'water') {
    const sp = this.species;
    const hw = sp.width / 2;
    const h = sp.height;
    const EPS = 0.001;

    let guard = 0;
    while (this.hits(getBlock, air) && guard++ < 4) {
      if (!this.unstick(getBlock)) break;
    }

    this.x += this.vx * dt;
    if (this.hits(getBlock, air)) {
      if (this.vx > 0) this.x = Math.floor(this.x + hw) - hw - EPS;
      else if (this.vx < 0) this.x = Math.floor(this.x - hw) + 1 + hw + EPS;
      this.vx = 0;
    }

    this.z += this.vz * dt;
    if (this.hits(getBlock, air)) {
      if (this.vz > 0) this.z = Math.floor(this.z + hw) - hw - EPS;
      else if (this.vz < 0) this.z = Math.floor(this.z - hw) + 1 + hw + EPS;
      this.vz = 0;
    }

    this.y += this.vy * dt;
    this.onGround = false;
    if (this.hits(getBlock, air)) {
      if (this.vy < 0) {
        this.y = Math.floor(this.y) + 1 + EPS;
        this.onGround = true;
      } else if (this.vy > 0) {
        this.y = Math.floor(this.y + h) - h - EPS;
      }
      this.vy = 0;
    }

    // safety net (should not happen: solids and air both stop a swimmer)
    if (this.y < -30) {
      this.y = SEA_LEVEL - 2;
      this.vy = 0;
    }
  }
}