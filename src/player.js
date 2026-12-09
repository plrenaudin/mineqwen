// Player physics: AABB vs voxel collision, gravity, swimming, fly mode.
// Pure logic (no THREE), unit-testable.

import { B, BLOCKS } from './blocks.js';
import { WORLD_HEIGHT } from './worldgen.js';

export const PLAYER = {
  HALF_WIDTH: 0.3,
  HEIGHT: 1.8,
  EYE: 1.62,
  GRAVITY: 28,
  JUMP_VEL: 8.6,
  WALK_SPEED: 4.4,
  SNEAK_SPEED: 1.6,
  FLY_SPEED: 22,
  SWIM_SPEED: 3.0,
  SWIM_UP: 4.2,
  SWIM_CLIMB: 9.8,
  CLIMB_DOWN: 4.0,   // shuffling down a ladder
  MAX_FALL: 50,
};

export class Player {
  constructor(x, y, z) {
    this.x = x;
    this.y = y; // feet
    this.z = z;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.onGround = false;
    this.inWater = false;
    this.underwater = false;
    this.flying = false;
  }

  eyeY() {
    return this.y + PLAYER.EYE;
  }

  // Direction the camera looks
  lookDir() {
    const cp = Math.cos(this.pitch);
    return {
      x: -Math.sin(this.yaw) * cp,
      y: Math.sin(this.pitch),
      z: -Math.cos(this.yaw) * cp,
    };
  }

  /**
   * Is there a ladder to hold on to? The hand reaches out in front of the
   * chest as well as into the body, so you can grab a ladder from the room
   * next door without clipping into the rung.
   *
   * @param getBlock (wx, wy, wz) => id
   * @returns `{ def, x, y, z }` for the rung being held, or null
   */
  ladderAt(getBlock) {
    const hw = PLAYER.HALF_WIDTH;
    const xs = [Math.floor(this.x), Math.floor(this.x - hw), Math.floor(this.x + hw)];
    const zs = [Math.floor(this.z), Math.floor(this.z - hw), Math.floor(this.z + hw)];
    const ys = [Math.floor(this.y + 0.4), Math.floor(this.y + 1.2)];
    for (const y of ys) {
      for (const x of xs) {
        for (const z of zs) {
          const def = BLOCKS[getBlock(x, y, z)];
          if (def && def.ladder) return { def, x, y, z };
        }
      }
    }
    return null;
  }

  /**
   * @param input { fwd, strafe, jump, sneak, sprint } in [-1..1]/bool
   * @param getBlock (wx, wy, wz) => id
   * @param dt seconds (clamped by caller)
   */
  update(input, getBlock, dt) {
    const solidAt = (wx, wy, wz) => {
      if (wy < 0) return true;
      if (wy >= WORLD_HEIGHT) return false;
      return BLOCKS[getBlock(Math.floor(wx), Math.floor(wy), Math.floor(wz))].solid;
    };

    // ---- environment sampling at body centre & eyes
    const feetBlock = getBlock(Math.floor(this.x), Math.floor(this.y + 0.4), Math.floor(this.z));
    const headBlock = getBlock(Math.floor(this.x), Math.floor(this.eyeY()), Math.floor(this.z));
    this.inWater = feetBlock === B.WATER || headBlock === B.WATER;
    this.underwater = headBlock === B.WATER;

    // ---- ladders: hold on, and Space is up / Shift is down. No gravity while
    // you have a rung, so a ladder is also how you get *down* a well.
    const hold = this.flying || this.inWater ? null : this.ladderAt(getBlock);
    this.onLadder = !!hold;
    if (hold) {
      this.onGround = false;
      const climb = hold.def.climb;
      this.vy = input.jump ? climb : input.sneak ? -PLAYER.CLIMB_DOWN : 0;
      let sx = -Math.sin(this.yaw) * input.fwd + Math.cos(this.yaw) * input.strafe;
      let sz = -Math.cos(this.yaw) * input.fwd - Math.sin(this.yaw) * input.strafe;
      const sl = Math.hypot(sx, sz);
      let pullX = 0;
      let pullZ = 0;
      if (sl > 1e-6) {
        // shuffling along a rung is slow
        sx = (sx / sl) * climb * 0.62;
        sz = (sz / sl) * climb * 0.62;
      } else {
        sx = 0;
        sz = 0;
        // A rung is narrower than you are, and a head that is not over the
        // hatch bumps the floor above on the way up: slide onto the ladder.
        const pull = Math.min(1, 12 * dt);
        pullX = (hold.x + 0.5 - this.x) * pull;
        pullZ = (hold.z + 0.5 - this.z) * pull;
      }
      this.vx = sx;
      this.vz = sz;
      this.move(sx * dt + pullX, this.vy * dt, sz * dt + pullZ, solidAt);
      return;
    }

    // ---- desired horizontal velocity from input
    let speed;
    if (this.flying) speed = PLAYER.FLY_SPEED * (input.sprint ? 2.2 : 1);
    else if (this.inWater) speed = PLAYER.SWIM_SPEED;
    else if (input.sneak && this.onGround) speed = PLAYER.SNEAK_SPEED;
    else speed = PLAYER.WALK_SPEED * (input.sprint ? 1.35 : 1);

    // camera-relative movement (yaw only)
    const sin = Math.sin(this.yaw);
    const cos = Math.cos(this.yaw);
    // forward vector (yaw): (-sin, 0, -cos); right: (cos, 0, -sin)
    let mx = -sin * input.fwd + cos * input.strafe;
    let mz = -cos * input.fwd - sin * input.strafe;
    const ml = Math.hypot(mx, mz);
    if (ml > 1e-6) {
      mx = (mx / ml) * speed;
      mz = (mz / ml) * speed;
    } else {
      mx = 0;
      mz = 0;
    }

    if (this.flying) {
      this.vx = mx;
      this.vz = mz;
      this.vy = 0;
      if (input.jump) this.vy = PLAYER.FLY_SPEED * 0.8;
      else if (input.sneak) this.vy = -PLAYER.FLY_SPEED * 0.8;
      this.move(mx * dt, this.vy * dt, mz * dt, solidAt);
      return;
    }

    // ---- horizontal: snappy arcade control with slight air drift
    const control = this.onGround ? 1 : 0.85;
    this.vx += (mx - this.vx) * Math.min(1, control * 12 * dt);
    this.vz += (mz - this.vz) * Math.min(1, control * 12 * dt);

    // ---- vertical
    if (this.inWater) {
      this.vy -= PLAYER.GRAVITY * 0.25 * dt;
      if (this.vy < -3.2) this.vy = -3.2; // slow sink
      if (input.jump) {
        this.vy = PLAYER.SWIM_UP;
        // A ledge at the waterline is otherwise an invisible wall: a swimmer
        // bobs with their feet just under the surface, so they can never lift
        // them onto the first dry block. When the way ahead is blocked at foot
        // level but open one block higher, spend the extra lift to crest it.
        if (this.ledgeAhead(mx, mz, solidAt)) this.vy = PLAYER.SWIM_CLIMB;
      }
      this.vx *= 1 - Math.min(1, 2.5 * dt);
      this.vz *= 1 - Math.min(1, 2.5 * dt);
    } else {
      this.vy -= PLAYER.GRAVITY * dt;
      if (this.vy < -PLAYER.MAX_FALL) this.vy = -PLAYER.MAX_FALL;
      if (input.jump && this.onGround) {
        this.vy = PLAYER.JUMP_VEL;
        this.onGround = false;
      }
    }

    this.move(mx * dt, this.vy * dt, mz * dt, solidAt);
  }

  /**
   * Is there a one-block step directly ahead that we are pressed against, with
   * clear headroom above it? Drives the swim-out-of-the-water assist: the
   * blocker has to be at foot level (so we are actually stuck on it) and the
   * block above has to be open (so a two-block wall is left alone).
   */
  ledgeAhead(mx, mz, solidAt) {
    const len = Math.hypot(mx, mz);
    if (len < 1e-6) return false; // not pushing anywhere
    const reach = PLAYER.HALF_WIDTH + 0.05;
    const px = this.x + (mx / len) * reach;
    const pz = this.z + (mz / len) * reach;
    const footY = Math.floor(this.y);
    if (!solidAt(px, footY, pz)) return false; // nothing in the way
    return !solidAt(px, footY + 1, pz); // but the step above is clear
  }

  // Axis-separated swept movement with voxel collision
  move(dx, dy, dz, solidAt) {
    const hw = PLAYER.HALF_WIDTH;
    const h = PLAYER.HEIGHT;
    const EPS = 0.001;

    // X axis
    this.x += dx;
    if (this.collides(solidAt)) {
      if (dx > 0) this.x = Math.floor(this.x + hw) - hw - EPS;
      else if (dx < 0) this.x = Math.floor(this.x - hw) + 1 + hw + EPS;
      this.vx = 0;
    }

    // Z axis
    this.z += dz;
    if (this.collides(solidAt)) {
      if (dz > 0) this.z = Math.floor(this.z + hw) - hw - EPS;
      else if (dz < 0) this.z = Math.floor(this.z - hw) + 1 + hw + EPS;
      this.vz = 0;
    }

    // Y axis
    this.y += dy;
    this.onGround = false;
    if (this.collides(solidAt)) {
      if (dy < 0) {
        this.y = Math.floor(this.y) + 1 + EPS;
        this.onGround = true;
      } else if (dy > 0) {
        this.y = Math.floor(this.y + h) - h - EPS;
      }
      this.vy = 0;
    }

    // world floor safety net
    if (this.y < -30) {
      this.y = WORLD_HEIGHT + 2;
      this.vy = 0;
    }
  }

  collides(solidAt) {
    const hw = PLAYER.HALF_WIDTH;
    const x0 = Math.floor(this.x - hw);
    const x1 = Math.floor(this.x + hw);
    const z0 = Math.floor(this.z - hw);
    const z1 = Math.floor(this.z + hw);
    const y0 = Math.floor(this.y);
    const y1 = Math.floor(this.y + PLAYER.HEIGHT);
    for (let yy = y0; yy <= y1; yy++) {
      for (let zz = z0; zz <= z1; zz++) {
        for (let xx = x0; xx <= x1; xx++) {
          if (solidAt(xx, yy, zz)) return true;
        }
      }
    }
    return false;
  }
}

/**
 * Would placing a block at (bx,by,bz) overlap the player's AABB?
 */
export function blockIntersectsPlayer(bx, by, bz, player) {
  const hw = PLAYER.HALF_WIDTH;
  const px0 = player.x - hw, px1 = player.x + hw;
  const pz0 = player.z - hw, pz1 = player.z + hw;
  const py0 = player.y, py1 = player.y + PLAYER.HEIGHT;
  return (
    bx + 1 > px0 && bx < px1 &&
    by + 1 > py0 && by < py1 &&
    bz + 1 > pz0 && bz < pz1
  );
}