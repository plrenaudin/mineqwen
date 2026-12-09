# AGENTS.md

Guidance for AI coding agents working in this repository.

## What this is

**Mineqwhen** — a Minecraft-like voxel sandbox that runs entirely in the
browser. Zero external assets: the texture atlas, hotbar icons, particles and
sound effects are all generated in code at runtime. The only runtime
dependency is `three`.

## Commands

```sh
npm install          # one-time; pulls three, esbuild, puppeteer, pngjs
npm run build        # bundle src/main.js -> game.js  (REQUIRED after src/ edits, see below)
npm test             # smoke tests: pure-logic modules, plain Node, no browser (~1s)
npm run test:browser # headless Chrome end-to-end via puppeteer (~60-90s)
npm run test:all     # both
npm start            # node server.js -> http://localhost:8080
```

There is no linter, no formatter config, and no TypeScript. `npm start` is the
only way to run the app besides opening `index.html` directly.

## The one rule you must not forget

**`game.js` is a generated build artifact — never hand-edit it, and always
rebuild after touching `src/`.**

`index.html` loads `game.js` (an esbuild IIFE bundle, ~1 MB), *not* `src/`.
`npm run test:browser` and manual play both go through `index.html`. If you
edit `src/` and skip `npm run build`, you will debug stale code and the browser
tests will pass against the old bundle while reporting success.

- `npm test` imports `src/` directly, so it does **not** need a rebuild.
- `npm run test:browser` **does**. Build first.
- `index.html`, `style.css` and `server.js` are *not* bundled — edit them
  directly, no build needed.

Recommended loop for any change: edit `src/` → `npm test` → `npm run build` →
`npm run test:browser`.

## Architecture

Source lives in `src/` as flat ES modules (`"type": "module"`). The split is
deliberate: **logic modules are DOM-free and THREE-free** so `npm test` can
exercise world generation, meshing, raycasting, physics and creature AI in
plain Node. Preserve that boundary.

| Module | DOM/THREE | Notes |
| --- | --- | --- |
| `src/noise.js` | no | seeded Perlin 2D/3D, fBm, `hash2`, `mulberry32`, `clamp`, `smoothstep` |
| `src/blocks.js` | no | block registry (`B`, `T`, `BLOCKS`, `HOTBAR`) |
| `src/worldgen.js` | no | terrain, caves, caverns, ore, trees, plants, `findSpawn`, `floodWaterCells` |
| `src/stamp.js` | no | shared stamping: `Builder`, `STYLE` recipes, `furnishRoom`, `plantTree` |
| `src/village.js` | no | village sites, layout, block stamping, villager spawn points |
| `src/city.js` | no | city sites, plot layout, landmarks, roads, citizen spawn points |
| `src/castle.js` | no | castle sites, curtain wall, gatehouse, keep |
| `src/port.js` | no | harbour sites, quay, pier, warehouses, boats |
| `src/landmarks.js` | no | the twelve wonders: one-of-a-kind megastructures, one per world |
| `src/wrecks.js` | no | shipwrecks in deep water |
| `src/sealife.js` | no | aquatic species, ocean spawning, 3D swim AI |
| `src/birds.js` | no | bird flocks, dragon territories, kinematic flight model |
| `src/weapons.js` | no | weapon table, explosion craters, cave caches, humanoid drop rolls |
| `src/apocalypse.js` | no | the end of the world: meteor-rain schedule once a dragon dies |
| `src/mesher.js` | no | voxel → geometry buckets (`solid`/`cutout`/`water`), face culling, AO |
| `src/raycast.js` | no | Amanatides & Woo DDA grid traversal |
| `src/player.js` | no | AABB physics, gravity, swim, fly, sneak/sprint |
| `src/creatures.js` | no | species table, deterministic spawning, wander AI, physics |
| `src/save.js` | *mostly* | only `parseEdits` is Node-safe; `loadSave`/`writeSave` touch `localStorage` |
| `src/textures.js` | yes | procedural pixel-art atlas + iso hotbar icons (canvas) |
| `src/audio.js` | yes | WebAudio-synthesized SFX; fails silently when unavailable |
| `src/mobmodels.js` | yes | boxy THREE rigs for creatures, vertex-coloured merged geometry |
| `src/main.js` | yes | entry point: scene, chunk manager, input, UI, save/load |

Do not add a `THREE` or `document` import to a logic module — it will break
`npm test`. If logic genuinely needs geometry helpers, put them in a new
DOM-free module or in `main.js`.

`main.js` imports `three` as a bare specifier (`import * as THREE from 'three'`);
esbuild inlines it into the bundle, which is why `game.js` is large. That is
expected — don't try to slim the bundle by hand-minifying.

## Core data invariants

These are load-bearing. Breaking them silently corrupts worlds or rendering.

- **Chunk layout**: a chunk is a `Uint8Array` of `CHUNK_X * WORLD_HEIGHT *
  CHUNK_Z` = `16 * 128 * 16` block ids. Indexing is **y-major**:
  `chunkIndex(x, y, z) === (y * CHUNK_Z + z) * CHUNK_X + x`. `x`/`z` are
  chunk-local `0..15`.
- **Constants**: `CHUNK_X = CHUNK_Z = 16`, `WORLD_HEIGHT = 128`,
  `SEA_LEVEL = 44`, `TREE_LINE = 78`, `SNOW_LINE = 96`. Nothing hard-codes a
  height any more — `raycast.js`, `mesher.js`, `player.js` and `creatures.js`
  all read `WORLD_HEIGHT`, and `worldgen.js` exports the rest. If you move a
  bound, move it in one place.
- **Terrain heights are clamped**: `naturalHeight` returns
  `5 … ROCK_TOP` (`WORLD_HEIGHT - 8`), so a mountain can never grow into the
  sky box, and `CAVE_CEILING` (108) keeps caverns out of the topmost rock.
- **Caves are a mountain thing, and a mountain has one door.** `isCave` and
  `isCavern` both bail out when `surface < CAVE_LINE` (`TREE_LINE - 8`), so the
  meadows are solid rock to the bedrock and every cave in the world belongs to a
  range. Inside a chunk the top layer (`y === surface`) is *never* carved — the
  only exception is the cell's door — so a cavern grazing a summit no longer
  punches a hole in it. `caveDoor(seed, gen, cx, cz)` picks it: over a fixed
  `MOUTH_CELL_CHUNKS` (5 = 80 blocks) grid of disjoint cells, it takes the best
  candidate column (`caveDoorColumns`, memoised per chunk) — rocky summit, air
  below, five or more open cells around the first courses underneath so the door
  is not into a dead-end crack, rooms preferred over tunnels, then height. Only
  the chunk that owns the winning column opens it, which is why neighbouring
  chunks agree without talking. Trees and ground cover still skip the door
  column (`getBlockLocal(...) === B.AIR`).
- **Ladders are climbable, not solid.** `B.LADDER` (`kind: 'cutout'`,
  `solid: false`, `climb: 3.4`) is grabbed by `player.js#ladderAt`, which cancels
  gravity, makes `jump` up / `sneak` down and — the part that is easy to break —
  pulls the player onto the rung column when there is no lateral input, or the
  head clips the floor above and the climb stalls a block short. `main.js` keeps
  the `onLadder` flag in sync for the HUD. Anything new that moves the player has
  to respect it (flying and swimming do not grab).
- **Out-of-bounds reads** in `main.js#getBlock`: below `y=0` and in *unloaded*
  chunks returns `B.STONE` (treated as solid, so the player can't fall through
  the world edge); above `WORLD_HEIGHT` returns `B.AIR`.
- **Atlas**: 16×16 grid of 16 px tiles in a 256×256 canvas (`textures.js`).
  Tile ids live in `T` (`blocks.js`); currently 0–49, so there is room, but
  `ATLAS_TILES` must stay 16 unless you also touch `mesher.js`.
- **Editing a block** must dirty the 3×3 neighbourhood (faces and ambient
  occlusion change on neighbours). `setBlock` in `main.js` already does this —
  don't write to `chunk.data` directly anywhere else.
- **Break side effects** (`doBreak` in `main.js`): plants stacked above the
  broken block die with it, and sea water floods into the hole via
  `floodWaterCells`. Both are covered by browser tests.

## Determinism and save compatibility

World generation is seeded and fully deterministic; creature spawning is too
(`chunkCreatureSpawns` derives positions from the seed only, mirroring the
worldgen grass/tree rules so the same seed always yields the same herd).
Smoke tests assert `new WorldGen(seed).generateChunk(...)` is byte-identical
across instances.

Consequences to respect:

- Changing noise frequencies, amplitudes, `SEA_LEVEL`, biome thresholds or
  scatter rules changes every existing world. Prefer adding new features over
  retuning existing constants.
- Edits persist as **absolute world coordinates**, so retuning terrain leaves
  saved edits floating or buried. There is no migration path.
- Save key is `mineqwhen-save-v2` in `localStorage`, plus a separate
  `mineqwhen-seed` key holding the seed of the world the save belongs to. A
  save is ignored when its seed doesn't match the current one (so `?seed=123`
  never mixes worlds). **If you change the save shape — or the world's
  vertical bounds — bump the key.** v2 exists because the world went from 64 to
  128 blocks tall: every v1 position would have been buried in a mountain.
- `edits` serialize as an array of `[key, id]` pairs. `parseEdits` is
  deliberately defensive (tolerates object form, drops malformed rows) because
  one corrupt row must never wipe a player's world. Keep it that way.
- Seed resolution order: `?seed=` URL param → save → random.

## Recipes

**Add a block**

1. Add an id to `B` and a tile id to `T` in `src/blocks.js`.
2. Register it with `def(id, name, {...})` — or `defPlant(id, name, tile)` for
   flowers/grass. Fields: `kind` (`solid` | `cutout` | `water` | `air`),
   `opaque`, `solid`, `breakable`, `plant`, `tex`, `sound`.
   `tex` needs either `{ all }` or `{ top, bottom, side }` — the smoke test
   asserts this for every hotbar block.
3. Add a painter function for the tile and wire it into `PAINTERS` in
   `src/textures.js`, keyed by `T.YOUR_TILE`. Without this the tile renders
   blank.
4. Optionally add to `HOTBAR` (exactly 10 entries; keys `1`–`9` and `0`).
5. `npm test && npm run build && npm run test:browser`.

**Add a creature species** — four tables, one per population, all merged into
`SPECIES` by `creatures.js` (and `birds.js` for the sky): `LAND_SPECIES`
(herd animals), `SEA_SPECIES`, `BIRD_SPECIES` and the single `DRAGON`.
`pickSpecies` only ever walks the land table, so a fish can never wander onto
grass and a sparrow can never spawn in the ocean. Add an entry (`width`/
`height` are the collision AABB; models may be drawn longer or taller — horns,
combs, a dolphin's fluke and a dragon's wings are cosmetic), a matching colour
entry in `PALETTES` (an *array* means "pick a morph"), and box geometry in
`src/mobmodels.js` — quadruped (`cfg` to `buildSpeciesGeoms`), biped
(`buildBipedGeoms`), swimmer (`buildSwimmerGeoms`) or flyer
(`buildFlyerGeoms`). Use `weight: 0` for a species that only spawns from
somewhere else (`villager`, `citizen`, `dragon`). Flags decide the rig *and*
the spawn ring: `humanoid` → biped rig, village/city herd; `aquatic` → swimmer
rig, sea ring, plus `depth` (0 = sea floor, 1 = surface) and `minDepth`;
`flying` → flyer rig, sky ring, plus `alt` (cruising height above ground),
`altSpread`, `radius` (orbit) and `flap` (wing beats per second).

## Villages

`src/village.js` is the whole feature; `worldgen.js` only calls into it.

- **Placement** is a pure function of the seed: village sites sit on a jittered
  `VILLAGE_CELL_CHUNKS`-chunk grid, a cell either tries (`VILLAGE_CHANCE`) or
  does not, and the site must be level, temperate grassland
  (`SEA_LEVEL + 2 … siteMaxHeight()`, relief ≤ `SITE_MAX_RELIEF`). Note
  `siteMaxHeight()` is a *function* of `TREE_LINE` on purpose — a plain `const`
  read at module load hits a TDZ `ReferenceError`. `villageAtCell` memoises per
  `seed:vcx,vcz` — the terrain probe is ~600 samples, never run it twice.
- **A village defers to a city** (`coveredByCity`): where a city's graded disc
  would swallow the site, there is no village. Cities are stamped first.
- **Nothing is saved.** Villages are regenerated from the seed every time, so
  the save format stays `edits` + player only. Player edits are applied after
  generation and therefore always win over a house.
- **Stamping** happens in `decorateChunk` *before* trees and ground cover, so
  `villageBlockedColumns(v)` can keep trunks and flowers off the buildings and
  the roads. Houses level their own pad (dirt fill up to the highest column),
  which is why a village tolerates gently rolling ground.
- **Every house is furnished.** `stampHouse` levels its pad, raises the walls,
  then splits big houses with a partition wall and hands each half to
  `furnishRoom(b, room, kind, rnd)` (`src/stamp.js`): beds, tables, chairs,
  shelves, lamps, counters. The rng is seeded per house, so the furniture is
  identical whichever chunk stamps it.
- **Villagers** are ordinary `Creature`s (`SPECIES.villager`, `weight: 0`) with
  a `home` leash: `pickWanderYaw` aims at a random point inside the village and
  `steerHome` walks it back once it strays past the radius. They keep their own
  cap (`MAX_VILLAGERS`, 16) and despawn further out than animals
  (`VILLAGER_DESPAWN_DISTANCE`), and their ids are stable (`v:<cell>:<spot>`).
  Nine to fifteen of them per village.
- `window.__mq.nearestVillage(dist)` finds one from the console — or from the
  browser test.

## Cities, castles, ports and wrecks

Four more stamped-settlement modules, all built on `src/stamp.js` and all
called from `decorateChunk` in the order **cities → castles → ports → wrecks →
villages → wonders** (built things go down first so trees and flowers can be
kept off them). Rarity is a property of the *grid*, not just the chance: cell
sizes are 96 (village), 160 (port), 224 (city) and 384 (castle) blocks, which
puts one village every ~240 blocks, a port every ~540, a city every ~900 and a
castle every ~1500. Keep that ordering if you add another kind.

- **Cities** (`src/city.js`) grade the ground flat first — `cityGrade(x, z)` is
  called from `WorldGen#surfaceHeight`, so *the terrain itself* is flattened
  before anything is stamped, and `cityBlockedColumns` keeps trees off the
  plots. `cityAtCell` memoises and has a recursion guard: `flatSite` and
  `cityBase` both call `gen.naturalHeight`, never `surfaceHeight`, or a city
  would grade itself into existence. Layout is a 5×5 plot grid (plaza / park /
  block) with one of each landmark (`cinema`, `bank`, `food`, `hospital`,
  `hotel`) placed on the largest free plots, roads on a `CITY_PITCH` grid, and
  `citizenSpawns` on the sidewalks. Citizens are `SPECIES.citizen` with the same
  `home` leash as villagers, ids `c:<cell>:<spot>`, six outfit morphs.
- **Castles** (`src/castle.js`) need a flat site with ≤ 18 relief and level
  their yard near the top of the pad. The wall is checked for holes by the
  smoke test — if you edit it, that assertion is your safety net.
- **Ports** (`src/port.js`) hunt for a shoreline with a drop-off: a coarse pass
  over the cell first (a cell with no coast cannot hold a port), then a dense
  scan for a quay with deep water just offshore. That scan used to cost 2.4 ms
  per cell and made the first city chunk a 34 ms hitch; the pre-pass is why it
  is ~13 ms now. Don't remove it.
- **Wrecks** (`src/wrecks.js`) only appear where the sea floor is
  `WRECK_MIN_DEPTH` (16) or more below `SEA_LEVEL`, one per patch, and they are
  deliberately rare: `WRECK_CHANCE` is 0.001, which is about one hull per
  250×250 blocks of *open ocean* — a third of the world is water but most of it
  is shallow, so a smoke test that only scans a few chunks will find nothing and
  has to sweep a thousand blocks to see one. `chunkWrecks`
  scans a `WRECK_MARGIN` around the chunk and stamps the coin flip *before* the
  terrain probe — a hull is 15 blocks long, so it spills over the chunk border,
  and both chunks stamp their own half (each write is clipped to the chunk it
  was given, and the layout is a pure function of the seed, so the halves fit).
- **Nothing is saved**, same as villages: settlements are regenerated from the
  seed, and player edits (applied afterwards) always win.
- Console hooks: `__mq.nearestCity/nearestCastle/nearestPort/nearestDragon/nearestLandmark`.

## Wonders

`src/landmarks.js` is the whole feature; `worldgen.js` only calls into it. The
twelve megastructures (the Dark Tower, the Great Arena, the Marble Temple, the
Great Pyramid, the Pharos Lighthouse, the Standing Stones, the Ziggurat, the
Colossus, the Great Clock Tower, the Grand Rotunda, the Triumphal Arch, the
Great Windmill) are **not** a settlement kind on a grid — there is exactly
*one* of each per world, ever. Finding one means finding *the* one: no two
wonders of the same kind can exist.

- **Placement is rings, not cells.** Type `i` owns ring `i` around the origin
  at a seeded radius (~1100 + i·620 blocks) and walks seeded angles until the
  terrain fits its type (`dryFlat` for most, `coastSite` for the lighthouse,
  `cragSite` for the Dark Tower, whose top is `base + 58` so the crag must
  stay under 62). First fit wins, memoised per `seed:type`, so every chunk
  agrees and a ring that finds nothing in 48 tries simply lacks that wonder.
  Don't "fix" the rarity by putting wonders on a chance grid — that is exactly
  what would let two Coliseums exist.
- **Every stamper grades and paints its whole `r` square** — the same square
  `landmarkBlockedColumns` returns — so nothing, house or tree or flower, can
  stand inside the grounds, and a wonder stamped over a settlement wins.
  Wonders are stamped **last** in `decorateChunk`.
- **Trees keep off everything now.** `decorateChunk` adds the blocked columns
  of cities, castles, ports, villages *and* wonders to one `built` set, and a
  trunk is only planted where no built column is within three blocks
  (`nearBuilt`) — a canopy reaches three blocks past its trunk, so no leaves
  ever hang over a roof or a wall. The smoke test's `landmarks` section is the
  safety net: it scans every blocked column of every wonder, a castle's wall
  ring and a village's grounds for leaves.
- Console hook: `__mq.nearestLandmark(dist)`; walking into one fires the
  "Discovered: …" toast through `nearestPlace`.

## Upstairs

Everything multi-storey is climbed, and `src/stamp.js` owns how.

- **`Builder.stairwell(x, z, floorY, height, dir, id)`** lays one contiguous
  course of blocks per block of climb along `dir`, and cuts the slab above every
  course but the last to `AIR` — without the well, the flight climbs into the
  floor it is trying to reach and stops one block short. The top course ends up
  flush with the floor above, so you step off rather than up.
- **`Builder.stairCore(b, band, base, storeys, fh, id)`** zig-zags two flights
  through a 3-wide corner band, alternating lane and reversing `dir`, and
  returns `{ keep, flights, top }`. `keep` is the list of columns the stairs
  occupy: pass it as `room.keep` to `furnishRoom` or a chair ends up inside the
  flight.
- Cities build a `stairCore` in the corner band of every `stampBuilding`, and
  castles put one in the corner of the keep, so both are climbed the same way.
- **Towers use ladders instead.** `Builder.ladder(x, z, y0, y1)` runs up a
  corner; `stampTower` keeps that shaft open through the plank floors and cuts a
  postern door so the top walk has an exit (`depth` says how far in — corner
  towers pass 3, gatehouse flanks a direction).
- The `climbing` smoke test is the safety net for all of it: real `Player`
  physics walking a real flight, then a BFS proving every floor of every city
  tower and the keep is reachable from the ground.

## The sky

`src/birds.js` is the whole feature; `creatures.js` only calls into it.

- **Flyers do not use the creature physics.** `Flyer` is kinematic: it orbits a
  home centre at a radius and altitude, banks into the turn, bobs, and clamps
  itself above `groundBelow(getBlock)`. Nothing can get stuck in a mountain
  because nothing collides. The altitude clamp runs *after* the horizontal move,
  so a bird rounding a peak clears it. Two details that took a benchmark to find:
  a flyer is placed *on* its orbit in the constructor (spawning it in the middle
  of a 52-block circle used to lurch it to the rim on frame one), and the orbit
  radius **eases** towards the state's radius, because a dive that closed the
  circle instantly teleported a dragon half its radius across the sky when it
  pulled out.
- **Flocks** come from `chunkBirdFlocks`: 1–2 per chunk, 3–5 birds each, all
  sharing a `{ x, y, z, r }` home, `FLOCK_CHANCE` 0.4 of the time. Gulls only
  ever spawn over water. The cap is `MAX_BIRDS` (18) over a
  `BIRD_SPAWN_RADIUS_CHUNKS` (4) ring — wide, because birds are cheap and the
  sky should look busy, but the sky was a blizzard at 36 and 0.75.
- **Dragons** own a `DRAGON_CELL_CHUNKS` (26 = 416 block) territory at
  `DRAGON_CHANCE` 0.3, and `nearestDragon` finds one. Hitting one does not kill
  it: `hit()` re-aims `homeGoal` 30 blocks away and up, and `home` *eases*
  towards it, so it swoops away fleeing instead of teleporting its whole orbit
  across the sky; only `MAX_DRAGONS` (2) may be aloft. They are also the
  biggest thing in the sky — four times the hit box of a bird (25.6×14.4,
  drawn at `scale: 8` in `mobmodels.js`, the rig reads `baseScale` off the
  geometry, `main.js` multiplies it by the per-creature jitter) — and their
  wings are **two segments a side**: a shoulder group beats from the body and
  a wrist group hangs off its elbow as a child, lagging the shoulder by a
  beat and folding on the upstroke (`animateFlyerRig`), so the flap ripples
  down the wing. They do not trace clean circles: `Flyer#drift` weaves
  two incommensurate sines per axis (`wander`/`wanderRate`), a jink re-rolls the
  speed `throttle` (eased, so a surge is a lurch not a teleport), reverses the
  orbit a third of the time and sometimes forces a dive. **Nothing about a
  dragon's motion may snap**: the drift offset is *applied* through `driftNow`,
  which eases towards the weave, because a jink re-rolls the sine phase and a
  raw phase jump used to teleport the dragon several blocks sideways; the orbit
  radius *and* the orbit centre both ease for the same reason. The smoke test
  measures the worst per-frame move over a minute of shot-at flight and fails if
  it exceeds what orbit + dive + flee + easing can actually produce. A dragon
  that dies does not poof: `die()` drops it out of the sky (`falling` →
  `corpse`), it lands and stays, and `CreatureManager.dragonsDone` closes the
  sky so no other dragon ever spawns (see *The end of the world*). Measured
  against a raven over the same stretch of sky the smoke test asserts a dragon
  changes heading four times as often.
- **Herd bookkeeping is per population.** `CreatureManager.update` counts
  animals, villagers, citizens, sea life, birds and dragons separately, each
  with its own cap and despawn distance (`despawnDistance`). Settlement herds
  (villagers, citizens) are pruned from `villagesSeen`/`citiesSeen` by
  `pruneSettlements`, measured against the *herd distance* — pruning by cell
  count once meant a village 250 blocks away stayed marked "spawned" forever
  and its crowd never came back.
- **Never keep a "we already spawned this" set for dragons.** `spawnDragons`
  asks only one question — *is there a creature with id `d:<cell>`?* — because
  every variant of a `dragonsSeen` set went stale: mark it before the `MAX_DRAGONS`
  check and a capped territory never gets its dragon; mark it after and a dragon
  that flew off is never replaced. Territories are picked nearest-first and
  `MAX_DRAGONS` slots are won by eviction (the farthest flyer gives up its slot
  to one that is nearer, but never one the player is closer to than the
  newcomer). `DRAGON_SPAWN_RANGE` is 96 blocks inside `DRAGON_DESPAWN_DISTANCE`
  so a dragon that circles out of range is not instantly replaced.
- **Settlement NPCs wait for their chunks.** `areaReady(x, z, r, chunkHasData)`
  must be true before a herd spawns: an unloaded chunk reads as solid stone at
  every height, so every spawn test against it fails, and the settlement would
  be marked seen with nobody in it (that is how a city ended up with three
  citizens instead of eighteen).

## Sea life

`src/sealife.js` is the whole feature; `creatures.js` only calls into it.

- **Three populations, three caps.** `CreatureManager` counts land animals,
  villagers and sea life separately, each with its own cap
  (`MAX_CREATURES`/`MAX_VILLAGERS`/`MAX_SEA_CREATURES`), spawn ring and
  despawn distance. Sea life gets a *tighter* ring (`SEA_SPAWN_RADIUS_CHUNKS`
  2 vs 3) because underwater fog stops at ~26 blocks: fish scattered over a
  wider ring would all be invisible.
- **Species follow the depth.** `chunkSeaSpawns` picks a column from the seed,
  reads `gen.surfaceHeight` to get the water depth, and `pickSeaSpecies` only
  offers species whose `minDepth` fits — a 1-block puddle stays empty, a
  trench gets squid and dolphins. Fish shoal and dolphins pod: one slot hands
  back a small group sharing a `{ x, y, z, r }` leash, and every member is
  walked inwards until it lands on a column that is really deep enough (same
  terrain rule worldgen fills water with), so shoals never straddle a beach.
- **Swimmers are not walkers.** `Swimmer` has its own `update`: no gravity,
  neutral buoyancy, a heading *pitch* on top of the yaw, and a depth band it
  steers towards (`aimFeetY`, from `species.depth`). Anything that is not water
  stops it, air included — that is what keeps a fish off the beach. Leaping is
  the one exception, and only above the surface (`move(dt, getBlock, 'leap')`),
  so a dolphin can never hop a sea wall and strand itself.
- **Stranding is a feature, not a bug.** Nothing is saved, so player edits win:
  drain a lagoon and its fish flop on the sand for `DRY_LIMIT` seconds, then
  leave (`creature.gone` → the manager moves it to `mgr.stranded`, and `main.js`
  poofs it).
- **Models.** `buildCreatureRig(key, variant)` dispatches on `species.aquatic`;
  swimmer geometry is cached per `key#variant` and merged once, like the land
  rigs — merging per rig would dispose the cached boxes. `Swimmer.variant`
  (derived from the seed) picks a palette morph.
- `window.__mq.nearestSea(dist, minDepth)` finds water deep enough for sea life
  from the console — or from the browser test.

## Weapons

`src/weapons.js` is the pure logic; `main.js` owns the shooting. The shape:

- **Two hotbars, one strip.** `V` swaps between the block palette and the
  weapons you own; digits/scroll/click select within whichever is showing.
  Left click breaks in block mode and fires in weapon mode; right click and
  middle click are block-mode-only. The first-person **view model** (arm +
  weapon, built in `mobmodels.js`, parented to the camera) shows a fist in
  block mode and kicks back on every shot.
- **The arsenal is one-of-each and persistent** — a `Set` of keys in
  `localStorage` under `mineqwhen-arsenal-v1`, *not* in the v2 save (the save
  shape must not change just because arms did). The player always owns the
  handgun; everything else is found. Ammo is infinite — the only limit is the
  weapon's `rate`.
- **Hitscan vs projectile.** Gun/rifle/machine gun raycast `GUN_RANGE` and
  break the block they hit (`breakBlockAt`, shared with the hand) or wound the
  creature they hit (`Creature#hit` and friends take a damage parameter now).
  Launchers lob a sub-stepped shell that detonates on the first solid block
  or creature.
- **Explosions** destroy every breakable cell of the sphere (`explosionCells`:
  grenade r 4.5 ≈ a nine-block hole, rocket 7, mini nuke 16 — a mountain
  leveller) and kill everything alive near the impact. Bedrock and water are
  spared, and the sea flows back into the crater via `floodCrater`
  (`weapons.js`) — but only *inside* the sphere, so an underwater mini nuke
  floods its own crater and nothing else (the general `floodWaterCells` would
  drain a whole cave system with one shot). Every crater cell goes through
  `setBlock`, so craters persist as edits like any other destruction.
- **Where weapons come from:** cave caches (`chunkWeaponCaches`, a memoised
  pure function of the seed — the highest cave cell with a solid floor of a
  candidate column, in mountain country only) scanned by `scanCaveCaches` a
  few chunks per frame, and humanoid drops (`rollHumanoidDrop`: the better the
  weapon, the rarer; a type already owned is never offered). Both become the
  same spinning-box `pickups` entry; walking into one you don't own collects
  it, one you do own stays on the ground.

## The end of the world

`src/apocalypse.js` is the pure logic; `main.js` owns the theatre. Killing a
dragon (any path — hand, gun, explosion) runs `startApocalypse` from
`killCreature`. **The order is dark-then-rain**: the sky darkens linearly over
`DARKEN_DURATION` (10 s) *first*, and the **400 meteors** only start once it is
fully dark, then fall evenly spaced (with a jitter) over a full minute
(`APOCALYPSE_DURATION` 60 s), each detonating with the **rocket launcher's
 crater** (`METEOR_RADIUS` 7). The schedule is a pure function of the seed and
the player's position at the moment of the kill, so the same kill always rains
the same rain; the spread is a uniform disc (`METEOR_SPREAD` 112, smaller than
the loaded radius so every impact lands on a real surface, not fog-stone).
Killing the dragon also sets `CreatureManager.dragonsDone`, so no other dragon
ever spawns again, and the dead dragon falls out of the sky and lands (it does
not poof) — its corpse stays where it fell, even out of despawn range.

- **Meteors are theatre, not physics**: a glowing sphere + halo appears
  `METEOR_APEX` above its column and falls for `METEOR_FALL_TIME`, but the
  *schedule* decides when it detonates — the mesh is removed on impact and the
  blast goes through the shared `explode(..., opts)`.
- **Meteor craters are transient**: `explode` takes `opts.transient` and uses
  `setBlockTransient` (same as `setBlock` minus `edits.set`). Four hundred
  rocket craters would be ~half a million edit rows — enough to blow the
  localStorage quota *and* turn every future `applyEditsToChunk` into a
  half-million-row parse. The apocalypse scars the world that exists; the
  seed regrows it on the next load. Do not "fix" this by recording them.
- **Shake scales with distance** (`opts.shakeMul`): a meteor landing on the
  horizon is a rumble, one at your feet is an earthquake.
- **The darkening** (`applyApocalypseSky`, every frame while `apoc` exists)
  lerps the sky-dome uniforms, fog, clear color, both light intensities and
  the cloud tint from the *constants* — the dome's uniform values are clones,
  never `SKY_TOP` itself, or the per-frame lerp would eat into the palette.
  The sky stays dark after the rain stops; the event is not undone.
- Console/test hooks: `__mq.apocalypse()` (state summary),
  `__mq.startApocalypse()` (trigger it without a dragon) and
  `__mq.killCreature(id)` (drive the real death path in a test).

## Testing conventions

No test framework — both suites are hand-rolled scripts with a local
`check(name, cond, extra)` that prints `✓`/`✗`, tallies failures, and exits
non-zero. Match that style when adding tests; don't introduce Jest/Vitest.

- `test/smoke.mjs` — sections: `noise`, `blocks`, `worldgen`, `mesher`,
  `water flood`, `raycast`, `player`, `creatures`, `sea life`, `villages`,
  `sky`, `cities`, `castles`, `ports`, `landmarks`, `wrecks`, `interiors`,
  `climbing`, `weapons`, `apocalypse`, `save`. Currently ~355 assertions (~3 s). Trust the run output,
  not any number in a doc. Two rules that cost time to learn:
  - **Nothing in a test may read `Math.random`.** The creature wander check used
    to run the real RNG over 1800 frames and failed roughly one run in ten when
    the animal kept choosing "graze"; it now pins `Math.random` to a seeded
    `mulberry32` for the length of the loop. A suite that goes red on its own
    teaches people to ignore it.
  - **Module-level laziness needs a cold-instance test.** The mesher bug below
    (a UV table built after the loop) was invisible to every existing check
    because the suite had already warmed the table by the time it looked. The
    regression test re-imports `src/mesher.js?cold=<timestamp>` to get a fresh
    module.

  Three helpers keep the new sections short:

  - `chunkWorld(gen)` returns a `getBlock` over real generated chunks (cached
    per chunk), for anything that needs physics or voxel reads against terrain;
  - settlement sections scan a patch of chunks rather than one, because a city
    is 88 blocks across and a castle 52 — a single 16×16 chunk never holds the
    whole thing (that mistake cost an hour). The wreck section needs the same
    treatment at scale: hulls are one per 63k blocks now, so it sweeps 61×61;
  - `climbing` has `towerWorld()` + `walkTo()` + a `reachable()` BFS over
    standable cells (level walk, 1-block jump with head room, falls). Asserting
    "there is a stair block here" proves nothing; asserting a *player* can walk
    up it and reach the top floor proves the geometry, and it is the only
    assertion that catches a flight that lands one block short.
  Logic tests otherwise build tiny handcrafted worlds with a hand-rolled
  `getBlock` rather than generating terrain — follow that when testing a new
  logic path (the `sea life` section uses little voxel tanks the same way).
  Note the fake `gen` objects in `creatures` need `naturalHeight` as well as
  `surfaceHeight`: `village.js` asks `city.js` for `naturalHeight` to decide
  whether a city would cover the site.
- `test/browser.mjs` — boots `file://…/index.html?seed=424242` in headless
  Chrome with SwiftShader (`--enable-unsafe-swiftshader`, ~4 minutes).
  Sections: `boot`, `gameplay`, `weapons`, `villages`, `sealife`, `cities`,
  `castles and ports`, `wonders`, `sky`, `apocalypse`, `errors`. It asserts on screenshots
  via `pngjs` (colour counts, accent-green title text, "glass is see-through")
  and drives gameplay through the debug hook. Each settlement section teleports
  the player there, sleeps long enough for the chunks to stream, then checks the
  voxels (`__mq.B` names the blocks — never hard-code an id) and the NPCs, and
  writes `/tmp/mq-city.png`, `/tmp/mq-castle.png`, `/tmp/mq-port.png`,
  `/tmp/mq-wonder.png`, `/tmp/mq-dragon.png`, `/tmp/mq-apocalypse.png`.
- **Sleep, don't poll.** Chunk streaming is budgeted, so a teleport needs
  3.5–7 s before the world around the player is real. `getBlock` reports an
  unloaded chunk as stone, which turns into silently wrong assertions rather
  than errors.
- **Keep `window.__mq` in `main.js` intact** — the browser test depends on it
  (`player`, `chunks`, `creatures`, `manager`, `renderer`, `scene`, `camera`,
  `seed`, `fps`, `getBlock`, `setBlock`, `B`, `worldHeight`, `seaLevel`,
  `treeLine`, `save()`, `rigCount()`, `nearestVillage/City/Castle/Port/Sea/
  Dragon/Landmark`, `arsenal()`, `hotbarMode()`, `toggleHotbar()`, `giveWeapon()`,
  `selectWeapon()`, `shoot()`, `spawnPickup()`, `viewModelKey()`,
  `projectiles`, `pickups`, `apocalypse()`, `startApocalypse()`,
  `killCreature(id)`). Add getters rather than removing them. `manager` is the
  `CreatureManager` itself — spawn bookkeeping lives there, so a failing sky
  assertion can report what the spawner actually saw.
- The browser test's fixed seed `424242` is deliberate: the underwater/flooding
  regression needs a known ocean column (`9, 183`, sea floor at 28), and every
  settlement section needs its city/castle/port/dragon to exist. Don't
  randomize it.
- It filters out Google Fonts, network errors and the headless Chrome
  "AudioContext … audio device" warning from the "no page errors"
  assertion, so offline runs are fine.
- Browser tests write screenshots to `/tmp/mq-*.png`.

## Code style

Match the surrounding code — there is no tooling to enforce it:

- ES modules, 2-space indent, semicolons, single quotes, no tabs.
- Every `src/` module opens with a one-or-two-line `//` comment saying what it
  is and whether it is pure logic.
- Longer sections are separated by banner comments:
  `// ------------------------------------------------------------- input`.
- Callback-taking exports (`getBlock`, `occ`, `solidAt`) carry a JSDoc block
  describing the accessor signature.
- Names are terse and game-dev idiomatic (`wx/wy/wz`, `cx/cz`, `lx/lz`,
  `fbm2`, `perlin3`). Keep it consistent.
- Errors in peripheral systems (audio, localStorage, screenshots) fail
  silently or degrade gracefully — a missing sound must never break the game.

## Other notes

- **This is a git repository** on branch `main`, remote `origin` →
  `github.com/plrenaudin/mineqwen` (fetch over HTTPS, push over SSH — there is
  no HTTPS credential helper on this machine). `game.js` **is** committed on
  purpose: a clone has to stay playable straight from `file://`. `.gitignore`
  keeps `node_modules/` and `*.log` out.
- **`?seed=` param, `B` debug overlay** (FPS/pos/tris/seed/mobs) **and `F2`
  screenshot** are the main debugging aids when a change looks wrong in-browser.
- The world is ~33% water. A third of the wet columns are still 1–3 blocks
  deep, but the basins run 20–39 blocks down and 8% of all columns are 16+
  deep, so sea life, shipwrecks and ports all have somewhere to live. Anything
  that needs deep water has to cope with the shallow majority too; don't "fix"
  it by retuning terrain.
- **The mesher hands back typed arrays.** `meshChunk` returns exact-size
  `Float32Array`/`Uint32Array` views, so `main.js` must wrap the index in a
  `THREE.BufferAttribute` — `setIndex(rawTypedArray)` throws
  `Cannot read properties of undefined (reading 'byteLength')` once per chunk,
  silently, and the terrain just does not render.
- **The UV table is built before the first face is written.** `UV_FLAT` is
  filled lazily by `buildUVs()`, and that call belongs at the *top* of
  `meshChunk`. Put it at the bottom (as it once was) and the first chunk of a
  session meshes against an empty table: every UV is 0, every face samples one
  corner of the atlas, and the chunk the player spawns in draws as a solid black
  patch that only goes away when an edit remeshes it. `smoke.mjs` catches it by
  importing `mesher.js` with a cache-busting query (a fresh module is the only
  way to see a cold `UV_FLAT`), and `browser.mjs` asserts no textured mesh in
  the live scene has all-zero UVs.
- Chunk streaming is budgeted (`GEN_BUDGET = 2`, `MESH_BUDGET = 3` per frame,
  `CHUNK_RADIUS = 8`). If you add per-chunk work, put it under the budget or
  the frame rate will tank on low-end machines. Current cost per chunk:
  ~0.7 ms to generate, ~1.7 ms to mesh, ~4.6k triangles.
- **The outer ring of chunks is generated but never meshed.**
  `neighborsHaveData` needs all eight neighbours, and the ring at
  `CHUNK_RADIUS` has none of them loaded — that ring exists so the ring inside
  it can be meshed. So the visible terrain stops at `CHUNK_RADIUS * 16` blocks
  on an axis (chunk `R-1` spans up to `R * 16`) and further on a diagonal,
  which is why `FOG_FAR` is `CHUNK_RADIUS * CHUNK_X + 8`: the fog has to be
  total before the last loaded chunk runs out, or the world ends in a hard edge
  you can see across the map. `FOG_NEAR`/`FOG_FAR` are named constants and the
  underwater branch restores both from them — don't re-hard-code 36.
- **Settlement probes are memoised, terrain probes are not.** `cityAtCell`,
  `villageAtCell`, `castleAtCell`, `portAtCell` and `dragonAtCell` cache per
  cell; `gen.surfaceHeight` does not, and a chunk generation calls it a few
  hundred times. Anything new that samples terrain in a loop should do it once
  and cache it in the settlement object (`cityBase`, `flatSite` do).