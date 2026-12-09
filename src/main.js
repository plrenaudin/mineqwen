// Mineqwhen — a browser voxel sandbox. Entry point: rendering, chunk
// management, input, UI. Pure logic lives in the sibling modules.

import * as THREE from 'three';
import { B, BLOCKS, HOTBAR, blockName } from './blocks.js';
import { WorldGen, findSpawn, CHUNK_X, CHUNK_Z, WORLD_HEIGHT, SEA_LEVEL, TREE_LINE, floodWaterCells } from './worldgen.js';
import { meshChunk } from './mesher.js';
import { raycast } from './raycast.js';
import { Player, blockIntersectsPlayer } from './player.js';
import { CreatureManager, raycastCreature, speciesParticleColor } from './creatures.js';
import { nearestSea } from './sealife.js';
import { nearestVillage } from './village.js';
import { nearestCity } from './city.js';
import { nearestCastle } from './castle.js';
import { nearestPort } from './port.js';
import { nearestLandmark } from './landmarks.js';
import { nearestDragon } from './birds.js';
import { buildCreatureRig, animateCreatureRig, buildViewModel, animateViewModel } from './mobmodels.js';
import { buildTextures, blockIcon, weaponIcon } from './textures.js';
import { WEAPONS, WEAPON_LIST, explosionCells, floodCrater, chunkWeaponCaches, rollHumanoidDrop, HUMANOID_DROP_CHANCE } from './weapons.js';
import {
  createApocalypse, stepApocalypse, apocalypseDarken,
  METEOR_RADIUS, METEOR_FALL_TIME,
} from './apocalypse.js';
import { initAudio, resumeAudio, sfx } from './audio.js';
import { loadSave, writeSave, clearSave, parseEdits } from './save.js';

// ---------------------------------------------------------------- constants
const CHUNK_RADIUS = 8;        // loaded/meshed radius in chunks (128 blocks)
const UNLOAD_RADIUS = CHUNK_RADIUS + 2;
const MESH_MARGIN = 3;         // chunks that must have data before meshing
const GEN_BUDGET = 2;          // chunk generations per frame
const MESH_BUDGET = 3;         // chunk (re)meshes per frame
const REACH = 6;
const SAVE_KEY_SEED = 'mineqwhen-seed';
const GUN_RANGE = 64;   // weapon rays reach far beyond the building reach
// Owned weapons live outside the save proper: the v2 save shape must not
// change just because arms did.
const ARSENAL_KEY = 'mineqwhen-arsenal-v1';

const SKY_TOP = new THREE.Color(0.27, 0.47, 0.82);
const SKY_HORIZON = new THREE.Color(0.76, 0.86, 0.95);
const FOG_COLOR = new THREE.Color(0.76, 0.86, 0.95);
const WATER_FOG = new THREE.Color(0.08, 0.22, 0.4);
// The fog *is* the view distance: it has to be fully opaque before the last
// loaded chunk runs out (CHUNK_RADIUS * 16 blocks on an axis, further on a
// diagonal) or the world ends in a hard edge you can see across the map.
const FOG_NEAR = 36;
const FOG_FAR = CHUNK_RADIUS * CHUNK_X + 8;
const SUN_DIR = new THREE.Vector3(0.5, 0.8, 0.35).normalize();

// The apocalypse palette: what the sky becomes once a dragon has died.
const SUN_COLOR = new THREE.Color(1.0, 0.92, 0.72);
const APOC_SKY_TOP = new THREE.Color(0.02, 0.02, 0.05);
const APOC_SKY_HORIZON = new THREE.Color(0.16, 0.06, 0.04);
const APOC_FOG = new THREE.Color(0.11, 0.05, 0.04);
const APOC_SUN = new THREE.Color(0.4, 0.1, 0.04);
const METEOR_APEX = 130;         // how high above the surface a meteor appears

// ------------------------------------------------------------------- state
const $ = (id) => document.getElementById(id);

let renderer, scene, camera, atlasTexture;
let solidMaterial, cutoutMaterial, waterMaterial;
let skyDome, clouds, selectionBox;
let hemiLight, sunLight;
let gen, player;
let creatureMgr = null;
const creatureRigs = new Map();  // creature id -> { group, ... }
let lastCallTime = 0;
let lastPlaceSeen = null;     // settlement whose name we last announced
let villageCheckKey = '';    // player chunk the last announcement check ran on
let lastDragonSeen = null;   // dragon id we last announced
let worldSeed = 0;
let playerSpawn = { x: 0.5, y: 40, z: 0.5 };
const chunks = new Map();      // "cx,cz" -> { cx, cz, data, meshes[], dirty }
const edits = new Map();       // "x,y,z" -> blockId
let started = false;
let paused = true;
let lastTime = 0;
let selectedSlot = 0;
let fpsEma = 60;
let bobPhase = 0;
let showDebug = false;
let underwater = false;
let saveTimer = 0;
let lastSpaceTap = 0;
let mouseDown = { left: false, right: false };
let lastAction = 0;
const keys = new Set();

// weapons: two hotbars share one strip. V swaps between blocks and the
// weapons you own; the arsenal is one-of-each and outlives the world edits.
let hotbarMode = 'blocks';    // 'blocks' | 'weapons'
let weaponSlot = 0;           // index into the owned-weapon list
let lastShotMs = 0;
let viewModel = null;         // first-person arm + weapon, child of the camera
let viewModelWant = undefined;
let shake = 0;                // camera shake, fed by explosions
let apoc = null;              // the end of the world, once a dragon has died
const meteorFlying = [];      // meteors currently in the air (visuals only)
let meteorGeo = null, meteorMat = null, meteorHaloMat = null;
const arsenal = new Set();    // owned weapon keys
const projectiles = [];       // shells in flight
const pickups = [];           // weapon pickups in the world
let pickupSeq = 0;
let pickupGeo = null;
const pickupMats = new Map();
const caveChunksSeen = new Set();

// particles
let particleGeo, particlePoints, particleData = [];
const MAX_PARTICLES = 512;

// ------------------------------------------------------------ chunk helpers
const chunkKey = (cx, cz) => cx + ',' + cz;

function getBlock(wx, wy, wz) {
  if (wy < 0) return B.STONE;
  if (wy >= WORLD_HEIGHT) return B.AIR;
  const cx = wx >> 4;
  const cz = wz >> 4;
  const chunk = chunks.get(chunkKey(cx, cz));
  if (!chunk || !chunk.data) return B.STONE; // unloaded: treat as solid
  return chunk.data[((wy * CHUNK_Z + (wz & 15)) * CHUNK_X) + (wx & 15)];
}

function occludes(wx, wy, wz) {
  return BLOCKS[getBlock(wx, wy, wz)].opaque;
}

function applyEditsToChunk(chunk) {
  if (edits.size === 0) return;
  const ox = chunk.cx * CHUNK_X;
  const oz = chunk.cz * CHUNK_Z;
  for (const [key, id] of edits) {
    const p = key.split(',');
    const x = +p[0], y = +p[1], z = +p[2];
    const lx = x - ox, lz = z - oz;
    if (lx >= 0 && lx < CHUNK_X && lz >= 0 && lz < CHUNK_Z && y >= 0 && y < WORLD_HEIGHT) {
      chunk.data[((y * CHUNK_Z + lz) * CHUNK_X) + lx] = id;
    }
  }
}

function setBlock(wx, wy, wz, id) {
  if (wy < 1 || wy >= WORLD_HEIGHT) return false;
  const cx = wx >> 4;
  const cz = wz >> 4;
  const chunk = chunks.get(chunkKey(cx, cz));
  if (!chunk || !chunk.data) return false;
  const lx = wx & 15, lz = wz & 15;
  chunk.data[((wy * CHUNK_Z + lz) * CHUNK_X) + lx] = id;
  edits.set(wx + ',' + wy + ',' + wz, id);
  // mark self + 8 neighbours dirty (faces and AO can change)
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const n = chunks.get(chunkKey(cx + dx, cz + dz));
      if (n && n.data) n.dirty = true;
    }
  }
  return true;
}

// Like setBlock, but the change is not recorded in `edits`. Meteor craters
// use this: four hundred of them would be half a million rows — enough to
// blow the localStorage quota and turn every future chunk generation into a
// half-million-row parse. The apocalypse scars the world that exists; the
// seed still regrows it.
function setBlockTransient(wx, wy, wz, id) {
  if (wy < 1 || wy >= WORLD_HEIGHT) return false;
  const cx = wx >> 4;
  const cz = wz >> 4;
  const chunk = chunks.get(chunkKey(cx, cz));
  if (!chunk || !chunk.data) return false;
  const lx = wx & 15, lz = wz & 15;
  chunk.data[((wy * CHUNK_Z + lz) * CHUNK_X) + lx] = id;
  // mark self + 8 neighbours dirty, exactly like setBlock
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const n = chunks.get(chunkKey(cx + dx, cz + dz));
      if (n && n.data) n.dirty = true;
    }
  }
  return true;
}

// chunk offsets sorted near-to-far (Chebyshev rings)
const CHUNK_OFFSETS = (() => {
  const list = [];
  for (let dx = -CHUNK_RADIUS; dx <= CHUNK_RADIUS; dx++) {
    for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS; dz++) {
      list.push([dx, dz]);
    }
  }
  list.sort((a, b) => {
    const da = Math.max(Math.abs(a[0]), Math.abs(a[1]));
    const db = Math.max(Math.abs(b[0]), Math.abs(b[1]));
    return da - db || (a[0] * a[0] + a[1] * a[1]) - (b[0] * b[0] + b[1] * b[1]);
  });
  return list;
})();

function neighborsHaveData(chunk) {
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      const n = chunks.get(chunkKey(chunk.cx + dx, chunk.cz + dz));
      if (!n || !n.data) return false;
    }
  }
  return true;
}

function bucketToGeometry(bucket) {
  if (bucket.isEmpty()) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(bucket.positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uvs, 2));
  g.setAttribute('color', new THREE.Float32BufferAttribute(bucket.colors, 3));
  // the mesher hands back exact-size typed arrays; THREE needs a real
  // BufferAttribute around an index buffer (a raw typed array is not wrapped)
  g.setIndex(new THREE.BufferAttribute(bucket.indices, 1));
  g.computeBoundingSphere();
  return g;
}

function buildChunkMeshes(chunk) {
  // remove old
  for (const m of chunk.meshes) {
    scene.remove(m);
    m.geometry.dispose();
  }
  chunk.meshes = [];

  const buckets = meshChunk(getBlock, occludes, chunk.cx, chunk.cz, chunk.data);

  const add = (bucket, material, order) => {
    const geo = bucketToGeometry(bucket);
    if (!geo) return;
    // geometry is already in world coordinates: keep the mesh at the origin
    const mesh = new THREE.Mesh(geo, material);
    mesh.renderOrder = order;
    scene.add(mesh);
    chunk.meshes.push(mesh);
  };

  add(buckets.solid, solidMaterial, 0);
  add(buckets.cutout, cutoutMaterial, 0);
  add(buckets.water, waterMaterial, 1);
  chunk.dirty = false;
}

function updateChunks(centerCX, centerCZ, genBudget, meshBudget) {
  let generated = 0;
  let meshed = 0;

  for (const [dx, dz] of CHUNK_OFFSETS) {
    const cx = centerCX + dx;
    const cz = centerCZ + dz;
    const key = chunkKey(cx, cz);
    let chunk = chunks.get(key);

    if (!chunk) {
      if (generated >= genBudget) continue;
      chunk = { cx, cz, data: null, meshes: [], dirty: false };
      chunks.set(key, chunk);
    }

    if (!chunk.data) {
      if (generated >= genBudget) continue;
      chunk.data = gen.generateChunk(cx, cz);
      applyEditsToChunk(chunk);
      generated++;
      continue;
    }

    const needsMesh = chunk.meshes.length === 0 || chunk.dirty;
    if (needsMesh && meshed < meshBudget && neighborsHaveData(chunk)) {
      buildChunkMeshes(chunk);
      meshed++;
    }
  }

  // unload far chunks
  for (const [key, chunk] of chunks) {
    const dx = chunk.cx - centerCX;
    const dz = chunk.cz - centerCZ;
    if (Math.max(Math.abs(dx), Math.abs(dz)) > UNLOAD_RADIUS) {
      for (const m of chunk.meshes) {
        scene.remove(m);
        m.geometry.dispose();
      }
      chunks.delete(key);
    }
  }
}

// ------------------------------------------------------------------- scene
function initScene() {
  const canvas = $('game');
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setClearColor(FOG_COLOR);

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(FOG_COLOR, FOG_NEAR, FOG_FAR);

  camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1500);
  camera.rotation.order = 'YXZ';
  scene.add(camera); // the first-person view model hangs off the camera

  // lights
  hemiLight = new THREE.HemisphereLight(0xcfe4ff, 0x9a8f76, 0.45);
  scene.add(hemiLight);
  sunLight = new THREE.DirectionalLight(0xffe9c4, 0.62);
  sunLight.position.copy(SUN_DIR).multiplyScalar(100);
  scene.add(sunLight);

  // textures & materials
  const tex = buildTextures();
  atlasTexture = new THREE.CanvasTexture(tex.atlas);
  atlasTexture.magFilter = THREE.NearestFilter;
  atlasTexture.minFilter = THREE.NearestFilter;
  atlasTexture.generateMipmaps = false;
  atlasTexture.colorSpace = THREE.SRGBColorSpace;
  atlasTexture.wrapS = atlasTexture.wrapT = THREE.ClampToEdgeWrapping;

  solidMaterial = new THREE.MeshLambertMaterial({ map: atlasTexture, vertexColors: true });
  cutoutMaterial = new THREE.MeshLambertMaterial({
    map: atlasTexture, vertexColors: true,
    alphaTest: 0.5, side: THREE.DoubleSide,
  });
  waterMaterial = new THREE.MeshLambertMaterial({
    map: atlasTexture, transparent: true, opacity: 0.72,
    side: THREE.DoubleSide, depthWrite: false,
  });

  // sky dome
  const skyGeo = new THREE.SphereGeometry(900, 24, 12);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      // clones, never the constants: the apocalypse darkening writes into
      // these every frame and must not eat into SKY_TOP/SKY_HORIZON itself
      uTop: { value: SKY_TOP.clone() },
      uHorizon: { value: SKY_HORIZON.clone() },
      uSunDir: { value: SUN_DIR },
      uSunColor: { value: SUN_COLOR.clone() },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 col = mix(uHorizon, uTop, pow(max(h, 0.0), 0.6));
        if (h < 0.0) col = mix(uHorizon, uHorizon * 0.65, min(1.0, -h * 4.0));
        float s = max(dot(d, uSunDir), 0.0);
        col += uSunColor * (pow(s, 900.0) * 1.6 + pow(s, 40.0) * 0.28 + pow(s, 6.0) * 0.06);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  skyDome = new THREE.Mesh(skyGeo, skyMat);
  skyDome.renderOrder = -10;
  skyDome.frustumCulled = false;
  scene.add(skyDome);

  // clouds: seamless texture + radial alpha fade so the plane edge never shows
  clouds = new THREE.Mesh(
    new THREE.PlaneGeometry(3000, 3000),
    new THREE.MeshBasicMaterial({
      map: makeCloudTexture(), transparent: true, opacity: 0.55,
      alphaMap: makeCloudFadeTexture(),
      depthWrite: false, fog: false, side: THREE.DoubleSide,
    })
  );
  clouds.rotation.x = -Math.PI / 2;
  clouds.position.y = 130;
  clouds.renderOrder = -5;
  scene.add(clouds);

  // block selection outline
  selectionBox = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002)),
    new THREE.LineBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.55 })
  );
  selectionBox.visible = false;
  scene.add(selectionBox);

  // particles
  particleGeo = new THREE.BufferGeometry();
  particleGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3));
  particleGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3));
  particleGeo.setDrawRange(0, 0);
  particlePoints = new THREE.Points(particleGeo, new THREE.PointsMaterial({
    size: 0.14, vertexColors: true, sizeAttenuation: true,
  }));
  particlePoints.frustumCulled = false;
  scene.add(particlePoints);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });
}

function makeCloudTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 256, 256);
  let seed = 12345;
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  // blobs drawn with 3x3 wrap offsets so the texture tiles seamlessly
  for (let i = 0; i < 42; i++) {
    const x = rand() * 256;
    const y = rand() * 256;
    const r = 12 + rand() * 30;
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const g = ctx.createRadialGradient(x + ox * 256, y + oy * 256, 0, x + ox * 256, y + oy * 256, r);
        g.addColorStop(0, 'rgba(255,255,255,0.85)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x + ox * 256, y + oy * 256, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  return tex;
}

function makeCloudFadeTexture() {
  // white centre fading to black at the rim: multiplies cloud alpha to zero
  // before the plane's edge, hiding it completely
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.45, '#ffffff');
  g.addColorStop(0.8, '#3a3a3a');
  g.addColorStop(1, '#000000');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

// --------------------------------------------------------------- particles
const blockAvgColors = new Map();

function spawnBreakParticles(wx, wy, wz, blockId) {
  const color = blockAvgColors.get(blockId) || [0.6, 0.6, 0.6];
  const n = 16;
  for (let i = 0; i < n; i++) {
    if (particleData.length >= MAX_PARTICLES) break;
    particleData.push({
      x: wx + 0.15 + Math.random() * 0.7,
      y: wy + 0.15 + Math.random() * 0.7,
      z: wz + 0.15 + Math.random() * 0.7,
      vx: (Math.random() - 0.5) * 3.2,
      vy: 1.5 + Math.random() * 3.2,
      vz: (Math.random() - 0.5) * 3.2,
      life: 0.5 + Math.random() * 0.35,
      r: color[0] * (0.8 + Math.random() * 0.4),
      g: color[1] * (0.8 + Math.random() * 0.4),
      b: color[2] * (0.8 + Math.random() * 0.4),
    });
  }
}

function updateParticles(dt) {
  const pos = particleGeo.attributes.position.array;
  const col = particleGeo.attributes.color.array;
  let n = 0;
  for (let i = particleData.length - 1; i >= 0; i--) {
    const p = particleData[i];
    p.life -= dt;
    if (p.life <= 0) {
      particleData.splice(i, 1);
      continue;
    }
    if (p.bub) {
      // bubbles rise, wobble on the way up and pop at the surface
      p.vy += 2.4 * dt;
      if (p.vy > 1.5) p.vy = 1.5;
      p.x += Math.sin(p.life * 8) * 0.015;
    } else {
      p.vy -= 18 * dt;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
    if (n < MAX_PARTICLES) {
      pos[n * 3] = p.x; pos[n * 3 + 1] = p.y; pos[n * 3 + 2] = p.z;
      const fade = Math.min(1, p.life * 3);
      col[n * 3] = p.r * fade; col[n * 3 + 1] = p.g * fade; col[n * 3 + 2] = p.b * fade;
      n++;
    }
  }
  particleGeo.setDrawRange(0, n);
  particleGeo.attributes.position.needsUpdate = true;
  particleGeo.attributes.color.needsUpdate = true;
}

function spawnPoofParticles(x, y, z, color, n = 16) {
  for (let i = 0; i < n; i++) {
    if (particleData.length >= MAX_PARTICLES) break;
    particleData.push({
      x: x + (Math.random() - 0.5) * 0.7,
      y: y + 0.2 + Math.random() * 0.7,
      z: z + (Math.random() - 0.5) * 0.7,
      vx: (Math.random() - 0.5) * 2.4,
      vy: 0.6 + Math.random() * 2.2,
      vz: (Math.random() - 0.5) * 2.4,
      life: 0.35 + Math.random() * 0.3,
      r: color[0] * (0.85 + Math.random() * 0.3),
      g: color[1] * (0.85 + Math.random() * 0.3),
      b: color[2] * (0.85 + Math.random() * 0.3),
    });
  }
}

// Bubbles from the fish nearby: cheap ambience, and a hint of where the sea
// life is when the fog hides it. They rise instead of falling (see update).
function spawnBubble(x, y, z) {
  if (particleData.length >= MAX_PARTICLES) return;
  particleData.push({
    x: x + (Math.random() - 0.5) * 0.25,
    y,
    z: z + (Math.random() - 0.5) * 0.25,
    vx: (Math.random() - 0.5) * 0.2,
    vy: 0.5 + Math.random() * 0.5,
    vz: (Math.random() - 0.5) * 0.2,
    life: 1.2 + Math.random() * 1.4,
    r: 0.72, g: 0.87, b: 0.95,
    bub: true,
  });
}

let bubbleT = 0;
function emitBubbles(dt) {
  bubbleT -= dt;
  if (bubbleT > 0) return;
  bubbleT = 0.2;
  const rate = 0.22; // per swimmer per 0.2s: a shoal never boils
  for (const c of creatureMgr.creatures.values()) {
    if (!c.species.aquatic || Math.random() > rate) continue;
    const dx = c.x - player.x;
    const dy = c.y - player.y;
    const dz = c.z - player.z;
    if (dx * dx + dy * dy + dz * dz > 256) continue; // within 16 blocks
    spawnBubble(c.x, c.y + c.species.height * 0.7, c.z);
  }
}

/**
 * The settlement the player is standing in, nearest first: a wonder wins over
 * anything it stands on, a city swallows its villages, and a castle or a port
 * wins over anything smaller it covers.
 * @returns {{ id: string, name: string, label: string } | null}
 */
function nearestPlace(seed, gen, x, z) {
  const near = 120;
  const wonder = nearestLandmark(seed, gen, x, z, near);
  if (wonder && wonder.dist < wonder.landmark.r + 10) {
    return { id: 'w' + wonder.landmark.id, name: wonder.landmark.name, label: 'Discovered:' };
  }
  const city = nearestCity(seed, gen, x, z, near);
  if (city && city.dist < city.city.r + 24) {
    return { id: 'c' + city.city.id, name: city.city.name, label: 'City of' };
  }
  const castle = nearestCastle(seed, gen, x, z, near);
  if (castle && castle.dist < castle.castle.r + 12) {
    return { id: 'k' + castle.castle.id, name: castle.castle.name, label: 'Castle of' };
  }
  const port = nearestPort(seed, gen, x, z, near);
  if (port && port.dist < port.port.r + 12) {
    return { id: 'p' + port.port.id, name: port.port.name, label: 'Port of' };
  }
  const village = nearestVillage(seed, gen, x, z, near);
  if (village && village.dist < village.village.r + 12) {
    return { id: 'v' + village.village.id, name: village.village.name, label: 'Village of' };
  }
  return null;
}

// A dragon that is roaring also breathes: a few embers under its snout.
function emitDragonBreath(dt) {
  for (const mob of creatureMgr.creatures.values()) {
    if (!mob.species.dragon || mob.roarT <= 0) continue;
    if (Math.random() > dt * 14) continue;
    const dx = Math.sin(mob.yaw);
    const dz = -Math.cos(mob.yaw);
    const reach = mob.species.breath || 2.2;
    spawnPoofParticles(mob.x + dx * reach, mob.y + 0.4, mob.z + dz * reach, [1, 0.52, 0.14], 2);
  }
}

// ---------------------------------------------------------------- creatures
const chunkReady = (cx, cz) => {
  const ch = chunks.get(chunkKey(cx, cz));
  return !!(ch && ch.data);
};

function syncCreatureRigs(dt) {
  const live = creatureMgr.creatures;
  for (const [id, mob] of live) {
    let rig = creatureRigs.get(id);
    if (!rig) {
      rig = buildCreatureRig(mob.species.key, mob.variant);
      const base = rig.baseScale || 1;
      rig.group.scale.setScalar(base * (0.94 + Math.random() * 0.12)); // a little variety
      scene.add(rig.group);
      creatureRigs.set(id, rig);
    }
    animateCreatureRig(rig, mob, dt);
  }
  for (const [id, rig] of creatureRigs) {
    if (!live.has(id)) {
      scene.remove(rig.group);
      creatureRigs.delete(id);
    }
  }
}

// ------------------------------------------------------------------- input
function initInput() {
  const canvas = renderer.domElement;

  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    keys.add(e.code);

    if (e.code === 'KeyF' && started) {
      player.flying = !player.flying;
      toast(player.flying ? 'Flight enabled' : 'Flight disabled');
    }
    if (e.code === 'Space' && started) {
      const now = performance.now();
      if (now - lastSpaceTap < 280) {
        player.flying = !player.flying;
        toast(player.flying ? 'Flight enabled' : 'Flight disabled');
      }
      lastSpaceTap = now;
      if (player.flying) player.vy = 0;
    }
    if (e.code === 'KeyV' && started && !paused) toggleHotbar();
    if (e.code.startsWith('Digit')) {
      const d = parseInt(e.code.slice(5), 10);
      const slot = d === 0 ? 9 : d - 1;
      if (hotbarMode === 'weapons') {
        if (slot >= 0 && slot < currentWeaponList().length) selectWeaponSlot(slot);
      } else if (slot >= 0 && slot < HOTBAR.length) selectSlot(slot);
    }
    if (e.code === 'KeyB') {
      showDebug = !showDebug;
      $('debug').style.display = showDebug ? 'block' : 'none';
    }
    if (e.code === 'F2' && started) {
      e.preventDefault();
      takeScreenshot();
    }
    if (['Space', 'ArrowUp', 'ArrowDown', 'Tab'].includes(e.code)) e.preventDefault();
  });

  document.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  canvas.addEventListener('mousedown', (e) => {
    if (!started || paused) return;
    if (e.button === 0) {
      mouseDown.left = true;
      if (hotbarMode === 'weapons') doFire();
      else doBreak();
      lastAction = performance.now();
    } else if (e.button === 2) {
      mouseDown.right = true;
      if (hotbarMode === 'blocks') doPlace();
      lastAction = performance.now();
    } else if (e.button === 1) {
      e.preventDefault();
      if (hotbarMode === 'blocks') pickBlock();
    }
  });
  document.addEventListener('mouseup', (e) => {
    if (e.button === 0) mouseDown.left = false;
    if (e.button === 2) mouseDown.right = false;
  });
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas || paused) return;
    player.yaw -= e.movementX * 0.0022;
    player.pitch -= e.movementY * 0.0022;
    const lim = Math.PI / 2 - 0.01;
    player.pitch = Math.max(-lim, Math.min(lim, player.pitch));
  });

  document.addEventListener('wheel', (e) => {
    if (!started || paused) return;
    const dir = e.deltaY > 0 ? 1 : -1;
    if (hotbarMode === 'weapons') {
      const len = currentWeaponList().length;
      if (len) selectWeaponSlot((weaponSlot + dir + len) % len);
    } else {
      selectSlot((selectedSlot + dir + HOTBAR.length) % HOTBAR.length);
    }
  }, { passive: true });

  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    if (!locked && started) {
      paused = true;
      showOverlay('pause');
      saveGame();
    }
  });
}

function requestLock() {
  const canvas = renderer.domElement;
  try {
    const p = canvas.requestPointerLock();
    if (p && p.catch) p.catch(() => toast('Click the world to capture the mouse'));
  } catch (e) {
    toast('Pointer lock unavailable in this browser');
  }
}

// ----------------------------------------------------------- interactions
function eyePosition() {
  return { x: player.x, y: player.eyeY(), z: player.z };
}

function doBreak() {
  const eye = eyePosition();
  const dir = player.lookDir();
  const blockHit = raycast(getBlock, eye, dir, REACH);

  // animals take the click when they are closer than the block hit
  if (creatureMgr) {
    const mobHit = raycastCreature(creatureMgr.creatures, eye, dir, REACH);
    if (mobHit && (!blockHit || mobHit.t < blockHitDistance(blockHit, eye))) {
      if (mobHit.creature.hit(player.x, player.z) === 'died') killCreature(mobHit.creature, false);
      else sfx.hurt();
      return;
    }
  }

  if (!blockHit) return;
  breakBlockAt(blockHit, true);
}

/**
 * Destroy one block: the block itself, any plants resting on it, and the sea
 * water that flows in behind it. Shared by the bare hand and hitscan weapons.
 */
function breakBlockAt(hit, announce) {
  const id = getBlock(hit.x, hit.y, hit.z);
  if (!BLOCKS[id].breakable) {
    if (announce) toast('This block cannot be broken');
    return;
  }
  setBlock(hit.x, hit.y, hit.z, B.AIR);

  // plants resting on the broken block (flowers, tall grass) die with it
  for (let ay = hit.y + 1; ay < WORLD_HEIGHT; ay++) {
    const above = getBlock(hit.x, ay, hit.z);
    if (!BLOCKS[above].plant) break;
    setBlock(hit.x, ay, hit.z, B.AIR);
  }

  // water from the sea flows into the hole instead of leaving a dry pocket
  // (whose water ceiling would render as a floating sheet of water)
  for (const [fx, fy, fz] of floodWaterCells(getBlock, hit.x, hit.y, hit.z)) {
    setBlock(fx, fy, fz, B.WATER);
  }

  spawnBreakParticles(hit.x, hit.y, hit.z, id);
  sfx.breakBlock(BLOCKS[id].sound || 'soft');
}

function blockHitDistance(hit, eye) {
  return Math.hypot(hit.x + 0.5 - eye.x, hit.y + 0.5 - eye.y, hit.z + 0.5 - eye.z);
}

function killCreature(mob, byWeapon) {
  // A dragon does not poof out of the sky: it falls, the sky goes out, and
  // no other dragon will ever spawn in this world again.
  if (mob.species.dragon) {
    const first = !apoc;
    startApocalypse();
    if (creatureMgr) creatureMgr.dragonsDone = true;
    if (mob.state !== 'falling' && mob.state !== 'corpse') {
      mob.die();
      if (!first) sfx.dragon(); // the first death roars through the omen toast
    }
    return;
  }
  sfx.poof();
  spawnPoofParticles(mob.x, mob.y, mob.z, speciesParticleColor(mob.species.key, mob.variant), 16);
  if (mob.species.aquatic) sfx.splash();
  creatureMgr.remove(mob.id);
  // villagers and citizens sometimes drop their weapon: the better the
  // weapon, the rarer the drop, and a type already carried is never offered
  if (byWeapon && mob.species.humanoid && Math.random() < HUMANOID_DROP_CHANCE) {
    const key = rollHumanoidDrop(Math.random(), arsenal);
    if (key) spawnPickup(key, mob.x, mob.y + 0.4, mob.z, 'drop:' + (pickupSeq++));
  }
}

function doPlace() {
  const hit = raycast(getBlock, eyePosition(), player.lookDir(), REACH);
  if (!hit) return;
  if (hit.nx === 0 && hit.ny === 0 && hit.nz === 0) return; // started inside a block
  const px = hit.x + hit.nx;
  const py = hit.y + hit.ny;
  const pz = hit.z + hit.nz;
  if (py < 1 || py >= WORLD_HEIGHT) return;

  const existing = getBlock(px, py, pz);
  const replaceable = existing === B.AIR || existing === B.WATER || BLOCKS[existing].plant;
  if (!replaceable) return;

  const sel = HOTBAR[selectedSlot];
  if (BLOCKS[sel].solid && blockIntersectsPlayer(px, py, pz, player)) return;
  if (BLOCKS[sel].plant) {
    const below = getBlock(px, py - 1, pz);
    if (below !== B.GRASS && below !== B.DIRT && below !== B.SNOW) return;
  }
  if (setBlock(px, py, pz, sel)) {
    sfx.placeBlock(BLOCKS[sel].sound || 'soft');
  }
}

function pickBlock() {
  const hit = raycast(getBlock, eyePosition(), player.lookDir(), REACH);
  if (!hit) return;
  const id = getBlock(hit.x, hit.y, hit.z);
  const slot = HOTBAR.indexOf(id);
  if (slot >= 0) selectSlot(slot);
}

// ---------------------------------------------------------------- weapons
// Two hotbars share one strip: blocks, and the weapons you own (one of each
// type, found in cave caches or dropped by the people you meet). Ammo is
// infinite — the only thing a weapon runs on is its rate.

function currentWeaponList() {
  return WEAPON_LIST.filter((w) => arsenal.has(w.key));
}

function currentWeapon() {
  return currentWeaponList()[weaponSlot] || null;
}

function toggleHotbar() {
  hotbarMode = hotbarMode === 'blocks' ? 'weapons' : 'blocks';
  rebuildHotbar();
  updateViewModel();
  toast(hotbarMode === 'weapons' ? 'Weapons' : 'Blocks', 1100);
}

function selectWeaponSlot(i) {
  weaponSlot = i;
  refreshHotbarSelection();
  const w = currentWeaponList()[i];
  if (w) toast(w.name, 1100);
  updateViewModel();
}

function saveArsenal() {
  try { localStorage.setItem(ARSENAL_KEY, JSON.stringify(Array.from(arsenal))); } catch (e) { /* ignore */ }
}

function loadArsenal() {
  arsenal.add('gun'); // everyone starts with a handgun
  try {
    const saved = JSON.parse(localStorage.getItem(ARSENAL_KEY));
    if (Array.isArray(saved)) for (const k of saved) if (WEAPONS[k]) arsenal.add(k);
  } catch (e) { /* corrupt arsenal: start with the gun only */ }
}

function acquireWeapon(key) {
  arsenal.add(key);
  saveArsenal();
  sfx.pickup();
  toast('Picked up: ' + WEAPONS[key].name + ' — press V to ready it', 2600);
  rebuildHotbar();
}

// The first-person rig: a weapon in weapon mode, a bare fist in block mode.
function updateViewModel() {
  const w = hotbarMode === 'weapons' ? currentWeapon() : null;
  const want = w ? w.key : null;
  if (want === viewModelWant) return;
  viewModelWant = want;
  if (viewModel) camera.remove(viewModel.group);
  viewModel = buildViewModel(want);
  camera.add(viewModel.group);
  viewModel.group.visible = started;
}

function doFire() {
  const w = currentWeapon();
  if (!w) return;
  const now = performance.now();
  if (now - lastShotMs < 1000 / w.rate) return;
  lastShotMs = now;
  if (viewModel) viewModel.kick = 1;

  const eye = eyePosition();
  const dir = player.lookDir();

  if (w.mode === 'hitscan') {
    sfx.shot(w.tier);
    spawnPoofParticles(eye.x + dir.x, eye.y - 0.18 + dir.y, eye.z + dir.z, [1, 0.75, 0.3], 4);
    // the closest thing wins: a creature in front of the wall takes the shot
    const mobHit = raycastCreature(creatureMgr.creatures, eye, dir, GUN_RANGE);
    const blockHit = raycast(getBlock, eye, dir, GUN_RANGE);
    const blockDist = blockHit ? blockHitDistance(blockHit, eye) : Infinity;
    if (mobHit && mobHit.t < blockDist) {
      if (mobHit.creature.hit(player.x, player.z, w.damage) === 'died') killCreature(mobHit.creature, true);
      else sfx.hurt();
    } else if (blockHit) {
      breakBlockAt(blockHit, false);
    }
  } else {
    sfx.launch();
    const shell = {
      key: w.key,
      x: eye.x + dir.x * 0.8,
      y: eye.y - 0.15 + dir.y * 0.8,
      z: eye.z + dir.z * 0.8,
      vx: dir.x * w.speed,
      vy: dir.y * w.speed,
      vz: dir.z * w.speed,
      t: 0,
      mesh: null,
    };
    shell.mesh = makeShellMesh(w.key);
    shell.mesh.position.set(shell.x, shell.y, shell.z);
    scene.add(shell.mesh);
    projectiles.push(shell);
  }
}

// The shell itself has to be visible: a small emissive body wrapped in an
// additive glow, so a nuke streaks across the sky as a glowing dart instead
// of a puff of smoke you have to squint at. Geometry, material and halo are
// cached per weapon; the glow is a sprite rather than a real light — adding
// or removing a light recompiles every material in the scene, and the shot
// that fires the shell is the worst possible moment for a stutter.
const SHELL_VISUALS = {
  grenade:  { size: [0.16, 0.16, 0.22], body: 0x3c4c30, glow: 0xffb347, halo: 0.9 },
  rocket:   { size: [0.14, 0.14, 0.46], body: 0x8a2f22, glow: 0xff6a2a, halo: 1.5 },
  mininuke: { size: [0.26, 0.26, 0.80], body: 0x555b63, glow: 0xffe04a, halo: 2.6 },
  // not a weapon — the trail of a falling meteor reuses this visual table
  meteor:   { size: [0.3, 0.3, 0.3], body: 0x33231a, glow: 0xff7a2a, halo: 2.4 },
};
const shellGeoms = new Map();
const shellMats = new Map();
const shellHalos = new Map();
let glowTexture = null;

function makeGlowMaterial(colorHex) {
  if (!glowTexture) {
    // soft radial falloff, shared by every glow in the game
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.35, 'rgba(255,255,255,0.5)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    glowTexture = new THREE.CanvasTexture(c);
  }
  return new THREE.SpriteMaterial({
    map: glowTexture, color: colorHex, transparent: true,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
}

function makeShellMesh(key) {
  const v = SHELL_VISUALS[key];
  if (!shellGeoms.has(key)) {
    shellGeoms.set(key, new THREE.BoxGeometry(v.size[0], v.size[1], v.size[2]));
    shellMats.set(key, new THREE.MeshLambertMaterial({ color: v.body, emissive: v.glow, emissiveIntensity: 0.85 }));
    shellHalos.set(key, makeGlowMaterial(v.glow));
  }
  const mesh = new THREE.Mesh(shellGeoms.get(key), shellMats.get(key));
  const halo = new THREE.Sprite(shellHalos.get(key));
  halo.scale.setScalar(v.halo);
  mesh.add(halo);
  return mesh;
}

function removeShell(p) {
  if (p.mesh) scene.remove(p.mesh);
  p.mesh = null;
}

// A bright tracer dot per frame: the shell stays visible against the terrain,
// and the trail glows in the weapon's colour instead of smudging grey.
function spawnShellTrail(p) {
  if (Math.random() > 0.55) return;
  if (particleData.length >= MAX_PARTICLES) return;
  const v = SHELL_VISUALS[p.key];
  particleData.push({
    x: p.x + (Math.random() - 0.5) * 0.12,
    y: p.y + (Math.random() - 0.5) * 0.12,
    z: p.z + (Math.random() - 0.5) * 0.12,
    vx: (Math.random() - 0.5) * 0.5,
    vy: (Math.random() - 0.5) * 0.5,
    vz: (Math.random() - 0.5) * 0.5,
    life: 0.28 + Math.random() * 0.22,
    r: ((v.glow >> 16) & 255) / 255,
    g: ((v.glow >> 8) & 255) / 255,
    b: (v.glow & 255) / 255,
  });
}

// Shells fly under gravity in sub-steps (a fast one must not tunnel through a
// one-block wall) and detonate on the first solid block or creature they touch.
function updateProjectiles(dt) {
  for (let i = projectiles.length - 1; i >= 0; i--) {
    const p = projectiles[i];
    const w = WEAPONS[p.key];
    p.t += dt;
    if (p.t > 10 || p.y < -8) { removeShell(p); projectiles.splice(i, 1); continue; }
    const speed = Math.hypot(p.vx, p.vy, p.vz);
    const steps = Math.max(1, Math.ceil((speed * dt) / 0.4));
    let hit = false;
    for (let s = 0; s < steps && !hit; s++) {
      const h = dt / steps;
      p.vy -= w.gravity * h;
      p.x += p.vx * h;
      p.y += p.vy * h;
      p.z += p.vz * h;
      if (BLOCKS[getBlock(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z))].solid) {
        hit = true;
        break;
      }
      for (const mob of creatureMgr.creatures.values()) {
        const hw = mob.species.width / 2 + 0.25;
        if (Math.abs(mob.x - p.x) <= hw && Math.abs(mob.z - p.z) <= hw &&
            p.y >= mob.y - 0.25 && p.y <= mob.y + mob.species.height + 0.25) {
          hit = true;
          break;
        }
      }
    }
    if (hit) {
      projectiles.splice(i, 1);
      removeShell(p);
      explode(p.x, p.y, p.z, w);
    } else if (p.mesh) {
      // keep the visible shell on its simulated position, nose first
      p.mesh.position.set(p.x, p.y, p.z);
      p.mesh.lookAt(p.x + p.vx, p.y + p.vy, p.z + p.vz);
      spawnShellTrail(p);
    }
  }
}

// A detonation: every breakable cell of the sphere goes, everything alive
// near the impact dies with it, and the sea flows into the crater — but only
// as far as the sphere (a general flood would drain a whole cave system with
// one underwater mini nuke).
// opts.transient: the crater does not go into `edits` (meteors from the sky).
// opts.shakeMul: camera-shake multiplier — a meteor landing far away is a
// rumble on the horizon, not an earthquake underfoot.
function explode(x, y, z, w, opts = {}) {
  const put = opts.transient ? setBlockTransient : setBlock;
  const crater = explosionCells(x, y, z, w.radius);
  for (const [cx, cy, cz] of crater) {
    const id = getBlock(cx, cy, cz);
    if (id === B.AIR || id === B.WATER || !BLOCKS[id].breakable) continue;
    put(cx, cy, cz, B.AIR);
  }

  // water floods the crater instead of leaving a dry pocket with a floating
  // sheet of water on top; nothing outside the sphere is touched
  for (const [fx, fy, fz] of floodCrater(getBlock, crater)) {
    put(fx, fy, fz, B.WATER);
  }

  const killR = w.radius + 1.5;
  for (const mob of [...creatureMgr.creatures.values()]) {
    const dx = mob.x - x;
    const dy = mob.y + mob.species.height / 2 - y;
    const dz = mob.z - z;
    if (dx * dx + dy * dy + dz * dz > killR * killR) continue;
    // swimmers take their threat from three axes; everything else from two
    const res = mob.species.aquatic ? mob.hit(x, z, y, 999) : mob.hit(x, z, 999);
    if (res === 'died') killCreature(mob, true);
  }

  spawnExplosionParticles(x, y, z, w.radius);
  sfx.explosion(w.tier);
  shake = Math.min(1.4, (0.25 + w.radius * 0.06) * (opts.shakeMul !== undefined ? opts.shakeMul : 1));
  if (w.key === 'mininuke') toast('The mountain is gone', 2600);
}

function spawnExplosionParticles(x, y, z, radius) {
  const n = Math.min(180, 26 + Math.round(radius * radius * 0.55));
  for (let i = 0; i < n; i++) {
    if (particleData.length >= MAX_PARTICLES) break;
    const a = Math.random() * Math.PI * 2;
    const b = Math.random() * Math.PI - Math.PI / 2;
    const rr = Math.cbrt(Math.random()) * radius * 0.75;
    const px = x + Math.cos(a) * Math.cos(b) * rr;
    const py = y + Math.sin(b) * rr * 0.8 + 0.3;
    const pz = z + Math.sin(a) * Math.cos(b) * rr;
    const fire = Math.random() < 0.45;
    particleData.push({
      x: px, y: py, z: pz,
      vx: (px - x) * 1.6 + (Math.random() - 0.5) * 2,
      vy: 2 + Math.random() * 5,
      vz: (pz - z) * 1.6 + (Math.random() - 0.5) * 2,
      life: 0.4 + Math.random() * 0.5,
      r: fire ? 1 : 0.4, g: fire ? 0.55 : 0.38, b: fire ? 0.15 : 0.36,
    });
  }
}

// -------------------------------------------------------------- pickups
// Cave caches and humanoid drops are the same thing on the ground: a small
// spinning box you walk into. One of each type — a weapon you already carry
// stays on the ground.

function pickupMaterial(key) {
  let m = pickupMats.get(key);
  if (!m) {
    const col = WEAPONS[key].color;
    m = new THREE.MeshLambertMaterial({ color: col, emissive: col, emissiveIntensity: 0.35 });
    pickupMats.set(key, m);
  }
  return m;
}

function spawnPickup(key, x, y, z, id) {
  if (!WEAPONS[key]) return;
  if (pickups.some((p) => p.id === id)) return;
  if (!pickupGeo) pickupGeo = new THREE.BoxGeometry(0.42, 0.42, 0.42);
  const mesh = new THREE.Mesh(pickupGeo, pickupMaterial(key));
  mesh.position.set(x, y + 0.4, z);
  scene.add(mesh);
  pickups.push({ id, key, x, y, z, mesh, t: Math.random() * 10, tauntT: 0, drop: id.indexOf('drop:') === 0 });
}

function removePickup(i) {
  scene.remove(pickups[i].mesh);
  pickups.splice(i, 1);
}

function updatePickups(dt) {
  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i];
    p.t += dt;
    p.mesh.rotation.y = p.t * 1.7;
    p.mesh.position.y = p.y + 0.4 + Math.sin(p.t * 2.3) * 0.12;
    const dx = p.x - player.x;
    const dy = p.y - player.y;
    const dz = p.z - player.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    // drops wander off after a while; cave caches stay where they were found
    if (p.drop && d2 > 48400) { removePickup(i); continue; }
    if (d2 < 2.9) { // within ~1.7 blocks
      if (arsenal.has(p.key)) {
        p.tauntT -= dt;
        if (p.tauntT <= 0 && d2 < 5) {
          p.tauntT = 4;
          toast('You already carry a ' + WEAPONS[p.key].name, 1600);
        }
      } else {
        acquireWeapon(p.key);
        removePickup(i);
      }
    }
  }
}

// Cave caches are a pure function of the seed, like every other settlement
// probe: scan the chunks around the player (a few per frame, they are cheap)
// and drop the caches they hold into the world.
function scanCaveCaches() {
  const pcx = Math.floor(player.x / CHUNK_X);
  const pcz = Math.floor(player.z / CHUNK_Z);
  let budget = 4;
  for (let dz = -2; dz <= 2; dz++) {
    for (let dx = -2; dx <= 2; dx++) {
      const cx = pcx + dx;
      const cz = pcz + dz;
      const key = chunkKey(cx, cz);
      if (caveChunksSeen.has(key)) continue;
      const chunk = chunks.get(key);
      if (!chunk || !chunk.data) continue; // the chunk is not ready yet
      if (budget-- <= 0) return;           // the rest next frame
      caveChunksSeen.add(key);
      for (const c of chunkWeaponCaches(worldSeed, gen, cx, cz)) {
        if (!arsenal.has(c.weapon)) {
          spawnPickup(c.weapon, c.x, c.y, c.z, 'cave:' + key + ':' + c.x + ',' + c.y + ',' + c.z);
        }
      }
    }
  }
  // forget far chunks so a cache left unclaimed comes back on a later visit
  if (caveChunksSeen.size > 64) {
    for (const key of Array.from(caveChunksSeen)) {
      const p = key.split(',');
      if (Math.max(Math.abs(+p[0] - pcx), Math.abs(+p[1] - pcz)) > 4) caveChunksSeen.delete(key);
    }
  }
}

// -------------------------------------------------------------------- HUD
function selectSlot(i) {
  selectedSlot = i;
  refreshHotbarSelection();
  toast(blockName(HOTBAR[i]), 1100);
}

// The hotbar strip shows either the block palette or the owned weapons,
// depending on the mode; V swaps. Icons: isometric block tiles from the atlas,
// flat pixel-art guns for the weapons.
function rebuildHotbar() {
  const bar = $('hotbar');
  bar.innerHTML = '';
  const makeSlot = (icon, i, onPick) => {
    const slot = document.createElement('div');
    slot.className = 'slot' + (i === (hotbarMode === 'blocks' ? selectedSlot : weaponSlot) ? ' selected' : '');
    icon.className = 'icon';
    slot.appendChild(icon);
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String((i + 1) % 10);
    slot.appendChild(num);
    slot.addEventListener('click', onPick);
    bar.appendChild(slot);
  };

  if (hotbarMode === 'blocks') {
    const tileCanvas = (tile) => {
      const c = document.createElement('canvas');
      c.width = c.height = 16;
      c.getContext('2d').drawImage(
        atlasTexture.image,
        (tile % 16) * 16, Math.floor(tile / 16) * 16, 16, 16,
        0, 0, 16, 16
      );
      return c;
    };
    const tiles = [];
    for (let t = 0; t < 19; t++) tiles[t] = tileCanvas(t);
    HOTBAR.forEach((id, i) => makeSlot(blockIcon(id, tiles, 96), i, () => selectSlot(i)));
  } else {
    currentWeaponList().forEach((w, i) => makeSlot(weaponIcon(w.key, 96), i, () => selectWeaponSlot(i)));
  }
}

function refreshHotbarSelection() {
  const idx = hotbarMode === 'blocks' ? selectedSlot : weaponSlot;
  document.querySelectorAll('#hotbar .slot').forEach((s, i) => s.classList.toggle('selected', i === idx));
}

let toastTimer = 0;
function toast(text, ms = 1600) {
  const el = $('toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

function showOverlay(which) {
  $('overlay').style.display = which ? 'flex' : 'none';
  $('overlay-start').style.display = which === 'start' ? 'block' : 'none';
  $('overlay-pause').style.display = which === 'pause' ? 'block' : 'none';
  if (which === 'pause') {
    $('btn-resume').style.display = started ? 'inline-block' : 'none';
  }
}

function setProgress(frac, label) {
  $('progress-fill').style.width = Math.round(frac * 100) + '%';
  if (label) $('progress-label').textContent = label;
}

function takeScreenshot() {
  renderer.render(scene, camera);
  try {
    const url = renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = url;
    a.download = 'mineqwhen-' + Date.now() + '.png';
    a.click();
    toast('Screenshot saved');
  } catch (e) {
    toast('Screenshot failed');
  }
}

// ------------------------------------------------------------------- save
function saveGame() {
  if (!started) return;
  writeSave({
    seed: worldSeed,
    edits: Array.from(edits.entries()),
    player: {
      x: player.x, y: player.y, z: player.z,
      yaw: player.yaw, pitch: player.pitch, flying: player.flying,
    },
    savedAt: Date.now(),
  });
}

let pendingPlayer = null;

// ------------------------------------------------------------------- boot
async function boot() {
  // seed: URL param wins, otherwise existing save, otherwise random
  const urlSeed = new URLSearchParams(location.search).get('seed');
  const save = loadSave();
  if (urlSeed !== null && !isNaN(parseInt(urlSeed, 10))) {
    worldSeed = parseInt(urlSeed, 10) | 0;
  } else if (save) {
    worldSeed = save.seed;
  } else {
    worldSeed = (Math.random() * 0x7fffffff) | 0;
  }
  // A save belongs to the world only if the seeds match: ignore a stale save
  // when playing a different seed instead of mixing worlds together (and
  // keep edits when the URL seed points at the very world we saved).
  if (save && save.seed === worldSeed) {
    for (const [k, v] of parseEdits(save.edits)) edits.set(k, v);
    if (save.player) {
      pendingPlayer = save.player;
      playerSpawn = { x: save.player.x, y: save.player.y, z: save.player.z };
    }
  }
  try { localStorage.setItem(SAVE_KEY_SEED, String(worldSeed)); } catch (e) { /* ignore */ }

  gen = new WorldGen(worldSeed);
  creatureMgr = new CreatureManager(worldSeed, gen);
  loadArsenal();

  try {
    initScene();
  } catch (e) {
    showFatal('WebGL could not be initialised on this device/browser.');
    return;
  }

  player = new Player(0, WORLD_HEIGHT - 6, 0);
  initInput();
  initUI();
  updateViewModel();

  // preload chunks around the player's landing spot with a progress bar
  // (the saved position when returning to a world, otherwise the spawn)
  const spawn = findSpawn(gen);
  if (!pendingPlayer) playerSpawn = spawn;
  const scx = Math.floor(spawn.x / CHUNK_X);
  const scz = Math.floor(spawn.z / CHUNK_Z);

  const needed = [];
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) needed.push([scx + dx, scz + dz]);
  }

  await new Promise((resolve) => {
    let done = 0;
    const step = () => {
      for (const [cx, cz] of needed) {
        const key = chunkKey(cx, cz);
        if (!chunks.has(key) || !chunks.get(key).data) {
          let chunk = chunks.get(key);
          if (!chunk) {
            chunk = { cx, cz, data: null, meshes: [], dirty: false };
            chunks.set(key, chunk);
          }
          chunk.data = gen.generateChunk(cx, cz);
          applyEditsToChunk(chunk);
          done++;
        }
      }
      setProgress(done / needed.length, 'Generating terrain…');
      if (done >= needed.length) {
        // Mesh everything whose 3x3 neighbourhood is complete; border chunks
        // get meshed by the game loop once surrounding chunks stream in.
        for (const [cx, cz] of needed) {
          const chunk = chunks.get(chunkKey(cx, cz));
          if (chunk && chunk.data && neighborsHaveData(chunk)) {
            buildChunkMeshes(chunk);
          }
        }
        setProgress(1, 'Ready!');
        resolve();
      } else {
        requestAnimationFrame(step);
      }
    };
    requestAnimationFrame(step);
  });

  // place player
  if (pendingPlayer) {
    player.x = pendingPlayer.x;
    player.y = pendingPlayer.y;
    player.z = pendingPlayer.z;
    player.yaw = pendingPlayer.yaw || 0;
    player.pitch = pendingPlayer.pitch || 0;
    player.flying = !!pendingPlayer.flying;
    pendingPlayer = null;
  } else {
    player.x = playerSpawn.x;
    player.y = playerSpawn.y;
    player.z = playerSpawn.z;
  }

  // fill block average colors (for break particles)
  fillAvgColors();

  // debug/testing hook (harmless in production, handy in devtools)
  window.__mq = {
    get player() { return player; },
    get chunks() { return chunks; },
    get creatures() { return creatureMgr ? creatureMgr.creatures : new Map(); },
    // the manager itself: the spawn bookkeeping lives there
    get manager() { return creatureMgr; },
    save: () => saveGame(),
    get fps() { return fpsEma; },
    get renderer() { return renderer; },
    get scene() { return scene; },
    get camera() { return camera; },
    get seed() { return worldSeed; },
    // the world's vertical bounds: the tests sample columns, so they need to
    // know where the sky ends and where the sea starts
    get worldHeight() { return WORLD_HEIGHT; },
    get seaLevel() { return SEA_LEVEL; },
    get treeLine() { return TREE_LINE; },
    getBlock,
    setBlock,
    B,          // the block registry: the browser tests name blocks, not ids
    // villages are pure seed logic: handy to jump to one from the console
    nearestVillage: (dist = 1024) => nearestVillage(worldSeed, gen, player.x, player.z, dist),
    // ... and so is the nearest patch of water deep enough for sea life
    nearestSea: (dist = 512, minDepth = 3) => nearestSea(gen, player.x, player.z, minDepth, dist),
    nearestCity: (dist = 2048) => nearestCity(worldSeed, gen, player.x, player.z, dist),
    nearestCastle: (dist = 4096) => nearestCastle(worldSeed, gen, player.x, player.z, dist),
    nearestPort: (dist = 2048) => nearestPort(worldSeed, gen, player.x, player.z, dist),
    // wonders: one of each kind per world, so there is only one to find
    nearestLandmark: (dist = 8192) => nearestLandmark(worldSeed, gen, player.x, player.z, dist),
    nearestDragon: (dist = 8192) => nearestDragon(worldSeed, gen, player.x, player.z, dist),
    // weapons: the hooks the browser test (and devtools) drive
    arsenal: () => Array.from(arsenal),
    hotbarMode: () => hotbarMode,
    toggleHotbar,
    giveWeapon: (k) => {
      if (!WEAPONS[k]) return;
      arsenal.add(k);
      saveArsenal();
      rebuildHotbar();
    },
    selectWeapon: (i) => {
      const list = currentWeaponList();
      if (i >= 0 && i < list.length) selectWeaponSlot(i);
    },
    shoot: () => { lastShotMs = 0; doFire(); },
    killCreature: (id) => {
      const c = creatureMgr.creatures.get(id);
      if (c) killCreature(c, true);
    },
    // the end of the world: state summary, and the trigger itself so the
    // browser test (and a curious console) can start it without a dragon
    apocalypse: () => (apoc ? {
      t: apoc.t, dark: apocalypseDarken(apoc), finished: apoc.finished,
      spawns: apoc.nextSpawn, impacts: apoc.nextImpact,
    } : null),
    startApocalypse,
    get projectiles() { return projectiles.length; },
    get pickups() { return pickups.map((p) => ({ key: p.key, x: p.x, y: p.y, z: p.z })); },
    spawnPickup,
    viewModelKey: () => (viewModel ? viewModel.key : null),
    // how many creatures actually have a rig in the scene, by kind: the
    // browser test uses this instead of walking the scene graph
    rigCount: () => {
      const out = { total: creatureRigs.size, citizen: 0, villager: 0, flying: 0, dragon: 0, sea: 0, animal: 0 };
      for (const id of creatureRigs.keys()) {
        const mob = creatureMgr.creatures.get(id);
        if (!mob) continue;
        const sp = mob.species;
        if (sp.key === 'citizen') out.citizen++;
        else if (sp.dragon) out.dragon++;
        else if (sp.flying) out.flying++;
        else if (sp.humanoid) out.villager++;
        else if (sp.aquatic) out.sea++;
        else out.animal++;
      }
      return out;
    },
  };

  $('btn-play').disabled = false;
  $('btn-play').textContent = 'Play';
}

function fillAvgColors() {
  // recompute averages directly from the atlas texture image
  const img = atlasTexture.image; // canvas
  const ctx = img.getContext('2d');
  for (const idStr of Object.keys(BLOCKS)) {
    const id = Number(idStr);
    const def = BLOCKS[id];
    if (id === B.AIR) continue;
    const tile = def.tex.all !== undefined ? def.tex.all : def.tex.top;
    const tx = (tile % 16) * 16;
    const ty = Math.floor(tile / 16) * 16;
    const data = ctx.getImageData(tx, ty, 16, 16).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 128) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
    }
    if (n === 0) { r = 200; g = 200; b = 200; n = 1; }
    blockAvgColors.set(id, [r / n / 255, g / n / 255, b / n / 255]);
  }
}

function initUI() {
  // HUD only appears once the game starts
  $('hotbar').style.display = 'none';
  $('crosshair').style.display = 'none';

  rebuildHotbar();

  $('btn-play').addEventListener('click', () => {
    initAudio();
    resumeAudio();
    started = true;
    paused = false;
    $('hotbar').style.display = 'flex';
    $('crosshair').style.display = 'block';
    showOverlay(null);
    requestLock();
  });
  $('btn-resume').addEventListener('click', () => {
    paused = false;
    showOverlay(null);
    requestLock();
  });
  $('btn-newworld').addEventListener('click', () => {
    if (confirm('Start a new world? Your current world will be replaced on the next autosave.')) {
      clearSave();
      location.href = location.pathname + '?seed=' + ((Math.random() * 0x7fffffff) | 0);
    }
  });

  renderer.domElement.addEventListener('click', () => {
    if (started && paused) {
      paused = false;
      showOverlay(null);
      requestLock();
    }
  });
}

function showFatal(msg) {
  const el = $('fatal');
  el.style.display = 'flex';
  $('fatal-msg').textContent = msg;
}

// ------------------------------------------------------------ main loop
function frame(now) {
  requestAnimationFrame(frame);
  if (!renderer || !player) return;
  const dt = Math.min(0.05, (now - lastTime) / 1000 || 0.016);
  lastTime = now;
  fpsEma += (1 / Math.max(dt, 1e-4) - fpsEma) * 0.05;

  const pcx = Math.floor(player.x / CHUNK_X);
  const pcz = Math.floor(player.z / CHUNK_Z);

  updateChunks(pcx, pcz, GEN_BUDGET, MESH_BUDGET);

  // input
  const input = {
    fwd: (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0),
    strafe: (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0),
    jump: keys.has('Space'),
    sneak: keys.has('ShiftLeft') || keys.has('ShiftRight'),
    sprint: keys.has('ControlLeft') || keys.has('ControlRight'),
  };

  if (started && !paused) {
    const wasInWater = player.inWater;
    player.update(input, getBlock, dt);
    if (player.inWater && !wasInWater && Math.abs(player.vy) > 4) sfx.splash();

    // hold-to-repeat actions: weapons fire on their own rate (the machine gun
    // is automatic, everything else is rate-limited inside doFire), blocks on
    // a fixed cadence
    const nowMs = performance.now();
    if (mouseDown.left) {
      if (hotbarMode === 'weapons') doFire();
      else if (nowMs - lastAction > 240) { doBreak(); lastAction = nowMs; }
    }
    if (mouseDown.right && hotbarMode === 'blocks' && nowMs - lastAction > 240) { doPlace(); lastAction = nowMs; }

    // weapons in flight and weapons on the ground
    updateProjectiles(dt);
    updatePickups(dt);
    scanCaveCaches();
    updateApocalypse(dt);

    // footsteps
    if (player.onGround && (input.fwd || input.strafe) && !player.flying) {
      bobPhase += dt * 9;
      if (Math.sin(bobPhase) > 0.96) {
        const below = getBlock(Math.floor(player.x), Math.floor(player.y - 0.5), Math.floor(player.z));
        sfx.step(BLOCKS[below] ? BLOCKS[below].sound : 'soft');
      }
    }

    // autosave
    saveTimer += dt;
    if (saveTimer > 20) { saveTimer = 0; saveGame(); }
  }

  // creatures: spawn/despawn + simulate (frozen while paused, alive on title)
  if (creatureMgr) {
    const simDt = (!started || !paused) ? dt : 0;
    creatureMgr.update(player.x, player.z, getBlock, simDt, chunkReady);
    syncCreatureRigs(simDt);
    // occasional distant calls, at most one every 1.4s
    const nowMs = performance.now();
    for (const mob of creatureMgr.calls) {
      if (nowMs - lastCallTime <= 1400) break;
      // sea life only carries through the water, and a call it cannot deliver
      // must not eat the slot either
      if (mob.species.aquatic && !player.inWater) continue;
      if (mob.species.dragon) sfx.dragon();
      else if (mob.species.flying) sfx.bird(mob.species.key);
      else if (mob.species.humanoid) sfx.villager();
      else if (mob.species.aquatic) sfx.seaCall(mob.species);
      else sfx.call(mob.species.callRate);
      lastCallTime = nowMs;
      break;
    }
    // poof where a swimmer gave up on the dry land it was stranded on
    for (const mob of creatureMgr.stranded) {
      spawnPoofParticles(mob.x, mob.y, mob.z, speciesParticleColor(mob.species.key, mob.variant), 10);
    }
    if (simDt > 0) {
      emitBubbles(simDt);
      emitDragonBreath(simDt);
      emitLandedDragons();
    }
  }

  // announce whatever you walk into: a village, a city, a castle or a port
  if (started && !paused) {
    const vkey = pcx + ',' + pcz;
    if (vkey !== villageCheckKey) {
      villageCheckKey = vkey;
      const place = nearestPlace(worldSeed, gen, player.x, player.z);
      if (place) {
        if (place.id !== lastPlaceSeen) {
          lastPlaceSeen = place.id;
          toast(place.label + ' ' + place.name, 2600);
        }
      } else {
        lastPlaceSeen = null;
      }
    }
    // and the first time a dragon gets close enough to be worth mentioning
    const dragon = [...creatureMgr.creatures.values()].find((c) => c.species.dragon && c.hp > 0);
    if (dragon) {
      const dist = Math.hypot(dragon.x - player.x, dragon.z - player.z);
      if (dist < 240 && lastDragonSeen !== dragon.id) {
        lastDragonSeen = dragon.id;
        toast('A dragon circles over the peaks', 3200);
        sfx.dragon();
      }
    } else {
      lastDragonSeen = null;
    }
  }

  // camera: orbit around spawn on the title screen, first-person in game
  if (!started) {
    const a = now * 0.00012;
    const r = 26;
    camera.position.set(
      playerSpawn.x + Math.cos(a) * r,
      playerSpawn.y + 16,
      playerSpawn.z + Math.sin(a) * r
    );
    camera.lookAt(playerSpawn.x, playerSpawn.y - 2, playerSpawn.z);
    if (viewModel) viewModel.group.visible = false;
  } else {
    const bob = (player.onGround && !player.flying && (input.fwd || input.strafe))
      ? Math.sin(bobPhase) * 0.045 : 0;
    camera.position.set(player.x, player.eyeY() + bob, player.z);
    camera.rotation.set(player.pitch, player.yaw, 0);
    // explosions shake the camera; the view model rides along
    if (shake > 0) {
      camera.position.x += (Math.random() - 0.5) * shake * 0.3;
      camera.position.y += (Math.random() - 0.5) * shake * 0.3;
      shake = Math.max(0, shake - dt * 2.2);
    }
    if (viewModel) {
      viewModel.group.visible = true;
      animateViewModel(viewModel, dt, {
        moving: player.onGround && !player.flying && (input.fwd || input.strafe),
        bobPhase,
        sway: now * 0.001,
      });
    }
  }

  // sky & clouds follow camera
  skyDome.position.copy(camera.position);
  clouds.position.x = camera.position.x;
  clouds.position.z = camera.position.z;
  clouds.material.map.offset.x = (now * 0.000004) % 1;
  clouds.material.map.offset.y = (now * 0.0000015) % 1;

  // underwater effects
  const nowUnder = player.underwater;
  if (nowUnder !== underwater) {
    underwater = nowUnder;
    $('underwater').style.display = underwater ? 'block' : 'none';
    if (underwater) {
      scene.fog.color.copy(WATER_FOG);
      scene.fog.near = 2;
      scene.fog.far = 26;
      renderer.setClearColor(WATER_FOG);
    } else {
      scene.fog.color.copy(FOG_COLOR);
      scene.fog.near = FOG_NEAR;
      scene.fog.far = FOG_FAR;
      renderer.setClearColor(FOG_COLOR);
    }
  }

  // the apocalypse repaints the sky on top of everything above (including the
  // underwater restore, which runs only on the transition)
  if (apoc) applyApocalypseSky();

  // selection outline
  const hit = (started && !paused)
    ? raycast(getBlock, eyePosition(), player.lookDir(), REACH)
    : null;
  if (hit) {
    selectionBox.visible = true;
    selectionBox.position.set(hit.x + 0.5, hit.y + 0.5, hit.z + 0.5);
  } else {
    selectionBox.visible = false;
  }

  updateParticles(dt);

  // debug
  if (showDebug) {
    const pop = [];
    if (creatureMgr && creatureMgr.villagerCount) pop.push(`${creatureMgr.villagerCount} villagers`);
    if (creatureMgr && creatureMgr.citizenCount) pop.push(`${creatureMgr.citizenCount} citizens`);
    if (creatureMgr && creatureMgr.seaCount) pop.push(`${creatureMgr.seaCount} sea`);
    if (creatureMgr && creatureMgr.birdCount) pop.push(`${creatureMgr.birdCount} birds`);
    if (creatureMgr && creatureMgr.dragonCount) pop.push(`${creatureMgr.dragonCount} dragon`);
    $('debug').innerHTML =
      `FPS ${fpsEma.toFixed(0)}<br>` +
      `XYZ ${player.x.toFixed(1)} / ${player.y.toFixed(1)} / ${player.z.toFixed(1)}<br>` +
      `chunk ${pcx}, ${pcz} · loaded ${chunks.size}<br>` +
      `mobs ${creatureMgr ? creatureMgr.creatures.size : 0}` +
      (pop.length ? ` (${pop.join(', ')})` : '') + '<br>' +
      `tris ${renderer.info.render.triangles.toLocaleString()}<br>` +
      `${player.flying ? 'flying' : player.inWater ? 'swimming' : player.onGround ? 'ground' : 'air'}<br>` +
      `seed ${worldSeed}`;
  }

  renderer.render(scene, camera);
}

// ---------------------------------------------------------------- apocalypse
// The dragon is dead: the sky goes out over a minute and four hundred
// meteors rain down, each one a rocket-sized crater. The schedule is pure
// logic (apocalypse.js); this is the theatre around it — falling rocks, fire
// trails, and the sky darkening while they fall.

const METEOR_WEAPON = { key: 'meteor', name: 'Meteor', tier: 5, radius: METEOR_RADIUS };

function startApocalypse() {
  if (apoc) return;
  // Seeded by the world and where you stood when it happened: the same kill
  // in the same place always rains the same rain.
  const seed = (worldSeed ^ (Math.floor(player.x) * 0x9e3779b9) ^ (Math.floor(player.z) * 0x85ebca6b)) | 0;
  apoc = createApocalypse(seed, player.x, player.z);
  toast('The dragon is dead. The sky turns black…', 4200);
  sfx.dragon();
}

function makeMeteorMesh() {
  if (!meteorGeo) {
    meteorGeo = new THREE.SphereGeometry(0.8, 8, 6);
    meteorMat = new THREE.MeshBasicMaterial({ color: 0xff8a3a });
    meteorHaloMat = makeGlowMaterial(0xff6a2a);
  }
  const mesh = new THREE.Mesh(meteorGeo, meteorMat);
  const halo = new THREE.Sprite(meteorHaloMat);
  halo.scale.setScalar(3.4);
  mesh.add(halo);
  return mesh;
}

// The block a meteor lands on: the first one the sky sees from the top down.
// The spread is smaller than the loaded radius, so by the time anything
// falls this is a real surface, not the stone of an unloaded chunk.
function columnTop(mx, mz) {
  for (let y = WORLD_HEIGHT - 1; y > 1; y--) {
    const id = getBlock(mx, y, mz);
    if (id !== B.AIR && id !== B.WATER) return y;
  }
  return 1;
}

// A dragon that has just hit the ground: dust, a thud, and whatever shake
// the distance allows. The corpse stays where it fell.
function emitLandedDragons() {
  for (const mob of creatureMgr.creatures.values()) {
    if (!mob.species.dragon || !mob.landed || mob.landedFx) continue;
    mob.landedFx = true;
    spawnPoofParticles(mob.x, mob.y + 1, mob.z, 0x7a6a52, 26);
    sfx.explosion(1);
    const dist = Math.hypot(mob.x - player.x, mob.z - player.z);
    if (dist < 70) shake = Math.max(shake, 0.15 + 0.55 * (1 - dist / 70));
  }
}

function updateApocalypse(dt) {
  if (!apoc) return;
  const ev = stepApocalypse(apoc, dt);

  // rocks appear high above the column they are about to erase
  for (const m of ev.spawns) {
    const mx = Math.floor(m.x);
    const mz = Math.floor(m.z);
    m.gy = columnTop(mx, mz);
    m.vy = METEOR_APEX / METEOR_FALL_TIME;
    m.key = 'meteor'; // for the shared shell-trail visuals
    m.y = m.gy + METEOR_APEX; // the trail reads m.x/m.y/m.z like any shell
    m.mesh = makeMeteorMesh();
    m.mesh.position.set(m.x, m.gy + METEOR_APEX, m.z);
    scene.add(m.mesh);
    meteorFlying.push(m);
  }

  // the schedule, not the mesh, decides when a meteor detonates: the blast
  // is a rocket's, the crater is transient, and the shake fades with distance
  for (const m of ev.impacts) {
    if (m.mesh) { scene.remove(m.mesh); m.mesh = null; }
    const dist = Math.hypot(m.x - player.x, m.z - player.z);
    const near = Math.max(0.05, Math.min(1, 1.3 - dist / 90));
    explode(m.x, m.gy, m.z, METEOR_WEAPON, { transient: true, shakeMul: near });
  }

  for (let i = meteorFlying.length - 1; i >= 0; i--) {
    const m = meteorFlying[i];
    if (!m.mesh) { meteorFlying.splice(i, 1); continue; }
    m.mesh.position.y -= m.vy * dt;
    m.y = m.mesh.position.y;
    spawnShellTrail(m);
  }

  if (ev.finished) toast('The rain stops. The world is quiet.', 5200);
}

// The sky going out: lerped every frame from the constants (never from the
// uniforms, which are clones now) so the darkening is stable at any rate.
function applyApocalypseSky() {
  const k = apocalypseDarken(apoc);
  const u = skyDome.material.uniforms;
  u.uTop.value.copy(SKY_TOP).lerp(APOC_SKY_TOP, k);
  u.uHorizon.value.copy(SKY_HORIZON).lerp(APOC_SKY_HORIZON, k);
  u.uSunColor.value.copy(SUN_COLOR).lerp(APOC_SUN, k);
  if (!underwater) {
    scene.fog.color.copy(FOG_COLOR).lerp(APOC_FOG, k);
    renderer.setClearColor(scene.fog.color);
  }
  hemiLight.intensity = 0.45 * (1 - 0.75 * k);
  sunLight.intensity = 0.62 * (1 - 0.85 * k);
  clouds.material.color.setScalar(1 - 0.75 * k);
  clouds.material.opacity = 0.55 * (1 - 0.55 * k);
}

// ------------------------------------------------------------------- start
window.addEventListener('DOMContentLoaded', () => {
  showOverlay('start');
  setProgress(0, 'Warming up…');
  boot().catch((e) => {
    console.error(e);
    showFatal('Failed to start: ' + (e && e.message ? e.message : e));
  });
  requestAnimationFrame(frame);
});

window.addEventListener('beforeunload', saveGame);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) saveGame();
});