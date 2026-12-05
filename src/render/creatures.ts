// Little animals that make the island feel alive. They are only visuals (the simulation never
// sees them): birds wheel over the island by day and scatter from explosions and thunder, bats
// flit about at night, butterflies hop between the flowers in spring and summer, and fireflies
// blink over the grass on warm summer nights. Every biome has its own kind of bird.

import * as THREE from 'three';
import { TREE_STRIDE } from '../sim/protocol.ts';
import type { ClimateState } from './weather.ts';

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface BirdKind {
  colors: number[]; size: number; flap: number; glide: number;
  height: [number, number]; radius: [number, number]; speed: number; flocks: number; per: number;
}
/** meadow swallows, desert vultures, tundra snow geese, volcanic ravens, tropical gulls */
const BIRD_KINDS: BirdKind[] = [
  { colors: [0x3d4250, 0x4a3f38, 0x2f3540], size: 0.6, flap: 11, glide: 0.25, height: [44, 58], radius: [26, 50], speed: 0.3, flocks: 3, per: 8 },
  { colors: [0x3a2c24, 0x2c221c], size: 1.7, flap: 2.6, glide: 0.92, height: [66, 80], radius: [26, 44], speed: 0.11, flocks: 2, per: 3 },
  { colors: [0xeef1f4, 0xdfe5ea], size: 1, flap: 5, glide: 0.2, height: [52, 64], radius: [40, 68], speed: 0.19, flocks: 2, per: 7 },
  { colors: [0x1b1c22, 0x26272e], size: 0.85, flap: 6, glide: 0.5, height: [56, 72], radius: [24, 44], speed: 0.2, flocks: 2, per: 4 },
  { colors: [0xf6f6f2, 0xe4e7ea], size: 0.9, flap: 4.2, glide: 0.65, height: [40, 54], radius: [40, 64], speed: 0.17, flocks: 3, per: 4 },
];
const MAX_BIRDS = 32, MAX_BATS = 12, MAX_FLIES = 26, MAX_FIREFLIES = 150;
const FLY_COLORS = [0xffd23f, 0xff8c42, 0xf6f6f6, 0x6fb7ff, 0xc77dff, 0xff6f91];

interface Flock { a: number; w: number; r0: number; h0: number; ph: number; panic: number; away: number }
interface Bird { flock: number; ox: number; oy: number; oz: number; ph: number; flapPh: number; flap: number; size: number; yaw: number; roll: number; px: number; py: number; pz: number; init: boolean }
interface Bat { cx: number; cy: number; cz: number; a1: number; a2: number; a3: number; p1: number; p2: number; p3: number; r1: number; r2: number; px: number; py: number; pz: number; yaw: number }
interface Fly { fx: number; fy: number; fz: number; tx: number; ty: number; tz: number; t: number; dur: number; rest: number; ph: number; yaw: number; px: number; pz: number }

/** a tiny low poly bird: +x forward, +y up, wings along ±z (aWing marks what flaps) */
function birdGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], wing: number[] = [];
  const tri = (w: number, ...p: number[][]) => { for (const v of p) { pos.push(...v); wing.push(w); } };
  const nose = [0.5, 0.02, 0], tail = [-0.42, 0.03, 0], top = [0.05, 0.1, 0], bot = [0.02, -0.07, 0];
  const l = [0.05, 0, -0.06], r = [0.05, 0, 0.06];
  tri(0, nose, top, r); tri(0, nose, l, top); tri(0, nose, r, bot); tri(0, nose, bot, l);
  tri(0, tail, r, top); tri(0, tail, top, l); tri(0, tail, bot, r); tri(0, tail, l, bot);
  tri(0, [-0.38, 0.03, 0], [-0.68, 0.05, 0.13], [-0.68, 0.05, -0.13]);
  for (const s of [1, -1]) {
    const fr = [0.16, 0.02, 0.06 * s], br = [-0.16, 0.02, 0.06 * s], tf = [0.02, 0.02, 0.72 * s], tb = [-0.14, 0.02, 0.8 * s];
    tri(1, fr, br, tb); tri(1, fr, tb, tf);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  return g;
}

/** a butterfly: a thin body and four flat wings */
function butterflyGeometry(): THREE.BufferGeometry {
  const pos: number[] = [], wing: number[] = [];
  const tri = (w: number, ...p: number[][]) => { for (const v of p) { pos.push(...v); wing.push(w); } };
  tri(0, [0.12, 0.01, 0], [-0.16, 0.01, 0.012], [-0.16, 0.01, -0.012]);
  for (const s of [1, -1]) {
    tri(1, [0.04, 0, 0.012 * s], [0.17, 0, 0.27 * s], [-0.02, 0, 0.33 * s]);
    tri(1, [-0.02, 0, 0.012 * s], [-0.03, 0, 0.23 * s], [-0.19, 0, 0.17 * s]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  return g;
}

/** a flat-shaded material whose wings beat: each instance's aFlap is the wing angle */
function flapMaterial(key: string) {
  const mat = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, flatShading: true });
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aFlap;\nattribute float aWing;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        if (aWing > 0.5) {
          float ang = -aFlap * sign(position.z);
          float c = cos(ang), s = sin(ang);
          transformed.y = position.y * c - position.z * s;
          transformed.z = position.y * s + position.z * c;
        }`);
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

export class Creatures {
  group = new THREE.Group();
  /** point size scale for the fireflies (set on resize, like the other particles) */
  pointScale = 600;
  private birdMesh: THREE.InstancedMesh;
  private flyMesh: THREE.InstancedMesh;
  private birdFlap: THREE.InstancedBufferAttribute;
  private flyFlap: THREE.InstancedBufferAttribute;
  private fireflies: THREE.Points;
  private ffMat: THREE.ShaderMaterial;
  private flocks: Flock[] = [];
  private birds: Bird[] = [];
  private bats: Bat[] = [];
  private flies: Fly[] = [];
  private kind = BIRD_KINDS[0];
  private biome = -1;
  private homesReady = false;
  private flowers: number[] = [];
  private birdP = 0;
  private batP = 0;
  private flyP = 0;
  private ffP = 0;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private ground: (x: number, z: number) => number;

  /** ground(x, z): the height of the ground (top of the highest solid or liquid), -1 if none */
  constructor(scene: THREE.Scene, ground: (x: number, z: number) => number) {
    this.ground = ground;
    const bg = birdGeometry();
    this.birdFlap = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BIRDS + MAX_BATS), 1);
    this.birdFlap.setUsage(THREE.DynamicDrawUsage);
    bg.setAttribute('aFlap', this.birdFlap);
    this.birdMesh = new THREE.InstancedMesh(bg, flapMaterial('bird-flap'), MAX_BIRDS + MAX_BATS);
    this.birdMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.birdMesh.frustumCulled = false;
    this.birdMesh.setColorAt(0, this.col.set(0xffffff));

    const fg = butterflyGeometry();
    this.flyFlap = new THREE.InstancedBufferAttribute(new Float32Array(MAX_FLIES), 1);
    this.flyFlap.setUsage(THREE.DynamicDrawUsage);
    fg.setAttribute('aFlap', this.flyFlap);
    this.flyMesh = new THREE.InstancedMesh(fg, flapMaterial('fly-flap'), MAX_FLIES);
    this.flyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.flyMesh.frustumCulled = false;
    for (let k = 0; k < MAX_FLIES; k++) this.flyMesh.setColorAt(k, this.col.set(FLY_COLORS[k % FLY_COLORS.length]));

    // fireflies: blinking points drifting low over the grass
    const fp = new Float32Array(MAX_FIREFLIES * 3);
    const fs = new Float32Array(MAX_FIREFLIES * 4);
    for (let k = 0; k < fs.length; k++) fs[k] = Math.random();
    const ffg = new THREE.BufferGeometry();
    ffg.setAttribute('position', new THREE.BufferAttribute(fp, 3));
    ffg.setAttribute('aSeed', new THREE.BufferAttribute(fs, 4));
    this.ffMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 }, uPresence: { value: 0 }, uScale: { value: 600 } },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime, uPresence, uScale;
        varying float vA;
        void main() {
          vec3 p = position;
          float t = uTime;
          p.x += sin(t * 0.37 + aSeed.z * 20.0) * 1.5 + sin(t * 0.9 + aSeed.x * 7.0) * 0.4;
          p.z += cos(t * 0.31 + aSeed.z * 13.0) * 1.5 + cos(t * 0.8 + aSeed.y * 9.0) * 0.4;
          p.y += sin(t * 0.5 + aSeed.x * 11.0) * 0.45;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float blink = pow(max(0.0, sin(t * (0.7 + aSeed.y * 0.9) + aSeed.x * 6.2832)), 5.0);
          vA = blink * uPresence;
          gl_PointSize = (0.16 + aSeed.w * 0.1) * uScale / max(1.0, -mv.z) * (0.6 + 0.4 * blink);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d) * vA;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vec3(0.85, 1.0, 0.35) * 2.6, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.fireflies = new THREE.Points(ffg, this.ffMat);
    this.fireflies.frustumCulled = false;
    this.fireflies.visible = false;

    this.group.add(this.birdMesh, this.flyMesh, this.fireflies);
    scene.add(this.group);
  }

  /** a new island (or biome): new flocks, and homes are found again from the trees and flowers */
  reset(biome: number, flowers: number[]) {
    this.flowers = flowers;
    this.homesReady = false;
    if (biome === this.biome) return;
    this.biome = biome;
    const k = (this.kind = BIRD_KINDS[biome] ?? BIRD_KINDS[0]);
    this.flocks = [];
    this.birds = [];
    for (let f = 0; f < k.flocks; f++) {
      const dir = Math.random() < 0.5 ? 1 : -1;
      this.flocks.push({
        a: Math.random() * Math.PI * 2, w: dir * k.speed * (0.8 + Math.random() * 0.4),
        r0: k.radius[0] + Math.random() * (k.radius[1] - k.radius[0]), h0: k.height[0] + Math.random() * (k.height[1] - k.height[0]),
        ph: Math.random() * 100, panic: 0, away: 0,
      });
      for (let b = 0; b < k.per && this.birds.length < MAX_BIRDS; b++) {
        // a loose V behind the leader
        const row = Math.ceil(b / 2), side = b % 2 ? 1 : -1;
        this.birds.push({
          flock: f, ox: -row * 1.6 - Math.random() * 0.8, oy: (Math.random() - 0.5) * 1.2, oz: b === 0 ? 0 : side * row * 1.3 + (Math.random() - 0.5),
          ph: Math.random() * 100, flapPh: Math.random() * 6, flap: 0, size: k.size * (0.85 + Math.random() * 0.3),
          yaw: 0, roll: 0, px: 0, py: 0, pz: 0, init: false,
        });
      }
    }
    for (let i = 0; i < MAX_BIRDS + MAX_BATS; i++) {
      const c = i < this.birds.length ? k.colors[i % k.colors.length] : 0x221c26;
      this.birdMesh.setColorAt(i, this.col.set(c));
    }
    if (this.birdMesh.instanceColor) this.birdMesh.instanceColor.needsUpdate = true;
  }

  /** an explosion or thunder: nearby flocks scatter, bats and butterflies flee */
  scare(x: number, y: number, z: number, power: number) {
    for (const f of this.flocks) {
      const fx = 64 + Math.cos(f.a) * f.r0, fz = 64 + Math.sin(f.a) * f.r0;
      if (Math.hypot(fx - x, f.h0 - y, fz - z) < 70 * power) f.panic = 1;
    }
    for (const fl of this.flies) {
      if (Math.hypot(fl.px - x, fl.pz - z) < 14 * power) { fl.rest = 0; fl.dur = 1.2; }
    }
  }

  /** how many of each are out right now (for the tests and the stats) */
  get counts() {
    return {
      birds: this.birdP > 0.5 ? this.birds.length : 0,
      bats: this.batP > 0.5 ? this.bats.length : 0,
      butterflies: this.flyP > 0.5 ? this.flies.length : 0,
      fireflies: this.ffP > 0.5 ? MAX_FIREFLIES : 0,
    };
  }

  private findHomes(trees: Float32Array) {
    this.homesReady = true;
    const standing: number[] = [];
    for (let o = 0; o + TREE_STRIDE <= trees.length; o += TREE_STRIDE) if (trees[o + 1] === 0) standing.push(o);
    // bats circle a few of the tallest trees
    standing.sort((a, b) => trees[b + 5] + trees[b + 8] - (trees[a + 5] + trees[a + 8]));
    this.bats = [];
    for (let k = 0; k < MAX_BATS && standing.length; k++) {
      const o = standing[Math.floor(k / 4) % Math.min(3, standing.length)];
      this.bats.push({
        cx: trees[o + 4], cy: trees[o + 5] + trees[o + 8] + 3 + Math.random() * 5, cz: trees[o + 6],
        a1: 0.9 + Math.random() * 0.5, a2: 2.1 + Math.random() * 1.2, a3: 1.3 + Math.random(),
        p1: Math.random() * 6, p2: Math.random() * 6, p3: Math.random() * 6,
        r1: 5 + Math.random() * 6, r2: 1.5 + Math.random() * 2, px: 0, py: 0, pz: 0, yaw: 0,
      });
    }
    // butterflies start on flowers (or by trees when there are none)
    const spots: number[] = this.flowers.slice();
    if (spots.length < 9) for (const o of standing.slice(0, 30)) spots.push(trees[o + 4] + 1.5, trees[o + 5], trees[o + 6] + 1.5);
    this.flowers = spots;
    this.flies = [];
    if (spots.length >= 3) {
      for (let k = 0; k < MAX_FLIES; k++) {
        const s = Math.floor(Math.random() * (spots.length / 3)) * 3;
        this.flies.push({ fx: spots[s], fy: spots[s + 1], fz: spots[s + 2], tx: spots[s], ty: spots[s + 1], tz: spots[s + 2], t: 1, dur: 3, rest: Math.random() * 3, ph: Math.random() * 100, yaw: Math.random() * 6, px: spots[s], pz: spots[s + 2] });
      }
    }
    // fireflies hover around the trees and near the ground
    const pos = this.fireflies.geometry.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < MAX_FIREFLIES; k++) {
      let x = 64 + (Math.random() - 0.5) * 50, z = 64 + (Math.random() - 0.5) * 50;
      if (standing.length) {
        const o = standing[Math.floor(Math.random() * standing.length)];
        x = trees[o + 4] + (Math.random() - 0.5) * 9;
        z = trees[o + 6] + (Math.random() - 0.5) * 9;
      }
      const g = this.ground(x, z);
      pos.setXYZ(k, x, g < 0 ? -500 : g + 0.4 + Math.random() * 2.2, z);
    }
    pos.needsUpdate = true;
  }

  /** a new flower for a butterfly to visit, not too far from where it is */
  private nextFlower(f: Fly) {
    const s = this.flowers;
    for (let tries = 0; tries < 8; tries++) {
      const k = Math.floor(Math.random() * (s.length / 3)) * 3;
      if (Math.hypot(s[k] - f.tx, s[k + 2] - f.tz) < 14 || tries === 7) {
        f.fx = f.tx; f.fy = f.ty; f.fz = f.tz;
        f.tx = s[k]; f.ty = s[k + 1]; f.tz = s[k + 2];
        f.t = 0;
        f.dur = 2.5 + Math.hypot(f.tx - f.fx, f.tz - f.fz) * 0.35;
        return;
      }
    }
  }

  update(dt: number, time: number, day: number, c: ClimateState, biome: number, trees: Float32Array, rain: number) {
    if (!this.homesReady && trees.length) this.findHomes(trees);
    const night = 1 - day;
    const wx = c.weather, rough = (wx === 3 || wx === 5 || (wx === 4 && c.blizzard)) && c.intensity > 0.3;
    const warm = c.air > 10;
    const summerish = biome === 4 || (c.yearT > 0.1 && c.yearT < 0.62);
    const ease = (p: number, on: boolean, rate: number) => p + ((on ? 1 : 0) - p) * Math.min(1, dt * rate);
    this.birdP = ease(this.birdP, day > 0.25 && !rough, 0.25);
    this.batP = ease(this.batP, night > 0.6 && biome !== 2 && !rough && rain < 0.3 && this.bats.length > 0, 0.4);
    this.flyP = ease(this.flyP, day > 0.4 && (biome === 0 || biome === 4) && warm && summerish && rain < 0.1 && wx !== 3 && this.flies.length > 0, 0.5);
    this.ffP = ease(this.ffP, night > 0.6 && (biome === 0 || biome === 4) && warm && summerish && wx <= 1, 0.35);
    const d = this.dummy;
    let n = 0;

    // ── birds: flocks circle the island; they fly off in bad weather and at night ──
    for (const f of this.flocks) {
      f.panic = Math.max(0, f.panic - dt * 0.3);
      f.away += ((1 - this.birdP) - f.away) * Math.min(1, dt * 0.5);
      f.a += f.w * dt * (1 + f.panic * 1.8);
    }
    for (let i = 0; i < this.birds.length; i++) {
      const b = this.birds[i], f = this.flocks[b.flock], k = this.kind;
      const r = f.r0 + Math.sin(time * 0.13 + f.ph) * 7 + f.away * 260;
      const fx = 64 + Math.cos(f.a) * r, fz = 64 + Math.sin(f.a) * r;
      const fy = f.h0 + Math.sin(time * 0.21 + f.ph) * 4 + f.panic * 8 + f.away * 40;
      const sgn = Math.sign(f.w);
      const hx = -Math.sin(f.a) * sgn, hz = Math.cos(f.a) * sgn; // along the circle
      const spread = 1 + f.panic * 3;
      const ox = (b.ox + Math.sin(time * 0.6 + b.ph) * 0.8) * spread * k.size * 1.3;
      const oz = (b.oz + Math.cos(time * 0.5 + b.ph) * 0.8) * spread * k.size * 1.3;
      const oy = (b.oy + Math.sin(time * 0.8 + b.ph * 2) * 0.6) * spread;
      const x = fx + hx * ox - hz * oz, z = fz + hz * ox + hx * oz, y = fy + oy;
      if (!b.init) { b.px = x - hx * 0.1; b.py = y; b.pz = z - hz * 0.1; b.init = true; }
      const vx = x - b.px, vy = y - b.py, vz = z - b.pz;
      b.px = x; b.py = y; b.pz = z;
      const sp = Math.hypot(vx, vz);
      if (sp > 1e-5) {
        const yaw = Math.atan2(-vz, vx);
        let dy = yaw - b.yaw;
        dy -= Math.round(dy / (Math.PI * 2)) * Math.PI * 2;
        b.yaw += dy * Math.min(1, dt * 6);
        b.roll += (THREE.MathUtils.clamp(-dy / Math.max(dt, 1e-3) * 0.35, -0.7, 0.7) - b.roll) * Math.min(1, dt * 3);
      }
      // flap, or glide now and then (vultures and gulls mostly glide)
      const gliding = Math.sin(time * 0.35 + b.ph * 5) > 1 - 2 * k.glide && f.panic < 0.2;
      b.flapPh += dt * k.flap * (1 + f.panic * 0.8) * (gliding ? 0.2 : 1);
      const want = gliding ? 0.12 : Math.sin(b.flapPh) * 0.85 + 0.12;
      b.flap += (want - b.flap) * Math.min(1, dt * 18);
      const s = b.size * smooth(0, 0.15, this.birdP + (1 - f.away) * 0.2);
      d.position.set(x, y, z);
      d.rotation.set(b.roll, b.yaw, Math.atan2(vy, Math.max(sp, 1e-4)) * 0.6, 'YZX');
      d.scale.setScalar(Math.max(0.0001, s));
      d.updateMatrix();
      this.birdMesh.setMatrixAt(n, d.matrix);
      this.birdFlap.setX(n, b.flap);
      n++;
    }
    // ── bats: quick erratic loops around the tallest trees ──
    for (let i = 0; i < MAX_BATS; i++) {
      const bt = this.bats[i];
      if (!bt || this.batP < 0.01) { d.scale.setScalar(0.0001); d.updateMatrix(); this.birdMesh.setMatrixAt(n, d.matrix); n++; continue; }
      const t = time;
      const x = bt.cx + Math.sin(t * bt.a1 + bt.p1) * bt.r1 + Math.sin(t * bt.a2 + bt.p2) * bt.r2;
      const z = bt.cz + Math.cos(t * bt.a1 + bt.p1) * bt.r1 + Math.cos(t * bt.a2 * 1.3 + bt.p3) * bt.r2;
      const y = bt.cy + Math.sin(t * bt.a3 + bt.p3) * 2.5;
      const vx = x - bt.px, vz = z - bt.pz;
      bt.px = x; bt.py = y; bt.pz = z;
      if (Math.hypot(vx, vz) > 1e-5) bt.yaw = Math.atan2(-vz, vx);
      d.position.set(x, y, z);
      d.rotation.set(0, bt.yaw, 0, 'YZX');
      d.scale.setScalar(0.5 * this.batP + 0.0001);
      d.updateMatrix();
      this.birdMesh.setMatrixAt(n, d.matrix);
      this.birdFlap.setX(n, Math.sin(t * 15 + bt.p1 * 3) * 0.9);
      n++;
    }
    this.birdMesh.count = n;
    this.birdMesh.visible = this.birdP > 0.01 || this.batP > 0.01 || this.flocks.some((f) => f.away < 0.98);
    this.birdMesh.instanceMatrix.needsUpdate = true;
    this.birdFlap.needsUpdate = true;

    // ── butterflies: hop from flower to flower, rest a moment on each ──
    this.flyMesh.visible = this.flyP > 0.01;
    if (this.flyMesh.visible) {
      for (let i = 0; i < this.flies.length; i++) {
        const f = this.flies[i];
        let x: number, y: number, z: number;
        if (f.rest > 0) {
          f.rest -= dt;
          x = f.tx + Math.sin(time * 1.7 + f.ph) * 0.25;
          z = f.tz + Math.cos(time * 1.3 + f.ph) * 0.25;
          y = f.ty + 0.45 + Math.sin(time * 2.3 + f.ph) * 0.08;
          if (f.rest <= 0) this.nextFlower(f);
        } else {
          f.t = Math.min(1, f.t + dt / f.dur);
          const e = f.t * f.t * (3 - 2 * f.t);
          const px = -(f.tz - f.fz), pz = f.tx - f.fx, pl = Math.hypot(px, pz) || 1;
          const wob = Math.sin(time * 3 + f.ph) * 0.7 * Math.sin(Math.PI * f.t);
          x = f.fx + (f.tx - f.fx) * e + px / pl * wob;
          z = f.fz + (f.tz - f.fz) * e + pz / pl * wob;
          y = f.fy + (f.ty - f.fy) * e + 0.45 + Math.sin(Math.PI * f.t) * 1.6 + Math.sin(time * 9 + f.ph) * 0.12;
          if (f.t >= 1) f.rest = 2 + Math.random() * 4;
        }
        const vx = x - f.px, vz = z - f.pz;
        f.px = x; f.pz = z;
        if (Math.hypot(vx, vz) > 1e-4) {
          let dy = Math.atan2(-vz, vx) - f.yaw;
          dy -= Math.round(dy / (Math.PI * 2)) * Math.PI * 2;
          f.yaw += dy * Math.min(1, dt * 5);
        }
        d.position.set(x, y, z);
        d.rotation.set(0, f.yaw, 0, 'YZX');
        d.scale.setScalar(this.flyP * 1.35 + 0.0001);
        d.updateMatrix();
        this.flyMesh.setMatrixAt(i, d.matrix);
        const beat = f.rest > 0 ? 0.5 + 0.5 * Math.sin(time * 5 + f.ph) : 0.5 + 0.5 * Math.sin(time * 17 + f.ph);
        this.flyFlap.setX(i, 0.12 + beat * 1.1);
      }
      this.flyMesh.count = this.flies.length;
      this.flyMesh.instanceMatrix.needsUpdate = true;
      this.flyFlap.needsUpdate = true;
    }

    // ── fireflies ──
    this.ffMat.uniforms.uTime.value = time;
    this.ffMat.uniforms.uPresence.value = this.ffP;
    this.ffMat.uniforms.uScale.value = this.pointScale;
    this.fireflies.visible = this.ffP > 0.01;
  }
}
