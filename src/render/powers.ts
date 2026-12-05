// God powers on the main thread: meteors (a glowing rock trailing fire and smoke), tornado
// funnels (two twisting shells of dust with debris flying off them), and how hard quakes and
// volcanoes shake the camera and rumble. The worker sends where each power is with every frame;
// everything they do to the world itself (craters, lava, flying sand) comes through the usual
// terrain, liquid, gas and body renderers.

import * as THREE from 'three';
import { P_METEOR, P_QUAKE, P_TORNADO, P_VOLCANO, POWER_STRIDE } from '../sim/protocol.ts';
import type { Particles } from './effects.ts';

export interface PowerView {
  id: number;
  kind: number;
  /** where it is drawn (smoothed, and carried forward between worker frames) */
  x: number; y: number; z: number;
  /** the latest position from the worker */
  tx: number; ty: number; tz: number;
  vx: number; vy: number; vz: number;
  /** strength 0..1, size, age in seconds */
  s: number; r: number; age: number;
  seen: boolean;
}

const FUNNEL_VERT = /* glsl */ `
  uniform float uTime, uH, uR, uS, uSeed, uWide;
  varying float vH;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  void main() {
    float h = position.y;
    // narrow at the foot, flaring out into the cloud at the top, throbbing a little
    float rad = uR * uWide * (0.32 + 2.1 * pow(h, 1.6)) * (0.55 + 0.45 * uS);
    rad *= 1.0 + 0.07 * sin(h * 14.0 - uTime * 6.0 + uSeed);
    // the funnel snakes: its centre line drifts sideways higher up
    vec2 off = vec2(sin(h * 2.6 + uTime * 0.8 + uSeed), cos(h * 2.1 + uTime * 0.65 + uSeed * 1.7)) * h * h * uR * 1.3;
    vec3 p = vec3(position.x * rad + off.x, h * uH * (0.4 + 0.6 * uS), position.z * rad + off.y);
    vH = h;
    vUv = uv;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vN = normalize(normalMatrix * vec3(position.x, 0.0, position.z));
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;

const FUNNEL_FRAG = /* glsl */ `
  uniform float uTime, uS, uSpin, uAlpha, uNight;
  uniform vec3 uColor;
  varying float vH;
  varying vec2 vUv;
  varying vec3 vN;
  varying vec3 vV;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  // value noise that wraps round the funnel (period cells across) so there is no seam
  float noiseW(vec2 p, float period) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float x0 = mod(i.x, period), x1 = mod(i.x + 1.0, period);
    float a = hash(vec2(x0, i.y)), b = hash(vec2(x1, i.y));
    float c = hash(vec2(x0, i.y + 1.0)), d = hash(vec2(x1, i.y + 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  void main() {
    // bands of dust twisting round the funnel as it spins
    float turn = fract(vUv.x + vH * 0.6 - uTime * uSpin);
    float n = noiseW(vec2(turn * 8.0, vH * 6.0 - uTime * 0.8), 8.0) * 0.6
            + noiseW(vec2(turn * 16.0, vH * 13.0 - uTime * 1.6), 16.0) * 0.4;
    float streak = smoothstep(0.3, 0.85, n);
    // thicker at the silhouette, like a column of smoke
    float edge = 1.0 - abs(dot(normalize(vN), normalize(vV)));
    float fade = smoothstep(0.0, 0.05, vH) * (1.0 - smoothstep(0.7, 1.0, vH));
    float a = (0.42 + 0.58 * streak) * (0.5 + 0.5 * edge) * fade * uS * uAlpha;
    // storm grey mixed into the dust, so it stands out against a bright sky
    vec3 col = mix(uColor, vec3(0.3, 0.29, 0.28), 0.35) * (0.72 + 0.4 * n) * (1.0 - 0.72 * uNight);
    // darker at the foot, where it's thick with dirt
    col *= mix(0.62, 1.05, smoothstep(0.0, 0.35, vH));
    gl_FragColor = vec4(col, a);
  }`;

/** dust colour of a twister by biome: meadow, desert, tundra, volcanic, tropical */
const DUST = [0x8d8273, 0xc9a774, 0xe6edf3, 0x5f5853, 0x9aa49a];

interface Funnel { group: THREE.Group; mats: THREE.ShaderMaterial[]; }
interface Meteor { rock: THREE.Mesh; glow: THREE.Sprite; }

export class PowerRenderer {
  views = new Map<number, PowerView>();
  /** how hard the camera should shake, how loud the twisters roar and the ground rumbles (0..1) */
  shake = 0;
  roar = 0;
  rumble = 0;
  private particles: Particles;
  private groundAt: (x: number, z: number) => number;
  private meteors: Meteor[] = [];
  private funnels: Funnel[] = [];
  private light: THREE.PointLight;
  private dust = new THREE.Color(DUST[0]);
  private prev = new Map<number, THREE.Vector3>();

  constructor(scene: THREE.Scene, particles: Particles, groundAt: (x: number, z: number) => number) {
    this.particles = particles;
    this.groundAt = groundAt;
    // meteors: a knobbly rock glowing from the heat, in a halo
    const rockGeo = new THREE.IcosahedronGeometry(1, 1);
    const pos = rockGeo.attributes.position;
    const v = new THREE.Vector3();
    for (let k = 0; k < pos.count; k++) {
      v.fromBufferAttribute(pos, k);
      // the same corner always gets the same bump, so the faces stay joined
      const h = Math.sin(v.x * 12.9898 + v.y * 78.233 + v.z * 37.719) * 43758.5453;
      v.multiplyScalar(0.78 + 0.4 * (h - Math.floor(h)));
      pos.setXYZ(k, v.x, v.y, v.z);
    }
    rockGeo.computeVertexNormals();
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x2b211c, emissive: 0xff5a1a, emissiveIntensity: 1.5, roughness: 0.85, flatShading: true });
    const glowTex = radialTexture();
    for (let k = 0; k < 4; k++) {
      const rock = new THREE.Mesh(rockGeo, rockMat);
      rock.visible = false;
      scene.add(rock);
      // a fireball (not added light: that would vanish against a bright sky)
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex, color: 0xffa94a, depthWrite: false, transparent: true, toneMapped: false }));
      glow.visible = false;
      scene.add(glow);
      this.meteors.push({ rock, glow });
    }
    this.light = new THREE.PointLight(0xff8a3a, 0, 90, 1.4);
    this.light.position.set(64, -100, 64);
    scene.add(this.light);
    // tornado funnels: an inner and an outer shell spinning at different speeds
    const geo = new THREE.CylinderGeometry(1, 1, 1, 36, 30, true);
    geo.translate(0, 0.5, 0);
    for (let k = 0; k < 3; k++) {
      const group = new THREE.Group();
      const mats: THREE.ShaderMaterial[] = [];
      for (const [wide, spin, alpha] of [[1, 0.55, 0.92], [1.35, 0.3, 0.5]]) {
        const mat = new THREE.ShaderMaterial({
          vertexShader: FUNNEL_VERT,
          fragmentShader: FUNNEL_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          uniforms: {
            uTime: { value: 0 }, uH: { value: 46 }, uR: { value: 3 }, uS: { value: 0 }, uSeed: { value: k * 2.7 },
            uWide: { value: wide }, uSpin: { value: spin }, uAlpha: { value: alpha }, uNight: { value: 0 },
            uColor: { value: new THREE.Color(DUST[0]) },
          },
        });
        const mesh = new THREE.Mesh(geo, mat);
        // the shader moves the vertices well outside the unit cylinder
        mesh.frustumCulled = false;
        mesh.renderOrder = 6;
        group.add(mesh);
        mats.push(mat);
      }
      group.visible = false;
      scene.add(group);
      this.funnels.push({ group, mats });
    }
  }

  setBiome(b: number) {
    this.dust.set(DUST[b] ?? DUST[0]);
  }

  /** the latest powers from the worker: POWER_STRIDE floats each */
  set(data: Float32Array) {
    for (const v of this.views.values()) v.seen = false;
    for (let o = 0; o + POWER_STRIDE <= data.length; o += POWER_STRIDE) {
      const id = data[o + 7];
      let v = this.views.get(id);
      if (!v) {
        v = { id, kind: data[o], x: data[o + 1], y: data[o + 2], z: data[o + 3], tx: 0, ty: 0, tz: 0, vx: 0, vy: 0, vz: 0, s: 0, r: 0, age: 0, seen: true };
        this.views.set(id, v);
      }
      v.tx = data[o + 1]; v.ty = data[o + 2]; v.tz = data[o + 3];
      if (v.kind === P_METEOR) { v.vx = data[o + 4]; v.vy = data[o + 5]; v.vz = data[o + 6]; }
      else { v.s = data[o + 4]; v.r = data[o + 5]; v.age = data[o + 6]; }
      v.seen = true;
    }
    for (const [id, v] of this.views) if (!v.seen) { this.views.delete(id); this.prev.delete(id); }
  }

  /** since: seconds since the last worker frame (meteors fly on between frames) */
  update(dt: number, time: number, since: number, camera: THREE.Camera, night: number) {
    let shake = 0, roar = 0, rumble = 0, light = 0;
    let mk = 0, fk = 0;
    const R = Math.random;
    const cam = camera.position;
    for (const v of this.views.values()) {
      if (v.kind === P_METEOR) {
        v.x = v.tx + v.vx * since; v.y = v.ty + v.vy * since; v.z = v.tz + v.vz * since;
        let last = this.prev.get(v.id);
        if (!last) { last = new THREE.Vector3(v.x, v.y, v.z); this.prev.set(v.id, last); }
        if (mk < this.meteors.length) {
          const m = this.meteors[mk++];
          m.rock.visible = m.glow.visible = true;
          m.rock.position.set(v.x, v.y, v.z);
          m.rock.rotation.x += dt * 2.3;
          m.rock.rotation.y += dt * 1.7;
          m.rock.scale.setScalar(1.6);
          m.glow.position.set(v.x, v.y, v.z);
          m.glow.scale.setScalar(6.5 + Math.sin(time * 31) * 0.6);
        }
        // a trail of fire and smoke along the way it came
        const steps = 7;
        for (let k = 0; k < steps; k++) {
          const f = k / steps;
          const x = v.x + (last.x - v.x) * f, y = v.y + (last.y - v.y) * f, z = v.z + (last.z - v.z) * f;
          this.particles.sparks.spawn(x + (R() - 0.5) * 0.8, y + (R() - 0.5) * 0.8, z + (R() - 0.5) * 0.8, (R() - 0.5) * 2, (R() - 0.5) * 2, (R() - 0.5) * 2,
            1.9, 0.75 + R() * 0.25, 0.2, 1, 0.8 + R() * 0.7, 0.3 + R() * 0.35, -1);
        }
        // flames licking off the back of it (drawn solid, so they show against a bright sky too)
        for (let k = 0; k < 2; k++) {
          const f = R() * 0.6;
          this.particles.puffs.spawn(v.x + (last.x - v.x) * f + (R() - 0.5) * 0.7, v.y + (last.y - v.y) * f + (R() - 0.5) * 0.7, v.z + (last.z - v.z) * f + (R() - 0.5) * 0.7,
            (R() - 0.5) * 1.5, (R() - 0.5) * 1.5, (R() - 0.5) * 1.5, 1, 0.5 + R() * 0.25, 0.12, 0.85, 1 + R() * 0.8, 0.22 + R() * 0.2, 0, -1.5);
        }
        // and a thin wisp of smoke that drifts and fades
        {
          const f = R();
          const g = 0.36 + R() * 0.12;
          this.particles.puffs.spawn(v.x + (last.x - v.x) * f, v.y + (last.y - v.y) * f, v.z + (last.z - v.z) * f, (R() - 0.5) * 0.6, (R() - 0.5) * 0.6, (R() - 0.5) * 0.6,
            g, g * 0.95, g * 0.92, 0.32, 0.8 + R() * 0.6, 1.1 + R() * 0.8, -0.3, 1.8);
        }
        last.set(v.x, v.y, v.z);
        light = 70;
        this.light.position.set(v.x, v.y, v.z);
      } else if (v.kind === P_TORNADO) {
        const k = Math.min(1, dt * 8);
        v.x += (v.tx - v.x) * k; v.y += (v.ty - v.y) * k; v.z += (v.tz - v.z) * k;
        if (fk < this.funnels.length) {
          const f = this.funnels[fk++];
          f.group.visible = true;
          f.group.position.set(v.x, v.y - 0.6, v.z);
          for (const m of f.mats) {
            const u = m.uniforms;
            u.uTime.value = time;
            u.uH.value = 44 + v.r * 2;
            u.uR.value = v.r;
            u.uS.value = v.s;
            u.uNight.value = night;
            (u.uColor.value as THREE.Color).copy(this.dust);
          }
        }
        if (v.s > 0.08) this.debris(v);
        // a dark cloud churning round the top of the funnel (whose top drifts off to one side, like the shader's)
        if (fk > 0 && R() < v.s * dt * 50) {
          const seed = this.funnels[fk - 1].mats[0].uniforms.uSeed.value as number, hh = 0.85;
          const top = (44 + v.r * 2) * (0.4 + 0.6 * v.s);
          const ox = Math.sin(hh * 2.6 + time * 0.8 + seed) * hh * hh * v.r * 1.3, oz = Math.cos(hh * 2.1 + time * 0.65 + seed * 1.7) * hh * hh * v.r * 1.3;
          const a = R() * Math.PI * 2, rr = v.r * (1 + R() * 1.6);
          const ca = Math.cos(a), sa = Math.sin(a);
          const c = this.dust, g = 0.55;
          this.particles.puffs.spawn(v.x + ox + ca * rr, v.y + top * (0.78 + R() * 0.14), v.z + oz + sa * rr, -sa * 3, 0.2, ca * 3,
            c.r * g, c.g * g, c.b * g, 0.5 * v.s, 4 + R() * 3, 2.4 + R(), 0, 1.3);
        }
        const d = cam.distanceTo(new THREE.Vector3(v.x, v.y + 10, v.z));
        roar = Math.max(roar, v.s * THREE.MathUtils.clamp(1 - (d - 40) / 240, 0.2, 1));
      } else if (v.kind === P_QUAKE) {
        v.x = v.tx; v.y = v.ty; v.z = v.tz;
        shake = Math.max(shake, v.s * 0.95);
        rumble = Math.max(rumble, v.s);
        // dust shaken up off the ground
        for (let k = 0; k < 3; k++) {
          if (R() > v.s) continue;
          const a = R() * Math.PI * 2, rr = Math.sqrt(R()) * v.r;
          const x = v.x + Math.cos(a) * rr, z = v.z + Math.sin(a) * rr;
          const gy = this.groundAt(x, z);
          if (gy < 0) continue;
          const c = this.dust;
          this.particles.puffs.spawn(x, gy + 0.2, z, (R() - 0.5) * 1.5, 0.8 + R() * 1.5, (R() - 0.5) * 1.5, c.r, c.g, c.b, 0.45, 0.9 + R() * 0.9, 1 + R(), 1.5, 1.4);
        }
      } else if (v.kind === P_VOLCANO) {
        v.x = v.tx; v.y = v.ty; v.z = v.tz;
        rumble = Math.max(rumble, v.s * 0.8);
        shake = Math.max(shake, v.s * 0.32);
        if (v.age > 6 && R() < v.s * dt * 40) this.particles.ember(v.x, v.y + 1.5, v.z);
      }
    }
    for (let k = mk; k < this.meteors.length; k++) this.meteors[k].rock.visible = this.meteors[k].glow.visible = false;
    for (let k = fk; k < this.funnels.length; k++) this.funnels[k].group.visible = false;
    this.light.intensity += (light - this.light.intensity) * Math.min(1, dt * 12);
    this.shake = shake;
    this.roar = roar;
    this.rumble = rumble;
  }

  /** dust whirling round the foot of a twister, and bits of debris spiralling up it */
  private debris(v: PowerView) {
    const R = Math.random;
    const c = this.dust;
    for (let k = 0; k < 3; k++) {
      const a = R() * Math.PI * 2, rr = v.r * (0.8 + R() * 1.2);
      const ca = Math.cos(a), sa = Math.sin(a);
      this.particles.puffs.spawn(v.x + ca * rr, v.y + 0.3 + R(), v.z + sa * rr, -sa * 7 - ca * 1.5, 1 + R() * 3, ca * 7 - sa * 1.5,
        c.r, c.g, c.b, 0.5 * v.s, 1.2 + R() * 1.5, 0.9 + R() * 0.8, -1, 1.5);
    }
    for (let k = 0; k < 2; k++) {
      const h = R() * 20, a = R() * Math.PI * 2, rr = v.r * (0.5 + h * 0.09);
      const ca = Math.cos(a), sa = Math.sin(a);
      const g = 0.12 + R() * 0.1;
      this.particles.puffs.spawn(v.x + ca * rr, v.y + h, v.z + sa * rr, -sa * 10, 4 + R() * 3, ca * 10,
        g, g * 0.95, g * 0.85, 0.9, 0.16 + R() * 0.16, 1 + R() * 0.6, 4);
    }
  }

  /** what's going on (for the tests): kind, position, strength, size, age */
  get list() {
    return [...this.views.values()].map((v) => ({ kind: v.kind, x: v.x, y: v.y, z: v.z, s: v.s, r: v.r, age: v.age }));
  }
}

/** a soft round glow */
function radialTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,210,150,0.55)');
  grad.addColorStop(1, 'rgba(255,140,60,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
