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
| left click | break block · poke animals (hold to repeat) |
| right click | place block (hold to repeat) |
| middle click | pick block |
| `1`–`0`, scroll, click | select block |
| `Space` | jump · swim up · double-tap to toggle flight |
| `Shift` | sneak |
| `Ctrl` | sprint |
| `F` | toggle flight |
| `B` | debug overlay (FPS, position, triangles, seed) |
| `F2` | save a screenshot |
| `Esc` | pause (world is saved) |

## Features

- **Infinite procedural world** — seeded Perlin fBm terrain with continents,
  hills, snow-capped mountains, beaches, oceans, carved caves, oak trees and
  flower/tall-grass meadows.
- **Chunked rendering** — 16×16×64 chunks streamed around the player with a
  per-frame generation/meshing budget, ambient occlusion baked per vertex,
  face culling, and three material passes (solid, alpha-tested cutout,
  translucent water with a lowered surface).
- **100% procedural assets** — a 256×256 pixel-art texture atlas, isometric
  hotbar icons, break particles and WebAudio-synthesized sound effects are
  all generated in code.
- **Physics** — AABB voxel collision, gravity, jumping, swimming with
  buoyancy, sneak/sprint, creative flight, head-bob.
- **Sky & atmosphere** — gradient sky dome shader with a sun disc, drifting
  seamless clouds, distance fog, and an underwater fog/tint state.
- **Interaction** — DDA voxel raycasting with a block outline, break/place
  with player-overlap protection, block picking, autosave + reload of edits.
  Sea water floods into holes broken under water, and flowers/tall grass die
  together with the block they rest on.
- **Passive creatures** — sheep, cows, pigs and chickens spawn deterministically
  on grass (same seed, same herd), wander and graze with a small state-machine
  AI, hop single blocks, refuse walls, water and cliffs, and flutter down like
  chickens do. Poke one and it flees in panic; a few pokes and it poofs into
  particles. Distant calls drift across the meadows now and then.
- **Villages** — flat, temperate grassland somewhere on a jittered 6-chunk grid
  grows a hamlet: cobbled crossroads, a roofed well, hay bales and five or six
  plank-and-thatch houses with log posts, glass windows, doorsteps and stepped
  roofs. Each hamlet has a generated name (announced as you walk in) and a herd
  of **villagers** — bipeds with swinging arms who wander the streets on the
  same state-machine AI as the animals, but leashed to their village.

## Development

```sh
npm install        # three + esbuild (runtime), puppeteer/pngjs (tests)
npm run build      # bundle src/ → game.js
npm test           # 128 logic tests (noise, worldgen, mesher, raycast, physics,
                   #   creatures, villages, saves)
npm run test:browser   # headless Chrome end-to-end: boot, render, interact, save
```

Source layout:

```
src/noise.js     seeded Perlin + fBm + hashing
src/blocks.js    block registry (textures, solidity, sounds, hotbar)
src/worldgen.js  terrain, caves, trees, flowers, spawn finding
src/village.js   village sites, layout, block stamping, villager spawn points
src/mesher.js    voxel → geometry (face culling, AO, atlas UVs)
src/raycast.js   DDA grid traversal
src/player.js    physics & collision
src/creatures.js creature species, spawning, wander AI + physics
src/mobmodels.js boxy Three.js creature rigs + animation
src/textures.js  procedural pixel-art atlas + iso icons
src/audio.js     WebAudio synth SFX
src/save.js      localStorage persistence
src/main.js      Three.js scene, chunk manager, input, UI
```

The logic modules are DOM-free, which is why `npm test` can exercise
world generation, meshing, raycasting and physics in plain Node.