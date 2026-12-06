// Shared block stamping for generated structures: villages, cities, castles,
// ports and shipwrecks all raise buildings out of the terrain, so the box
// filling, wall hollowing, window/door cutting and furniture placement live
// here once. Pure logic (no THREE/DOM), unit-testable.
//
// Every write goes through `gen.set`/`gen.setIfAir`, which clip to the chunk
// they are given. A structure that straddles a chunk border is therefore
// finished by whichever chunk owns each column — and both chunks agree,
// because the layout is a pure function of the world seed.

import { B } from './blocks.js';
import { SEA_LEVEL } from './worldgen.js';

export class Builder {
  constructor(gen, data, cx, cz) {
    this.gen = gen;
    this.data = data;
    this.cx = cx;
    this.cz = cz;
  }

  put(x, y, z, id) { this.gen.set(this.data, this.cx, this.cz, x, y, z, id); }
  air(x, y, z) { this.put(x, y, z, B.AIR); }
  ifAir(x, y, z, id) { this.gen.setIfAir(this.data, this.cx, this.cz, x, y, z, id); }

  box(x0, y0, z0, x1, y1, z1, id) {
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) this.put(x, y, z, id);
      }
    }
  }

  /** A solid rectangle of blocks at one height (roads, floors, roofs). */
  slab(x0, z0, x1, z1, y, id) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) this.put(x, y, z, id);
    }
  }

  column(x, y0, y1, z, id) {
    for (let y = y0; y <= y1; y++) this.put(x, y, z, id);
  }

  /**
   * Level a rectangular pad: cut whatever pokes above `base`, fill whatever
   * is below it. Ground under the pad stays natural (dirt/sand), so the top
   * surface is whatever the caller paints on afterwards.
   */
  gradeRect(x0, z0, x1, z1, base) {
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const h = this.gen.surfaceHeight(x, z);
        if (h > base) {
          for (let y = base + 1; y <= h; y++) this.air(x, y, z);
        } else if (h < base) {
          for (let y = h + 1; y <= base; y++) {
            this.put(x, y, z, h < SEA_LEVEL ? B.SAND : B.DIRT);
          }
        }
      }
    }
  }

  /** Highest natural column inside a rectangle. */
  padBase(x0, z0, x1, z1) {
    let base = -1e9;
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const h = this.gen.surfaceHeight(x, z);
        if (h > base) base = h;
      }
    }
    return base;
  }

  /**
   * Hollow a building: walls all round, the inside cleared, a floor at
   * `base` and a ceiling at `base + height`. Corners and the floor/ceiling
   * get their own material so the shell reads as masonry.
   */
  shell(x0, z0, x1, z1, base, height, wallId, floorId, ceilId) {
    for (let y = base + 1; y <= base + height; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const edge = x === x0 || x === x1 || z === z0 || z === z1;
          const top = y === base + height;
          this.put(x, y, z, edge ? wallId : top && ceilId !== undefined ? ceilId : B.AIR);
        }
      }
    }
    if (floorId !== undefined) this.slab(x0, z0, x1, z1, base, floorId);
    return base + height;
  }

  /**
   * Cut a doorway (two blocks of air, so both a player and a NPC fit) with a
   * doorstep on the outside. `side` is one of 'x0' 'x1' 'z0' 'z1'.
   */
  doorway(x0, z0, x1, z1, base, side, stepId = B.COBBLE) {
    const mid = { x: (x0 + x1) >> 1, z: (z0 + z1) >> 1 };
    const at = {
      x0: [x0, mid.z], x1: [x1, mid.z], z0: [mid.x, z0], z1: [mid.x, z1],
    }[side];
    const out = {
      x0: [x0 - 1, mid.z], x1: [x1 + 1, mid.z], z0: [mid.x, z0 - 1], z1: [mid.x, z1 + 1],
    }[side];
    this.air(at[0], base + 1, at[1]);
    this.air(at[0], base + 2, at[1]);
    this.put(out[0], base, out[1], stepId);
    return { x: at[0], z: at[1] };
  }

  /**
   * Punch windows: `pane` two blocks high, centred on each wall segment.
   * `skip` is the side the door is on (never window there).
   */
  windows(x0, z0, x1, z1, base, pane, skip) {
    const put = (side, x, z) => {
      if (side === skip) return;
      this.put(x, base + 2, z, pane);
      this.put(x, base + 3, z, pane);
    };
    const midX = (x0 + x1) >> 1;
    const midZ = (z0 + z1) >> 1;
    put('x0', x0, midZ);
    put('x1', x1, midZ);
    put('z0', midX, z0);
    put('z1', midX, z1);
    // wide buildings get a second window on each long wall
    if (x1 - x0 >= 7) {
      put('x0', x0, z0 + 2);
      put('x1', x1, z1 - 2);
    }
    if (z1 - z0 >= 7) {
      put('z0', x0 + 2, z0);
      put('z1', x1 - 2, z1);
    }
  }

  /**
   * A stepped staircase climbing `height` blocks, one block per step, along
   * `dir` ('+x' '-x' '+z' '-z'). Blocks are solid, so you walk up them.
   */
  staircase(x, y0, z, height, dir, id) {
    for (let k = 0; k < height; k++) {
      const dx = dir === '+x' ? k : dir === '-x' ? -k : 0;
      const dz = dir === '+z' ? k : dir === '-z' ? -k : 0;
      this.put(x + dx, y0 + k, z + dz, id);
    }
  }

  /**
   * A flight of steps that actually gets you upstairs, which is not the same
   * thing as `staircase`: this engine has no auto step-up, so every course has
   * to be jumped onto, and a jump needs room overhead. Two things happen here:
   *
   *  - the courses are one block apart and contiguous (see `staircase`);
   *  - the slab above the flight is cut away over every course but the last, so
   *    each jump has head room, and the last course sits *in* the slab above,
   *    flush with the floor, so you step off the stair onto the next floor.
   *
   * Stack flights with `stairCore`, which alternates the lane and reverses the
   * direction: a straight run repeated in the same lane has its next foot
   * hanging over the well below it, and one repeated in the same direction puts
   * the next foot inside the course you are standing on.
   *
   * `floorY` is the slab you set off from and `height` the storey height, so
   * the slab you arrive on is `floorY + height`.
   * @returns `from` the foot, `to` the arrival (walking level), `courses` the
   *   steps and `cells` the well opened in the floor above.
   */
  stairwell(x, z, floorY, height, dir, id) {
    const dx = dir === '+x' ? 1 : dir === '-x' ? -1 : 0;
    const dz = dir === '+z' ? 1 : dir === '-z' ? -1 : 0;
    const steps = height - 1;
    const cells = [];
    const courses = [];
    // head room first, while the slab is still whole
    for (let k = 0; k < steps; k++) {
      this.put(x + dx * k, floorY + height, z + dz * k, B.AIR);
      cells.push({ x: x + dx * k, z: z + dz * k });
    }
    // then the flight itself
    for (let k = 0; k <= steps; k++) {
      this.put(x + dx * k, floorY + 1 + k, z + dz * k, id);
      courses.push({ x: x + dx * k, y: floorY + 1 + k, z: z + dz * k });
    }
    return {
      from: { x, z, y: floorY + 1 },
      to: { x: x + dx * steps, z: z + dz * steps, y: floorY + height + 1 },
      courses,
      cells,
    };
  }

  /**
   * A ladder shaft: rungs up a column, with the slab above cleared at every
   * floor so the climb carries on through the building. Hold jump to climb.
   * @returns the top rung's cell.
   */
  ladder(x, z, y0, y1) {
    for (let y = y0; y <= y1; y++) this.put(x, y, z, B.LADDER);
    return { x, z, y: y1 };
  }

  /**
   * A whole stair core: the flights of a `storeys`-floor building, zig-zagging
   * up a two-lane band in one corner, plus the columns of that band to keep
   * clear of furniture on every floor (a table on the first course of a flight
   * is a stair you cannot climb).
   *
   * @param band { x0, z0, x1, z1 } the two lanes and the run, world blocks
   * @param fh storey height, `id` the material of the courses
   */
  stairCore(b, band, base, storeys, fh, id) {
    const flights = [];
    let lane = band.x0;
    let z = band.z0;
    let dir = '+z';
    let top = null;
    for (let s = 1; s < storeys; s++) {
      top = b.stairwell(lane, z, base + (s - 1) * fh, fh, dir, id);
      flights.push(top);
      dir = dir === '+z' ? '-z' : '+z';
      lane = lane === band.x0 ? band.x1 : band.x0;
      z = top.to.z;
    }
    const keep = [];
    for (let x = band.x0; x <= band.x1; x++) {
      for (let zz = band.z0; zz <= band.z1; zz++) keep.push({ x, z: zz });
    }
    return { keep, flights, top };
  }

  /**
   * Furniture kit: everything an interior needs, placed from a corner
   * (`x0, z0` is the inside corner) with the room's floor at `base`.
   * `plan` is a list of [block, dx, dz] pairs.
   */
  furnish(x0, z0, base, plan) {
    for (const [id, dx, dz] of plan) {
      const y = base + (id === B.LAMP ? 2 : 1);
      this.put(x0 + dx, y, z0 + dz, id);
    }
  }

  /** A lamp post: a post with a lamp on top. */
  lamppost(x, z, base, height = 4, post = B.LOG) {
    this.column(x, base + 1, base + height, z, post);
    this.put(x, base + height + 1, z, B.LAMP);
  }
}

/**
 * The wall recipe for a building: which material the walls, floor, ceiling,
 * trim and roof use. Kept as data so a city can mix styles without a hundred
 * branches.
 */
export const STYLE = {
  timber: { wall: B.PLANKS, floor: B.PLANKS, trim: B.LOG, roof: B.THATCH, step: B.COBBLE },
  stone: { wall: B.COBBLE, floor: B.COBBLE, trim: B.LOG, roof: B.THATCH, step: B.COBBLE },
  brick: { wall: B.BRICK, floor: B.PLANKS, trim: B.STONE_BRICK, roof: B.SLATE, step: B.STONE_BRICK },
  concrete: { wall: B.CONCRETE, floor: B.CONCRETE, trim: B.STONE_BRICK, roof: B.SLATE, step: B.CONCRETE },
  marble: { wall: B.MARBLE, floor: B.MARBLE, trim: B.STONE_BRICK, roof: B.SLATE, step: B.MARBLE },
  warehouse: { wall: B.PLANKS, floor: B.PLANKS, trim: B.LOG, roof: B.SLATE, step: B.PLANKS },
};

// ------------------------------------------------------------- interiors
// What each kind of room is furnished with. Counts are a minimum; the seeded
// rng decides the extra beds/chairs and which corner things go in, so a house
// stamped by two chunks in turn always comes out the same.
const ROOM_PLANS = {
  house: { table: 1, chair: 2, bed: 1, shelf: 1, lamp: 1, extraBed: 0.5 },
  shop: { counter: 2, crate: 2, shelf: 2, lamp: 1 },
  office: { table: 2, chair: 2, shelf: 2, lamp: 2 },
  restaurant: { table: 2, chair: 4, counter: 1, lamp: 2 },
  bank: { counter: 2, chair: 1, lamp: 3, shelf: 1 },
  hospital: { bed: 3, counter: 1, lamp: 2, shelf: 1 },
  hotel: { counter: 2, chair: 2, bed: 1, lamp: 2, shelf: 1 },
  cinema: { screen: 1, chair: 0, lamp: 1 },
};

/**
 * Fill a room with furniture. `room` is { x0, z0, x1, z1, base, door } in
 * world blocks (the inside faces), `rnd` a deterministic rng.
 */
export function furnishRoom(b, room, kind, rnd = Math.random) {
  const plan = ROOM_PLANS[kind] || ROOM_PLANS.house;
  const { x0, z0, x1, z1, base } = room;
  const taken = new Set();
  const key = (x, z) => x + ',' + z;
  // the stairwell arrives somewhere: keep that column (and the one in front of
  // it) clear, or the top step comes up through a bookshelf
  for (const cell of room.keep || []) {
    taken.add(key(cell.x, cell.z));
    taken.add(key(cell.x + (cell.ax || 0), cell.z + (cell.az || 0)));
  }
  // keep the doorstep and the two blocks in front of it walkable
  if (room.door) {
    taken.add(key(room.door.x, room.door.z));
    const ax = room.door.x === x0 || room.door.x === x1 ? (room.door.x === x0 ? 1 : -1) : 0;
    const az = room.door.z === z0 || room.door.z === z1 ? (room.door.z === z0 ? 1 : -1) : 0;
    taken.add(key(room.door.x + ax, room.door.z + az));
  }

  const free = (x, z, m = 0) => {
    if (taken.has(key(x, z))) return false;
    if (x < x0 + m || x > x1 - m || z < z0 + m || z > z1 - m) return false;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        if (taken.has(key(x + dx, z + dz))) return false;
      }
    }
    return true;
  };

  const place = (id, m = 0) => {
    for (let i = 0; i < 60; i++) {
      const x = x0 + Math.floor(rnd() * (x1 - x0 + 1));
      const z = z0 + Math.floor(rnd() * (z1 - z0 + 1));
      if (!free(x, z, m)) continue;
      taken.add(key(x, z));
      b.put(x, base + 1, z, id);
      return { x, z };
    }
    return null;
  };

  const placeLamp = () => {
    for (let i = 0; i < 40; i++) {
      const x = x0 + Math.floor(rnd() * (x1 - x0 + 1));
      const z = z0 + Math.floor(rnd() * (z1 - z0 + 1));
      if (taken.has(key(x, z))) continue;
      b.put(x, base + 4, z, B.LAMP);
      return;
    }
  };

  // the cinema is one big hall: a screen on the far wall, rows of seats
  if (kind === 'cinema') {
    const screenZ = z1;
    for (let x = x0 + 1; x <= x1 - 1; x++) b.put(x, base + 2, screenZ, B.SCREEN);
    for (let z = z0 + 1; z <= z1 - 3; z++) {
      for (let x = x0; x <= x1; x++) {
        if ((x - x0) % 2 === 1) continue; // aisles
        b.put(x, base + 1, z, B.CHAIR);
        taken.add(key(x, z));
      }
    }
    placeLamp();
    return;
  }

  for (const [item, count] of Object.entries(plan)) {
    const n = item === 'extraBed'
      ? (rnd() < count ? 1 : 0)
      : count;
    for (let i = 0; i < n; i++) {
      const id = {
        table: B.TABLE, chair: B.CHAIR, bed: B.BED, shelf: B.SHELF, extraBed: B.BED,
        counter: B.COUNTER, crate: B.CRATE, lamp: B.LAMP,
      }[item];
      if (item === 'lamp') placeLamp();
      else if (item === 'shelf') place(id, 0);
      else if (item === 'counter') place(id, 0);
      else place(id, 1);
    }
  }
}
/**
 * An oak: trunk plus the two-slab canopy worldgen uses for its trees. Parks,
 * castle gardens and village greens all raise trees this way.
 */
export function plantTree(b, x, z, groundY, height = 5) {
  const topY = groundY + height;
  for (let dy = -2; dy <= 1; dy++) {
    const radius = dy <= -1 ? 2 : 1;
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        if (dx === 0 && dz === 0 && dy <= 0) continue;
        b.ifAir(x + dx, topY + dy, z + dz, B.LEAVES);
      }
    }
  }
  b.ifAir(x, topY + 1, z, B.LEAVES);
  for (let y = groundY + 1; y <= topY; y++) b.put(x, y, z, B.LOG);
}

/** A small fountain: a stone basin with a jet in the middle. */
export function fountain(b, x, z, base) {
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const rim = Math.abs(dx) === 2 || Math.abs(dz) === 2;
      b.put(x + dx, base, z + dz, B.MARBLE);
      if (rim) b.put(x + dx, base + 1, z + dz, B.STONE_BRICK);
      else b.put(x + dx, base + 1, z + dz, B.WATER);
    }
  }
  b.put(x, base + 1, z, B.WATER);
  b.put(x, base + 2, z, B.MARBLE);
}
