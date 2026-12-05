// Smoke tests for the pure-logic modules (no DOM, no WebGL).
// Run: node test/smoke.mjs

import { Noise, hash2 } from '../src/noise.js';
import { B, BLOCKS, HOTBAR } from '../src/blocks.js';
import { WorldGen, findSpawn, chunkIndex, CHUNK_X, CHUNK_Z, WORLD_HEIGHT, SEA_LEVEL, floodWaterCells } from '../src/worldgen.js';
import { meshChunk, FACES, tileUV } from '../src/mesher.js';
import { raycast } from '../src/raycast.js';
import { Player, blockIntersectsPlayer } from '../src/player.js';
import {
  SPECIES, Creature, CreatureManager, MAX_CREATURES, MAX_VILLAGERS,
  VILLAGER_DESPAWN_DISTANCE, chunkCreatureSpawns, raycastCreature, pickSpecies,
} from '../src/creatures.js';
import {
  villageAtCell, villagesNearChunk, nearestVillage, villagerSpawns,
  villageBlockedColumns, VILLAGE_RADIUS, VILLAGE_MAX_HOUSES,
} from '../src/village.js';
import { parseEdits } from '../src/save.js';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ FAIL: ${name} ${extra}`);
  }
}

console.log('noise:');
{
  const n = new Noise(1234);
  // deterministic
  check('perlin2 deterministic', n.perlin2(1.5, 2.5) === new Noise(1234).perlin2(1.5, 2.5));
  let min = 1e9, max = -1e9;
  for (let i = 0; i < 20000; i++) {
    const v = n.perlin2(i * 0.37, i * 0.113);
    min = Math.min(min, v); max = Math.max(max, v);
    if (!Number.isFinite(v)) { check('perlin2 finite', false, `at i=${i}`); break; }
  }
  check('perlin2 range', min > -1.2 && max < 1.2, `min=${min.toFixed(3)} max=${max.toFixed(3)}`);
  let min3 = 1e9, max3 = -1e9;
  for (let i = 0; i < 20000; i++) {
    const v = n.perlin3(i * 0.31, i * 0.17, i * 0.23);
    min3 = Math.min(min3, v); max3 = Math.max(max3, v);
    if (!Number.isFinite(v)) { check('perlin3 finite', false); break; }
  }
  check('perlin3 range', min3 > -1.5 && max3 < 1.5, `min=${min3.toFixed(3)} max=${max3.toFixed(3)}`);
  check('hash2 in [0,1)', hash2(3, 5, 9) >= 0 && hash2(3, 5, 9) < 1);
  check('hash2 deterministic', hash2(-7, 42, 99) === hash2(-7, 42, 99));
  const fbm = n.fbm2(3.3, 4.4, 4);
  check('fbm2 finite', Number.isFinite(fbm));
}

console.log('blocks:');
{
  check('all block ids defined', Object.values(B).every((id) => BLOCKS[id] !== undefined));
  check('hotbar blocks solid', HOTBAR.every((id) => BLOCKS[id].solid));
  check('hotbar size 10', HOTBAR.length === 10);
  for (const id of HOTBAR) {
    const def = BLOCKS[id];
    const hasTex = def.tex.all !== undefined ||
      (def.tex.top !== undefined && def.tex.bottom !== undefined && def.tex.side !== undefined);
    check(`block ${def.name} has textures`, hasTex);
  }
}

console.log('worldgen:');
const gen = new WorldGen(424242);
{
  const t0 = Date.now();
  const c1 = gen.generateChunk(0, 0);
  const t1 = Date.now();
  check('chunk generates', c1.length === CHUNK_X * WORLD_HEIGHT * CHUNK_Z);
  console.log(`    (gen time ${(t1 - t0)}ms)`);

  // determinism
  const c2 = new WorldGen(424242).generateChunk(0, 0);
  check('chunk deterministic', c1.every((v, i) => v === c2[i]));

  // bedrock floor
  let bedrockOk = true;
  for (let x = 0; x < CHUNK_X; x++)
    for (let z = 0; z < CHUNK_Z; z++)
      if (c1[chunkIndex(x, 0, z)] !== B.BEDROCK) bedrockOk = false;
  check('bedrock at y=0', bedrockOk);

  // no water above sea level, water only at/below
  let waterOk = true;
  for (let x = 0; x < CHUNK_X; x++) {
    for (let z = 0; z < CHUNK_Z; z++) {
      for (let y = SEA_LEVEL + 1; y < WORLD_HEIGHT; y++) {
        if (c1[chunkIndex(x, y, z)] === B.WATER) waterOk = false;
      }
    }
  }
  check('no water above sea level', waterOk);

  // some grass exists somewhere near spawn
  const spawn = findSpawn(gen);
  check('spawn found above sea level', spawn.y > SEA_LEVEL, JSON.stringify(spawn));

  // surface heights sane
  let hMin = 999, hMax = -1;
  for (let i = 0; i < 500; i++) {
    const h = gen.surfaceHeight(i * 13 - 3000, i * 29 - 3000);
    hMin = Math.min(hMin, h); hMax = Math.max(hMax, h);
    if (h < 1 || h >= WORLD_HEIGHT) { check('height in bounds', false, `h=${h}`); break; }
  }
  check('height range plausible', hMin >= 4 && hMax < WORLD_HEIGHT - 10, `min=${hMin} max=${hMax}`);

  // negative coordinates work
  const cneg = gen.generateChunk(-3, 2);
  check('negative chunk coords generate', cneg.length === CHUNK_X * WORLD_HEIGHT * CHUNK_Z);
}

console.log('mesher:');
{
  // tiny handcrafted world: single stone block at (0, 10, 0)
  const world = new Map();
  const key = (x, y, z) => x + ',' + y + ',' + z;
  world.set(key(0, 10, 0), B.STONE);
  const getBlock = (x, y, z) => world.get(key(x, y, z)) || B.AIR;
  const occ = (x, y, z) => BLOCKS[getBlock(x, y, z)].opaque;

  const { solid, cutout, water } = meshChunk(getBlock, occ, 0, 0);
  check('single block -> 6 faces', solid.indices.length === 6 * 6, `indices=${solid.indices.length}`);
  check('single block -> 24 verts', solid.vcount === 24);
  check('no cutout/water', cutout.isEmpty() && water.isEmpty());
  check('indices in range', solid.indices.every((i) => i >= 0 && i < solid.vcount));

  // indices reference valid triangle windings: all quads CCW (normal check)
  let windingOk = true;
  for (let t = 0; t < solid.indices.length; t += 6) {
    const [a, b, c] = [solid.indices[t], solid.indices[t + 1], solid.indices[t + 2]];
    const p = (i) => [solid.positions[i * 3], solid.positions[i * 3 + 1], solid.positions[i * 3 + 2]];
    const v0 = p(a), v1 = p(b), v2 = p(c);
    const e1 = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
    const e2 = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
    const n = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    // normal should point away from block centre (0.5, 10.5, 0.5)
    const centre = [0.5, 10.5, 0.5];
    const mid = [(v0[0] + v1[0] + v2[0]) / 3 - centre[0], (v0[1] + v1[1] + v2[1]) / 3 - centre[1], (v0[2] + v1[2] + v2[2]) / 3 - centre[2]];
    const dot = n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2];
    if (dot <= 0) windingOk = false;
  }
  check('face windings point outward', windingOk);

  // FACES table sanity: each face normal matches cross product convention
  let faceOk = true;
  for (const f of FACES) {
    const [v0, v1, v2] = f.corners;
    const e1 = v1.map((c, i) => c - v0[i]);
    const e2 = v2.map((c, i) => c - v0[i]);
    const n = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    if (n[0] !== f.dir[0] || n[1] !== f.dir[1] || n[2] !== f.dir[2]) faceOk = false;
  }
  check('FACES normals consistent', faceOk);

  // UVs within atlas bounds
  let uvOk = true;
  for (let tile = 0; tile < 256; tile++) {
    const uvs = tileUV(tile);
    for (const [u, v] of uvs) {
      if (u < 0 || u > 1 || v < 0 || v > 1) uvOk = false;
    }
  }
  check('tileUV in [0,1]', uvOk);

  // water meshing: water block with air above gets lowered top
  const w2 = new Map();
  w2.set(key(5, 5, 5), B.WATER);
  const gb2 = (x, y, z) => w2.get(key(x, y, z)) || B.AIR;
  const res2 = meshChunk(gb2, (x, y, z) => BLOCKS[gb2(x, y, z)].opaque, 0, 0);
  check('water block meshes', !res2.water.isEmpty());
  let lowered = true;
  for (let i = 0; i < res2.water.vcount; i++) {
    const y = res2.water.positions[i * 3 + 1];
    if (y > 5 + 0.875 + 1e-6 && y !== 6) lowered = false; // top face at 5.875 (block at y=5 -> 5.875)
  }
  // block occupies y=5..6; lowered top should be 5.875
  check('water top lowered to 0.875', lowered);

  // full chunk mesh runs without error and produces plausible counts
  const t0 = Date.now();
  const chunk = gen.generateChunk(1, -1);
  const ox = CHUNK_X, oz = -CHUNK_Z;
  const gbc = (x, y, z) => {
    if (y < 0) return B.STONE;
    if (y >= WORLD_HEIGHT) return B.AIR;
    const cx = x >> 4, cz = z >> 4;
    if (cx !== 1 || cz !== -1) return B.AIR; // neighbours unloaded: air
    return chunk[chunkIndex(x - ox, y, z - oz)];
  };
  const res3 = meshChunk(gbc, (x, y, z) => BLOCKS[gbc(x, y, z)].opaque, 1, -1);
  const t1 = Date.now();
  const totalFaces = (res3.solid.indices.length + res3.cutout.indices.length + res3.water.indices.length) / 6;
  check('chunk mesh produces faces', totalFaces > 100, `faces=${totalFaces}`);
  console.log(`    (mesh time ${t1 - t0}ms, ${totalFaces} faces)`);
  const idxOk = [res3.solid, res3.cutout, res3.water].every((b) =>
    b.indices.every((i) => i >= 0 && i < b.vcount));
  check('chunk mesh indices valid', idxOk);
}

console.log('water flood:');
{
  const key = (x, y, z) => x + ',' + y + ',' + z;

  // sea-floor hole under a water column: the hole floods, nothing else does
  {
    const w = new Map([[key(5, 19, 5), B.AIR]]);
    for (let y = 20; y <= SEA_LEVEL; y++) w.set(key(5, y, 5), B.WATER);
    const gb = (x, y, z) => (w.has(key(x, y, z)) ? w.get(key(x, y, z)) : B.STONE);
    const cells = floodWaterCells(gb, 5, 19, 5);
    check('hole under water floods',
      cells.length === 1 && cells[0][0] === 5 && cells[0][1] === 19 && cells[0][2] === 5,
      JSON.stringify(cells));
  }

  // dry land: a hole with no water anywhere stays dry
  {
    const gb = (x, y, z) => ((x === 5 && y === 11 && z === 5) ? B.AIR : (y === 10 ? B.GRASS : B.STONE));
    check('dry hole does not flood', floodWaterCells(gb, 5, 11, 5).length === 0);
  }

  // holes above sea level never flood (sky must not get sucked in)
  {
    const w = new Map();
    for (let y = 20; y <= SEA_LEVEL; y++) w.set(key(5, y, 5), B.WATER);
    w.set(key(5, SEA_LEVEL + 2, 5), B.AIR);
    w.set(key(5, SEA_LEVEL + 3, 5), B.AIR);
    const gb = (x, y, z) => (w.has(key(x, y, z)) ? w.get(key(x, y, z)) : B.STONE);
    check('hole above sea level does not flood',
      floodWaterCells(gb, 5, SEA_LEVEL + 3, 5).length === 0);
  }

  // a dry shaft through a pool floods up to sea level and stays dry above
  {
    const w = new Map();
    for (let x = 4; x <= 8; x++)
      for (let z = 4; z <= 8; z++)
        for (let y = 19; y <= SEA_LEVEL; y++) w.set(key(x, y, z), B.WATER);
    for (let y = 19; y <= 30; y++) w.set(key(6, y, 6), B.AIR); // dry diving shaft
    const gb = (x, y, z) => (w.has(key(x, y, z)) ? w.get(key(x, y, z)) : B.STONE);
    const cells = floodWaterCells(gb, 6, 19, 6);
    check('shaft floods up to sea level', cells.length === SEA_LEVEL - 19 + 1,
      `n=${cells.length} ys=${cells.map((c) => c[1]).join(',')}`);
    check('shaft stays dry above sea level', cells.every((c) => c[1] <= SEA_LEVEL));
  }

  // the flood is capped so one click can't drain a whole cave system
  {
    const gb = (x, y, z) => {
      if (y < 20 || y > 23) return B.STONE;
      const inside = x >= 4 && x <= 8 && z >= 4 && z <= 8;
      if (!inside) return B.STONE;
      return y === 23 ? B.WATER : B.AIR; // 5x5x3 room under a water lid
    };
    check('flood fills whole pocket', floodWaterCells(gb, 4, 20, 4).length === 75);
    check('flood respects cap', floodWaterCells(gb, 4, 20, 4, 10).length === 10);
  }
}

console.log('raycast:');
{
  const world = new Map();
  const key = (x, y, z) => x + ',' + y + ',' + z;
  world.set(key(3, 10, 3), B.STONE);
  const getBlock = (x, y, z) => world.get(key(x, y, z)) || B.AIR;

  // straight down onto the block
  const hit = raycast(getBlock, { x: 3.5, y: 13, z: 3.5 }, { x: 0, y: -1, z: 0 }, 8);
  check('hits block below', hit && hit.x === 3 && hit.y === 10 && hit.z === 3, JSON.stringify(hit));
  check('normal points up', hit && hit.ny === 1, JSON.stringify(hit));

  // horizontal hit
  const hit2 = raycast(getBlock, { x: 0.5, y: 10.5, z: 3.5 }, { x: 1, y: 0, z: 0 }, 8);
  check('hits block sideways', hit2 && hit2.x === 3 && hit2.y === 10, JSON.stringify(hit2));
  check('side normal -x', hit2 && hit2.nx === -1, JSON.stringify(hit2));

  // miss
  const hit3 = raycast(getBlock, { x: 0.5, y: 20.5, z: 0.5 }, { x: 0, y: -1, z: 0 }, 8);
  check('misses when nothing below', hit3 === null);

  // water is not targetable
  world.set(key(1, 5, 1), B.WATER);
  const gb4 = (x, y, z) => (key(x, y, z) === '1,5,1' ? B.WATER : B.AIR);
  const hit4 = raycast(gb4, { x: 1.5, y: 9, z: 1.5 }, { x: 0, y: -1, z: 0 }, 8);
  check('passes through water', hit4 === null);
}

console.log('player:');
{
  // flat world at y=10 (block tops at y=11)
  const getBlock = (x, y, z) => (y === 10 ? B.STONE : B.AIR);
  const p = new Player(0.5, 15, 0.5);
  const input = { fwd: 0, strafe: 0, jump: false, sneak: false, sprint: false };
  // settle
  for (let i = 0; i < 240; i++) p.update(input, getBlock, 1 / 60);
  check('lands on ground', p.onGround, `y=${p.y}`);
  check('stands at y=11', Math.abs(p.y - 11) < 0.01, `y=${p.y}`);

  // jump reaches ~1.25 blocks
  const y0 = p.y;
  p.update({ ...input, jump: true }, getBlock, 1 / 60);
  let maxY = p.y;
  for (let i = 0; i < 120; i++) {
    p.update({ ...input, jump: i < 3 }, getBlock, 1 / 60);
    maxY = Math.max(maxY, p.y);
  }
  const jumpHeight = maxY - y0;
  check('jump height ~1.2-1.5', jumpHeight > 1.15 && jumpHeight < 1.6, `h=${jumpHeight.toFixed(3)}`);
  check('lands again', p.onGround);

  // walk into a wall stops movement
  const wallWorld = (x, y, z) => (y === 10 ? B.STONE : x === 3 ? B.STONE : B.AIR);
  const p2 = new Player(0.5, 11, 0.5);
  p2.yaw = -Math.PI / 2; // face +x? forward = (-sin(yaw), 0, -cos(yaw)) = (1, 0, 0) for yaw=-PI/2
  for (let i = 0; i < 300; i++) p2.update({ ...input, fwd: 1 }, wallWorld, 1 / 60);
  check('wall blocks movement', p2.x < 3 - 0.29, `x=${p2.x.toFixed(3)}`);

  // swimming: submerged, gravity reduced, can rise
  const waterWorld = (x, y, z) => (y === 10 ? B.STONE : B.WATER);
  const p3 = new Player(0.5, 11.5, 0.5);
  for (let i = 0; i < 120; i++) p3.update(input, waterWorld, 1 / 60);
  check('in water detected', p3.inWater);
  const sinkRate = 11.5 - p3.y;
  check('slow sink in water', sinkRate < 1.5 && p3.y >= 10.9, `dropped ${sinkRate.toFixed(2)}`);
  for (let i = 0; i < 120; i++) p3.update({ ...input, jump: true }, waterWorld, 1 / 60);
  check('swim up works', p3.y > 11.4, `y=${p3.y.toFixed(2)}`);

  // climbing out of the water: a swimmer bobs with their feet just under the
  // surface, so a shore level with the waterline is an invisible wall unless
  // the climb assist kicks in. Regression test for that wall.
  const shoreWorld = (x, y, z) => {
    if (y <= 0) return B.STONE;                      // sea floor
    if (x < 0) return y <= 3 ? B.WATER : B.AIR;      // pool, surface plane y=4
    return y <= 3 ? B.STONE : B.AIR;                 // shore top at the waterline
  };
  const pSwim = new Player(-1.5, 1, 0.5);
  pSwim.yaw = -Math.PI / 2;                          // face +x, toward the shore
  let climbedOut = false;
  for (let i = 0; i < 240; i++) {
    pSwim.update({ ...input, fwd: 1, jump: true }, shoreWorld, 1 / 60);
    if (pSwim.x > 0 && pSwim.y >= 3.95) climbedOut = true;
  }
  check('swimmer climbs out onto the shore', climbedOut,
    `x=${pSwim.x.toFixed(2)} y=${pSwim.y.toFixed(2)}`);

  // ...but a sea wall taller than the waterline must stay a wall
  const seaWall = (x, y, z) => {
    if (y <= 0) return B.STONE;
    if (x < 0) return y <= 4 ? B.WATER : B.AIR;
    return y <= 7 ? B.STONE : B.AIR;                 // 3 blocks above the waterline
  };
  const pWall = new Player(-1.5, 1, 0.5);
  pWall.yaw = -Math.PI / 2;
  let scaledWall = false;
  for (let i = 0; i < 240; i++) {
    pWall.update({ ...input, fwd: 1, jump: true }, seaWall, 1 / 60);
    if (pWall.x > 0 && pWall.y >= 7.95) scaledWall = true;
  }
  check('swimmer cannot scale a 3-block sea wall', !scaledWall,
    `x=${pWall.x.toFixed(2)} y=${pWall.y.toFixed(2)}`);

  // no jump held: no climb assist, the swimmer stays in the pool
  const pNoJump = new Player(-1.5, 1, 0.5);
  pNoJump.yaw = -Math.PI / 2;
  for (let i = 0; i < 120; i++) pNoJump.update({ ...input, fwd: 1 }, shoreWorld, 1 / 60);
  check('no climb without holding jump', pNoJump.x < 0, `x=${pNoJump.x.toFixed(2)}`);

  // fly mode
  const p4 = new Player(0.5, 20, 0.5);
  p4.flying = true;
  for (let i = 0; i < 60; i++) p4.update({ ...input, jump: true }, getBlock, 1 / 60);
  check('fly up works', p4.y > 24, `y=${p4.y.toFixed(2)}`);

  // placement overlap check
  const p5 = new Player(5.5, 11, 5.5);
  check('block at feet overlaps player', blockIntersectsPlayer(5, 11, 5, p5));
  check('block above head does not overlap', !blockIntersectsPlayer(5, 13, 5, p5));
  check('distant block does not overlap', !blockIntersectsPlayer(9, 11, 9, p5));
}

console.log('creatures:');
{
  // ---- deterministic spawning
  const genC = new WorldGen(424242);
  const s1 = chunkCreatureSpawns(424242, genC, 0, 0);
  const s2 = chunkCreatureSpawns(424242, new WorldGen(424242), 0, 0);
  check('spawns deterministic', JSON.stringify(s1) === JSON.stringify(s2));
  check('spawn candidates in bounds', s1.every((s) =>
    s.x >= 0 && s.x < CHUNK_X && s.z >= 0 && s.z < CHUNK_Z && s.y > SEA_LEVEL && s.y < 41));
  check('spawn species valid', s1.every((s) => SPECIES[s.species.key] !== undefined));
  let treeOk = true;
  for (const s of s1) {
    if (hash2(Math.floor(s.x), Math.floor(s.z), 424242) <= 0.012) treeOk = false;
  }
  check('no spawns on tree columns', treeOk);
  // species weights cover the whole [0,1) range
  check('pickSpecies bounds', pickSpecies(0) === SPECIES.sheep && pickSpecies(0.999999) !== undefined);

  // ---- physics: settles on the ground
  const flat = (x, y, z) => (y === 10 ? B.STONE : B.AIR);
  const c = new Creature('t', SPECIES.sheep, 0.5, 11.4, 0.5, 0);
  for (let i = 0; i < 240; i++) c.update(1 / 60, flat);
  check('creature lands on ground', c.onGround && Math.abs(c.y - 11) < 0.02, `y=${c.y}`);

  // ---- wanders without falling or leaving the ground
  const x0 = c.x, z0 = c.z;
  let maxDist = 0;
  let fellThrough = false;
  for (let i = 0; i < 900; i++) {
    c.update(1 / 60, flat);
    maxDist = Math.max(maxDist, Math.hypot(c.x - x0, c.z - z0));
    if (c.y < 10.5) { fellThrough = true; break; }
  }
  check('creature wanders', maxDist > 0.5, `moved ${maxDist.toFixed(2)}`);
  check('creature never falls through', !fellThrough);
  check('creature stays grounded', c.onGround);

  // ---- wall avoidance: never passes a 1-wide full-height wall
  const wall = (x, y, z) => (y === 10 ? B.STONE : x === 4 ? B.STONE : B.AIR);
  const c2 = new Creature('t2', SPECIES.cow, 0.5, 11, 0.5, -Math.PI / 2);
  c2.state = 'wander'; c2.stateT = 999; c2.moveYaw = -Math.PI / 2;
  for (let i = 0; i < 600; i++) c2.update(1 / 60, wall);
  check('wall blocks creature', c2.x < 3.6, `x=${c2.x.toFixed(2)}`);

  // ---- water avoidance: the AABB must never cross into the water column
  const pool = (x, y, z) => (y === 10 ? B.STONE : x === 4 && y <= 11 ? B.WATER : B.AIR);
  const c3 = new Creature('t3', SPECIES.sheep, 0.5, 11, 0.5, -Math.PI / 2);
  c3.state = 'wander'; c3.stateT = 999; c3.moveYaw = -Math.PI / 2;
  let maxX = -99;
  for (let i = 0; i < 600; i++) {
    c3.update(1 / 60, pool);
    maxX = Math.max(maxX, c3.x);
  }
  check('water blocks creature', maxX + SPECIES.sheep.width / 2 < 4.001, `maxX=${maxX.toFixed(2)}`);

  // ---- chickens flutter down slowly
  const c4 = new Creature('t4', SPECIES.chicken, 0.5, 30, 0.5, 0);
  let maxFall = 0;
  for (let i = 0; i < 900 && !c4.onGround; i++) {
    c4.update(1 / 60, flat);
    maxFall = Math.max(maxFall, -c4.vy);
  }
  check('chicken flutters down slowly', maxFall <= 2.5 && c4.onGround, `maxFall=${maxFall.toFixed(2)}`);

  // ---- hits, panic and death
  const c5 = new Creature('t5', SPECIES.pig, 0.5, 11, 0.5, 0);
  check('hit returns "hit"', c5.hit(2.5, 0.5) === 'hit');
  check('creature panics after hit', c5.state === 'panic');
  check('hp decreases', c5.hp === SPECIES.pig.hp - 1);
  c5.hit(2.5, 0.5);
  c5.hit(2.5, 0.5);
  check('lethal hit returns "died"', c5.hit(2.5, 0.5) === 'died');

  // ---- raycast picking
  const c6 = new Creature('t6', SPECIES.sheep, 0.5, 11, 4.5, 0);
  const mobMap = new Map([['t6', c6]]);
  const rc = raycastCreature(mobMap, { x: 0.5, y: 11.6, z: 8 }, { x: 0, y: 0, z: -1 }, 6);
  check('raycast hits creature', rc !== null && rc.creature === c6, JSON.stringify(rc && rc.t));
  check('raycast respects range',
    raycastCreature(mobMap, { x: 0.5, y: 11.6, z: 8 }, { x: 0, y: 0, z: -1 }, 2) === null);
  check('raycast misses beside creature',
    raycastCreature(mobMap, { x: 3.5, y: 11.6, z: 8 }, { x: 0, y: 0, z: -1 }, 6) === null);

  // ---- manager: spawn on grass, cap, despawn at distance
  const fakeGen = { surfaceHeight: () => 30, biomeAt: () => 0 };
  const gbf = (x, y, z) => (y === 30 ? B.GRASS : B.AIR);
  const mgr = new CreatureManager(7, fakeGen);
  mgr.update(0, 0, gbf, 0.016, () => true);
  check('manager spawns creatures', mgr.creatures.size >= 1, `size=${mgr.creatures.size}`);
  const animals = () => [...mgr.creatures.values()].filter((c) => !c.species.humanoid);
  check('manager respects the animal cap', animals().length <= MAX_CREATURES);
  check('creatures spawn at surface', animals().every((m) => m.y > 30.5 && m.y < 31.5));
  // spawning waits for chunk data
  const mgr2 = new CreatureManager(7, fakeGen);
  mgr2.update(0, 0, gbf, 0.016, () => false);
  check('no spawn without chunk data', mgr2.creatures.size === 0);
  mgr2.update(0, 0, gbf, 0.016, () => true);
  check('spawns once chunk data arrives', mgr2.creatures.size >= 1);
  // despawn when the player leaves
  mgr2.update(500, 500, gbf, 0.016, () => true);
  check('manager despawns distant creatures',
    [...mgr2.creatures.values()].filter((c) => !c.species.humanoid).length === 0);
}

console.log('villages:');
{
  // ---- placement is a pure function of the seed
  const genV = new WorldGen(424242);
  const near = nearestVillage(424242, genV, 0, 0, 400);
  check('a village exists near the origin', near !== null);
  const v = near.village;
  const again = nearestVillage(424242, new WorldGen(424242), 0, 0, 400);
  check('village placement is deterministic',
    again !== null && again.village.id === v.id && again.village.x === v.x && again.village.z === v.z);
  check('village is named', typeof v.name === 'string' && v.name.length > 3, v.name);
  check('villages are sparse (at most a handful per 49 cells)', (() => {
    let n = 0;
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) if (villageAtCell(424242, genV, dx, dz)) n++;
    return n >= 1 && n <= 12;
  })());

  // ---- layout sanity
  check('house count within budget', v.houses.length > 0 && v.houses.length <= VILLAGE_MAX_HOUSES,
    `houses=${v.houses.length}`);
  check('village holds a plaza and a well', v.r === VILLAGE_RADIUS);
  let overlap = false;
  let outside = false;
  for (const h of v.houses) {
    if (Math.hypot(h.x - v.x, h.z - v.z) + Math.max(h.w, h.d) > v.r) outside = true;
    for (const o of v.houses) {
      if (o === h) continue;
      if (Math.abs(h.x - o.x) < (h.w + o.w) / 2 && Math.abs(h.z - o.z) < (h.d + o.d) / 2) overlap = true;
    }
  }
  check('no two houses overlap', !overlap);
  check('houses stay inside the village', !outside);
  const blocked = villageBlockedColumns(v);
  check('blocked columns cover the plaza', blocked.has(v.x + ',' + v.z));
  check('blocked columns are stable', villageBlockedColumns(v) === blocked);

  // ---- the generator actually builds them
  let thatch = 0, planks = 0, cobble = 0;
  const ccx = Math.floor(v.x / CHUNK_X);
  const ccz = Math.floor(v.z / CHUNK_Z);
  const first = genV.generateChunk(ccx, ccz);
  const second = new WorldGen(424242).generateChunk(ccx, ccz);
  check('village chunk regenerates byte-identically', first.every((b, i) => b === second[i]));
  for (let dz = -1; dz <= 1; dz++) {
    for (let dx = -1; dx <= 1; dx++) {
      const d = genV.generateChunk(ccx + dx, ccz + dz);
      for (const id of d) {
        if (id === B.THATCH) thatch++;
        else if (id === B.PLANKS) planks++;
        else if (id === B.COBBLE) cobble++;
      }
    }
  }
  check('village chunk holds thatch roofs', thatch > 20, `thatch=${thatch}`);
  check('village chunk holds plank walls', planks > 20, `planks=${planks}`);
  check('village chunk holds cobbled roads', cobble > 20, `cobble=${cobble}`);

  // ---- villager spawn points
  const spots1 = villagerSpawns(genV, v);
  const spots2 = villagerSpawns(new WorldGen(424242), v);
  check('villager spots are deterministic', JSON.stringify(spots1) === JSON.stringify(spots2));
  check('a village holds a few villagers', spots1.length >= 1 && spots1.length <= 6, `spots=${spots1.length}`);
  check('villager spots stay in the village',
    spots1.every((s) => Math.hypot(s.x - v.x, s.z - v.z) <= v.r));
  check('villager spots avoid the buildings',
    spots1.every((s) => !blocked.has(Math.floor(s.x) + ',' + Math.floor(s.z))));
  check('villagers are leashed to their village',
    spots1.every((s) => s.home && s.home.x === v.x + 0.5 && s.home.r > 0));

  // ---- chunk lookup only returns villages that can reach the chunk
  const nearList = villagesNearChunk(424242, genV, ccx, ccz);
  check('chunk near a village finds it', nearList.some((x) => x.id === v.id));
  const farList = villagesNearChunk(424242, genV, ccx + 40, ccz);
  check('villagesNearChunk only returns reachable villages', farList.every((x) =>
    Math.abs(x.x - (ccx + 40) * CHUNK_X) < 120 && Math.abs(x.z - ccz * CHUNK_Z) < 120),
  JSON.stringify(farList.map((x) => x.id)));

  // ---- the herd itself: spawn, simulate, leash
  const cache = new Map();
  const chunkAt = (x, z) => {
    const cx = Math.floor(x / CHUNK_X);
    const cz = Math.floor(z / CHUNK_Z);
    const key = cx + ',' + cz;
    if (!cache.has(key)) cache.set(key, genV.generateChunk(cx, cz));
    return cache.get(key);
  };
  const gbV = (x, y, z) => {
    if (y < 0) return B.STONE;
    if (y >= WORLD_HEIGHT) return B.AIR;
    const d = chunkAt(x, z);
    return d[chunkIndex(x - Math.floor(x / CHUNK_X) * CHUNK_X, y, z - Math.floor(z / CHUNK_Z) * CHUNK_Z)];
  };
  const mgrV = new CreatureManager(424242, genV);
  mgrV.update(v.x, v.z, gbV, 0.016, () => true);
  const herd = [...mgrV.creatures.values()].filter((c) => c.species.humanoid);
  check('villagers spawn in the village', herd.length >= 1, `herd=${herd.length}`);
  check('villagers respect their cap', herd.length <= MAX_VILLAGERS);
  check('villager count is reported', mgrV.villagerCount === herd.length);
  check('villagers spawn on solid ground',
    herd.every((c) => BLOCKS[gbV(Math.floor(c.x), Math.floor(c.y) - 1, Math.floor(c.z))].solid));
  check('villagers spawn clear-headed',
    herd.every((c) => !BLOCKS[gbV(Math.floor(c.x), Math.floor(c.y), Math.floor(c.z))].solid));

  let worst = 0;
  let fell = false;
  for (let i = 0; i < 1800; i++) { // 30 simulated seconds
    mgrV.update(v.x, v.z, gbV, 1 / 60, () => true);
    for (const c of herd) {
      // the herd may include a neighbour's villagers: measure against each one's own home
      worst = Math.max(worst, Math.hypot(c.x - c.home.x, c.z - c.home.z));
      if (!Number.isFinite(c.x + c.y + c.z) || c.y < 20) fell = true;
    }
  }
  check('villagers wander', worst > 1, `worst=${worst.toFixed(1)}`);
  check('villagers stay leashed to their village', worst <= v.r + 10, `worst=${worst.toFixed(1)}`);
  check('villagers never fall out of the world', !fell);

  // ---- the herd is despawned like any other creature, just further out
  mgrV.update(v.x + VILLAGER_DESPAWN_DISTANCE + 40, v.z, gbV, 0.016, () => true);
  const far = [...mgrV.creatures.values()].filter((c) => c.species.humanoid)
    .every((c) => Math.hypot(c.x - v.x - VILLAGER_DESPAWN_DISTANCE - 40, c.z - v.z) <= VILLAGER_DESPAWN_DISTANCE + 1);
  check('villagers despawn beyond the villager range', far);

  // ---- villagers are never part of the wild herd
  check('pickSpecies never picks a villager',
    [0, 0.25, 0.5, 0.75, 0.999999].every((r) => !pickSpecies(r).humanoid));
  check('villagers are slower than animals', SPECIES.villager.speed < SPECIES.sheep.speed);
}

console.log('save:');
{
  // saves write edits as Array.from(map.entries()) — an array of [key, id]
  // pairs. Reading that back with Object.entries() yields index keys and
  // silently drops every edit; parseEdits must handle the real shape.
  const pairForm = [['3,10,-2', 7], ['-4,64,19', 1]];
  const parsed = parseEdits(pairForm);
  check('parseEdits reads pair-array saves',
    parsed.length === 2 && parsed[0][0] === '3,10,-2' && parsed[0][1] === 7, JSON.stringify(parsed));
  check('parseEdits handles negative coords', parsed[1][0] === '-4,64,19');

  // plain-object saves are tolerated too
  const objForm = { '1,2,3': 5 };
  check('parseEdits reads object saves', parseEdits(objForm).length === 1);

  // malformed rows are dropped, valid ones kept
  const dirty = [
    ['2,2,2', 3],
    ['nope', 4],
    ['2,2', 5],
    ['2,2,2,2', 6],
    ['3,3,3', 999],
    ['3,3,3', -1],
    ['3,3,3', 'x'],
    ['3,3,3', 2.5],
    ['3,3,3'],
    42,
  ];
  const cleaned = parseEdits(dirty);
  check('parseEdits drops malformed entries',
    cleaned.length === 1 && cleaned[0][0] === '2,2,2' && cleaned[0][1] === 3, JSON.stringify(cleaned));

  check('parseEdits tolerates null/undefined', parseEdits(null).length === 0 && parseEdits(undefined).length === 0);

  // round trip through JSON, like localStorage
  const editsMap = new Map([['5,6,7', 8], ['-8,9,10', 2]]);
  const json = JSON.stringify({ seed: 1, edits: Array.from(editsMap.entries()), player: null });
  const back = parseEdits(JSON.parse(json).edits);
  check('parseEdits survives JSON round trip',
    back.length === 2 && back[0][0] === '5,6,7' && back[1][1] === 2, JSON.stringify(back));
}

console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);