// Everything with wings: bird flocks (common) and dragons (very rare). Pure
// logic (no THREE/DOM), unit-testable.
//
// Birds and dragons do not walk and they do not float — they *fly*, so they
// get their own kinematic flight model instead of the Creature's AABB physics:
// a flock orbits a centre at a set altitude, banks into the turn, bobs on the
// air, and only ever touches the ground when it decides to dive. Nothing can
// get stuck in a mountain, because nothing collides in the first place.
//
// Like the sea life and the villages, none of this is saved: the sky is
// refilled from the seed every time.

import { hash2, clamp } from './noise.js';
import { B } from './blocks.js';
import { CHUNK_X, CHUNK_Z, SEA_LEVEL } from './worldgen.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- species
// alt/altSpread: how far above the ground a flock orbits. radius: how wide
// the orbit is. speed: blocks per second along it.
export const BIRD_SPECIES = {
  sparrow: { key: 'sparrow', name: 'Sparrow', aquatic: false, flying: true, weight: 5, hp: 1, width: 0.5, height: 0.4, speed: 7.5, callRate: 1.6, alt: 16, altSpread: 8, radius: 9, flock: 5, flap: 15 },
  gull:    { key: 'gull',    name: 'Seagull',  aquatic: false, flying: true, weight: 3, hp: 1, width: 0.7, height: 0.5, speed: 9.0, callRate: 1.1, alt: 20, altSpread: 10, radius: 13, flock: 4, flap: 9, coastal: true },
  raven:   { key: 'raven',   name: 'Raven',    aquatic: false, flying: true, weight: 2, hp: 2, width: 0.8, height: 0.5, speed: 10.5, callRate: 0.8, alt: 26, altSpread: 12, radius: 11, flock: 3, flap: 11 },
};

// A dragon is twice the size of a sparrow's world: the rig is scaled up in
// `mobmodels.js` and the hit box here matches it, so a shot lands where the
// wings are. `wander`/`wanderRate`/`jink` are what make its flight read as a
// wild animal instead of a weather vane (see `Flyer#update`).
export const DRAGON = {
  key: 'dragon', name: 'Dragon', aquatic: false, flying: true, dragon: true,
  weight: 0, hp: 24, width: 25.6, height: 14.4, speed: 15, callRate: 0.35,
  alt: 96, altSpread: 16, radius: 52, flock: 1, flap: 3.2,
  wander: 10,        // blocks it weaves off its circle
  wanderRate: 0.4,   // how fast that weave evolves
  jink: [1.1, 4.0],  // seconds between jinks: a hard change of plan
  breath: 16,        // how far in front of the snout the fire comes out
};

export const SPECIES_AIR = { ...BIRD_SPECIES, [DRAGON.key]: DRAGON };
const BIRD_LIST = Object.values(BIRD_SPECIES);
const BIRD_TOTAL = BIRD_LIST.reduce((s, d) => s + d.weight, 0);

// Flat colours for the models and death poofs (an array = pick a morph).
export const BIRD_PALETTES = {
  sparrow: [
    { body: 0x8a6a4a, wing: 0x6d5236, head: 0x5c4630, beak: 0xe0b04a, eye: 0x1a1712, accent: 0xd8cbb4 },
    { body: 0x9a7a52, wing: 0x7c5c38, head: 0x6a5238, beak: 0xe8bb52, eye: 0x1a1712, accent: 0xe6dcc6 },
  ],
  gull: [
    { body: 0xf2f2ee, wing: 0xd8dce0, head: 0xfafaf6, beak: 0xe8a53c, eye: 0x1a1712, accent: 0x3a3a3a },
  ],
  raven: [
    { body: 0x24242c, wing: 0x16161c, head: 0x1c1c24, beak: 0x2e2e38, eye: 0x0d0d10, accent: 0x3a3a46 },
  ],
  // wing membranes stay lighter than the body: at a distance the whole animal
  // reads as one silhouette otherwise
  dragon: [
    { body: 0x7d382f, wing: 0x63291f, belly: 0xd3a06a, horn: 0xe6dcc6, eye: 0xffc23a, accent: 0x9c463a },
    { body: 0x3a5a40, wing: 0x2b4530, belly: 0xb6c266, horn: 0xdcd6bc, eye: 0x9be86a, accent: 0x476b4c },
    { body: 0x35406a, wing: 0x27304e, belly: 0x9db4e0, horn: 0xdadfe8, eye: 0x6ad8ff, accent: 0x44578a },
  ],
};

export function pickBird(r) {
  let t = clamp(r, 0, 0.999999) * BIRD_TOTAL;
  for (const d of BIRD_LIST) {
    t -= d.weight;
    if (t < 0) return d;
  }
  return BIRD_LIST[0];
}

// --------------------------------------------------------------- spawning
const FLOCK_SLOTS = 2;         // flocks per chunk
const FLOCK_CHANCE = 0.4;      // ... that try. The sky used to be packed; half
                               // this is the difference between a busy sky and
                               // a crowded one (see MAX_BIRDS).
const FLOCK_SPREAD = 2.6;      // how far a bird drifts from the flock centre

/**
 * Deterministic bird flocks for one chunk. Birds go wherever there is ground
 * to hunt: over the fields, the hills and the sea. Gulls only ever spawn over
 * water, which is why the species is picked from the column.
 */
export function chunkBirdFlocks(seed, gen, cx, cz) {
  const out = [];
  const ox = cx * CHUNK_X;
  const oz = cz * CHUNK_Z;
  for (let slot = 0; slot < FLOCK_SLOTS; slot++) {
    const r1 = hash2(cx * 5 + slot * 3, cz * 5 - slot * 11, seed ^ 0x5aa1b2c3);
    if (r1 > FLOCK_CHANCE) continue;
    const r2 = hash2(cx - slot * 7, cz + slot * 13, seed ^ 0x6bb2c3d4);
    const r3 = hash2(cx + slot * 17, cz - slot * 19, seed ^ 0x7cc3d4e5);
    const fx = ox + Math.floor(r2 * CHUNK_X);
    const fz = oz + Math.floor(r3 * CHUNK_Z);
    const ground = gen.surfaceHeight(fx, fz);
    const overWater = ground < SEA_LEVEL;
    const species = overWater
      ? BIRD_SPECIES.gull
      : pickBird(hash2(fx + 3, fz - 5, seed ^ 0x8dd4e5f6));

    const home = {
      x: fx + 0.5,
      z: fz + 0.5,
      y: Math.max(ground, SEA_LEVEL) + 6 + species.alt + (hash2(fx, fz, seed ^ 0x9ee5f607) - 0.5) * species.altSpread,
      r: species.radius * (0.7 + hash2(fx + 1, fz + 1, seed ^ 0xaf060718) * 0.8),
    };
    const n = Math.max(1, Math.round(species.flock * (0.6 + hash2(fx - 2, fz + 4, seed ^ 0xc0171829) * 0.8)));
    for (let member = 0; member < n; member++) {
      const a = hash2(member, slot, seed ^ 0xd128293a) * TAU;
      const rr = hash2(member + 9, slot - 3, seed ^ 0xe2393a4b) * FLOCK_SPREAD * n;
      out.push({
        slot,
        member,
        species,
        x: home.x + Math.cos(a) * rr,
        y: home.y + (hash2(member, member + 4, seed ^ 0xf34a4b5c) - 0.5) * 3,
        z: home.z + Math.sin(a) * rr,
        yaw: a + Math.PI / 2,
        home,
        variant: Math.floor(hash2(member, slot + 5, seed ^ 0x045b5c6d) * 4),
        phase: hash2(member + 2, slot, seed ^ 0x156c6d7e) * TAU,
      });
    }
  }
  return out;
}

// Dragon lairs are on their own grid: one per cell, and the cell is big.
export const DRAGON_CELL_CHUNKS = 26;   // 416 blocks between dragon territories
export const DRAGON_CHANCE = 0.3;
const dragonCache = new Map();

export function dragonAtCell(seed, gen, dcx, dcz) {
  const key = (seed | 0) + ':' + dcx + ',' + dcz;
  const hit = dragonCache.get(key);
  if (hit !== undefined) return hit;
  const d = buildDragon(seed | 0, gen, dcx, dcz);
  if (dragonCache.size > 256) dragonCache.clear();
  dragonCache.set(key, d);
  return d;
}

/** The dragon of the cell containing (x, z), or null. */
export function dragonAt(seed, gen, x, z) {
  const cell = DRAGON_CELL_CHUNKS * CHUNK_X;
  return dragonAtCell(seed, gen, Math.floor(x / cell), Math.floor(z / cell));
}

/** Nearest dragon territory to (x, z), or null. */
export function nearestDragon(seed, gen, x, z, maxDist = 4096) {
  const cell = DRAGON_CELL_CHUNKS * CHUNK_X;
  const dcx = Math.floor(x / cell);
  const dcz = Math.floor(z / cell);
  const span = Math.max(1, Math.ceil(maxDist / cell));
  let best = null;
  let bestD = Infinity;
  for (let ring = 0; ring <= span; ring++) {
    for (let dz = -ring; dz <= ring; dz++) {
      for (let dx = -ring; dx <= ring; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
        const d = dragonAtCell(seed, gen, dcx + dx, dcz + dz);
        if (!d) continue;
        const dist = Math.hypot(d.x - x, d.z - z);
        if (dist < bestD) { bestD = dist; best = d; }
      }
    }
  }
  return best && bestD <= maxDist ? { dragon: best, dist: bestD } : null;
}

function buildDragon(seed, gen, dcx, dcz) {
  if (hash2(dcx * 23 + 7, dcz * 29 - 5, seed ^ 0x2a5c8e1f) > DRAGON_CHANCE) return null;
  const cell = DRAGON_CELL_CHUNKS * CHUNK_X;
  const jx = Math.round((hash2(dcx + 3, dcz - 9, seed ^ 0x3b6d9f20) * 2 - 1) * 40);
  const jz = Math.round((hash2(dcx - 5, dcz + 11, seed ^ 0x4c7ea031) * 2 - 1) * 40);
  const x = dcx * cell + (cell >> 1) + jx;
  const z = dcz * cell + (cell >> 1) + jz;

  // Dragons like the high country: they hunt from the peaks.
  let peak = -1e9;
  for (let dz = -60; dz <= 60; dz += 10) {
    for (let dx = -60; dx <= 60; dx += 10) {
      const h = gen.naturalHeight(x + dx, z + dz);
      if (h > peak) peak = h;
    }
  }
  const dseed = (hash2(x, z, seed ^ 0x5d8fb142) * 0x7ffffffe) | 0;
  return {
    id: dcx + ',' + dcz,
    x, z,
    y: Math.min(118, peak + 34 + hash2(x, z, seed ^ 0x6e90c253) * 12),
    r: DRAGON.radius * (0.8 + hash2(x + 1, z - 1, seed ^ 0x7fa1d364) * 0.5),
    seed: dseed,
    variant: Math.floor(hash2(x, z, seed ^ 0x80b2e475) * 3),
    name: dragonName(dseed),
  };
}

const DRAGON_A = ['Cinder', 'Ember', 'Frost', 'Gloom', 'Thunder', 'Ash', 'Night', 'Storm'];
const DRAGON_B = ['wing', 'maw', 'spire', 'coil', 'shade', 'breath', 'talon'];

function dragonName(dseed) {
  const a = DRAGON_A[Math.floor(hash2(dseed, 111, 0xc1c1) * DRAGON_A.length)];
  const b = DRAGON_B[Math.floor(hash2(dseed, 113, 0xd2d2) * DRAGON_B.length)];
  return a + ' ' + b.charAt(0).toUpperCase() + b.slice(1);
}

// ---------------------------------------------------------------- flying
/**
 * A flyer: birds and dragons share this. Kinematic, so the only thing that can
 * stop one is the ground it refuses to touch.
 *
 * @param opts { home: {x,y,z,r}, variant, phase, dragon }
 */
export class Flyer {
  constructor(id, species, x, y, z, opts = {}) {
    this.id = id;
    this.species = species;
    this.x = x;
    this.y = y;
    this.z = z;
    this.yaw = opts.yaw || 0;
    this.pitch = 0;
    this.bank = 0;
    this.home = opts.home || { x, y, z, r: species.radius };
    this.variant = opts.variant || 0;
    this.hp = species.hp;
    this.phase = opts.phase || 0;
    this.angle = Math.atan2(z - this.home.z, x - this.home.x);
    this.dirn = hash2(x | 0, z | 0, 0x51e5) < 0.5 ? 1 : -1;
    this.state = 'circle';       // circle | dive | startle
    this.stateT = 2 + Math.random() * 6;
    this.alt = this.home.y;
    this.radius = this.home.r;
    this.orbitR = this.home.r;   // eased towards the state's radius (see update)
    // Start *on* the orbit: a flyer spawned in the middle of its circle would
    // lurch out to the rim on the first frame, and fifty blocks for a dragon
    // reads as a teleport.
    this.x = this.home.x + Math.cos(this.angle) * this.home.r;
    this.z = this.home.z + Math.sin(this.angle) * this.home.r;
    this.speed = species.speed * (0.85 + Math.random() * 0.3);
    this.hurtT = 0;
    this.callT = 3 + Math.random() * 12;
    this.flap = 0;
    this.moving = true;
    this.gone = false;
    this.roarT = 0;
    // --- dragon-only flight furniture. A dragon does not trace a circle: it
    // weaves off it, surges, stalls, wheels around and drops out of the sky.
    // `driftK` ramps the weave in so a dragon that fades in over a mountain
    // does not teleport a dozen blocks onto its own orbit.
    this.driftT = Math.random() * 100;
    this.driftK = 0;
    // The *applied* drift eases towards the weave's current offset: a jink
    // re-rolls the phase, and a phase jump would otherwise snap the dragon
    // several blocks sideways in a single frame — a teleport, not a lurch.
    this.driftNow = { x: 0, y: 0, z: 0 };
    // The orbit centre a fleeing dragon aims at. `home` eases towards it, so
    // a hit sends the dragon swooping away instead of teleporting its whole
    // orbit thirty blocks across the sky in one frame.
    this.homeGoal = { x: this.home.x, y: this.home.y, z: this.home.z, r: this.home.r };
    this.throttle = 1;
    this.throttleNow = 1;
    this.jinkT = 0.6 + Math.random() * 2;
    this.jaw = (Math.random() - 0.5) * 2.4;   // lateral weave phase
    this.lift = (Math.random() - 0.5) * 2.4;  // vertical weave phase
  }

  /**
   * The weave a dragon adds to its orbit: two incommensurate sines per axis,
   * so the path never repeats and never looks like a circle with a wobble on.
   * Amplitude is bounded so the drift can never outrun the flight model.
   */
  drift(dt) {
    const sp = this.species;
    this.driftT += dt * sp.wanderRate;
    const t = this.driftT;
    const a = sp.wander * this.driftK;
    const ox = (Math.sin(t * 1.7 + this.jaw) + 0.55 * Math.sin(t * 3.9 + 1.1)) * a * 0.62;
    const oz = (Math.cos(t * 2.3 + this.lift) + 0.55 * Math.cos(t * 4.7 + 0.4)) * a * 0.62;
    const oy = Math.sin(t * 3.1 + this.jaw * 0.5) * a * 0.5;
    return { x: ox, y: oy, z: oz };
  }

  /**
   * @param dt seconds (0 freezes the flyer but keeps it valid)
   * @param getBlock (wx, wy, wz) => blockId
   */
  update(dt, getBlock) {
    if (dt <= 0) return;
    const sp = this.species;

    // ---- a dragon that has died does not fly, wheel or call: it falls out
    // of the sky, nose-down, and stays where it lands.
    if (this.state === 'falling' || this.state === 'corpse') {
      if (this.state === 'corpse') return;
      this.hurtT = Math.max(0, this.hurtT - dt);
      this.fallV = Math.min(55, this.fallV + 30 * dt);
      this.y -= this.fallV * dt;
      this.pitch += (-1.15 - this.pitch) * Math.min(1, 2.5 * dt);
      this.bank += (0 - this.bank) * Math.min(1, 2 * dt);
      const floor = this.groundBelow(getBlock);
      if (this.y <= floor) {
        // the rig hangs its body ~7 blocks above this point (the dragon is
        // drawn four times life-size), so drop a little lower and the feet
        // meet the ground instead of hovering over it
        this.y = floor - 1;
        this.state = 'corpse';
        this.landed = true;
      }
      return;
    }

    this.hurtT = Math.max(0, this.hurtT - dt);
    this.callT -= dt;
    this.stateT -= dt;
    if (sp.dragon) this.roarT = Math.max(0, this.roarT - dt);

    // ---- state machine
    if (this.state === 'startle') {
      if (this.stateT <= 0) { this.state = 'circle'; this.stateT = 3 + Math.random() * 6; }
    } else if (this.state === 'dive') {
      if (this.stateT <= 0) { this.state = 'circle'; this.stateT = 2 + Math.random() * 5; }
    } else if (this.stateT <= 0) {
      const r = Math.random();
      if (r < 0.25) {
        this.state = 'dive';
        this.stateT = 1.5 + Math.random() * 2;
      } else if (r < 0.4) {
        this.dirn = -this.dirn;   // wheels around
        this.stateT = 2 + Math.random() * 4;
      } else {
        this.state = 'circle';
        this.stateT = 3 + Math.random() * 7;
      }
    }

    // ---- dragons change their mind constantly: a jink every few seconds that
    // re-rolls the throttle, sometimes reverses the orbit, and always rolls
    // them off the circle for a moment.
    if (sp.dragon) {
      this.driftK = Math.min(1, this.driftK + dt * 0.34);
      this.jinkT -= dt;
      if (this.jinkT <= 0) {
        const [lo, hi] = sp.jink;
        this.jinkT = lo + Math.random() * (hi - lo);
        this.throttle = 0.6 + Math.random() * 0.7;       // surge or stall
        if (Math.random() < 0.35) this.dirn = -this.dirn;
        this.jaw += (Math.random() - 0.5) * 1.8;
        this.lift += (Math.random() - 0.5) * 1.8;
        if (this.state === 'circle' && Math.random() < 0.45) {
          this.state = 'dive';
          this.stateT = 1 + Math.random() * 2.5;
        }
      }
    }

    const diving = this.state === 'dive';
    const startled = this.state === 'startle';
    // A dragon surges and stalls: the throttle eases in over a few frames, so a
    // jink reads as a lurch rather than a teleport.
    if (sp.dragon) this.throttleNow += (this.throttle - this.throttleNow) * Math.min(1, 2.5 * dt);
    const throttle = sp.dragon ? this.throttleNow : 1;
    const speed = this.speed * (diving ? (sp.dragon ? 1.6 : 2.1) : startled ? 2.6 : 1) * throttle;
    // The orbit radius eases rather than snaps: a dive that closed the circle
    // instantly used to teleport a flyer half its radius across the sky the
    // moment it pulled out, which reads as a glitch at dragon size.
    const wantR = this.radius * (diving ? 0.55 : startled ? 1.5 : 1);
    this.orbitR += (wantR - this.orbitR) * Math.min(1, (diving || startled ? 1.5 : 1) * dt);
    const radius = Math.max(2, this.orbitR);

    // ---- the orbit centre eases towards wherever the dragon means to go:
    // a hit re-aims `homeGoal` thirty blocks away, and a centre that snapped
    // used to drag the whole orbit — and the dragon with it — in one frame.
    const hk = Math.min(1, 1.0 * dt);
    this.home.x += (this.homeGoal.x - this.home.x) * hk;
    this.home.y += (this.homeGoal.y - this.home.y) * hk;
    this.home.z += (this.homeGoal.z - this.home.z) * hk;

    // ---- orbit
    this.angle += (speed / radius) * dt * this.dirn;
    let tx = this.home.x + Math.cos(this.angle) * radius;
    let tz = this.home.z + Math.sin(this.angle) * radius;
    const bob = Math.sin(this.phase + this.flap * 0.12) * (sp.dragon ? 1.6 : 0.7);
    let targetY = startled
      ? this.alt + 18
      : diving ? this.alt - (sp.dragon ? 30 : 12) : this.alt;
    if (sp.dragon) {
      const d = this.drift(dt);
      const dk = Math.min(1, 5 * dt);
      this.driftNow.x += (d.x - this.driftNow.x) * dk;
      this.driftNow.y += (d.y - this.driftNow.y) * dk;
      this.driftNow.z += (d.z - this.driftNow.z) * dk;
      tx += this.driftNow.x;
      tz += this.driftNow.z;
      targetY += this.driftNow.y;
    }

    // ---- heading: along the orbit, plus a little bank into the turn
    const px = this.x;
    const pz = this.z;
    this.x = tx;
    this.z = tz;

    // climb and sink towards the target altitude, then never touch the ground
    // (checked *after* the move, so a bird rounding a peak clears it)
    this.y += (targetY + bob - this.y) * Math.min(1, (startled ? 2.4 : 1.4) * dt);
    const floor = this.groundBelow(getBlock) + (sp.dragon ? 6 : 3);
    if (this.y < floor) this.y = floor;
    if (this.y > 126) this.y = 126;
    const dx = this.x - px;
    const dz = this.z - pz;
    if (dx !== 0 || dz !== 0) {
      const want = Math.atan2(-dx, -dz);
      let d = want - this.yaw;
      while (d > Math.PI) d -= TAU;
      while (d < -Math.PI) d += TAU;
      // a dragon whips its head around; a bird banks politely
      const turn = sp.dragon ? 14 : 8;
      const roll = sp.dragon ? 1.15 : 0.7;
      this.bank += (clamp(d * 6, -roll, roll) - this.bank) * Math.min(1, (sp.dragon ? 6 : 4) * dt);
      this.yaw += clamp(d, -turn * dt, turn * dt);
    }
    this.pitch += (clamp((targetY - this.y) * 0.25, -0.6, 0.6) - this.pitch) * Math.min(1, 3 * dt);
    this.flap += dt * sp.flap * (diving || startled ? 1.5 : 1);
  }

  /** First solid block under the flyer (bounded: flyers stay in the sky). */
  groundBelow(getBlock) {
    if (!getBlock) return this.home.y - 20;
    const x = Math.floor(this.x);
    const z = Math.floor(this.z);
    let y = Math.floor(this.y);
    for (let k = 0; k < 24 && y > 0; k++, y--) {
      const id = getBlock(x, y, z);
      if (id !== B.AIR && id !== B.WATER) return y + 1;
    }
    return 1;
  }

  /**
   * The death rattle. A dragon does not poof out of the sky: it loses the
   * air and falls. main.js calls this instead of removing the creature, and
   * the corpse stays where it lands for as long as the world exists.
   */
  die() {
    this.hp = 0;
    this.state = 'falling';
    this.fallV = 0;
    this.landed = false;
  }

  /**
   * Take a hit from a player at (threatX, threatZ).
   * @param dmg damage points (a blast wounds for far more than a hand)
   * @returns {'hit'|'died'}
   */
  hit(threatX, threatZ, dmg = 1) {
    // a dragon that has already fallen stays fallen: shooting the corpse
    // must not set `gone` and make it vanish
    if (this.state === 'falling' || this.state === 'corpse') return 'died';
    this.hp -= dmg;
    this.hurtT = 0.3;
    if (this.hp <= 0) {
      this.gone = true;
      return 'died';
    }
    // everything with wings flies *away* when it is hit
    this.state = 'startle';
    this.stateT = 3 + Math.random() * 2;
    const dx = this.x - threatX;
    const dz = this.z - threatZ;
    const len = Math.hypot(dx, dz) || 1;
    this.homeGoal = {
      x: this.x + (dx / len) * 30,
      y: this.y + 8,
      z: this.z + (dz / len) * 30,
      r: this.species.radius,
    };
    if (this.species.dragon) { this.roarT = 1.2; this.throttle = 1.6; }
    return 'hit';
  }

  // A ray vs the flyer's box is the manager's job (raycastCreature); flyers
  // only need to answer "are you still around".
  get alive() { return !this.gone; }
}

/**
 * Would a flyer placed here have room? Birds spawn over open sky, so all that
 * matters is that the column is not inside a mountain.
 */
export function flyerFits(x, y, z, species, getBlock) {
  if (!getBlock) return true;
  for (let k = 0; k < 3; k++) {
    const id = getBlock(Math.floor(x), Math.floor(y) + k, Math.floor(z));
    if (id !== B.AIR && id !== B.WATER) return false;
  }
  return true;
}