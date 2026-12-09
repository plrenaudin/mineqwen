# Mineqwhen

A tiny, beautiful Minecraft-like voxel sandbox that runs entirely in the
browser. No build step required to play, no external assets — every texture,
sound and mesh is generated at runtime.

![status](https://img.shields.io/badge/tests-passing-brightgreen)

## Play

**Option A — just open it.** Double-click `index.html`. The game is bundled
into a single classic script (`game.js`), so it works straight from `file://`.

**Option B — local server** (recommended, avoids any browser file:// quirks):

```sh
node server.js          # → http://localhost:8080
```

Then press **Play**. Your world autosaves to `localStorage` every 20 seconds;
close the tab and come back later to continue. Add `?seed=12345` to the URL
to generate a specific world.

## Controls

| Input | Action |
| --- | --- |
| `WASD` / arrows | move |
| mouse | look |
| left click | break block · poke animals · fire weapon (hold to repeat) |
| right click | place block (hold to repeat) |
| middle click | pick block |
| `1`–`0`, scroll, click | select block |
| `V` | swap hotbar: blocks ⇄ weapons |
| `Space` | jump · swim up · double-tap to toggle flight |
| `Shift` | sneak |
| `Ctrl` | sprint |
| `F` | toggle flight |
| `B` | debug overlay (FPS, position, triangles, seed) |
| `F2` | save a screenshot |
| `Esc` | pause (world is saved) |

## Features

- **Infinite procedural world** — seeded Perlin fBm terrain with continents,
  hills, snow-capped mountains, beaches, abyssal oceans, carved cave systems,
  caverns high in the ranges, coal and gold ore, oak trees and flower/tall-grass
  meadows. The world is 128 blocks tall with the sea at 44, so mountains reach
  past the clouds and the ocean floor drops 39 blocks below the waves. Caves are
  a mountain thing — the meadows are solid rock to the bedrock — and every range
  gets exactly **one entrance**: the door is chosen from the columns where a
  cavern reaches a summit, so a mountain is somewhere you walk into rather than
  a honeycomb you have to dig through.
- **Chunked rendering** — 16×16×128 chunks streamed around the player with a
  per-frame generation/meshing budget, ambient occlusion baked per vertex,
  face culling, and three material passes (solid, alpha-tested cutout,
  translucent water with a lowered surface). Terrain is loaded 128 blocks out in
  every direction and the fog closes over it before the last chunk runs out, so
  there is no visible edge to the world.
- **100% procedural assets** — a 256×256 pixel-art texture atlas, isometric
  hotbar icons, break particles and WebAudio-synthesized sound effects are
  all generated in code.
- **Physics** — AABB voxel collision, gravity, jumping, swimming with
  buoyancy, sneak/sprint, creative flight, head-bob, and **ladders** you can
  climb up and down (sneak to let go, no gravity while you hold on).
- **Sky & atmosphere** — gradient sky dome shader with a sun disc, drifting
  seamless clouds, distance fog that clears with the view distance, and an
  underwater fog/tint state.
- **Interaction** — DDA voxel raycasting with a block outline, break/place
  with player-overlap protection, block picking, autosave + reload of edits.
  Sea water floods into holes broken under water, and flowers/tall grass die
  together with the block they rest on.
- **Weapons** — you start with a handgun, and the camera is first person: a
  boxy arm holds whatever is in your hand (a fist in block mode). **V** swaps
  the hotbar between blocks and weapons. Five more weapons are out there to
  find: a rifle, an automatic machine gun, and three launchers — grenade,
  rocket and **mini nuke** — whose shells dig spherical craters, from a hole
  about nine blocks wide up to a mountain leveller. Weapons hide in **cave
  caches** under the ranges and villagers and citizens sometimes **drop**
  theirs when killed (the better the weapon, the rarer the drop); you can
  carry one of each type, and ammo is infinite.
- **Passive creatures** — sheep, cows, pigs and chickens spawn deterministically
  on grass (same seed, same herd), wander and graze with a small state-machine
  AI, hop single blocks, refuse walls, water and cliffs, and flutter down like
  chickens do. Poke one and it flees in panic; a few pokes and it poofs into
  particles. Distant calls drift across the meadows now and then.
- **Villages** — flat, temperate grassland somewhere on a jittered 6-chunk grid
  grows a hamlet: cobbled crossroads, a roofed well, hay bales and four to six
  plank-and-thatch houses with log posts, glass windows, doorsteps and stepped
  roofs. **Every house is furnished** — a partition wall splits the big ones in
  two, and inside there are beds, tables, chairs, shelves, lamps and counters:
  rooms you can actually stand in. Each hamlet has a generated name (announced
  as you walk in) and a herd of nine to fifteen **villagers**, bipeds with
  swinging arms who wander the streets on the same state-machine AI as the
  animals, leashed to their village.
- **Cities** — a rarer, much bigger settlement on a 14-chunk grid (one roughly
  every 900 blocks, against a village every 240). The ground is graded flat,
  then laid out as a 5×5 grid of city blocks around a fountain plaza, with
  asphalt roads, sidewalks, street lamps, parks and multi-storey buildings of
  timber, brick, concrete and stone. Every city gets one of each landmark — a
  **cinema** (screen and rows of seats), a **bank**, a **restaurant**, a
  **hospital** and a **hotel** — each with a pixel-glyph sign over the door and
  furnished floors upstairs. Multi-storey buildings are climbed by a zig-zag
  flight of stairs in the corner, and the towers have **ladders** up to the
  roof. **Citizens** in six outfits walk the streets,
  leashed to their city.
- **Castles** — the rarest settlement of all, on a 24-chunk grid (one every
  ~1500 blocks): a curtain wall with merlons and hanging banners, a gatehouse
  between two flanking towers, four climbable corner towers with slate spires —
  each with a ladder up the corner to the walk — and a four-storey keep with a
  great hall, offices, stairs to the battlements and a postern door out.
- **Ports** — where a shoreline drops away into deep water, a harbour appears
  on a 10-chunk grid (about one every 540 blocks): a cobbled quay, a pier with
  posts, railings, crates and lamps, warehouses and huts behind it, and three
  **boats moored alongside** — hull, mast and sail — floating on the tide.
- **Shipwrecks** — a rare find: out in the deepest water (16 blocks down and
  more), roughly one per 250×250 blocks of open ocean, lie broken
  hulls — a tilted ribbed keel half buried in the sand, a snapped mast,
  scattered crates and a little gold for whoever finds them first.
- **Birds and dragons** — the sky is never empty. Sparrows chatter in flocks over
  the fields, gulls wheel over the coast and ravens circle the high country;
  they orbit, bank into the turn, dive and scatter when you poke one. Very
  rarely, a **dragon** owns a whole territory: twice the size of a bird, it
  weaves, stalls and surges over the peaks instead of tracing a clean circle,
  roars (with embers), and has to be shot a fair few times before it goes down.
- **Sea life** — the oceans are stocked: fish shoal in five colour morphs,
  squid drift over the deeper shelves, octopuses sit on the sea floor and
  dolphin pods cruise the surface and breach. Swimmers are neutral-buoyant and
  fly in three dimensions — they hold their depth band, refuse walls, the sea
  floor and the open air, bank into turns and dart away when poked. Species are
  picked by how deep the water is, so a tide pool stays empty while a trench
  gets squid. Drain the sea and what is left flops on the sand before giving
  up; bubbles rise from the fish nearby.

## Development

```sh
npm install        # three + esbuild (runtime), puppeteer/pngjs (tests)
npm run build      # bundle src/ → game.js
npm test           # 300+ logic tests (noise, worldgen, mesher, raycast, physics,
                   #   creatures, sea life, sky, villages, cities, castles,
                   #   ports, wrecks, interiors, caves, stairs & ladders, saves)
npm run test:browser   # headless Chrome end-to-end: boot, render, interact, save
```

Source layout:

```
src/noise.js     seeded Perlin + fBm + hashing
src/blocks.js    block registry (textures, solidity, sounds, hotbar)
src/worldgen.js  terrain, caves, caverns, ore, trees, flowers, spawn finding
src/stamp.js     shared block stamping: Builder, styles, rooms, furniture
src/village.js   village sites, layout, stamping, villager spawn points
src/city.js      city sites, plots, landmarks, roads, citizen spawn points
src/castle.js    castle sites, curtain wall, gatehouse, keep
src/port.js      harbour sites, quay, pier, warehouses, boats
src/wrecks.js    shipwrecks in deep water
src/mesher.js    voxel → geometry (face culling, AO, atlas UVs)
src/raycast.js   DDA grid traversal
src/player.js    physics & collision
src/creatures.js creature species, spawning, wander AI + physics
src/sealife.js   aquatic species, ocean spawning, swim AI
src/birds.js     bird flocks, dragons, flight model
src/mobmodels.js boxy Three.js creature rigs + animation
src/textures.js  procedural pixel-art atlas + iso icons
src/audio.js     WebAudio synth SFX
src/save.js      localStorage persistence
src/main.js      Three.js scene, chunk manager, input, UI
```

The logic modules are DOM-free, which is why `npm test` can exercise
world generation, meshing, raycasting and physics in plain Node.