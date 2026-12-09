// Boxy creature models built from flat-coloured boxes (Minecraft style).
// Every part is merged into a single geometry with vertex colours, so each
// creature costs ~6 draw calls. Geometries and materials are shared per
// species; rigs are cheap Groups animated by animateCreatureRig() (quadruped
// gait, or the biped walk for the humanoid species).

import * as THREE from 'three';
import { PALETTES, SPECIES, paletteFor } from './creatures.js';
import { clamp } from './noise.js';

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
// Sea life is drawn around its own centre instead of its feet: the rig sits
// at the middle of the AABB and pitches/rolls about that, so a fish can tilt
// nose-up, bank into a turn or hang vertically like a squid.
function buildSwimmerGeoms(key, variant) {
  const cacheKey = key + '#' + variant;
  const hit = geomCache.get(cacheKey);
  if (hit) return hit;
  const pal = paletteFor(key, variant);
  let g;

  if (key === 'fish') {
    g = {
      bodyGeom: mergeGeoms([
        boxGeom(0.30, 0.26, 0.42, pal.body, 0, 0, 0),                // body
        boxGeom(0.31, 0.11, 0.38, pal.belly, 0, -0.10, -0.01),       // belly
        boxGeom(0.05, 0.14, 0.16, pal.fin, 0, 0.17, 0.03),           // dorsal fin
        boxGeom(0.14, 0.04, 0.11, pal.fin, -0.19, -0.02, 0.02),      // pectoral fins
        boxGeom(0.14, 0.04, 0.11, pal.fin, 0.19, -0.02, 0.02),
        boxGeom(0.05, 0.05, 0.03, pal.eye, -0.13, 0.05, -0.20),      // eyes
        boxGeom(0.05, 0.05, 0.03, pal.eye, 0.13, 0.05, -0.20),
      ]),
      tailGeom: mergeGeoms([
        boxGeom(0.10, 0.11, 0.10, pal.body, 0, 0, -0.02),            // tail stock
        boxGeom(0.04, 0.24, 0.16, pal.fin, 0, 0, 0.12),              // fluke
      ]),
      tailPos: [0, 0, 0.21],
    };
  } else if (key === 'squid') {
    // mantle up, eight arms trailing: squids hover head-down over the floor
    const arms = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU;
      arms.push([
        boxGeom(0.075, 0.28, 0.075, pal.body, Math.cos(a) * 0.11, -0.30, Math.sin(a) * 0.11),
        boxGeom(0.055, 0.14, 0.055, pal.fin, Math.cos(a) * 0.13, -0.48, Math.sin(a) * 0.13),
      ]);
    }
    g = {
      bodyGeom: mergeGeoms([
        boxGeom(0.34, 0.30, 0.34, pal.mantle, 0, 0.14, 0),           // mantle
        boxGeom(0.24, 0.20, 0.24, pal.mantle, 0, 0.34, 0),
        boxGeom(0.14, 0.16, 0.14, pal.mantle, 0, 0.50, 0),
        boxGeom(0.30, 0.22, 0.30, pal.body, 0, -0.08, 0),            // head
        boxGeom(0.20, 0.05, 0.18, pal.fin, -0.20, 0.26, 0),          // side fins
        boxGeom(0.20, 0.05, 0.18, pal.fin, 0.20, 0.26, 0),
        boxGeom(0.09, 0.09, 0.05, pal.eye, -0.15, -0.06, -0.13),     // eyes
        boxGeom(0.09, 0.09, 0.05, pal.eye, 0.15, -0.06, -0.13),
        boxGeom(0.05, 0.05, 0.03, pal.accent, -0.15, -0.06, -0.155),
        boxGeom(0.05, 0.05, 0.03, pal.accent, 0.15, -0.06, -0.155),
      ]),
      // two alternating groups of arms: undulating them out of phase reads
      // as a whole squid paddling rather than four sticks swinging
      tentacleGeoms: [
        mergeGeoms(arms.filter((_, i) => i % 2 === 0).flat()),
        mergeGeoms(arms.filter((_, i) => i % 2 === 1).flat()),
      ],
      tentaclePos: [0, 0, 0], // arms hang from the body centre, so they swing
    };
  } else if (key === 'octopus') {
    // a dome on the sea floor with eight arms splayed out over the sand
    const arms = [];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU + 0.2;
      const cx = Math.cos(a);
      const cz = Math.sin(a);
      arms.push([
        boxGeom(0.10, 0.10, 0.26, pal.body, cx * 0.30, -0.16, cz * 0.30),
        boxGeom(0.07, 0.07, 0.18, pal.fin, cx * 0.46, -0.22, cz * 0.46),
      ]);
    }
    g = {
      bodyGeom: mergeGeoms([
        boxGeom(0.46, 0.30, 0.42, pal.mantle, 0, 0.16, 0),           // mantle
        boxGeom(0.32, 0.12, 0.30, pal.mantle, 0, 0.35, 0),
        boxGeom(0.50, 0.16, 0.46, pal.body, 0, -0.04, 0),            // skirt
        boxGeom(0.11, 0.11, 0.05, pal.eye, -0.17, 0.14, -0.20),      // eyes
        boxGeom(0.11, 0.11, 0.05, pal.eye, 0.17, 0.14, -0.20),
        boxGeom(0.06, 0.06, 0.03, pal.accent, -0.17, 0.14, -0.225),
        boxGeom(0.06, 0.06, 0.03, pal.accent, 0.17, 0.14, -0.225),
      ]),
      tentacleGeoms: [
        mergeGeoms(arms.slice(0, 4).flat()),
        mergeGeoms(arms.slice(4).flat()),
      ],
      tentaclePos: [0, 0, 0],
    };
  } else {
    // dolphin: torpedo body, tall dorsal, wide fluke
    g = {
      bodyGeom: mergeGeoms([
        boxGeom(0.40, 0.42, 0.80, pal.body, 0, 0, 0),                // body
        boxGeom(0.34, 0.16, 0.70, pal.belly, 0, -0.17, -0.02),       // belly
        boxGeom(0.30, 0.28, 0.24, pal.body, 0, 0.02, -0.48),         // melon
        boxGeom(0.14, 0.12, 0.26, pal.body, 0, -0.07, -0.70),        // rostrum
        boxGeom(0.06, 0.26, 0.26, pal.fin, 0, 0.31, 0.06),           // dorsal fin
        boxGeom(0.24, 0.06, 0.16, pal.fin, -0.28, -0.13, -0.12),     // pectoral fins
        boxGeom(0.24, 0.06, 0.16, pal.fin, 0.28, -0.13, -0.12),
        boxGeom(0.05, 0.05, 0.03, pal.eye, -0.19, 0.03, -0.45),      // eyes
        boxGeom(0.05, 0.05, 0.03, pal.eye, 0.19, 0.03, -0.45),
      ]),
      tailGeom: mergeGeoms([
        boxGeom(0.14, 0.16, 0.22, pal.body, 0, 0, -0.02),            // tail stock
        boxGeom(0.50, 0.05, 0.18, pal.fin, 0, 0, 0.14),              // fluke
      ]),
      tailPos: [0, 0, 0.40],
    };
  }

  geomCache.set(cacheKey, g);
  return g;
}

// ------------------------------------------------------------------ flyers
// Birds and dragons are drawn around their own centre too: the rig hovers, so
// it pitches about the middle and rolls into the turn like a swimmer does.
function buildFlyerGeoms(key, variant) {
  const cacheKey = 'fly:' + key + '#' + variant;
  const hit = geomCache.get(cacheKey);
  if (hit) return hit;
  const pal = paletteFor(key, variant);
  let g;

  if (key === 'dragon') {
    g = {
      bodyGeom: mergeGeoms([
        boxGeom(1.05, 0.95, 2.20, pal.body, 0, 0, 0),                 // body
        boxGeom(0.90, 0.32, 1.90, pal.belly, 0, -0.46, -0.05),        // belly
        boxGeom(0.60, 0.60, 0.95, pal.body, 0, 0.26, -1.45),          // neck
        boxGeom(0.62, 0.20, 0.30, pal.accent, 0, 0.55, -0.95),        // neck ridge
        // a dorsal ridge down the spine: three spikes, tallest in the middle
        boxGeom(0.12, 0.26, 0.16, pal.horn, 0, 0.62, -0.45),
        boxGeom(0.12, 0.20, 0.16, pal.horn, 0, 0.58, 0.05),
        boxGeom(0.12, 0.14, 0.16, pal.horn, 0, 0.54, 0.50),
        boxGeom(0.32, 0.34, 0.32, pal.body, -0.46, -0.60, 0.55),      // hind legs
        boxGeom(0.32, 0.34, 0.32, pal.body, 0.46, -0.60, 0.55),
      ]),
      headGeom: mergeGeoms([
        boxGeom(0.70, 0.60, 1.00, pal.body, 0, 0, -0.40),             // skull
        boxGeom(0.42, 0.26, 0.45, pal.body, 0, -0.08, -1.05),         // snout
        boxGeom(0.16, 0.46, 0.16, pal.horn, -0.26, 0.44, 0.02),       // horns
        boxGeom(0.16, 0.46, 0.16, pal.horn, 0.26, 0.44, 0.02),
        boxGeom(0.10, 0.10, 0.06, pal.eye, -0.30, 0.14, -0.62),       // eyes
        boxGeom(0.10, 0.10, 0.06, pal.eye, 0.30, 0.14, -0.62),
      ]),
      jawGeom: mergeGeoms([
        boxGeom(0.54, 0.18, 0.90, pal.accent, 0, 0, -0.45),           // lower jaw
        boxGeom(0.10, 0.10, 0.12, pal.horn, -0.16, 0.12, -0.80),      // teeth
        boxGeom(0.10, 0.10, 0.12, pal.horn, 0.16, 0.12, -0.80),
      ]),
      headPos: [0, 0.34, -1.80],
      jawPos: [0, -0.16, 0.10],
      // Wings in two segments a side: the shoulder segment beats from the
      // body, and the wrist segment hangs off its tip as its own group, so a
      // flap ripples down the wing instead of swinging like a plank.
      wingGeoms: [-1, 1].map((side) => mergeGeoms([
        boxGeom(0.50, 0.30, 0.70, pal.body, side * 0.20, 0.04, 0),     // shoulder
        boxGeom(1.30, 0.16, 0.50, pal.body, side * 0.85, 0.02, 0),     // arm
        boxGeom(1.30, 0.06, 1.10, pal.wing, side * 0.80, -0.05, 0.30), // inner membrane
        boxGeom(1.30, 0.12, 0.12, pal.horn, side * 0.80, 0.05, -0.28), // leading edge
      ])),
      wingElbow: [1.50, 0.02, 0.05],
      wingOuterGeoms: [-1, 1].map((side) => mergeGeoms([
        boxGeom(1.10, 0.05, 1.40, pal.wing, side * 0.55, -0.04, 0.35),  // outer membrane
        boxGeom(1.10, 0.12, 0.12, pal.horn, side * 0.55, 0.04, -0.32),  // leading edge
        boxGeom(0.10, 0.10, 0.34, pal.horn, side * 1.08, 0.04, -0.42),  // wrist claw
        boxGeom(0.45, 0.05, 0.40, pal.wing, side * 0.75, -0.04, 1.15),  // trailing point
      ])),
      wingPos: [0, 0.42, -0.25],
      tailGeoms: [
        mergeGeoms([boxGeom(0.50, 0.45, 0.70, pal.body, 0, 0, 0.35)]),
        mergeGeoms([boxGeom(0.32, 0.30, 0.70, pal.body, 0, 0, 0.35),
          boxGeom(0.55, 0.06, 0.45, pal.accent, 0, 0.18, 0.62)]),
        mergeGeoms([boxGeom(0.20, 0.20, 0.60, pal.body, 0, 0, 0.30),
          boxGeom(0.40, 0.40, 0.06, pal.wing, 0, 0, 0.62)]),
      ],
      tailPos: [0, 0.05, 1.15],
      // A dragon is the biggest thing in the sky: the rig is scaled up here
      // (the outer group keeps the per-animal variety scale in main.js), and
      // DRAGON.width/height in birds.js match the wingspan this draws.
      scale: 8,
    };
  } else {
    const gull = key === 'gull';
    g = {
      bodyGeom: mergeGeoms([
        boxGeom(0.22, 0.20, 0.40, pal.body, 0, 0, 0),                 // body
        boxGeom(0.18, 0.16, 0.18, gull ? pal.head : pal.body, 0, 0.12, -0.24),  // head
        boxGeom(0.06, 0.05, 0.12, pal.beak, 0, 0.09, -0.38),          // beak
        boxGeom(0.05, 0.05, 0.03, pal.eye, -0.08, 0.15, -0.32),       // eyes
        boxGeom(0.05, 0.05, 0.03, pal.eye, 0.08, 0.15, -0.32),
        boxGeom(0.16, 0.04, 0.20, pal.wing, 0, 0.02, 0.26),           // tail
        boxGeom(0.06, 0.06, 0.10, pal.accent, -0.06, -0.12, 0.02),    // feet
        boxGeom(0.06, 0.06, 0.10, pal.accent, 0.06, -0.12, 0.02),
      ]),
      // one wing per side, hinged at the shoulder
      wingGeoms: [-1, 1].map((side) => mergeGeoms([
        boxGeom(0.34, 0.04, 0.24, pal.wing, side * 0.19, 0, 0),
        boxGeom(0.22, 0.03, 0.18, pal.accent, side * 0.40, -0.01, 0.04),
      ])),
      wingPos: [0, 0.08, -0.02],
      scale: 1,
    };
  }

  geomCache.set(cacheKey, g);
  return g;
}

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
function buildBipedGeoms(key, variant = 0) {
  const cacheKey = key + '#' + variant;
  if (geomCache.has(cacheKey)) return geomCache.get(cacheKey);
  const pal = paletteFor(key, variant);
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
  geomCache.set(cacheKey, g);
  return g;
}

// ------------------------------------------------------------------- rigs
/**
 * Build a fresh rig for a species. Callers position/rotate/scale the group.
 * @param speciesKey 'sheep' | 'cow' | 'pig' | 'chicken' | 'villager' | fish...
 * @param variant palette morph (sea life only; 0 for the land animals)
 */
export function buildCreatureRig(speciesKey, variant = 0) {
  const sp = SPECIES[speciesKey];
  if (!sp) return null;
  if (sp.flying) return buildFlyerRig(speciesKey, variant);
  if (sp.aquatic) return buildSwimmerRig(speciesKey, variant);
  return sp.humanoid ? buildBipedRig(speciesKey, variant) : buildQuadrupedRig(speciesKey);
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

// Fish, squid, octopuses and dolphins: a body that pitches about its middle,
// a wagging tail (or undulating arms) and nothing else to animate.
function buildSwimmerRig(key, variant) {
  const g = buildSwimmerGeoms(key, variant);
  const mat = getCreatureMaterial();

  const group = new THREE.Group();
  const pivot = new THREE.Group();
  group.add(pivot);

  const body = new THREE.Mesh(g.bodyGeom, mat);
  pivot.add(body);
  const meshes = [body];

  let tail = null;
  if (g.tailGeom) {
    tail = new THREE.Group();
    if (g.tailPos) tail.position.fromArray(g.tailPos);
    const fin = new THREE.Mesh(g.tailGeom, mat);
    tail.add(fin);
    pivot.add(tail);
    meshes.push(fin);
  }

  const tents = [];
  for (let i = 0; i < (g.tentacleGeoms || []).length; i++) {
    const grp = new THREE.Group();
    if (g.tentaclePos) grp.position.fromArray(g.tentaclePos);
    const m = new THREE.Mesh(g.tentacleGeoms[i], mat);
    grp.add(m);
    pivot.add(grp);
    tents.push(grp);
    meshes.push(m);
  }

  return {
    group,
    pivot,
    tail,
    tents,
    meshes,
    aquatic: true,
    swing: 0,
    time: Math.random() * 10,
    seedOffset: Math.random() * TAU,
    lastYaw: 0,
    flashing: false,
  };
}

// Birds and dragons: a body that hangs in the air, two wings that beat, and
// (for the dragon) a jaw that opens when it roars.
function buildFlyerRig(key, variant) {
  const g = buildFlyerGeoms(key, variant);
  const mat = getCreatureMaterial();

  const group = new THREE.Group();
  const pivot = new THREE.Group();
  group.add(pivot);

  const body = new THREE.Mesh(g.bodyGeom, mat);
  pivot.add(body);
  const meshes = [body];

  const wings = [];
  const wingOuters = [];
  for (let i = 0; i < g.wingGeoms.length; i++) {
    const side = i === 0 ? -1 : 1;   // the geoms are built on -x first
    const grp = new THREE.Group();
    grp.position.fromArray(g.wingPos);
    const m = new THREE.Mesh(g.wingGeoms[i], mat);
    grp.add(m);
    pivot.add(grp);
    wings.push(grp);
    meshes.push(m);
    // A two-segment wing hangs its outer half off the elbow of the inner
    // one, so the wrist can lag the shoulder by a beat (see animateFlyerRig).
    let outer = null;
    if (g.wingOuterGeoms) {
      outer = new THREE.Group();
      outer.position.set(side * g.wingElbow[0], g.wingElbow[1], g.wingElbow[2]);
      const om = new THREE.Mesh(g.wingOuterGeoms[i], mat);
      outer.add(om);
      grp.add(outer);
      meshes.push(om);
    }
    wingOuters.push(outer);
  }

  let head = null;
  let jaw = null;
  if (g.headGeom) {
    head = new THREE.Group();
    head.position.fromArray(g.headPos);
    const hm = new THREE.Mesh(g.headGeom, mat);
    head.add(hm);
    pivot.add(head);
    meshes.push(hm);
    if (g.jawGeom) {
      jaw = new THREE.Group();
      jaw.position.fromArray(g.jawPos);
      const jm = new THREE.Mesh(g.jawGeom, mat);
      jaw.add(jm);
      head.add(jaw);
      meshes.push(jm);
    }
  }

  const tails = [];
  if (g.tailGeoms) {
    // chained segments: each hangs off the one before it, so a wag ripples
    let parent = pivot;
    let z = g.tailPos ? g.tailPos[2] : 0;
    g.tailGeoms.forEach((tg, i) => {
      const grp = new THREE.Group();
      grp.position.set(g.tailPos ? g.tailPos[0] : 0, g.tailPos ? g.tailPos[1] : 0, z);
      const m = new THREE.Mesh(tg, mat);
      grp.add(m);
      parent.add(grp);
      tails.push(grp);
      meshes.push(m);
      parent = grp;
      z = i === 0 ? 0.7 : 0.7;
    });
  }

  return {
    group,
    pivot,
    wings,
    wingOuters,
    head,
    jaw,
    tails,
    meshes,
    flying: true,
    // the species size (dragons are drawn at 2x), so main.js can layer its
    // per-animal variety scale on top instead of replacing it
    baseScale: g.scale || 1,
    swing: 0,
    time: Math.random() * 10,
    seedOffset: Math.random() * TAU,
    flashing: false,
  };
}

function buildBipedRig(key, variant = 0) {
  const g = buildBipedGeoms(key, variant);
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
  if (rig.flying) return animateFlyerRig(rig, c, dt);
  if (rig.aquatic) return animateSwimmerRig(rig, c, dt);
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
/**
 * Pose a swimmer: heading from the yaw, nose up/down from the pitch, a bank
 * into every turn, and a tail (or arms) that only works when it is swimming.
 */
function animateSwimmerRig(rig, c, dt) {
  const sp = c.species;
  rig.time += dt;
  rig.group.position.set(c.x, c.y + sp.height * 0.5, c.z);
  rig.group.rotation.y = c.yaw;

  // ---- bank into the turn: how fast the heading is changing
  let dYaw = c.yaw - rig.lastYaw;
  while (dYaw > Math.PI) dYaw -= TAU;
  while (dYaw < -Math.PI) dYaw += TAU;
  rig.lastYaw = c.yaw;

  const pivot = rig.pivot;
  pivot.rotation.x += (c.pitch - pivot.rotation.x) * Math.min(1, dt * 8);
  const bank = clamp(-dYaw / Math.max(dt, 1e-3) * 0.12, -0.6, 0.6);
  pivot.rotation.z += (bank - pivot.rotation.z) * Math.min(1, dt * 5);

  // ---- stranded: flip about on the deck instead of swimming
  if (c.dryT > 0) {
    pivot.rotation.z = Math.sin(c.phase * 1.6) * 0.5;
    pivot.rotation.x = Math.sin(c.phase * 2.3) * 0.3;
  }

  // ---- tail: a fast wag while cruising, a lazy one while hovering
  if (rig.tail) {
    // the swim cycle already speeds up with the creature, so the wag does too
    const amp = c.moving ? 0.55 : 0.16;
    rig.swing += (amp - rig.swing) * Math.min(1, dt * 6);
    rig.tail.rotation.y = Math.sin(c.phase * 2.2 + rig.seedOffset) * rig.swing;
  }

  // ---- arms: undulate slowly, flare out when it jets away in a panic
  if (rig.tents.length) {
    const flare = c.state === 'panic' ? 0.55 : 0.12;
    for (let i = 0; i < rig.tents.length; i++) {
      const t = rig.tents[i];
      const sway = Math.sin(rig.time * (c.moving ? 2.4 : 1.1) + i * 1.7 + rig.seedOffset) * flare;
      t.rotation.x += (sway - t.rotation.x) * Math.min(1, dt * 4);
      t.rotation.z += (Math.cos(rig.time * 1.3 + i) * flare * 0.5 - t.rotation.z) * Math.min(1, dt * 4);
    }
  }

  const wantFlash = c.hurtT > 0;
  if (wantFlash !== rig.flashing) {
    rig.flashing = wantFlash;
    const m = wantFlash ? getFlashMaterial() : getCreatureMaterial();
    for (const mesh of rig.meshes) mesh.material = m;
  }
}

/**
 * Pose a flyer: it hangs in the air under its own centre, rolls into the turn,
 * beats its wings faster when it dives or is being chased, and (dragons only)
 * opens its jaw when it roars.
 */
function animateFlyerRig(rig, f, dt) {
  const sp = f.species;
  rig.time += dt;
  rig.group.position.set(f.x, f.y + sp.height * 0.5, f.z);
  rig.group.rotation.y = f.yaw;
  rig.group.rotation.z = f.bank || 0;
  rig.pivot.rotation.x += ((f.pitch || 0) - rig.pivot.rotation.x) * Math.min(1, dt * 6);

  // ---- wings: a slow glide when cruising, a hard beat when climbing away.
  // The dragon's wing has a second joint: the shoulder drives the beat, the
  // wrist lags it by a fraction of a cycle and folds on the upstroke, so the
  // flap ripples down the wing instead of swinging like a plank. A roaring
  // dragon spreads wide; a diving one tucks; a dead one trails like a cloak.
  const busy = f.state === 'dive' || f.state === 'startle';
  const falling = f.state === 'falling' || f.state === 'corpse';
  const amp = busy ? 1.05 : 0.62;
  const base = sp.dragon ? -0.08 : -0.1;
  const beat = Math.sin(f.flap) * amp + base;
  for (let i = 0; i < rig.wings.length; i++) {
    const side = i === 0 ? 1 : -1;   // the first wing is built on -x
    const w = rig.wings[i];
    const o = rig.wingOuters[i];
    if (sp.dragon && !falling) {
      const roaring = f.roarT > 0;
      const dAmp = roaring ? 0.22 : busy ? 0.95 : 0.66;
      const dBeat = Math.sin(f.flap) * dAmp - (roaring ? 0.12 : 0.06);
      const lag = Math.sin(f.flap - 0.85) * dAmp;    // the wrist follows…
      const fold = Math.max(0, -dBeat) * 0.55;       // …and folds on the rise
      w.rotation.z += (dBeat * side - w.rotation.z) * Math.min(1, dt * 20);
      w.rotation.y += ((busy ? 0.28 : 0.05) * side - w.rotation.y) * Math.min(1, dt * 8);
      if (o) {
        o.rotation.z += ((lag * 0.8 - fold) * side - o.rotation.z) * Math.min(1, dt * 26);
        o.rotation.y += ((busy ? -0.4 : -0.1) * side - o.rotation.y) * Math.min(1, dt * 10);
      }
    } else if (falling) {
      w.rotation.z += (side * 0.5 - w.rotation.z) * Math.min(1, dt * 4);
      w.rotation.y += (side * 0.2 - w.rotation.y) * Math.min(1, dt * 4);
      if (o) {
        o.rotation.z += (side * 0.7 - o.rotation.z) * Math.min(1, dt * 4);
        o.rotation.y += (side * 0.3 - o.rotation.y) * Math.min(1, dt * 4);
      }
    } else {
      w.rotation.z += (beat * side - w.rotation.z) * Math.min(1, dt * 22);
      w.rotation.y += ((busy ? 0.18 : 0) * side - w.rotation.y) * Math.min(1, dt * 6);
    }
  }

  // ---- tail: ripples down the chain
  for (let i = 0; i < rig.tails.length; i++) {
    const sway = Math.sin(f.flap * 0.5 + i * 0.9 + rig.seedOffset) * (sp.dragon ? 0.16 : 0.08);
    rig.tails[i].rotation.y += (sway - rig.tails[i].rotation.y) * Math.min(1, dt * 6);
    if (sp.dragon) rig.tails[i].rotation.x += (Math.sin(f.flap * 0.3 + i) * 0.06 - rig.tails[i].rotation.x) * Math.min(1, dt * 4);
  }

  // ---- head: level in flight, up when it roars, and a little bob with the
  // beat so the whole animal moves as one thing
  if (rig.head) {
    const bob = sp.dragon && !falling ? Math.sin(f.flap + 1.2) * 0.08 : 0;
    const want = f.roarT > 0 ? -0.5 : Math.sin(rig.time * 0.9 + rig.seedOffset) * 0.12 + bob;
    rig.head.rotation.x += (want - rig.head.rotation.x) * Math.min(1, dt * 5);
  }
  if (rig.jaw) {
    const open = f.roarT > 0 ? 0.55 : 0.05;
    rig.jaw.rotation.x += (open - rig.jaw.rotation.x) * Math.min(1, dt * 8);
  }

  const wantFlash = f.hurtT > 0;
  if (wantFlash !== rig.flashing) {
    rig.flashing = wantFlash;
    const m = wantFlash ? getFlashMaterial() : getCreatureMaterial();
    for (const mesh of rig.meshes) mesh.material = m;
  }
}

// ------------------------------------------------------------- view model
// The first-person arm + weapon, parented to the camera by main.js. Boxy and
// flat-coloured like the creatures: the forearm reaches up from the bottom of
// the screen to the grip, long weapons get a second (left) arm on the fore-end,
// and the whole rig kicks back when a shot goes off. `weaponKey` null draws a
// bare fist, which is what the hand holds in block mode.

const SKIN = 0xd7a276;
const SLEEVE = 0x3f4a5a;

// Per-weapon anchor on the camera: the big tubes sit lower and further out so
// they never swallow the crosshair.
const VM_ANCHOR = {
  gun: [0.30, -0.30, -0.42],
  rifle: [0.28, -0.32, -0.40],
  machinegun: [0.28, -0.34, -0.38],
  grenade: [0.26, -0.34, -0.38],
  rocket: [0.24, -0.38, -0.34],
  mininuke: [0.20, -0.44, -0.30],
};

function buildArmMesh(mat) {
  // one arm: sleeve running back towards the camera, hand at the far end
  const g = new THREE.Group();
  const sleeve = new THREE.Mesh(boxGeom(0.10, 0.10, 0.42, SLEEVE, 0, 0, 0.21), mat);
  const hand = new THREE.Mesh(boxGeom(0.12, 0.12, 0.12, SKIN, 0, 0, -0.05), mat);
  g.add(sleeve, hand);
  return g;
}

function buildWeaponGeom(key) {
  const dark = 0x2b2f34;
  const mid = 0x4a5058;
  const wood = 0x6d4a2f;
  switch (key) {
    case 'gun':
      return mergeGeoms([
        boxGeom(0.07, 0.10, 0.36, dark, 0, 0.03, -0.12),      // slide
        boxGeom(0.07, 0.16, 0.10, mid, 0, -0.09, 0.03),       // grip
        boxGeom(0.075, 0.03, 0.05, 0xb8bec8, 0, 0.03, -0.31), // muzzle
      ]);
    case 'rifle':
      return mergeGeoms([
        boxGeom(0.06, 0.09, 0.66, dark, 0, 0.01, -0.20),      // body
        boxGeom(0.06, 0.13, 0.20, wood, 0, -0.04, 0.22),      // stock
        boxGeom(0.05, 0.18, 0.10, 0x22262b, 0, -0.12, -0.10), // magazine
        boxGeom(0.035, 0.035, 0.24, 0x22262b, 0, 0.03, -0.60), // barrel
      ]);
    case 'machinegun':
      return mergeGeoms([
        boxGeom(0.10, 0.11, 0.52, 0x33373d, 0, 0, -0.16),     // body
        boxGeom(0.05, 0.05, 0.40, 0x22262b, 0, 0.03, -0.58),  // barrel
        boxGeom(0.07, 0.16, 0.16, mid, 0, -0.12, -0.14),      // magazine box
        boxGeom(0.07, 0.14, 0.09, wood, 0, -0.10, 0.05),      // grip
        boxGeom(0.04, 0.05, 0.16, 0x22262b, 0, 0.09, -0.05),  // carry handle
      ]);
    case 'grenade':
      return mergeGeoms([
        boxGeom(0.12, 0.12, 0.46, 0x4a5d3a, 0, 0.01, -0.16),  // tube
        boxGeom(0.20, 0.20, 0.10, 0x3c4c30, 0, -0.02, -0.02), // drum
        boxGeom(0.15, 0.15, 0.05, 0x2b2f34, 0, 0.01, -0.40),  // muzzle ring
        boxGeom(0.07, 0.15, 0.09, 0x2b2f34, 0, -0.12, 0.06),  // grip
      ]);
    case 'rocket':
      return mergeGeoms([
        boxGeom(0.15, 0.15, 0.95, 0x4c5b33, 0, 0.03, -0.28),  // tube
        boxGeom(0.19, 0.19, 0.12, 0x3c4828, 0, 0.03, 0.22),   // rear bell
        boxGeom(0.10, 0.10, 0.18, 0xb03030, 0, 0.03, -0.80),  // warhead
        boxGeom(0.04, 0.08, 0.10, 0x22262b, 0, 0.15, -0.10),  // sight
      ]);
    case 'mininuke':
      return mergeGeoms([
        boxGeom(0.22, 0.22, 1.15, 0x555b63, 0, 0.06, -0.32),  // tube
        boxGeom(0.24, 0.24, 0.10, 0xd8b23c, 0, 0.06, -0.10),  // hazard stripes
        boxGeom(0.24, 0.24, 0.10, 0xd8b23c, 0, 0.06, -0.55),
        boxGeom(0.16, 0.16, 0.22, 0xb03030, 0, 0.06, -0.95),  // the warhead
        boxGeom(0.26, 0.26, 0.10, 0x3c4048, 0, 0.06, 0.30),   // rear cap
      ]);
    default:
      return null;
  }
}

const TWO_HANDED = new Set(['rifle', 'machinegun', 'grenade', 'rocket', 'mininuke']);

/**
 * Build the first-person rig for a weapon (or a bare fist when `weaponKey`
 * is null). The caller parents `group` to the camera and poses it with
 * animateViewModel().
 */
export function buildViewModel(weaponKey) {
  const mat = getCreatureMaterial();
  const group = new THREE.Group();
  const anchor = VM_ANCHOR[weaponKey] || VM_ANCHOR.gun;

  // right arm: from the bottom-right of the screen up to the grip
  const right = buildArmMesh(mat);
  right.position.set(0.16, -0.22, 0.34);
  right.rotation.set(-0.62, -0.12, 0);
  group.add(right);

  if (weaponKey && TWO_HANDED.has(weaponKey)) {
    // left arm reaches across to the fore-end
    const left = buildArmMesh(mat);
    left.position.set(-0.20, -0.26, 0.26);
    left.rotation.set(-0.95, 0.5, 0.15);
    group.add(left);
  }

  if (weaponKey) {
    const geom = buildWeaponGeom(weaponKey);
    if (geom) {
      const mesh = new THREE.Mesh(geom, mat);
      group.add(mesh);
    }
  }

  group.traverse((o) => { o.frustumCulled = false; });
  return { group, key: weaponKey || 'fist', kick: 0, base: anchor };
}

/**
 * Pose the view model: walk bob, idle sway and the shot kick.
 * @param opts { moving, bobPhase, sway }
 */
export function animateViewModel(rig, dt, opts = {}) {
  rig.kick = Math.max(0, rig.kick - dt * 5.5);
  const kick = rig.kick * rig.kick;
  const moving = !!opts.moving;
  const phase = opts.bobPhase || 0;
  const bobY = moving ? Math.sin(phase) * 0.022 : Math.sin((opts.sway || 0) * 1.3) * 0.004;
  const bobX = moving ? Math.cos(phase * 0.5) * 0.012 : 0;
  rig.group.position.set(
    rig.base[0] + bobX,
    rig.base[1] + bobY - kick * 0.02,
    rig.base[2] + kick * 0.10
  );
  rig.group.rotation.x = kick * 0.24;
  rig.group.rotation.z = moving ? Math.cos(phase * 0.5) * 0.02 : 0;
}
