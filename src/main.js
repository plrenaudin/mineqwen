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
import { nearestDragon } from './birds.js';
import { buildCreatureRig, animateCreatureRig } from './mobmodels.js';
import { buildTextures, blockIcon } from './textures.js';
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

// ------------------------------------------------------------------- state
const $ = (id) => document.getElementById(id);

let renderer, scene, camera, atlasTexture;
let solidMaterial, cutoutMaterial, waterMaterial;
let skyDome, clouds, selectionBox;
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

  // lights
  const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x9a8f76, 0.45);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffe9c4, 0.62);
  sun.position.copy(SUN_DIR).multiplyScalar(100);
  scene.add(sun);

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
      uTop: { value: SKY_TOP },
      uHorizon: { value: SKY_HORIZON },
      uSunDir: { value: SUN_DIR },
      uSunColor: { value: new THREE.Color(1.0, 0.92, 0.72) },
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
 * The settlement the player is standing in, nearest first: a city swallows its
 * villages, and a castle or a port wins over anything smaller it covers.
 * @returns {{ id: string, name: string, label: string } | null}
 */
function nearestPlace(seed, gen, x, z) {
  const near = 120;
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
    if (e.code.startsWith('Digit')) {
      const d = parseInt(e.code.slice(5), 10);
      const slot = d === 0 ? 9 : d - 1;
      if (slot >= 0 && slot < HOTBAR.length) selectSlot(slot);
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
    if (e.button === 0) { mouseDown.left = true; doBreak(); lastAction = performance.now(); }
    else if (e.button === 2) { mouseDown.right = true; doPlace(); lastAction = performance.now(); }
    else if (e.button === 1) { e.preventDefault(); pickBlock(); }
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
    selectSlot((selectedSlot + dir + HOTBAR.length) % HOTBAR.length);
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
      if (mobHit.creature.hit(player.x, player.z) === 'died') killCreature(mobHit.creature);
      else sfx.hurt();
      return;
    }
  }

  if (!blockHit) return;
  const id = getBlock(blockHit.x, blockHit.y, blockHit.z);
  if (!BLOCKS[id].breakable) {
    toast('This block cannot be broken');
    return;
  }
  setBlock(blockHit.x, blockHit.y, blockHit.z, B.AIR);

  // plants resting on the broken block (flowers, tall grass) die with it
  for (let ay = blockHit.y + 1; ay < WORLD_HEIGHT; ay++) {
    const above = getBlock(blockHit.x, ay, blockHit.z);
    if (!BLOCKS[above].plant) break;
    setBlock(blockHit.x, ay, blockHit.z, B.AIR);
  }

  // water from the sea flows into the hole instead of leaving a dry pocket
  // (whose water ceiling would render as a floating sheet of water)
  for (const [fx, fy, fz] of floodWaterCells(getBlock, blockHit.x, blockHit.y, blockHit.z)) {
    setBlock(fx, fy, fz, B.WATER);
  }

  spawnBreakParticles(blockHit.x, blockHit.y, blockHit.z, id);
  sfx.breakBlock(BLOCKS[id].sound || 'soft');
}

function blockHitDistance(hit, eye) {
  return Math.hypot(hit.x + 0.5 - eye.x, hit.y + 0.5 - eye.y, hit.z + 0.5 - eye.z);
}

function killCreature(mob) {
  sfx.poof();
  spawnPoofParticles(mob.x, mob.y, mob.z, speciesParticleColor(mob.species.key, mob.variant), 16);
  if (mob.species.aquatic) sfx.splash();
  creatureMgr.remove(mob.id);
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

// -------------------------------------------------------------------- HUD
function selectSlot(i) {
  selectedSlot = i;
  const slots = document.querySelectorAll('#hotbar .slot');
  slots.forEach((s, idx) => s.classList.toggle('selected', idx === i));
  toast(blockName(HOTBAR[i]), 1100);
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

  try {
    initScene();
  } catch (e) {
    showFatal('WebGL could not be initialised on this device/browser.');
    return;
  }

  player = new Player(0, WORLD_HEIGHT - 6, 0);
  initInput();
  initUI();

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
    nearestDragon: (dist = 8192) => nearestDragon(worldSeed, gen, player.x, player.z, dist),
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

  // Hotbar icons are drawn from tiles sliced out of the atlas canvas.
  const bar = $('hotbar');
  bar.innerHTML = '';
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

  HOTBAR.forEach((id, i) => {
    const slot = document.createElement('div');
    slot.className = 'slot' + (i === selectedSlot ? ' selected' : '');
    const icon = blockIcon(id, tiles, 96);
    icon.className = 'icon';
    slot.appendChild(icon);
    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String((i + 1) % 10);
    slot.appendChild(num);
    slot.addEventListener('click', () => selectSlot(i));
    bar.appendChild(slot);
  });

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

    // hold-to-repeat actions
    const nowMs = performance.now();
    if (mouseDown.left && nowMs - lastAction > 240) { doBreak(); lastAction = nowMs; }
    if (mouseDown.right && nowMs - lastAction > 240) { doPlace(); lastAction = nowMs; }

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
    const dragon = [...creatureMgr.creatures.values()].find((c) => c.species.dragon);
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
  } else {
    const bob = (player.onGround && !player.flying && (input.fwd || input.strafe))
      ? Math.sin(bobPhase) * 0.045 : 0;
    camera.position.set(player.x, player.eyeY() + bob, player.z);
    camera.rotation.set(player.pitch, player.yaw, 0);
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