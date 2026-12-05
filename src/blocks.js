// Block definitions. Tile indices reference the procedural texture atlas
// (see textures.js): 16x16 grid of 16px tiles in a 256x256 atlas.

export const B = {
  AIR: 0,
  GRASS: 1,
  DIRT: 2,
  STONE: 3,
  SAND: 4,
  LOG: 5,
  LEAVES: 6,
  PLANKS: 7,
  BRICK: 8,
  GLASS: 9,
  WATER: 10,
  SNOW: 11,
  COBBLE: 12,
  BEDROCK: 13,
  FLOWER_RED: 14,
  FLOWER_YELLOW: 15,
  TALL_GRASS: 16,
  THATCH: 17,   // village roofs
  HAY: 18,      // village hay bales
};

// Atlas tile ids
export const T = {
  GRASS_TOP: 0,
  GRASS_SIDE: 1,
  DIRT: 2,
  STONE: 3,
  SAND: 4,
  LOG_SIDE: 5,
  LOG_TOP: 6,
  LEAVES: 7,
  PLANKS: 8,
  BRICK: 9,
  GLASS: 10,
  WATER: 11,
  SNOW_TOP: 12,
  SNOW_SIDE: 13,
  COBBLE: 14,
  BEDROCK: 15,
  FLOWER_RED: 16,
  FLOWER_YELLOW: 17,
  TALL_GRASS: 18,
  THATCH: 19,
  HAY_SIDE: 20,
  HAY_TOP: 21,
};

// kind: 'solid' | 'cutout' (alpha-tested: leaves/glass/plants) | 'water' | 'air'
// opaque: blocks light/AO and hides neighbor faces
// solid: collides with the player
export const BLOCKS = {};

function def(id, name, opts) {
  BLOCKS[id] = Object.assign(
    {
      id,
      name,
      kind: 'solid',
      opaque: true,
      solid: true,
      breakable: true,
    },
    opts
  );
}

def(B.AIR, 'Air', { kind: 'air', opaque: false, solid: false, breakable: false });
def(B.GRASS, 'Grass Block', { tex: { top: T.GRASS_TOP, bottom: T.DIRT, side: T.GRASS_SIDE }, sound: 'soft' });
def(B.DIRT, 'Dirt', { tex: { all: T.DIRT }, sound: 'soft' });
def(B.STONE, 'Stone', { tex: { all: T.STONE }, sound: 'stone' });
def(B.SAND, 'Sand', { tex: { all: T.SAND }, sound: 'soft' });
def(B.LOG, 'Oak Log', { tex: { top: T.LOG_TOP, bottom: T.LOG_TOP, side: T.LOG_SIDE }, sound: 'wood' });
def(B.LEAVES, 'Oak Leaves', { tex: { all: T.LEAVES }, kind: 'cutout', opaque: false, sound: 'soft' });
def(B.PLANKS, 'Oak Planks', { tex: { all: T.PLANKS }, sound: 'wood' });
def(B.BRICK, 'Bricks', { tex: { all: T.BRICK }, sound: 'stone' });
def(B.GLASS, 'Glass', { tex: { all: T.GLASS }, kind: 'cutout', opaque: false, sound: 'glass' });
def(B.WATER, 'Water', { tex: { all: T.WATER }, kind: 'water', opaque: false, solid: false, breakable: false });
def(B.SNOW, 'Snow Block', { tex: { top: T.SNOW_TOP, bottom: T.DIRT, side: T.SNOW_SIDE }, sound: 'soft' });
def(B.COBBLE, 'Cobblestone', { tex: { all: T.COBBLE }, sound: 'stone' });
def(B.BEDROCK, 'Bedrock', { tex: { all: T.BEDROCK }, sound: 'stone', breakable: false });

function defPlant(id, name, tile) {
  def(id, name, { tex: { all: tile }, kind: 'cutout', plant: true, opaque: false, solid: false, sound: 'soft' });
}
defPlant(B.FLOWER_RED, 'Poppy', T.FLOWER_RED);
defPlant(B.FLOWER_YELLOW, 'Dandelion', T.FLOWER_YELLOW);
defPlant(B.TALL_GRASS, 'Tall Grass', T.TALL_GRASS);

// Village blocks: not in the hotbar, they only show up in generated villages.
def(B.THATCH, 'Thatch Roof', { tex: { all: T.THATCH }, sound: 'soft' });
def(B.HAY, 'Hay Bale', { tex: { top: T.HAY_TOP, bottom: T.HAY_TOP, side: T.HAY_SIDE }, sound: 'soft' });

export function isOpaque(id) {
  return BLOCKS[id].opaque;
}
export function isSolid(id) {
  return BLOCKS[id].solid;
}
export function isPlant(id) {
  return !!BLOCKS[id].plant;
}
export function isWater(id) {
  return id === B.WATER;
}
export function blockName(id) {
  return BLOCKS[id] ? BLOCKS[id].name : 'Unknown';
}

// Blocks selectable in the hotbar (10 slots, keys 1-9 and 0)
export const HOTBAR = [
  B.GRASS, B.DIRT, B.STONE, B.SAND, B.COBBLE,
  B.LOG, B.PLANKS, B.LEAVES, B.BRICK, B.GLASS,
];