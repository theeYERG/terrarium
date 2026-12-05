// Headless simulation tests (v2): run with `npm run test:sim` (plain Node, no browser).
// Each test builds a small scene, runs ticks, and checks the physics/chemistry.

import { A_FISH, A_LIZARD, A_PENGUIN, A_SHEEP } from '../src/sim/animals.ts';
import { DESERT } from '../src/sim/biomes.ts';
import { F_SEASON, WX_CLEAR, WX_RAIN, WX_SNOW, WX_STORM } from '../src/sim/climate.ts';
import { CHUNKS, idx, LAYER, VOLUME } from '../src/sim/constants.ts';
import { generateIsland, TREE_OAK } from '../src/sim/generate.ts';
import { M, State, T_STATE } from '../src/sim/materials.ts';
import { meshChunk } from '../src/sim/mesher.ts';
import { initPhysics } from '../src/sim/physics.ts';
import type { ToolApply, ToolName } from '../src/sim/protocol.ts';
import { Simulator } from '../src/sim/simulate.ts';
import { decodeWorld, encodeWorld } from '../src/sim/snapshot.ts';
import { applyTool } from '../src/sim/tools.ts';
import { TREE_BURNING, TREE_BURNT, TREE_FALLEN, TREE_GONE, TREE_STANDING } from '../src/sim/trees.ts';
import { F_SOURCE, World } from '../src/sim/world.ts';

await initPhysics();
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
}
/** the journal's discoveries seen in the scenes below, checked together in section 25 */
const foundIn: Record<string, boolean> = {};

function fresh() {
  const w = new World();
  w.clear();
  return { w, sim: new Simulator(w) };
}
/** a thick stone slab with an optional top material */
function slab(w: World, y: number, top: number = M.STONE, x0 = 20, x1 = 108, z0 = 20, z1 = 108) {
  for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
    for (let yy = y - 3; yy < y; yy++) { const i = idx(x, yy, z); w.mat[i] = M.STONE; w.fill[i] = 255; }
    const i = idx(x, y, z); w.mat[i] = top; w.fill[i] = 255;
  }
  w.markAllDirty();
}
function walls(w: World, y0: number, y1: number, x0: number, x1: number, z0: number, z1: number) {
  for (let y = y0; y <= y1; y++) for (let k = x0; k <= x1; k++) for (const [x, z] of [[k, z0], [k, z1]]) { const i = idx(x, y, z); w.mat[i] = M.STONE; w.fill[i] = 255; }
  for (let y = y0; y <= y1; y++) for (let k = z0; k <= z1; k++) for (const [x, z] of [[x0, k], [x1, k]]) { const i = idx(x, y, z); w.mat[i] = M.STONE; w.fill[i] = 255; }
}
/** keep the physics colliders in sync like the worker does */
function syncColliders(w: World, sim: Simulator) {
  for (let c = 0; c < CHUNKS; c++) if (w.dirty[c] & 1) { w.dirty[c] = 0; sim.physics.setTerrain(c, meshChunk(w, c).collider); }
}
function run(w: World, sim: Simulator, n: number) {
  for (let i = 0; i < n; i++) { if (i % 5 === 0) syncColliders(w, sim); sim.step(); }
}
function liquidMass(w: World, m: number) {
  let s = 0;
  for (let i = 0; i < VOLUME; i++) if (w.mat[i] === m) s += w.mass[i];
  return s;
}
function count(w: World, m: number) {
  let n = 0;
  for (let i = 0; i < VOLUME; i++) if (w.mat[i] === m) n++;
  return n;
}

// 1. Water levels out smoothly in a basin and keeps its mass
{
  const { w, sim } = fresh();
  slab(w, 10);
  walls(w, 11, 16, 40, 60, 40, 60);
  for (let z = 41; z < 47; z++) for (let x = 41; x < 47; x++) for (let y = 11; y < 16; y++) w.place(idx(x, y, z), M.WATER);
  const m0 = liquidMass(w, M.WATER);
  run(w, sim, 500);
  let lo = 99, hi = 0;
  for (let z = 41; z < 60; z++) for (let x = 41; x < 60; x++) {
    let top = 0;
    for (let y = 11; y < 17; y++) { const i = idx(x, y, z); if (w.mat[i] === M.WATER) top = y + w.mass[i]; }
    lo = Math.min(lo, top); hi = Math.max(hi, top);
  }
  const m1 = liquidMass(w, M.WATER);
  check('water spreads out to a flat surface', hi - lo < 0.35, `surface heights ${lo.toFixed(2)} .. ${hi.toFixed(2)}`);
  check('water mass is conserved while it flows', Math.abs(m1 - m0) / m0 < 0.03, `${m0.toFixed(1)} -> ${m1.toFixed(1)}`);
}

// 2. Oil floats on water
{
  const { w, sim } = fresh();
  slab(w, 10);
  walls(w, 11, 22, 50, 56, 50, 56);
  for (let y = 11; y < 13; y++) for (let z = 51; z < 56; z++) for (let x = 51; x < 56; x++) w.place(idx(x, y, z), M.OIL);
  for (let y = 13; y < 16; y++) for (let z = 51; z < 56; z++) for (let x = 51; x < 56; x++) w.place(idx(x, y, z), M.WATER);
  run(w, sim, 400);
  let oy = 0, no = 0, wy = 0, nw = 0;
  for (let y = 11; y < 22; y++) for (let z = 51; z < 56; z++) for (let x = 51; x < 56; x++) {
    const m = w.mat[idx(x, y, z)];
    if (m === M.OIL) { oy += y; no++; }
    if (m === M.WATER) { wy += y; nw++; }
  }
  check('oil floats on top of water', no > 0 && nw > 0 && oy / no > wy / nw + 1, `oil avg y ${(oy / no).toFixed(1)}, water avg y ${(wy / nw).toFixed(1)}`);
}

// 3. Falling water becomes droplets and lands again
{
  const { w, sim } = fresh();
  slab(w, 10);
  for (let z = 60; z < 64; z++) for (let x = 60; x < 64; x++) w.place(idx(x, 30, z), M.WATER);
  const m0 = liquidMass(w, M.WATER);
  sim.step(); sim.step();
  const drops = sim.liquids.n;
  run(w, sim, 120);
  const m1 = liquidMass(w, M.WATER) + Array.from(sim.liquids.pm.subarray(0, sim.liquids.n)).reduce((a, b) => a + b, 0);
  check('unsupported water turns into droplets', drops > 20, `${drops} droplets`);
  check('droplets merge back into a puddle', sim.liquids.n === 0 && liquidMass(w, M.WATER) > m0 * 0.8, `water in cells ${liquidMass(w, M.WATER).toFixed(2)} of ${m0.toFixed(2)} (total ${m1.toFixed(2)})`);
}

// 4. Lava meets water: obsidian + steam
{
  const { w, sim } = fresh();
  slab(w, 10);
  walls(w, 11, 14, 55, 70, 55, 70);
  for (let z = 56; z < 70; z++) for (let x = 56; x < 70; x++) w.place(idx(x, 11, z), M.WATER);
  for (let z = 61; z < 65; z++) for (let x = 61; x < 65; x++) w.place(idx(x, 14, z), M.LAVA);
  let steam = 0;
  for (let t = 0; t < 120; t++) { if (t % 5 === 0) syncColliders(w, sim); sim.step(); steam = Math.max(steam, sim.gas.n); }
  check('lava quenched by water makes obsidian and steam', count(w, M.OBSIDIAN) > 0 && steam > 0, `obsidian ${count(w, M.OBSIDIAN)}, steam particles (max) ${steam}`);
  foundIn.obsidian = w.found.has('obsidian');
}

// 5. Powders fall as rigid grains and settle back into a pile
{
  const { w, sim } = fresh();
  slab(w, 10);
  syncColliders(w, sim);
  for (let k = 0; k < 40; k++) { sim.pourSolid(64.5 + (k % 3) * 0.2, 25 + k * 0.5, 64.5, M.SAND, 220); }
  let maxBodies = 0;
  for (let t = 0; t < 360; t++) { if (t % 5 === 0) syncColliders(w, sim); sim.step(); maxBodies = Math.max(maxBodies, sim.physics.bodies.length); }
  let fill = 0;
  for (let i = 0; i < VOLUME; i++) if (w.mat[i] === M.SAND) fill += w.fill[i];
  check('poured sand falls as physics grains', maxBodies >= 30, `${maxBodies} bodies in flight`);
  check('grains settle and merge back into the terrain', sim.physics.bodies.length === 0 && fill > 40 * 220 * 0.9, `bodies left ${sim.physics.bodies.length}, sand fill ${fill} of ${40 * 220}`);
}

// 6. Unsupported terrain breaks off as one tumbling rigid chunk and lands
{
  const { w, sim } = fresh();
  slab(w, 10);
  for (let y = 11; y < 20; y++) { const i = idx(64, y, 64); w.mat[i] = M.STONE; w.fill[i] = 255; }
  for (let z = 61; z <= 67; z++) for (let x = 61; x <= 67; x++) { const i = idx(x, 20, z); w.mat[i] = M.STONE; w.fill[i] = 255; }
  w.markAllDirty();
  const stoneAbove = () => { let n = 0; for (let y = 11; y < 40; y++) for (let z = 40; z < 90; z++) for (let x = 40; x < 90; x++) if (w.mat[idx(x, y, z)] === M.STONE) n++; return n; };
  const total0 = stoneAbove();
  syncColliders(w, sim);
  for (let k = 0; k < 4; k++) applyTool(sim, { tool: 'erase', mat: 0, x: 64, y: 13, z: 64, nx: 0, ny: 1, nz: 0, r: 0.6 });
  run(w, sim, 3);
  const chunks = sim.physics.bodies.filter((b) => b.kind === 2).length;
  run(w, sim, 200);
  let high = 0;
  for (let y = 20; y < 40; y++) for (let z = 40; z < 90; z++) for (let x = 40; x < 90; x++) if (w.mat[idx(x, y, z)] === M.STONE) high++;
  const total1 = stoneAbove();
  check('a loose table top falls as one rigid chunk', chunks === 1, `${chunks} chunk bodies`);
  check('the chunk lands and is written back into the grid', sim.physics.bodies.length === 0 && high === 0 && total1 >= total0 - 8, `bodies left ${sim.physics.bodies.length}, stone cells ${total0} -> ${total1}, still up high ${high}`);
}

// 7. Phase changes with heat
{
  const { w, sim } = fresh();
  slab(w, 10, M.METAL);
  w.place(idx(70, 11, 70), M.SAND);
  w.place(idx(40, 11, 40), M.ICE);
  w.markAllDirty();
  // heat just long enough to fuse (much longer and the glass itself melts)
  let glass = 0;
  for (let t = 0; t < 60 && glass === 0; t++) { applyTool(sim, { tool: 'heat', mat: 0, x: 70, y: 11, z: 70, nx: 0, ny: 1, nz: 0, r: 0.5 }); sim.step(); glass = count(w, M.GLASS); }
  run(w, sim, 400);
  check('very hot sand fuses into glass', glass > 0, `glass cells ${glass}`);
  foundIn.glass = w.found.has('glass');
  check('ice melts at room temperature', w.mat[idx(40, 11, 40)] !== M.ICE, `cell is now ${w.mat[idx(40, 11, 40)]}`);
}

// 8. Acid eats stone but not glass
{
  const { w, sim } = fresh();
  slab(w, 10, M.STONE, 40, 50, 40, 50);
  slab(w, 10, M.GLASS, 80, 90, 80, 90);
  const s0 = count(w, M.STONE), g0 = count(w, M.GLASS);
  let f0 = 0; for (let i = 0; i < VOLUME; i++) if (w.mat[i] === M.STONE) f0 += w.fill[i];
  for (let z = 43; z < 47; z++) for (let x = 43; x < 47; x++) w.place(idx(x, 11, z), M.ACID);
  for (let z = 83; z < 87; z++) for (let x = 83; x < 87; x++) w.place(idx(x, 11, z), M.ACID);
  run(w, sim, 300);
  let f1 = 0; for (let i = 0; i < VOLUME; i++) if (w.mat[i] === M.STONE) f1 += w.fill[i];
  check('acid dissolves stone but glass resists', f1 < f0 && count(w, M.GLASS) === g0, `stone fill ${f0} -> ${f1}, glass ${g0} -> ${count(w, M.GLASS)} (stone cells ${s0})`);
}

// 9. Gunpowder chain reaction
{
  const { w, sim } = fresh();
  slab(w, 10);
  for (let x = 30; x < 100; x += 2) w.place(idx(x, 11, 64), M.GUNPOWDER);
  const g0 = count(w, M.GUNPOWDER);
  syncColliders(w, sim);
  for (let k = 0; k < 6; k++) { applyTool(sim, { tool: 'heat', mat: 0, x: 30, y: 11, z: 64, nx: 0, ny: 1, nz: 0, r: 1 }); sim.step(); }
  run(w, sim, 300);
  check('a gunpowder trail chain-explodes', count(w, M.GUNPOWDER) < g0 * 0.2, `gunpowder ${g0} -> ${count(w, M.GUNPOWDER)}`);
  foundIn.chain = w.found.has('chain-reaction');
  foundIn.chainOnce = w.events.filter((e) => e.t === 'disc' && e.d === 'chain-reaction').length === 1;
}

// 10. Soft brushes: dig carves gradually, add grows gradually
{
  const { w, sim } = fresh();
  slab(w, 20);
  const before = w.fill[idx(64, 20, 64)];
  applyTool(sim, { tool: 'dig', mat: 0, x: 64, y: 20, z: 64, nx: 0, ny: 1, nz: 0, r: 2.5 });
  const after1 = w.fill[idx(64, 20, 64)];
  for (let k = 0; k < 4; k++) applyTool(sim, { tool: 'dig', mat: 0, x: 64, y: 20, z: 64, nx: 0, ny: 1, nz: 0, r: 2.5 });
  check('dig removes material gradually, not in one pop', after1 < before && after1 > 0 && w.mat[idx(64, 20, 64)] === M.AIR, `fill ${before} -> ${after1} -> ${w.fill[idx(64, 20, 64)]}`);
  applyTool(sim, { tool: 'add', mat: M.STONE, x: 30, y: 20, z: 30, nx: 0, ny: 1, nz: 0, r: 2.5 });
  const a1 = w.fill[idx(30, 22, 30)];
  applyTool(sim, { tool: 'add', mat: M.STONE, x: 30, y: 20, z: 30, nx: 0, ny: 1, nz: 0, r: 2.5 });
  check('add grows material gradually', a1 > 0 && w.fill[idx(30, 22, 30)] > a1, `fill ${a1} -> ${w.fill[idx(30, 22, 30)]}`);
}

// ───────────── v3 materials ─────────────
/** run ticks and collect the event types the worker would have sent */
function runEvents(w: World, sim: Simulator, n: number, seen: Record<string, number> = {}) {
  for (let i = 0; i < n; i++) {
    if (i % 5 === 0) syncColliders(w, sim);
    sim.step();
    for (const e of w.events) seen[e.t] = (seen[e.t] ?? 0) + 1;
    w.events.length = 0;
  }
  return seen;
}

// 12. Fireworks: a lit pile launches rockets that burst in the sky
{
  const { w, sim } = fresh();
  slab(w, 10);
  for (let z = 60; z < 63; z++) for (let x = 60; x < 63; x++) w.place(idx(x, 11, z), M.FIREWORK);
  const f0 = count(w, M.FIREWORK);
  const i = idx(60, 11, 60);
  w.temp[i] = 400; w.markHot(i); w.keepAwake(i);
  let rockets = 0;
  const seen: Record<string, number> = {};
  for (let t = 0; t < 160; t++) {
    runEvents(w, sim, 1, seen);
    let r = 0;
    for (let k = 0; k < sim.gas.n; k++) if (sim.gas.type[k] === 4) r++;
    rockets = Math.max(rockets, r);
  }
  check('lit fireworks launch rockets that burst', rockets > 0 && (seen.firework ?? 0) >= 3 && count(w, M.FIREWORK) < f0,
    `max rockets in flight ${rockets}, bursts ${seen.firework ?? 0}, firework cells ${f0} -> ${count(w, M.FIREWORK)}`);
  foundIn.fireworks = w.found.has('fireworks') && seen.disc === 1;
}

// 13. Thermite burns white-hot and melts through metal
{
  const { w, sim } = fresh();
  slab(w, 10, M.METAL, 50, 60, 50, 60);
  for (let z = 54; z < 57; z++) for (let x = 54; x < 57; x++) w.place(idx(x, 11, z), M.THERMITE);
  const m0 = count(w, M.METAL);
  syncColliders(w, sim);
  sim.ignite(idx(55, 11, 55), 55, 11, 55, M.THERMITE);
  let hot = 0;
  for (let t = 0; t < 400; t++) {
    if (t % 5 === 0) syncColliders(w, sim);
    sim.step();
    hot = Math.max(hot, w.temp[idx(55, 11, 55)]);
  }
  check('thermite burns at ~2500 °C and melts metal', hot >= 2400 && count(w, M.METAL) < m0, `peak ${hot.toFixed(0)} °C, metal cells ${m0} -> ${count(w, M.METAL)}`);
}

// 14. Liquid nitrogen flash-freezes water, then boils away as cold mist
{
  const { w, sim } = fresh();
  slab(w, 10);
  walls(w, 11, 15, 40, 52, 40, 52);
  for (let z = 41; z < 52; z++) for (let x = 41; x < 52; x++) w.place(idx(x, 11, z), M.WATER);
  for (let z = 44; z < 49; z++) for (let x = 44; x < 49; x++) w.place(idx(x, 13, z), M.NITROGEN);
  let frost = 0;
  for (let t = 0; t < 200; t++) {
    if (t % 5 === 0) syncColliders(w, sim);
    sim.step();
    let f = 0;
    for (let k = 0; k < sim.gas.n; k++) if (sim.gas.type[k] === 5) f++;
    frost = Math.max(frost, f);
  }
  const ice = count(w, M.ICE);
  run(w, sim, 900);
  check('liquid nitrogen freezes water into ice', ice > 5, `ice cells ${ice}`);
  check('liquid nitrogen boils away into cold mist', frost > 0 && count(w, M.NITROGEN) === 0, `frost particles (max) ${frost}, nitrogen cells left ${count(w, M.NITROGEN)}`);
}

// 15. Liquid nitrogen smothers a fire
{
  const { w, sim } = fresh();
  slab(w, 10);
  for (let z = 60; z < 64; z++) for (let x = 60; x < 64; x++) w.place(idx(x, 11, z), M.WOOD);
  syncColliders(w, sim);
  for (let z = 60; z < 64; z++) for (let x = 60; x < 64; x++) sim.ignite(idx(x, 11, z), x, 11, z, M.WOOD);
  run(w, sim, 10);
  for (let z = 60; z < 64; z++) for (let x = 60; x < 64; x++) w.place(idx(x, 12, z), M.NITROGEN);
  run(w, sim, 40);
  let burning = 0;
  for (let z = 60; z < 64; z++) for (let x = 60; x < 64; x++) if (w.flags[idx(x, 11, z)] & 4) burning++;
  check('liquid nitrogen puts out burning wood', burning === 0, `${burning} of 16 cells still burning`);
}

// 16. Lava cooling in the open becomes basalt, quenched lava becomes obsidian
{
  const { w, sim } = fresh();
  slab(w, 10);
  walls(w, 11, 12, 30, 40, 30, 40);
  for (let z = 31; z < 40; z++) for (let x = 31; x < 40; x++) { const i = idx(x, 11, z); w.place(i, M.LAVA); w.temp[i] = 760; }
  run(w, sim, 400);
  check('lava that cools in the open turns into basalt', count(w, M.BASALT) > 20 && count(w, M.OBSIDIAN) === 0, `basalt ${count(w, M.BASALT)}, obsidian ${count(w, M.OBSIDIAN)}`);
}

// 17. Coal burns for a long time and leaves ash; clay fires into brick
{
  const { w, sim } = fresh();
  slab(w, 10);
  for (let z = 60; z < 63; z++) for (let x = 60; x < 63; x++) w.place(idx(x, 11, z), M.COAL);
  syncColliders(w, sim);
  for (let z = 60; z < 63; z++) for (let x = 60; x < 63; x++) sim.ignite(idx(x, 11, z), x, 11, z, M.COAL);
  run(w, sim, 200);
  const still = count(w, M.COAL);
  run(w, sim, 500);
  check('coal burns long and hot, then leaves ash', still > 0 && count(w, M.COAL) < still && count(w, M.ASH) > 0, `coal after 200 ticks ${still}, after 700 ${count(w, M.COAL)}, ash ${count(w, M.ASH)}`);

  const b = fresh();
  slab(b.w, 10);
  b.w.place(idx(64, 11, 64), M.CLAY);
  b.w.temp[idx(64, 11, 64)] = 1000; b.w.markHot(idx(64, 11, 64));
  let brick = false;
  // held in the heat (like a kiln, or the heat tool)
  for (let t = 0; t < 90 && !brick; t++) { const c = idx(64, 11, 64); b.w.temp[c] = Math.max(b.w.temp[c], 900); b.w.markHot(c); b.sim.step(); brick = b.w.mat[c] === M.BRICK; }
  check('clay fires into brick in the heat', brick, `cell is ${b.w.mat[idx(64, 11, 64)]}`);
  foundIn.brick = b.w.found.has('brick');
}

// 18. Ash makes bare soil grow grass back
{
  const { w, sim } = fresh();
  slab(w, 10, M.DIRT, 20, 108, 20, 108);
  for (let z = 20; z <= 108; z++) for (let x = 20; x <= 108; x++) w.set(idx(x, 11, z), M.ASH, undefined, 0, 0, 40);
  const a0 = count(w, M.ASH);
  run(w, sim, 300);
  check('ash on bare dirt sinks in and grass grows back', count(w, M.GRASS) > 1000 && count(w, M.ASH) < a0, `grass ${count(w, M.GRASS)}, ash ${a0} -> ${count(w, M.ASH)}`);
}

// 19. Crystals grow in dark, damp caves (and not in the sun)
{
  const { w, sim } = fresh();
  slab(w, 10);
  slab(w, 16, M.STONE, 50, 70, 50, 70); // a roof over a dark room
  const cave = idx(60, 11, 60), sun = idx(90, 11, 90);
  w.place(cave, M.CRYSTAL); w.fill[cave] = 120;
  w.place(sun, M.CRYSTAL); w.fill[sun] = 120;
  for (let z = 56; z < 59; z++) for (let x = 56; x < 59; x++) w.place(idx(x, 11, z), M.WATER);
  for (let z = 86; z < 89; z++) for (let x = 86; x < 89; x++) w.place(idx(x, 11, z), M.WATER);
  const s = sim as unknown as { crystalTick(i: number, x: number, y: number, z: number): void };
  for (let k = 0; k < 120; k++) { s.crystalTick(cave, 60, 11, 60); s.crystalTick(sun, 90, 11, 90); }
  let caveN = 0, sunN = 0;
  for (let z = 55; z < 66; z++) for (let x = 55; x < 66; x++) for (let y = 11; y < 16; y++) if (w.mat[idx(x, y, z)] === M.CRYSTAL) caveN++;
  for (let z = 85; z < 96; z++) for (let x = 85; x < 96; x++) for (let y = 11; y < 16; y++) if (w.mat[idx(x, y, z)] === M.CRYSTAL) sunN++;
  check('crystals grow in dark damp caves but not in the open', caveN > 1 && sunN === 1 && w.fill[sun] === 120, `cave crystals ${caveN}, sunlit crystals ${sunN}`);
  foundIn.crystal = w.found.has('crystal');
}

// 11. The island: generation, lake stability, waterfall, trees, performance, snapshots
{
  const w = new World();
  const sim = new Simulator(w);
  const t0 = performance.now();
  const isl = generateIsland(w, 42);
  sim.trees.set(isl.trees);
  const genMs = performance.now() - t0;
  for (let c = 0; c < CHUNKS; c++) sim.physics.setTerrain(c, meshChunk(w, c).collider);
  const water0 = liquidMass(w, M.WATER);
  run(w, sim, 200);
  const t1 = performance.now();
  for (let k = 0; k < 150; k++) sim.step();
  const avg = (performance.now() - t1) / 150;
  const water1 = liquidMass(w, M.WATER);
  check('island generates quickly', genMs < 500, `${genMs.toFixed(0)} ms`);
  check('island has trees and decorations', isl.trees.length >= 15 && isl.decor.length > 200, `${isl.trees.length} trees, ${isl.decor.length} decorations`);
  check('the lake stays full (spring keeps up with the waterfall)', water1 > water0 * 0.9, `water mass ${water0.toFixed(0)} -> ${water1.toFixed(0)}`);
  check('the waterfall streams droplets off the edge', sim.liquids.n > 50, `${sim.liquids.n} droplets in flight`);
  check('steady-state tick fits the 30 Hz budget (< 20 ms)', avg < 20, `${avg.toFixed(2)} ms/tick`);
  const enc = encodeWorld(w, JSON.stringify({ trees: sim.trees.list }));
  const w2 = new World();
  const extra = decodeWorld(w2, enc);
  let same = extra !== null;
  for (let i = 0; i < VOLUME && same; i++) if (w.mat[i] !== w2.mat[i] || w.fill[i] !== w2.fill[i]) same = false;
  check('snapshot round-trips materials, fill and trees', same && JSON.parse(extra!).trees.length === sim.trees.list.length, `${(enc.length / 1024).toFixed(0)} KB`);
  // blast next to a tree: rocks fly, the tree topples
  const tr = sim.trees.list[0];
  sim.explode(tr.x + 2, tr.y + 1, tr.z, 5);
  const rocks = sim.physics.bodies.filter((b) => b.kind === 1).length;
  check('explosions throw physics rocks and knock trees over', rocks > 10 && tr.state === TREE_FALLEN, `${rocks} rocks, tree state ${tr.state}`);
  // fire
  const tr2 = sim.trees.list.find((t) => t.state === 0)!;
  for (let k = 0; k < 20; k++) { applyTool(sim, { tool: 'heat', mat: 0, x: Math.floor(tr2.x), y: Math.floor(tr2.y) + 2, z: Math.floor(tr2.z), nx: 0, ny: 1, nz: 0, r: 1.5 }); sim.step(); }
  run(w, sim, 600);
  check('a heated tree catches fire and burns down', tr2.state === TREE_BURNT || tr2.burn > 0.9, `state ${tr2.state}, burnt ${(tr2.burn * 100).toFixed(0)}%`);
}

// 20. Biomes: every kind of island generates, keeps its water where it belongs, grows its own
// plants and stays inside the tick budget
{
  const names = ['meadow', 'desert', 'tundra', 'volcanic', 'tropical'];
  for (let b = 1; b < 5; b++) {
    const w = new World();
    const sim = new Simulator(w);
    const t0 = performance.now();
    const isl = generateIsland(w, 7 + b, b);
    const genMs = performance.now() - t0;
    sim.trees.set(isl.trees);
    sim.vents = isl.vents;
    for (let c = 0; c < CHUNKS; c++) sim.physics.setTerrain(c, meshChunk(w, c).collider);
    const kinds = [...new Set(isl.trees.map((t) => t.kind))].sort();
    const lava0 = new Set<number>();
    for (let i = 0; i < VOLUME; i++) if (w.mat[i] === M.LAVA) lava0.add(i);
    const water0 = liquidMass(w, M.WATER), ice0 = count(w, M.ICE), snow0 = count(w, M.SNOW);
    // grass cells with snow lying on them
    const snowed: number[] = [];
    for (let i = 0; i < VOLUME - LAYER; i++) if (w.mat[i] === M.GRASS && w.mat[i + LAYER] === M.SNOW && w.fill[i + LAYER] >= 128) snowed.push(i);
    run(w, sim, 300);
    const t1 = performance.now();
    for (let k = 0; k < 100; k++) sim.step();
    const avg = (performance.now() - t1) / 100;
    let lavaNew = 0;
    for (let i = 0; i < VOLUME; i++) if (w.mat[i] === M.LAVA && !lava0.has(i)) lavaNew++;
    const n = names[b];
    check(`${n}: island generates with its own trees and plants`, genMs < 700 && isl.trees.length >= 8 && isl.decor.length > 120 && w.biome === b,
      `${genMs.toFixed(0)} ms, ${isl.trees.length} trees (kinds ${kinds.join(',')}), ${isl.decor.length} decorations`);
    check(`${n}: steady-state tick fits the 30 Hz budget (< 20 ms)`, avg < 20, `${avg.toFixed(2)} ms/tick`);
    if (b === 1) {
      check('desert: palms by the oasis, cacti on the dunes, a striped mesa', kinds.includes(3) && kinds.includes(4) && count(w, M.SANDSTONE) > 2000 && count(w, M.CLAY) > 200,
        `kinds ${kinds.join(',')}, sandstone ${count(w, M.SANDSTONE)}, clay ${count(w, M.CLAY)}`);
      check('desert: the oasis keeps its water and the air is hot', water0 > 50 && liquidMass(w, M.WATER) > water0 * 0.85 && w.ambient[34] > 30,
        `water ${water0.toFixed(0)} -> ${liquidMass(w, M.WATER).toFixed(0)}, air ${w.ambient[34].toFixed(0)} °C`);
    } else if (b === 2) {
      check('tundra: deep snow, a frozen lake and ice spikes that stay frozen', snow0 > 3000 && ice0 > 300 && count(w, M.SNOW) > snow0 * 0.95 && count(w, M.ICE) > ice0 * 0.95 && w.ambient[30] < 0,
        `snow ${snow0} -> ${count(w, M.SNOW)}, ice ${ice0} -> ${count(w, M.ICE)}`);
      const still = snowed.filter((i) => w.mat[i] === M.GRASS).length;
      check('tundra: grass sleeps under the snow instead of dying', snowed.length > 500 && still === snowed.length, `${still} of ${snowed.length} snowed-over grass cells still grass`);
    } else if (b === 3) {
      check('volcanic: the crater lava lake and the glowing cracks stay put', lava0.size > 150 && lavaNew < 40, `lava cells ${lava0.size}, new lava cells after 400 ticks ${lavaNew}`);
      let smoke = 0;
      for (let k = 0; k < sim.gas.n; k++) if (sim.gas.type[k] === 1 && sim.gas.scenery[k]) smoke++;
      check('volcanic: the crater smokes', isl.vents.length >= 2 && smoke > 30, `${isl.vents.length} vents, ${smoke} smoke puffs in the air`);
      check('volcanic: dead trees on the ash, basalt slopes', kinds.includes(5) && count(w, M.BASALT) > 1500 && count(w, M.ASH) > 300,
        `kinds ${kinds.join(',')}, basalt ${count(w, M.BASALT)}, ash ${count(w, M.ASH)}`);
    } else {
      check('tropical: palms on wide beaches around a big lagoon', kinds.includes(3) && count(w, M.SAND) > 2500 && water0 > 1200,
        `kinds ${kinds.join(',')}, sand ${count(w, M.SAND)}, water ${water0.toFixed(0)}`);
      check('tropical: the lagoon stays full', liquidMass(w, M.WATER) > water0 * 0.9, `water ${water0.toFixed(0)} -> ${liquidMass(w, M.WATER).toFixed(0)}`);
    }
  }
  // the meadow is still the v2 island
  const a = new World();
  const isl = generateIsland(a, 42);
  check('meadow: the default island is unchanged', isl.biome === 0 && isl.trees.length >= 15 && count(a, M.SANDSTONE) === 0 && a.ambient[34] < 20.5 && a.ambient[34] > 15,
    `${isl.trees.length} trees, air ${a.ambient[34].toFixed(1)} °C`);
}

// 21. Weather and seasons: winter freezes the lake and snows the island white, spring thaws it,
// rain puts fires out and fills the holes you dig, storms throw lightning, the desert sun dries puddles
{
  const w = new World();
  const sim = new Simulator(w);
  const cl = sim.climate;
  cl.enabled = true;
  const isl = generateIsland(w, 42);
  cl.islandReady();
  sim.trees.set(isl.trees);
  for (let c = 0; c < CHUNKS; c++) sim.physics.setTerrain(c, meshChunk(w, c).collider);
  run(w, sim, 150);
  const snow0 = count(w, M.SNOW);
  const water0 = liquidMass(w, M.WATER);
  const seasonIce = () => { let n = 0; for (let i = 0; i < VOLUME; i++) if (w.mat[i] === M.ICE && (w.flags[i] & F_SEASON)) n++; return n; };
  // deep winter: the whole island cools in one step, without waking anything up
  cl.set({ season: 3, weather: WX_CLEAR });
  let awakeBefore = 0;
  for (let c = 0; c < CHUNKS; c++) if (w.awake[c]) awakeBefore++;
  let worst = 0;
  for (let k = 0; k < 31; k++) { const t = performance.now(); sim.step(); worst = Math.max(worst, performance.now() - t); }
  let awakeAfter = 0;
  for (let c = 0; c < CHUNKS; c++) if (w.awake[c]) awakeAfter++;
  check('winter cools the whole island at once, cheaply and without waking chunks', w.ambient[34] < -1 && awakeAfter <= awakeBefore + 2 && worst < 25,
    `lake air ${w.ambient[34].toFixed(1)} °C, awake chunks ${awakeBefore} -> ${awakeAfter}, slowest tick ${worst.toFixed(1)} ms`);
  cl.set({ weather: WX_SNOW });
  run(w, sim, 1200);
  const ice1 = seasonIce();
  check('winter: the lake freezes over and snow covers the island', ice1 > 150 && cl.snowAmt > 0.6 && cl.snowFloor < 34 && count(w, M.SNOW) >= snow0 * 0.98,
    `${ice1} cells of new ice, snow cover ${(cl.snowAmt * 100).toFixed(0)}% down to y ${cl.snowFloor.toFixed(1)}`);
  foundIn.frozenLake = (w.found.get('frozen-lake') ?? 0) >= 40;
  // spring into summer: the ice thaws back into lake water, the snow retreats uphill, the peak keeps its own snow
  const floor1 = cl.snowFloor;
  cl.set({ season: 1, weather: WX_CLEAR });
  run(w, sim, 1200);
  check('summer: the lake thaws and the snow melts back up the mountain', seasonIce() < ice1 * 0.05 && liquidMass(w, M.WATER) > water0 * 0.85 && cl.snowFloor > floor1 + 8 && count(w, M.SNOW) >= snow0 * 0.98,
    `ice ${ice1} -> ${seasonIce()}, water ${water0.toFixed(0)} -> ${liquidMass(w, M.WATER).toFixed(0)}, snow line ${floor1.toFixed(1)} -> ${cl.snowFloor.toFixed(1)}, peak snow ${snow0} -> ${count(w, M.SNOW)}`);
  // save and load: the air comes back at the season the cells were saved in
  const enc = encodeWorld(w, JSON.stringify({ climate: cl.save() }));
  const w2 = new World();
  const sim2 = new Simulator(w2);
  const extra = JSON.parse(decodeWorld(w2, enc)!);
  w2.setBiome(0);
  sim2.climate.restore(extra.climate, false);
  check('a saved game keeps its season', Math.abs(w2.ambient[34] - w.ambient[34]) < 0.01 && sim2.climate.seasonLock === 1, `air ${w.ambient[34].toFixed(2)} vs ${w2.ambient[34].toFixed(2)} °C`);
}
{
  // rain on a burning tree, and the same tree in dry weather
  const burn = (weather: number) => {
    const { w, sim } = fresh();
    slab(w, 10, M.STONE);
    sim.climate.enabled = true;
    sim.climate.set({ weather, season: 1 });
    sim.trees.set([{ id: 1, x: 64.5, y: 11, z: 64.5, h: 7, kind: 0, seed: 3 }]);
    const t = sim.trees.list[0];
    t.onFire = true;
    t.state = TREE_BURNING;
    run(w, sim, 600);
    return { t, doused: sim.climate.doused };
  };
  const wet = burn(WX_RAIN), dry = burn(WX_CLEAR);
  check('rain puts out a burning tree before it burns down', !wet.t.onFire && wet.t.burn < 0.9 && dry.t.burn >= 0.99,
    `in the rain: burnt ${(wet.t.burn * 100).toFixed(0)}% and ${wet.t.onFire ? 'still burning' : 'out'}; dry weather: burnt ${(dry.t.burn * 100).toFixed(0)}%`);
}
{
  // a pit dug into a field fills with rain; the open field around it stays dry
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  for (let z = 62; z <= 65; z++) for (let x = 62; x <= 65; x++) for (let y = 9; y <= 10; y++) w.set(idx(x, y, z), M.AIR);
  sim.climate.enabled = true;
  sim.climate.set({ weather: WX_RAIN, season: 1 });
  run(w, sim, 1500);
  let pit = 0, outside = 0;
  for (let i = 0; i < VOLUME; i++) {
    if (w.mat[i] !== M.WATER) continue;
    const x = i & 127, z = (i >> 7) & 127;
    if (x >= 62 && x <= 65 && z >= 62 && z <= 65) pit += w.mass[i]; else outside += w.mass[i];
  }
  check('rain fills a dug pit, the open field stays dry', pit > 1.5 && outside < 0.5, `water in the pit ${pit.toFixed(2)}, elsewhere ${outside.toFixed(2)}`);
}
{
  // a storm over a sandy plain: lightning strikes and fuses sand into glass
  const { w, sim } = fresh();
  slab(w, 10, M.SAND);
  sim.climate.enabled = true;
  sim.climate.set({ weather: WX_STORM, season: 1 });
  const seen: Record<string, number> = {};
  runEvents(w, sim, 900, seen);
  check('storms throw lightning that turns sand to glass', sim.climate.strikes >= 1 && (seen.thunder ?? 0) >= 1 && count(w, M.GLASS) > 0,
    `${sim.climate.strikes} strikes, ${seen.thunder ?? 0} thunder events, ${count(w, M.GLASS)} glass cells`);
}
{
  // a puddle in the desert sun dries up; the same puddle on a rainy day doesn't
  const puddle = (weather: number) => {
    const w = new World();
    w.setBiome(DESERT);
    w.clear();
    const sim = new Simulator(w);
    slab(w, 10, M.STONE);
    for (let z = 63; z <= 65; z++) for (let x = 63; x <= 65; x++) w.set(idx(x, 11, z), M.WATER, w.ambient[11], 0, 0, 0.25);
    sim.climate.enabled = true;
    sim.climate.set({ weather, season: 1 });
    run(w, sim, 1300);
    return liquidMass(w, M.WATER);
  };
  const sun = puddle(WX_CLEAR), rain = puddle(WX_RAIN);
  check('the desert sun dries a puddle up (but not while it rains)', sun < 0.2 && rain > 2, `left after 43 s: sunny ${sun.toFixed(2)}, rainy ${rain.toFixed(2)}`);
}

// 22. Life: seeds sprout into saplings that grow up, grown trees spread, burnt snags crumble away
{
  // seeds sown on a summer meadow each sprout into a sapling, and the saplings grow into trees
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  sim.climate.enabled = true;
  sim.climate.set({ weather: WX_CLEAR, season: 1 });
  const spots = [[40, 40], [52, 40], [64, 40], [40, 56], [52, 56], [64, 56]];
  for (const [x, z] of spots) w.set(idx(x, 11, z), M.SEED, w.ambient[11], 0, 0, 200);
  let first = -1, k = 0;
  for (; k < 6000 && sim.trees.list.length < spots.length; k++) {
    if (k % 5 === 0) syncColliders(w, sim);
    sim.step();
    if (first < 0 && sim.trees.list.length) first = k;
  }
  const sprouted = sim.trees.list.length;
  const small = sim.trees.list[sprouted - 1]?.growth ?? 1;
  run(w, sim, 2400);
  const grown = sim.trees.list.filter((t) => t.growth >= 1).length;
  check('seeds on a meadow sprout into saplings that grow into trees', sprouted === spots.length && small < 0.2 && count(w, M.SEED) === 0 && grown >= spots.length,
    `${sprouted}/${spots.length} sprouted between ${(first / 30).toFixed(0)} and ${(k / 30).toFixed(0)} s, the last one at ${(small * 100).toFixed(0)}% size; ${grown} full grown 80 s later`);
  foundIn.sprout = w.found.has('sprout');
}
{
  // seeds need soil and water: on dry dirt they wait for rain, on bare stone nothing ever grows
  const { w, sim } = fresh();
  slab(w, 10, M.DIRT);
  for (let z = 30; z <= 40; z++) for (let x = 30; x <= 40; x++) w.mat[idx(x, 10, z)] = M.STONE;
  sim.climate.enabled = true;
  sim.climate.set({ weather: WX_CLEAR, season: 1 });
  for (const [x, z] of [[60, 60], [70, 60], [60, 70], [70, 70], [33, 33], [37, 37]]) w.set(idx(x, 11, z), M.SEED, w.ambient[11], 0, 0, 200);
  run(w, sim, 3000);
  const dry = sim.trees.list.length;
  sim.climate.set({ weather: WX_RAIN });
  run(w, sim, 6000);
  const onStone = sim.trees.list.filter((t) => t.x < 45).length;
  check('seeds need water and soil: dry dirt waits for rain, bare stone grows nothing', dry === 0 && sim.trees.list.length >= 3 && onStone === 0,
    `dry spell: ${dry} sprouted; after the rain: ${sim.trees.list.length - onStone} on dirt, ${onStone} on stone`);
}
{
  // a grown oak alone on a meadow drops seeds around itself: the wood creeps outward
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  sim.climate.enabled = true;
  sim.climate.set({ weather: WX_CLEAR, season: 1 });
  sim.trees.set([{ id: 1, x: 64.5, y: 10.85, z: 64.5, h: 7, kind: 0, seed: 5 }]);
  run(w, sim, 2700);
  const kids = sim.trees.list.filter((t) => t.id !== 1);
  const far = Math.max(0, ...kids.map((t) => Math.hypot(t.x - 64.5, t.z - 64.5)));
  check('a grown tree spreads saplings around itself', kids.length >= 2 && far < 10 && kids.every((t) => t.kind === 0),
    `${kids.length} saplings in 90 s, the farthest ${far.toFixed(1)} blocks away`);
}
{
  // a burnt snag crumbles after a couple of minutes, which makes room for new trees
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  sim.climate.enabled = true;
  sim.climate.set({ weather: WX_CLEAR, season: 1 });
  sim.trees.set([{ id: 1, x: 64.5, y: 10.85, z: 64.5, h: 7, kind: 0, seed: 0 }]);
  const t = sim.trees.list[0];
  t.state = TREE_BURNT;
  t.burn = 1;
  run(w, sim, 30 * 90);
  const standing = t.state === TREE_BURNT;
  run(w, sim, 30 * 25);
  const snag = sim.trees.list.find((s) => s.id === 1);
  check('burnt snags crumble away after a while', standing && (!snag || snag.state === TREE_GONE), `still standing after 90 s: ${standing}; after 115 s: ${snag ? 'state ' + snag.state : 'gone from the list'}`);
  // ...and a new sapling comes up from its roots
  const sapling = sim.trees.list.find((s) => s.id !== 1);
  foundIn.phoenix = !!sapling && Math.hypot(sapling.x - 64.5, sapling.z - 64.5) < 0.6 && sapling.kind === 0 && sapling.growth < 0.5 && w.found.has('phoenix-tree');
}

// 23. Animals: they wander on dry land, flock, fall, run from fire, get singed and flung; fish leap
{
  // every island gets the animals of its biome
  const w = new World();
  const sim = new Simulator(w);
  generateIsland(w, 20261125, 0);
  sim.animals.populate(0);
  const meadow = sim.animals.counts;
  generateIsland(w, 20261125, 2);
  sim.animals.populate(2);
  const tundra = sim.animals.counts;
  check('a meadow island gets sheep, ducks and fish; a tundra island gets penguins', meadow[A_SHEEP] >= 6 && meadow[1] >= 2 && meadow[A_FISH] >= 3 && tundra[A_PENGUIN] >= 3 && tundra[A_SHEEP] === 0,
    `meadow ${meadow.join(' ')}, tundra ${tundra.join(' ')} (sheep ducks lizards penguins crabs fish)`);
}
{
  // a flock of sheep on a meadow with a pond wanders and grazes, keeps together and keeps its feet dry
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  for (let z = 60; z < 68; z++) for (let x = 60; x < 68; x++) for (const y of [9, 10]) { const i = idx(x, y, z); w.mat[i] = M.WATER; w.fill[i] = 0; w.mass[i] = 1; }
  w.markAllDirty();
  const start = [[50, 50], [52, 50], [50, 52], [53, 53], [76, 76], [78, 75]];
  for (const [x, z] of start) sim.animals.spawn(A_SHEEP, x + 0.5, 10.85, z + 0.5, 1);
  const spread0 = Math.hypot(77 - 51, 75.5 - 51);
  run(w, sim, 1800);
  const sheep = sim.animals.list;
  const moved = sheep.map((a, k) => Math.hypot(a.x - start[k][0] - 0.5, a.z - start[k][1] - 0.5));
  const wet = sheep.filter((a) => a.x >= 60 && a.x < 68 && a.z >= 60 && a.z < 68).length;
  const cx = sheep.reduce((s, a) => s + a.x, 0) / sheep.length, cz = sheep.reduce((s, a) => s + a.z, 0) / sheep.length;
  const spread = Math.max(...sheep.map((a) => Math.hypot(a.x - cx, a.z - cz)));
  check('sheep wander and graze, drift together as a flock and keep out of the pond',
    sheep.length === 6 && wet === 0 && moved.filter((d) => d > 1.5).length >= 4 && spread < spread0 * 0.6 && sheep.every((a) => a.y > 10.4 && a.y < 11.3),
    `moved ${moved.map((d) => d.toFixed(1)).join(' ')} blocks, flock spread ${spread0.toFixed(0)} -> ${spread.toFixed(0)}, ${wet} in the pond`);
}
{
  // dig the ground out from under a lizard and a sheep: both fall, the sheep floats down on its wool
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  for (const px of [40, 80]) for (let y = 11; y <= 22; y++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const i = idx(px + dx, y, 64 + dz); w.mat[i] = M.STONE; w.fill[i] = 255; }
  w.markAllDirty();
  const liz = sim.animals.spawn(A_LIZARD, 40.5, 22.85, 64.5)!;
  const sheep = sim.animals.spawn(A_SHEEP, 80.5, 22.85, 64.5)!;
  liz.timer = sheep.timer = 99;
  run(w, sim, 10);
  for (const px of [40, 80]) for (let y = 12; y <= 22; y++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) w.set(idx(px + dx, y, 64 + dz), M.AIR);
  let tLiz = -1, tSheep = -1;
  for (let k = 1; k <= 300; k++) {
    sim.step();
    if (tLiz < 0 && !liz.air && liz.y < 13) tLiz = k;
    if (tSheep < 0 && !sheep.air && sheep.y < 13) tSheep = k;
  }
  check('animals fall when the ground under them is dug away; a sheep floats down on its wool', tLiz > 0 && tSheep > tLiz * 1.8 && sim.animals.list.length === 2,
    `the lizard landed after ${(tLiz / 30).toFixed(1)} s, the sheep after ${(tSheep / 30).toFixed(1)} s`);
}
{
  // fire singes a sheep black, it runs from the heat, and its wool grows back
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  const sheep = sim.animals.spawn(A_SHEEP, 64.5, 10.85, 64.5)!;
  sheep.timer = 99;
  for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) { const i = idx(64 + dx, 11, 64 + dz); w.temp[i] = 150; w.markHot(i); }
  run(w, sim, 3);
  const singed = sheep.wool;
  const x0 = sheep.x, z0 = sheep.z;
  run(w, sim, 60);
  const fled = Math.hypot(sheep.x - x0, sheep.z - z0);
  run(w, sim, 30 * 100);
  check('fire singes a sheep black, it runs from the heat, and its wool grows back', singed < 0.1 && fled > 2 && sheep.wool > 0.95 && sim.animals.list.length === 1,
    `wool ${singed.toFixed(2)} after the flames, ran ${fled.toFixed(1)} blocks, wool ${sheep.wool.toFixed(2)} 100 s later`);
}
{
  // an explosion flings the animals around it through the air; they land again
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  for (let k = 0; k < 4; k++) sim.animals.spawn(A_SHEEP, 56.5 + k * 4, 10.85, 70.5)!.timer = 99;
  w.explosions.push(64.5, 11, 64.5, 4);
  let maxH = 0;
  for (let k = 0; k < 300; k++) { if (k % 5 === 0) syncColliders(w, sim); sim.step(); for (const a of sim.animals.list) maxH = Math.max(maxH, a.y); }
  const alive = sim.animals.list.length;
  check('an explosion flings nearby animals through the air, and they land again', maxH > 13 && alive >= 3 && sim.animals.list.every((a) => !a.air),
    `highest point ${maxH.toFixed(1)} (ground 10.9), ${alive}/4 came down safely`);
}
{
  // fish swim about their pond and now and then leap out of it
  const { w, sim } = fresh();
  slab(w, 10, M.STONE);
  for (let z = 59; z <= 68; z++) for (let x = 59; x <= 68; x++) for (let y = 8; y <= 10; y++) { const i = idx(x, y, z); w.mat[i] = M.WATER; w.fill[i] = 0; w.mass[i] = 1; }
  w.markAllDirty();
  for (let k = 0; k < 4; k++) sim.animals.spawn(A_FISH, 61.5 + k * 2, 9.2, 63.5);
  const start = sim.animals.list.map((a) => [a.x, a.z]);
  let leaps = 0;
  const wasAir = new Map<number, boolean>();
  for (let k = 0; k < 30 * 120; k++) {
    if (k % 5 === 0) syncColliders(w, sim);
    sim.step();
    for (const a of sim.animals.list) { if (a.air && !wasAir.get(a.id)) leaps++; wasAir.set(a.id, a.air); }
  }
  const fish = sim.animals.list;
  const inPond = fish.filter((a) => a.x >= 59 && a.x < 69 && a.z >= 59 && a.z < 69 && a.y >= 7.9 && a.y < 11.2).length;
  const swam = fish.filter((a, k) => Math.hypot(a.x - start[k][0], a.z - start[k][1]) > 1).length;
  check('fish swim about their pond and now and then leap out of it', fish.length === 4 && inPond === 4 && swam >= 3 && leaps >= 1,
    `${inPond}/4 in the pond, ${swam} on the move, ${leaps} leaps in 2 minutes`);
}

// 24. God powers: sculpt, grow, spawn, lightning, meteor, tornado, earthquake, volcano
/** a thick island floor (stone from y 2 up) with a top layer, for powers that dig deep */
function ground(w: World, y: number, top: number = M.STONE) {
  for (let z = 16; z <= 112; z++) for (let x = 16; x <= 112; x++) {
    for (let yy = 2; yy < y; yy++) { const i = idx(x, yy, z); w.mat[i] = M.STONE; w.fill[i] = 255; }
    const i = idx(x, y, z); w.mat[i] = top; w.fill[i] = 255;
  }
  w.markAllDirty();
}
const power = (tool: ToolName, x: number, y: number, z: number, r = 2.5, alt = false): ToolApply => ({ tool, mat: 0, x, y, z, nx: 0, ny: 1, nz: 0, r, alt });
/** how high the ground stands in column (x, z) */
function height(w: World, x: number, z: number) {
  for (let y = 62; y >= 0; y--) {
    const i = idx(x, y, z), st = T_STATE[w.mat[i]];
    if (st === State.SOLID || st === State.POWDER) return y + w.fill[i] / 255;
  }
  return -1;
}
/** run ticks, counting the events (and the discoveries by name) */
function watch(w: World, sim: Simulator, n: number, seen: Record<string, number>, each?: () => void) {
  for (let k = 0; k < n; k++) {
    if (k % 5 === 0) syncColliders(w, sim);
    sim.step();
    for (const e of w.events) {
      seen[e.t] = (seen[e.t] ?? 0) + 1;
      if (e.t === 'disc') seen['disc:' + e.d] = (seen['disc:' + e.d] ?? 0) + 1;
    }
    w.events.length = 0;
    each?.();
  }
  return seen;
}
{
  // Sculpt: raising builds a hill with the grass kept on top (a tree on it rides up), lowering digs it
  // back down with the grass following, and it never digs through the floor of the island
  const { w, sim } = fresh();
  ground(w, 10, M.GRASS);
  const tree = sim.trees.plant(66.5, 10.85, 64.5, TREE_OAK, 6, 7);
  const h0 = height(w, 64, 64);
  for (let k = 0; k < 60; k++) { applyTool(sim, power('sculpt', 64, 10, 64)); sim.step(); }
  const h1 = height(w, 64, 64);
  const top1 = w.mat[idx(64, Math.ceil(h1) - 1, 64)];
  let holes = 0;
  for (let y = 2; y < Math.ceil(h1) - 1; y++) if (T_STATE[w.mat[idx(64, y, 64)]] !== State.SOLID) holes++;
  check('Sculpt raises a hill with grass on top and solid ground under it, and a tree on it rides up',
    h1 - h0 > 3 && top1 === M.GRASS && holes === 0 && tree.state === TREE_STANDING && tree.y > h0 + 2,
    `ground ${h0.toFixed(1)} -> ${h1.toFixed(1)}, top cell ${top1 === M.GRASS ? 'grass' : top1}, ${holes} holes, tree base 10.9 -> ${tree.y.toFixed(1)}`);
  for (let k = 0; k < 30; k++) { applyTool(sim, power('sculpt', 64, 10, 64, 2.5, true)); sim.step(); }
  const h2 = height(w, 64, 64);
  const top2 = w.mat[idx(64, Math.ceil(h2) - 1, 64)];
  for (let k = 0; k < 400; k++) { applyTool(sim, power('sculpt', 64, 10, 64, 2.5, true)); sim.step(); }
  const h3 = height(w, 64, 64);
  check('Shift-sculpting lowers the ground with the grass following, but never digs through the island floor',
    h2 < h1 - 1.5 && top2 === M.GRASS && h3 > 3 && h3 <= 4 && T_STATE[w.mat[idx(64, 2, 64)]] === State.SOLID,
    `${h1.toFixed(1)} -> ${h2.toFixed(1)} (top cell ${top2 === M.GRASS ? 'grass' : top2}) -> ${h3.toFixed(1)} after a long dig (the floor is 2..4)`);
}
{
  // Grow: bare earth turns green, flowers and tufts come up and saplings take root. Spawn drops in an animal.
  const { w, sim } = fresh();
  ground(w, 10, M.DIRT);
  for (let k = 0; k < 48; k++) { applyTool(sim, power('grow', 64, 10, 64, 3.5)); run(w, sim, 2); }
  let green = 0;
  for (let z = 56; z <= 72; z++) for (let x = 56; x <= 72; x++) if (w.mat[idx(x, 10, z)] === M.GRASS) green++;
  const flowers = sim.powers.newDecor.length, saplings = sim.trees.list.length;
  check('Grow turns bare earth green, brings up flowers and grass and plants saplings', green >= 30 && flowers >= 3 && saplings >= 1,
    `${green} cells turned green, ${flowers} flowers and tufts, ${saplings} saplings`);
  const seen: Record<string, number> = {};
  applyTool(sim, power('spawn', 80, 10, 80));
  watch(w, sim, 60, seen);
  const a = sim.animals.list[0];
  check('Spawn drops in an animal that belongs on the island, and it lands on its feet',
    sim.animals.list.length === 1 && a.kind === A_SHEEP && !a.air && Math.abs(a.y - 10.85) < 0.3 && (seen.call ?? 0) >= 1,
    `${sim.animals.list.length} animal(s), kind ${a?.kind}, standing at ${a?.y.toFixed(2)}, ${seen.call ?? 0} calls`);
}
{
  // Lightning: a bolt right where you click fuses sand into glass, and a tree it hits bursts into flame
  const { w, sim } = fresh();
  ground(w, 10, M.SAND);
  const tree = sim.trees.plant(40.5, 10.85, 40.5, TREE_OAK, 6, 1);
  const seen: Record<string, number> = {};
  applyTool(sim, power('lightning', 64, 10, 64));
  watch(w, sim, 2, seen);
  const glass = w.mat[idx(64, 10, 64)] === M.GLASS;
  applyTool(sim, power('lightning', 41, 10, 40));
  watch(w, sim, 2, seen);
  check('Lightning strikes where you click: sand fuses into glass, and a tree it hits bursts into flame',
    glass && (seen.thunder ?? 0) === 2 && (seen['disc:fulgurite'] ?? 0) >= 1 && tree.onFire,
    `glass under the bolt: ${glass}, ${seen.thunder ?? 0} thunderclaps, the tree on fire: ${tree.onFire}`);
}
{
  // Meteor: it streaks down, blasts a crater, splashes molten rock about and leaves a lump of hot iron
  const { w, sim } = fresh();
  ground(w, 14, M.GRASS);
  const seen: Record<string, number> = {};
  applyTool(sim, power('meteor', 64, 14, 64));
  let flight = 0;
  watch(w, sim, 150, seen, () => { if (sim.powers.list.length) flight++; });
  let deepest = 99;
  for (let z = 61; z <= 67; z++) for (let x = 61; x <= 67; x++) deepest = Math.min(deepest, height(w, x, z));
  const metal = count(w, M.METAL), molten = count(w, M.LAVA) + count(w, M.OBSIDIAN) + count(w, M.BASALT);
  check('a meteor streaks down for a couple of seconds, then blasts a crater with a lump of hot iron at the bottom',
    flight > 60 && flight < 85 && deepest < 12.5 && metal >= 1 && (seen['disc:meteorite'] ?? 0) === 1,
    `in the air ${(flight / 30).toFixed(1)} s, crater floor at ${deepest.toFixed(1)} (the ground was at 15), ${metal} iron`);
  check('molten rock and glowing stones splash out around the crater', molten > 0 && (seen.boom ?? 0) >= 1,
    `${molten} cells of lava, obsidian and basalt, ${seen.boom ?? 0} booms`);
}
{
  // Tornado: a twister wanders about sucking up sand, tearing out trees and carrying sheep up into the sky,
  // then dies down, and everything it carried off comes back down
  const { w, sim } = fresh();
  ground(w, 10, M.GRASS);
  for (let z = 40; z <= 88; z++) for (let x = 40; x <= 88; x++) if ((x + z) % 3 === 0) { const i = idx(x, 11, z); w.mat[i] = M.SAND; w.fill[i] = 200; }
  w.markAllDirty();
  const trees = Array.from({ length: 12 }, (_, k) => {
    const a = (k / 12) * Math.PI * 2;
    return sim.trees.plant(64.5 + Math.cos(a) * 7, 10.85, 64.5 + Math.sin(a) * 7, TREE_OAK, 6, k);
  });
  const sheep = Array.from({ length: 10 }, (_, k) => {
    const a = ((k + 0.5) / 10) * Math.PI * 2;
    const s = sim.animals.spawn(A_SHEEP, 64.5 + Math.cos(a) * 3, 10.85, 64.5 + Math.sin(a) * 3, 1)!;
    s.timer = 99;
    return s;
  });
  const seen: Record<string, number> = {};
  applyTool(sim, power('tornado', 64, 10, 64));
  let high = 0, grains = 0;
  watch(w, sim, 30 * 12, seen, () => {
    for (const s of sheep) if (s.air) high = Math.max(high, s.y - 10.85);
    grains = Math.max(grains, sim.physics.bodies.filter((b) => b.kind === 0).length);
  });
  const toppled = trees.filter((t) => t.state !== TREE_STANDING).length;
  check('a tornado sucks up sand, tears out trees and carries sheep up into the sky',
    grains >= 5 && toppled >= 2 && high > 5 && (seen['disc:tornado'] ?? 0) === 1 && (seen['disc:sheepnado'] ?? 0) >= 1,
    `${grains} grains in the air at once, ${toppled}/12 trees torn out, a sheep carried ${high.toFixed(1)} blocks up`);
  watch(w, sim, 30 * 24, seen);
  const down = sim.animals.list.filter((a) => !a.air).length;
  check('it dies down after about 20 seconds and the sheep come back down to earth', sim.powers.list.length === 0 && down === sim.animals.list.length && down >= 8,
    `${sim.powers.list.length} tornadoes left, ${down}/${sim.animals.list.length} sheep back on the ground`);
}
{
  // Earthquake: cliff edges crumble into falling rocks, a crack opens through the ground, trees fall over
  const { w, sim } = fresh();
  ground(w, 10, M.GRASS);
  const plateau = () => {
    let n = 0;
    for (let z = 50; z <= 58; z++) for (let x = 72; x <= 80; x++) for (let y = 11; y <= 16; y++) if (w.mat[idx(x, y, z)] === M.STONE) n++;
    return n;
  };
  for (let z = 50; z <= 58; z++) for (let x = 72; x <= 80; x++) for (let y = 11; y <= 16; y++) { const i = idx(x, y, z); w.mat[i] = M.STONE; w.fill[i] = 255; }
  w.markAllDirty();
  const rock0 = plateau();
  const trees = Array.from({ length: 8 }, (_, k) => {
    const a = ((k + 0.5) / 8) * Math.PI * 2;
    return sim.trees.plant(64.5 + Math.cos(a) * 10, 10.85, 64.5 + Math.sin(a) * 10, TREE_OAK, 6, k);
  });
  const seen: Record<string, number> = {};
  applyTool(sim, power('quake', 64, 10, 64));
  watch(w, sim, 30 * 7, seen);
  const lost = rock0 - plateau();
  let crack = 0;
  for (let z = 36; z <= 92; z++) for (let x = 36; x <= 92; x++) if (w.mat[idx(x, 9, z)] === M.AIR && w.mat[idx(x, 10, z)] === M.AIR) crack++;
  const fallen = trees.filter((t) => t.state !== TREE_STANDING).length;
  check('an earthquake shakes cliff edges loose, opens a crack through the ground and knocks trees over',
    lost >= 5 && crack >= 15 && fallen >= 3 && (seen.quake ?? 0) >= 1 && (seen['disc:earthquake'] ?? 0) === 1 && sim.powers.list.length === 0,
    `${lost} rocks broke off the cliff, ${crack} columns cracked open, ${fallen}/8 trees fell`);
}
{
  // Volcano: a cone of basalt rises, erupts lava, bombs and ash, then a lava pocket keeps smoking in its crater
  const { w, sim } = fresh();
  ground(w, 10, M.GRASS);
  const tree = sim.trees.plant(66.5, 10.85, 64.5, TREE_OAK, 6, 3);
  const vents0 = sim.vents.length;
  const seen: Record<string, number> = {};
  applyTool(sim, power('volcano', 64, 10, 64));
  watch(w, sim, Math.round(30 * 6.5), seen);
  let peak = 0;
  for (let z = 44; z <= 84; z++) for (let x = 44; x <= 84; x++) peak = Math.max(peak, height(w, x, z));
  const basalt = count(w, M.BASALT);
  check('a volcano raises a cone of basalt out of the ground and knocks the trees on it over',
    peak > 18 && basalt > 1000 && tree.state !== TREE_STANDING,
    `the rim stands ${(peak - 11).toFixed(1)} blocks high, ${basalt} cells of basalt, the tree ${tree.state === TREE_STANDING ? 'still stands' : 'fell'}`);
  let bombs = 0, lava = 0, flank = 0;
  watch(w, sim, 30 * 29, seen, () => {
    bombs = Math.max(bombs, sim.physics.bodies.filter((b) => b.kind === 1).length);
    if (w.tick % 15) return;
    let n = 0, out = 0;
    for (let i = 0; i < VOLUME; i++) {
      if (w.mat[i] !== M.LAVA) continue;
      n++;
      if (Math.hypot((i & 127) + 0.5 - 64.5, ((i >> 7) & 127) + 0.5 - 64.5) > 6) out++;
    }
    lava = Math.max(lava, n);
    flank = Math.max(flank, out);
  });
  let source = 0, glowing = false;
  for (let i = 0; i < VOLUME; i++) if (w.mat[i] === M.LAVA && (w.flags[i] & F_SOURCE)) { source++; glowing = w.mat[i + LAYER] === M.AIR; }
  check('it erupts: a lava lake brims over the crater and runs down the flanks, and glowing bombs fly',
    (seen['disc:volcano'] ?? 0) === 1 && lava > 30 && flank >= 5 && bombs >= 2,
    `up to ${lava} cells of lava, ${flank} of them down the flanks, up to ${bombs} rocks in the air`);
  check('then it calms down, with a glowing lava pocket left smoking in its crater',
    sim.powers.list.length === 0 && source === 1 && glowing && sim.vents.length === vents0 + 1,
    `${source} lava pocket${glowing ? ' open to the sky' : ' (buried)'}, ${sim.vents.length - vents0} new smoke vent`);
}

// 25. The journal: each discovery is reported once per world, when it really happens
{
  const w = new World();
  w.clear();
  for (let k = 0; k < 120; k++) w.event({ t: 'puff', x: 0, y: 0, z: 0 }); // the event list is full
  w.discover('glass', 1, 2, 3);
  w.discover('glass', 1, 2, 3);
  for (let k = 0; k < 3; k++) w.discover('frozen-lake', 0, 0, 0, 4);
  const early = w.events.filter((e) => e.t === 'disc').length;
  w.discover('frozen-lake', 0, 0, 0, 4);
  w.discover('frozen-lake', 0, 0, 0, 4);
  const discs = w.events.filter((e) => e.t === 'disc').map((e) => e.d).join(', ');
  w.clear();
  w.events.length = 0;
  w.discover('glass', 0, 0, 0);
  check('a discovery is reported once per world, the n-th time it happens, even when the event list is full',
    early === 1 && discs === 'glass, frozen-lake' && w.events.length === 1, `before the 4th freeze ${early} report, then: ${discs}; after clearing the world glass counts again: ${w.events.length === 1}`);
}
{
  // five trees ablaze at once make a forest fire (four don't)
  const { w, sim } = fresh();
  slab(w, 10, M.GRASS);
  sim.trees.set([0, 1, 2, 3, 4, 5].map((k) => ({ id: k + 1, x: 34.5 + k * 12, y: 10.85, z: 64.5, h: 7, kind: 0, seed: k })));
  const light = (k: number) => { const t = sim.trees.list[k]; t.onFire = true; t.state = TREE_BURNING; };
  for (let k = 0; k < 4; k++) light(k);
  run(w, sim, 20);
  const four = w.found.has('forest-fire');
  light(4);
  run(w, sim, 20);
  foundIn.forestFire = !four && w.found.has('forest-fire');
}
const yes = (ks: string[]) => ks.map((k) => `${k} ${foundIn[k] ? 'yes' : 'NO'}`).join(', ');
check('journal: quenched lava makes obsidian, hot sand glass, fired clay brick', foundIn.obsidian && foundIn.glass && foundIn.brick, yes(['obsidian', 'glass', 'brick']));
check('journal: a gunpowder trail is one chain reaction, bursting rockets are fireworks, a cave grows a crystal garden',
  foundIn.chain && foundIn.chainOnce && foundIn.fireworks && foundIn.crystal, yes(['chain', 'chainOnce', 'fireworks', 'crystal']));
check('journal: a winter lake freezes over, a seed sprouts, and a crumbled snag sends up a phoenix tree',
  foundIn.frozenLake && foundIn.sprout && foundIn.phoenix, yes(['frozenLake', 'sprout', 'phoenix']));
check('journal: five trees burning at once are a forest fire', foundIn.forestFire, yes(['forestFire']));
{
  // walk mode: Add piles sand around you but never into the cells you stand in
  const addAt = (body?: [number, number, number]) => {
    const { w, sim } = fresh();
    slab(w, 10, M.GRASS);
    for (let k = 0; k < 6; k++) applyTool(sim, { tool: 'add', mat: M.SAND, x: 65, y: 10, z: 64, nx: 0, ny: 1, nz: 0, r: 2.5, body });
    let inside = 0;
    for (let y = 11; y < 15; y++) if (w.mat[idx(64, y, 64)] !== M.AIR) inside++;
    return { inside, sand: count(w, M.SAND) };
  };
  const free = addAt(), walking = addAt([64.5, 11, 64.5]);
  check('walk mode: Add piles sand around you but leaves the cells you stand in empty', free.inside > 0 && walking.inside === 0 && walking.sand > 30,
    `without a body ${free.inside} cells of the column filled; walking: ${walking.inside} filled, ${walking.sand} sand cells around you`);
}

console.log(failed ? `\n${failed} test(s) failed` : '\nAll simulation tests passed');
process.exit(failed ? 1 : 0);
