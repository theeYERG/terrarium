/// <reference lib="webworker" />
// Simulation worker: owns the world, runs the fixed 30 Hz tick, meshes dirty chunks
// (surface nets), keeps the physics colliders in sync, and streams meshes, rigid bodies,
// droplets, gas particles, trees, events and light clusters to the main thread.

import type { ClimateSave } from './climate.ts';
import { BASE_TPS, CHUNKS, CX, CZ, LAYER, SX, SY, SZ } from './constants.ts';
import { GAS_FIRE } from './gas.ts';
import { DESERT } from './biomes.ts';
import { generateIsland, type DecorSpec, type IslandInfo } from './generate.ts';
import { M } from './materials.ts';
import { meshChunk, type ChunkMesh } from './mesher.ts';
import { initPhysics } from './physics.ts';
import type { ToMain, ToolApply, ToWorker } from './protocol.ts';
import { Simulator } from './simulate.ts';
import { decodeWorld, encodeWorld } from './snapshot.ts';
import { applyTool } from './tools.ts';
import { TREE_BURNING, type TreeState } from './trees.ts';
import type { Animal } from './animals.ts';
import { World } from './world.ts';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const world = new World();
let sim: Simulator | null = null;
let decor: DecorSpec[] = [];

let paused = false;
let speed = 1;
let acc = 0;
let last = performance.now();
let ready = false;
let stepOnce = false;
const tools: ToolApply[] = [];
const undo: Uint8Array[] = [];
const MAX_UNDO = 20;
/** the most decorations an island keeps (Grow adds flowers until it's this full) */
const MAX_DECOR = 2600;
const pending: ToWorker[] = [];

const lavaCount = new Float32Array(CHUNKS);
const lavaPos = new Float32Array(CHUNKS * 3);

let tickMsAvg = 0, meshMsAvg = 0, liquidMsAvg = 0, physMsAvg = 0, ticksThisSecond = 0, tps = 0, secondStart = performance.now();

function post(msg: ToMain, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

function transferables(list: ChunkMesh[]): Transferable[] {
  const t: Transferable[] = [];
  for (const m of list) {
    t.push(m.mats.buffer, m.fills.buffer);
    if (m.terrain) t.push(m.terrain.pos.buffer, m.terrain.nrm.buffer, m.terrain.col.buffer, m.terrain.col0.buffer, m.terrain.tchg.buffer, m.terrain.aux.buffer);
    if (m.liquid) t.push(m.liquid.pos.buffer, m.liquid.nrm.buffer, m.liquid.aux.buffer);
  }
  return t;
}

function record(m: ChunkMesh) {
  lavaCount[m.c] = m.lava;
  lavaPos[m.c * 3] = m.lavaPos[0];
  lavaPos[m.c * 3 + 1] = m.lavaPos[1];
  lavaPos[m.c * 3 + 2] = m.lavaPos[2];
  if (m.hasTerrain) sim!.physics.setTerrain(m.c, m.collider);
  m.collider = null; // stays in the worker
}

function warmUp(ticks: number) {
  for (let k = 0; k < ticks; k++) {
    if (k % 30 === 0) {
      // keep colliders current so settling grains have something to land on
      for (let c = 0; c < CHUNKS; c++) if (world.dirty[c] & 1) { world.dirty[c] = 0; record(meshChunk(world, c)); }
      post({ t: 'progress', p: 0.25 + 0.25 * (k / ticks), label: 'Letting the water settle…' });
    }
    sim!.step();
  }
  world.events.length = 0;
  world.found.clear();
}

function meshAll(label: string) {
  world.dirty.fill(0);
  let batch: ChunkMesh[] = [];
  for (let c = 0; c < CHUNKS; c++) {
    const m = meshChunk(world, c);
    record(m);
    batch.push(m);
    if (batch.length >= 32 || c === CHUNKS - 1) {
      post({ t: 'chunks', list: batch, full: true }, transferables(batch));
      post({ t: 'progress', p: 0.5 + 0.5 * ((c + 1) / CHUNKS), label });
      batch = [];
    }
  }
}

function meshDirty(budgetMs: number) {
  const t0 = performance.now();
  const list: ChunkMesh[] = [];
  const start = (world.tick * 37) % CHUNKS;
  // terrain edits first (that's what the player is looking at), then liquid surfaces
  outer: for (const want of [1, 2]) {
    for (let k = 0; k < CHUNKS; k++) {
      const c = (start + k) % CHUNKS;
      const d = world.dirty[c];
      if (!(d & want)) continue;
      world.dirty[c] = 0;
      const m = meshChunk(world, c, (d & 1) !== 0);
      record(m);
      list.push(m);
      if (performance.now() - t0 > budgetMs) break outer;
    }
  }
  if (list.length) {
    post({ t: 'chunks', list, full: false }, transferables(list));
    meshMsAvg = meshMsAvg * 0.9 + (performance.now() - t0) * 0.1;
  }
}

function lightClusters(): { lights: number[]; fire: number } {
  const s = sim!;
  // bin fire particles per chunk
  const fire = new Float32Array(CHUNKS);
  const fx = new Float32Array(CHUNKS), fy = new Float32Array(CHUNKS), fz = new Float32Array(CHUNKS);
  const g = s.gas;
  let total = 0;
  for (let k = 0; k < g.n; k++) {
    if (g.type[k] !== GAS_FIRE) continue;
    const x = g.x[k], y = g.y[k], z = g.z[k];
    if (x < 0 || y < 0 || z < 0 || x >= SX || y >= SY || z >= SZ) continue;
    const c = (x >> 4) + (z >> 4) * CX + (y >> 4) * CX * CZ;
    fire[c]++; fx[c] += x; fy[c] += y; fz[c] += z;
    total++;
  }
  const scores: [number, number][] = [];
  for (let c = 0; c < CHUNKS; c++) {
    const sc = lavaCount[c] * 0.3 + fire[c] * 0.9;
    if (sc >= 4) scores.push([sc, c]);
  }
  scores.sort((a, b) => b[0] - a[0]);
  const lights: number[] = [];
  for (let k = 0; k < Math.min(6, scores.length); k++) {
    const c = scores[k][1];
    const f = fire[c];
    if (f > 0 && f * 0.9 >= lavaCount[c] * 0.3) lights.push(fx[c] / f, fy[c] / f + 0.5, fz[c] / f, Math.min(1, scores[k][0] / 60), 1);
    else lights.push(lavaPos[c * 3], lavaPos[c * 3 + 1], lavaPos[c * 3 + 2], Math.min(1, scores[k][0] / 80), 0);
  }
  for (const t of s.trees.list) if (t.state === TREE_BURNING && lights.length < 6 * 5) lights.push(t.x, t.y + t.h * 0.6, t.z, 0.6, 1);
  return { lights, fire: total };
}

function postFrame() {
  const s = sim!;
  const bodies = s.physics.pack();
  const drops = s.liquids.pack();
  const gas = s.gas.pack();
  const trees = s.trees.pack();
  const animals = s.animals.pack();
  const powers = s.powers.pack();
  // flowers the Grow power made are part of the island now (they're saved with it)
  const newDecor = s.powers.newDecor.splice(0, s.powers.newDecor.length);
  if (newDecor.length) decor.push(...newDecor);
  const newChunks = s.physics.newChunks.splice(0, s.physics.newChunks.length);
  const { lights, fire } = lightClusters();
  const events = world.events.splice(0, world.events.length);
  post({
    t: 'frame', tick: world.tick, bodies, drops, gas, trees, animals, powers, decor: newDecor, newChunks, events, lights, climate: s.climate.pack(), simTime: world.time,
    stats: {
      tps, tickMs: tickMsAvg, meshMs: meshMsAvg, liquidMs: liquidMsAvg, physicsMs: physMsAvg,
      awake: s.stats.awake, heated: s.stats.heated, bodies: s.physics.bodies.length, drops: s.liquids.n,
      gas: s.gas.n, fire, flow: s.liquids.activity,
    },
  }, [bodies.buffer, drops.buffer, gas.buffer, trees.buffer, animals.buffer, powers.buffer]);
}

function extras() {
  return JSON.stringify({ trees: sim!.trees.list, animals: sim!.animals.list, decor, biome: world.biome, vents: sim!.vents, climate: sim!.climate.save() });
}

/** keepClock: an undo keeps the current time of year and weather (a loaded save brings its own) */
function restoreExtras(json: string | null, keepClock = false) {
  try {
    const e = JSON.parse(json || '{}') as { trees?: TreeState[]; animals?: Animal[]; decor?: DecorSpec[]; biome?: number; vents?: number[][]; climate?: Partial<ClimateSave> };
    sim!.trees.restore(e.trees ?? []);
    // saves from before the animals arrived get the biome's animals
    if (e.animals) sim!.animals.restore(e.animals);
    else if (!keepClock) sim!.animals.populate(e.biome ?? 0);
    decor = e.decor ?? [];
    // older saves have no biome: they were all meadows
    world.setBiome(e.biome ?? 0);
    sim!.vents = e.vents ?? [];
    sim!.climate.restore(e.climate, keepClock);
  } catch {
    sim!.trees.restore([]);
    sim!.animals.restore([]);
    decor = [];
    sim!.vents = [];
    sim!.climate.restore(undefined, keepClock);
  }
}

function pushUndo() {
  undo.push(encodeWorld(world, extras()));
  if (undo.length > MAX_UNDO) undo.shift();
  post({ t: 'undoState', depth: undo.length });
}

function flatSlab() {
  world.clear();
  const desert = world.biome === DESERT;
  const cx = SX / 2, cz = SZ / 2;
  for (let z = 0; z < SZ; z++) for (let x = 0; x < SX; x++) {
    const d = Math.hypot(x - cx, z - cz);
    if (d > 45) continue;
    const bottom = 30 - (6 + (1 - d / 45) * 10);
    const top = 32.6 - Math.max(0, d - 42) * 0.8;
    for (let y = Math.floor(bottom) - 1; y <= 33; y++) {
      const f = Math.max(0, Math.min(1, 0.5 + Math.min(top - (y + 0.5), (y + 0.5) - bottom)));
      if (f < 0.06) continue;
      const i = x + z * SX + y * LAYER;
      world.mat[i] = desert ? (y >= 31 ? M.SAND : M.SANDSTONE) : y >= 32 ? M.GRASS : y >= 30 ? M.DIRT : M.STONE;
      world.fill[i] = Math.round(f * 255);
    }
  }
  world.markAllDirty();
  sim!.trees.set([]);
  sim!.animals.restore([]);
  sim!.vents = [];
  decor = [];
  sim!.climate.islandReady();
}

function resetAfterJump() {
  sim!.resetDynamics();
  world.found.clear();
}

/** Restore a snapshot and remesh only the chunks that actually differ (undo is usually local). */
function restore(data: Uint8Array): string | null {
  const oldMat = world.mat.slice(), oldFill = world.fill.slice(), oldMass = world.mass.slice();
  const extra = decodeWorld(world, data);
  if (extra === null) return null;
  world.dirty.fill(0);
  for (let c = 0; c < CHUNKS; c++) {
    const ox = (c % CX) * 16, oz = (Math.floor(c / CX) % CZ) * 16, oy = Math.floor(c / (CX * CZ)) * 16;
    let changed = false;
    for (let y = oy; y < oy + 16 && !changed; y++) for (let z = oz; z < oz + 16 && !changed; z++) {
      const row = ox + z * SX + y * LAYER;
      for (let i = row; i < row + 16; i++) {
        if (world.mat[i] !== oldMat[i] || world.fill[i] !== oldFill[i] || Math.abs(world.mass[i] - oldMass[i]) > 0.002) { changed = true; break; }
      }
    }
    if (changed) {
      // neighbours read one cell across the border, so refresh them too
      world.dirty[c] = 3;
      const cx = c % CX, cz = Math.floor(c / CX) % CZ, cy = Math.floor(c / (CX * CZ));
      for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const nx = cx + dx, ny = cy + dy, nz = cz + dz;
        if (nx < 0 || ny < 0 || nz < 0 || nx >= CX || ny >= 4 || nz >= CZ) continue;
        world.dirty[nx + nz * CX + ny * CX * CZ] |= 3;
      }
    }
  }
  return extra;
}

let frameCounter = 0;
function loop() {
  const t0 = performance.now();
  const dt = t0 - last;
  last = t0;
  if (ready && sim) {
    const changed = tools.length > 0;
    sim.powers.decorRoom = MAX_DECOR - decor.length;
    while (tools.length) applyTool(sim, tools.shift()!);
    for (const text of sim.powers.toasts.splice(0)) post({ t: 'toast', text });
    if (!paused) acc = Math.min(3, acc + (dt / 1000) * BASE_TPS * speed);
    let ticks = 0;
    while ((acc >= 1 && ticks < 3) || stepOnce) {
      sim.step();
      tickMsAvg = tickMsAvg * 0.9 + sim.stats.tickMs * 0.1;
      liquidMsAvg = liquidMsAvg * 0.9 + sim.stats.liquidMs * 0.1;
      physMsAvg = physMsAvg * 0.9 + sim.stats.physicsMs * 0.1;
      if (!stepOnce) acc -= 1;
      stepOnce = false;
      ticks++;
      ticksThisSecond++;
      if (performance.now() - t0 > 28) { acc = Math.min(acc, 1); break; }
    }
    if (t0 - secondStart >= 1000) {
      tps = (ticksThisSecond * 1000) / (t0 - secondStart);
      ticksThisSecond = 0;
      secondStart = t0;
    }
    if (ticks > 0 || changed) meshDirty(Math.max(7, 22 - (performance.now() - t0)));
    frameCounter++;
    if (ticks > 0 || changed || frameCounter % 6 === 0) postFrame();
  }
  const elapsed = performance.now() - t0;
  setTimeout(loop, Math.max(1, 15 - elapsed));
}

function handle(msg: ToWorker) {
  const s = sim!;
  switch (msg.t) {
    case 'init': {
      post({ t: 'progress', p: 0.08, label: 'Raising the island…' });
      let restored = msg.save ? decodeWorld(world, msg.save) : null;
      let info = null;
      if (restored !== null) restoreExtras(restored);
      else {
        const isl = generateIsland(world, msg.seed, msg.biome);
        s.climate.islandReady();
        s.trees.set(isl.trees);
        s.vents = isl.vents;
        decor = isl.decor;
        info = isl;
        warmUp(240);
        s.animals.populate(world.biome);
        restored = null;
      }
      post({ t: 'progress', p: 0.5, label: 'Shaping the terrain…' });
      meshAll('Shaping the terrain…');
      ready = true;
      post({ t: 'ready', seed: world.seed, biome: world.biome, info: info ? strip(info) : null, decor });
      break;
    }
    case 'regen': {
      pushUndo();
      s.resetDynamics();
      const isl = generateIsland(world, msg.seed, msg.biome);
      s.climate.islandReady();
      s.trees.set(isl.trees);
      s.vents = isl.vents;
      decor = isl.decor;
      warmUp(240);
      s.animals.populate(world.biome);
      meshAll('Regenerating…');
      post({ t: 'ready', seed: world.seed, biome: world.biome, info: strip(isl), decor });
      break;
    }
    case 'clear':
      pushUndo();
      s.resetDynamics();
      flatSlab();
      post({ t: 'ready', seed: world.seed, biome: world.biome, info: null, decor });
      break;
    case 'tool':
      tools.push(msg.a);
      break;
    case 'snapshot':
      pushUndo();
      break;
    case 'undo': {
      const snap = undo.pop();
      if (snap) {
        restoreExtras(restore(snap), true);
        resetAfterJump();
        meshDirty(400); // show the restored chunks right away
        post({ t: 'ready', seed: world.seed, biome: world.biome, info: null, decor });
        post({ t: 'toast', text: `Undo (${undo.length} left)` });
      } else post({ t: 'toast', text: 'Nothing to undo' });
      post({ t: 'undoState', depth: undo.length });
      break;
    }
    case 'pause': paused = msg.v; break;
    case 'speed': speed = msg.v; break;
    case 'step': stepOnce = true; break;
    case 'inspect': {
      const { x, y, z } = msg;
      if (x >= 0 && y >= 0 && z >= 0 && x < SX && y < SY && z < SZ) {
        const i = x + z * SX + y * LAYER;
        post({ t: 'inspect', mat: world.mat[i], temp: world.temp[i], life: world.life[i], x, y, z, amount: world.mat[i] === M.AIR ? 0 : (world.fill[i] / 255 || world.mass[i]) });
      }
      break;
    }
    case 'save': {
      const data = encodeWorld(world, extras());
      post({ t: 'saved', data }, [data.buffer]);
      break;
    }
    case 'load': {
      pushUndo();
      const ex = restore(msg.data);
      if (ex === null) post({ t: 'toast', text: 'Save file is damaged' });
      else { restoreExtras(ex); resetAfterJump(); meshDirty(400); post({ t: 'ready', seed: world.seed, biome: world.biome, info: null, decor }); }
      break;
    }
    case 'climate':
      s.climate.set(msg);
      break;
    case 'daylight':
      s.animals.daylight = msg.v;
      break;
    case 'bench': {
      const t = performance.now();
      for (let k = 0; k < msg.ticks; k++) s.step();
      post({ t: 'toast', text: `bench ${msg.ticks} ticks: ${((performance.now() - t) / msg.ticks).toFixed(2)} ms/tick` });
      break;
    }
  }
}

function strip(i: IslandInfo) {
  return { biome: i.biome, vents: i.vents, center: i.center, lake: i.lake, mountain: i.mountain, waterfall: i.waterfall, cave: i.cave };
}

ctx.onmessage = (ev: MessageEvent<ToWorker>) => {
  if (!sim) pending.push(ev.data);
  else handle(ev.data);
};

initPhysics().then(() => {
  sim = new Simulator(world);
  sim.climate.enabled = true;
  for (const m of pending.splice(0)) handle(m);
  loop();
});
