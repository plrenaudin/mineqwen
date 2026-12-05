// Procedural 16x16 pixel-art texture atlas drawn on a canvas at runtime.
// No external assets: everything is generated with a seeded RNG.

import { mulberry32 } from './noise.js';
import { T, B, BLOCKS } from './blocks.js';

export const TILE = 16;
export const ATLAS_TILES = 16; // 16x16 grid
export const ATLAS_SIZE = TILE * ATLAS_TILES; // 256

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

class TilePainter {
  constructor(seed) {
    this.rand = mulberry32(seed);
    this.canvas = makeCanvas(TILE, TILE);
    this.ctx = this.canvas.getContext('2d');
    this.img = this.ctx.createImageData(TILE, TILE);
  }

  set(x, y, r, g, b, a = 255) {
    if (x < 0 || x >= TILE || y < 0 || y >= TILE) return;
    const i = (y * TILE + x) * 4;
    this.img.data[i] = r;
    this.img.data[i + 1] = g;
    this.img.data[i + 2] = b;
    this.img.data[i + 3] = a;
  }

  get(x, y) {
    const i = (y * TILE + x) * 4;
    return [this.img.data[i], this.img.data[i + 1], this.img.data[i + 2], this.img.data[i + 3]];
  }

  jitter(base, amount) {
    const j = () => (this.rand() - 0.5) * 2 * amount;
    return [
      Math.max(0, Math.min(255, base[0] + j())),
      Math.max(0, Math.min(255, base[1] + j())),
      Math.max(0, Math.min(255, base[2] + j())),
    ];
  }

  fillNoise(base, amount, alpha = 255) {
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const [r, g, b] = this.jitter(base, amount);
        this.set(x, y, r, g, b, alpha);
      }
    }
  }

  speckle(base, amount, color, chance) {
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        if (this.rand() < chance) {
          const [r, g, b] = this.jitter(color, amount);
          this.set(x, y, r, g, b);
        }
      }
    }
  }

  done() {
    this.ctx.putImageData(this.img, 0, 0);
    return this.canvas;
  }
}

function paintGrassTop(p) {
  p.fillNoise([110, 172, 66], 16);
  p.speckle(0, 10, [92, 152, 54], 0.18);
  p.speckle(0, 10, [128, 190, 78], 0.12);
}

function paintDirt(p) {
  p.fillNoise([134, 96, 67], 13);
  p.speckle(0, 12, [117, 82, 56], 0.16);
  p.speckle(0, 12, [150, 110, 78], 0.1);
}

function paintGrassSide(p) {
  paintDirt(p);
  // grass strip on top with jagged edge
  for (let x = 0; x < TILE; x++) {
    const depth = 2 + Math.floor(p.rand() * 3); // 2..4
    for (let y = 0; y < depth; y++) {
      const [r, g, b] = p.jitter([110, 172, 66], 14);
      p.set(x, y, r, g, b);
    }
  }
}

function paintStone(p) {
  p.fillNoise([127, 127, 129], 9);
  p.speckle(0, 8, [110, 110, 112], 0.2);
  p.speckle(0, 8, [141, 141, 143], 0.12);
}

function paintSand(p) {
  p.fillNoise([221, 210, 161], 8);
  p.speckle(0, 8, [205, 193, 143], 0.15);
}

function paintLogSide(p) {
  for (let x = 0; x < TILE; x++) {
    const stripe = p.rand();
    let base;
    if (stripe < 0.18) base = [78, 60, 36];
    else if (stripe < 0.4) base = [115, 92, 58];
    else base = [102, 81, 50];
    for (let y = 0; y < TILE; y++) {
      const [r, g, b] = p.jitter(base, 7);
      p.set(x, y, r, g, b);
    }
  }
  // a couple of knots
  for (let k = 0; k < 2; k++) {
    const kx = 2 + Math.floor(p.rand() * 12);
    const ky = 2 + Math.floor(p.rand() * 12);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (Math.abs(dx) + Math.abs(dy) > 1) continue;
        p.set(kx + dx, ky + dy, 70, 54, 32);
      }
    }
  }
}

function paintLogTop(p) {
  const c = 7.5;
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const d = Math.max(Math.abs(x - c), Math.abs(y - c));
      const ring = Math.floor(d) % 2 === 0;
      const base = ring ? [176, 142, 94] : [148, 116, 72];
      const [r, g, b] = p.jitter(base, 6);
      p.set(x, y, r, g, b);
    }
  }
}

function paintLeaves(p) {
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const r = p.rand();
      if (r < 0.14) {
        p.set(x, y, 0, 0, 0, 0); // hole
        continue;
      }
      let base;
      if (r < 0.4) base = [48, 112, 34];
      else if (r < 0.75) base = [62, 132, 42];
      else base = [80, 152, 54];
      const [rr, gg, bb] = p.jitter(base, 10);
      p.set(x, y, rr, gg, bb);
    }
  }
}

function paintPlanks(p) {
  const rowH = 4;
  for (let y = 0; y < TILE; y++) {
    const row = Math.floor(y / rowH);
    const shade = row % 2 === 0 ? 0 : -8;
    for (let x = 0; x < TILE; x++) {
      let base = [178, 144, 96];
      if (y % rowH === rowH - 1) base = [122, 96, 62]; // seam
      const [r, g, b] = p.jitter([base[0] + shade, base[1] + shade, base[2] + shade], 7);
      p.set(x, y, r, g, b);
    }
  }
  // vertical seams, offset per row
  for (let row = 0; row < 4; row++) {
    const seamX = 3 + ((row * 5 + 2) % 10);
    for (let y = row * rowH; y < row * rowH + rowH - 1; y++) {
      p.set(seamX, y, 122, 96, 62);
    }
  }
}

function paintBrick(p) {
  const mortar = [190, 182, 176];
  const brick = [152, 84, 72];
  for (let y = 0; y < TILE; y++) {
    const row = Math.floor(y / 4);
    const offset = row % 2 === 0 ? 0 : 4;
    for (let x = 0; x < TILE; x++) {
      const isMortar = y % 4 === 3 || (x + offset) % 8 === 7;
      const base = isMortar ? mortar : brick;
      const [r, g, b] = p.jitter(base, 8);
      p.set(x, y, r, g, b);
    }
  }
}

function paintGlass(p) {
  // transparent middle, faint frame + streaks
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const edge = x === 0 || y === 0 || x === TILE - 1 || y === TILE - 1;
      if (edge) {
        p.set(x, y, 196, 224, 235, 255);
      } else if ((x === y || x === y + 1) && x > 2 && x < 9) {
        p.set(x, y, 235, 245, 250, 110); // diagonal shine
      } else {
        p.set(x, y, 0, 0, 0, 0);
      }
    }
  }
}

function paintWater(p) {
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const wave = Math.sin((x + y * 2) * 0.9) * 6;
      const [r, g, b] = p.jitter([52, 112, 192], 6);
      p.set(x, y, r, g + wave * 0.4, b + wave * 0.2);
    }
  }
}

function paintSnowTop(p) {
  p.fillNoise([239, 245, 250], 5);
  p.speckle(0, 4, [224, 233, 242], 0.2);
}

function paintSnowSide(p) {
  paintDirt(p);
  for (let x = 0; x < TILE; x++) {
    const depth = 3 + Math.floor(p.rand() * 2);
    for (let y = 0; y < depth; y++) {
      const [r, g, b] = p.jitter([239, 245, 250], 5);
      p.set(x, y, r, g, b);
    }
  }
}

function paintCobble(p) {
  // Voronoi-ish stones
  const seeds = [];
  for (let i = 0; i < 7; i++) {
    seeds.push([p.rand() * TILE, p.rand() * TILE, 0.8 + p.rand() * 0.4]);
  }
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      let best = 1e9, second = 1e9, bi = 0;
      for (let i = 0; i < seeds.length; i++) {
        let dx = Math.abs(x + 0.5 - seeds[i][0]);
        let dy = Math.abs(y + 0.5 - seeds[i][1]);
        dx = Math.min(dx, TILE - dx);
        dy = Math.min(dy, TILE - dy);
        const d = Math.hypot(dx, dy) / seeds[i][2];
        if (d < best) { second = best; best = d; bi = i; }
        else if (d < second) second = d;
      }
      const gap = second - best;
      if (gap < 0.8) {
        const [r, g, b] = p.jitter([88, 88, 90], 6);
        p.set(x, y, r, g, b);
      } else {
        const shade = 112 + ((bi * 37) % 28);
        const [r, g, b] = p.jitter([shade, shade, shade + 2], 8);
        p.set(x, y, r, g, b);
      }
    }
  }
}

function paintBedrock(p) {
  p.fillNoise([70, 70, 74], 22);
  p.speckle(0, 20, [40, 40, 44], 0.3);
  p.speckle(0, 20, [105, 105, 110], 0.18);
}

function paintFlower(p, headColor) {
  // stem
  for (let y = 7; y < 16; y++) {
    p.set(7, y, 58, 122, 44);
    if (y % 3 === 0) p.set(8, y, 66, 134, 50);
  }
  // leaves on stem
  p.set(6, 10, 66, 134, 50);
  p.set(9, 12, 66, 134, 50);
  // head
  const head = [
    [6, 3], [7, 3], [8, 3],
    [5, 4], [6, 4], [7, 4], [8, 4], [9, 4],
    [5, 5], [6, 5], [7, 5], [8, 5], [9, 5],
    [6, 6], [7, 6], [8, 6],
  ];
  for (const [x, y] of head) {
    const [r, g, b] = p.jitter(headColor, 14);
    p.set(x, y, r, g, b);
  }
  // center
  p.set(7, 4, 40, 30, 20);
  p.set(7, 5, 60, 45, 25);
}

function paintTallGrass(p) {
  const blades = [2, 4, 6, 8, 10, 13];
  for (const bx of blades) {
    const h = 5 + Math.floor(p.rand() * 7);
    const lean = p.rand() < 0.5 ? -1 : 1;
    const base = p.rand() < 0.5 ? [96, 158, 60] : [110, 172, 68];
    for (let y = 15; y > 15 - h; y--) {
      const t = (15 - y) / h;
      const x = bx + Math.round(lean * t * 1.6);
      const [r, g, b] = p.jitter(base, 10);
      p.set(x, y, r, g, b);
    }
  }
}

function paintThatch(p) {
  // bundled straw: vertical strands bound by two courses of twine
  for (let x = 0; x < TILE; x++) {
    const strand = p.rand();
    const base = strand < 0.22 ? [176, 148, 78]
      : strand < 0.55 ? [214, 188, 110]
        : strand < 0.82 ? [198, 170, 94] : [226, 202, 126];
    for (let y = 0; y < TILE; y++) {
      const [r, g, b] = p.jitter(base, 10);
      p.set(x, y, r, g, b);
    }
  }
  // twine: two dark, slightly wavy bindings
  for (const ty of [5, 11]) {
    for (let x = 0; x < TILE; x++) {
      const y = ty + (p.rand() < 0.3 ? 1 : 0);
      const [r, g, b] = p.jitter([140, 114, 62], 8);
      p.set(x, y, r, g, b);
    }
  }
  // loose strands catching the light
  for (let i = 0; i < 22; i++) {
    const x = Math.floor(p.rand() * TILE);
    const y = Math.floor(p.rand() * TILE);
    const [r, g, b] = p.jitter([236, 214, 142], 10);
    p.set(x, y, r, g, b);
  }
}

function paintHaySide(p) {
  // compressed straw: dense vertical strands tied with twine
  for (let x = 0; x < TILE; x++) {
    const strand = p.rand();
    const base = strand < 0.25 ? [176, 148, 74] : strand < 0.6 ? [204, 176, 96] : [190, 162, 86];
    for (let y = 0; y < TILE; y++) {
      const [r, g, b] = p.jitter(base, 9);
      p.set(x, y, r, g, b);
    }
  }
  for (const ty of [4, 11]) {
    for (let x = 0; x < TILE; x++) {
      const [r, g, b] = p.jitter([128, 104, 62], 8);
      p.set(x, ty, r, g, b);
    }
  }
}

function paintHayTop(p) {
  // cut end of a bale: concentric rings of straw
  const c = 7.5;
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const d = Math.max(Math.abs(x - c), Math.abs(y - c));
      const ring = Math.floor(d) % 2 === 0;
      const base = ring ? [210, 182, 102] : [184, 156, 80];
      const [r, g, b] = p.jitter(base, 10);
      p.set(x, y, r, g, b);
    }
  }
  p.speckle(0, 12, [150, 124, 64], 0.1);
}

const PAINTERS = {
  [T.GRASS_TOP]: paintGrassTop,
  [T.GRASS_SIDE]: paintGrassSide,
  [T.DIRT]: paintDirt,
  [T.STONE]: paintStone,
  [T.SAND]: paintSand,
  [T.LOG_SIDE]: paintLogSide,
  [T.LOG_TOP]: paintLogTop,
  [T.LEAVES]: paintLeaves,
  [T.PLANKS]: paintPlanks,
  [T.BRICK]: paintBrick,
  [T.GLASS]: paintGlass,
  [T.WATER]: paintWater,
  [T.SNOW_TOP]: paintSnowTop,
  [T.SNOW_SIDE]: paintSnowSide,
  [T.COBBLE]: paintCobble,
  [T.BEDROCK]: paintBedrock,
  [T.FLOWER_RED]: (p) => paintFlower(p, [206, 52, 46]),
  [T.FLOWER_YELLOW]: (p) => paintFlower(p, [235, 200, 60]),
  [T.TALL_GRASS]: paintTallGrass,
  [T.THATCH]: paintThatch,
  [T.HAY_SIDE]: paintHaySide,
  [T.HAY_TOP]: paintHayTop,
};

/**
 * Build the atlas + per-tile canvases + average colors per block.
 * @returns {{ atlas: HTMLCanvasElement, tiles: HTMLCanvasElement[], avgColors: Map<number,[number,number,number]> }}
 */
export function buildTextures(seed = 20240613) {
  const tiles = [];
  for (let tile = 0; tile < ATLAS_TILES * ATLAS_TILES; tile++) {
    const painter = new TilePainter(seed + tile * 7919);
    const paint = PAINTERS[tile];
    if (paint) paint(painter);
    tiles.push(painter.done());
  }

  const atlas = makeCanvas(ATLAS_SIZE, ATLAS_SIZE);
  const actx = atlas.getContext('2d');
  actx.imageSmoothingEnabled = false;
  for (let tile = 0; tile < ATLAS_TILES * ATLAS_TILES; tile++) {
    const tx = (tile % ATLAS_TILES) * TILE;
    const ty = Math.floor(tile / ATLAS_TILES) * TILE;
    actx.drawImage(tiles[tile], tx, ty);
  }

  // average color per block (for break particles)
  const avgColors = new Map();
  for (const idStr of Object.keys(BLOCKS)) {
    const id = Number(idStr);
    const def = BLOCKS[id];
    if (id === B.AIR) continue;
    const tile = def.tex.all !== undefined ? def.tex.all : def.tex.top;
    const img = tiles[tile].getContext('2d').getImageData(0, 0, TILE, TILE).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < img.length; i += 4) {
      if (img[i + 3] > 128) {
        r += img[i]; g += img[i + 1]; b += img[i + 2]; n++;
      }
    }
    if (n === 0) { r = 200; g = 200; b = 200; n = 1; }
    avgColors.set(id, [r / n / 255, g / n / 255, b / n / 255]);
  }

  return { atlas, tiles, avgColors };
}

/**
 * Isometric block icon for the hotbar (or flat tile for plants/glass).
 * @returns HTMLCanvasElement
 */
export function blockIcon(blockId, tiles, size = 52) {
  const def = BLOCKS[blockId];
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;

  const flat = def.plant || blockId === B.GLASS || blockId === B.WATER;
  if (flat) {
    const tile = tiles[def.tex.all];
    const s = size - 8;
    ctx.drawImage(tile, 4, 4, s, s);
    return c;
  }

  const topTile = tiles[def.tex.top !== undefined ? def.tex.top : def.tex.all];
  const sideTile = tiles[def.tex.side !== undefined ? def.tex.side : def.tex.all];

  const w = size * 0.42;   // half-width of the rhombus
  const h = size * 0.21;   // half-height of the rhombus
  const vlen = size * 0.4; // vertical edge length
  const cx = size / 2;
  const y0 = size * 0.09;

  const L = [cx - w, y0 + h];
  const Bt = [cx, y0 + 2 * h];

  const drawFace = (tile, m, shade) => {
    ctx.save();
    ctx.setTransform(m[0] / TILE, m[1] / TILE, m[2] / TILE, m[3] / TILE, m[4], m[5]);
    ctx.drawImage(tile, 0, 0);
    if (shade > 0) {
      ctx.fillStyle = `rgba(0,0,0,${shade})`;
      ctx.fillRect(0, 0, TILE, TILE);
    }
    ctx.restore();
  };

  // right face: origin Bt, u along (w,-h), v along (0,vlen)
  drawFace(sideTile, [w, -h, 0, vlen, Bt[0], Bt[1]], 0.42);
  // left face: origin L, u along (w,h), v along (0,vlen)
  drawFace(sideTile, [w, h, 0, vlen, L[0], L[1]], 0.24);
  // top face: origin L, u along (w,-h) toward Tt, v along (w,h) toward Bt
  drawFace(topTile, [w, -h, w, h, L[0], L[1]], 0);

  return c;
}