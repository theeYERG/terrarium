// Animals on the main thread: one instanced mesh per kind, each built from a few flat-shaded
// boxes and blobs. Legs swing, heads dip to graze, tails wag, penguins waddle and fish wriggle,
// all in the vertex shader; positions glide smoothly between simulation ticks.

import * as THREE from 'three';
import {
  A_CRAB, A_DUCK, A_FISH, A_LIZARD, ACT_AIR, ACT_FLOP, ACT_GRAZE, ACT_SLEEP, ACT_SWIM, ANIMAL_KINDS, ANIMAL_STRIDE, MAX_ANIMALS,
} from '../sim/animals.ts';

// which part of the body a vertex belongs to (the shader moves each part its own way)
const BODY = 0, HEAD = 1, LEG_A = 2, LEG_B = 3, LEG_C = 4, LEG_D = 5, TAIL = 6, WOOL = 7, FLIPPER = 8;
type P3 = [number, number, number];

class Builder {
  private pos: number[] = [];
  private col: number[] = [];
  private part: number[] = [];
  private pivot: number[] = [];
  private c = new THREE.Color();

  private add(g: THREE.BufferGeometry, m: THREE.Matrix4, color: number, part: number, pivot: P3) {
    const ng = g.index ? g.toNonIndexed() : g;
    ng.applyMatrix4(m);
    const p = ng.attributes.position;
    this.c.set(color);
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.col.push(this.c.r, this.c.g, this.c.b);
      this.part.push(part);
      this.pivot.push(pivot[0], pivot[1], pivot[2]);
    }
  }

  box(w: number, h: number, d: number, at: P3, color: number, part = BODY, pivot: P3 = at, ry = 0) {
    const m = new THREE.Matrix4().makeRotationY(ry).setPosition(at[0], at[1], at[2]);
    this.add(new THREE.BoxGeometry(w, h, d), m, color, part, pivot);
  }

  blob(r: number, s: P3, at: P3, color: number, part = BODY, pivot: P3 = at) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(...at), new THREE.Quaternion(), new THREE.Vector3(...s));
    this.add(new THREE.IcosahedronGeometry(r, 0), m, color, part, pivot);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute('aPivot', new THREE.Float32BufferAttribute(this.pivot, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

// every model faces +X with its feet at y = 0 (fish: centred on y = 0)
function sheepModel() {
  const b = new Builder();
  const FACE = 0x3b3430, FLEECE = 0xf3efe6;
  b.blob(0.42, [1.25, 0.92, 0.95], [0, 0.66, 0], FLEECE, WOOL);
  b.blob(0.29, [1, 1, 1], [-0.17, 0.87, 0.08], FLEECE, WOOL);
  b.blob(0.25, [1, 1, 1], [0.2, 0.86, -0.07], FLEECE, WOOL);
  const neck: P3 = [0.38, 0.74, 0];
  b.box(0.3, 0.25, 0.23, [0.58, 0.8, 0], FACE, HEAD, neck);
  b.box(0.07, 0.07, 0.17, [0.5, 0.9, 0.16], FACE, HEAD, neck, 0.3);
  b.box(0.07, 0.07, 0.17, [0.5, 0.9, -0.16], FACE, HEAD, neck, -0.3);
  b.blob(0.13, [1, 0.8, 1.2], [0.47, 0.96, 0], FLEECE, HEAD, neck);
  const legs: [number, number, number][] = [[0.24, 0.16, LEG_A], [0.24, -0.16, LEG_B], [-0.24, 0.16, LEG_C], [-0.24, -0.16, LEG_D]];
  for (const [x, z, part] of legs) b.box(0.1, 0.44, 0.1, [x, 0.22, z], FACE, part, [x, 0.44, z]);
  return b.build();
}

function duckModel() {
  const b = new Builder();
  const WHITE = 0xf7f3ea, BILL = 0xf2a33a, GREEN = 0x2f7d4a;
  b.blob(0.26, [1.35, 0.78, 0.95], [0, 0.3, 0], WHITE);
  b.box(0.16, 0.08, 0.18, [-0.33, 0.4, 0], WHITE, TAIL, [-0.24, 0.36, 0]);
  const neck: P3 = [0.18, 0.42, 0];
  b.blob(0.14, [1, 1, 1], [0.25, 0.6, 0], GREEN, HEAD, neck);
  b.box(0.16, 0.05, 0.11, [0.41, 0.57, 0], BILL, HEAD, neck);
  b.box(0.05, 0.16, 0.05, [0.02, 0.08, 0.08], BILL, LEG_A, [0.02, 0.16, 0.08]);
  b.box(0.12, 0.02, 0.09, [0.06, 0.01, 0.08], BILL, LEG_A, [0.02, 0.16, 0.08]);
  b.box(0.05, 0.16, 0.05, [0.02, 0.08, -0.08], BILL, LEG_B, [0.02, 0.16, -0.08]);
  b.box(0.12, 0.02, 0.09, [0.06, 0.01, -0.08], BILL, LEG_B, [0.02, 0.16, -0.08]);
  b.box(0.2, 0.06, 0.05, [-0.02, 0.33, 0.24], WHITE, FLIPPER, [0.05, 0.36, 0.2]);
  b.box(0.2, 0.06, 0.05, [-0.02, 0.33, -0.24], WHITE, FLIPPER, [0.05, 0.36, -0.2]);
  return b.build();
}

function lizardModel() {
  const b = new Builder();
  // light neutral colours: each lizard is tinted for its biome
  const SKIN = 0xffffff, BELLY = 0xd8d8d8;
  b.box(0.46, 0.11, 0.18, [0, 0.12, 0], SKIN);
  b.box(0.36, 0.04, 0.14, [0, 0.07, 0], BELLY);
  b.box(0.2, 0.1, 0.15, [0.31, 0.14, 0], SKIN, HEAD, [0.21, 0.13, 0]);
  b.box(0.46, 0.06, 0.08, [-0.44, 0.1, 0], BELLY, TAIL, [-0.22, 0.11, 0]);
  const legs: [number, number, number][] = [[0.15, 0.13, LEG_A], [0.15, -0.13, LEG_B], [-0.14, 0.13, LEG_C], [-0.14, -0.13, LEG_D]];
  for (const [x, z, part] of legs) b.box(0.06, 0.12, 0.06, [x, 0.06, z], SKIN, part, [x, 0.12, z]);
  return b.build();
}

function penguinModel() {
  const b = new Builder();
  const BLACK = 0x23272f, WHITE = 0xf3f3ef, ORANGE = 0xf29a38;
  b.blob(0.28, [0.95, 1.4, 0.9], [0, 0.42, 0], BLACK);
  b.blob(0.24, [0.62, 1.15, 0.78], [0.09, 0.39, 0], WHITE);
  const neck: P3 = [0, 0.72, 0];
  b.blob(0.17, [1, 1, 1], [0.02, 0.84, 0], BLACK, HEAD, neck);
  b.box(0.14, 0.05, 0.07, [0.19, 0.83, 0], ORANGE, HEAD, neck);
  b.box(0.06, 0.3, 0.1, [-0.02, 0.46, 0.25], BLACK, FLIPPER, [0, 0.6, 0.22]);
  b.box(0.06, 0.3, 0.1, [-0.02, 0.46, -0.25], BLACK, FLIPPER, [0, 0.6, -0.22]);
  b.box(0.15, 0.04, 0.09, [0.07, 0.02, 0.08], ORANGE, LEG_A, [0.0, 0.08, 0.08]);
  b.box(0.15, 0.04, 0.09, [0.07, 0.02, -0.08], ORANGE, LEG_B, [0.0, 0.08, -0.08]);
  return b.build();
}

function crabModel() {
  // a crab walks sideways: it moves along X with its claws pointing to +Z
  const b = new Builder();
  const SHELL = 0xe0603a, DARK = 0xb8432a, EYE = 0x1d1d1d;
  b.box(0.42, 0.14, 0.3, [0, 0.17, 0], SHELL);
  b.box(0.03, 0.12, 0.03, [0.07, 0.29, 0.1], SHELL, HEAD, [0.07, 0.24, 0.1]);
  b.box(0.03, 0.12, 0.03, [-0.07, 0.29, 0.1], SHELL, HEAD, [-0.07, 0.24, 0.1]);
  b.box(0.05, 0.05, 0.05, [0.07, 0.36, 0.1], EYE, HEAD, [0.07, 0.24, 0.1]);
  b.box(0.05, 0.05, 0.05, [-0.07, 0.36, 0.1], EYE, HEAD, [-0.07, 0.24, 0.1]);
  b.box(0.13, 0.1, 0.16, [0.17, 0.17, 0.25], DARK, TAIL, [0.12, 0.17, 0.15]);
  b.box(0.13, 0.1, 0.16, [-0.17, 0.17, 0.25], DARK, TAIL, [-0.12, 0.17, 0.15]);
  for (const [k, x] of [-0.13, 0, 0.13].entries()) {
    b.box(0.04, 0.16, 0.04, [x, 0.08, 0.19], DARK, k % 2 ? LEG_A : LEG_B, [x, 0.16, 0.16]);
    b.box(0.04, 0.16, 0.04, [x, 0.08, -0.19], DARK, k % 2 ? LEG_C : LEG_D, [x, 0.16, -0.16]);
  }
  return b.build();
}

function fishModel() {
  const b = new Builder();
  b.blob(0.13, [1.9, 0.95, 0.6], [0, 0, 0], 0xffffff);
  b.box(0.12, 0.07, 0.02, [0.02, 0.12, 0], 0xcfcfcf);
  b.box(0.15, 0.2, 0.03, [-0.31, 0, 0], 0xd9d9d9, TAIL, [-0.22, 0, 0]);
  return b.build();
}

/** per kind: leg swing (radians), how far it sinks when lying down, waddle, stride length, size */
const STYLE = [
  { leg: 0.55, sink: 0.36, waddle: 0, stride: 0.75, size: 1 }, // sheep
  { leg: 0.6, sink: 0.12, waddle: 0.12, stride: 0.35, size: 1 }, // duck
  { leg: 0.7, sink: 0.05, waddle: 0, stride: 0.45, size: 1.3 }, // lizard
  { leg: 0.5, sink: 0.06, waddle: 0.2, stride: 0.3, size: 1.05 }, // penguin
  { leg: 0.6, sink: 0.07, waddle: 0, stride: 0.3, size: 1.45 }, // crab
  { leg: 0, sink: 0, waddle: 0, stride: 0.5, size: 1 }, // fish
];

function animalMaterial(kind: number, time: { value: number }) {
  const s = STYLE[kind];
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aPart;
        attribute vec3 aPivot;
        attribute vec4 aAnim; // walk phase, moving (0..1), grazing, asleep
        attribute vec4 aMisc; // wool, airborne, swimming, flopping
        uniform float uTime;
        vec3 rotX(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x, p.y * c - p.z * s, p.y * s + p.z * c); }
        vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x * c + p.z * s, p.y, -p.x * s + p.z * c); }
        vec3 rotZ(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z); }`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          float gait = aAnim.x, mv = aAnim.y, graze = aAnim.z, sleep = aAnim.w;
          float wool = aMisc.x, air = aMisc.y, flop = aMisc.w;
          vec3 p = transformed;
          if (aPart > 1.5 && aPart < 5.5) {
            // legs: diagonal pairs step together; in the air they splay out
            float off = (aPart < 2.5 || aPart > 4.5) ? 0.0 : 3.14159;
            float a = sin(gait + off) * ${s.leg.toFixed(2)} * mv + (aPart < 3.5 ? 0.7 : -0.7) * air;
            p = rotZ(p - aPivot, a) + aPivot;
          } else if (aPart > 0.5 && aPart < 1.5) {
            float a = -graze * (0.85 + 0.12 * sin(uTime * 7.0 + gait)) - sleep * 0.3 + sin(gait * 2.0) * 0.06 * mv;
            p = rotZ(p - aPivot, a) + aPivot;
          } else if (aPart > 5.5 && aPart < 6.5) {
            float a = sin(uTime * (6.0 + 12.0 * flop) + gait) * (0.25 + 0.35 * mv + 0.5 * flop);
            p = rotY(p - aPivot, a) + aPivot;
          } else if (aPart > 7.5) {
            float a = (0.12 + 0.45 * air + 0.2 * mv) * sin(uTime * 10.0 + gait) * sign(aPivot.z);
            p = rotX(p - aPivot, a) + aPivot;
          }
          if (aPart > 6.5 && aPart < 7.5) {
            // the fleece: thin after a fire, puffed up when falling
            p = (p - vec3(0.0, 0.66, 0.0)) * (0.8 + 0.2 * wool + 0.25 * air) + vec3(0.0, 0.66, 0.0);
            #if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
              vColor.rgb = mix(vec3(0.07, 0.065, 0.06), vColor.rgb, wool);
            #endif
          }
          p.y += abs(sin(gait)) * 0.035 * mv;
          p = rotX(p, sin(gait) * ${s.waddle.toFixed(2)} * mv);
          p.y -= sleep * ${s.sink.toFixed(2)};
          p = rotX(p, flop * 1.45);
          transformed = p;
        }`);
  };
  mat.customProgramCacheKey = () => 'animal-' + kind;
  return mat;
}

interface View {
  kind: number;
  x: number; y: number; z: number; yaw: number;
  tx: number; ty: number; tz: number; tyaw: number;
  act: number; wool: number; twool: number;
  gait: number; move: number; graze: number; sleep: number; air: number; swim: number; flop: number;
  seen: number; tint: number;
}

// a rusty desert lizard on the pale sand, a fiery one on the dark volcanic rock
const LIZARD_TINT = [0x7fb54e, 0xc4622d, 0x9fb7c9, 0xe2582b, 0x4fae6c];
const FISH_TINT = [0xf09a3e, 0xb9c7d2, 0x6c8f5a, 0xe9c46a];
const DUCK_TINT = [0xffffff, 0xffffff, 0xb08a62];

export class AnimalRenderer {
  group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private anim: THREE.InstancedBufferAttribute[] = [];
  private misc: THREE.InstancedBufferAttribute[] = [];
  private views = new Map<number, View>();
  private frame = 0;
  private time = { value: 0 };
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private biome = 0;
  counts = new Array(ANIMAL_KINDS).fill(0);

  constructor(scene: THREE.Scene) {
    const models = [sheepModel(), duckModel(), lizardModel(), penguinModel(), crabModel(), fishModel()];
    for (let k = 0; k < ANIMAL_KINDS; k++) {
      const g = models[k];
      const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ANIMALS * 4), 4);
      const m = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ANIMALS * 4), 4);
      a.setUsage(THREE.DynamicDrawUsage);
      m.setUsage(THREE.DynamicDrawUsage);
      g.setAttribute('aAnim', a);
      g.setAttribute('aMisc', m);
      const mesh = new THREE.InstancedMesh(g, animalMaterial(k, this.time), MAX_ANIMALS);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.count = 0;
      mesh.frustumCulled = false;
      mesh.castShadow = k !== A_FISH;
      mesh.receiveShadow = true;
      for (let i = 0; i < MAX_ANIMALS; i++) mesh.setColorAt(i, this.col.set(0xffffff));
      this.meshes.push(mesh);
      this.anim.push(a);
      this.misc.push(m);
      this.group.add(mesh);
    }
    scene.add(this.group);
  }

  setBiome(b: number) {
    this.biome = b;
    for (const v of this.views.values()) v.tint = this.tintFor(v.kind, v.tint);
  }

  private tintFor(kind: number, id: number): number {
    if (kind === A_LIZARD) return LIZARD_TINT[this.biome] ?? LIZARD_TINT[0];
    if (kind === A_FISH) return FISH_TINT[id % FISH_TINT.length];
    if (kind === A_DUCK) return DUCK_TINT[id % DUCK_TINT.length];
    if (kind === A_CRAB) return id % 2 ? 0xffffff : 0xffd9c8;
    return 0xffffff;
  }

  /** the latest animal list from the worker */
  set(data: Float32Array) {
    this.frame++;
    for (let o = 0; o + ANIMAL_STRIDE <= data.length; o += ANIMAL_STRIDE) {
      const id = data[o];
      let v = this.views.get(id);
      const x = data[o + 2], y = data[o + 3], z = data[o + 4];
      if (!v) {
        const kind = data[o + 1];
        v = {
          kind, x, y, z, yaw: data[o + 5], tx: x, ty: y, tz: z, tyaw: data[o + 5], act: 0, wool: data[o + 7], twool: data[o + 7],
          gait: (id * 1.7) % 6.28, move: 0, graze: 0, sleep: 0, air: 0, swim: 0, flop: 0, seen: 0, tint: 0,
        };
        v.tint = this.tintFor(kind, id);
        this.views.set(id, v);
      }
      v.tx = x; v.ty = y; v.tz = z;
      v.tyaw = data[o + 5];
      v.act = data[o + 6];
      v.twool = data[o + 7];
      v.seen = this.frame;
    }
    for (const [id, v] of this.views) if (v.seen !== this.frame) this.views.delete(id);
  }

  update(dt: number, time: number) {
    this.time.value = time;
    const k = 1 - Math.exp(-dt * 12);
    const ease = (cur: number, on: boolean, rate: number) => cur + ((on ? 1 : 0) - cur) * Math.min(1, dt * rate);
    const n = new Array(ANIMAL_KINDS).fill(0);
    const d = this.dummy;
    for (const [id, v] of this.views) {
      const kind = v.kind;
      if (Math.hypot(v.tx - v.x, v.ty - v.y, v.tz - v.z) > 6) { v.x = v.tx; v.y = v.ty; v.z = v.tz; }
      const ox = v.x, oz = v.z;
      v.x += (v.tx - v.x) * k;
      v.y += (v.ty - v.y) * (v.act === ACT_AIR ? Math.min(1, k * 1.6) : k);
      v.z += (v.tz - v.z) * k;
      let dy = v.tyaw - v.yaw;
      dy -= Math.round(dy / (Math.PI * 2)) * Math.PI * 2;
      v.yaw += dy * Math.min(1, dt * 9);
      const moved = Math.hypot(v.x - ox, v.z - oz);
      const st = STYLE[kind];
      v.gait += moved / st.stride * Math.PI + (v.act === ACT_SWIM ? dt * 5 : 0) + (v.act === ACT_FLOP ? dt * 14 : 0);
      v.move += (Math.min(1, moved / Math.max(1e-4, dt) / 0.8) - v.move) * Math.min(1, dt * 8);
      v.graze = ease(v.graze, v.act === ACT_GRAZE, 4);
      v.sleep = ease(v.sleep, v.act === ACT_SLEEP, 2);
      v.air = ease(v.air, v.act === ACT_AIR, 6);
      v.swim = ease(v.swim, v.act === ACT_SWIM, 4);
      v.flop = ease(v.flop, v.act === ACT_FLOP, 6);
      v.wool += (v.twool - v.wool) * Math.min(1, dt * 3);

      const i = n[kind]++;
      if (i >= MAX_ANIMALS) continue;
      const mesh = this.meshes[kind];
      d.position.set(v.x, v.y, v.z);
      d.rotation.set(0, v.yaw, 0);
      d.scale.setScalar(st.size * (0.92 + ((id * 37) % 17) / 100));
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      mesh.setColorAt(i, this.col.set(v.tint));
      this.anim[kind].setXYZW(i, v.gait, v.move, v.graze, v.sleep);
      this.misc[kind].setXYZW(i, v.wool, v.air, v.swim, v.flop);
    }
    for (let kind = 0; kind < ANIMAL_KINDS; kind++) {
      const mesh = this.meshes[kind];
      mesh.count = Math.min(MAX_ANIMALS, n[kind]);
      if (!n[kind]) continue;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.anim[kind].needsUpdate = true;
      this.misc[kind].needsUpdate = true;
    }
    this.counts = n;
  }

  /** where each animal is drawn: kind, x, y, z (for the tests and the camera) */
  get positions(): number[] {
    const out: number[] = [];
    for (const v of this.views.values()) out.push(v.kind, v.x, v.y, v.z);
    return out;
  }
}

