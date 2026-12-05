// v3 feature checks in a real browser: new materials (fireworks, thermite, liquid nitrogen,
// crystal), biomes, weather, life, animals, the god powers and the extras (journal, photo mode, walk
// mode, music, rainbow), with screenshots into tests/out/. Usage: node tests/e2e-v3.mjs [url] [section]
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
  await page.evaluate(() => window.__terrarium.climate({ weather: 0 })); // calm weather, so random rain cannot put out the test fires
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
    for (let k = 0; k < r.trees.length; k += 11) if (r.trees[k + 7] === sig) { o = k; break; }
    if (o < 0 && r.trees.length >= 10) o = 0;
    const t = o >= 0 ? [r.trees[o + 4], r.trees[o + 5], r.trees[o + 6], r.trees[o + 8]] : null;
    if (t) {
      await page.evaluate(([x, y, z, h]) => H.look(x, y + h * 0.45, z, h * 2.2 + 6, Math.atan2(z - 64, x - 64), 0.32), t);
      await page.waitForTimeout(900);
      await page.screenshot({ path: `tests/out/v3-biome-${name}-tree.png` });
    }
    const kinds = [...new Set(r.trees.filter((_, i) => i % 11 === 7))].sort().join(',');
    ok(`${name}: loads from the link, plants stay standing`, r.biome === b % 5 && r.url.includes(`biome=${name}`) && r.decor[0] > r.decor[1] * 0.8 && errors.length === 0,
      `biome ${r.biome}, ${r.trees.length / 11} trees (kinds ${kinds}), decorations standing ${r.decor[0]} / ${r.decor[1]}${errors.length ? ', errors: ' + errors.slice(0, 2).join(' | ') : ''}`);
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

// ── weather and seasons ──
if (want('weather')) {
  const { page, ctx, errors } = await open();
  const wait = (ms) => page.waitForTimeout(ms);
  const fpsLog = [];
  const sample = async () => fpsLog.push(Math.round(await page.evaluate(() => window.__fps)));
  const state = () => page.evaluate(() => ({ c: window.__terrarium.climateState, line: document.querySelector('#brand .wx')?.textContent ?? '' }));
  await page.evaluate(() => { const s = window.__terrarium.sky; s.running = false; s.time = 0.42; });

  // rain over the island, then from close up
  await page.evaluate(() => { window.__terrarium.climate({ weather: 2, season: 1 }); window.__terrarium.frameIsland(); });
  await wait(9000);
  await sample();
  await page.screenshot({ path: 'tests/out/v3-weather-rain.png' });
  const lake0 = await page.evaluate(() => window.__terrarium.info.lake);
  await page.evaluate((l) => H.look(l[0], l[1] + 2, l[2], 42, 2.2, 0.35), lake0);
  await wait(1500);
  await page.screenshot({ path: 'tests/out/v3-weather-rain-close.png' });
  const r1 = await state();
  const here = await page.evaluate(() => window.__terrarium.weather.rainHere);
  ok('rain sets in (particles, sky and the weather line)', r1.c.weather === 2 && r1.c.intensity > 0.7 && here > 0.35 && /Summer · Rain/.test(r1.line),
    `intensity ${r1.c.intensity.toFixed(2)}, rain at the camera ${here.toFixed(2)}, line "${r1.line}"`);

  // a thunderstorm picked from the Settings menu: wait for a bolt and catch it on screen
  await page.click('#btn-settings');
  await page.selectOption('#wxsel', '3');
  await page.evaluate(() => { document.activeElement?.blur(); window.__terrarium.frameIsland(); });
  await page.keyboard.press('Escape');
  const before = await page.evaluate(() => window.__terrarium.bolts);
  let struck = true;
  try { await page.waitForFunction((n) => window.__terrarium.bolts > n, before, { polling: 'raf', timeout: 45000 }); } catch { struck = false; }
  await page.screenshot({ path: 'tests/out/v3-weather-storm.png' });
  await wait(3000);
  await sample();
  await page.screenshot({ path: 'tests/out/v3-weather-storm-dark.png' });
  const r2 = await page.evaluate(() => ({ bolts: window.__terrarium.bolts, thunder: window.__terrarium.eventCounts.thunder ?? 0, c: window.__terrarium.climateState }));
  ok('the Settings menu brings a thunderstorm with lightning', struck && r2.thunder > 0 && r2.c.forced === 3,
    `bolts drawn ${r2.bolts}, thunder events ${r2.thunder}, weather pinned to ${r2.c.forced}`);

  // autumn: clear skies, orange and red crowns, leaves drifting down
  await page.evaluate(() => window.__terrarium.climate({ weather: 0, season: 2 }));
  await wait(10000);
  const trees = await page.evaluate(() => window.__terrarium.trees);
  const broadleaf = (t) => { for (let k = 0; k < t.length; k += 11) if ((t[k + 7] === 0 || t[k + 7] === 2) && t[k + 1] === 0) return [t[k + 4], t[k + 5], t[k + 6], t[k + 8]]; return null; };
  const tree = broadleaf(trees);
  if (tree) await page.evaluate(([x, y, z, h]) => H.look(x, y + h * 0.5, z, h * 3 + 12, Math.atan2(z - 64, x - 64), 0.3), tree);
  await wait(2500);
  await page.screenshot({ path: 'tests/out/v3-weather-autumn.png' });
  await page.evaluate(() => window.__terrarium.frameIsland());
  await wait(1200);
  await page.screenshot({ path: 'tests/out/v3-weather-autumn-wide.png' });
  const r3 = await state();
  ok('holding autumn turns the year and the weather line', Math.floor(r3.c.yearT * 4) === 2 && r3.c.seasonLock === 2 && /Autumn/.test(r3.line), `yearT ${r3.c.yearT.toFixed(3)}, line "${r3.line}"`);

  // spring blossom
  await page.evaluate(() => window.__terrarium.climate({ season: 0 }));
  if (tree) await page.evaluate(([x, y, z, h]) => H.look(x, y + h * 0.5, z, h * 3 + 12, Math.atan2(z - 64, x - 64), 0.3), tree);
  await wait(2000);
  await page.screenshot({ path: 'tests/out/v3-weather-spring.png' });

  // winter: a snowstorm at 4x speed covers the island and freezes the lake
  const lake = await page.evaluate(() => window.__terrarium.info.lake);
  const ice0 = await page.evaluate(() => H.count(9));
  await page.evaluate(() => { window.__terrarium.climate({ weather: 4, season: 3 }); window.__terrarium.send({ t: 'speed', v: 4 }); window.__terrarium.frameIsland(); });
  await wait(15000);
  await sample();
  await page.screenshot({ path: 'tests/out/v3-weather-snow.png' });
  await page.evaluate(() => window.__terrarium.climate({ weather: 0 }));
  await wait(8000);
  await page.evaluate((l) => H.look(l[0], l[1] + 1, l[2], 55, 2.2, 0.5), lake);
  await wait(1500);
  await page.screenshot({ path: 'tests/out/v3-weather-winter-lake.png' });
  const r4 = await page.evaluate(() => ({ c: window.__terrarium.climateState, ice: H.count(9) }));
  await page.evaluate(() => window.__terrarium.send({ t: 'speed', v: 1 }));
  ok('winter snow covers the island and the lake freezes', r4.c.snowAmt > 0.5 && r4.ice > ice0 + 50,
    `snow cover ${r4.c.snowAmt.toFixed(2)} down to y ${r4.c.snowFloor.toFixed(1)}, ice cells ${ice0} -> ${r4.ice}`);
  ok('no page errors in any weather, frame rate holds', errors.length === 0 && Math.min(...fpsLog) >= 20, `fps samples ${fpsLog.join(', ')}${errors.length ? ', errors: ' + errors.slice(0, 2).join(' | ') : ''}`);
  await ctx.close();

  // an aurora over the tundra at night
  {
    const { page, ctx, errors } = await open({ width: 1440, height: 900 }, '?seed=20261125&biome=tundra');
    await page.evaluate(() => { const s = window.__terrarium.sky; s.running = false; s.time = 0.0; H.look(64, 38, 64, 125, 2.4, 0.1); });
    await page.waitForTimeout(9000);
    await page.screenshot({ path: 'tests/out/v3-weather-aurora.png' });
    const a = await page.evaluate(() => window.__terrarium.weather.auroraMat.uniforms.uStrength.value);
    ok('an aurora lights up the tundra night', a > 0.5 && errors.length === 0, `aurora strength ${a.toFixed(2)}`);
    await ctx.close();
  }
  // a sandstorm in the desert
  {
    const { page, ctx, errors } = await open({ width: 1440, height: 900 }, '?seed=20261125&biome=desert');
    await page.evaluate(() => { window.__terrarium.climate({ weather: 5 }); const s = window.__terrarium.sky; s.running = false; s.time = 0.45; });
    await page.waitForTimeout(9000);
    await page.screenshot({ path: 'tests/out/v3-weather-sandstorm.png' });
    const d = await page.evaluate(() => ({ c: window.__terrarium.climateState, dust: window.__terrarium.weather.dustA }));
    ok('a sandstorm sweeps over the desert', d.c.weather === 5 && d.dust > 0.5 && errors.length === 0, `intensity ${d.c.intensity.toFixed(2)}, dust ${d.dust.toFixed(2)}`);
    await ctx.close();
  }
}

// ── life: birds, butterflies, fireflies and bats; seeds that sprout and grow ──
if (want('life')) {
  const { page, ctx, errors } = await open();
  const wait = (ms) => page.waitForTimeout(ms);
  await page.evaluate(() => { const T = window.__terrarium; T.climate({ weather: 0, season: 1 }); T.sky.running = false; T.sky.time = 0.4; T.frameIsland(); });
  await wait(7000);
  const day = await page.evaluate(() => window.__terrarium.creatures);
  // a low view so the birds show against the sky
  await page.evaluate(() => H.look(64, 50, 64, 95, 0.4, 0.06));
  await wait(1500);
  await page.screenshot({ path: 'tests/out/v3-life-birds.png' });
  ok('birds circle the island by day, butterflies visit the flowers', day.birds >= 10 && day.butterflies > 0 && day.bats === 0 && day.fireflies === 0, JSON.stringify(day));

  // butterflies up close, on a flower
  // (wait until the first butterfly settles on a flower, then look at that flower)
  const fl = await page.evaluate(async () => {
    const fs = window.__terrarium.creatureSim.flies;
    for (let k = 0; k < 40 && fs.length && fs[0].rest < 1.2; k++) await new Promise((r) => setTimeout(r, 250));
    return fs.length ? [fs[0].tx, fs[0].ty, fs[0].tz] : null;
  });
  if (fl) {
    await page.evaluate(([x, y, z]) => H.look(x, y + 0.5, z, 6, 0.9, 0.45), fl);
    await wait(700);
    await page.screenshot({ path: 'tests/out/v3-life-butterflies.png' });
  }

  // sow seeds on the meadow and watch them sprout and grow (at 4x speed)
  const [sx, sy, sz] = await page.evaluate(() => H.flat(3));
  const maxId = await page.evaluate(() => { const t = window.__terrarium.trees; let m = 0; for (let o = 0; o < t.length; o += 11) m = Math.max(m, t[o]); return m; });
  const seeds0 = await page.evaluate(() => H.count(24));
  for (const [dx, dz] of [[0, 0], [4, 0], [0, 4], [4, 4], [-3, 2]]) await page.evaluate(([x, y, z]) => H.apply('add', 24, x, y + 1, z, 1.2), [sx + dx, sy, sz + dz]);
  await wait(600);
  const seeds1 = await page.evaluate(() => H.count(24));
  await page.evaluate(() => window.__terrarium.send({ t: 'speed', v: 4 }));
  await page.evaluate(([x, y, z]) => H.look(x + 2, y + 1, z + 2, 20, 0.8, 0.45), [sx, sy, sz]);
  const fresh = () => page.evaluate(([x, z, m]) => {
    const t = window.__terrarium.trees, out = [];
    for (let o = 0; o < t.length; o += 11) if (t[o] > m && Math.hypot(t[o + 4] - x, t[o + 6] - z) < 9) out.push(t[o + 10]);
    return out;
  }, [sx + 1, sz + 1, maxId]);
  let young = [];
  for (let k = 0; k < 45 && young.length < 2; k++) { await wait(1000); young = await fresh(); }
  await wait(1200);
  await page.screenshot({ path: 'tests/out/v3-life-saplings.png' });
  await wait(16000);
  await page.screenshot({ path: 'tests/out/v3-life-grown.png' });
  const later = await fresh();
  await page.evaluate(() => window.__terrarium.send({ t: 'speed', v: 1 }));
  ok('sown seeds sprout into saplings that grow up', seeds1 > seeds0 && young.length >= 2 && later.filter((g) => g > 0.6).length >= 2,
    'seed cells ' + seeds0 + ' -> ' + seeds1 + ', ' + young.length + ' sprouted, sizes later ' + later.map((g) => g.toFixed(2)).join(' '));

  // a warm summer night: fireflies over the grass, bats around the tallest trees
  await page.evaluate(() => { window.__terrarium.sky.time = 0.02; });
  await wait(9000);
  const night = await page.evaluate(() => window.__terrarium.creatures);
  const trees = await page.evaluate(() => window.__terrarium.trees);
  let tree = null;
  for (let k = 0; k < trees.length; k += 11) if ((trees[k + 7] === 0 || trees[k + 7] === 2) && trees[k + 1] === 0 && trees[k + 10] >= 1) { tree = [trees[k + 4], trees[k + 5], trees[k + 6]]; break; }
  if (tree) await page.evaluate(([x, y, z]) => H.look(x, y + 2, z, 24, 2.0, 0.25), tree);
  await wait(2500);
  await page.screenshot({ path: 'tests/out/v3-life-night.png' });
  ok('on a warm summer night fireflies glow and bats come out', night.fireflies > 0 && night.bats > 0 && night.birds === 0, JSON.stringify(night));
  ok('no page errors with the animals about', errors.length === 0, errors.slice(0, 3).join(' | ') || 'none');
  await ctx.close();
}

// ── animals: every island has its own; they sleep at night ──
if (want('animals')) {
  const islands = [['meadow', 0, 'sheep'], ['tundra', 3, 'penguins'], ['desert', 2, 'lizards'], ['tropical', 4, 'crabs']];
  const found = [];
  let errs = [];
  for (const [b, kind, name] of islands) {
    const { page, ctx, errors } = await open(undefined, '?seed=20261125&biome=' + b);
    await page.evaluate(() => { const T = window.__terrarium; T.sky.running = false; T.sky.time = 0.42; });
    await page.waitForTimeout(2500);
    const counts = await page.evaluate(() => window.__terrarium.animals);
    found.push(name + ' ' + counts[kind]);
    const at = await page.evaluate((k) => { const p = window.__terrarium.animalView.positions; for (let o = 0; o < p.length; o += 4) if (p[o] === k) return [p[o + 1], p[o + 2], p[o + 3]]; return null; }, kind);
    if (at) {
      await page.evaluate(([x, y, z]) => H.look(x, y + 0.4, z, 22, 0.7, 0.75), at);
      await page.waitForTimeout(1500);
      await page.screenshot({ path: 'tests/out/v3-animals-' + b + '.png' });
    }
    if (b === 'meadow') {
      // wait for night: the flock lies down to sleep
      await page.evaluate(() => { window.__terrarium.sky.time = 0.02; });
      let asleep = 0;
      for (let k = 0; k < 30 && asleep < 4; k++) {
        await page.waitForTimeout(500);
        asleep = await page.evaluate(() => [...window.__terrarium.animalView.views.values()].filter((v) => v.kind === 0 && v.act === 3).length);
      }
      ok('the sheep lie down to sleep at night', asleep >= 4, asleep + ' of ' + counts[0] + ' asleep');
    }
    errs = errs.concat(errors);
    found[found.length - 1] += counts[kind] > 0 ? '' : ' (none!)';
    await ctx.close();
  }
  ok('every island has its own animals', !found.some((f) => f.includes('none')), found.join(', '));
  ok('no page errors with the animals about', errs.length === 0, errs.slice(0, 3).join(' | ') || 'none');
}

// ── god powers: each one in the real game ──
if (want('powers')) {
  const { page, ctx, errors } = await open(undefined, '?seed=20261125&biome=meadow');
  const wait = (ms) => page.waitForTimeout(ms);
  const use = (tool, at, r = 2.5) => page.evaluate(([tool, [x, y, z], r]) => window.__terrarium.apply({ tool, mat: 0, x, y, z, nx: 0, ny: 1, nz: 0, r }), [tool, at, r]);
  const kinds = () => page.evaluate(() => window.__terrarium.powers.map((p) => p.kind));
  await page.evaluate(() => { const T = window.__terrarium; T.sky.running = false; T.sky.time = 0.36; });
  const fpsLog = [];
  const sample = async () => fpsLog.push(Math.round(await page.evaluate(() => window.__fps)));

  // the powers bar: a power's key picks it and opens the bar
  await page.mouse.move(720, 450);
  await page.keyboard.press('y');
  await wait(300);
  const bar = await page.evaluate(() => ({
    tool: window.__terrarium.state.tool,
    open: !document.getElementById('powerbar').classList.contains('hidden'),
    buttons: document.querySelectorAll('#powerbar button').length,
    lit: document.querySelector('#toolbar .powers-btn').classList.contains('active'),
  }));
  await page.screenshot({ path: 'tests/out/v3-powers-bar.png' });
  ok('a power key picks the power and opens the god powers bar', bar.tool === 'tornado' && bar.open && bar.buttons === 8 && bar.lit, JSON.stringify(bar));

  // sculpt a hill, then grow a meadow of flowers on it
  const spot = await page.evaluate(() => H.flat(0));
  const decor0 = await page.evaluate(() => window.__terrarium.decorAlive[0]);
  await page.evaluate(([x, y, z]) => { for (let k = 0; k < 45; k++) setTimeout(() => window.__terrarium.apply({ tool: 'sculpt', mat: 0, x, y, z, nx: 0, ny: 1, nz: 0, r: 3.5 }), k * 33); }, spot);
  await wait(2200);
  const hill = await page.evaluate(([x, , z]) => H.top(x, z), spot);
  await page.evaluate(([x, y, z]) => { for (let k = 0; k < 40; k++) setTimeout(() => window.__terrarium.apply({ tool: 'grow', mat: 0, x, y, z, nx: 0, ny: 1, nz: 0, r: 4.5 }), k * 80); }, [spot[0], hill, spot[2]]);
  await wait(4000);
  await page.evaluate(([x, y, z]) => H.look(x, y, z, 24, 0.8, 0.45), [spot[0], hill, spot[2]]);
  await wait(1500);
  const decor1 = await page.evaluate(() => window.__terrarium.decorAlive[0]);
  await page.screenshot({ path: 'tests/out/v3-powers-sculpt-grow.png' });
  ok('Sculpt raises a hill and Grow covers it in flowers', hill - spot[1] >= 2 && decor1 > decor0 + 3, `the ground rose ${hill - spot[1]} blocks, ${decor1 - decor0} more flowers and tufts`);

  // drop in an animal
  const animals = () => page.evaluate(() => window.__terrarium.animals.reduce((a, b) => a + b, 0));
  const a0 = await animals();
  await use('spawn', await page.evaluate(() => H.flat(3)), 1);
  await wait(1500);
  const a1 = await animals();
  ok('Spawn drops in an animal', a1 === a0 + 1, `${a0} -> ${a1} animals`);

  // lightning where you click
  const bolt = await page.evaluate(() => H.flat(5));
  await page.evaluate(([x, y, z]) => H.look(x, y + 6, z, 45, 0.6, 0.3), bolt);
  await wait(600);
  const th0 = await page.evaluate(() => window.__terrarium.eventCounts.thunder ?? 0);
  await use('lightning', bolt, 1);
  await wait(90);
  await page.screenshot({ path: 'tests/out/v3-powers-lightning.png' });
  await wait(600);
  const th1 = await page.evaluate(() => window.__terrarium.eventCounts.thunder ?? 0);
  ok('Lightning strikes where you click', th1 === th0 + 1, `${th1 - th0} thunderclap`);

  // a meteor: in flight, then the impact
  const target = await page.evaluate(() => H.flat(8));
  await page.evaluate(([x, y, z]) => H.look(x, y + 12, z, 95, 0.5, 0.45), target);
  await wait(500);
  const boom0 = await page.evaluate(() => window.__terrarium.eventCounts.boom ?? 0);
  await use('meteor', target, 3);
  await wait(1400);
  const flying = (await kinds()).filter((k) => k === 0).length;
  await page.screenshot({ path: 'tests/out/v3-powers-meteor-flight.png' });
  await wait(1250);
  await page.screenshot({ path: 'tests/out/v3-powers-meteor-impact.png' });
  await wait(1800);
  const crater = await page.evaluate(([x, , z]) => H.top(x, z), target);
  const boom1 = await page.evaluate(() => window.__terrarium.eventCounts.boom ?? 0);
  await page.screenshot({ path: 'tests/out/v3-powers-meteor-crater.png' });
  ok('a meteor streaks down and blasts a crater', flying === 1 && boom1 > boom0 && crater < target[1], `${flying} in the air, ${boom1 - boom0} boom(s), the ground ${target[1]} -> ${crater}`);

  // a tornado
  const tw = await page.evaluate(() => H.flat(1));
  await use('tornado', tw, 3);
  await page.evaluate(([x, y, z]) => H.look(x, y + 9, z, 62, 0.4, 0.22), tw);
  for (let k = 0; k < 4; k++) { await wait(900); await sample(); }
  await page.screenshot({ path: 'tests/out/v3-powers-tornado.png' });
  const twist = await page.evaluate(() => { const T = window.__terrarium; return { n: T.powers.filter((p) => p.kind === 1).length, roar: T.powerView.roar }; });
  ok('a tornado touches down and roars', twist.n === 1 && twist.roar > 0.2, `${twist.n} twister, roar ${twist.roar.toFixed(2)}`);

  // an earthquake shakes the camera
  const q0 = await page.evaluate(() => window.__terrarium.eventCounts.quake ?? 0);
  await use('quake', await page.evaluate(() => H.flat(6)), 3);
  await wait(1400);
  const shake = await page.evaluate(() => window.__terrarium.powerView.shake);
  await page.screenshot({ path: 'tests/out/v3-powers-quake.png' });
  const q1 = await page.evaluate(() => window.__terrarium.eventCounts.quake ?? 0);
  ok('an earthquake rumbles and shakes the camera', q1 > q0 && shake > 0.3, `shake ${shake.toFixed(2)}`);

  // a volcano: it rises, then erupts (by day, then at dusk)
  const vo = await page.evaluate(() => H.flat(14));
  await use('volcano', vo, 3);
  await page.evaluate(([x, y, z]) => H.look(x, y + 8, z, 85, 2.2, 0.3), vo);
  await wait(3000);
  await page.screenshot({ path: 'tests/out/v3-powers-volcano-rising.png' });
  await wait(6000);
  await sample();
  const cone = await page.evaluate(([x, , z]) => { let hi = 0; for (let dz = -4; dz <= 4; dz++) for (let dx = -4; dx <= 4; dx++) hi = Math.max(hi, H.top(x + dx, z + dz)); return hi; }, vo);
  await page.screenshot({ path: 'tests/out/v3-powers-volcano.png' });
  await page.evaluate(() => { window.__terrarium.sky.time = 0.79; });
  await wait(2500);
  await sample();
  await page.screenshot({ path: 'tests/out/v3-powers-volcano-dusk.png' });
  const lava = await page.evaluate(() => H.count(8));
  ok('a volcano rises out of the ground and erupts lava', cone - vo[1] >= 8 && lava > 10, `the cone stands ${cone - vo[1]} blocks high, ${lava} lava cells`);
  ok('no page errors with the powers, and the frame rate holds', errors.length === 0 && Math.min(...fpsLog) >= 25,
    `fps ${fpsLog.join(', ')}${errors.length ? ', errors: ' + errors.slice(0, 3).join(' | ') : ''}`);
  await ctx.close();
}

// ── extras: the journal, photo mode, walk mode, the music and the rainbow ──
if (want('extras')) {
  const { page, ctx, errors } = await open();
  const wait = (ms) => page.waitForTimeout(ms);
  await page.evaluate(() => window.__terrarium.journal.reset());

  // the journal: J opens it, thirty things to find, all still hidden
  await page.keyboard.press('j');
  await wait(300);
  const j0 = await page.evaluate(() => ({
    open: window.__terrarium.journal.isOpen, cards: document.querySelectorAll('.journal .card').length,
    locked: document.querySelectorAll('.journal .card.locked').length,
  }));
  await page.keyboard.press('Escape');
  // light a little pile of fireworks: when a rocket bursts, the journal notes it with a toast
  const [fx, fy, fz] = await page.evaluate(() => H.flat(2));
  await page.evaluate(([x, y, z]) => { for (let k = 0; k < 3; k++) H.apply('add', 30, x, y + 1 + k, z, 1.6); }, [fx, fy, fz]);
  await wait(900);
  await page.evaluate(([x, y, z]) => H.look(x, y + 12, z, 70, 0.9, 0.3), [fx, fy, fz]);
  await page.evaluate(([x, y, z]) => H.heat(x, y + 2, z, 2, 4), [fx, fy, fz]);
  let toast = '';
  try {
    await page.waitForFunction(() => window.__terrarium.journal.has('fireworks'), null, { timeout: 20000 });
    await wait(250);
    toast = await page.evaluate(() => [...document.querySelectorAll('.toast.disc')].map((t) => t.textContent).join(' | '));
  } catch { /* reported below */ }
  await page.screenshot({ path: 'tests/out/v3-extras-discovery.png' });
  const badge = await page.evaluate(() => document.querySelector('#btn-journal').classList.contains('badge'));
  await page.keyboard.press('j');
  await wait(400);
  const j1 = await page.evaluate(() => ({ unlocked: [...document.querySelectorAll('.journal .card:not(.locked)')].map((c) => c.dataset.id), badge: document.querySelector('#btn-journal').classList.contains('badge') }));
  await page.screenshot({ path: 'tests/out/v3-extras-journal.png' });
  await page.keyboard.press('j');
  ok('the journal opens with J, lists 30 things to find, and fills one in with a toast when fireworks burst',
    j0.open && j0.cards === 30 && j0.locked === 30 && j1.unlocked.includes('fireworks') && /Fireworks/.test(toast) && badge && !j1.badge,
    `${j0.cards} cards (${j0.locked} hidden); found: ${j1.unlocked.join(', ')}; toast "${toast}"; badge ${badge} -> ${j1.badge}`);

  // photo mode: Shift+K hides the game UI and holds the sun; the panel sets the time, a filter and a frame
  await page.evaluate(() => window.__terrarium.frameIsland());
  await wait(800);
  await page.keyboard.press('Shift+K');
  await wait(300);
  const p0 = await page.evaluate(() => ({
    active: window.__terrarium.photo.active, panel: !document.getElementById('photo').classList.contains('hidden'),
    sun: window.__terrarium.sky.running, blocked: window.__terrarium.input.blocked, hud: document.getElementById('hud').classList.contains('photo-mode'),
  }));
  await page.evaluate(() => { const t = document.querySelector('#ph-time'); t.value = '0.29'; t.dispatchEvent(new Event('input')); });
  await page.click('.chip[data-f="1"]');
  await page.click('#ph-bars');
  await wait(2000);
  const time = await page.evaluate(() => window.__terrarium.sky.time);
  await page.screenshot({ path: 'tests/out/v3-extras-photo-warm.png' });
  await page.click('.chip[data-f="4"]');
  await page.keyboard.press('Tab'); // tuck the panel away for a clean look
  await wait(500);
  const tucked = await page.evaluate(() => document.getElementById('photo').classList.contains('tucked'));
  await page.screenshot({ path: 'tests/out/v3-extras-photo-mono.png' });
  await page.keyboard.press('Tab');
  const look = await page.evaluate(() => ({ ...window.__terrarium.post.look, grade: window.__terrarium.post.grade.enabled }));
  await page.click('#ph-shot');
  await wait(300);
  const shot = await page.evaluate(() => ({ found: window.__terrarium.journal.has('photographer'), label: document.querySelector('#ph-shot').textContent }));
  await page.keyboard.press('Escape');
  await wait(400);
  const p1 = await page.evaluate(() => ({
    active: window.__terrarium.photo.active, sun: window.__terrarium.sky.running, grade: window.__terrarium.post.grade.enabled,
    hud: document.getElementById('hud').classList.contains('photo-mode'), blocked: window.__terrarium.input.blocked,
  }));
  ok('photo mode hides the game UI, holds the sun, scrubs the time, grades the picture and takes a photo',
    p0.active && p0.panel && p0.hud && !p0.sun && p0.blocked && Math.abs(time - 0.29) < 0.01 && tucked && look.filter === 4 && look.letterbox && look.grade &&
    shot.found && /Saved/.test(shot.label) && !p1.active && p1.sun && !p1.grade && !p1.hud && !p1.blocked,
    `time ${time.toFixed(3)}, look ${JSON.stringify(look)}, photo "${shot.label}" (journal ${shot.found}), after Esc: ${JSON.stringify(p1)}`);

  // walk mode: W sets you down on the island in first person
  await page.keyboard.press('b');
  await page.keyboard.press('1');
  await page.keyboard.press('w');
  await wait(500);
  const w0 = await page.evaluate(() => {
    const T = window.__terrarium, W = T.walker;
    return { active: W.active, fov: T.rig.camera.fov, x: W.pos.x, z: W.pos.z, cross: !document.getElementById('crosshair').classList.contains('hidden') };
  });
  // hold W to walk; A, S, D and Space move you too and leave the tools and the pause alone
  await page.keyboard.down('w');
  await wait(1600);
  await page.keyboard.up('w');
  for (const k of ['a', 's', 'd']) { await page.keyboard.down(k); await wait(150); await page.keyboard.up(k); }
  await wait(400);
  const y0 = await page.evaluate(() => window.__terrarium.walker.pos.y);
  await page.keyboard.down('Space');
  const peak = await page.evaluate(() => new Promise((res) => {
    const W = window.__terrarium.walker, t0 = performance.now();
    let m = W.pos.y;
    const f = () => { m = Math.max(m, W.pos.y); if (performance.now() - t0 < 600) requestAnimationFrame(f); else res(m); };
    f();
  }));
  await page.keyboard.up('Space');
  await wait(700);
  const w1 = await page.evaluate(() => {
    const T = window.__terrarium, W = T.walker;
    return { walked: W.walked, eye: T.rig.camera.position.y - W.pos.y, tool: T.state.tool, mat: T.state.mat, paused: !!document.querySelector('#paused-pill.show') };
  });
  await page.screenshot({ path: 'tests/out/v3-extras-walk.png' });
  // the tools work at the crosshair: look down at your feet and hold the mouse to add sand. It piles
  // up around you, but not in the space you stand in, so you don't climb a tower of your own sand
  await page.mouse.move(720, 450); // (the mouse is caught: moving it turns your head, so do that first)
  await wait(150);
  await page.evaluate(() => { window.__terrarium.walker.pitch = -0.75; });
  await wait(300);
  const s0 = await page.evaluate(() => ({ sand: H.count(4), y: window.__terrarium.walker.pos.y, hit: window.__terrarium.input.hit?.dist ?? -1 }));
  await page.mouse.down();
  await wait(600);
  await page.mouse.up();
  await wait(900);
  const s1 = await page.evaluate(() => ({ sand: H.count(4), y: window.__terrarium.walker.pos.y }));
  const placed = s1.sand - s0.sand, rose = s1.y - s0.y;
  await page.screenshot({ path: 'tests/out/v3-extras-walk-sand.png' });
  // the mouse wheel picks the next tool
  await page.mouse.wheel(0, 120);
  await wait(200);
  const wheel = await page.evaluate(() => ({ tool: window.__terrarium.state.tool, label: document.querySelector('#crosshair span').textContent }));
  // trees are solid: walk straight at a grown oak, pine or round tree and you stop at its trunk
  const tree = await page.evaluate(() => {
    const T = window.__terrarium, W = T.walker, t = T.trees;
    for (let o = 0; o + 11 <= t.length; o += 11) {
      if (t[o + 1] !== 0 || t[o + 10] < 0.9 || t[o + 7] > 2) continue;
      const [x, y, z] = [t[o + 4], t[o + 5], t[o + 6]];
      if (Math.abs(H.top(Math.floor(x - 3), Math.floor(z)) - y) > 1.5) continue; // level ground on the way in
      W.pos.set(x - 3, y + 0.3, z);
      W.vel.set(0, 0, 0);
      W.yaw = -Math.PI / 2; // facing +x, at the tree
      W.pitch = 0;
      return [x, y, z];
    }
    return null;
  });
  if (tree) { await page.keyboard.down('w'); await wait(1300); await page.keyboard.up('w'); }
  const gap = tree ? await page.evaluate(([x, , z]) => { const p = window.__terrarium.walker.pos; return { d: Math.hypot(p.x - x, p.z - z), before: p.x < x }; }, tree) : null;
  await page.screenshot({ path: 'tests/out/v3-extras-walk-tree.png' });
  ok('walk mode: tree trunks are solid, you stop in front of one', !!gap && gap.before && gap.d > 0.4 && gap.d < 1.3,
    gap ? `stopped ${gap.d.toFixed(2)} blocks from the trunk's middle, ${gap.before ? 'in front of it' : 'past it'}` : 'no tree on level ground found');
  ok('walk mode: you walk the island in first person and jump, the game keys stay quiet, and the tools work at the crosshair',
    w0.active && w0.fov === 70 && w0.cross && w1.walked > 4 && w1.eye > 1.3 && w1.eye < 1.9 && peak - y0 > 0.9 && w1.tool === 'add' && w1.mat === 4 && !w1.paused &&
    s0.hit > 0 && placed >= 20 && rose < 2.5 && wheel.tool === 'erase' && wheel.label === 'Erase',
    `walked ${w1.walked.toFixed(1)} blocks, eye ${w1.eye.toFixed(2)} m up, jumped ${(peak - y0).toFixed(2)} m, tool ${w1.tool}; ` +
    `aimed ${s0.hit.toFixed(1)} m ahead: ${placed} sand cells added, you rose ${rose.toFixed(2)} m; wheel -> ${wheel.tool} ("${wheel.label}")`);
  // Esc: back to the orbit camera, just behind where you stood
  await page.keyboard.press('Escape');
  await wait(400);
  const w2 = await page.evaluate(() => {
    const T = window.__terrarium, W = T.walker;
    return { active: W.active, fov: T.rig.camera.fov, controls: T.rig.controls.enabled, dist: T.rig.camera.position.distanceTo(W.pos), cross: !document.getElementById('crosshair').classList.contains('hidden') };
  });
  // a swim: drop into the lake on foot, and dive under
  await page.evaluate(() => window.__terrarium.setWalk(true));
  await page.evaluate(() => { const T = window.__terrarium, W = T.walker, [lx, ly, lz] = T.info.lake; W.pos.set(lx + 0.5, ly - 1.4, lz + 0.5); W.vel.set(0, 0, 0); W.pitch = 0.1; });
  let swam = true;
  try { await page.waitForFunction(() => window.__terrarium.journal.has('swimmer'), null, { timeout: 6000 }); } catch { swam = false; }
  await page.evaluate(() => { const T = window.__terrarium, W = T.walker, [, ly] = T.info.lake; W.pos.y = ly - 3.2; W.vel.y = 0; });
  await wait(250);
  const under = await page.evaluate(() => ({ underwater: window.__terrarium.walker.underwater, tint: window.__terrarium.post.underwater }));
  await page.screenshot({ path: 'tests/out/v3-extras-underwater.png' });
  await page.evaluate(() => window.__terrarium.setWalk(false));
  ok('Esc leaves walk mode for the orbit camera behind you; a dip in the lake counts as a swim, and under water the view turns murky',
    !w2.active && w2.fov === 38 && w2.controls && w2.dist < 60 && !w2.cross && swam && under.underwater && under.tint > 0.5,
    `after Esc: ${JSON.stringify(w2)}; swimmer ${swam}, under water ${under.underwater} (tint ${under.tint.toFixed(2)})`);

  // the music: notes in the season's key, birdsong by day; the Settings switch turns it off
  const m0 = await page.evaluate(() => window.__terrarium.music);
  await page.click('#btn-settings');
  await page.click('#music');
  await page.keyboard.press('Escape');
  await wait(400);
  const n1 = await page.evaluate(() => window.__terrarium.music.notes);
  await wait(3000);
  const m1 = await page.evaluate(() => ({ ...window.__terrarium.music, saved: localStorage.getItem('terrarium-music') }));
  ok('the music plays and the birds sing by day; the Music switch in Settings turns the music off',
    m0.running && m0.on && m0.notes >= 8 && m0.calls >= 1 && !m1.on && m1.notes === n1 && m1.saved === '0',
    `${m0.notes} notes and ${m0.calls} bird or insect calls so far; switched off: ${m1.notes - n1} new notes in 3 s, saved "${m1.saved}"`);

  // a rainbow: rain, then sun, with the sun fairly low in the morning sky
  await page.evaluate(() => { const s = window.__terrarium.sky; s.running = false; s.time = 0.31; window.__terrarium.climate({ weather: 2 }); });
  await wait(4000);
  await page.evaluate(() => window.__terrarium.climate({ weather: 0 }));
  await page.evaluate(() => {
    // look away from the sun, a little above the horizon, toward the top of the bow
    const T = window.__terrarium, s = T.sky.sunDir, h = Math.hypot(s.x, s.z);
    const top = (42 * Math.PI) / 180 - Math.atan2(s.y, h);
    const ax = -s.x / h, az = -s.z / h, el = top * 0.6;
    const c = [64 - ax * 20, 66, 64 - az * 20];
    T.look(c[0], c[1], c[2], c[0] + ax * Math.cos(el) * 30, c[1] + Math.sin(el) * 30, c[2] + az * Math.cos(el) * 30);
  });
  let bowed = true;
  try { await page.waitForFunction(() => window.__terrarium.bow > 0.6, null, { timeout: 20000 }); } catch { bowed = false; }
  await wait(600);
  const rb = await page.evaluate(() => ({ bow: window.__terrarium.bow, found: window.__terrarium.journal.has('rainbow') }));
  await page.screenshot({ path: 'tests/out/v3-extras-rainbow.png' });
  await page.evaluate(() => { const s = window.__terrarium.sky; s.running = true; s.time = 0.34; });
  ok('after the rain, a low morning sun paints a rainbow opposite it, and the journal notes it', bowed && rb.found,
    `rainbow strength ${rb.bow.toFixed(2)}, in the journal ${rb.found}`);
  const fps = await page.evaluate(() => window.__fps);
  ok('no page errors with the extras', errors.length === 0, `fps ${fps.toFixed(0)}${errors.length ? ', errors: ' + errors.slice(0, 3).join(' | ') : ''}`);
  await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} check(s) failed` : `\nAll ${results.length} v3 checks passed`);
process.exit(failed ? 1 : 0);
