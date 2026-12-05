// Boxy creature models built from flat-coloured boxes (Minecraft style).
// Every part is merged into a single geometry with vertex colours, so each
// creature costs ~6 draw calls. Geometries and materials are shared per
// species; rigs are cheap Groups animated by animateCreatureRig() (quadruped
// gait, or the biped walk for the humanoid species).

import * as THREE from 'three';
import { PALETTES, SPECIES } from './creatures.js';

const TAU = Math.PI * 2;

// ---------------------------------------------------------------- helpers
function boxGeom(w, h, d, color, x = 0, y = 0, z = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  if (x !== 0 || y !== 0 || z !== 0) g.translate(x, y, z);
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    cols[i * 3] = c.r;
    cols[i * 3 + 1] = c.g;
    cols[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  return g;
}

// Concatenate box geometries into one vertex-coloured geometry.
function mergeGeoms(geoms) {
  let vCount = 0;
  let iCount = 0;
  for (const g of geoms) {
    vCount += g.attributes.position.count;
    iCount += g.index.count;
  }
  const pos = new Float32Array(vCount * 3);
  const norm = new Float32Array(vCount * 3);
  const col = new Float32Array(vCount * 3);
  const idx = new Uint16Array(iCount);
  let vo = 0;
  let io = 0;
  for (const g of geoms) {
    pos.set(g.attributes.position.array, vo * 3);
    norm.set(g.attributes.normal.array, vo * 3);
    col.set(g.attributes.color.array, vo * 3);
    const gi = g.index.array;
    for (let i = 0; i < gi.length; i++) idx[io + i] = gi[i] + vo;
    vo += g.attributes.position.count;
    io += gi.length;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.setIndex(new THREE.BufferAttribute(idx, 1));
  out.computeBoundingSphere();
  return out;
}

let creatureMaterial = null;
let flashMaterial = null;
function getCreatureMaterial() {
  if (!creatureMaterial) creatureMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
  return creatureMaterial;
}
function getFlashMaterial() {
  if (!flashMaterial) flashMaterial = new THREE.MeshLambertMaterial({ color: 0xff6655, emissive: 0x881f10 });
  return flashMaterial;
}

// ------------------------------------------------------- species geometry
// Models face -Z, origin at the feet. legOffsets are [x, z] hips; front is
// the negative-Z side. Geometry is cached per species and shared by rigs.
const geomCache = new Map();

function buildQuadruped(key, cfg) {
  const pal = PALETTES[key];
  const legGeom = boxGeom(cfg.legW, cfg.legH, cfg.legW, pal.leg, 0, -cfg.legH / 2, 0);
  const body = mergeGeoms(cfg.bodyGeoms);
  const head = mergeGeoms(cfg.headGeoms);
  return {
    legGeom,
    legOffsets: [[-cfg.legX, -cfg.legZ], [cfg.legX, -cfg.legZ], [-cfg.legX, cfg.legZ], [cfg.legX, cfg.legZ]],
    legH: cfg.legH,
    bodyGeom: body,
    headGeom: head,
    headPos: cfg.headPos,
  };
}

function buildSpeciesGeoms(key) {
  if (geomCache.has(key)) return geomCache.get(key);
  const pal = PALETTES[key];
  let g;

  if (key === 'sheep') {
    g = buildQuadruped(key, {
      legW: 0.16, legH: 0.5, legX: 0.2, legZ: 0.3,
      bodyGeoms: [boxGeom(0.66, 0.6, 0.95, pal.body, 0, 0.8, 0)],
      headPos: [0, 0.98, -0.48],
      headGeoms: [
        boxGeom(0.4, 0.42, 0.44, pal.head, 0, 0.02, -0.2),          // head
        boxGeom(0.05, 0.05, 0.03, pal.accent, -0.13, 0.08, -0.425), // eyes
        boxGeom(0.05, 0.05, 0.03, pal.accent, 0.13, 0.08, -0.425),
        boxGeom(0.05, 0.12, 0.08, pal.leg, -0.22, 0.02, -0.12),     // ears
        boxGeom(0.05, 0.12, 0.08, pal.leg, 0.22, 0.02, -0.12),
      ],
    });
  } else if (key === 'cow') {
    g = buildQuadruped(key, {
      legW: 0.18, legH: 0.55, legX: 0.24, legZ: 0.4,
      bodyGeoms: [
        boxGeom(0.78, 0.72, 1.25, pal.body, 0, 0.91, 0),            // body
        boxGeom(0.34, 0.5, 0.5, pal.patch, 0.24, 0.98, 0.28),       // patches
        boxGeom(0.4, 0.36, 0.44, pal.patch, -0.2, 1.12, -0.32),
        boxGeom(0.3, 0.16, 0.34, pal.udder, 0, 0.53, 0.38),         // udder
        boxGeom(0.07, 0.44, 0.07, pal.patch, 0, 1.0, 0.65),         // tail
      ],
      headPos: [0, 1.14, -0.66],
      headGeoms: [
        boxGeom(0.46, 0.5, 0.48, pal.head, 0, 0, -0.2),             // head
        boxGeom(0.3, 0.24, 0.14, pal.muzzle, 0, -0.14, -0.48),      // muzzle
        boxGeom(0.05, 0.05, 0.03, pal.eye, -0.16, 0.1, -0.425),     // eyes
        boxGeom(0.05, 0.05, 0.03, pal.eye, 0.16, 0.1, -0.425),
        boxGeom(0.09, 0.14, 0.09, pal.horn, -0.2, 0.3, -0.12),      // horns
        boxGeom(0.09, 0.14, 0.09, pal.horn, 0.2, 0.3, -0.12),
      ],
    });
  } else if (key === 'pig') {
    g = buildQuadruped(key, {
      legW: 0.15, legH: 0.38, legX: 0.2, legZ: 0.3,
      bodyGeoms: [
        boxGeom(0.62, 0.52, 0.9, pal.body, 0, 0.64, 0),             // body
        boxGeom(0.06, 0.06, 0.16, pal.snout, 0, 0.72, 0.47),        // tail
      ],
      headPos: [0, 0.72, -0.5],
      headGeoms: [
        boxGeom(0.42, 0.4, 0.4, pal.head, 0, 0, -0.16),             // head
        boxGeom(0.24, 0.16, 0.12, pal.snout, 0, -0.06, -0.4),       // snout
        boxGeom(0.04, 0.04, 0.02, pal.accent, -0.05, -0.06, -0.465),// nostrils
        boxGeom(0.04, 0.04, 0.02, pal.accent, 0.05, -0.06, -0.465),
        boxGeom(0.12, 0.14, 0.05, pal.snout, -0.13, 0.26, -0.14),   // ears
        boxGeom(0.12, 0.14, 0.05, pal.snout, 0.13, 0.26, -0.14),
        boxGeom(0.05, 0.05, 0.03, pal.accent, -0.15, 0.06, -0.36),  // eyes
        boxGeom(0.05, 0.05, 0.03, pal.accent, 0.15, 0.06, -0.36),
      ],
    });
  } else {
    // chicken
    g = buildQuadruped(key, {
      legW: 0.06, legH: 0.22, legX: 0.1, legZ: 0.02,
      bodyGeoms: [
        boxGeom(0.4, 0.36, 0.5, pal.body, 0, 0.4, 0.02),            // body
        boxGeom(0.04, 0.24, 0.32, pal.wing, -0.21, 0.42, 0.02),     // wings
        boxGeom(0.04, 0.24, 0.32, pal.wing, 0.21, 0.42, 0.02),
        boxGeom(0.26, 0.22, 0.1, pal.wing, 0, 0.6, 0.28),           // tail
      ],
      headPos: [0, 0.6, -0.18],
      headGeoms: [
        boxGeom(0.26, 0.3, 0.28, pal.head, 0, 0.1, -0.06),          // head
        boxGeom(0.1, 0.08, 0.16, pal.beak, 0, 0.08, -0.26),         // beak
        boxGeom(0.06, 0.12, 0.18, pal.comb, 0, 0.3, -0.04),         // comb
        boxGeom(0.06, 0.1, 0.05, pal.comb, 0, -0.02, -0.2),         // wattle
        boxGeom(0.03, 0.04, 0.04, pal.accent, -0.135, 0.14, -0.12), // eyes
        boxGeom(0.03, 0.04, 0.04, pal.accent, 0.135, 0.14, -0.12),
      ],
    });
  }

  geomCache.set(key, g);
  return g;
}

// Villagers are bipeds: two legs, two swinging arms, one big-nosed head.
function buildBipedGeoms(key) {
  if (geomCache.has(key)) return geomCache.get(key);
  const pal = PALETTES[key];
  const legGeom = boxGeom(0.17, 0.72, 0.17, pal.leg, 0, -0.36, 0);
  const armGeom = boxGeom(0.15, 0.62, 0.16, pal.body, 0, -0.31, 0);
  const body = mergeGeoms([
    boxGeom(0.52, 0.72, 0.32, pal.body, 0, 0, 0),                 // robe
    boxGeom(0.56, 0.1, 0.36, pal.robe, 0, -0.3, 0),               // hem
    boxGeom(0.54, 0.08, 0.34, pal.robe, 0, -0.08, 0),             // belt
    boxGeom(0.2, 0.34, 0.06, pal.robe, 0, 0.16, -0.17),           // open front
  ]);
  const head = mergeGeoms([
    boxGeom(0.42, 0.42, 0.42, pal.skin, 0, 0.21, 0),              // head
    boxGeom(0.44, 0.07, 0.44, pal.hair, 0, 0.4, 0),               // hair cap
    boxGeom(0.44, 0.16, 0.08, pal.hair, 0, 0.3, 0.18),            // hair at the back
    boxGeom(0.3, 0.06, 0.05, pal.hair, 0, 0.29, -0.21),           // unibrow
    boxGeom(0.1, 0.13, 0.11, pal.skin, 0, 0.14, -0.24),           // the famous nose
    boxGeom(0.06, 0.05, 0.03, pal.eye, -0.1, 0.21, -0.215),       // eyes
    boxGeom(0.06, 0.05, 0.03, pal.eye, 0.1, 0.21, -0.215),
    boxGeom(0.04, 0.04, 0.02, pal.accent, -0.1, 0.21, -0.235),
    boxGeom(0.04, 0.04, 0.02, pal.accent, 0.1, 0.21, -0.235),
  ]);
  const g = {
    biped: true,
    legGeom,
    legOffsets: [[-0.13, 0], [0.13, 0]],
    legH: 0.72,
    armGeom,
    armOffsets: [[-0.34, 0], [0.34, 0]],
    armY: 1.38,
    bodyGeom: body,
    bodyPos: [0, 1.08, 0],
    headGeom: head,
    headPos: [0, 1.44, 0],
  };
  geomCache.set(key, g);
  return g;
}

// ------------------------------------------------------------------- rigs
/**
 * Build a fresh rig for a species. Callers position/rotate/scale the group.
 * @param speciesKey 'sheep' | 'cow' | 'pig' | 'chicken' | 'villager'
 */
export function buildCreatureRig(speciesKey) {
  const sp = SPECIES[speciesKey];
  return sp && sp.humanoid ? buildBipedRig(speciesKey) : buildQuadrupedRig(speciesKey);
}

function buildQuadrupedRig(key) {
  const g = buildSpeciesGeoms(key);
  const mat = getCreatureMaterial();

  const group = new THREE.Group();
  const legs = [];
  for (const [px, pz] of g.legOffsets) {
    const m = new THREE.Mesh(g.legGeom, mat);
    m.position.set(px, g.legH, pz);
    group.add(m);
    legs.push(m);
  }

  const body = new THREE.Mesh(g.bodyGeom, mat);
  group.add(body);

  const headGroup = new THREE.Group();
  headGroup.position.fromArray(g.headPos);
  const head = new THREE.Mesh(g.headGeom, mat);
  headGroup.add(head);
  group.add(headGroup);

  return {
    group,
    legs,
    headGroup,
    meshes: [body, head, ...legs],
    swing: 0,
    time: Math.random() * 10,
    seedOffset: Math.random() * TAU,
    flashing: false,
  };
}

function buildBipedRig(key) {
  const g = buildBipedGeoms(key);
  const mat = getCreatureMaterial();

  const group = new THREE.Group();
  const legs = [];
  for (const [px, pz] of g.legOffsets) {
    const m = new THREE.Mesh(g.legGeom, mat);
    m.position.set(px, g.legH, pz);
    group.add(m);
    legs.push(m);
  }

  const arms = [];
  for (const [px, pz] of g.armOffsets) {
    const m = new THREE.Mesh(g.armGeom, mat);
    m.position.set(px, g.armY, pz);
    group.add(m);
    arms.push(m);
  }

  const body = new THREE.Mesh(g.bodyGeom, mat);
  body.position.fromArray(g.bodyPos);
  group.add(body);

  const headGroup = new THREE.Group();
  headGroup.position.fromArray(g.headPos);
  const head = new THREE.Mesh(g.headGeom, mat);
  headGroup.add(head);
  group.add(headGroup);

  return {
    group,
    legs,
    arms,
    headGroup,
    meshes: [body, head, ...legs, ...arms],
    biped: true,
    swing: 0,
    time: Math.random() * 10,
    seedOffset: Math.random() * TAU,
    flashing: false,
  };
}

/**
 * Pose a rig from a Creature's simulation state.
 * @param dt seconds (0 freezes animation, e.g. while paused)
 */
export function animateCreatureRig(rig, c, dt) {
  if (rig.biped) return animateBipedRig(rig, c, dt);
  rig.time += dt;
  rig.group.position.set(c.x, c.y, c.z);
  rig.group.rotation.y = c.yaw;

  // ---- legs: diagonal walk gait, tuck in the air
  if (!c.onGround) {
    const flutter = c.species.softFall ? Math.sin(rig.time * 22) * 0.5 : 0;
    const target = 0.45 + flutter;
    for (let i = 0; i < 4; i++) {
      rig.legs[i].rotation.x += (target - rig.legs[i].rotation.x) * Math.min(1, dt * 12);
    }
  } else {
    const target = c.moving ? 0.62 : 0;
    rig.swing += (target - rig.swing) * Math.min(1, dt * 8);
    const s = Math.sin(c.phase) * rig.swing;
    rig.legs[0].rotation.x = s;
    rig.legs[3].rotation.x = s;
    rig.legs[1].rotation.x = -s;
    rig.legs[2].rotation.x = -s;
  }

  // ---- head: graze down, look around while idle, head up in panic
  const hg = rig.headGroup;
  let targetX = 0;
  let targetY = 0;
  if (c.state === 'graze') targetX = -0.75;
  else if (c.state === 'panic') targetX = 0.18;
  else if (c.state === 'idle') targetY = Math.sin(rig.time * 0.6 + rig.seedOffset) * 0.35;
  hg.rotation.x += (targetX - hg.rotation.x) * Math.min(1, dt * 6);
  hg.rotation.y += (targetY - hg.rotation.y) * Math.min(1, dt * 3);

  // ---- hit flash: swap to a solid red material while hurtT > 0
  const wantFlash = c.hurtT > 0;
  if (wantFlash !== rig.flashing) {
    rig.flashing = wantFlash;
    const m = wantFlash ? getFlashMaterial() : getCreatureMaterial();
    for (const mesh of rig.meshes) mesh.material = m;
  }
}

/** Two legs, two arms, one nosy head. */
function animateBipedRig(rig, c, dt) {
  rig.time += dt;
  rig.group.position.set(c.x, c.y, c.z);
  rig.group.rotation.y = c.yaw;

  if (!c.onGround) {
    // stumbling in the air: legs tucked, arms thrown up
    for (let i = 0; i < 2; i++) {
      rig.legs[i].rotation.x += (0.5 - rig.legs[i].rotation.x) * Math.min(1, dt * 12);
      rig.arms[i].rotation.x += (-2.1 - rig.arms[i].rotation.x) * Math.min(1, dt * 12);
    }
  } else {
    const target = c.moving ? 0.62 : 0;
    rig.swing += (target - rig.swing) * Math.min(1, dt * 8);
    const s = Math.sin(c.phase) * rig.swing;
    rig.legs[0].rotation.x = s;
    rig.legs[1].rotation.x = -s;
    rig.arms[0].rotation.x = -s * 0.85; // arms counter-swing against the legs
    rig.arms[1].rotation.x = s * 0.85;
  }

  // ---- head: look around while idle, flinch in panic
  const hg = rig.headGroup;
  let targetX = 0;
  let targetY = 0;
  if (c.state === 'panic') targetX = -0.22;
  else if (c.state === 'idle') {
    targetY = Math.sin(rig.time * 0.7 + rig.seedOffset) * 0.45;
    targetX = Math.sin(rig.time * 1.4 + rig.seedOffset) * 0.12;
  }
  hg.rotation.x += (targetX - hg.rotation.x) * Math.min(1, dt * 6);
  hg.rotation.y += (targetY - hg.rotation.y) * Math.min(1, dt * 3);

  const wantFlash = c.hurtT > 0;
  if (wantFlash !== rig.flashing) {
    rig.flashing = wantFlash;
    const m = wantFlash ? getFlashMaterial() : getCreatureMaterial();
    for (const mesh of rig.meshes) mesh.material = m;
  }
}