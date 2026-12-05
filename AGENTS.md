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
| `src/worldgen.js` | no | terrain, caves, trees, plants, `findSpawn`, `floodWaterCells` |
| `src/village.js` | no | village sites, layout, block stamping, villager spawn points |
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
  CHUNK_Z` = `16 * 64 * 16` block ids. Indexing is **y-major**:
  `chunkIndex(x, y, z) === (y * CHUNK_Z + z) * CHUNK_X + x`. `x`/`z` are
  chunk-local `0..15`.
- **Constants**: `CHUNK_X = CHUNK_Z = 16`, `WORLD_HEIGHT = 64`, `SEA_LEVEL = 24`.
  Vertical bounds are hard-coded in a couple of places too (`raycast.js` stops
  at `y > 127`, `setBlock` rejects `y < 1`) — change them together.
- **Out-of-bounds reads** in `main.js#getBlock`: below `y=0` and in *unloaded*
  chunks returns `B.STONE` (treated as solid, so the player can't fall through
  the world edge); above `WORLD_HEIGHT` returns `B.AIR`.
- **Atlas**: 16×16 grid of 16 px tiles in a 256×256 canvas (`textures.js`).
  Tile ids live in `T` (`blocks.js`); currently 0–21, so there is room, but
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
- Save key is `mineqwhen-save-v1` in `localStorage`, plus a separate
  `mineqwhen-seed` key holding the seed of the world the save belongs to. A
  save is ignored when its seed doesn't match the current one (so `?seed=123`
  never mixes worlds). **If you change the save shape, bump the key.**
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

**Add a creature species** — add an entry to `SPECIES` in
`src/creatures.js` (`width`/`height` are the collision AABB; models may be
drawn taller — horns/combs are cosmetic), a matching colour entry in
`PALETTES`, and box geometry in `src/mobmodels.js`. Spawning is weighted by
`weight` via `pickSpecies` (use `weight: 0` for a species that only spawns from
somewhere else, like `villager`). Mark it `humanoid: true` and
`buildCreatureRig` will build the biped rig instead of the quadruped one.

## Villages

`src/village.js` is the whole feature; `worldgen.js` only calls into it.

- **Placement** is a pure function of the seed: village sites sit on a jittered
  `VILLAGE_CELL_CHUNKS`-chunk grid, a cell either tries (`VILLAGE_CHANCE`) or
  does not, and the site must be level, temperate grassland
  (`SEA_LEVEL + 2 … 38`, relief ≤ `SITE_MAX_RELIEF`). `villageAtCell` memoises
  per `seed:vcx,vcz` — the terrain probe is ~600 samples, never run it twice.
- **Nothing is saved.** Villages are regenerated from the seed every time, so
  the save format stays `edits` + player only. Player edits are applied after
  generation and therefore always win over a house.
- **Stamping** happens in `decorateChunk` *before* trees and ground cover, so
  `villageBlockedColumns(v)` can keep trunks and flowers off the buildings and
  the roads. Houses level their own pad (dirt fill up to the highest column),
  which is why a village tolerates gently rolling ground.
- **Villagers** are ordinary `Creature`s (`SPECIES.villager`, `weight: 0`) with
  a `home` leash: `pickWanderYaw` aims at a random point inside the village and
  `steerHome` walks it back once it strays past the radius. They keep their own
  cap (`MAX_VILLAGERS`) and despawn further out than animals
  (`VILLAGER_DESPAWN_DISTANCE`), and their ids are stable (`v:<cell>:<spot>`).
- `window.__mq.nearestVillage(blocks)` finds one from the console — or from the
  browser test.

## Testing conventions

No test framework — both suites are hand-rolled scripts with a local
`check(name, cond, extra)` that prints `✓`/`✗`, tallies failures, and exits
non-zero. Match that style when adding tests; don't introduce Jest/Vitest.

- `test/smoke.mjs` — sections: `noise`, `blocks`, `worldgen`, `mesher`,
  `water flood`, `raycast`, `player`, `creatures`, `villages`, `save`.
  Currently ~128 assertions. Note the README says "86" and drifts; trust the
  run output. Logic tests build tiny handcrafted worlds with a `Map`-backed
  `getBlock` rather than generating terrain — follow that when testing a new
  logic path. The `villages` section is the exception: it needs a real
  `WorldGen(424242)` (it has a village ~150 blocks from the origin) and caches
  the generated chunks in a `Map` for the simulation loop.
- `test/browser.mjs` — boots `file://…/index.html?seed=424242` in headless
  Chrome with SwiftShader (`--enable-unsafe-swiftshader`). Sections: `boot`,
  `gameplay`, `villages`, `errors`. It asserts on screenshots via `pngjs`
  (colour counts, accent-green title text, "glass is see-through") and drives
  gameplay through the debug hook. The `villages` section teleports to the
  nearest village and checks the herd and the building blocks.
- **Keep `window.__mq` in `main.js` intact** — the browser test depends on it
  (`player`, `chunks`, `creatures`, `renderer`, `scene`, `camera`, `seed`,
  `fps`, `getBlock`, `setBlock`, `save()`). Add getters rather than removing
  them.
- The browser test's fixed seed `424242` is deliberate: the underwater/flooding
  regression needs a known ocean column. Don't randomize it.
- It filters out Google Fonts and network errors from the "no page errors"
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
- The `?seed=` param, `B` debug overlay (FPS/pos/tris/seed) and `F2` screenshot
  are the main debugging aids when a change looks wrong in-browser.
- Chunk streaming is budgeted (`GEN_BUDGET = 2`, `MESH_BUDGET = 3` per frame,
  `CHUNK_RADIUS = 6`). If you add per-chunk work, put it under the budget or
  the frame rate will tank on low-end machines.