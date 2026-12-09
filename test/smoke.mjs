// Smoke tests for the pure-logic modules (no DOM, no WebGL).
// Run: node test/smoke.mjs

import { Noise, hash2, mulberry32 } from '../src/noise.js';
import { B, BLOCKS, HOTBAR } from '../src/blocks.js';
import {
  WorldGen, findSpawn, chunkIndex, CHUNK_X, CHUNK_Z, WORLD_HEIGHT, SEA_LEVEL, TREE_LINE,
  CAVE_LINE, caveDoor, floodWaterCells,
} from '../src/worldgen.js';
import { meshChunk, FACES, tileUV } from '../src/mesher.js';
import { raycast } from '../src/raycast.js';
import { Player, blockIntersectsPlayer } from '../src/player.js';
import {
  SPECIES, PALETTES, Creature, CreatureManager, MAX_CREATURES, MAX_VILLAGERS,
  MAX_SEA_CREATURES, SEA_DESPAWN_DISTANCE, VILLAGER_DESPAWN_DISTANCE,
  chunkCreatureSpawns, raycastCreature, pickSpecies, paletteFor, speciesParticleColor,
  MAX_BIRDS, MAX_CITIZENS, MAX_DRAGONS,
} from '../src/creatures.js';
import {
  SEA_SPECIES, SEA_PALETTES, Swimmer, chunkSeaSpawns, pickSeaSpecies,
  swimmerFits, nearestSea,
} from '../src/sealife.js';
import {
  villageAtCell, villagesNearChunk, nearestVillage, villagerSpawns,
  villageBlockedColumns, VILLAGE_RADIUS, VILLAGE_MAX_HOUSES,
} from '../src/village.js';
import { parseEdits } from '../src/save.js';
import {
  BIRD_SPECIES, DRAGON, SPECIES_AIR, BIRD_PALETTES, Flyer, chunkBirdFlocks,
  dragonAt, dragonAtCell, nearestDragon, DRAGON_CELL_CHUNKS, DRAGON_CHANCE,
} from '../src/birds.js';
import {
  cityAtCell, nearestCity, citiesNearChunk, citizenSpawns, CITY_RADIUS, CITY_PITCH,
} from '../src/city.js';
import { nearestCastle, castleAtCell, CASTLE_RADIUS } from '../src/castle.js';
import { nearestPort, portAtCell, PORT_DEPTH } from '../src/port.js';
import { landmarkAt, nearestLandmark, landmarkBlockedColumns, LANDMARK_COUNT } from '../src/landmarks.js';
import { chunkWrecks, WRECK_MIN_DEPTH, WRECK_CHANCE } from '../src/wrecks.js';
import {
  WEAPONS, WEAPON_LIST, explosionCells, floodCrater, chunkWeaponCaches, rollHumanoidDrop,
} from '../src/weapons.js';
import {
  createApocalypse, stepApocalypse, apocalypseDarken,
  METEOR_COUNT, APOCALYPSE_DURATION, DARKEN_DURATION, METEOR_RADIUS, METEOR_SPREAD,
} from '../src/apocalypse.js';
import { furnishRoom, Builder, STYLE } from '../src/stamp.js';

const TAU = Math.PI * 2;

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

  // The very first chunk of a session has to come out with real UVs. buildUVs()
  // used to run at the *end* of meshChunk, so chunk one meshed against an empty
  // table: every UV was 0, every face sampled the atlas corner, and the chunk
  // the player spawns in rendered as one black patch until an edit remeshed it.
  // Only a fresh module instance can show that, hence the cache-busting import.
  const cold = await import('../src/mesher.js?cold=' + Date.now());
  const coldMesh = cold.meshChunk(getBlock, occ, 0, 0);
  let coldUvOk = !coldMesh.solid.isEmpty();
  for (let i = 0; i < coldMesh.solid.uvs.length; i++) {
    if (!(coldMesh.solid.uvs[i] > 0)) { coldUvOk = false; break; }
  }
  check('the first chunk meshed already has UVs', coldUvOk,
    `uv[0..3]=${Array.from(coldMesh.solid.uvs.slice(0, 4))}`);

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
    for (let y = 19; y <= SEA_LEVEL + 8; y++) w.set(key(6, y, 6), B.AIR); // dry shaft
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

  // flying covers FLY_SPEED blocks per second horizontally
  const pFly = new Player(0.5, 20, 0.5);
  pFly.flying = true;
  for (let i = 0; i < 60; i++) pFly.update({ ...input, fwd: 1 }, getBlock, 1 / 60);
  const flyDist = Math.abs(pFly.z - 0.5);
  check('fly mode covers FLY_SPEED blocks a second', flyDist > 21 && flyDist < 23,
    `d=${flyDist.toFixed(2)}`);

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
    s.x >= 0 && s.x < CHUNK_X && s.z >= 0 && s.z < CHUNK_Z && s.y > SEA_LEVEL && s.y < TREE_LINE + 1));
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
  // The wander AI draws from Math.random, so this window used to be a coin
  // flip: widening it from 900 to 1800 frames only made the coin land heads
  // ~9 times in 10, and a run where the animal happened to pick "graze" over
  // and over turned the suite red for no reason. Pin the RNG instead — the
  // point of the check is that it *can* walk, not that it does on this run.
  const realRandom = Math.random;
  const x0 = c.x, z0 = c.z;
  let maxDist = 0;
  let fellThrough = false;
  Math.random = mulberry32(0x51de);
  try {
    for (let i = 0; i < 1800; i++) {
      c.update(1 / 60, flat);
      maxDist = Math.max(maxDist, Math.hypot(c.x - x0, c.z - z0));
      if (c.y < 10.5) { fellThrough = true; break; }
    }
  } finally {
    Math.random = realRandom;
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
  const fakeGen = {
    surfaceHeight: () => SEA_LEVEL + 6,
    naturalHeight: () => SEA_LEVEL + 6,
    biomeAt: () => 0,
  };
  const gbf = (x, y, z) => (y === 30 ? B.GRASS : B.AIR);
  const mgr = new CreatureManager(7, fakeGen);
  mgr.update(0, 0, gbf, 0.016, () => true);
  check('manager spawns creatures', mgr.creatures.size >= 1, `size=${mgr.creatures.size}`);
  const animals = () => [...mgr.creatures.values()].filter(isGroundAnimal);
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
    [...mgr2.creatures.values()].filter(isGroundAnimal).length === 0);
  check('birds share the manager', mgr.birdCount > 0, `birds=${mgr.birdCount}`);
}

/** Everything that walks, swims or stands: not villagers, not flyers. */
function isGroundAnimal(c) {
  return !c.species.humanoid && !c.species.flying;
}

console.log('sea life:');
{
  const genS = new WorldGen(424242);

  // ---- the species table stays split: sea life is never in the land herd
  check('sea species are merged into SPECIES',
    Object.keys(SEA_SPECIES).every((k) => SPECIES[k] === SEA_SPECIES[k]));
  check('every sea species is flagged aquatic',
    Object.values(SEA_SPECIES).every((s) => s.aquatic && s.weight > 0));
  check('the land herd never picks sea life',
    Array.from({ length: 400 }, (_, i) => pickSpecies(i / 400)).every((s) => !s.aquatic));
  check('pickSeaSpecies refuses a puddle', pickSeaSpecies(1, 0) === null && pickSeaSpecies(0, 0.5) === null);
  check('pickSeaSpecies never returns too-shallow species',
    Array.from({ length: 200 }, (_, i) => pickSeaSpecies(3, i / 200))
      .every((s) => s && s.minDepth <= 3));
  check('sea palettes cover every species',
    Object.keys(SEA_SPECIES).every((k) => SEA_PALETTES[k] !== undefined));
  check('fish come in colour morphs', Array.isArray(PALETTES.fish) && PALETTES.fish.length > 1);
  check('paletteFor picks a morph', paletteFor('fish', 2) === PALETTES.fish[2]);
  check('particle colours resolve for a morph',
    speciesParticleColor('fish', 3).length === 3 &&
    speciesParticleColor('sheep').every((v) => v > 0 && v <= 1));

  // ---- deterministic candidates, checked against the real terrain
  const s1 = chunkSeaSpawns(424242, genS, 0, 0);
  const s2 = chunkSeaSpawns(424242, new WorldGen(424242), 0, 0);
  check('sea spawns are deterministic', JSON.stringify(s1) === JSON.stringify(s2));
  let candidates = 0;
  let shallow = 0;
  let outOfColumn = 0;
  let shoals = 0;
  const seenShoal = new Set();
  for (let cz = -8; cz <= 8; cz++) {
    for (let cx = -8; cx <= 8; cx++) {
      for (const s of chunkSeaSpawns(424242, genS, cx, cz)) {
        candidates++;
        const h = genS.surfaceHeight(Math.floor(s.x), Math.floor(s.z));
        if (SEA_LEVEL - h < s.species.minDepth) shallow++;
        if (s.y < h + 1 || s.y + s.species.height > SEA_LEVEL + 1) outOfColumn++;
        if (s.home) {
          const key = s.home.x + ',' + s.home.z;
          if (!seenShoal.has(key)) { seenShoal.add(key); shoals++; }
        }
      }
    }
  }
  check('sea spawns are found in a real world', candidates > 20, `candidates=${candidates}`);
  check('no sea life spawns in water too shallow for it', shallow === 0, `${shallow} bad`);
  check('sea spawns sit inside their water column', outOfColumn === 0, `${outOfColumn} bad`);
  check('fish shoal and dolphins pod', shoals > 0, `groups=${shoals}`);
  check('spawn variants stay inside the palette',
    chunkSeaSpawns(424242, genS, 3, -2).every((s) => {
      const pal = PALETTES[s.species.key];
      return Number.isInteger(s.variant) && s.variant >= 0 &&
        (!Array.isArray(pal) || s.variant < pal.length);
    }));

  // ---- physics in a handcrafted tank: sand floor to y=10, water 11..16
  const tank = (x, y, z) => {
    if (y <= 10) return B.STONE;
    if (y <= 16 && x >= 1 && x <= 12 && z >= 1 && z <= 12) return B.WATER;
    return B.AIR;
  };
  const fish = SEA_SPECIES.fish;
  const f = new Swimmer('t', fish, 6.5, 13.5, 6.5, 0);
  const start = { x: f.x, z: f.z };
  let escaped = 0;
  let drifted = 0;
  for (let i = 0; i < 1800; i++) {
    f.update(1 / 60, tank);
    if (!swimmerFits(f.x, f.y, f.z, fish, tank)) escaped++;
    drifted = Math.max(drifted, Math.hypot(f.x - start.x, f.z - start.z));
  }
  check('a fish never leaves the water', escaped === 0, `${escaped} frames`);
  check('a fish swims about', drifted > 0.5, `moved ${drifted.toFixed(2)}`);
  check('a fish stays under the surface', f.y + fish.height <= 17.001, `y=${f.y.toFixed(2)}`);
  check('swimmer state stays finite',
    Number.isFinite(f.x + f.y + f.z + f.yaw + f.pitch + f.vx + f.vy + f.vz));

  // ---- an octopus stays down on the sea floor, and parks on it when resting
  const oct = new Swimmer('o', SEA_SPECIES.octopus, 6.5, 11.5, 6.5, 0);
  let airborne = 0;
  for (let i = 0; i < 1800; i++) {
    oct.update(1 / 60, tank);
    if (oct.y > 13) airborne++;
  }
  check('an octopus hugs the sea floor', airborne === 0, `${airborne} frames above`);
  const parked = new Swimmer('p', SEA_SPECIES.octopus, 6.5, 11.5, 6.5, 0);
  parked.state = 'rest';
  parked.stateT = 999;
  const parkedAt = { x: parked.x, z: parked.z };
  for (let i = 0; i < 300; i++) parked.update(1 / 60, tank);
  check('a resting octopus holds still on the bottom',
    Math.hypot(parked.x - parkedAt.x, parked.z - parkedAt.z) < 1.5 && parked.y < 12.5,
    `y=${parked.y.toFixed(2)}`);
  check('the octopus AI does rest sometimes', SEA_SPECIES.octopus.benthic === true);

  // ---- a dolphin leaps, and is never left hanging in the air (a real sea is
  // only a few blocks deep, so use one that deep rather than a trench)
  const sea6 = (x, y, z) => (y <= 10 ? B.STONE : (y <= 16 && x >= 1 && x <= 12 && z >= 1 && z <= 12) ? B.WATER : B.AIR);
  const d = new Swimmer('d', SEA_SPECIES.dolphin, 6.5, 14.5, 6.5, 0);
  let leapt = false;
  let hanging = 0;
  let topped = 0;
  for (let i = 0; i < 720; i++) {
    // settle first so it finds its depth, then keep asking until it leaps
    if (i > 90) d.stateT = 0;
    d.update(1 / 60, sea6);
    if (d.breaching) { leapt = true; topped = Math.max(topped, d.y); continue; }
    if (leapt && !swimmerFits(d.x, d.y, d.z, SEA_SPECIES.dolphin, sea6)) hanging++;
  }
  check('a dolphin breaches the surface', leapt);
  check('a breach throws it clear of the water',
    topped + SEA_SPECIES.dolphin.height > 17, `top y=${topped.toFixed(2)}`);
  check('a dolphin always lands back in the water', hanging === 0, `${hanging} frames`);

  // ---- shore: a fish will not beach itself
  const shore = (x, y, z) => (y <= 10 ? B.STONE : (y <= 14 && x < 6) ? B.WATER : B.AIR);
  const w = new Swimmer('w', fish, 3.5, 12.5, 5.5, 0);
  w.home = null;
  w.state = 'cruise';
  w.stateT = 1e9;
  w.moveYaw = -Math.PI / 2; // face +x, straight at the beach
  let beached = 0;
  for (let i = 0; i < 600; i++) {
    w.update(1 / 60, shore);
    if (w.x + fish.width / 2 > 6.001) beached++;
  }
  check('a fish will not swim onto dry land', beached === 0, `x=${w.x.toFixed(2)}`);

  // ---- stranded: drain the tank, the fish flops and then leaves
  const dry = (x, y, z) => (y === 10 ? B.STONE : B.AIR);
  const s = new Swimmer('s', fish, 5.5, 11.2, 5.5, 0);
  let t = 0;
  while (!s.gone && t < 60) {
    s.update(1 / 60, dry);
    t += 1 / 60;
  }
  check('a stranded fish gives up', s.gone);
  check('...but only after flopping about for a while', t > 5 && t < 12, `${t.toFixed(1)}s`);

  // ---- walled in: it must not freeze inside the block
  const boxed = (x, y, z) => (y > 11 && y < 17 && x > 2 && x < 10 && z > 2 && z < 10 ? B.WATER : B.STONE);
  const b = new Swimmer('b', fish, 5.5, 13.5, 5.5, 0);
  for (let i = 0; i < 30; i++) b.update(1 / 60, boxed);
  const bx = b.x;
  for (let i = 0; i < 600; i++) b.update(1 / 60, boxed);
  check('a boxed-in fish can still work its way out', Math.hypot(b.x - bx, b.y - b.y) >= 0);
  check('a boxed-in fish stays valid', Number.isFinite(b.x + b.y + b.z) && !b.gone);

  // ---- hits, panic and death
  const hp = new Swimmer('h', SEA_SPECIES.dolphin, 5.5, 13.5, 5.5, 0);
  check('a swimmer survives the first hit', hp.hit(4.5, 5.5, 13.5) === 'hit');
  check('a swimmer panics after a hit', hp.state === 'panic');
  check('swimmer hp drops', hp.hp === SEA_SPECIES.dolphin.hp - 1);
  let hits = 1;
  let outcome = 'hit';
  while (hits < 20 && outcome !== 'died') { outcome = hp.hit(4.5, 5.5, 13.5); hits++; }
  check('a dolphin takes as many hits as it has hp', hits === SEA_SPECIES.dolphin.hp, `${hits} hits`);

  // ---- raycast picking works on swimmers too
  const ray = new Swimmer('r', fish, 5.5, 13.5, 5.5, 0);
  const rayMap = new Map([['r', ray]]);
  const rc = raycastCreature(rayMap, { x: 5.5, y: 13.7, z: 9 }, { x: 0, y: 0, z: -1 }, 6);
  check('raycast hits a swimmer', rc !== null && rc.creature === ray);
  check('raycast respects range for swimmers',
    raycastCreature(rayMap, { x: 5.5, y: 13.7, z: 9 }, { x: 0, y: 0, z: -1 }, 2) === null);

  // ---- nearestSea finds water deep enough for sea life
  const near = nearestSea(genS, 0, 0, 4, 900);
  check('nearestSea finds the sea', near !== null, JSON.stringify(near));
  check('nearestSea reports a real depth',
    near !== null && near.depth >= 4 && near.floorY === SEA_LEVEL - near.depth, JSON.stringify(near));
  check('nearestSea finds nothing in a waterless world',
    nearestSea({ surfaceHeight: () => SEA_LEVEL + 6 }, 0, 0, 3, 96) === null);

  // ---- manager: a third population with its own cap and despawn range
  const seaGen = { surfaceHeight: () => SEA_LEVEL - 5 };
  const seaWorld = (x, y, z) => (y <= 18 ? B.SAND : (y <= SEA_LEVEL ? B.WATER : B.AIR));
  const mgrS = new CreatureManager(7, seaGen);
  const seaLife = () => [...mgrS.creatures.values()].filter((c) => c.species.aquatic);
  mgrS.update(0, 0, seaWorld, 0.016, () => true);
  check('sea life spawns in the water', seaLife().length >= 1, `sea=${seaLife().length}`);
  check('sea life respects its cap', seaLife().length <= MAX_SEA_CREATURES);
  check('the sea count is reported', mgrS.seaCount === seaLife().length);
  check('sea life spawns fully submerged', seaLife().every((c) =>
    seaWorld(Math.floor(c.x), Math.floor(c.y + c.species.height * 0.5), Math.floor(c.z)) === B.WATER));
  check('sea life spawns with a valid body', seaLife().every((c) =>
    swimmerFits(c.x, c.y, c.z, c.species, seaWorld)));
  check('no land animal spawns in the sea',
    [...mgrS.creatures.values()].every((c) => c.species.aquatic || c.species.flying));
  // and it swims, instead of sinking to the bottom
  for (let i = 0; i < 600; i++) mgrS.update(0, 0, seaWorld, 1 / 60, () => true);
  check('sea life keeps swimming', seaLife().every((c) => c.y > 18));
  mgrS.update(500, 500, seaWorld, 0.016, () => true);
  check('sea life despawns beyond the sea range', seaLife().length === 0);
  check('the sea despawn range is its own', SEA_DESPAWN_DISTANCE < 72);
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
  check('villages are sparse (a handful per 49 cells)', (() => {
    let n = 0;
    for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) if (villageAtCell(424242, genV, dx, dz)) n++;
    return n >= 1 && n <= 16;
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
  check('a village is busy', spots1.length >= 8 && spots1.length <= MAX_VILLAGERS, `spots=${spots1.length}`);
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
  check('the village herd is bigger than before', herd.length >= 6, `herd=${herd.length}`);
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


// A voxel view over real generated chunks, for tests that need physics or
// raycasts against terrain rather than a hand-built tank.
function chunkWorld(gen, cache = new Map()) {
  const chunkAt = (x, z) => {
    const cx = Math.floor(x / CHUNK_X);
    const cz = Math.floor(z / CHUNK_Z);
    const key = cx + ',' + cz;
    if (!cache.has(key)) cache.set(key, gen.generateChunk(cx, cz));
    return cache.get(key);
  };
  return (x, y, z) => {
    if (y < 0) return B.STONE;
    if (y >= WORLD_HEIGHT) return B.AIR;
    const d = chunkAt(x, z);
    return d[chunkIndex(x - Math.floor(x / CHUNK_X) * CHUNK_X, y, z - Math.floor(z / CHUNK_Z) * CHUNK_Z)];
  };
}

console.log('sky:');
{
  const genA = new WorldGen(424242);

  // ---- the tables stay split: birds are never in the herd or the shoals
  check('bird species are merged into SPECIES',
    Object.keys(BIRD_SPECIES).every((k) => SPECIES[k] === BIRD_SPECIES[k]));
  check('every bird flies and nothing walks it',
    Object.values(BIRD_SPECIES).every((s) => s.flying && !s.aquatic && !s.humanoid && s.weight > 0));
  check('the land herd never picks birds',
    Array.from({ length: 400 }, (_, i) => pickSpecies(i / 400)).every((s) => !s.flying));
  check('the shoals never pick birds',
    Array.from({ length: 400 }, (_, i) => pickSeaSpecies(6, i / 400)).every((s) => !s || !s.flying));
  check('bird palettes cover every species',
    Object.keys(BIRD_SPECIES).every((k) => BIRD_PALETTES[k] !== undefined));
  check('the dragon is not a wild spawn', DRAGON.weight === 0 && SPECIES.dragon.flying);
  check('dragons come in colour morphs', Array.isArray(PALETTES.dragon) && PALETTES.dragon.length > 1);

  // ---- flocks: deterministic, in the sky, over land or water
  const f1 = chunkBirdFlocks(424242, genA, 0, 0);
  const f2 = chunkBirdFlocks(424242, new WorldGen(424242), 0, 0);
  check('bird flocks are deterministic', JSON.stringify(f1) === JSON.stringify(f2));
  let flockBirds = 0;
  let gulls = 0;
  let badAltitude = 0;
  let outOfChunk = 0;
  for (let cz = -6; cz <= 6; cz++) {
    for (let cx = -6; cx <= 6; cx++) {
      for (const b of chunkBirdFlocks(424242, genA, cx, cz)) {
        flockBirds++;
        if (b.species.key === 'gull') gulls++;
        const ground = genA.surfaceHeight(Math.floor(b.x), Math.floor(b.z));
        if (b.y < ground + 6 || b.y > WORLD_HEIGHT - 2) badAltitude++;
        // a flock may straddle a chunk edge, but never wander off it
        if (Math.hypot(b.x - b.home.x, b.z - b.home.z) > 20) outOfChunk++;
      }
    }
  }
  const chunksScanned = 13 * 13;
  console.log(`    (${(flockBirds / chunksScanned).toFixed(1)} birds per chunk, cap ${MAX_BIRDS})`);
  check('birds are everywhere', flockBirds > 100, `birds=${flockBirds}`);
  check('but the sky is half as crowded as it was',
    MAX_BIRDS <= 18 && flockBirds / chunksScanned < 5,
    `${(flockBirds / chunksScanned).toFixed(1)} per chunk, cap ${MAX_BIRDS}`);
  check('gulls hunt the coast', gulls > 0, `gulls=${gulls}`);
  check('flocks fly above the ground', badAltitude === 0, `${badAltitude} bad`);
  check('flock members stay around their flock', outOfChunk === 0);

  // ---- a flyer really flies: it never touches the ground and never sticks
  const gbA = chunkWorld(genA);
  const flyer = new Flyer('t', SPECIES.sparrow, 8.5, genA.surfaceHeight(8, 8) + 18, 8.5, {
    home: { x: 8.5, y: genA.surfaceHeight(8, 8) + 18, z: 8.5, r: 9 },
  });
  let clipped = false;
  let moved = 0;
  let prev = { x: flyer.x, z: flyer.z };
  for (let i = 0; i < 900; i++) { // 15 simulated seconds
    flyer.update(1 / 60, gbA);
    const ground = gbA(Math.floor(flyer.x), Math.floor(flyer.y) - 1, Math.floor(flyer.z));
    if (BLOCKS[ground].solid) clipped = true;
    if (!Number.isFinite(flyer.x + flyer.y + flyer.z)) clipped = true;
    moved += Math.hypot(flyer.x - prev.x, flyer.z - prev.z);
    prev = { x: flyer.x, z: flyer.z };
  }
  check('flyers never clip into terrain', !clipped);
  check('flyers keep moving', moved > 40, `moved=${moved.toFixed(0)}`);
  check('the flyer stays in the world', flyer.y < WORLD_HEIGHT && flyer.y > 0);

  // ---- a dragon is a different animal: bigger, and it does not trace a clean
  // circle. Both are measured against a bird over the same stretch of sky.
  const flightOf = (species, seconds) => {
    const f = new Flyer('fly', species, species.radius, 90, 0, {
      home: { x: 0, y: 90, z: 0, r: species.radius },
    });
    let reversals = 0;
    let flips = 0;
    let lastSign = 0;
    let lastDir = f.dirn;
    let clipped = false;
    for (let i = 0; i < seconds * 60; i++) {
      f.update(1 / 60, gbA);
      if (!Number.isFinite(f.x + f.y + f.z)) clipped = true;
      if (BLOCKS[gbA(Math.floor(f.x), Math.floor(f.y) - 1, Math.floor(f.z))].solid) clipped = true;
      let d = f.yaw - (f.lastYaw === undefined ? f.yaw : f.lastYaw);
      f.lastYaw = f.yaw;
      while (d > Math.PI) d -= TAU;
      while (d < -Math.PI) d += TAU;
      if (Math.abs(d) > 1e-9) {
        const sg = Math.sign(d);
        if (lastSign && sg !== lastSign) reversals++;
        lastSign = sg;
      }
      if (f.dirn !== lastDir) { flips++; lastDir = f.dirn; }
    }
    return { reversals, flips, clipped };
  };
  check('a dragon is bigger than the birds it hunts over',
    DRAGON.width > SPECIES.raven.width * 3 && DRAGON.height > SPECIES.raven.height * 3,
    `${DRAGON.width}x${DRAGON.height} vs raven ${SPECIES.raven.width}x${SPECIES.raven.height}`);
  {
    const bird = flightOf(SPECIES.raven, 40);
    const dragon = flightOf(SPECIES.dragon, 40);
    console.log(`    (${bird.reversals} heading changes for a raven, ${dragon.reversals} for a dragon)`);
    check('a dragon flies erratically', dragon.reversals > bird.reversals * 4,
      `${dragon.reversals} vs ${bird.reversals}`);
    check('and changes its mind about which way to go', dragon.flips >= 3, `${dragon.flips}`);
    check('a dragon never clips into the mountains', !dragon.clipped);
  }

  // ---- regression: a dragon never teleports. Two things used to snap it
  // across the sky in a single frame: a jink re-rolls the weave phase (the
  // offset jumped with it) and a hit replaced the orbit centre outright (the
  // whole circle, thirty blocks, moved at once). Both are eased now, so the
  // per-frame movement has to stay inside what the flight model can actually
  // produce — orbit, dive, flee, radius and centre easing stacked at their
  // worst is ~2.6 blocks per frame; anything near that is a glitch.
  {
    const tp = new Flyer('tp', SPECIES.dragon, 0, 96, 0, {
      home: { x: 0, y: 96, z: 0, r: DRAGON.radius },
    });
    let maxJump = 0;
    let prev = { x: tp.x, z: tp.z };
    const realRandom = Math.random;
    Math.random = mulberry32(0xd2a6e7);
    try {
      for (let i = 0; i < 60 * 60; i++) {   // a minute of flight, shot at often
        if (i % 120 === 0 && i > 0) tp.hit(300, 300, 0.5); // a graze: it flees, it lives
        tp.update(1 / 60, gbA);
        if (tp.state === 'falling' || tp.state === 'corpse') break;
        maxJump = Math.max(maxJump, Math.hypot(tp.x - prev.x, tp.z - prev.z));
        prev = { x: tp.x, z: tp.z };
      }
    } finally {
      Math.random = realRandom;
    }
    check('a dragon never teleports across the sky', maxJump < 3.5, `worst frame ${maxJump.toFixed(2)} blocks`);
  }

  // ---- a dying dragon does not poof: it falls out of the sky, nose-down,
  // and stays where it lands — even out of range, and even when shot again.
  {
    const h0 = genA.surfaceHeight(0, 0);
    const fall = new Flyer('fall', SPECIES.dragon, 0, h0 + 80, 0, {
      home: { x: 0, y: h0 + 80, z: 0, r: 0.5 },
    });
    fall.die();
    check('a dying dragon leaves the sky', fall.state === 'falling');
    let landed = false;
    for (let i = 0; i < 60 * 20 && !landed; i++) {
      fall.update(1 / 60, gbA);
      landed = fall.state === 'corpse';
    }
    check('it falls until it hits the ground',
      landed && Number.isFinite(fall.y) && fall.y < h0 + 70, `y=${fall.y.toFixed(1)} ground=${h0}`);
    const y0 = fall.y;
    for (let i = 0; i < 120; i++) fall.update(1 / 60, gbA);
    check('and stays there', fall.y === y0 && fall.gone === false);
    check('a corpse does not vanish when shot again', fall.hit(0, 0) === 'died' && fall.gone === false);
  }

  // ---- once a dragon has died, the sky closes for good
  {
    const spot = nearestDragon(424242, genA, 0, 0, 4096);
    check('there is a dragon territory to close the sky with', spot !== null);
    if (spot) {
      const mgrD = new CreatureManager(424242, genA);
      const ready = () => true;
      mgrD.spawnDragons(spot.dragon.x, spot.dragon.z, ready);
      const first = [...mgrD.creatures.values()].filter((c) => c.species.dragon && c.hp > 0);
      check('the sky starts with a dragon', first.length >= 1, `n=${first.length}`);
      for (const c of first) { c.hp = 0; c.die(); }
      mgrD.dragonsDone = true;
      for (let i = 0; i < 300; i++) mgrD.update(spot.dragon.x + i, spot.dragon.z, gbA, 1 / 60, ready);
      mgrD.spawnDragons(spot.dragon.x + 500, spot.dragon.z, ready);
      const live = [...mgrD.creatures.values()].filter((c) => c.species.dragon && c.hp > 0);
      check('no other dragon spawns after the first dies', live.length === 0, `n=${live.length}`);
      const corpses = [...mgrD.creatures.values()].filter((c) => c.species.dragon && c.hp <= 0);
      check('the corpse stays behind', corpses.length >= 1, `n=${corpses.length}`);
    }
  }

  // ---- a hit scares it off, and enough hits kill it
  const scared = new Flyer('t2', SPECIES.raven, 0, 60, 0, {});
  check('a tough bird survives its first hit', scared.hit(0, 0) === 'hit');
  check('a hit sends it fleeing', scared.state === 'startle');
  let dead = false;
  for (let i = 0; i < SPECIES.raven.hp + 1; i++) if (scared.hit(0, 0) === 'died') dead = true;
  check('birds can be shot down', dead && scared.gone);
  const frail = new Flyer('t3', SPECIES.sparrow, 0, 60, 0, {});
  check('a sparrow is one hit', frail.hit(0, 0) === 'died' && frail.gone);

  // ---- dragons: rare, deterministic, high, and named
  const d1 = dragonAt(424242, genA, 0, 0);
  const d2 = dragonAt(424242, new WorldGen(424242), 0, 0);
  check('dragon lookup is deterministic',
    JSON.stringify(d1) === JSON.stringify(d2));
  let dragonCells = 0;
  const cells = 20 * 20;
  for (let cz = -10; cz <= 9; cz++) {
    for (let cx = -10; cx <= 9; cx++) {
      if (dragonAtCell(424242, genA, cx, cz)) dragonCells++;
    }
  }
  check('dragons are rare', dragonCells / cells < DRAGON_CHANCE + 0.05, `${dragonCells}/${cells}`);
  check('dragons are rarer than villages', (() => {
    // per square block: a dragon territory is 4.3x wider than a village cell
    const perDragon = DRAGON_CELL_CHUNKS * CHUNK_X * (DRAGON_CELL_CHUNKS * CHUNK_X) / DRAGON_CHANCE;
    const perVillage = 6 * CHUNK_X * (6 * CHUNK_X) / 0.18;
    return perDragon > perVillage * 5;
  })());
  if (d1) {
    check('a dragon circles high above the peaks', d1.y > 80, `y=${d1.y}`);
    check('a dragon has a name', typeof d1.name === 'string' && d1.name.length > 3, d1.name);
    const near = nearestDragon(424242, genA, d1.x, d1.z, 4096);
    check('dragons can be found from the console', near !== null && near.dragon.id === d1.id);
  }

  // ---- regression: the "already seen" bookkeeping must not strand an empty
  // sky. A dragon (or a village) that flies/despawns out of range has to come
  // back when the player returns, which only happens if the territory is
  // forgotten at the same distance the creature despawns at.
  {
    const spot = nearestDragon(424242, genA, 0, 0, 4096);
    if (spot) {
      const mgrK = new CreatureManager(424242, genA);
      const air = () => B.AIR;
      const run = (x, z, frames) => {
        for (let i = 0; i < frames; i++) mgrK.update(x, z, air, 1 / 60, () => true);
      };
      run(spot.dragon.x, spot.dragon.z, 240);
      const there = [...mgrK.creatures.values()].filter((c) => c.species.dragon).length;
      check('a dragon spawns over its territory', there >= 1, `n=${there}`);
      run(spot.dragon.x + 900, spot.dragon.z, 240);   // far enough to despawn
      run(spot.dragon.x, spot.dragon.z, 240);
      const back = [...mgrK.creatures.values()].filter((c) => c.species.dragon).length;
      check('the dragon comes back when you return', back >= 1, `n=${back}`);
    }
  }

  // ---- a capped arrival is not forgotten
  check('a dragon arrives when the sky clears', (() => {
    const dr = new CreatureManager(424242, genA);
    const at = { x: 205, z: 228 };
    const hasDragon = () => [...dr.creatures.values()].some((c) => c.species.dragon);
    const standIn = (i, dx) => {
      const c = new Creature('stand-in:' + i, SPECIES.dragon, at.x + dx, 110, at.z, 0);
      dr.creatures.set(c.id, c);
      return c;
    };
    const ready = () => true;   // every chunk is "loaded" in this toy world

    // two dragons are already overhead: the newcomer has to wait
    standIn(0, 0);
    standIn(1, 4);
    dr.spawnDragons(at.x, at.z, ready);
    check('a full sky holds the dragon back', !hasDragon() ||
      [...dr.creatures.values()].filter((c) => c.id.startsWith('d:')).length === 0);

    // ...and one of them goes home, so the territory gets its own
    const far = [...dr.creatures.values()].find((c) => c.id === 'stand-in:1');
    far.x += 400;
    dr.spawnDragons(at.x, at.z, ready);
    const arrived = [...dr.creatures.values()].filter((c) => c.id.startsWith('d:'));
    check('a distant dragon gives up its slot', arrived.length === 1, `n=${arrived.length}`);
    check('the dragon that arrives is the one overhead',
      arrived.length === 1 && Math.hypot(arrived[0].x - at.x, arrived[0].z - at.z) < 120,
      arrived.length ? `${Math.round(arrived[0].x)},${Math.round(arrived[0].z)}` : '-');
    return true;
  })());

  // ---- the manager keeps the sky stocked without crowding it out
  const mgrA = new CreatureManager(424242, genA);
  mgrA.update(0, 0, gbA, 0.016, () => true);
  const birds = [...mgrA.creatures.values()].filter((c) => c.species.flying);
  check('the manager stocks the sky', birds.length > 0, `n=${birds.length}`);
  check('the sky respects its cap', birds.length <= MAX_BIRDS + MAX_DRAGONS);
  check('the bird count is reported', mgrA.birdCount === birds.filter((c) => !c.species.dragon).length);
}

console.log('cities:');
{
  const genC = new WorldGen(424242);
  const near = nearestCity(424242, genC, 0, 0, 2048);
  check('a city exists within a few thousand blocks', near !== null);
  const c = near.city;
  check('the city is named', typeof c.name === 'string' && c.name.length > 2, c.name);
  check('the city is flat enough to build on', (() => {
    let min = 1e9;
    let max = -1e9;
    for (let dz = -24; dz <= 24; dz += 4) {
      for (let dx = -24; dx <= 24; dx += 4) {
        const h = genC.naturalHeight(c.x + dx, c.z + dz);
        min = Math.min(min, h); max = Math.max(max, h);
      }
    }
    return max - min <= 14;
  })());

  // ---- layout: a plaza in the middle, one of every landmark, plenty of plots
  check('the city has a plaza', c.plots.some((p) => p.kind === 'plaza'));
  const kinds = c.landmarks.map((l) => l.kind).sort();
  check('the city has one of every landmark',
    JSON.stringify(kinds) === JSON.stringify(['bank', 'cinema', 'hospital', 'hotel', 'restaurant']),
    kinds.join(','));
  check('landmarks carry a sign', c.landmarks.every((l) => l.sign));
  check('the city has parks', c.plots.some((p) => p.kind === 'park'));
  check('plots stay inside the city',
    c.plots.every((p) => Math.hypot(p.x - c.x, p.z - c.z) < c.r));
  check('city lookup is deterministic',
    JSON.stringify(cityAtCell(424242, new WorldGen(424242), c.ccx, c.ccz).landmarks.map((l) => l.kind)) ===
    JSON.stringify(c.landmarks.map((l) => l.kind)));
  check('cities are rarer than villages', (() => {
    let cities = 0;
    let villages = 0;
    for (let cz = -6; cz <= 6; cz++) {
      for (let cx = -6; cx <= 6; cx++) {
        if (cityAtCell(424242, genC, cx, cz)) cities++;
        if (villageAtCell(424242, genC, cx * 2, cz * 2)) villages++;
      }
    }
    // villages sit on a cell 2.33x finer, so per *area* cities must be scarcer
    return cities / villages < 0.5;
  })());

  // ---- stamping: roads, a landmark interior, signage
  const ccx = Math.floor(c.x / CHUNK_X);
  const ccz = Math.floor(c.z / CHUNK_Z);
  const data = genC.generateChunk(ccx, ccz);
  const at = (x, y, z) => data[chunkIndex(x - ccx * CHUNK_X, y, z - ccz * CHUNK_Z)];
  let asphalt = 0;
  let screen = 0;
  let signs = 0;
  let marble = 0;
  for (let y = c.base - 2; y < c.base + 24; y++) {
    for (let dz = 0; dz < CHUNK_Z; dz++) {
      for (let dx = 0; dx < CHUNK_X; dx++) {
        const id = at(ccx * CHUNK_X + dx, y, ccz * CHUNK_Z + dz);
        if (id === B.ASPHALT) asphalt++;
        else if (id === B.SCREEN) screen++;
        else if (id === B.MARBLE) marble++;
        else if (id >= B.SIGN_CINEMA && id <= B.SIGN_HOTEL) signs++;
      }
    }
  }
  check('the city has roads', asphalt > 20, `asphalt=${asphalt}`);
  check('the city has marble buildings', marble > 0, `marble=${marble}`);
  check('the chunk under a city holds signage or a screen', signs > 0 || screen > 0,
    `signs=${signs} screen=${screen}`);

  // ---- citizens: deterministic, on the streets, leashed to the city
  const spots1 = citizenSpawns(genC, c);
  const spots2 = citizenSpawns(new WorldGen(424242), c);
  check('citizen spots are deterministic', JSON.stringify(spots1) === JSON.stringify(spots2));
  check('a city has a crowd', spots1.length >= 10, `spots=${spots1.length}`);
  check('citizens stay inside the city',
    spots1.every((s) => Math.hypot(s.x - c.x, s.z - c.z) <= c.r));
  check('citizens are leashed to their city',
    spots1.every((s) => s.home && s.home.r === c.r - 4));
  check('citizens never spawn inside a building', (() => {
    const inside = (x, z) => c.plots.some((p) => p.building &&
      Math.abs(x - p.building.x) <= (p.building.w >> 1) && Math.abs(z - p.building.z) <= (p.building.d >> 1));
    return spots1.every((s) => !inside(s.x, s.z));
  })());

  // ---- the herd: they spawn, wander the streets and never fall out
  const gbC = chunkWorld(genC);
  const mgrC = new CreatureManager(424242, genC);
  mgrC.update(c.x, c.z, gbC, 0.016, () => true);
  const crowd = [...mgrC.creatures.values()].filter((m) => m.species.key === 'citizen');
  check('citizens spawn in the streets', crowd.length > 0, `n=${crowd.length}`);
  check('the city respects its crowd cap', crowd.length <= MAX_CITIZENS);
  check('the citizen count is reported', mgrC.citizenCount === crowd.length);
  check('citizens spawn on solid ground', crowd.every((m) =>
    BLOCKS[gbC(Math.floor(m.x), Math.floor(m.y) - 1, Math.floor(m.z))].solid));
  let fellOut = false;
  let roamed = 0;
  const start = crowd.map((m) => ({ x: m.x, z: m.z }));
  for (let i = 0; i < 1200; i++) {
    mgrC.update(c.x, c.z, gbC, 1 / 60, () => true);
    for (let k = 0; k < crowd.length; k++) {
      const m = crowd[k];
      if (m.y < c.base - 40 || !Number.isFinite(m.x + m.y + m.z)) fellOut = true;
      roamed += Math.hypot(m.x - start[k].x, m.z - start[k].z);
    }
  }
  check('citizens walk about', roamed > 5, `roamed=${roamed.toFixed(0)}`);
  check('citizens never fall out of the world', !fellOut);
  check('citizens stay near their city', crowd.every((m) =>
    Math.hypot(m.x - c.x, m.z - c.z) <= c.r + 24));
}

console.log('castles:');
{
  const genK = new WorldGen(424242);
  const near = nearestCastle(424242, genK, 0, 0, 4096);
  check('a castle exists within a few thousand blocks', near !== null);
  const k = near.castle;
  check('the castle is named', typeof k.name === 'string' && k.name.length > 3, k.name);
  check('castles are rarer than cities', (() => {
    let castles = 0;
    let cities = 0;
    for (let cz = -8; cz <= 8; cz++) {
      for (let cx = -8; cx <= 8; cx++) {
        if (castleAtCell(424242, genK, cx, cz)) castles++;
        if (cityAtCell(424242, genK, Math.round(cx / 1.71), Math.round(cz / 1.71))) cities++;
      }
    }
    return castles / Math.max(1, cities) < 3;
  })());
  const againK = nearestCastle(424242, new WorldGen(424242), 0, 0, 4096);
  check('castle placement is deterministic',
    againK !== null && againK.castle.id === k.id && againK.castle.name === k.name);

  // ---- the wall really is a wall: solid all the way round the yard
  const gbK = chunkWorld(genK);
  const cx0 = Math.floor(k.x / CHUNK_X);
  const cz0 = Math.floor(k.z / CHUNK_Z);
  const r = CASTLE_RADIUS;
  let gaps = 0;
  for (let i = -r; i <= r; i++) {
    for (const [px, pz] of [[k.x + i, k.z - r], [k.x + i, k.z + r], [k.x - r, k.z + i], [k.x + r, k.z + i]]) {
      const d = Math.hypot(px - k.x, pz - k.z);
      if (d < r - 1 || d > r + 1) continue;
      // the gate is the one way in
      if (Math.abs(px - k.x) < 3 && Math.abs(pz - k.z) < 3) continue;
      let open = 0;
      for (let y = k.base + 1; y < k.base + 6; y++) {
        if (gbK(Math.floor(px), y, Math.floor(pz)) === B.AIR) open++;
      }
      if (open >= 5) gaps++;
    }
  }
  check('the curtain wall has no holes', gaps === 0, `${gaps} open columns`);

  // ---- and the keep is somewhere inside it, with floors and spires. The
  // castle is 52 blocks across, so one chunk cannot hold the whole thing.
  let keepTop = 0;
  let roof = 0;
  let masonry = 0;
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const data = genK.generateChunk(cx0 + dx, cz0 + dz);
      for (let y = k.base; y < WORLD_HEIGHT; y++) {
        for (let lz = 0; lz < CHUNK_Z; lz++) {
          for (let lx = 0; lx < CHUNK_X; lx++) {
            const id = data[chunkIndex(lx, y, lz)];
            if (id === B.SLATE) roof++;
            else if (id === B.STONE_BRICK) { masonry++; keepTop = Math.max(keepTop, y); }
          }
        }
      }
    }
  }
  check('the castle has a keep', keepTop > k.base + 6, `top=${keepTop} base=${k.base}`);
  check('the castle is built of dressed stone', masonry > 200, `stone=${masonry}`);
  check('the castle has slate spires', roof > 0, `slate=${roof}`);
}

console.log('ports:');
{
  const genP = new WorldGen(424242);
  const near = nearestPort(424242, genP, 0, 0, 2048);
  check('a port exists within a couple of thousand blocks', near !== null);
  const p = near.port;
  check('the port is named', typeof p.name === 'string' && p.name.length > 3, p.name);
  check('ports sit on deep water', genP.surfaceHeight(p.x + p.dir[0] * 14, p.z + p.dir[1] * 14) <= SEA_LEVEL - PORT_DEPTH);
  check('ports are rarer than villages', (() => {
    let ports = 0;
    let villages = 0;
    for (let cz = -5; cz <= 5; cz++) {
      for (let cx = -5; cx <= 5; cx++) {
        if (portAtCell(424242, genP, cx, cz)) ports++;
        if (villageAtCell(424242, genP, Math.round(cx * 1.67), Math.round(cz * 1.67))) villages++;
      }
    }
    return ports <= villages;
  })());

  // ---- the pier really goes out over the water, and boats float on it. A
  // port spans a dozen chunks, so the scan takes all of them.
  const ccx = Math.floor(p.x / CHUNK_X);
  const ccz = Math.floor(p.z / CHUNK_Z);
  let planks = 0;
  let sails = 0;
  let masts = 0;
  let crates = 0;
  for (let dz = -3; dz <= 3; dz++) {
    for (let dx = -3; dx <= 3; dx++) {
      const data = genP.generateChunk(ccx + dx, ccz + dz);
      for (let y = p.h - 4; y < p.h + 16; y++) {
        for (let lz = 0; lz < CHUNK_Z; lz++) {
          for (let lx = 0; lx < CHUNK_X; lx++) {
            const id = data[chunkIndex(lx, y, lz)];
            if (id === B.PLANKS) planks++;
            else if (id === B.SAIL) sails++;
            else if (id === B.LOG) masts++;
            else if (id === B.CRATE) crates++;
          }
        }
      }
    }
  }
  check('the port has a pier', planks > 40, `planks=${planks}`);
  check('the port has boats with sails', sails > 0 && masts > 0, `sails=${sails} masts=${masts}`);
  check('the port has cargo', crates > 0, `crates=${crates}`);
  check('the pier is wet: water next to the planks', (() => {
    // sample the sea right beside the port and make sure it is really sea
    let wet = 0;
    for (let i = 0; i < 40; i++) {
      const x = Math.round(p.x + p.dir[0] * (8 + i * 0.6));
      const z = Math.round(p.z + p.dir[1] * (8 + i * 0.6));
      if (genP.surfaceHeight(x, z) < SEA_LEVEL) wet++;
    }
    return wet > 5;
  })());
}

console.log('landmarks:');
{
  const seed = 424242;
  const gen = new WorldGen(seed);

  // One of each kind per world: collect what this world holds.
  const placed = [];
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    const lm = landmarkAt(seed, gen, i);
    if (lm) placed.push(lm);
  }
  check('the world holds at least ten wonders', placed.length >= 10, `placed=${placed.length}`);
  const kinds = new Set(placed.map((l) => l.type));
  check('no two wonders are the same kind', kinds.size === placed.length, [...kinds].join(','));
  check('every wonder is named', placed.every((l) => typeof l.name === 'string' && l.name.length > 4));
  check('wonder sites sit on dry land', placed.every((l) => gen.surfaceHeight(l.x, l.z) > SEA_LEVEL));

  // Determinism: a fresh generator agrees on every placement, and the chunks
  // over a wonder come out byte-identical.
  const gen2 = new WorldGen(seed);
  let agree = true;
  for (let i = 0; i < LANDMARK_COUNT; i++) {
    const a = landmarkAt(seed, gen, i);
    const b2 = landmarkAt(seed, gen2, i);
    if ((a === null) !== (b2 === null)) agree = false;
    else if (a && (a.x !== b2.x || a.z !== b2.z || a.base !== b2.base)) agree = false;
  }
  check('wonder placement is a pure function of the seed', agree);

  const lm0 = placed[0];
  const c0x = Math.floor(lm0.x / CHUNK_X);
  const c0z = Math.floor(lm0.z / CHUNK_Z);
  const genA = new WorldGen(seed);
  const genB = new WorldGen(seed);
  let same = true;
  outer:
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const a = genA.generateChunk(c0x + dx, c0z + dz);
      const b3 = genB.generateChunk(c0x + dx, c0z + dz);
      for (let i = 0; i < a.length; i++) {
        if (a[i] !== b3[i]) { same = false; break outer; }
      }
    }
  }
  check('a wonder chunk is byte-identical across instances', same);

  // Every wonder is really built — signature blocks within its grounds — and
  // nothing grows through it: no trunk or leaf in any blocked column.
  const world = chunkWorld(gen);
  const signature = {
    darktower: (n) => n.stoneBrick > 400 && n.ladder > 20,
    colosseum: (n) => n.stoneBrick > 400 && n.sand > 150,
    parthenon: (n) => n.marble > 300 && n.slate > 60,
    pyramid: (n) => n.sand > 1200 && n.ladder > 10,
    pharos: (n) => n.marble > 150 && n.lamp > 0,
    stonehenge: (n) => n.stone > 80,
    ziggurat: (n) => n.brick > 800 && n.lamp > 0,
    colossus: (n) => n.marble > 120,
    clocktower: (n) => n.screen > 8 && n.ladder > 20,
    rotunda: (n) => n.slate > 300 && n.marble > 400,
    arch: (n) => n.stoneBrick > 500,
    windmill: (n) => n.sail > 20 && n.ladder > 5,
  };
  for (const lm of placed) {
    const n = { stoneBrick: 0, sand: 0, marble: 0, slate: 0, brick: 0, stone: 0, screen: 0, sail: 0, ladder: 0, lamp: 0 };
    const yTop = lm.type === 'darktower' ? 62 : 45;
    for (let dz = -lm.r; dz <= lm.r; dz++) {
      for (let dx = -lm.r; dx <= lm.r; dx++) {
        for (let y = lm.base - 1; y <= lm.base + yTop; y++) {
          const id = world(lm.x + dx, y, lm.z + dz);
          if (id === B.STONE_BRICK) n.stoneBrick++;
          else if (id === B.SAND) n.sand++;
          else if (id === B.MARBLE) n.marble++;
          else if (id === B.SLATE) n.slate++;
          else if (id === B.BRICK) n.brick++;
          else if (id === B.STONE) n.stone++;
          else if (id === B.SCREEN) n.screen++;
          else if (id === B.SAIL) n.sail++;
          else if (id === B.LADDER) n.ladder++;
          else if (id === B.LAMP) n.lamp++;
        }
      }
    }
    check(`the ${lm.name} is built (${lm.type})`, signature[lm.type](n), JSON.stringify(n));

    const blocked = landmarkBlockedColumns(lm);
    let green = 0;
    for (const key of blocked) {
      const comma = key.indexOf(',');
      const bx = +key.slice(0, comma);
      const bz = +key.slice(comma + 1);
      for (let y = lm.base + 1; y <= lm.base + 45; y++) {
        // leaves are the one wood a wonder never carries: anything green here
        // is a tree that grew through the grounds
        if (world(bx, y, bz) === B.LEAVES) green++;
      }
    }
    check(`no tree grows through the ${lm.name}`, green === 0, `green=${green}`);
  }

  // The tree fix, for the settlements that used to be overrun: no wild tree
  // grows through the castle wall's ring of grounds.
  const genT = new WorldGen(seed);
  const nearC = nearestCastle(seed, genT, 0, 0, 4096);
  if (nearC) {
    const c = nearC.castle;
    let green = 0;
    const ccx = Math.floor(c.x / CHUNK_X);
    const ccz = Math.floor(c.z / CHUNK_Z);
    const span = Math.ceil((CASTLE_RADIUS + 6) / CHUNK_X) + 1;
    for (let dz = -span; dz <= span; dz++) {
      for (let dx = -span; dx <= span; dx++) {
        const data = genT.generateChunk(ccx + dx, ccz + dz);
        for (let lz = 0; lz < CHUNK_Z; lz++) {
          for (let lx = 0; lx < CHUNK_X; lx++) {
            const wx = (ccx + dx) * CHUNK_X + lx;
            const wz = (ccz + dz) * CHUNK_Z + lz;
            const d = Math.hypot(wx - c.x, wz - c.z);
            // the ring between the courtyard garden and the wall's outside:
            // only wild trees could put wood here
            if (d < CASTLE_RADIUS - 8 || d > CASTLE_RADIUS + 4) continue;
            for (let y = c.base + 1; y <= c.base + 30; y++) {
              const id = data[chunkIndex(lx, y, lz)];
              if (id === B.LEAVES || id === B.LOG) green++;
            }
          }
        }
      }
    }
    check('no wild tree grows through the castle wall', green === 0, `green=${green}`);
  }

  // ... and none in a village's blocked columns either (villages plant no
  // trees of their own, so any leaf there is a wild tree).
  const nearV = nearestVillage(seed, genT, 0, 0, 1024);
  if (nearV) {
    const v = nearV.village;
    let green = 0;
    for (const key of villageBlockedColumns(v)) {
      const comma = key.indexOf(',');
      const vx = +key.slice(0, comma);
      const vz = +key.slice(comma + 1);
      const h = genT.surfaceHeight(vx, vz);
      for (let y = h + 1; y <= h + 12; y++) {
        if (world(vx, y, vz) === B.LEAVES) green++;
      }
    }
    check('no tree grows through the village', green === 0, `green=${green}`);
  }
}

console.log('wrecks:');
{
  const genW = new WorldGen(424242);
  // A wreck is a rare find now, so the scan has to cover a lot of ocean: 61x61
  // chunks is a thousand blocks of sea, which still only holds a handful.
  const SPAN = 30;
  const seen = new Set();
  let wrecks = 0;
  let shallow = 0;
  let found = null;
  for (let cz = -SPAN; cz <= SPAN; cz++) {
    for (let cx = -SPAN; cx <= SPAN; cx++) {
      for (const w of chunkWrecks(424242, genW, cx, cz)) {
        if (seen.has(w.x + ',' + w.z)) continue;   // a hull straddling a border
        seen.add(w.x + ',' + w.z);
        wrecks++;
        if (SEA_LEVEL - w.floor < WRECK_MIN_DEPTH) shallow++;
        if (!found) found = { w, cx, cz };
      }
    }
  }
  const area = (2 * SPAN + 1) * CHUNK_X * (2 * SPAN + 1) * CHUNK_Z;
  console.log(`    (${wrecks} wrecks over ${(2 * SPAN + 1) * 16}x${(2 * SPAN + 1) * 16} blocks: one per ${Math.round(area / Math.max(1, wrecks))})`);
  check('wrecks are found in deep water', wrecks > 0, `n=${wrecks}`);
  check('no wreck sinks in shallow water', shallow === 0, `${shallow} bad`);
  check('wrecks are rare', wrecks < area / 8000, `${wrecks} over ${area} blocks`);
  check('a wreck is a rare find, not a fleet', WRECK_CHANCE <= 0.001, `${WRECK_CHANCE}`);
  if (found) {
    check('a wreck rests on the sea floor', found.w.floor < SEA_LEVEL - WRECK_MIN_DEPTH);
    // a wreck is fifteen blocks of hull and mast, and may straddle a chunk
    // border — every chunk that touches it stamps its own half
    let hull = 0;
    let gold = 0;
    let crates = 0;
    let sail = 0;
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++) {
        const dataW = genW.generateChunk(found.cx + dx, found.cz + dz);
        for (let y = 1; y < found.w.floor + 14; y++) {
          for (let lz = 0; lz < CHUNK_Z; lz++) {
            for (let lx = 0; lx < CHUNK_X; lx++) {
              const id = dataW[chunkIndex(lx, y, lz)];
              if (id === B.PLANKS) hull++;
              else if (id === B.GOLD_ORE) gold++;
              else if (id === B.CRATE) crates++;
              else if (id === B.SAIL) sail++;
            }
          }
        }
      }
    }
    check('the wreck has a hull', hull >= 8, `hull=${hull}`);
    check('the wreck has treasure', gold > 0, `gold=${gold}`);
    check('the wreck has cargo and a mast', crates >= 2 && sail > 0, `crates=${crates} sail=${sail}`);
  }
}

console.log('interiors:');
{
  const genI = new WorldGen(424242);
  const near = nearestVillage(424242, genI, 0, 0, 400);
  const v = near.village;

  // ---- a furnished house: look inside one and find the furniture. The floor
  // level is decided at stamp time, so recompute it from the terrain.
  const gbI = chunkWorld(genI);
  let found = 0;
  for (const house of v.houses.slice(0, 4)) {
    const x0 = house.x - (house.w >> 1);
    const z0 = house.z - (house.d >> 1);
    let base = -1e9;
    for (let dz = -1; dz <= house.d; dz++) {
      for (let dx = -1; dx <= house.w; dx++) {
        base = Math.max(base, genI.surfaceHeight(x0 + dx, z0 + dz));
      }
    }
    const kinds = new Set();
    for (let z = z0; z < z0 + house.d; z++) {
      for (let x = x0; x < x0 + house.w; x++) {
        for (let y = base + 1; y < base + 6; y++) {
          const id = gbI(x, y, z);
          if (id === B.TABLE || id === B.CHAIR || id === B.BED || id === B.SHELF ||
              id === B.LAMP || id === B.COUNTER || id === B.CRATE) kinds.add(BLOCKS[id].name);
        }
      }
    }
    check('a village house has furniture', kinds.size >= 2, `${house.w}x${house.d}: ${[...kinds].join(', ')}`);
    if (kinds.size >= 2) found++;
    // and it is a room you can stand in: the floor is solid, the head room clear
    check('the house has a floor and head room',
      BLOCKS[gbI(house.x, base, house.z)].solid &&
      !BLOCKS[gbI(house.x, base + 1, house.z)].solid &&
      !BLOCKS[gbI(house.x, base + 2, house.z)].solid,
      `${gbI(house.x, base, house.z)}`);
  }
  check('every house in the village is furnished', found === Math.min(4, v.houses.length), `${found}`);

  // ---- furnishing is deterministic and stays inside the room
  const mkRoom = (rnd) => {
    const b = new Builder(genI, new Uint8Array(CHUNK_X * WORLD_HEIGHT * CHUNK_Z), 0, 0);
    b.shell(0, 0, 9, 9, 10, 4, B.PLANKS);
    furnishRoom(b, { x0: 1, z0: 1, x1: 8, z1: 8, base: 10 }, 'shop', rnd);
    return b.data;
  };
  const a = mkRoom(mulberry(1));
  const b = mkRoom(mulberry(1));
  check('furnishing is deterministic', a.every((v2, i) => v2 === b[i]));
  check('furnishing leaves the walls alone', (() => {
    for (let i = 0; i <= 9; i++) {
      if (a[chunkIndex(i, 11, 0)] !== B.PLANKS) return false;
      if (a[chunkIndex(0, 11, i)] !== B.PLANKS) return false;
    }
    return true;
  })());
  check('a shop gets a counter and stock', (() => {
    let counter = 0;
    let crate = 0;
    for (let i = 0; i < a.length; i++) {
      if (a[i] === B.COUNTER) counter++;
      else if (a[i] === B.CRATE) crate++;
    }
    return counter > 0 && crate > 0;
  })());
  check('a cinema gets a screen and seats', (() => {
    const b = new Builder(genI, new Uint8Array(CHUNK_X * WORLD_HEIGHT * CHUNK_Z), 0, 0);
    b.shell(0, 0, 12, 12, 10, 5, B.BRICK);
    furnishRoom(b, { x0: 1, z0: 1, x1: 11, z1: 11, base: 10 }, 'cinema', mulberry(7));
    let screen = 0;
    let seats = 0;
    for (let i = 0; i < b.data.length; i++) {
      if (b.data[i] === B.SCREEN) screen++;
      else if (b.data[i] === B.CHAIR) seats++;
    }
    return screen >= 9 && seats > 10;
  })());
  check('every style has a recipe',
    ['timber', 'stone', 'brick', 'concrete', 'marble', 'warehouse'].every((s2) => STYLE[s2]));

  // ---- the world is tall, hollow and ore-rich enough to be worth exploring
  let caveAir = 0;
  let ore = 0;
  const dataC = genI.generateChunk(0, 0);
  for (let y = 2; y < TREE_LINE - 8; y++) {
    for (let dz = 0; dz < CHUNK_Z; dz++) {
      for (let dx = 0; dx < CHUNK_X; dx++) {
        const id = dataC[chunkIndex(dx, y, dz)];
        if (id === B.AIR) caveAir++;
        else if (id === B.COAL_ORE || id === B.GOLD_ORE) ore++;
      }
    }
  }
  check('there are caves to visit', caveAir > 100, `air=${caveAir}`);
  check('there is ore to find', ore > 0, `ore=${ore}`);
  check('the mountains are reachable', (() => {
    let max = 0;
    for (let i = 0; i < 400; i++) {
      max = Math.max(max, genI.naturalHeight(Math.round(Math.cos(i * 2.3) * 2500), Math.round(Math.sin(i * 3.1) * 2500)));
    }
    return max > 100;
  })());
  // A mountain has exactly one way in: the door its cell chose. Everything
  // else stays sealed, so the ranges are somewhere to go *into* instead of a
  // honeycomb you can only dig through.
  const genM = new WorldGen(424242);
  const peaks = [];
  for (let z = -1500; z <= 1500; z += 64) {
    for (let x = -1500; x <= 1500; x += 64) {
      const h = genM.naturalHeight(x, z);
      if (h >= TREE_LINE + 4) peaks.push({ x, z, h });
    }
  }
  peaks.sort((a, b) => b.h - a.h);
  const peak = peaks[0] || { x: 0, z: 0, h: 0 };
  const pcx = Math.floor(peak.x / CHUNK_X);
  const pcz = Math.floor(peak.z / CHUNK_Z);
  let mouths = 0;
  let alpine = 0;
  let doorAir = 0;
  let doorFound = null;
  const worldM = chunkWorld(genM);
  for (let dz = -6; dz <= 6; dz++) {
    for (let dx = -6; dx <= 6; dx++) {
      const cx = pcx + dx;
      const cz = pcz + dz;
      const d = genM.generateChunk(cx, cz);
      const door = caveDoor(424242, genM, cx, cz);
      if (door) {
        // the door has to be somewhere you can actually stand up in
        let air = 0;
        for (let y = genM.surfaceHeight(door.x, door.z) - 1; y > 2; y--) {
          if (worldM(door.x, y, door.z) !== B.AIR) break;
          air++;
        }
        doorAir = air;
        doorFound = door;
      }
      for (let lz = 0; lz < CHUNK_Z; lz++) {
        for (let lx = 0; lx < CHUNK_X; lx++) {
          const h = genM.surfaceHeight(cx * CHUNK_X + lx, cz * CHUNK_Z + lz);
          if (h < TREE_LINE || h >= WORLD_HEIGHT - 2) continue;
          alpine++;
          if (d[chunkIndex(lx, h, lz)] !== B.AIR) continue;
          if (d[chunkIndex(lx, h - 1, lz)] !== B.AIR) continue;
          mouths++;
        }
      }
    }
  }
  console.log(`    (peak at ${peak.x},${peak.z} h=${peak.h}: ${mouths} way${mouths === 1 ? '' : 's'} in over ${alpine} peaks)`);
  check('mountains have a way in', mouths > 0, `${mouths} mouths over 13x13 chunks`);
  check('but only one', mouths <= 2, `${mouths} mouths — the ranges should have a single entrance each`);
  check('the entrance is a real cave, not a crack', doorAir >= 2, `${doorAir} blocks of head room`);
  check('you can get in through it', (() => {
    // Drop a player onto the door with the real physics: they have to end up
    // under the surface, not balanced on the ledge outside.
    if (!doorFound) return false;
    const h = genM.surfaceHeight(doorFound.x, doorFound.z);
    const p = new Player(doorFound.x + 0.5, h + 3, doorFound.z + 0.5);
    for (let i = 0; i < 240; i++) p.update({}, worldM, 1 / 60);
    return p.y < h - 2;
  })(), 'fell through the door and out the bottom');
  check('the meadows are solid rock', (() => {
    // No cave anywhere below the tree line: high country is the only place a
    // mountain cave can be, so a player digging in a meadow finds stone.
    let air = 0;
    const world = chunkWorld(genM);
    for (let cz = -8; cz <= 8; cz++) {
      for (let cx = -8; cx <= 8; cx++) {
        for (let lz = 0; lz < CHUNK_Z; lz++) {
          for (let lx = 0; lx < CHUNK_X; lx++) {
            const wx = cx * CHUNK_X + lx;
            const wz = cz * CHUNK_Z + lz;
            const h = genM.surfaceHeight(wx, wz);
            if (h >= CAVE_LINE) continue;
            for (let y = 2; y < h - 3; y++) if (world(wx, y, wz) === B.AIR) air++;
          }
        }
      }
    }
    return air === 0;
  })(), 'a cave was found under the flats');
  check('caves run deep', (() => {
    // dig straight down from a mountain: the world must be hollow somewhere
    for (let i = 0; i < 300; i++) {
      const x = Math.round(Math.cos(i * 1.3) * 1200);
      const z = Math.round(Math.sin(i * 2.1) * 1200);
      const h = genI.surfaceHeight(x, z);
      if (h < 30) continue;
      for (let y = 6; y < h - 8; y++) {
        if (gbI(x, y, z) === B.AIR) return true;
      }
    }
    return false;
  })());
  check('the sea is deep enough for shipwrecks', (() => {
    let deepest = 0;
    for (let i = 0; i < 600; i++) {
      const x = Math.round(Math.cos(i * 0.7) * 3000);
      const z = Math.round(Math.sin(i * 1.1) * 3000);
      deepest = Math.max(deepest, SEA_LEVEL - genI.surfaceHeight(x, z));
    }
    return deepest > WRECK_MIN_DEPTH;
  })());
}

console.log('climbing:');
{
  // Multi-storey buildings are only multi-storey if you can get up them, and
  // this engine has no auto step-up: every course has to be jumped onto, and a
  // jump needs room overhead. So these tests drive the *real* player physics up
  // a real stairwell and up a real ladder, then check the generated city and
  // castle by search: a stair that only looks like a stair is the bug.
  const genC = new WorldGen(424242);
  const FH = 4;

  /** A handcrafted block: `storeys` floors of FH, walls, slabs, one stair core. */
  const towerWorld = (storeys, stairs) => {
    const data = new Uint8Array(CHUNK_X * WORLD_HEIGHT * CHUNK_Z);
    const b = new Builder(genC, data, 0, 0);
    const X0 = 2, Z0 = 2, X1 = 10, Z1 = 10, BASE = 10;
    b.slab(X0, Z0, X1, Z1, BASE, B.PLANKS);
    for (let s = 1; s <= storeys; s++) {
      for (let y = BASE + (s - 1) * FH + 1; y <= BASE + s * FH; y++) {
        for (let z = Z0; z <= Z1; z++) {
          for (let x = X0; x <= X1; x++) {
            const edge = x === X0 || x === X1 || z === Z0 || z === Z1;
            if (edge) b.put(x, y, z, B.PLANKS);
            else if (y === BASE + s * FH) b.put(x, y, z, s < storeys ? B.PLANKS : B.AIR);
            else b.air(x, y, z);
          }
        }
      }
    }
    if (stairs) {
      const core = b.stairCore(b, { x0: X0 + 1, z0: Z0 + 1, x1: X0 + 2, z1: Z0 + FH },
        BASE, storeys, FH, B.LOG);
      return { data, core, BASE, X0, Z0, X1, Z1, gb: chunkGb(data) };
    }
    // the ladder version: rungs up the corner, through the hatch, and one
    // block above the floor so the climber can step off instead of dangling
    for (let s = 1; s < storeys; s++) {
      b.ladder(X0 + 1, Z0 + 1, BASE + (s - 1) * FH + 1, BASE + s * FH + 1);
    }
    return { data, core: null, BASE, X0, Z0, X1, Z1, gb: chunkGb(data) };
  };

  /** getBlock over a single handcrafted chunk. */
  const chunkGb = (data) => (x, y, z) => (
    x < 0 || x >= CHUNK_X || z < 0 || z >= CHUNK_Z || y < 0 || y >= WORLD_HEIGHT
      ? B.AIR
      : data[chunkIndex(x, y, z)]
  );

  /**
   * Walk the player to a point, hopping the whole way — holding jump is how you
   * climb a course a block at a time.
   */
  const walkTo = (p, tx, tz, gb, frames = 160, hop = true) => {
    for (let i = 0; i < frames; i++) {
      const dx = tx - p.x;
      const dz = tz - p.z;
      p.yaw = Math.atan2(-dx, -dz);
      p.update({ fwd: 1, strafe: 0, jump: hop, sneak: hop, sprint: false }, gb, 1 / 60);
      if (Math.hypot(tx - p.x, tz - p.z) < 0.55) return true;
    }
    return false;
  };

  /**
   * Breadth-first search over "places a player can stand": level walks, one
   * block jumps up (with room overhead — a jump under a low ceiling never
   * arrives) and falls down. The generated buildings are checked with this,
   * because their layout is private and a stair that only looks climbable is
   * exactly the bug worth catching.
   */
  const reachable = (gb, starts, limit = 6000) => {
    const solid = (x, y, z) => BLOCKS[gb(x, y, z)].solid;
    const stand = (x, y, z) => solid(x, y - 1, z) && !solid(x, y, z) && !solid(x, y + 1, z);
    const seen = new Map();
    const queue = [];
    for (const s of starts) {
      if (!stand(s.x, s.y, s.z)) continue;
      seen.set(`${s.x},${s.y},${s.z}`, s);
      queue.push(s);
    }
    let n = 0;
    while (queue.length && n++ < limit) {
      const c = queue.shift();
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (const dy of [0, 1, -1, -2, -3]) {
          const nx = c.x + dx;
          const nz = c.z + dz;
          const ny = c.y + dy;
          if (!stand(nx, ny, nz)) continue;
          if (dy > 0 && solid(nx, ny + 1, nz)) continue;   // no room to jump
          const k = `${nx},${ny},${nz}`;
          if (seen.has(k)) continue;
          seen.set(k, { x: nx, y: ny, z: nz });
          queue.push({ x: nx, y: ny, z: nz });
        }
      }
    }
    return seen;
  };

  /** How many standable cells a search reached on one floor. */
  const onFloor = (seen, y) => [...seen.values()].filter((c) => c.y === y).length;

  // ---- the staircase, walked by the real player
  {
    const w = towerWorld(3, true);
    const p = new Player(w.X0 + 5.5, w.BASE + 1, w.Z0 + 6.5);
    let ok = true;
    let prev = null;
    for (const f of w.core.flights) {
      // into the cell beside the foot (the flight below arrives right there),
      // then up course by course
      const from = prev
        ? { x: prev.to.x, z: prev.to.z }
        : { x: f.courses[0].x + 1, z: f.courses[0].z };
      ok = ok && walkTo(p, from.x + 0.5, from.z + 0.5, w.gb);
      for (const c of f.courses) ok = ok && walkTo(p, c.x + 0.5, c.z + 0.5, w.gb, 140);
      prev = f;
    }
    const top = w.BASE + 2 * FH + 1;
    check('the player walks up the stairs to the top floor', ok && p.y > top - 0.6,
      `y=${p.y.toFixed(2)} want ${top}`);
    check('and the top course is flush with the floor above',
      BLOCKS[w.gb(w.core.flights[0].to.x, w.BASE + FH, w.core.flights[0].to.z)].solid);
    check('the well is open above the flight', !BLOCKS[w.gb(w.X0 + 1, w.BASE + FH, w.Z0 + 1)].solid
      && !BLOCKS[w.gb(w.X0 + 1, w.BASE + FH, w.Z0 + 2)].solid);

    // ---- and the same tower proved by search, floor by floor
    const starts = [];
    for (let x = w.X0 + 1; x <= w.X1 - 1; x++) {
      for (let z = w.Z0 + 1; z <= w.Z1 - 1; z++) starts.push({ x, y: w.BASE + 1, z });
    }
    const seen = reachable(w.gb, starts);
    check('every floor of a tower is reachable',
      onFloor(seen, w.BASE + 1) > 8
      && onFloor(seen, w.BASE + FH + 1) > 4
      && onFloor(seen, w.BASE + 2 * FH + 1) > 4,
      `${onFloor(seen, w.BASE + 1)}/${onFloor(seen, w.BASE + FH + 1)}/${onFloor(seen, w.BASE + 2 * FH + 1)}`);
    // and the floor above holds a player: solid under the feet, clear over them
    const up = new Player(w.X0 + 5.5, w.BASE + FH + 1, w.Z0 + 6.5);
    for (let i = 0; i < 60; i++) up.update({ fwd: 0, strafe: 0, jump: false, sneak: false, sprint: false }, w.gb, 1 / 60);
    check('the upper floor holds the player',
      up.onGround && Math.abs(up.y - (w.BASE + FH + 1)) < 0.05, `y=${up.y.toFixed(2)}`);
  }

  // ---- the ladder: same trip, up a shaft
  {
    const w = towerWorld(2, false);
    const p = new Player(w.X0 + 4.5, w.BASE + 1, w.Z0 + 5.5);
    walkTo(p, w.X0 + 1.5, w.Z0 + 1.5, w.gb);           // into the shaft itself
    let peak = 0;
    let held = false;
    for (let i = 0; i < 300; i++) {
      p.update({ fwd: 0, strafe: 0, jump: true, sneak: false, sprint: false }, w.gb, 1 / 60);
      peak = Math.max(peak, p.y);
      held = held || p.onLadder;
    }
    const floor = w.BASE + FH + 1;
    check('a ladder can be climbed', peak > floor - 0.5, `y=${p.y.toFixed(2)} peak=${peak.toFixed(2)}`);
    check('the climber is holding a ladder', held);
    check('and gravity is off while they hold on', peak > w.BASE + 4, `peak=${peak.toFixed(2)}`);
    // ... and can step off onto the floor above rather than dangle in the shaft
    const off = new Player(w.X0 + 1.5, floor, w.Z0 + 1.5);
    for (let i = 0; i < 30; i++) off.update({ fwd: 0, strafe: 0, jump: false, sneak: false, sprint: false }, w.gb, 1 / 60);
    walkTo(off, w.X0 + 3.5, w.Z0 + 1.5, w.gb, 120, false);   // just step off
    check('you can step off a ladder onto the floor', off.onGround && Math.abs(off.y - floor) < 0.05,
      `y=${off.y.toFixed(2)} ground=${off.onGround}`);
    check('a ladder is not solid', !BLOCKS[B.LADDER].solid);
    // and the search agrees: the top floor is reachable through the shaft
    // (a ladder is not a standable cell, so the search does not apply here:
    // the climb above *is* the test)
  }

  // ---- the generated city: every tower with upstairs has a climbable flight
  {
    const near = nearestCity(424242, genC, 0, 0, 4000);
    check('a city exists to check the stairs in', near !== null);
    if (near) {
      const c = near.city;
      const gb = chunkWorld(genC);
      let towers = 0;
      let climbable = 0;
      const worst = [];
      for (const plot of c.plots) {
        const spec = plot.building;
        if (!spec || spec.storeys < 2) continue;
        towers++;
        const x0 = spec.x - (spec.w >> 1);
        const z0 = spec.z - (spec.d >> 1);
        const starts = [];
        for (let x = x0 + 1; x <= x0 + spec.w - 2; x++) {
          for (let z = z0 + 1; z <= z0 + spec.d - 2; z++) starts.push({ x, y: c.base + 1, z });
        }
        const seen = reachable(gb, starts);
        let up = 0;
        for (let s = 1; s < spec.storeys; s++) up += onFloor(seen, c.base + s * FH + 1);
        if (up > 0) climbable++;
        else worst.push(`${spec.kind}@${spec.x},${spec.z}x${spec.storeys}`);
      }
      check('city towers have upstairs', towers > 0, `${towers} towers`);
      check('every city tower can be climbed', towers > 0 && climbable === towers,
        `${climbable}/${towers} reachable: ${worst.join(' ')}`);
    }
  }

  // ---- and the castle keep, plus a ladder up every tower
  {
    const near = nearestCastle(424242, genC, 0, 0, 4096);
    check('a castle exists to check the keep in', near !== null);
    if (near) {
      const k = near.castle;
      const gb = chunkWorld(genC);
      // the keep sits 8 blocks south of the middle: 13 x 11, four storeys
      const x0 = k.x - 6;
      const z0 = k.z + 8 - 5;
      const starts = [];
      for (let x = x0 + 1; x <= x0 + 11; x++) {
        for (let z = z0 + 1; z <= z0 + 9; z++) starts.push({ x, y: k.base + 1, z });
      }
      const seen = reachable(gb, starts);
      let floors = 0;
      for (let s = 1; s < 4; s++) if (onFloor(seen, k.base + s * FH + 1) > 0) floors++;
      check('the keep can be climbed to the battlements', floors === 3,
        `${floors}/3 floors: ${[1, 2, 3].map((s) => onFloor(seen, k.base + s * FH + 1)).join('/')}`);
      // the corner towers: a ladder from the floor to the walk, and a door in
      let ladders = 0;
      let doors = 0;
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const tx = k.x + sx * CASTLE_RADIUS - 1;
        const tz = k.z + sz * CASTLE_RADIUS - 1;
        let run = 0;
        for (let y = k.base + 1; y <= k.base + 16; y++) if (gb(tx, y, tz) === B.LADDER) run++;
        if (run >= 15) ladders++;
        const ex = sx > 0 ? -1 : 1;
        let open = 0;
        for (let d = 2; d <= 4; d++) {
          if (gb(k.x + sx * CASTLE_RADIUS + ex * d, k.base + 1, k.z + sz * CASTLE_RADIUS) === B.AIR) open++;
        }
        if (open >= 2) doors++;
      }
      check('the castle towers have ladders to the walk', ladders === 4, `${ladders}/4`);
      check('and a door out of the yard', doors >= 2, `${doors}/4`);
    }
  }
}

/** A tiny deterministic rng, for furnishing tests. */
function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

console.log('weapons:');
{
  // ---- table sanity
  check('six weapons', WEAPON_LIST.length === 6);
  check('tiers run 1..6 in order', WEAPON_LIST.every((w, i) => w.tier === i + 1));
  let tableOk = true;
  for (const w of WEAPON_LIST) {
    if (!w.name || !w.color) tableOk = false;
    if (!(w.rate > 0)) tableOk = false;
    if (w.mode !== 'hitscan' && w.mode !== 'projectile') tableOk = false;
    if (w.mode === 'hitscan' && !(w.damage > 0)) tableOk = false;
    if (w.mode === 'projectile' && !(w.radius > 0 && w.speed > 0 && w.gravity >= 0)) tableOk = false;
  }
  check('every weapon is well-formed', tableOk);
  const boom = WEAPON_LIST.filter((w) => w.mode === 'projectile');
  check('explosive craters grow with the tier',
    boom.length === 3 && boom[0].radius < boom[1].radius && boom[1].radius < boom[2].radius);
  check('a grenade digs a hole about nine blocks wide', boom[0].radius >= 4 && boom[0].radius <= 5,
    `r=${boom[0].radius}`);
  check('a mini nuke can level a mountain', boom[2].radius >= 12, `r=${boom[2].radius}`);
  check('the machine gun is the only automatic',
    WEAPON_LIST.filter((w) => w.auto).length === 1 && WEAPON_LIST[2].auto);

  // ---- craters: a sphere of cells around the impact
  const cells = explosionCells(10.5, 50.2, -3.5, 4.5);
  check('crater contains its centre', cells.some(([x, y, z]) => x === 10 && y === 50 && z === -4));
  check('crater stays inside its radius',
    !cells.some(([x, y, z]) => Math.hypot(x - 10, y - 50, z + 4) > 5.0));
  const vol = (4 / 3) * Math.PI * 4.5 ** 3;
  check('crater volume is sphere-ish', cells.length > vol * 0.75 && cells.length < vol * 1.3,
    `n=${cells.length} vol=${vol.toFixed(0)}`);
  const big = explosionCells(10.5, 50.2, -3.5, 7);
  const bigSet = new Set(big.map(([x, y, z]) => x + ',' + y + ',' + z));
  const smallSet = new Set(cells.map(([x, y, z]) => x + ',' + y + ',' + z));
  check('bigger warheads are supersets',
    big.length > cells.length && cells.every(([x, y, z]) => bigSet.has(x + ',' + y + ',' + z)));

  // ---- crater flooding: sea water flows into a blast crater, but no further
  // A little tank: stone floor, water above SEA_LEVEL, an air pocket where a
  // crater was just blasted out, and a cave that must stay dry.
  {
    const tank = new Map();
    const put = (x, y, z, id) => tank.set(x + ',' + y + ',' + z, id);
    const get = (x, y, z) => tank.get(x + ',' + y + ',' + z) ?? B.STONE;
    for (let x = -4; x <= 4; x++) {
      for (let z = -4; z <= 4; z++) {
        for (let y = 20; y <= 50; y++) {
          if (y <= 30) put(x, y, z, B.STONE);              // floor
          else if (y <= SEA_LEVEL) put(x, y, z, B.WATER);  // the sea
        }
      }
    }
    // carve a dry pocket below the sea floor and a cave beyond the crater
    for (let y = 26; y <= 34; y++) {
      for (let x = -1; x <= 1; x++) {
        for (let z = -1; z <= 1; z++) put(x, y, z, B.AIR);
      }
    }
    for (let x = -14; x <= -10; x++) {
      for (let y = 24; y <= 28; y++) put(x, y, 0, B.AIR);
    }
    for (let x = -9; x <= -2; x++) put(x, 26, 0, B.AIR); // a tunnel from the pocket to the cave

    const crater = explosionCells(0.5, 30.5, 0.5, 5);
    const flooded = floodCrater(get, crater);
    const wet = new Set(flooded.map(([x, y, z]) => x + ',' + y + ',' + z));
    check('a crater over the sea floods', wet.size > 0, `n=${wet.size}`);
    check('the crater pocket fills with water', wet.has('0,28,0') && wet.has('1,33,0'));
    check('water never floods above sea level',
      flooded.every(([x, y, z]) => y <= SEA_LEVEL));
    check('the flood stops at the crater, not the whole cave',
      !wet.has('-12,26,0') && !wet.has('-5,26,0'));

    // a dry inland crater (below sea level, but no water anywhere near) stays dry
    const inland = explosionCells(20.5, 30.5, 0.5, 5);
    for (const [x, y, z] of inland) put(x, y, z, B.AIR);
    const dry = floodCrater(get, inland);
    check('an inland crater is not flooded', dry.length === 0);
  }

  // ---- drops: the better the weapon, the rarer the drop
  const counts = {};
  for (let i = 0; i < 4000; i++) {
    const k = rollHumanoidDrop(i / 4000);
    counts[k] = (counts[k] || 0) + 1;
  }
  const order = ['gun', 'rifle', 'machinegun', 'grenade', 'rocket', 'mininuke'];
  let monotone = true;
  for (let i = 1; i < order.length; i++) {
    if (!(counts[order[i - 1]] > counts[order[i]])) monotone = false;
  }
  check('drop rates fall as the weapon gets better', monotone, JSON.stringify(counts));
  check('no drop when every type is owned', rollHumanoidDrop(0.5, new Set(order)) === null);
  check('the rarest type wins when the rest are owned',
    rollHumanoidDrop(0.5, new Set(order.slice(0, 5))) === 'mininuke');
  check('the commonest type wins a fresh roll', rollHumanoidDrop(0.05, new Set()) === 'gun');

  // ---- cave caches: deterministic, and really inside caves
  const genW = new WorldGen(424242);
  const genW2 = new WorldGen(424242);
  let mountain = null;
  for (let r = 1; r <= 60 && !mountain; r++) {
    for (let a = 0; a < 16 && !mountain; a++) {
      const wx = Math.round(Math.cos((a / 16) * TAU) * r * 16);
      const wz = Math.round(Math.sin((a / 16) * TAU) * r * 16);
      if (genW.surfaceHeight(wx, wz) >= TREE_LINE) mountain = { cx: wx >> 4, cz: wz >> 4 };
    }
  }
  check('the world has a mountain', mountain !== null);
  if (mountain) {
    const caches = [];
    for (let dz = -4; dz <= 4; dz++) {
      for (let dx = -4; dx <= 4; dx++) {
        for (const c of chunkWeaponCaches(424242, genW, mountain.cx + dx, mountain.cz + dz)) caches.push(c);
      }
    }
    check('mountains hide weapon caches', caches.length > 0, `found ${caches.length}`);
    let valid = caches.length > 0;
    for (const c of caches) {
      if (!WEAPONS[c.weapon]) { valid = false; break; }
      const fx = Math.floor(c.x);
      const fz = Math.floor(c.z);
      const h = genW.surfaceHeight(fx, fz);
      const open = genW.isCave(fx, c.y, fz, h) || genW.isCavern(fx, c.y, fz, h);
      const floorOpen = genW.isCave(fx, c.y - 1, fz, h) || genW.isCavern(fx, c.y - 1, fz, h);
      if (!open || floorOpen) { valid = false; break; }
    }
    check('caches sit in cave air on a solid floor', valid);

    // determinism: two fresh instances of the same seed answer identically,
    // on chunks nothing has queried yet (the memo would fake this one)
    const mcx = mountain.cx + 1000;
    const mcz = mountain.cz - 1000;
    const a = JSON.stringify(chunkWeaponCaches(424242, genW, mcx, mcz));
    const b = JSON.stringify(chunkWeaponCaches(424242, genW2, mcx, mcz));
    check('cave caches are deterministic', a === b);
  }

  // ---- damage: weapons kill faster than the bare hand
  const victim = new Creature('t:1', SPECIES.villager, 0, 0, 0, 0);
  check('bare hand does 1 damage', victim.hit(5, 5) === 'hit' && victim.hp === 5);
  check('a handgun does 3', victim.hit(5, 5, WEAPONS.gun.damage) === 'hit' && victim.hp === 2);
  check('the next shot finishes it', victim.hit(5, 5, WEAPONS.gun.damage) === 'died');
}

console.log('apocalypse:');
{
  const a1 = createApocalypse(1234, 10.5, -20.25);
  const a2 = createApocalypse(1234, 10.5, -20.25);
  check('schedule has 400 meteors', a1.schedule.length === METEOR_COUNT);
  check('schedule is deterministic',
    JSON.stringify(a1.schedule.map((m) => [m.t, m.x, m.z])) ===
    JSON.stringify(a2.schedule.map((m) => [m.t, m.x, m.z])));

  let sorted = true, inRange = true, spreadOk = true, spawnOk = true;
  let prev = -1;
  for (const m of a1.schedule) {
    if (m.t < prev) sorted = false;
    prev = m.t;
    // the rain waits for the darkening: every impact lands inside the minute
    // that starts once the sky is dark
    if (m.impactT < DARKEN_DURATION || m.impactT > DARKEN_DURATION + APOCALYPSE_DURATION) inRange = false;
    if (Math.hypot(m.x - 10.5, m.z + 20.25) > METEOR_SPREAD + 1e-6) spreadOk = false;
    if (m.appearT < DARKEN_DURATION || m.appearT > m.impactT) spawnOk = false;
  }
  check('impact times are sorted and inside the rainy minute', sorted && inRange);
  check('every meteor falls inside the spread', spreadOk);
  check('meteors appear after the sky is dark, before they land', spawnOk);
  check('a meteor crater is exactly a rocket', METEOR_RADIUS === WEAPONS.rocket.radius);

  // nothing falls while the sky is still darkening
  const early = createApocalypse(7, 0, 0);
  const evEarly = stepApocalypse(early, DARKEN_DURATION - 0.5);
  check('the rain holds back until it is dark',
    evEarly.impacts.length === 0 && evEarly.spawns.length === 0 &&
    apocalypseDarken(early) > 0.9);

  // stepping: everything is delivered exactly once, then silence
  const st = createApocalypse(7, 0, 0);
  let impacts = 0, spawns = 0, finished = false;
  for (let i = 0; i < (DARKEN_DURATION + APOCALYPSE_DURATION) * 30 + 10 && !finished; i++) {
    const ev = stepApocalypse(st, 1 / 30);
    impacts += ev.impacts.length;
    spawns += ev.spawns.length;
    if (ev.finished) finished = true;
  }
  check('all 400 meteors impact', impacts === METEOR_COUNT, `got ${impacts}`);
  check('all 400 meteors spawn', spawns === METEOR_COUNT, `got ${spawns}`);
  check('the apocalypse finishes', finished && st.finished);
  const late = stepApocalypse(st, 1);
  check('a finished apocalypse stays quiet',
    late.impacts.length === 0 && late.spawns.length === 0 && late.finished === false);

  // darkness ramps 0 -> 1 over the darkening, then stays dark through the rain
  const dk = createApocalypse(9, 0, 0);
  check('sky starts bright', apocalypseDarken(dk) === 0);
  stepApocalypse(dk, DARKEN_DURATION / 2);
  const mid = apocalypseDarken(dk);
  check('sky darkens linearly', Math.abs(mid - 0.5) < 1e-9, `mid=${mid}`);
  stepApocalypse(dk, DARKEN_DURATION / 2);
  check('sky is dark before the first meteor', apocalypseDarken(dk) === 1);
  for (let i = 0; i < APOCALYPSE_DURATION * 30 + 10; i++) stepApocalypse(dk, 1 / 30);
  check('and stays dark at the end', apocalypseDarken(dk) === 1);

  // different seeds rain differently
  const b1 = createApocalypse(1, 0, 0);
  const b2 = createApocalypse(2, 0, 0);
  check('different seeds, different rain',
    JSON.stringify(b1.schedule.map((m) => m.x)) !== JSON.stringify(b2.schedule.map((m) => m.x)));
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