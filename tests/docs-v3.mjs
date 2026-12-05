// README screenshots for v3 that the test suites don't already take: a clean title shot of the
// meadow island and a rainbow over it after rain. Saved into tests/out/ (docs/ gets copies).
// Usage: node tests/docs-v3.mjs [url]   (needs `npm run dev -- --port 5179` and Google Chrome)
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://localhost:5179/';
mkdirSync('tests/out', { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
await page.goto(url);
await page.waitForFunction(() => window.__terrarium?.ready, null, { timeout: 60000 });
await page.click('#enter');
await page.waitForTimeout(1500);

// the title shot: a spring morning, no UI and no brush preview
await page.evaluate(() => {
  const T = window.__terrarium;
  T.input.blocked = true;
  T.climate({ weather: 0, season: 0 });
  T.sky.running = false;
  T.sky.time = 0.36;
  document.getElementById('hud').classList.add('faded');
  const i = T.info, a = Math.atan2(i.lake[2] - 64, i.lake[0] - 64) + 0.45;
  T.look(64 + Math.cos(a) * 118, 88, 64 + Math.sin(a) * 118, 64, 33, 64);
});
await page.waitForTimeout(6000);
await page.screenshot({ path: 'tests/out/docs-hero.png' });

// walk mode: on the far shore of the lake, looking across it at the mountain
await page.evaluate(() => {
  const T = window.__terrarium;
  document.getElementById('hud').classList.remove('faded');
  T.sky.time = 0.4;
  T.setWalk(true);
  T.input.blocked = true; // no brush preview in the picture
  const [lx, ly, lz] = T.info.lake, [mx, , mz] = T.info.mountain;
  let dx = lx - mx, dz = lz - mz;
  const l = Math.hypot(dx, dz);
  dx /= l; dz /= l;
  const m = T.chunks.mats;
  const wet = (x, z) => { for (let y = ly - 1; y <= ly + 2; y++) if (m[Math.floor(x) + Math.floor(z) * 128 + y * 16384] === 6) return true; return false; };
  const top = (x, z) => { for (let y = 63; y >= 0; y--) { const v = m[Math.floor(x) + Math.floor(z) * 128 + y * 16384]; if (v && v !== 6) return y; } return 30; };
  // walk out from the lake's middle, side-on to the mountain (the waterfall's stream runs the
  // other way), until the ground is dry, then a few steps more
  const px = -dz, pz = dx;
  let k = 4;
  while (k < 30 && wet(lx + px * k, lz + pz * k)) k++;
  const x = lx + px * (k + 3), z = lz + pz * (k + 3);
  // look across the lake toward the mountain
  const tx = lx * 0.6 + mx * 0.4 - x, tz = lz * 0.6 + mz * 0.4 - z;
  const W = T.walker;
  W.pos.set(x, top(x, z) + 1.2, z);
  W.vel.set(0, 0, 0);
  W.yaw = Math.atan2(-tx, -tz);
  W.pitch = 0.02;
});
await page.waitForTimeout(2500);
await page.screenshot({ path: 'tests/out/docs-walk.png' });
await page.evaluate(() => { window.__terrarium.setWalk(false); document.getElementById('hud').classList.add('faded'); });
await page.waitForTimeout(500);

// a rainbow: rain, then sun, with the sun about 30 degrees up so the bow stands over the island
await page.evaluate(() => {
  const T = window.__terrarium;
  T.sky.running = false;
  // find the morning time when the sun is ~30 degrees up
  let best = 0.3, err = 9;
  for (let t = 0.26; t < 0.45; t += 0.002) {
    const th = (t - 0.25) * Math.PI * 2;
    const d = [Math.cos(th) * 0.85, Math.sin(th), 0.42], l = Math.hypot(...d);
    const e = Math.abs(Math.asin(d[1] / l) - (30 * Math.PI) / 180);
    if (e < err) { err = e; best = t; }
  }
  T.sky.time = best;
  T.climate({ weather: 2 });
});
await page.waitForTimeout(5000);
await page.evaluate(() => window.__terrarium.climate({ weather: 0 }));
await page.evaluate(() => {
  // stand on the sun's side of the island and look away from the sun, a little up
  const T = window.__terrarium, s = T.sky.sunDir, h = Math.hypot(s.x, s.z);
  const ax = -s.x / h, az = -s.z / h;
  const c = [64 - ax * 112, 52, 64 - az * 112];
  T.look(c[0], c[1], c[2], 64 + ax * 10, 44, 64 + az * 10);
});
try { await page.waitForFunction(() => window.__terrarium.bow > 0.9, null, { timeout: 30000 }); } catch { /* shoot anyway */ }
await page.waitForTimeout(1500);
const info = await page.evaluate(() => ({ bow: window.__terrarium.bow, time: window.__terrarium.sky.time, sunY: window.__terrarium.sky.sunDir.y }));
await page.screenshot({ path: 'tests/out/docs-rainbow.png' });
console.log('rainbow', JSON.stringify(info));
await browser.close();
