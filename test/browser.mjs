// End-to-end browser test with headless Chrome (SwiftShader WebGL).
// Verifies: boot, world rendering, chunk streaming, block editing, no errors.
// Run: node test/browser.mjs

import puppeteer from 'puppeteer';
import { PNG } from 'pngjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// fixed seed: the underwater regression test needs a known ocean column
const url = 'file://' + path.join(root, 'index.html') + '?seed=424242';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { failures++; console.error(`  ✗ FAIL: ${name} ${extra}`); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--mute-audio',
    '--window-size=1280,800',
  ],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });

  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push('console: ' + m.text());
  });

  console.log('boot:');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => {
      const b = document.getElementById('btn-play');
      return b && !b.disabled;
    },
    { timeout: 90000, polling: 250 }
  );
  check('boots and enables Play', true);

  // title screen: the panel must render (accent-green title text)
  await sleep(1200);
  const startShot = await page.screenshot({ path: '/tmp/mq-title.png' });
  const startPng = PNG.sync.read(startShot);
  check('title text renders', hasAccentGreen(startPng), 'no #7ec850-ish pixels found');

  console.log('gameplay:');
  await page.click('#btn-play');
  await sleep(4000); // let chunks stream in

  // deterministic view: look at the horizon
  await page.evaluate(() => {
    window.__mq.player.pitch = 0;
    window.__mq.player.yaw = 0;
  });
  await sleep(300);

  const stats = await page.evaluate(() => {
    const mq = window.__mq;
    if (!mq) return null;
    return {
      chunks: mq.chunks.size,
      fps: mq.fps,
      tris: mq.renderer.info.render.triangles,
      playerY: mq.player.y,
      seed: mq.seed,
      onGround: mq.player.onGround,
    };
  });
  check('__mq hook exists', stats !== null);
  if (stats) {
    check('chunks streamed', stats.chunks >= 40, `chunks=${stats.chunks}`);
    check('player stands on ground', stats.onGround, `y=${stats.playerY}`);
    check('geometry rendered', stats.tris > 5000, `tris=${stats.tris}`);
    check('fps above 10 (swiftshader)', stats.fps > 10, `fps=${stats.fps.toFixed(1)}`);
    console.log(`    (chunks=${stats.chunks} tris=${stats.tris} fps=${stats.fps.toFixed(1)})`);
  }

  // Every textured mesh has to sample the atlas. The mesher used to build its
  // UV table *after* meshing, so the first chunk of a session came out with all
  // UVs at 0 — it sampled one corner of the atlas and rendered as a solid black
  // patch around spawn until a block edit remeshed it. Screenshots never caught
  // it because it depends on which chunk is meshed first.
  const uvStats = await page.evaluate(() => {
    let meshes = 0;
    let blank = 0;
    window.__mq.scene.traverse((o) => {
      if (!o.isMesh || !o.material.map) return;
      const uv = o.geometry.attributes.uv;
      if (!uv) return;
      meshes++;
      for (let i = 0; i < uv.array.length; i++) {
        if (uv.array[i] > 0) return;
      }
      blank++;
    });
    return { meshes, blank };
  });
  check('every textured mesh samples the atlas', uvStats.blank === 0 && uvStats.meshes > 10,
    `${uvStats.blank}/${uvStats.meshes} meshes have all-zero UVs`);

  // passive creatures spawn deterministically on the grass around spawn
  const mobStats = await page.evaluate(() => {
    const mq = window.__mq;
    if (!mq.creatures) return { count: -1 };
    let grounded = 0;
    for (const mob of mq.creatures.values()) {
      if (Number.isFinite(mob.x + mob.y + mob.z)) grounded++;
    }
    return { count: mq.creatures.size, grounded };
  });
  check('creatures spawn near player', mobStats.count >= 1, `creatures=${mobStats.count}`);
  check('creatures have finite positions', mobStats.count === 0 || mobStats.grounded === mobStats.count);

  // block editing round-trip through the real game API
  const edit = await page.evaluate(() => {
    const mq = window.__mq;
    const p = mq.player;
    const bx = Math.floor(p.x), bz = Math.floor(p.z);
    const by = Math.floor(p.y) - 1; // block under the feet
    const before = mq.getBlock(bx, by, bz);
    mq.setBlock(bx, by, bz, 7); // planks
    const during = mq.getBlock(bx, by, bz);
    mq.setBlock(bx, by, bz, before); // restore
    const after = mq.getBlock(bx, by, bz);
    return { before, during, after };
  });
  check('setBlock writes', edit.during === 7, JSON.stringify(edit));
  check('setBlock restores', edit.after === edit.before, JSON.stringify(edit));

  // real mouse interaction: look down, break, then place back
  await page.evaluate(() => {
    window.__mq.player.pitch = -1.1; // look at the ground in front
  });
  await sleep(200);
  const beforeBreak = await page.evaluate(() => {
    const mq = window.__mq;
    const dir = mq.player.lookDir();
    // march the ray ourselves to know which block the click will hit
    const o = { x: mq.player.x, y: mq.player.eyeY(), z: mq.player.z };
    for (let t = 0; t < 6; t += 0.05) {
      const x = Math.floor(o.x + dir.x * t);
      const y = Math.floor(o.y + dir.y * t);
      const z = Math.floor(o.z + dir.z * t);
      const id = mq.getBlock(x, y, z);
      if (id !== 0 && id !== 10) return { x, y, z, id };
    }
    return null;
  });
  check('ray finds a target block', beforeBreak !== null, JSON.stringify(beforeBreak));
  if (beforeBreak) {
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await sleep(150);
    const afterBreak = await page.evaluate(
      (b) => window.__mq.getBlock(b.x, b.y, b.z),
      beforeBreak
    );
    check('left click breaks block', afterBreak === 0, `was ${beforeBreak.id} now ${afterBreak}`);

    await page.mouse.down({ button: 'right' });
    await page.mouse.up({ button: 'right' });
    await sleep(150);
    // after the break the ray hits the block behind; placing restores a block
    // into the hole (or a neighbour) — either means placement worked
    const afterPlace = await page.evaluate((b) => {
      const mq = window.__mq;
      if (mq.getBlock(b.x, b.y, b.z) === 1) return true;
      const dirs = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
      return dirs.some(([dx,dy,dz]) => mq.getBlock(b.x+dx, b.y+dy, b.z+dz) === 1);
    }, beforeBreak);
    check('right click places block', afterPlace, 'no grass appeared at or next to the hit');
  }
  await page.evaluate(() => { window.__mq.player.pitch = 0; });

  // regression: plants resting on a broken block die with it. Build a one
  // block pedestal (grass + dandelion) beside the player and click its side:
  // a ray from ground level would hit the flower first, so hover in fly mode.
  const home = await page.evaluate(() => {
    const p = window.__mq.player;
    return { x: p.x, y: p.y, z: p.z };
  });
  const ped = await page.evaluate(() => {
    const mq = window.__mq;
    const p = mq.player;
    const x = Math.floor(p.x) + 1, z = Math.floor(p.z);
    let top = 1;
    for (let y = mq.worldHeight - 1; y > 0; y--) {
      const id = mq.getBlock(x, y, z);
      if (id !== 0 && id !== 10) { top = y; break; }
    }
    const laneOld = mq.getBlock(x + 1, top, z);
    for (let y = top + 1; y <= top + 4; y++) mq.setBlock(x, y, z, 0);
    mq.setBlock(x + 1, top, z, 0);  // clear the viewing lane
    mq.setBlock(x, top, z, 1);      // grass block to break
    mq.setBlock(x, top + 1, z, 15); // dandelion resting on it
    p.flying = true;
    p.x = x + 1.5; p.y = top - 1.12; p.z = z + 0.5;
    p.vx = p.vy = p.vz = 0;
    p.yaw = Math.PI / 2; p.pitch = 0; // look straight -x at the pedestal
    return { x, top, z, laneOld };
  });
  await sleep(300);
  const pedHit = await page.evaluate(() => {
    const mq = window.__mq;
    const dir = mq.player.lookDir();
    const o = { x: mq.player.x, y: mq.player.eyeY(), z: mq.player.z };
    for (let t = 0; t < 6; t += 0.05) {
      const x = Math.floor(o.x + dir.x * t);
      const y = Math.floor(o.y + dir.y * t);
      const z = Math.floor(o.z + dir.z * t);
      const id = mq.getBlock(x, y, z);
      if (id !== 0 && id !== 10) return { x, y, z, id };
    }
    return null;
  });
  check('ray hits the pedestal block',
    pedHit !== null && pedHit.x === ped.x && pedHit.y === ped.top && pedHit.id === 1,
    JSON.stringify(pedHit));
  if (pedHit && pedHit.x === ped.x && pedHit.y === ped.top) {
    await page.mouse.down({ button: 'left' });
    await page.mouse.up({ button: 'left' });
    await sleep(200);
    const pedAfter = await page.evaluate((c) => ({
      block: window.__mq.getBlock(c.x, c.top, c.z),
      plant: window.__mq.getBlock(c.x, c.top + 1, c.z),
    }), ped);
    check('pedestal block breaks', pedAfter.block === 0, JSON.stringify(pedAfter));
    check('flower on top is destroyed too', pedAfter.plant === 0, JSON.stringify(pedAfter));
  }
  // put the pedestal column back the way we found it
  await page.evaluate((c) => {
    const mq = window.__mq;
    mq.setBlock(c.x + 1, c.top, c.z, c.laneOld);
    mq.setBlock(c.x, c.top, c.z, 1);
    mq.setBlock(c.x, c.top + 1, c.z, 0);
  }, ped);

  // regression: breaking a block under water floods the hole. It used to stay
  // a dry pocket, and the water ceiling above it rendered as a floating sheet
  // of water — "a second layer of water under water".
  // seed 424242: a deep-water column a couple of hundred blocks from spawn,
  // so the suite can fly there and back without streaming the whole map
  const ocean = { x: 9, z: 183 };
  await page.evaluate((o) => {
    const mq = window.__mq;
    const p = mq.player;
    p.flying = true;
    p.x = o.x + 0.5; p.z = o.z + 0.5; p.y = mq.seaLevel + 4;
    p.vx = p.vy = p.vz = 0;
    p.yaw = 0; p.pitch = -1.4; // look straight down at the sea floor
  }, ocean);
  await sleep(4000); // stream chunks in around the new position
  // (getBlock reports unloaded chunks as stone, so verify the column shape
  // only after the stream around the new position has arrived)
  const column = await page.evaluate((o) => {
    const mq = window.__mq;
    let floorY = -1;
    for (let y = mq.seaLevel - 1; y > 1; y--) {
      const id = mq.getBlock(o.x, y, o.z);
      if (id !== 0 && id !== 10) { floorY = y; break; }
    }
    return { floorY, depth: mq.seaLevel - floorY };
  }, ocean);
  const oceanOk = column.floorY > 5 && column.depth >= 10;
  check('known ocean column exists', oceanOk, JSON.stringify({ ...ocean, ...column }));
  if (oceanOk) {
    console.log(`    (ocean at ${ocean.x},${ocean.z}: floor y=${column.floorY}, ${column.depth} deep)`);
    // drop into the water column, a few blocks above the floor
    await page.evaluate((c) => {
      const p = window.__mq.player;
      p.flying = false;
      p.x = c.x + 0.5; p.z = c.z + 0.5; p.y = c.floorY + 3.5;
      p.vy = 0;
      p.yaw = 0; p.pitch = -1.4;
    }, { ...ocean, ...column });
    await sleep(600);
  }
  if (oceanOk) {
    const seaHit = await page.evaluate(() => {
      const mq = window.__mq;
      const dir = mq.player.lookDir();
      const o = { x: mq.player.x, y: mq.player.eyeY(), z: mq.player.z };
      for (let t = 0; t < 6; t += 0.05) {
        const x = Math.floor(o.x + dir.x * t);
        const y = Math.floor(o.y + dir.y * t);
        const z = Math.floor(o.z + dir.z * t);
        const id = mq.getBlock(x, y, z);
        if (id !== 0 && id !== 10) return { x, y, z, id };
      }
      return null;
    });
    check('ray hits the sea floor', seaHit !== null, JSON.stringify(seaHit));
    if (seaHit) {
      // click until the hole floods: a wandering fish can take the click
      // instead of the block (creatures win the ray when they are closer),
      // and creature wander is not deterministic — one click is a flaky test
      let flooded = -1;
      for (let attempt = 0; attempt < 4 && flooded !== 10; attempt++) {
        await page.mouse.down({ button: 'left' });
        await page.mouse.up({ button: 'left' });
        await sleep(300);
        flooded = await page.evaluate((h) => window.__mq.getBlock(h.x, h.y, h.z), seaHit);
      }
      check('water floods into the broken hole', flooded === 10, `hole is now ${flooded}`);
      await page.screenshot({ path: '/tmp/mq-underwater-flood.png' });
    }
  }
  // back home so the rest of the suite sees the spawn area again
  await page.evaluate((h) => {
    const p = window.__mq.player;
    p.flying = false;
    p.x = h.x; p.y = h.y; p.z = h.z;
    p.vx = p.vy = p.vz = 0;
    p.yaw = 0; p.pitch = 0;
  }, home);
  await sleep(4000); // re-stream the spawn chunks

  // walk forward a bit and make sure physics keep us alive above bedrock
  await page.keyboard.down('KeyW');
  await sleep(1500);
  await page.keyboard.up('KeyW');
  const alive = await page.evaluate(() => {
    const p = window.__mq.player;
    return { y: p.y, x: p.x, z: p.z, finite: Number.isFinite(p.x + p.y + p.z) };
  });
  check('player position finite after walking', alive.finite, JSON.stringify(alive));
  check('player above bedrock', alive.y > 1, JSON.stringify(alive));

  // pause via pointer-lock release (synthetic Esc doesn't reach browser UI
  // handling in headless), then resume; save must exist
  await page.evaluate(() => document.exitPointerLock());
  await sleep(400);
  const paused = await page.evaluate(() => ({
    pauseVisible: getComputedStyle(document.getElementById('overlay-pause')).display !== 'none',
    saved: Object.keys(localStorage).some((k) => k.startsWith('mineqwhen-save')),
  }));
  check('Escape pauses and shows menu', paused.pauseVisible);
  check('world autosaved to localStorage', paused.saved);
  await page.click('#btn-resume');
  await sleep(300);
  const resumed = await page.evaluate(
    () => getComputedStyle(document.getElementById('overlay')).display === 'none'
  );
  check('resume hides overlay', resumed);

  // the walk above can end inside a tree canopy, which would make the
  // landscape checks sample leaves; stand on a verified open column nearby
  await page.evaluate(() => {
    const mq = window.__mq;
    const p = mq.player;
    const px = Math.floor(p.x), pz = Math.floor(p.z);
    outer:
    for (let r = 0; r <= 12; r++) {
      for (let dx = -r; dx <= r; dx++) {
        for (let dz = -r; dz <= r; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          const x = px + dx, z = pz + dz;
          let h = -1;
          for (let y = mq.worldHeight - 1; y > 0; y--) {
            if (mq.getBlock(x, y, z) !== 0) { h = y; break; }
          }
          if (h < 0 || ![1, 2, 3, 4].includes(mq.getBlock(x, h, z))) continue;
          let open = true;
          for (let y = h + 1; y <= h + 9; y++) {
            if (mq.getBlock(x, y, z) !== 0) { open = false; break; }
          }
          if (!open) continue;
          p.x = x + 0.5; p.z = z + 0.5; p.y = h + 1; p.vy = 0;
          break outer;
        }
      }
    }
    p.yaw = 0; p.pitch = 0;
  });

  // in-game screenshot: rich terrain in the lower half of the view
  await sleep(800);
  const shot = await page.screenshot({ path: '/tmp/mq-game.png' });
  const png = PNG.sync.read(shot);
  const terrainColors = countColorsRegion(png, 4, 0.4);
  // The world is twice as tall as it used to be, so a level view is more often
  // one long grassy slope: 400 distinct colours still means "textured terrain,
  // not a blank quad".
  check('terrain renders rich detail', terrainColors > 400, `colors=${terrainColors}`);

  // sky: sweep yaw until a top-edge sample lands on open sky, then check blue
  let skyOk = false;
  for (let i = 0; i < 6 && !skyOk; i++) {
    const pix = sample(png, Math.floor(png.width / 2), Math.floor(png.height * 0.06));
    skyOk = pix.b > pix.r + 10 && pix.b > pix.g + 5;
    if (!skyOk) {
      await page.evaluate(() => { window.__mq.player.yaw += Math.PI / 3; });
      await sleep(250);
      // re-shoot for the next attempt (only needed on failure)
      const retry = await page.screenshot();
      Object.assign(png, PNG.sync.read(retry));
    }
  }
  check('sky renders blue', skyOk, JSON.stringify(sample(png, 640, 48)));

  // regression: glass must be see-through (transparent texels discarded,
  // not rendered as opaque black)
  await page.evaluate(() => {
    const mq = window.__mq;
    const p = mq.player;
    p.yaw = 0; p.pitch = 0;
    const fx = Math.floor(p.x);
    const fz = Math.floor(p.z);
    const y = Math.floor(p.y);
    // carve out the whole view corridor first: terrain, trees or canopy
    // from the random world must not occlude the pane sample
    for (let dz = 0; dz >= -6; dz--) {
      for (let dx = -4; dx <= 4; dx++) {
        for (let dy = 0; dy <= 8; dy++) {
          mq.setBlock(fx + dx, y + dy, fz + dz, 0);
        }
      }
    }
    // wall 3 blocks ahead (-z); glass panes left/right, open gap in the middle
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = 0; dy <= 2; dy++) {
        const isGlass = Math.abs(dx) >= 1 && Math.abs(dx) <= 2 && dy >= 1;
        mq.setBlock(fx + dx, y + dy, fz - 3, isGlass ? 9 : (dy === 0 ? 3 : 0));
      }
    }
    // sand backdrop directly behind the panes: the sampled screen region
    // then shows bright sand no matter what scenery lies beyond the corridor
    for (let dx = -3; dx <= 3; dx++) {
      for (let dy = 0; dy <= 4; dy++) {
        mq.setBlock(fx + dx, y + dy, fz - 4, 4); // sand
      }
    }
  });
  await sleep(600);
  const glassShot = PNG.sync.read(await page.screenshot({ path: '/tmp/mq-glass.png' }));
  // grid-sample the upper-left pane region: most pixels must show the bright
  // backdrop through the glass (frame mullions are a minority; before the
  // fix every texel rendered opaque black)
  let bright = 0, total = 0;
  for (let x = Math.floor(glassShot.width * 0.20); x < glassShot.width * 0.42; x += 10) {
    for (let y = Math.floor(glassShot.height * 0.22); y < glassShot.height * 0.42; y += 10) {
      const c = sample(glassShot, x, y);
      total++;
      if (c.r + c.g + c.b > 200) bright++;
    }
  }
  check('glass pane is see-through (not opaque black)', bright / total > 0.5,
    `${bright}/${total} bright px`);

  // weapons: the player starts with a handgun, V swaps the hotbar between
  // blocks and weapons, hitscan shots break what they hit and shells dig
  // craters. Pickups follow the one-of-each rule.
  console.log('weapons:');
  {
    const start = await page.evaluate(() => {
      const mq = window.__mq;
      return { arsenal: mq.arsenal(), mode: mq.hotbarMode(), vm: mq.viewModelKey() };
    });
    check('player starts with a gun', start.arsenal.includes('gun'), JSON.stringify(start));
    check('block mode shows the bare fist', start.mode === 'blocks' && start.vm === 'fist', JSON.stringify(start));

    // V swaps to the weapon hotbar: the arm and the gun ride the camera
    await page.keyboard.press('KeyV');
    await sleep(200);
    const swapped = await page.evaluate(() => {
      const mq = window.__mq;
      return {
        mode: mq.hotbarMode(),
        vm: mq.viewModelKey(),
        slots: document.querySelectorAll('#hotbar .slot').length,
        onCamera: mq.camera.children.length > 0,
      };
    });
    check('V swaps to the weapon hotbar', swapped.mode === 'weapons', JSON.stringify(swapped));
    check('the arm and the gun are on the camera', swapped.vm === 'gun' && swapped.onCamera, JSON.stringify(swapped));
    check('weapon hotbar shows one slot per weapon', swapped.slots === 1, `slots=${swapped.slots}`);

    // hitscan: the handgun breaks the block it hits
    await page.evaluate(() => { window.__mq.player.pitch = -1.2; });
    await sleep(200);
    const gunTarget = await page.evaluate(() => {
      const mq = window.__mq;
      const dir = mq.player.lookDir();
      const o = { x: mq.player.x, y: mq.player.eyeY(), z: mq.player.z };
      for (let t = 0; t < 8; t += 0.05) {
        const x = Math.floor(o.x + dir.x * t);
        const y = Math.floor(o.y + dir.y * t);
        const z = Math.floor(o.z + dir.z * t);
        const id = mq.getBlock(x, y, z);
        if (id !== 0 && id !== 10) return { x, y, z, id };
      }
      return null;
    });
    check('the gun has a target', gunTarget !== null, JSON.stringify(gunTarget));
    if (gunTarget) {
      await page.evaluate(() => window.__mq.shoot());
      await sleep(300);
      const gunAfter = await page.evaluate((b) => window.__mq.getBlock(b.x, b.y, b.z), gunTarget);
      check('the handgun breaks the block it hits', gunAfter === 0,
        `was ${gunTarget.id} now ${gunAfter}`);
    }

    // explosive: the rocket launcher digs a crater around the impact
    const impact = await page.evaluate(() => {
      const mq = window.__mq;
      mq.giveWeapon('rocket');
      mq.selectWeapon(1); // arsenal is [gun, rocket] in tier order
      mq.player.pitch = -1.3;
      const slots = document.querySelectorAll('#hotbar .slot').length;
      const dir = mq.player.lookDir();
      const o = { x: mq.player.x, y: mq.player.eyeY(), z: mq.player.z };
      for (let t = 0; t < 20; t += 0.05) {
        const x = Math.floor(o.x + dir.x * t);
        const y = Math.floor(o.y + dir.y * t);
        const z = Math.floor(o.z + dir.z * t);
        const id = mq.getBlock(x, y, z);
        if (id !== 0 && id !== 10) {
          // count the solid blocks in the future crater box before the blast
          let solid = 0;
          for (let dy = -8; dy <= 8; dy++) {
            for (let dz = -8; dz <= 8; dz++) {
              for (let dx = -8; dx <= 8; dx++) {
                const b = mq.getBlock(x + dx, y + dy, z + dz);
                if (b !== 0 && b !== 10) solid++;
              }
            }
          }
          return { x, y, z, solid, slots };
        }
      }
      return null;
    });
    check('the rocket launcher joins the hotbar', impact !== null && impact.slots === 2,
      JSON.stringify(impact));
    check('the ray finds the impact point', impact !== null);
    if (impact) {
      await page.evaluate(() => window.__mq.shoot());
      await sleep(500); // flight is a fraction of a second; give it room
      const shells = await page.evaluate(() => window.__mq.projectiles);
      check('the shell detonated', shells === 0, `projectiles=${shells}`);
      const crater = await page.evaluate((b) => {
        const mq = window.__mq;
        let solid = 0;
        for (let dy = -8; dy <= 8; dy++) {
          for (let dz = -8; dz <= 8; dz++) {
            for (let dx = -8; dx <= 8; dx++) {
              const id = mq.getBlock(b.x + dx, b.y + dy, b.z + dz);
              if (id !== 0 && id !== 10) solid++;
            }
          }
        }
        return { solid, removed: b.solid - solid };
      }, impact);
      check('the rocket digs a crater', crater.removed > 150, JSON.stringify(crater));
    }

    // pickups: one of each type — a new weapon is collected, a duplicate stays
    const spawned = await page.evaluate(() => {
      const mq = window.__mq;
      const p = mq.player;
      mq.spawnPickup('gun', p.x, p.y, p.z, 'test:gun');
      mq.spawnPickup('rifle', p.x, p.y, p.z, 'test:rifle');
      return mq.pickups.length;
    });
    check('pickups spawn', spawned === 2, `pickups=${spawned}`);
    await sleep(400);
    const afterPickup = await page.evaluate(() => {
      const mq = window.__mq;
      return { arsenal: mq.arsenal(), pickups: mq.pickups.map((p) => p.key) };
    });
    check('a new weapon is picked up on contact', afterPickup.arsenal.includes('rifle'),
      JSON.stringify(afterPickup));
    check('a duplicate type stays on the ground',
      afterPickup.pickups.includes('gun') && !afterPickup.pickups.includes('rifle'),
      JSON.stringify(afterPickup));

    // V swaps back: the fist returns
    await page.keyboard.press('KeyV');
    await sleep(200);
    const back = await page.evaluate(() => {
      const mq = window.__mq;
      return { mode: mq.hotbarMode(), vm: mq.viewModelKey() };
    });
    check('V swaps back to blocks', back.mode === 'blocks' && back.vm === 'fist', JSON.stringify(back));
  }

  // villages: they are seeded, so the same world always holds the same one.
  // Jump to the nearest, then check the buildings, the roads and the herd.
  console.log('villages:');
  {
    const village = await page.evaluate(() => {
      const found = window.__mq.nearestVillage(1500);
      if (!found) return null;
      return {
        id: found.village.id,
        name: found.village.name,
        x: found.village.x,
        z: found.village.z,
        r: found.village.r,
        houses: found.village.houses.length,
      };
    });
    check('seed 424242 grows a village nearby', village !== null, JSON.stringify(village));
    if (village) {
      console.log(`    (village "${village.name}" at ${village.x},${village.z}, ${village.houses} houses)`);
      // hover over the plaza first: the column scan below needs loaded chunks
      await page.evaluate((v) => {
        const p = window.__mq.player;
        p.flying = true;
        p.x = v.x + 0.5; p.z = v.z + 0.5; p.y = window.__mq.seaLevel + 24;
        p.vx = p.vy = p.vz = 0;
      }, village);
      await sleep(3500);
      await page.evaluate((v) => {
        const mq = window.__mq;
        const p = mq.player;
        let h = -1;
        for (let y = mq.worldHeight - 1; y > 0; y--) {
          if (mq.getBlock(v.x, y, v.z) !== 0) { h = y; break; }
        }
        p.flying = false;
        p.y = h + 1;
        p.vy = 0;
        p.yaw = 0; p.pitch = 0;
      }, village);
      await sleep(3000); // let the herd spawn and the chunks around it mesh

      const readHerd = () => page.evaluate(() => {
        const mq = window.__mq;
        const out = [];
        for (const c of mq.creatures.values()) {
          if (c.species.key !== 'villager') continue;
          out.push({
            id: c.id, x: +c.x.toFixed(2), y: +c.y.toFixed(2), z: +c.z.toFixed(2),
            onGround: c.onGround,
            below: mq.B && mq.getBlock(Math.floor(c.x), Math.floor(c.y - 1.1), Math.floor(c.z)),
            leash: Math.hypot(c.x - c.home.x, c.z - c.home.z),
          });
        }
        return out;
      });

      const herd = await readHerd();
      check('villagers spawn in the village', herd.length >= 1, `villagers=${herd.length}`);
      check('villagers stay leashed to their village',
        herd.every((c) => c.leash <= village.r + 8), JSON.stringify(herd.map((c) => c.leash.toFixed(1))));
      // One frame of a villager mid-fall is not a bug — the herd spawns the
      // moment the chunks arrive, so let them land before judging.
      let landed = herd;
      for (let i = 0; i < 8 && !landed.every((c) => c.onGround); i++) {
        await sleep(400);
        landed = await readHerd();
      }
      check('villagers stand on the ground', landed.every((c) => c.onGround),
        JSON.stringify(landed.filter((c) => !c.onGround)));
      check('villager positions are finite',
        herd.every((c) => Number.isFinite(c.x + c.y + c.z)));

      // and they walk about, exactly like the animals do
      await sleep(2500);
      const later = await readHerd();
      let walked = 0;
      for (const a of herd) {
        const b = later.find((c) => c.id === a.id);
        if (b) walked = Math.max(walked, Math.hypot(b.x - a.x, b.z - a.z));
      }
      check('villagers move around', walked > 0.2, `furthest step ${walked.toFixed(2)}`);

      // the settlement itself: count the building blocks in the village volume
      // (a top-down scan would only ever see roofs)
      const built = await page.evaluate((v) => {
        const ids = { thatch: 17, planks: 7, glass: 9, cobble: 12, hay: 18 };
        const counts = { thatch: 0, planks: 0, glass: 0, cobble: 0, hay: 0 };
        for (let dz = -v.r; dz <= v.r; dz++) {
          for (let dx = -v.r; dx <= v.r; dx++) {
            for (let y = 20; y <= 60; y++) {
              const id = window.__mq.getBlock(v.x + dx, y, v.z + dz);
              for (const k in ids) if (id === ids[k]) counts[k]++;
            }
          }
        }
        return counts;
      }, village);
      check('village has thatch roofs', built.thatch > 20, JSON.stringify(built));
      check('village has plank houses', built.planks > 20, JSON.stringify(built));
      check('village has glass windows', built.glass > 0, JSON.stringify(built));
      check('village has cobbled roads', built.cobble > 20, JSON.stringify(built));
      check('village has hay bales', built.hay > 0, JSON.stringify(built));

      // look at a house for the record
      await page.evaluate((v) => {
        const mq = window.__mq;
        const p = mq.player;
        p.yaw = 0; p.pitch = -0.15;
        if (v.houses && v.houses.length) {
          const h = v.houses[0];
          p.yaw = Math.atan2(-(h.x - p.x), -(h.z - p.z));
        }
      }, village);
      await sleep(700);
      await page.screenshot({ path: '/tmp/mq-village.png' });
    }
  }

  // regression: world edits must survive a full quit & reopen. Place a block,
  // save, reload the page from scratch and check the block is still there.
  // sea life: dive into the nearest water deep enough to hold a shoal, and
  // check the fish are there, in the water, moving, and actually drawn.
  console.log('sealife:');
  {
    const sea = await page.evaluate(() => window.__mq.nearestSea(1200, 4));
    check('seed 424242 holds water deep enough for sea life', sea !== null, JSON.stringify(sea));
    if (sea) {
      console.log(`    (sea at ${sea.x},${sea.z}: floor y=${sea.floorY}, ${sea.depth} deep)`);
      // hover above it first: the column scan and the spawner need loaded chunks
      await page.evaluate((s) => {
        const p = window.__mq.player;
        p.flying = true;
        p.x = s.x + 0.5; p.z = s.z + 0.5; p.y = window.__mq.seaLevel + 24;
        p.vx = p.vy = p.vz = 0;
      }, sea);
      await sleep(4000);
      await page.evaluate((s) => {
        const p = window.__mq.player;
        p.flying = false;
        p.y = s.floorY + 2.2;   // mid-water
        p.vy = 0;
        p.yaw = 0.7; p.pitch = -0.1;
      }, sea);
      await sleep(5000); // let the shoals spawn and settle

      check('the player is actually underwater',
        await page.evaluate(() => window.__mq.player.underwater));

      const readSea = () => page.evaluate(() => [...window.__mq.creatures.values()]
        .filter((c) => c.species.aquatic)
        .map((c) => ({
          id: c.id,
          key: c.species.key,
          x: c.x, y: c.y, z: c.z,
          h: c.species.height,
          mid: window.__mq.getBlock(Math.floor(c.x), Math.floor(c.y + c.species.height * 0.5), Math.floor(c.z)),
          near: Math.hypot(c.x - window.__mq.player.x, c.z - window.__mq.player.z) < 64,
        })));

      const shoal = await readSea();
      check('sea life spawns in the water', shoal.length >= 1, `sea=${shoal.length}`);
      console.log(`    (${shoal.length} sea creatures: ${
        [...shoal.reduce((m, c) => m.set(c.key, (m.get(c.key) || 0) + 1), new Map())].map(([k, n]) => `${k}x${n}`).join(', ')})`);
      check('sea life is a known species',
        shoal.every((c) => ['fish', 'squid', 'octopus', 'dolphin'].includes(c.key)),
        JSON.stringify([...new Set(shoal.map((c) => c.key))]));
      check('sea life stays submerged', shoal.every((c) => c.mid === 10), JSON.stringify(shoal.map((c) => c.mid)));
      check('sea life has finite positions', shoal.every((c) => Number.isFinite(c.x + c.y + c.z)));
      check('sea life spawns near the player, not across the map',
        shoal.some((c) => c.near), JSON.stringify(shoal.map((c) => c.near)));

      // every one of them must have a rig standing at its position in the scene
      const rigged = await page.evaluate(() => {
        const pts = [];
        window.__mq.scene.traverse((o) => { if (o.isGroup) pts.push(o.position); });
        return [...window.__mq.creatures.values()]
          .filter((c) => c.species.aquatic)
          .every((c) => pts.some((p) => Math.abs(p.x - c.x) < 0.01 && Math.abs(p.z - c.z) < 0.01));
      });
      check('every sea creature has a model in the scene', rigged);

      // and they swim, rather than sinking to the bottom and staying there
      await sleep(3000);
      const later = await readSea();
      let swam = 0;
      for (const a of shoal) {
        const b = later.find((c) => c.id === a.id);
        if (b) swam = Math.max(swam, Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z));
      }
      check('sea life moves around', swam > 0.2, `furthest step ${swam.toFixed(2)}`);

      await page.screenshot({ path: '/tmp/mq-sealife.png' });
    }
  }

  console.log('cities:');
  {
    const city = await page.evaluate(() => {
      const found = window.__mq.nearestCity(3000);
      if (!found) return null;
      const c = found.city;
      return {
        id: c.id, name: c.name, x: c.x, z: c.z, r: c.r, base: c.base,
        plots: c.plots.length,
        landmarks: c.landmarks.map((l) => l.kind).sort(),
      };
    });
    check('seed 424242 has a city within 3000 blocks', city !== null, JSON.stringify(city));
    if (city) {
      console.log(`    (city "${city.name}" at ${city.x},${city.z}: ${city.plots} plots, ${city.landmarks.join('/')})`);
      // hover above the city so the chunks stream in, then stand on the plaza
      await page.evaluate((c) => {
        const p = window.__mq.player;
        p.flying = true;
        p.x = c.x + 0.5; p.z = c.z + 0.5; p.y = c.base + 40;
        p.vx = p.vy = p.vz = 0;
        p.pitch = -0.5;
      }, city);
      await sleep(7000);
      const street = await page.evaluate((c) => {
        const mq = window.__mq;
        const p = mq.player;
        let h = -1;
        for (let y = mq.worldHeight - 1; y > 0; y--) {
          if (mq.getBlock(c.x, y, c.z) !== 0) { h = y; break; }
        }
        p.flying = false;
        p.y = h + 1;
        p.vy = 0;
        p.yaw = 0; p.pitch = 0;
        return { h };
      }, city);
      await sleep(6000); // let the crowd spawn and the streets mesh

      check('the city has a plaza to stand on', street.h > 0, JSON.stringify(street));
      check('the city is above water', street.h > 44, `h=${street.h}`);

      const crowd = await page.evaluate(() => [...window.__mq.creatures.values()]
        .filter((c) => c.species.key === 'citizen')
        .map((c) => ({ id: c.id, x: c.x, y: c.y, z: c.z, onGround: c.onGround, variant: c.variant })));
      check('the city has a crowd', crowd.length >= 5, `citizens=${crowd.length}`);
      console.log(`    (${crowd.length} citizens, variants ${[...new Set(crowd.map((c) => c.variant))].join(',')})`);
      check('citizens stand on the streets', crowd.length === 0 || crowd.every((c) => c.onGround));
      check('citizens come in different outfits',
        crowd.length < 2 || new Set(crowd.map((c) => c.variant)).size > 1,
        [...new Set(crowd.map((c) => c.variant))].join(','));
      check('citizens have finite positions',
        crowd.every((c) => Number.isFinite(c.x + c.y + c.z)));
      check('every citizen has a model in the scene', await page.evaluate(() => {
        const rigs = window.__mq.rigCount();
        return rigs.citizen >= Math.min(3, rigs.total);
      }));

      // the city is built: roads, landmark signage and something to look at
      const built = await page.evaluate((c) => {
        const mq = window.__mq;
        const tally = {};
        for (let dx = -c.r; dx <= c.r; dx += 1) {
          for (let dz = -c.r; dz <= c.r; dz += 1) {
            const x = c.x + dx;
            const z = c.z + dz;
            for (let y = c.base - 2; y <= c.base + 12; y++) {
              const id = mq.getBlock(x, y, z);
              if (id === 0) continue;
              tally[id] = (tally[id] || 0) + 1;
            }
          }
        }
        return tally;
      }, city);
      const ids = await page.evaluate(() => window.__mq.B);
      const asphalt = built[ids.ASPHALT] || 0;
      const marble = built[ids.MARBLE] || 0;
      const signs = [ids.SIGN_CINEMA, ids.SIGN_BANK, ids.SIGN_SHOP, ids.SIGN_FOOD,
        ids.SIGN_HOSPITAL, ids.SIGN_HOTEL].reduce((n, id) => n + (built[id] || 0), 0);
      check('the city has roads', asphalt > 200, JSON.stringify({ asphalt }));
      check('the city has marble buildings', marble > 100, JSON.stringify({ marble }));
      check('the city has signage', signs > 0, JSON.stringify({ signs }));
      check('the city has multi-storey buildings',
        Object.values(built).reduce((a, b) => a + b, 0) > 20000,
        String(Object.values(built).reduce((a, b) => a + b, 0)));

      // walking into a city announces it, like a village does
      const announced = await page.evaluate(() => document.getElementById('toast').textContent);
      check('walking into the city announces it', /^City of /.test(announced), announced);

      await page.screenshot({ path: '/tmp/mq-city.png' });
    }
  }

  console.log('castles and ports:');
  {
    const castle = await page.evaluate(() => {
      const found = window.__mq.nearestCastle(4000);
      return found ? { ...found.castle, dist: found.dist } : null;
    });
    check('seed 424242 has a castle within 4000 blocks', castle !== null, JSON.stringify(castle));
    if (castle) {
      console.log(`    (castle "${castle.name}" at ${castle.x},${castle.z}, ${Math.round(castle.dist)} away)`);
      await page.evaluate((c) => {
        const p = window.__mq.player;
        p.flying = true;
        p.x = c.x + 0.5; p.z = c.z + 0.5; p.y = c.base + 46;
        p.vx = p.vy = p.vz = 0;
        p.pitch = -0.6;
      }, castle);
      await sleep(7000);
      const keep = await page.evaluate((c) => {
        const mq = window.__mq;
        let masonry = 0;
        let slate = 0;
        let banner = 0;
        for (let dx = -c.r; dx <= c.r; dx += 1) {
          for (let dz = -c.r; dz <= c.r; dz += 1) {
            for (let y = c.base - 1; y <= c.base + 26; y++) {
              const id = mq.getBlock(c.x + dx, y, c.z + dz);
              if (id === mq.B.STONE_BRICK) masonry++;
              else if (id === mq.B.SLATE) slate++;
              else if (id === mq.B.BANNER) banner++;
            }
          }
        }
        return { masonry, slate, banner };
      }, castle);
      check('the castle is built of dressed stone', keep.masonry > 500, JSON.stringify(keep));
      check('the castle has slate spires', keep.slate > 20, JSON.stringify(keep));
      check('the castle flies banners', keep.banner > 0, JSON.stringify(keep));
      await page.screenshot({ path: '/tmp/mq-castle.png' });
    }

    const port = await page.evaluate(() => {
      const found = window.__mq.nearestPort(3000);
      return found ? { ...found.port, dist: found.dist } : null;
    });
    check('seed 424242 has a port within 3000 blocks', port !== null, JSON.stringify(port));
    if (port) {
      console.log(`    (port "${port.name}" at ${port.x},${port.z}, quay y=${port.h})`);
      await page.evaluate((p) => {
        const pl = window.__mq.player;
        pl.flying = true;
        // stand back on the landward side of the quay and look out to sea,
        // the way the pier points
        pl.x = p.x - p.dir[0] * 16 + 0.5;
        pl.z = p.z - p.dir[1] * 16 + 0.5;
        pl.y = p.h + 14;
        pl.vx = pl.vy = pl.vz = 0;
        pl.yaw = Math.atan2(-p.dir[0], -p.dir[1]);   // the camera looks down -Z
        pl.pitch = -0.35;
      }, port);
      await sleep(7000);
      const harbour = await page.evaluate((p) => {
        const mq = window.__mq;
        let planks = 0;
        let sails = 0;
        let water = 0;
        for (let dx = -30; dx <= 30; dx += 1) {
          for (let dz = -30; dz <= 30; dz += 1) {
            for (let y = p.h - 6; y <= p.h + 12; y++) {
              const id = mq.getBlock(p.x + dx, y, p.z + dz);
              if (id === mq.B.PLANKS) planks++;
              else if (id === mq.B.SAIL) sails++;
              else if (id === mq.B.WATER) water++;
            }
          }
        }
        return { planks, sails, water };
      }, port);
      check('the port has a pier and boats', harbour.planks > 100, JSON.stringify(harbour));
      check('the port has boats under sail', harbour.sails > 0, JSON.stringify(harbour));
      check('the port is on the sea', harbour.water > 500, JSON.stringify(harbour));
      await page.screenshot({ path: '/tmp/mq-port.png' });
    }
  }

  console.log('wonders:');
  {
    const wonder = await page.evaluate(() => {
      const found = window.__mq.nearestLandmark(9000);
      return found ? { ...found.landmark, dist: found.dist } : null;
    });
    check('seed 424242 has a wonder within 9000 blocks', wonder !== null, JSON.stringify(wonder));
    if (wonder) {
      console.log(`    (wonder "${wonder.name}" at ${wonder.x},${wonder.z}, ${Math.round(wonder.dist)} away)`);
      await page.evaluate((w) => {
        const p = window.__mq.player;
        p.flying = true;
        // stand off the corner of the grounds and look at the centre, so the
        // whole wonder is in frame whatever its height
        const ox = w.r + 30;
        p.x = w.x + ox + 0.5; p.z = w.z + ox + 0.5; p.y = w.base + 40;
        p.vx = p.vy = p.vz = 0;
        p.yaw = Math.atan2(ox, ox);   // face the centre: v = (-ox, -ox)
        p.pitch = 0;
      }, wonder);
      await sleep(7000);
      const built = await page.evaluate((w) => {
        const mq = window.__mq;
        let built = 0;
        let leaves = 0;
        for (let dz = -w.r; dz <= w.r; dz++) {
          for (let dx = -w.r; dx <= w.r; dx++) {
            for (let y = w.base; y <= w.base + 45; y++) {
              const id = mq.getBlock(w.x + dx, y, w.z + dz);
              if (id === mq.B.LEAVES) leaves++;
              else if (id !== mq.B.AIR && id !== mq.B.WATER) built++;
            }
          }
        }
        return { built, leaves };
      }, wonder);
      check('the wonder is built', built.built > 900, JSON.stringify(built));
      check('no tree grows through the wonder', built.leaves === 0, JSON.stringify(built));
      await page.screenshot({ path: '/tmp/mq-wonder.png' });
    }
  }

  console.log('sky:');
  {
    // birds are everywhere: whatever the player is standing on, the sky above
    // should be busy
    const flock = await page.evaluate(() => {
      const p = window.__mq.player;
      const birds = [...window.__mq.creatures.values()].filter((c) => c.species.flying);
      return birds.map((c) => ({
        id: c.id,
        key: c.species.key,
        x: c.x, y: c.y, z: c.z,
        dragon: !!c.species.dragon,
      }));
    });
    const birds = flock.filter((b) => !b.dragon);
    const dragons = flock.filter((b) => b.dragon);
    check('the sky has birds', birds.length >= 3, `birds=${birds.length}`);
    console.log(`    (${birds.length} birds: ${
      [...new Set(birds.map((b) => b.key))].join(', ')}${dragons.length ? `, ${dragons.length} dragon` : ''})`);
    check('birds are a known species',
      birds.every((b) => ['sparrow', 'gull', 'raven'].includes(b.key)));
    check('birds fly above the ground', await page.evaluate(() => {
      const mq = window.__mq;
      return [...mq.creatures.values()].filter((c) => c.species.flying && !c.species.dragon)
        .every((c) => {
          let ground = -1;
          for (let y = Math.min(mq.worldHeight - 1, Math.floor(c.y)); y > 0; y--) {
            const id = mq.getBlock(Math.floor(c.x), y, Math.floor(c.z));
            if (id !== 0 && id !== 10) { ground = y; break; }
          }
          return c.y >= ground + 2;
        });
    }));
    check('birds have models in the scene', await page.evaluate(() => {
      const rigs = window.__mq.rigCount();
      return rigs.flying >= Math.min(3, rigs.total);
    }));

    // they move: sample twice
    const before = await page.evaluate(() => [...window.__mq.creatures.values()]
      .filter((c) => c.species.flying).map((c) => ({ id: c.id, x: c.x, z: c.z })));
    await sleep(2500);
    const after = await page.evaluate(() => [...window.__mq.creatures.values()]
      .filter((c) => c.species.flying)
      .map((c) => ({ id: c.id, x: c.x, z: c.z, y: c.y })));
    const byId = new Map(after.map((a) => [a.id, a]));
    let moved = 0;
    for (const b of before) {
      const a = byId.get(b.id);
      if (a) moved = Math.max(moved, Math.hypot(a.x - b.x, a.z - b.z));
    }
    check('birds keep flying', moved > 1, `furthest ${moved.toFixed(1)} blocks`);
    const worldHeight = await page.evaluate(() => window.__mq.worldHeight);
    check('birds stay inside the world',
      after.every((b) => b.y > 0 && b.y < worldHeight));

    // dragons: rare, high, and findable from the console
    const dragon = await page.evaluate(() => {
      const found = window.__mq.nearestDragon(6000);
      return found ? { ...found.dragon, dist: found.dist } : null;
    });
    check('a dragon territory exists nearby', dragon !== null, JSON.stringify(dragon));
    if (dragon) {
      console.log(`    (dragon "${dragon.name}" territory at ${dragon.x},${dragon.z}, cruising y=${Math.round(dragon.y)})`);
      check('dragons cruise high above the peaks', dragon.y > 80, `y=${dragon.y}`);
      // fly up to it and make sure it renders and behaves
      await page.evaluate((d) => {
        const p = window.__mq.player;
        p.flying = true;
        p.x = d.x; p.z = d.z; p.y = d.y + 6;
        p.vx = p.vy = p.vz = 0;
      }, dragon);
      await sleep(6000);
      // report the manager's bookkeeping too: an empty sky is only a bug if
      // the spawn pass really had nothing to place
      const sky = await page.evaluate(() => {
        const mq = window.__mq;
        const m = mq.manager;
        const out = [];
        for (const c of mq.creatures.values()) {
          if (!c.species.dragon) continue;
          out.push({ id: c.id, x: Math.round(c.x), y: Math.round(c.y), z: Math.round(c.z), hp: c.hp });
        }
        return {
          dragons: out,
          aloft: m ? m.dragonCount : -1,
          pos: [Math.round(mq.player.x), Math.round(mq.player.y), Math.round(mq.player.z)],
          chunks: mq.chunks.size,
        };
      });
      const aloft = sky.dragons;
      check('the dragon is spawned once the player is close', aloft.length >= 1, JSON.stringify(sky));
      if (aloft.length) {
        check('the dragon flies high', aloft.every((d) => d.y > 60), JSON.stringify(aloft));
        check('the dragon has a model', await page.evaluate(() => window.__mq.rigCount().dragon >= 1));
        // fly alongside it and turn to face it, then take the shot
        await page.evaluate(() => {
          const mq = window.__mq;
          const pl = mq.player;
          let target = null;
          for (const c of mq.creatures.values()) if (c.species.dragon) { target = c; break; }
          if (!target) return;
          pl.flying = true;
          pl.x = target.x - 14; pl.z = target.z - 6; pl.y = target.y + 2;
          pl.vx = pl.vy = pl.vz = 0;
        });
        await sleep(700);
        await page.evaluate(() => {
          const mq = window.__mq;
          const pl = mq.player;
          let target = null;
          for (const c of mq.creatures.values()) if (c.species.dragon) { target = c; break; }
          if (!target) return;
          const dx = target.x - pl.x;
          const dy = (target.y + 1) - pl.eyeY();
          const dz = target.z - pl.z;
          pl.yaw = Math.atan2(-dx, -dz);
          pl.pitch = Math.atan2(dy, Math.hypot(dx, dz));
        });
        await sleep(500);
        await page.screenshot({ path: '/tmp/mq-dragon.png' });
      }
    }
  }

  const pre = await page.evaluate(() => {
    const mq = window.__mq;
    const p = mq.player;
    const bx = Math.floor(p.x), by = Math.floor(p.y) - 1, bz = Math.floor(p.z);
    mq.setBlock(bx, by, bz, 8); // brick under the feet
    mq.save();
    return { bx, by, bz, seed: mq.seed };
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => {
      const b = document.getElementById('btn-play');
      return b && !b.disabled;
    },
    { timeout: 90000, polling: 250 }
  );
  const post = await page.evaluate(
    (b) => ({ block: window.__mq.getBlock(b.bx, b.by, b.bz), seed: window.__mq.seed }),
    pre
  );
  check('block edits survive quit & reopen', post.block === 8, JSON.stringify(post));
  check('world seed restored from save', post.seed === pre.seed, `${pre.seed} -> ${post.seed}`);

  console.log('apocalypse:');
  {
    // the reload above left us on the title screen: the sim only runs in game
    await page.click('#btn-play');
    await sleep(4000); // let the chunks stream back in around the player
    const before = await page.evaluate(() => window.__mq.apocalypse());
    check('the world is not over yet', before === null, JSON.stringify(before));

    // go find a dragon and kill it through the real death path
    const spot = await page.evaluate(() => {
      const mq = window.__mq;
      const near = mq.nearestDragon(8192);
      if (!near) return null;
      const pl = mq.player;
      pl.flying = true;
      pl.x = near.dragon.x + 20; pl.z = near.dragon.z + 20; pl.y = 105;
      pl.vx = pl.vy = pl.vz = 0;
      return { x: near.dragon.x, z: near.dragon.z };
    });
    check('there is a dragon to kill', spot !== null, JSON.stringify(spot));
    await sleep(5000); // chunks stream in, then the dragon spawns over its territory

    const fogBefore = await page.evaluate(() => window.__mq.scene.fog.color.getHex());
    const { killed, yBefore } = await page.evaluate(() => {
      const mq = window.__mq;
      for (const c of mq.creatures.values()) {
        if (c.species.dragon) {
          const y = c.y;
          mq.killCreature(c.id);
          return { killed: true, yBefore: y };
        }
      }
      return { killed: false, yBefore: 0 };
    });
    check('the dragon dies', killed);
    await sleep(1500);
    const ap = await page.evaluate(() => window.__mq.apocalypse());
    check('killing the dragon ends the world', ap !== null && ap.dark > 0, JSON.stringify(ap));
    // the rain waits for the dark: nothing may fall while the sky is still lightening
    check('the sky darkens before the meteors fall', ap.impacts === 0, JSON.stringify(ap));
    const fall = await page.evaluate(() => {
      for (const c of window.__mq.creatures.values()) {
        if (c.species.dragon) return { state: c.state, y: Math.round(c.y) };
      }
      return null;
    });
    // it may already have landed (a dragon dies over its mountains) — what
    // matters is that it left the sky instead of poofing out of it
    check('the dragon falls out of the sky',
      fall && fall.state !== 'circle' && fall.y <= yBefore + 1,
      JSON.stringify(fall) + ` from y=${Math.round(yBefore)}`);
    const fogMid = await page.evaluate(() => window.__mq.scene.fog.color.getHex());
    check('the sky is already dimming', fogMid !== fogBefore,
      `fog #${fogBefore.toString(16)} -> #${fogMid.toString(16)}`);

    // through the darkening and into the rain. Wait rather than sleep a
    // fixed span: the sim clock accumulates clamped frame deltas, so on a
    // slow software renderer the rain can start later than wall clock.
    let ap2 = null;
    for (let w = 0; w < 80; w++) {
      await sleep(500);
      ap2 = await page.evaluate(() => window.__mq.apocalypse());
      if (ap2 && ap2.dark === 1 && ap2.impacts > 0) break;
    }
    check('the meteors fall once it is dark', ap2 && ap2.dark === 1 && ap2.impacts > 0, JSON.stringify(ap2));
    const live = await page.evaluate(() => {
      let n = 0;
      for (const c of window.__mq.creatures.values()) if (c.species.dragon && c.hp > 0) n++;
      return n;
    });
    check('no other dragon spawns', live === 0, `live dragons: ${live}`);
    await page.screenshot({ path: '/tmp/mq-apocalypse.png' });
  }

  console.log('errors:');
  const realErrors = errors.filter(
    (e) => !/fonts\.googleapis|fonts\.gstatic|net::ERR|Failed to load resource|ERR_INTERNET|AudioContext encountered an error from the audio device/i.test(e)
  );
  check('no page errors', realErrors.length === 0, realErrors.join(' | '));
  if (errors.length) console.log(`    (ignored network/font errors: ${errors.length - realErrors.length})`);
} finally {
  await browser.close();
}

function countColors(png, step) {
  const seen = new Set();
  for (let y = 0; y < png.height; y += step) {
    for (let x = 0; x < png.width; x += step) {
      const i = (png.width * y + x) << 2;
      seen.add((png.data[i] >> 3) << 10 | (png.data[i + 1] >> 3) << 5 | (png.data[i + 2] >> 3));
    }
  }
  return seen.size;
}

// color diversity within a horizontal band (fraction of height, from top)
function countColorsRegion(png, step, fromFrac) {
  const seen = new Set();
  const y0 = Math.floor(png.height * fromFrac);
  for (let y = y0; y < png.height; y += step) {
    for (let x = 0; x < png.width; x += step) {
      const i = (png.width * y + x) << 2;
      seen.add((png.data[i] >> 3) << 10 | (png.data[i + 1] >> 3) << 5 | (png.data[i + 2] >> 3));
    }
  }
  return seen.size;
}

function hasAccentGreen(png) {
  for (let y = 0; y < png.height; y += 2) {
    for (let x = 0; x < png.width; x += 2) {
      const i = (png.width * y + x) << 2;
      const r = png.data[i], g = png.data[i + 1], b = png.data[i + 2];
      // #7ec850 with some tolerance for text shadow blending
      if (g > 150 && r > 80 && r < 180 && b < 120 && g > r + 30 && g > b + 40) return true;
    }
  }
  return false;
}

function sample(png, x, y) {
  const i = (png.width * y + x) << 2;
  return { r: png.data[i], g: png.data[i + 1], b: png.data[i + 2] };
}

console.log(failures === 0 ? '\nBROWSER TESTS PASSED' : `\n${failures} BROWSER TEST(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);