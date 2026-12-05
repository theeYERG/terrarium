// v3 feature checks in a real browser: new materials (fireworks, thermite, liquid nitrogen,
// crystal), with screenshots into tests/out/. Usage: node tests/e2e-v3.mjs [url]
// Needs `npm run dev -- --port 5179` running and Google Chrome installed.

import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://localhost:5179/';
const only = process.argv[3] || '';
mkdirSync('tests/out', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const results = [];
const ok = (name, pass, detail) => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}  — ${detail}`); };

async function open(viewport = { width: 1440, height: 900 }, query = '') {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url + query);
  await page.waitForFunction(() => window.__terrarium?.ready, null, { timeout: 60000 });
  await page.click('#enter');
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    const T = window.__terrarium;
    const mats = T.chunks.mats;
    const at = (x, y, z) => mats[x + z * 128 + y * 128 * 128];
    window.H = {
      at,
      top(x, z) { for (let y = 63; y >= 0; y--) { const m = at(x, y, z); if (m && m !== 11 && m !== 12 && m !== 13) return y; } return -1; },
      count(m) { let n = 0; for (let i = 0; i < mats.length; i++) if (mats[i] === m) n++; return n; },
      apply(tool, mat, x, y, z, r = 2.5) { T.apply({ tool, mat, x, y, z, nx: 0, ny: 1, nz: 0, r }); },
      look(tx, ty, tz, dist = 40, yaw = 0.6, pitch = 0.6) {
        T.look(tx + Math.cos(yaw) * Math.cos(pitch) * dist, ty + Math.sin(pitch) * dist, tz + Math.sin(yaw) * Math.cos(pitch) * dist, tx, ty, tz);
      },
      /** the n-th flat grassy spot found spiralling out from the island centre */
      flat(skip = 0) {
        const c = T.info.center;
        let found = 0;
        for (let r = 4; r < 50; r += 3) for (let a = 0; a < 20; a++) {
          const x = Math.round(c[0] + Math.cos(a / 20 * Math.PI * 2) * r), z = Math.round(c[2] + Math.sin(a / 20 * Math.PI * 2) * r);
          const y = H.top(x, z);
          if (H.at(x, y, z) !== 3) continue;
          let flat = true;
          for (let dz = -3; dz <= 3 && flat; dz++) for (let dx = -3; dx <= 3 && flat; dx++) {
            const yy = H.top(x + dx, z + dz);
            if (Math.abs(yy - y) > 1 || H.at(x + dx, yy, z + dz) === 6) flat = false;
          }
          if (flat && found++ === skip) return [x, y, z];
        }
        return [c[0], H.top(c[0], c[2]), c[2]];
      },
      heat(x, y, z, r, times) { for (let k = 0; k < times; k++) setTimeout(() => H.apply('heat', 0, x, y, z, r), k * 60); },
    };
  });
  return { page, ctx, errors };
}

const want = (name) => !only || name.includes(only);

// ── materials ──
if (want('materials')) {
  const { page, ctx, errors } = await open();
  const wait = (ms) => page.waitForTimeout(ms);
  // fireworks: build a small pile and light it
  const [fx, fy, fz] = await page.evaluate(() => H.flat(0));
  await page.evaluate(([x, y, z]) => { for (let k = 0; k < 4; k++) H.apply('add', 30, x, y + 1 + k, z, 1.6); }, [fx, fy, fz]);
  await wait(900);
  await page.evaluate(([x, y, z]) => H.look(x, y + 14, z, 70, 0.9, 0.25), [fx, fy, fz]);
  const fw0 = await page.evaluate(() => H.count(30));
  await page.evaluate(([x, y, z]) => H.heat(x, y + 2, z, 2, 4), [fx, fy, fz]);
  await page.evaluate(() => { const s = window.__terrarium.sky; s.running = false; s.time = 0.92; });
  for (let k = 0; k < 8; k++) { await wait(450); await page.screenshot({ path: `tests/out/v3-fireworks-${k}.png` }); }
  await page.evaluate(() => { const s = window.__terrarium.sky; s.running = true; s.time = 0.34; });
  const fw1 = await page.evaluate(() => H.count(30));
  const bursts = await page.evaluate(() => window.__terrarium.eventCounts.firework ?? 0);
  ok('a lit pile of fireworks launches its rockets', fw0 > 0 && fw1 < fw0 && bursts >= 4, `firework cells ${fw0} -> ${fw1}, bursts ${bursts}`);

  // thermite on a metal plate
  const [tx, ty, tz] = await page.evaluate(() => H.flat(4));
  for (let k = 0; k < 4; k++) { await page.evaluate(([x, y, z]) => { H.apply('add', 21, x, y + 1, z, 2.5); }, [tx, ty, tz]); await wait(120); }
  await wait(600);
  for (let k = 0; k < 3; k++) { await page.evaluate(([x, y, z]) => { H.apply('add', 29, x, y + 4, z, 1.2); }, [tx, ty, tz]); await wait(120); }
  await wait(1200);
  const metal0 = await page.evaluate(() => H.count(21));
  // light it where it actually came to rest
  await page.evaluate(([x, z]) => H.heat(x, H.top(x, z), z, 1.2, 10), [tx, tz]);
  await page.evaluate(([x, y, z]) => H.look(x, y + 2, z, 30, 0.7, 1.0), [tx, ty, tz]);
  await wait(2500);
  await page.screenshot({ path: 'tests/out/v3-thermite.png' });
  await wait(5000);
  const metal1 = await page.evaluate(() => H.count(21));
  ok('thermite melts through a metal plate', metal1 < metal0, `metal cells ${metal0} -> ${metal1}`);

  // liquid nitrogen into the lake
  const lake = await page.evaluate(() => window.__terrarium.info.lake);
  const ice0 = await page.evaluate(() => H.count(9));
  await page.evaluate((l) => { for (let k = 0; k < 6; k++) H.apply('pour', 31, Math.round(l[0]), 50, Math.round(l[2]), 2); }, lake);
  await page.evaluate((l) => H.look(l[0], l[1] + 1, l[2], 34, 2.2, 0.55), lake);
  await wait(3500);
  await page.screenshot({ path: 'tests/out/v3-nitrogen.png' });
  const ice1 = await page.evaluate(() => H.count(9));
  ok('liquid nitrogen freezes part of the lake', ice1 > ice0 + 5, `ice ${ice0} -> ${ice1}`);

  // crystals glow at night
  const [cx, cy, cz] = await page.evaluate(() => H.flat(8));
  await page.evaluate(([x, y, z]) => { H.apply('add', 33, x, y + 1, z, 2.2); }, [cx, cy, cz]);
  await page.evaluate(() => { const s = window.__terrarium.sky; s.running = false; s.time = 0.0; });
  await page.evaluate(([x, y, z]) => H.look(x, y + 1, z, 24, 1.2, 0.95), [cx, cy, cz]);
  await wait(1500);
  await page.screenshot({ path: 'tests/out/v3-crystal-night.png' });
  ok('no page errors with the new materials', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');
  await ctx.close();
}

// ── biomes ──
if (want('biomes')) {
  const names = ['meadow', 'desert', 'tundra', 'volcanic', 'tropical'];
  for (let b = 1; b <= 5; b++) {
    const name = names[b % 5];
    const { page, ctx, errors } = await open({ width: 1440, height: 900 }, `?seed=20261125&biome=${name}`);
    await page.waitForTimeout(1500);
    await page.screenshot({ path: `tests/out/v3-biome-${name}.png` });
    const r = await page.evaluate(() => ({ biome: window.__terrarium.biome, decor: window.__terrarium.decorAlive, trees: window.__terrarium.trees, url: location.search }));
    // a close look at one of the island's trees
    const sig = [0, 4, 1, 5, 3][b % 5];
    let o = -1;
    for (let k = 0; k < r.trees.length; k += 10) if (r.trees[k + 7] === sig) { o = k; break; }
    if (o < 0 && r.trees.length >= 10) o = 0;
    const t = o >= 0 ? [r.trees[o + 4], r.trees[o + 5], r.trees[o + 6], r.trees[o + 8]] : null;
    if (t) {
      await page.evaluate(([x, y, z, h]) => H.look(x, y + h * 0.45, z, h * 2.2 + 6, Math.atan2(z - 64, x - 64), 0.32), t);
      await page.waitForTimeout(900);
      await page.screenshot({ path: `tests/out/v3-biome-${name}-tree.png` });
    }
    const kinds = [...new Set(r.trees.filter((_, i) => i % 10 === 7))].sort().join(',');
    ok(`${name}: loads from the link, plants stay standing`, r.biome === b % 5 && r.url.includes(`biome=${name}`) && r.decor[0] > r.decor[1] * 0.8 && errors.length === 0,
      `biome ${r.biome}, ${r.trees.length / 10} trees (kinds ${kinds}), decorations standing ${r.decor[0]} / ${r.decor[1]}${errors.length ? ', errors: ' + errors.slice(0, 2).join(' | ') : ''}`);
    await ctx.close();
  }
  // the settings chips raise the same seed as a different biome
  const { page, ctx, errors } = await open();
  await page.click('#topbar button:nth-child(6)');
  await page.click('.chip[data-b="2"]');
  await page.waitForFunction(() => window.__terrarium.biome === 2, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => ({ url: location.search, label: document.querySelector('.seed')?.textContent }));
  ok('the Tundra chip turns the island into a tundra', r.url.includes('biome=tundra') && /Tundra/.test(r.label ?? '') && errors.length === 0, `url ${r.url}, label "${r.label}"`);
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} check(s) failed` : `\nAll ${results.length} v3 checks passed`);
process.exit(failed ? 1 : 0);
