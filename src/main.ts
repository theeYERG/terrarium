// Terrarium – entry point. Wires the simulation worker, renderer, camera, input, UI and audio.

import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { Sound } from './audio/sound.ts';
import { CameraRig } from './camera.ts';
import { brushRadius, ToolInput, type ToolState } from './input.ts';
import { BrushPreview } from './render/brush.ts';
import { AnimalRenderer } from './render/animals.ts';
import { Creatures } from './render/creatures.ts';
import { BodyRenderer, DropRenderer, GasRenderer, TickClock } from './render/dynamics.ts';
import { GlowLights, Particles } from './render/effects.ts';
import { DecorRenderer, TreeRenderer } from './render/flora.ts';
import { PowerRenderer } from './render/powers.ts';
import { setWaterBiome, terrainUniforms, TerrainManager } from './render/terrain.ts';
import { PostFX } from './render/post.ts';
import { SkyRig } from './render/sky.ts';
import { readClimate, WeatherFX } from './render/weather.ts';
import { M, MATERIALS, State, T_STATE } from './sim/materials.ts';
import { BIOME_INFO, BIOMES, biomeIndex } from './sim/biomes.ts';
import type { FrameStats, IslandMsgInfo, ToMain, ToolApply, ToolName, ToWorker } from './sim/protocol.ts';
import type { Discovery } from './ui/journal.ts';
import { PhotoMode } from './ui/photo.ts';
import { LOGO, POWERS, SEASON_LABELS, TOOLS, UI, WEATHER_LABELS } from './ui/ui.ts';
import { Walker } from './walk.ts';
import './ui/styles.css';

const SPEEDS = [0.25, 0.5, 1, 2, 4];
const SAVE_KEY = 'terrarium-save-v2';
const DEFAULT_SEED = 20261125;

// ───────────────────────────── renderer + scene ─────────────────────────────
const canvas = document.getElementById('view') as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false });
const maxPixelRatio = Math.min(window.devicePixelRatio || 1, 1.75);
let pixelRatio = maxPixelRatio;
renderer.setPixelRatio(pixelRatio);
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.5;

const chunks = new TerrainManager();
scene.add(chunks.group);
const center = new THREE.Vector3(64, 30, 64);
const sky = new SkyRig(scene, center);
const gas = new GasRenderer(scene);
const particles = new Particles(scene, gas.uniforms);
const bodies = new BodyRenderer(scene);
const drops = new DropRenderer(scene);
const trees = new TreeRenderer(scene);
const decor = new DecorRenderer(scene, chunks);
const glow = new GlowLights(scene);
const brush = new BrushPreview(scene);
const weather = new WeatherFX(scene, center);
/** the top of the ground (solid or liquid) in a column, -1 over the void */
function groundAt(x: number, z: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  if (ix < 0 || iz < 0 || ix >= 128 || iz >= 128) return -1;
  for (let y = 63; y >= 0; y--) {
    const m = chunks.matAt(ix, y, iz);
    if (m !== M.AIR && T_STATE[m] !== State.GAS) return y + 1;
  }
  return -1;
}
const creatures = new Creatures(scene, groundAt);
const animals = new AnimalRenderer(scene);
const powerView = new PowerRenderer(scene, particles, groundAt);
/** the latest season + weather from the worker */
let climate = readClimate(undefined);
const clock = new TickClock();
let simTime = 0;
let lastTrees: Float32Array = new Float32Array(0);

const rig = new CameraRig(canvas, (x, y, z) => chunks.solidAt(x, y, z));
const post = new PostFX(renderer, scene, rig.camera);

// ───────────────────────────── worker ─────────────────────────────
const worker = new Worker(new URL('./sim/worker.ts', import.meta.url), { type: 'module' });
const send = (msg: ToWorker, transfer: Transferable[] = []) => worker.postMessage(msg, transfer);

// ───────────────────────────── state ─────────────────────────────
const state: ToolState = { tool: 'add', mat: M.SAND, brush: 3 };
let paused = false;
let speedIdx = 2;
let showFps = false;
let seed = DEFAULT_SEED;
let started = false;
let worldReady = false;
let undoDepth = 0;
let islandInfo: IslandMsgInfo | null = null;
let biome = 0;
let framedOnce = false;

/** Put the camera on the lake side so the waterfall and the peak are both in view. */
function frameIsland() {
  if (!islandInfo) return;
  const [lx, , lz] = islandInfo.lake;
  const dir = new THREE.Vector3(lx - 64, 0, lz - 64).normalize();
  // swing a bit to the side so the lake isn't hidden behind its own rim
  dir.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.55);
  rig.setView(64 + dir.x * 150, 30 + 78, 64 + dir.z * 150, 64, 30, 64);
}
const sound = new Sound();
const stats: FrameStats = { tps: 0, tickMs: 0, meshMs: 0, liquidMs: 0, physicsMs: 0, awake: 0, heated: 0, bodies: 0, drops: 0, gas: 0, fire: 0, flow: 0 };
let inspectInfo: { mat: number; temp: number; x: number; y: number; z: number } | null = null;
let lastInspectSend = 0;
let screenX = 0, screenY = 0;
let wantShot = false;

const ui = new UI({
  setTool(t) { state.tool = t; ui.showTool(t); sound.click(); },
  setMat(m) {
    state.mat = m;
    ui.showMat(m);
    if (state.tool !== 'add' && state.tool !== 'pour') { state.tool = 'add'; ui.showTool('add'); }
    sound.click();
  },
  brush(d) { state.brush = Math.max(1, Math.min(9, state.brush + d)); ui.showBrush(state.brush); },
  togglePause() {
    paused = !paused;
    send({ t: 'pause', v: paused });
    ui.showPaused(paused);
    ui.toast(paused ? 'Paused' : 'Running');
  },
  cycleSpeed(dir) {
    speedIdx = Math.max(0, Math.min(SPEEDS.length - 1, speedIdx + dir));
    send({ t: 'speed', v: SPEEDS[speedIdx] });
    ui.showSpeed(SPEEDS[speedIdx]);
  },
  step() { if (!paused) this.togglePause(); send({ t: 'step' }); },
  undo() { send({ t: 'undo' }); },
  regen(s, b) {
    seed = s ?? Math.floor(Math.random() * 1e9);
    if (b !== undefined) biome = b;
    ui.setSeed(seed);
    ui.setBiome(biome);
    ui.toast(`Raising a ${BIOME_INFO[biome].name.toLowerCase()} island (${seed})…`);
    send({ t: 'regen', seed, biome });
  },
  clear() { send({ t: 'clear' }); ui.toast('Cleared to a flat slab (Ctrl+Z to undo)'); },
  save() { send({ t: 'save' }); },
  load() {
    const s = localStorage.getItem(SAVE_KEY);
    if (!s) { ui.toast('No saved world yet'); return; }
    const data = base64ToBytes(s);
    send({ t: 'load', data }, [data.buffer]);
    ui.toast('World loaded');
  },
  screenshot() {
    wantShot = true;
    if (photo.active) journal.find('photographer');
  },
  cinematic() {
    if (walker.active) setWalk(false);
    rig.setCinematic(!rig.cinematic);
    ui.showCinematic(rig.cinematic);
    if (rig.cinematic) ui.toast('Cinematic camera · press V or Esc to exit');
  },
  toggleFps() { showFps = !showFps; ui.showFps(showFps); },
  toggleMute() {
    sound.start();
    sound.setMuted(!sound.muted);
    ui.showMuted(sound.muted);
    ui.toast(sound.muted ? 'Sound off' : 'Sound on');
  },
  setTiltShift(on) { post.tiltShift = on; },
  photo(on) { photo.toggle(on); },
  tuckPhoto() { photo.tuck(); },
  walk(on) { setWalk(on ?? !walker.active); },
  setMusic(on) {
    sound.setMusic(on);
    ui.toast(on ? 'Music on' : 'Music off');
  },
  setDayCycle(on) { sky.running = on; },
  setTime(t) { sky.time = t; },
  setDayLength(s) { sky.dayLength = s; },
  setBloom(on) { post.bloom.enabled = on; },
  setShadows(on) { sky.sun.castShadow = on; },
  setWeather(w) {
    send({ t: 'climate', weather: w });
    ui.toast(w < 0 ? 'The weather will change by itself' : `Weather: ${WEATHER_LABELS[w]}`);
  },
  setSeason(s) {
    send({ t: 'climate', season: s });
    ui.toast(s < 0 ? 'The seasons turn again' : `Holding ${SEASON_LABELS[s].toLowerCase()}`);
  },
  setYearLength(s) { send({ t: 'climate', yearLength: s }); },
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && rig.cinematic) { rig.setCinematic(false); ui.showCinematic(false); }
});

// ───────────────────────────── the journal ─────────────────────────────
const journal = ui.journal;
/** discoveries made behind the title screen wait for it to go */
const pendingFinds: [Discovery, boolean][] = [];
journal.onFind = (d, first) => {
  if (!started) { pendingFinds.push([d, first]); return; }
  ui.discovery(d, first);
  sound.chime();
};

// ───────────────────────────── photo mode ─────────────────────────────
let photoSunRan = true;
const photo = new PhotoMode(document.body, {
  enter() {
    if (walker.active) setWalk(false);
    if (rig.cinematic) { rig.setCinematic(false); ui.showCinematic(false); }
    // the sun holds still while you frame the shot; drag with either button to swing the camera
    photoSunRan = sky.running;
    sky.running = false;
    input.blocked = true;
    rig.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
    rig.controls.touches.ONE = THREE.TOUCH.ROTATE;
    ui.showPhoto(true);
  },
  exit() {
    sky.running = photoSunRan;
    input.blocked = false;
    rig.controls.mouseButtons.LEFT = null as unknown as THREE.MOUSE;
    rig.controls.touches.ONE = null as unknown as THREE.TOUCH;
    ui.showPhoto(false);
  },
  capture() {
    wantShot = true;
    journal.find('photographer');
  },
  getTime: () => sky.time,
  setTime(t) { sky.time = t; },
  setLook(o) { Object.assign(post.look, o); },
  getTilt: () => post.tiltShift,
  setTilt(on) { post.tiltShift = on; ui.syncTilt(on); },
});

ui.showTool(state.tool);
ui.showMat(state.mat);
ui.showBrush(state.brush);
ui.showPaused(false);
ui.showSpeed(1);
ui.showMuted(sound.muted);
ui.setMusic(sound.musicOn);
ui.setSeed(seed);
document.getElementById('title-logo')!.innerHTML = LOGO;
if (matchMedia('(pointer: coarse)').matches) document.getElementById('hint')!.textContent = 'One finger to use a tool · two fingers to orbit and zoom';

// ───────────────────────────── input ─────────────────────────────
const input = new ToolInput(canvas, rig, chunks.mats, chunks.fills, state);
input.onStrokeStart = () => {
  if (state.tool !== 'inspect') send({ t: 'snapshot' });
};
/** which way the camera is from a spot (meteors fly in from beyond it, so you see them coming) */
function viewFrom(x: number, z: number): number {
  const c = rig.camera.position;
  return Math.atan2(c.z - (z + 0.5), c.x - (x + 0.5));
}
input.onApply = (a: ToolApply) => {
  a.view = viewFrom(a.x, a.z);
  send({ t: 'tool', a });
  feedback(a);
};
input.onBrushChange = (d) => { state.brush = Math.max(1, Math.min(9, state.brush + d)); ui.showBrush(state.brush); };
canvas.addEventListener('pointerdown', () => {
  sound.start();
  // walking without the mouse caught (it was refused, say): a click catches it
  if (walker.active && !walker.locked) walker.lock();
});
/** walk mode: the wheel steps through the tools and powers (not Inspect) */
const CYCLE: ToolName[] = [...TOOLS, ...POWERS].map((t) => t.id).filter((t) => t !== 'inspect');
input.onToolCycle = (dir) => {
  const i = Math.max(0, CYCLE.indexOf(state.tool));
  state.tool = CYCLE[(i + dir + CYCLE.length) % CYCLE.length];
  ui.showTool(state.tool);
  sound.click();
};

// ───────────────────────────── walk mode ─────────────────────────────
const walker = new Walker(canvas, rig.camera, { mats: chunks.mats, fills: chunks.fills });
input.body = walker.pos;
walker.onLeave = () => setWalk(false);
walker.onEvent = (what) => {
  if (what === 'swim') { journal.find('swimmer'); sound.splash(); }
  else if (what === 'summit') journal.find('summit');
  else if (what === 'fell') ui.toast('You fell off the island! Back on solid ground');
  else if (what === 'hot') { ui.toast('Ouch! Lava'); sound.sizzle(); }
  else if (what === 'acid') { ui.toast('Ouch! Acid'); sound.sizzle(); }
  else if (what === 'cold') { ui.toast('Brrr! Liquid nitrogen'); sound.cool(); }
};
/** set off on foot where the camera looks, or come back to the orbit camera just behind where you stood */
function setWalk(on: boolean) {
  if (on === walker.active) return;
  if (on) {
    if (!started || !worldReady) return;
    if (photo.active) photo.toggle(false);
    if (rig.cinematic) { rig.setCinematic(false); ui.showCinematic(false); }
    const c = rig.camera.position, t = rig.controls.target;
    walker.enter(t.x, t.z, Math.atan2(-(t.x - c.x), -(t.z - c.z)));
    rig.controls.enabled = false;
    input.walking = true;
    ui.showWalk(true);
  } else {
    const p = walker.pos.clone(), f = walker.forward;
    walker.leave();
    rig.controls.enabled = true;
    input.walking = false;
    ui.showWalk(false);
    const len = Math.hypot(f.x, f.z) || 1;
    rig.setView(p.x - (f.x / len) * 34, p.y + 24, p.z - (f.z / len) * 34, p.x, p.y + 1, p.z);
  }
  resize();
}
canvas.addEventListener('pointermove', (e) => { screenX = e.clientX; screenY = e.clientY; });

function feedback(a: ToolApply) {
  const st = T_STATE[a.mat];
  switch (a.tool) {
    case 'add': {
      sound.place(st === State.LIQUID);
      if (st === State.SOLID || st === State.POWDER) particles.dust(a.x + 0.5 + a.nx, a.y + 0.5 + a.ny, a.z + 0.5 + a.nz, a.mat);
      break;
    }
    case 'erase': case 'dig': {
      sound.dig();
      const m = chunks.matAt(a.x, a.y, a.z);
      if (m && Math.random() < 0.6) particles.dust(a.x + 0.5, a.y + 0.5, a.z + 0.5, m);
      break;
    }
    case 'heat': sound.heat(); break;
    case 'cool': sound.cool(); break;
    case 'pour': if (st === State.LIQUID) sound.place(true); break;
    case 'sculpt': {
      sound.sculpt(!!a.alt);
      const m = chunks.matAt(a.x, a.y, a.z);
      if (m && Math.random() < 0.35) particles.dust(a.x + 0.5, a.y + 1, a.z + 0.5, m);
      break;
    }
    case 'grow': sound.grow(); break;
  }
}

// ───────────────────────────── worker messages ─────────────────────────────
const loadBar = document.getElementById('load-bar') as HTMLElement;
const loadLabel = document.getElementById('load-label') as HTMLElement;
const enterBtn = document.getElementById('enter') as HTMLButtonElement;

worker.onmessage = (ev: MessageEvent<ToMain>) => {
  const msg = ev.data;
  switch (msg.t) {
    case 'progress':
      if (!started) {
        loadBar.style.width = `${Math.round(msg.p * 100)}%`;
        loadLabel.textContent = msg.label;
      }
      break;
    case 'ready':
      worldReady = true;
      seed = msg.seed;
      biome = msg.biome;
      ui.setBiome(biome);
      sky.setBiome(biome, !started);
      setWaterBiome(biome);
      if (msg.info) {
        islandInfo = msg.info;
        // the address bar always links to the island on screen
        history.replaceState(null, '', `?seed=${seed}&biome=${BIOMES[biome]}`);
      }
      if (!framedOnce) { frameIsland(); framedOnce = true; }
      journal.seeBiome(biome);
      ui.setSeed(seed);
      decor.set(msg.decor);
      creatures.reset(biome, decor.spots(2));
      animals.setBiome(biome);
      powerView.setBiome(biome);
      if (!started) {
        loadBar.style.width = '100%';
        loadLabel.textContent = 'Ready';
        enterBtn.classList.add('ready');
      } else if (msg.info) {
        ui.toast(`${BIOME_INFO[biome].name} island ready`);
      }
      break;
    case 'chunks':
      chunks.receive(msg.list);
      if (msg.full) chunks.flush(0, true);
      break;
    case 'frame':
      clock.arrived();
      simTime = msg.simTime;
      bodies.addChunkShapes(msg.newChunks);
      bodies.set(msg.bodies);
      drops.set(msg.drops);
      gas.set(msg.gas);
      trees.set(msg.trees);
      lastTrees = msg.trees;
      walker.trees = msg.trees;
      animals.set(msg.animals);
      powerView.set(msg.powers);
      if (msg.decor.length) decor.add(msg.decor);
      glow.set(msg.lights);
      climate = readClimate(msg.climate);
      Object.assign(stats, msg.stats);
      for (const e of msg.events) handleEvent(e);
      break;
    case 'inspect':
      inspectInfo = msg;
      break;
    case 'saved': {
      try {
        localStorage.setItem(SAVE_KEY, bytesToBase64(msg.data));
        ui.toast(`Saved (${(msg.data.length / 1024).toFixed(0)} KB)`);
      } catch {
        ui.toast('Could not save: browser storage is full');
      }
      break;
    }
    case 'undoState':
      undoDepth = msg.depth;
      ui.showUndo(undoDepth);
      break;
    case 'toast':
      ui.toast(msg.text);
      break;
  }
};

let boomBudget = 0;
/** how many of each event arrived (read by the browser tests) */
const eventCounts: Record<string, number> = {};
function handleEvent(e: { t: string; x: number; y: number; z: number; r?: number; c?: number; d?: string }) {
  eventCounts[e.t] = (eventCounts[e.t] ?? 0) + 1;
  const d = rig.camera.position.distanceTo(new THREE.Vector3(e.x, e.y, e.z));
  if (e.t === 'boom') {
    const r = e.r ?? 3;
    if (boomBudget < 6) {
      particles.explosion(e.x, e.y, e.z, r);
      boomBudget++;
    }
    rig.addShake(Math.min(1.6, (r / 4) * (120 / Math.max(40, d))));
    sound.boom(r, d);
    creatures.scare(e.x, e.y, e.z, Math.min(2, r / 3));
  } else if (e.t === 'sizzle') {
    particles.sizzle(e.x, e.y, e.z);
    sound.sizzle();
  } else if (e.t === 'splash') {
    particles.splash(e.x, e.y, e.z);
    sound.splash();
  } else if (e.t === 'puff') {
    particles.puff(e.x, e.y, e.z, e.c ?? 0xffffff);
  } else if (e.t === 'firework') {
    particles.firework(e.x, e.y, e.z, e.c ?? 0xffd23f, e.r ?? 1);
    sound.firework(d);
    creatures.scare(e.x, e.y, e.z, 0.6);
  } else if (e.t === 'launch') {
    sound.launch();
  } else if (e.t === 'meteor') {
    sound.meteor(e.r ?? 2);
  } else if (e.t === 'quake') {
    creatures.scare(e.x, e.y, e.z, 2);
  } else if (e.t === 'call') {
    sound.animal(e.c ?? 0, d);
  } else if (e.t === 'disc') {
    if (e.d) journal.find(e.d);
  } else if (e.t === 'thunder') {
    if (climate.weather === 3) journal.find('thunderstorm');
    weather.lightning(e.x, e.y, e.z, rig.camera.position);
    sound.thunder(d);
    creatures.scare(e.x, e.y, e.z, 1.5);
    rig.addShake(Math.min(0.5, 30 / Math.max(30, d)));
  }
}

let trailAcc = 0;
/** sparkling trails behind firework rockets */
function rocketTrails(dt: number, since: number) {
  const d = gas.data;
  trailAcc += dt * 60;
  const steps = Math.floor(trailAcc);
  trailAcc -= steps;
  if (steps === 0) return;
  for (let o = 0; o < d.length; o += 9) {
    if (d[o + 6] !== 4) continue;
    for (let s = 0; s < steps; s++) particles.rocketTrail(d[o] + d[o + 3] * since, d[o + 1] + d[o + 4] * since, d[o + 2] + d[o + 5] * since);
  }
}

enterBtn.addEventListener('click', () => {
  if (!worldReady) return;
  started = true;
  sound.start();
  document.getElementById('title')!.classList.add('gone');
  document.getElementById('hud')!.classList.remove('hidden');
  const touch = matchMedia('(pointer: coarse)').matches;
  setTimeout(() => ui.toast(touch ? 'One finger: use tool · two fingers: orbit & zoom' : 'Right-drag to orbit · left-click to build · press ? for controls'), 700);
  // anything discovered while the title was up
  setTimeout(() => {
    pendingFinds.splice(0).forEach(([d, first], k) => setTimeout(() => { ui.discovery(d, first); sound.chime(); }, k * 1200));
  }, 3400);
});

// ───────────────────────────── boot ─────────────────────────────
const params = new URLSearchParams(location.search);
const urlSeed = params.get('seed');
if (urlSeed && /^\d+$/.test(urlSeed)) seed = parseInt(urlSeed, 10);
biome = biomeIndex(params.get('biome'));
ui.setBiome(biome);
sky.setBiome(biome, true);
setWaterBiome(biome);
send({ t: 'init', seed, biome });

// ───────────────────────────── resize ─────────────────────────────
function resize() {
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight, false);
  post.setSize(innerWidth, innerHeight);
  rig.resize(innerWidth, innerHeight);
  const scale = (innerHeight * pixelRatio) / (2 * Math.tan(THREE.MathUtils.degToRad(rig.camera.fov / 2)));
  particles.uniforms.uScale.value = scale;
  creatures.pointScale = scale;
}
window.addEventListener('resize', resize);
resize();

// ───────────────────────────── frame loop ─────────────────────────────
let lastFrame = performance.now();
let elapsed = 0;
let fpsFrames = 0, fpsTime = 0, fps = 60, frameMsAvg = 16;
let slowTime = 0, fastTime = 0;
const toolColors: Record<ToolName, number> = {
  add: 0xffffff, erase: 0xff5d6c, dig: 0xffa94d, heat: 0xff7b39, cool: 0x7fe0ff, explode: 0xffd84d, pour: 0x8fc8ff, inspect: 0xffffff,
  sculpt: 0xd8b27a, grow: 0x8be06a, spawn: 0xfff1c9, lightning: 0xc3b5ff, meteor: 0xff8a3d, tornado: 0xcfd6dd, quake: 0xe0a86a, volcano: 0xff5a2a,
};
/** how big the brush preview is (Spawn and Lightning hit one spot) */
function previewRadius(): number {
  if (state.tool === 'inspect') return 0;
  if (state.tool === 'spawn') return 0.6;
  if (state.tool === 'lightning') return 0.9;
  return brushRadius(state.brush);
}
const tmpColor = new THREE.Color();
const WHITE = new THREE.Color(0xffffff);

function frame() {
  requestAnimationFrame(frame);
  const t0 = performance.now();
  renderer.info.reset();
  const dt = Math.min(0.05, (t0 - lastFrame) / 1000);
  lastFrame = t0;
  elapsed += dt;
  boomBudget = Math.max(0, boomBudget - dt * 8);

  chunks.flush(5);
  if (walker.active) {
    walker.update(dt, rig.shake);
    rig.shake *= Math.exp(-dt * 6);
  } else rig.update(dt);
  input.update(dt);

  // brush preview
  const h = input.hit;
  if (state.tool === 'add' || state.tool === 'pour') tmpColor.set(MATERIALS[state.mat].color).lerp(WHITE, 0.35);
  else tmpColor.set(toolColors[state.tool]);
  brush.show(started && !rig.cinematic && !photo.active ? h : null, previewRadius(), tmpColor, state.tool === 'add', walker.active ? rig.camera.position : undefined);
  brush.update(dt, elapsed);

  // inspect
  if (state.tool === 'inspect' && h) {
    const now = performance.now();
    if (now - lastInspectSend > 100) {
      send({ t: 'inspect', x: h.x, y: h.y, z: h.z });
      lastInspectSend = now;
    }
    ui.showInspect(inspectInfo, screenX, screenY);
  } else {
    ui.showInspect(null, 0, 0);
  }

  // environment + effects (the weather greys, darkens or dusts the sky, and lightning flashes it)
  const wx = climate.weather;
  stormAmt += ((wx === 3 ? climate.intensity : 0) - stormAmt) * Math.min(1, dt / 3);
  dustAmt += ((wx === 5 ? climate.intensity : 0) - dustAmt) * Math.min(1, dt / 3);
  sky.cloud = climate.cloud;
  sky.storm = stormAmt;
  sky.dust = dustAmt;
  sky.flash = weather.flash;
  sky.windX = climate.windX;
  updateRainbow(dt);
  sky.update(dt, rig.camera, elapsed);
  (scene.fog as THREE.Fog).color.copy(sky.fogColor);
  updateFog(dt);
  const night = 1 - sky.dayFactor;
  terrainUniforms.uTime.value = elapsed;
  terrainUniforms.uNight.value = night;
  // sim time advances smoothly between worker frames (for colour transitions)
  terrainUniforms.uSimTime.value = simTime + clock.since();
  scene.environmentIntensity = 0.08 + 0.22 * sky.dayFactor;
  renderer.toneMappingExposure = 0.95 + night * 0.12;
  if (!sky.running) ui.timeSlider.value = String(sky.time);
  else if (Math.random() < 0.05) ui.timeSlider.value = String(sky.time);
  glow.update(dt, elapsed);
  for (const l of glow.lights) {
    if (l.intensity > 6 && Math.random() < dt * 1.5 * (l.intensity / 32)) particles.ember(l.position.x, l.position.y, l.position.z);
  }
  // interpolated / extrapolated dynamics
  const alpha = clock.alpha();
  const since = clock.since();
  bodies.update(alpha);
  drops.update(since);
  gas.update(since, elapsed, night, rig.camera, sky.sunDir, sky.sun.color);
  trees.setSeason(climate.yearT, biome);
  trees.update(dt, elapsed, bodies.treePose, climate.windX, climate.windZ);
  weather.update(dt, elapsed, rig.camera, rig.controls.target, climate, night, biome, lastTrees);
  creatures.update(dt, elapsed, sky.dayFactor, climate, biome, lastTrees, weather.rainHere);
  animals.update(dt, elapsed);
  powerView.update(dt, elapsed, since, rig.camera, night);
  // earthquakes and eruptions shake the camera
  if (powerView.shake > 0.01) rig.addShake(powerView.shake * 1.3 * dt * 6);
  sound.setPowers(powerView.roar, powerView.rumble);
  sendDaylight(dt);
  decor.update(dt);
  mistFromDrops(dt, night);
  rocketTrails(dt, since);
  particles.update(dt);
  sound.setFire(stats.fire);
  sound.setDay(sky.dayFactor);
  sound.setWeather(weather.rainHere, Math.hypot(climate.windX, climate.windZ));
  sound.updateMusic(dt, { day: sky.dayFactor, season: Math.floor(climate.yearT * 4) % 4, rain: weather.rainHere, storm: stormAmt, biome });
  watchDiscoveries(dt);

  // no miniature blur on foot; a murky blue-green under water
  post.closeness = walker.active ? 0 : THREE.MathUtils.smoothstep(rig.camera.position.distanceTo(rig.controls.target), 35, 120);
  post.underwater += ((walker.active && walker.underwater ? 1 : 0) - post.underwater) * Math.min(1, dt * 8);
  post.render(dt);
  if (wantShot) {
    wantShot = false;
    takeScreenshot();
  }

  // stats + adaptive resolution
  const frameMs = performance.now() - t0;
  frameMsAvg = frameMsAvg * 0.95 + frameMs * 0.05;
  fpsFrames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    fps = fpsFrames / fpsTime;
    fpsFrames = 0;
    fpsTime = 0;
    if (started) adapt();
    showWeather();
    const info = renderer.info;
    ui.setStats(
      `<b>${fps.toFixed(0)}</b> fps · ${frameMsAvg.toFixed(1)} ms cpu<br>` +
      `sim <b>${stats.tps.toFixed(0)}</b> tps · ${stats.tickMs.toFixed(1)} ms/tick<br>` +
      `liquids ${stats.liquidMs.toFixed(1)} · physics ${stats.physicsMs.toFixed(1)} ms<br>` +
      `remesh ${stats.meshMs.toFixed(1)} ms · awake ${stats.awake}/256<br>` +
      `bodies ${stats.bodies} · drops ${stats.drops} · gas ${stats.gas}<br>` +
      `${(chunks.triangles / 1000).toFixed(0)}k tris · ${info.render.calls} calls<br>` +
      `res ×${pixelRatio.toFixed(2)}${paused ? ' · <b>paused</b>' : ''}`,
    );
  }
  (window as unknown as { __fps: number }).__fps = fps;
  (window as unknown as { __frameMs: number }).__frameMs = frameMsAvg;
}

let wetSky = 0, bow = 0;
/** a rainbow: in the sun that follows the rain, while the sun is fairly low (morning or evening) */
function updateRainbow(dt: number) {
  const raining = (climate.weather === 2 || climate.weather === 3) && climate.intensity > 0.2;
  wetSky = raining ? 1 : Math.max(0, wetSky - dt / 90);
  const sunY = sky.sunDir.y;
  const low = THREE.MathUtils.smoothstep(sunY, 0.03, 0.12) * (1 - THREE.MathUtils.smoothstep(sunY, 0.55, 0.68));
  const clear = 1 - THREE.MathUtils.smoothstep(climate.cloud, 0.4, 0.75);
  const want = Math.min(1, wetSky * 1.5) * low * clear * sky.dayFactor;
  bow += (want - bow) * Math.min(1, dt / 3);
  sky.bow = bow;
}

let watchT = 0;
/** the journal also watches the sky, the seasons and the night for things worth noting */
function watchDiscoveries(dt: number) {
  watchT += dt;
  if (watchT < 0.5 || !started) return;
  watchT = 0;
  journal.seeSeason(Math.floor(climate.yearT * 4) % 4);
  if (creatures.counts.fireflies > 0) journal.find('fireflies');
  if (weather.auroraLevel > 0.3) journal.find('aurora');
  if (weather.shootingStar) journal.find('shooting-star');
  if (climate.weather === 4 && climate.blizzard && climate.intensity > 0.5) journal.find('blizzard');
  if (bow > 0.35) journal.find('rainbow');
}

let daylightSent = -1, daylightT = 0;
/** the animals in the worker sleep at night: tell it how light it is, now and then */
function sendDaylight(dt: number) {
  daylightT += dt;
  if (daylightT < 1) return;
  daylightT = 0;
  if (Math.abs(sky.dayFactor - daylightSent) < 0.02) return;
  daylightSent = sky.dayFactor;
  send({ t: 'daylight', v: daylightSent });
}

let stormAmt = 0, dustAmt = 0;
// how much each weather closes the view in (0 = clear .. 1 = can barely see past the island)
const PRECIP_HAZE = [0, 0, 0.45, 0.7, 0.55, 1];
let fogNear = 220, fogFar = 700;
/** fog closes in with the weather, but always keeps the island itself in view */
function updateFog(dt: number) {
  const wx = climate.weather;
  const precip = (wx === 4 && climate.blizzard ? 0.9 : PRECIP_HAZE[wx] ?? 0) * climate.intensity;
  const haze = Math.max(precip, THREE.MathUtils.smoothstep(climate.cloud, 0.3, 1) * 0.25);
  const dist = walker.active ? 60 : rig.camera.position.distanceTo(rig.controls.target);
  const near = 220 + (dist * 0.35 - 220) * haze;
  const far = 700 + (dist * 1.6 + 40 - 700) * haze;
  const k = Math.min(1, dt / 2);
  fogNear += (near - fogNear) * k;
  fogFar += (far - fogFar) * k;
  const f = scene.fog as THREE.Fog;
  if (walker.active && walker.underwater) {
    // under water you can hardly see past arm's length
    f.near = 1;
    f.far = 26;
    f.color.setRGB(0.04, 0.2, 0.24);
    return;
  }
  f.near = fogNear;
  f.far = Math.max(fogNear + 40, fogFar);
}

/** "Summer · Rain · 18 °C" under the island name */
function showWeather() {
  const season = SEASON_LABELS[Math.floor(climate.yearT * 4) % 4];
  const wx = climate.weather === 4 && climate.blizzard ? 'Blizzard' : WEATHER_LABELS[climate.weather] ?? '';
  ui.setWeather(`${season} · ${wx} · ${Math.round(climate.air)} °C`);
  ui.syncClimate(climate.forced, climate.seasonLock, climate.yearLength);
}

let mistAcc = 0;
/** spray drifting off fast falling droplets (waterfalls, pours) */
function mistFromDrops(dt: number, night: number) {
  const d = drops.data;
  const n = d.length / 8;
  if (n === 0) return;
  mistAcc += dt * Math.min(45, 4 + n * 0.08);
  while (mistAcc >= 1) {
    mistAcc -= 1;
    const k = Math.floor(Math.random() * n) * 8;
    if (d[k + 6] !== M.WATER || d[k + 4] > -6) continue;
    particles.mist(d[k], d[k + 1], d[k + 2], night);
  }
}

function adapt() {
  // keep ~60 fps: lower the render resolution when slow, raise it back when there's headroom
  if (fps < 50) { slowTime += 0.5; fastTime = 0; } else if (fps > 58) { fastTime += 0.5; slowTime = 0; } else { slowTime = 0; fastTime = 0; }
  if (slowTime >= 1.5 && pixelRatio > 0.6) {
    pixelRatio = Math.max(0.6, pixelRatio - 0.15);
    slowTime = 0;
    resize();
  } else if (fastTime >= 6 && pixelRatio < maxPixelRatio) {
    pixelRatio = Math.min(maxPixelRatio, pixelRatio + 0.1);
    fastTime = 0;
    resize();
  }
}

function takeScreenshot() {
  // grab the frame right after it was drawn into a plain 2D canvas, then encode that
  const copy = document.createElement('canvas');
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.getContext('2d')!.drawImage(canvas, 0, 0);
  copy.toBlob((blob) => {
    if (!blob) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `terrarium-${seed}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
  const sh = document.getElementById('shutter')!;
  sh.classList.add('flash');
  requestAnimationFrame(() => sh.classList.remove('flash'));
  if (photo.active) photo.saved(); else ui.toast('Screenshot saved');
}

function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// test / debugging hooks (used by the Playwright scenarios)
(window as unknown as Record<string, unknown>).__terrarium = {
  send, state, rig, stats, chunks, sky, ui, post, bodies, drops,
  get ready() { return worldReady; },
  get info() { return islandInfo; },
  get biome() { return biome; },
  get decorAlive() { return decor.aliveCount; },
  get trees() { return Array.from(lastTrees); },
  weather,
  /** pin the weather / season, e.g. climate({ weather: 2 }) for rain, climate({ season: 3 }) for winter */
  climate(o: { weather?: number; season?: number; yearLength?: number }) { send({ t: 'climate', ...o }); },
  get climateState() { return climate; },
  get bolts() { return weather.bolts; },
  get creatures() { return creatures.counts; },
  /** where the flowers stand, as x, y, z triples */
  get flowers() { return decor.spots(2); },
  creatureSim: creatures,
  /** how many of each animal are drawn: sheep, ducks, lizards, penguins, crabs, fish */
  get animals() { return animals.counts; },
  animalView: animals,
  /** the lasting powers on the go: kind (0 meteor, 1 tornado, 2 quake, 3 volcano), position, strength, size, age */
  get powers() { return powerView.list; },
  powerView,
  frameIsland,
  look(px: number, py: number, pz: number, tx: number, ty: number, tz: number) {
    rig.setView(px, py, pz, tx, ty, tz);
  },
  get undoDepth() { return undoDepth; },
  eventCounts,
  start: () => enterBtn.click(),
  apply: (a: ToolApply) => { send({ t: 'tool', a: { view: viewFrom(a.x, a.z), ...a } }); },
  journal, walker, photo, input, sound,
  setWalk,
  get bow() { return bow; },
  get music() { return sound.musicStats; },
};

frame();
