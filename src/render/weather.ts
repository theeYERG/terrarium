// Weather and seasons on screen (v3): rain, snow and dust storms as GPU particles around the
// view, lightning bolts with a flash, auroras and shooting stars at night, falling autumn
// leaves and spring blossom. Also the shared uniforms that whiten the ground with snow, tint
// grass and leaves with the seasons and make the ground look wet in the rain.

import * as THREE from 'three';
import { TREE_STRIDE } from '../sim/protocol.ts';

/** read by the terrain, tree and decoration shaders */
export const seasonUniforms = {
  uSnowAmt: { value: 0 },
  uSnowFloor: { value: 99 },
  uGreen: { value: new THREE.Vector3(1, 1, 1) },
  uWet: { value: 0 },
};

/** snow cover: on upward faces, above the snow floor, patchy while it's thin */
export const SNOW_GLSL = /* glsl */ `
  uniform float uSnowAmt;
  uniform float uSnowFloor;
  uniform vec3 uGreen;
  uniform float uWet;
  float snowH(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float snowN(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(snowH(i), snowH(i + vec2(1.0, 0.0)), f.x), mix(snowH(i + vec2(0.0, 1.0)), snowH(i + vec2(1.0, 1.0)), f.x), f.y); }
  float snowCover(vec3 wp, vec3 wn) {
    if (uSnowAmt <= 0.001) return 0.0;
    float up = smoothstep(0.3, 0.7, wn.y);
    float n = snowN(wp.xz * 0.45) * 0.6 + snowN(wp.xz * 1.7 + 7.0) * 0.4;
    float alt = smoothstep(uSnowFloor - 0.8 + n * 2.0, uSnowFloor + 1.0 + n * 2.0, wp.y);
    float amt = clamp(uSnowAmt * 1.4 - n * 0.5, 0.0, 1.0);
    return up * alt * smoothstep(0.0, 0.3, amt);
  }
  const vec3 SNOW_COL = vec3(0.86, 0.9, 0.96);
`;

export interface LeafUniforms {
  uLeafCol: { value: THREE.Color };
  uLeafMix: { value: number };
}

/**
 * Snow settles on top of this material (trees, rocks, bushes) and green parts follow the
 * season. With leaf uniforms the whole crown can turn a colour (autumn, blossom, bare winter).
 */
export function seasonal(mat: THREE.MeshStandardMaterial, leaf?: LeafUniforms) {
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, seasonUniforms);
    if (leaf) Object.assign(sh.uniforms, leaf);
    sh.vertexShader = 'varying vec3 vSW;\n' + sh.vertexShader.replace('#include <worldpos_vertex>', /* glsl */ `
      #include <worldpos_vertex>
      {
        vec4 sp = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          sp = instanceMatrix * sp;
        #endif
        vSW = (modelMatrix * sp).xyz;
      }`);
    sh.fragmentShader = SNOW_GLSL + 'varying vec3 vSW;\n' + (leaf ? 'uniform vec3 uLeafCol;\nuniform float uLeafMix;\n' : '') + sh.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
      {
        // green things follow the season (yellowing in autumn, dull in winter)
        float green = clamp((diffuseColor.g - max(diffuseColor.r, diffuseColor.b)) * 6.0, 0.0, 1.0);
        diffuseColor.rgb *= mix(vec3(1.0), uGreen, green);
        ${leaf ? 'float lum = dot(diffuseColor.rgb, vec3(0.3, 0.55, 0.15));\n        diffuseColor.rgb = mix(diffuseColor.rgb, uLeafCol * (0.45 + lum * 1.6), uLeafMix);' : ''}
      }`)
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
      {
        vec3 wn = inverseTransformDirection(normal, viewMatrix);
        diffuseColor.rgb = mix(diffuseColor.rgb, SNOW_COL, snowCover(vSW, wn) * 0.95);
      }`);
  };
  mat.customProgramCacheKey = () => (leaf ? 'seasonal-leaf' : 'seasonal') + (mat.side === THREE.DoubleSide ? '-2' : '');
}

/** the main thread's copy of the worker's climate (see Climate.pack) */
export interface ClimateState {
  yearT: number; weather: number; intensity: number; cloud: number; windX: number; windZ: number;
  air: number; blizzard: boolean; seasonLock: number; forced: number; snowAmt: number; snowFloor: number;
  snowLine: number; yearLength: number;
}
export function readClimate(a: number[] | undefined): ClimateState {
  const v = (k: number, d: number) => (a && a.length > k ? a[k] : d);
  return {
    yearT: v(0, 0.2), weather: v(1, 0), intensity: v(2, 0), cloud: v(3, 0.08), windX: v(4, 1), windZ: v(5, 0), air: v(6, 18),
    blizzard: v(7, 0) > 0.5, seasonLock: v(8, -1), forced: v(9, -1), snowAmt: v(10, 0), snowFloor: v(11, 99), snowLine: v(12, 99), yearLength: v(13, 720),
  };
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** how strongly each biome's greenery follows the seasons */
const SEASON_STRENGTH = [1, 0.3, 0.6, 0.5, 0.15];
/** grass / greenery tint through the year (spring fresh, summer as is, autumn golden, winter dull) */
const GREEN_KEYS: [number, [number, number, number]][] = [
  [0, [0.95, 1.08, 0.85]], [0.18, [1, 1, 1]], [0.47, [1, 1, 1]], [0.6, [1.3, 0.97, 0.55]], [0.72, [1.18, 0.9, 0.6]],
  [0.84, [0.93, 0.85, 0.7]], [0.96, [0.93, 0.87, 0.72]], [1, [0.95, 1.08, 0.85]],
];
export function greenTint(yearT: number, biome: number, out: THREE.Vector3) {
  let k = 0;
  while (k < GREEN_KEYS.length - 2 && yearT > GREEN_KEYS[k + 1][0]) k++;
  const [t0, a] = GREEN_KEYS[k], [t1, b] = GREEN_KEYS[k + 1];
  const f = smooth(0, 1, (yearT - t0) / Math.max(1e-4, t1 - t0));
  const s = SEASON_STRENGTH[biome] ?? 1;
  out.set(1 + (a[0] + (b[0] - a[0]) * f - 1) * s, 1 + (a[1] + (b[1] - a[1]) * f - 1) * s, 1 + (a[2] + (b[2] - a[2]) * f - 1) * s);
}

// ───────────────────────────── precipitation particles ─────────────────────────────

const PARTICLE_COMMON = /* glsl */ `
  attribute vec4 aSeed;
  uniform float uTime, uAmount, uSpeed, uBoxW, uBoxH, uAlpha, uDrift;
  uniform vec3 uCenter;
  uniform vec2 uWind;
  varying float vA;
  varying vec2 vUv;
`;

function streakMaterial(color: THREE.Color, len: number, width: number) {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    // the ribbon is built in the shader and can face either way
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 }, uAmount: { value: 0 }, uSpeed: { value: 26 }, uBoxW: { value: 100 }, uBoxH: { value: 50 }, uAlpha: { value: 0.35 },
      uDrift: { value: 1 }, uCenter: { value: new THREE.Vector3() }, uWind: { value: new THREE.Vector2() },
      uLen: { value: len }, uWidth: { value: width }, uColor: { value: color }, uScale: { value: 1 },
    },
    vertexShader: PARTICLE_COMMON + /* glsl */ `
      uniform float uLen, uWidth, uScale;
      void main() {
        vUv = position.xy;
        vA = 0.0;
        if (aSeed.w > uAmount) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float j = fract(aSeed.w * 7.31 + aSeed.x * 3.1);
        float fall = uSpeed * (0.8 + 0.4 * j);
        float ty = mod(aSeed.z * uBoxH - uTime * fall, uBoxH);
        vec2 hv = uWind * uDrift;
        vec2 base = aSeed.xy * uBoxW + hv * uTime;
        vec2 rel = mod(base - uCenter.xz + uBoxW * 0.5, uBoxW) - uBoxW * 0.5;
        vec3 head = vec3(uCenter.x + rel.x, uCenter.y - uBoxH * 0.4 + ty, uCenter.z + rel.y);
        vec3 tail = head - normalize(vec3(hv.x, -fall, hv.y)) * uLen * uScale * (0.7 + 0.6 * j);
        vec4 h = viewMatrix * vec4(head, 1.0);
        vec4 t = viewMatrix * vec4(tail, 1.0);
        vec3 side = normalize(cross(t.xyz - h.xyz, h.xyz));
        vec4 mv = mix(h, t, position.y);
        mv.xyz += side * position.x * uWidth * (0.6 + 0.4 * uScale) * (1.0 + 0.012 * -h.z);
        gl_Position = projectionMatrix * mv;
        float edge = 1.0 - smoothstep(uBoxW * 0.3, uBoxW * 0.5, length(rel));
        float vert = smoothstep(0.0, 0.1, ty / uBoxH) * (1.0 - smoothstep(0.85, 1.0, ty / uBoxH));
        float near = smoothstep(0.8, 3.0, -h.z);
        vA = uAlpha * edge * vert * near * (1.0 - position.y * 0.8);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vA;
      varying vec2 vUv;
      void main() {
        float a = vA * (1.0 - abs(vUv.x) * 1.6);
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

function flakeMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    uniforms: {
      uTime: { value: 0 }, uAmount: { value: 0 }, uSpeed: { value: 2.2 }, uBoxW: { value: 90 }, uBoxH: { value: 46 }, uAlpha: { value: 0.9 },
      uDrift: { value: 1 }, uCenter: { value: new THREE.Vector3() }, uWind: { value: new THREE.Vector2() },
      uSize: { value: 0.22 }, uColor: { value: new THREE.Color(1, 1, 1) }, uScale: { value: 1 },
    },
    vertexShader: PARTICLE_COMMON + /* glsl */ `
      uniform float uSize, uScale;
      void main() {
        vUv = position.xy;
        vA = 0.0;
        if (aSeed.w > uAmount) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
        float j = fract(aSeed.w * 7.31 + aSeed.x * 3.1);
        float fall = uSpeed * (0.7 + 0.6 * j);
        float ty = mod(aSeed.z * uBoxH - uTime * fall, uBoxH);
        vec2 sway = vec2(sin(uTime * (0.9 + j) + aSeed.x * 40.0), cos(uTime * (0.7 + j) + aSeed.y * 40.0)) * 0.7;
        vec2 base = aSeed.xy * uBoxW + uWind * uDrift * uTime + sway;
        vec2 rel = mod(base - uCenter.xz + uBoxW * 0.5, uBoxW) - uBoxW * 0.5;
        vec3 p = vec3(uCenter.x + rel.x, uCenter.y - uBoxH * 0.4 + ty, uCenter.z + rel.y);
        vec4 mv = viewMatrix * vec4(p, 1.0);
        mv.xy += position.xy * uSize * (0.75 + 0.25 * uScale) * (0.6 + 0.8 * j) * (1.0 + 0.01 * -mv.z);
        gl_Position = projectionMatrix * mv;
        float edge = 1.0 - smoothstep(uBoxW * 0.3, uBoxW * 0.5, length(rel));
        float vert = smoothstep(0.0, 0.08, ty / uBoxH) * (1.0 - smoothstep(0.85, 1.0, ty / uBoxH));
        vA = uAlpha * edge * vert * smoothstep(0.6, 2.0, -mv.z);
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying float vA;
      varying vec2 vUv;
      void main() {
        float a = vA * smoothstep(0.5, 0.15, length(vUv));
        if (a < 0.004) discard;
        gl_FragColor = vec4(uColor, a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

function particleMesh(count: number, mat: THREE.ShaderMaterial, quad: number[]) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(quad, 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  const seeds = new Float32Array(count * 4);
  for (let k = 0; k < seeds.length; k++) seeds[k] = Math.random();
  g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  g.instanceCount = count;
  const m = new THREE.Mesh(g, mat);
  m.frustumCulled = false;
  m.renderOrder = 3;
  m.visible = false;
  return m;
}

// ───────────────────────────── lightning ─────────────────────────────

interface Bolt { meshes: THREE.Mesh[]; age: number; life: number }

function boltPath(from: THREE.Vector3, to: THREE.Vector3, steps: number, jag: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let k = 0; k <= steps; k++) {
    const f = k / steps;
    const p = from.clone().lerp(to, f);
    if (k > 0 && k < steps) {
      const s = jag * Math.sin(Math.PI * f) + jag * 0.3;
      p.x += (Math.random() - 0.5) * s;
      p.z += (Math.random() - 0.5) * s;
      p.y += (Math.random() - 0.5) * s * 0.3;
    }
    pts.push(p);
  }
  return pts;
}

/** camera-facing ribbons along a few polylines */
function ribbon(paths: THREE.Vector3[][], widths: number[], eye: THREE.Vector3): THREE.BufferGeometry {
  const pos: number[] = [];
  const d = new THREE.Vector3(), side = new THREE.Vector3(), toEye = new THREE.Vector3();
  paths.forEach((pts, pi) => {
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k], b = pts[k + 1];
      const w = widths[pi] * (1 - (k / pts.length) * 0.3);
      d.subVectors(b, a);
      toEye.subVectors(eye, a);
      side.crossVectors(d, toEye).normalize().multiplyScalar(w);
      pos.push(a.x - side.x, a.y - side.y, a.z - side.z, a.x + side.x, a.y + side.y, a.z + side.z, b.x + side.x, b.y + side.y, b.z + side.z);
      pos.push(a.x - side.x, a.y - side.y, a.z - side.z, b.x + side.x, b.y + side.y, b.z + side.z, b.x - side.x, b.y - side.y, b.z - side.z);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

// ───────────────────────────── the weather renderer ─────────────────────────────

const AUTUMN = [0xe8762c, 0xc8402a, 0xe8b830, 0xd89030, 0xb8542a];
const BLOSSOM = [0xf6b8d0, 0xfde6ef, 0xf3a6c4];
const MAX_LEAVES = 360;

export class WeatherFX {
  group = new THREE.Group();
  /** sky flash from lightning (0..1), read by the sky */
  flash = 0;
  /** how much rain is falling where the camera looks (0..1), for the sound */
  rainHere = 0;
  /** lightning bolts drawn so far (for the tests) */
  bolts = 0;
  /** how brightly the aurora shines (0..1) */
  get auroraLevel(): number { return this.auroraMat.uniforms.uStrength.value as number; }
  /** a shooting star is crossing the sky right now */
  get shootingStar(): boolean { return this.starAge >= 0; }
  private rain: THREE.Mesh;
  private snow: THREE.Mesh;
  private dust: THREE.Mesh;
  private rainMat = streakMaterial(new THREE.Color(0.72, 0.8, 0.92), 1.1, 0.035);
  private dustMat = streakMaterial(new THREE.Color(0.86, 0.72, 0.52), 2.6, 0.32);
  private snowMat = flakeMaterial();
  private live: Bolt[] = [];
  private boltCore = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 3.4, 4.2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
  private boltHalo = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 0.6, 1.1), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, side: THREE.DoubleSide });
  private light = new THREE.PointLight(0xd6deff, 0, 220, 1.4);
  private aurora: THREE.Mesh;
  private auroraMat: THREE.ShaderMaterial;
  private star: THREE.Line;
  private starT = 6;
  private starAge = -1;
  private starFrom = new THREE.Vector3();
  private starDir = new THREE.Vector3();
  private leaves: THREE.InstancedMesh;
  private lp = new Float32Array(MAX_LEAVES * 3);
  private lv = new Float32Array(MAX_LEAVES * 3);
  private lrot = new Float32Array(MAX_LEAVES * 3);
  private lage = new Float32Array(MAX_LEAVES);
  private lground = new Float32Array(MAX_LEAVES);
  private nLeaves = 0;
  private leafAcc = 0;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();
  private rainA = 0;
  private snowA = 0;
  private dustA = 0;

  constructor(scene: THREE.Scene, center: THREE.Vector3) {
    const streakQuad = [-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0];
    const flakeQuad = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];
    this.rain = particleMesh(7000, this.rainMat, streakQuad);
    this.snow = particleMesh(6000, this.snowMat, flakeQuad);
    this.dust = particleMesh(3500, this.dustMat, streakQuad);
    this.dustMat.uniforms.uSpeed.value = 1.1;
    this.dustMat.uniforms.uDrift.value = 1.6;
    this.dustMat.uniforms.uAlpha.value = 0.3;
    this.group.add(this.rain, this.snow, this.dust);

    // one light for every strike, created up front so the shaders never need recompiling
    this.light.position.copy(center);
    this.group.add(this.light);

    // aurora: three wavy curtains far beyond the island
    this.auroraMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uStrength: { value: 0 }, uCenter: { value: center.clone() } },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uCenter;
        attribute float aCurtain;
        varying vec2 vUv;
        varying float vC;
        void main() {
          float u = position.x + 0.5, v = position.y + 0.5;
          vUv = vec2(u, v);
          vC = aCurtain;
          float a0 = aCurtain * 2.1 + 0.4;
          float ang = a0 + u * 1.5;
          float r = 330.0 + sin(u * 9.0 + uTime * 0.13 + aCurtain * 4.0) * 30.0 + sin(u * 23.0 - uTime * 0.21) * 10.0;
          vec3 p = uCenter + vec3(cos(ang) * r, 5.0 + aCurtain * 18.0 + v * (150.0 + 30.0 * sin(u * 5.0 + uTime * 0.1)), sin(ang) * r);
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uStrength;
        varying vec2 vUv;
        varying float vC;
        void main() {
          float u = vUv.x, v = vUv.y;
          float rays = 0.72 + 0.28 * sin(u * 90.0 + sin(u * 17.0 + uTime * 0.4 + vC * 3.0) * 5.0) * sin(u * 37.0 - uTime * 0.25 + vC);
          float shim = 0.6 + 0.4 * sin(u * 9.0 - uTime * 0.6 + vC * 5.0);
          // a bright lower hem that fades upward, soft at the curtain ends
          float a = smoothstep(0.0, 0.06, v) * (1.0 - smoothstep(0.15, 1.0, v)) * smoothstep(0.0, 0.15, u) * (1.0 - smoothstep(0.85, 1.0, u));
          vec3 col = mix(vec3(0.15, 1.0, 0.55), vec3(0.6, 0.3, 1.0), smoothstep(0.25, 0.9, v));
          float k = a * rays * shim * uStrength;
          if (k < 0.003) discard;
          gl_FragColor = vec4(col * k * 1.15, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const curtains: THREE.BufferGeometry[] = [];
    for (let c = 0; c < 3; c++) {
      const g = new THREE.PlaneGeometry(1, 1, 120, 1);
      g.setAttribute('aCurtain', new THREE.Float32BufferAttribute(new Array(g.attributes.position.count).fill(c), 1));
      curtains.push(g);
    }
    const ag = new THREE.BufferGeometry();
    const merged = mergeSimple(curtains);
    ag.setAttribute('position', merged.position);
    ag.setAttribute('aCurtain', merged.aCurtain);
    ag.setIndex(merged.index);
    this.aurora = new THREE.Mesh(ag, this.auroraMat);
    this.aurora.frustumCulled = false;
    this.aurora.renderOrder = -8;
    this.aurora.visible = false;
    this.group.add(this.aurora);

    // a shooting star: a bright head and a fading tail
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
    sg.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 0.8, 0.85, 1, 0], 4));
    this.star = new THREE.Line(sg, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }));
    this.star.frustumCulled = false;
    this.star.visible = false;
    this.star.renderOrder = -7;
    this.group.add(this.star);

    // falling leaves and petals
    const lg = new THREE.PlaneGeometry(0.3, 0.2);
    this.leaves = new THREE.InstancedMesh(lg, new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), MAX_LEAVES);
    this.leaves.count = 0;
    this.leaves.frustumCulled = false;
    this.leaves.castShadow = false;
    this.leaves.setColorAt(0, new THREE.Color());
    this.group.add(this.leaves);

    scene.add(this.group);
  }

  /** a lightning strike at (x, y, z): a jagged bolt from the clouds, forks, a flash */
  lightning(x: number, y: number, z: number, eye: THREE.Vector3) {
    const to = new THREE.Vector3(x, y, z);
    const from = new THREE.Vector3(x + (Math.random() - 0.5) * 22, y + 75, z + (Math.random() - 0.5) * 22);
    const main = boltPath(from, to, 18, 5);
    const paths = [main];
    const widths = [0.32];
    for (let f = 0; f < 3; f++) {
      const k = 3 + Math.floor(Math.random() * 10);
      const a = main[k];
      const end = a.clone().add(new THREE.Vector3((Math.random() - 0.5) * 26, -10 - Math.random() * 14, (Math.random() - 0.5) * 26));
      paths.push(boltPath(a, end, 7, 3));
      widths.push(0.16);
    }
    const core = new THREE.Mesh(ribbon(paths, widths, eye), this.boltCore.clone());
    const halo = new THREE.Mesh(ribbon(paths, widths.map((w) => w * 6), eye), this.boltHalo.clone());
    for (const m of [core, halo]) { m.frustumCulled = false; m.renderOrder = 4; this.group.add(m); }
    this.live.push({ meshes: [core, halo], age: 0, life: 0.42 });
    this.light.position.set(x, y + 8, z);
    this.bolts++;
  }

  update(dt: number, time: number, camera: THREE.Camera, target: THREE.Vector3, c: ClimateState, night: number, biome: number, trees: Float32Array) {
    // ── precipitation ──
    const dist = camera.position.distanceTo(target);
    const boxW = THREE.MathUtils.clamp(dist * 0.95, 45, 140);
    const center = new THREE.Vector3(target.x, Math.max(target.y, 30) + 6, target.z);
    const wet = c.weather === 2 || c.weather === 3 || c.weather === 4;
    // above the snow line it snows, below it rains
    const snowy = c.weather === 4 || target.y + 4 > c.snowLine;
    // eased, so a change of weather (or crossing the snow line) fades rather than pops
    const ease = Math.min(1, dt / 2.5);
    this.rainA += ((wet && !snowy ? c.intensity * (c.weather === 3 ? 1 : 0.65) : 0) - this.rainA) * ease;
    this.snowA += ((wet && snowy ? c.intensity * (c.blizzard ? 1 : 0.6) : 0) - this.snowA) * ease;
    this.dustA += ((c.weather === 5 ? c.intensity : 0) - this.dustA) * ease;
    const rainAmt = this.rainA, snowAmt = this.snowA, dustAmt = this.dustA;
    this.rainHere = rainAmt;
    const set = (mesh: THREE.Mesh, mat: THREE.ShaderMaterial, amt: number, h: number, drift: number) => {
      mesh.visible = amt > 0.01;
      if (!mesh.visible) return;
      const u = mat.uniforms;
      u.uTime.value = time;
      u.uAmount.value = amt;
      u.uBoxW.value = boxW;
      u.uBoxH.value = h;
      u.uCenter.value.copy(center);
      u.uWind.value.set(c.windX, c.windZ);
      u.uDrift.value = drift;
      u.uScale.value = boxW / 45;
    };
    set(this.rain, this.rainMat, rainAmt, 52, 1);
    set(this.snow, this.snowMat, snowAmt, 46, c.blizzard ? 1.2 : 0.8);
    this.snowMat.uniforms.uSpeed.value = c.blizzard ? 3.6 : 2.0;
    set(this.dust, this.dustMat, dustAmt, 26, 1.6);
    this.rainMat.uniforms.uAlpha.value = 0.3 + 0.2 * (1 - night);

    // the ground darkens and shines in the rain, and dries off slowly afterwards
    const su = seasonUniforms;
    const wantWet = wet && !snowy && c.intensity > 0.15 ? 1 : 0;
    su.uWet.value += (wantWet - su.uWet.value) * Math.min(1, dt / (wantWet ? 8 : 45));
    su.uSnowAmt.value = c.snowAmt;
    su.uSnowFloor.value = c.snowFloor;
    greenTint(c.yearT, biome, su.uGreen.value);

    // ── lightning ──
    let flash = 0;
    for (let k = this.live.length - 1; k >= 0; k--) {
      const b = this.live[k];
      b.age += dt;
      const t = b.age / b.life;
      // two or three quick strobes, then a fade
      const strobe = t < 0.12 ? 1 : t < 0.2 ? 0.25 : t < 0.32 ? 0.95 : Math.max(0, 1 - (t - 0.32) / 0.68);
      flash = Math.max(flash, strobe);
      for (const m of b.meshes) (m.material as THREE.MeshBasicMaterial).opacity = strobe * (m === b.meshes[0] ? 1 : 0.22);
      if (t >= 1) {
        for (const m of b.meshes) { this.group.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
        this.live.splice(k, 1);
      }
    }
    // a bolt out of a clear blue sky flashes far less than one in a dark storm or at night
    const dark = 0.12 + 0.88 * Math.max(night, Math.min(1, c.cloud * 1.2));
    this.flash = flash * dark;
    this.light.intensity = flash * 1300 * dark * dark;

    // ── aurora: always on tundra nights, on clear winter nights elsewhere ──
    const winter = smooth(0.7, 0.78, c.yearT) * (1 - smooth(0.97, 1, c.yearT));
    const auroraWant = (biome === 2 ? 1 : biome === 0 ? winter * 0.8 : 0) * Math.pow(night, 2) * (1 - smooth(0.3, 0.8, c.cloud));
    this.auroraMat.uniforms.uStrength.value += (auroraWant - this.auroraMat.uniforms.uStrength.value) * Math.min(1, dt * 0.5);
    this.auroraMat.uniforms.uTime.value = time;
    this.aurora.visible = this.auroraMat.uniforms.uStrength.value > 0.01;

    // ── shooting stars on clear nights ──
    this.starT -= dt;
    if (this.starAge < 0 && this.starT <= 0 && night > 0.7 && c.cloud < 0.4) {
      this.starAge = 0;
      this.starT = 5 + Math.random() * 10;
      const az = Math.random() * Math.PI * 2, el = 0.45 + Math.random() * 0.5;
      this.starFrom.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)).multiplyScalar(560);
      this.starDir.set(-Math.sin(az), -0.35 - Math.random() * 0.3, Math.cos(az)).normalize().multiplyScalar(Math.random() < 0.5 ? 1 : -1);
      this.starDir.y = -Math.abs(this.starDir.y);
    }
    if (this.starAge >= 0) {
      this.starAge += dt;
      const t = this.starAge / 0.75;
      if (t >= 1) { this.starAge = -1; this.star.visible = false; } else {
        const head = this.starFrom.clone().addScaledVector(this.starDir, t * 260).add(camera.position);
        const tail = head.clone().addScaledVector(this.starDir, -40 * Math.sin(Math.PI * Math.min(1, t * 1.4)));
        const p = this.star.geometry.attributes.position as THREE.BufferAttribute;
        p.setXYZ(0, head.x, head.y, head.z);
        p.setXYZ(1, tail.x, tail.y, tail.z);
        p.needsUpdate = true;
        (this.star.material as THREE.LineBasicMaterial).opacity = Math.sin(Math.PI * t) * night;
        this.star.visible = true;
      }
    }

    this.updateLeaves(dt, c, biome, trees);
  }

  /** autumn leaves and spring blossom drifting down from the broadleaf trees of the meadow */
  private updateLeaves(dt: number, c: ClimateState, biome: number, trees: Float32Array) {
    const y = c.yearT;
    const autumn = smooth(0.52, 0.58, y) * (1 - smooth(0.74, 0.8, y));
    const spring = 1 - smooth(0.16, 0.22, y);
    const rate = biome === 0 ? autumn * 0.45 + spring * 0.3 : 0;
    if (rate > 0 && trees.length) {
      this.leafAcc += dt * rate * (trees.length / TREE_STRIDE) * (1 + Math.hypot(c.windX, c.windZ) * 0.15);
      while (this.leafAcc >= 1 && this.nLeaves < MAX_LEAVES) {
        this.leafAcc -= 1;
        const o = Math.floor(Math.random() * (trees.length / TREE_STRIDE)) * TREE_STRIDE;
        const kind = trees[o + 7], state = trees[o + 1], seed = trees[o + 9], grown = trees[o + 10];
        const h = trees[o + 8] * (0.18 + 0.82 * grown);
        if ((kind !== 0 && kind !== 2) || state !== 0 || grown < 0.6) continue;
        const blossomTree = Math.floor(Math.abs(seed)) % 100 < 45;
        if (autumn < 0.1 && !blossomTree) continue;
        const k = this.nLeaves++;
        const a = Math.random() * Math.PI * 2, r = Math.random() * h * 0.3;
        this.lp[k * 3] = trees[o + 4] + Math.cos(a) * r;
        this.lp[k * 3 + 1] = trees[o + 5] + h * (0.55 + Math.random() * 0.3);
        this.lp[k * 3 + 2] = trees[o + 6] + Math.sin(a) * r;
        this.lv[k * 3] = this.lv[k * 3 + 2] = 0;
        this.lv[k * 3 + 1] = -0.6;
        this.lrot[k * 3] = Math.random() * 6; this.lrot[k * 3 + 1] = Math.random() * 6; this.lrot[k * 3 + 2] = Math.random();
        this.lage[k] = 0;
        this.lground[k] = trees[o + 5] + 0.05;
        const pal = autumn >= 0.1 ? AUTUMN : BLOSSOM;
        this.leaves.setColorAt(k, this.col.set(pal[Math.floor(Math.random() * pal.length)]));
      }
      if (this.leafAcc > 1) this.leafAcc = 1;
    }
    if (this.nLeaves === 0) { this.leaves.count = 0; return; }
    const d = this.dummy;
    for (let k = 0; k < this.nLeaves; k++) {
      this.lage[k] += dt;
      const i3 = k * 3;
      const onGround = this.lp[i3 + 1] <= this.lground[k];
      if (!onGround) {
        // flutter: sway sideways, tumble, drift with the wind
        const ph = this.lrot[i3 + 2] * 30 + this.lage[k] * (2 + this.lrot[i3 + 2] * 2);
        this.lv[i3] += (c.windX * 0.5 - this.lv[i3]) * dt * 1.5 + Math.cos(ph) * dt * 2;
        this.lv[i3 + 2] += (c.windZ * 0.5 - this.lv[i3 + 2]) * dt * 1.5 + Math.sin(ph * 1.3) * dt * 2;
        this.lv[i3 + 1] += (-0.9 - this.lv[i3 + 1]) * dt * 2;
        this.lp[i3] += this.lv[i3] * dt;
        this.lp[i3 + 1] += this.lv[i3 + 1] * dt;
        this.lp[i3 + 2] += this.lv[i3 + 2] * dt;
        this.lrot[i3] += dt * 3;
        this.lrot[i3 + 1] += dt * 2.2;
      } else {
        this.lp[i3 + 1] = this.lground[k]; // landed: lies flat until it fades
      }
      const life = 14;
      if (this.lage[k] > life) {
        // recycle: move the last one into this slot
        const l = --this.nLeaves;
        if (k !== l) {
          for (let q = 0; q < 3; q++) { this.lp[i3 + q] = this.lp[l * 3 + q]; this.lv[i3 + q] = this.lv[l * 3 + q]; this.lrot[i3 + q] = this.lrot[l * 3 + q]; }
          this.lage[k] = this.lage[l];
          this.lground[k] = this.lground[l];
          this.leaves.getColorAt(l, this.col);
          this.leaves.setColorAt(k, this.col);
        }
        k--;
        continue;
      }
      const s = Math.min(1, this.lage[k] * 4) * (1 - smooth(life - 2, life, this.lage[k]));
      d.position.set(this.lp[i3], this.lp[i3 + 1], this.lp[i3 + 2]);
      if (onGround) d.rotation.set(-Math.PI / 2, 0, this.lrot[i3 + 1]);
      else d.rotation.set(this.lrot[i3], this.lrot[i3 + 1], 0);
      d.scale.setScalar(Math.max(0.001, s));
      d.updateMatrix();
      this.leaves.setMatrixAt(k, d.matrix);
    }
    this.leaves.count = this.nLeaves;
    this.leaves.instanceMatrix.needsUpdate = true;
    if (this.leaves.instanceColor) this.leaves.instanceColor.needsUpdate = true;
  }
}

/** merge indexed plane geometries with a per-vertex curtain attribute */
function mergeSimple(gs: THREE.BufferGeometry[]) {
  const pos: number[] = [], cur: number[] = [], idx: number[] = [];
  let base = 0;
  for (const g of gs) {
    const p = g.attributes.position.array, c = g.attributes.aCurtain.array;
    for (let k = 0; k < p.length; k++) pos.push(p[k]);
    for (let k = 0; k < c.length; k++) cur.push(c[k]);
    const ix = g.index!.array;
    for (let k = 0; k < ix.length; k++) idx.push(ix[k] + base);
    base += g.attributes.position.count;
  }
  return { position: new THREE.Float32BufferAttribute(pos, 3), aCurtain: new THREE.Float32BufferAttribute(cur, 1), index: idx };
}
