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
  // --- cities: pavement, walls, signage and the interiors that fill them
  CONCRETE: 19,
  ASPHALT: 20,
  STONE_BRICK: 21,
  MARBLE: 22,
  SLATE: 23,      // roofs: castles, warehouses, city towers
  SCREEN: 24,     // cinema
  SIGN_CINEMA: 25,
  SIGN_BANK: 26,
  SIGN_SHOP: 27,
  SIGN_FOOD: 28,
  SIGN_HOSPITAL: 29,
  SIGN_HOTEL: 30,
  TABLE: 31,
  CHAIR: 32,
  BED: 33,
  SHELF: 34,
  LAMP: 35,
  COUNTER: 36,
  // --- ports and shipwrecks
  CRATE: 37,
  SAIL: 38,
  BANNER: 39,     // castle pennants
  COAL_ORE: 40,
  GOLD_ORE: 41,
  LADDER: 42,     // climbing: multi-storey buildings, wells, castle drums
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
  CONCRETE: 22,
  ASPHALT: 23,
  STONE_BRICK: 24,
  MARBLE: 25,
  SLATE: 26,
  SCREEN: 27,
  SIGN_CINEMA: 28,
  SIGN_BANK: 29,
  SIGN_SHOP: 30,
  SIGN_FOOD: 31,
  SIGN_HOSPITAL: 32,
  SIGN_HOTEL: 33,
  TABLE_TOP: 34,
  TABLE_SIDE: 35,
  CHAIR_TOP: 36,
  CHAIR_SIDE: 37,
  BED_TOP: 38,
  BED_SIDE: 39,
  SHELF: 40,
  LAMP: 41,
  COUNTER_TOP: 42,
  COUNTER_SIDE: 43,
  CRATE: 44,
  SAIL: 45,
  BANNER: 46,
  COAL_ORE: 47,
  GOLD_ORE: 48,
  LADDER: 49,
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

// City fabric. Again off the hotbar: these only turn up in generated cities.
def(B.CONCRETE, 'Concrete', { tex: { all: T.CONCRETE }, sound: 'stone' });
def(B.ASPHALT, 'Asphalt', { tex: { all: T.ASPHALT }, sound: 'soft' });
def(B.STONE_BRICK, 'Stone Bricks', { tex: { all: T.STONE_BRICK }, sound: 'stone' });
def(B.MARBLE, 'Marble', { tex: { all: T.MARBLE }, sound: 'stone' });
def(B.SLATE, 'Slate Roof', { tex: { all: T.SLATE }, sound: 'stone' });
def(B.SCREEN, 'Cinema Screen', { tex: { all: T.SCREEN }, sound: 'glass' });
def(B.SIGN_CINEMA, 'Cinema Sign', { tex: { all: T.SIGN_CINEMA }, sound: 'wood' });
def(B.SIGN_BANK, 'Bank Sign', { tex: { all: T.SIGN_BANK }, sound: 'wood' });
def(B.SIGN_SHOP, 'Shop Sign', { tex: { all: T.SIGN_SHOP }, sound: 'wood' });
def(B.SIGN_FOOD, 'Restaurant Sign', { tex: { all: T.SIGN_FOOD }, sound: 'wood' });
def(B.SIGN_HOSPITAL, 'Hospital Sign', { tex: { all: T.SIGN_HOSPITAL }, sound: 'wood' });
def(B.SIGN_HOTEL, 'Hotel Sign', { tex: { all: T.SIGN_HOTEL }, sound: 'wood' });
def(B.COUNTER, 'Counter', { tex: { top: T.COUNTER_TOP, bottom: T.PLANKS, side: T.COUNTER_SIDE }, sound: 'wood' });
def(B.CRATE, 'Crate', { tex: { all: T.CRATE }, sound: 'wood' });
def(B.SAIL, 'Sail', { tex: { all: T.SAIL }, sound: 'soft' });
def(B.BANNER, 'Banner', { tex: { all: T.BANNER }, sound: 'soft' });
def(B.COAL_ORE, 'Coal Ore', { tex: { all: T.COAL_ORE }, sound: 'stone' });
def(B.GOLD_ORE, 'Gold Ore', { tex: { all: T.GOLD_ORE }, sound: 'stone' });

// Furniture: full cubes with their own faces, the way a crafting table does it.
def(B.TABLE, 'Table', { tex: { top: T.TABLE_TOP, bottom: T.PLANKS, side: T.TABLE_SIDE }, sound: 'wood' });
def(B.CHAIR, 'Chair', { tex: { top: T.CHAIR_TOP, bottom: T.PLANKS, side: T.CHAIR_SIDE }, sound: 'wood' });
def(B.BED, 'Bed', { tex: { top: T.BED_TOP, bottom: T.PLANKS, side: T.BED_SIDE }, sound: 'soft' });
def(B.SHELF, 'Bookshelf', { tex: { top: T.PLANKS, bottom: T.PLANKS, side: T.SHELF }, sound: 'wood' });
def(B.LAMP, 'Lamp', { tex: { all: T.LAMP }, sound: 'glass' });

// A ladder is a rung of wood you climb: not solid (you walk into it), not
// opaque (you see straight through the gaps), and `climb` is how fast
// `player.js` pulls you up it. Space goes up, Shift goes down.
def(B.LADDER, 'Ladder', {
  tex: { all: T.LADDER }, kind: 'cutout', opaque: false, solid: false,
  ladder: true, climb: 3.4, sound: 'wood',
});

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