// Sky dome, sun + moon, stars, cloud sea, fog and the day/night lighting rig.
// The weather greys the sky over, darkens it for storms, turns it sandy in a dust storm,
// draws a cloud deck overhead, dims the sun and flashes with lightning.

import * as THREE from 'three';

const SKY_R = 900;

function lerpColor(a: THREE.Color, b: THREE.Color, t: number) {
  return a.clone().lerp(b, Math.min(1, Math.max(0, t)));
}
function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

const C = (h: number) => new THREE.Color(h);
const DAY_TOP = C(0x78b4ec), DAY_HOR = C(0xd4ebf7);
const SET_TOP = C(0x6a6aa8), SET_HOR = C(0xf7a98a);
const NIGHT_TOP = C(0x0b1030), NIGHT_HOR = C(0x2a2f5a);
const OVER_TOP = C(0x8d98a7), OVER_HOR = C(0xbcc4cc);
const STORM_TOP = C(0x434d5b), STORM_HOR = C(0x6b7683);
const DUST_COL = C(0xc4925e), FLASH_COL = C(0xe8eeff);
/** the daytime sky of each biome: top, horizon */
const BIOME_SKY: [number, number][] = [
  [0x78b4ec, 0xd4ebf7], // meadow
  [0x80b0dc, 0xf0dcb6], // desert: warm, dusty horizon
  [0x95badb, 0xe8eff4], // tundra: pale and cold
  [0x7d8ea8, 0xd8c2b2], // volcanic: smoky, ashy
  [0x4ea8f2, 0xc8f2f0], // tropical: deep blue, bright
];

export class SkyRig {
  group = new THREE.Group();
  sun = new THREE.DirectionalLight(0xffffff, 3);
  hemi = new THREE.HemisphereLight(0xbfdcff, 0x5a4a3a, 0.7);
  /** soft bounce light from the cloud sea below / opposite the sun (no shadows) */
  fill = new THREE.DirectionalLight(0xc8d8ff, 1);
  time = 0.34; // 0..1, 0.25 = sunrise, 0.5 = noon, 0.75 = sunset
  dayLength = 360; // seconds per full cycle
  running = true;
  dayFactor = 1;
  sunDir = new THREE.Vector3();
  private skyMat: THREE.ShaderMaterial;
  private sky: THREE.Mesh;
  private stars: THREE.Points;
  private starMat: THREE.ShaderMaterial;
  private clouds: THREE.Sprite[] = [];
  /** grey cloud deck overhead, shown when it's overcast */
  private deck: THREE.Sprite[] = [];
  /** weather: cloud cover, how stormy, how dusty (0..1 each), lightning flash */
  cloud = 0;
  storm = 0;
  dust = 0;
  flash = 0;
  windX = 0;
  /** 0..1: how strongly a rainbow shows opposite the sun (main.ts raises it after rain) */
  bow = 0;
  private center: THREE.Vector3;
  fogColor = new THREE.Color();
  private dayTop = DAY_TOP.clone();
  private dayHor = DAY_HOR.clone();
  private wantTop = DAY_TOP.clone();
  private wantHor = DAY_HOR.clone();

  /** tint the daytime sky for a biome (fades over a second or so unless snap) */
  setBiome(b: number, snap = false) {
    const [t, h] = BIOME_SKY[b] ?? BIOME_SKY[0];
    this.wantTop.set(t);
    this.wantHor.set(h);
    if (snap) { this.dayTop.copy(this.wantTop); this.dayHor.copy(this.wantHor); }
  }

  constructor(scene: THREE.Scene, center: THREE.Vector3) {
    this.center = center.clone();
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTop: { value: new THREE.Color() },
        uHor: { value: new THREE.Color() },
        uBot: { value: new THREE.Color() },
        uSun: { value: new THREE.Vector3() },
        uMoon: { value: new THREE.Vector3() },
        uSunCol: { value: new THREE.Color() },
        uNight: { value: 0 },
        uBow: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uTop, uHor, uBot, uSun, uMoon, uSunCol;
        uniform float uNight, uBow;
        varying vec3 vDir;
        vec3 hue(float h) { return clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0); }
        void main() {
          vec3 d = normalize(vDir);
          float y = d.y;
          vec3 col = y > 0.0 ? mix(uHor, uTop, pow(clamp(y, 0.0, 1.0), 0.55)) : mix(uHor, uBot, pow(clamp(-y, 0.0, 1.0), 0.4));
          float sd = dot(d, uSun);
          col += uSunCol * (pow(max(sd, 0.0), 6.0) * 0.32 + pow(max(sd, 0.0), 120.0) * 0.8) * vec3(1.0, 0.82, 0.68);
          col += uSunCol * smoothstep(0.9993, 0.9996, sd) * 6.0;
          float md = dot(d, uMoon);
          float moon = smoothstep(0.9992, 0.9995, md);
          col += vec3(0.75, 0.8, 0.95) * (moon * 1.4 + pow(max(md, 0.0), 300.0) * 0.25) * uNight;
          if (uBow > 0.002) {
            // a rainbow: a ring 40.4..42.8 degrees around the point opposite the sun, red on the outside;
            // a fainter second bow 50..53 degrees out with its colours the other way round; the sky a
            // little brighter inside the bow and a little darker between the two (Alexander's band).
            // Seen from up here the ring can close below the horizon, over the cloud sea.
            float ang = degrees(acos(clamp(-dot(d, uSun), -1.0, 1.0)));
            float p = (ang - 40.4) / 2.4, s = (ang - 50.0) / 3.0;
            vec3 bow = vec3(0.0);
            if (p > 0.0 && p < 1.0) bow += hue(0.75 * (1.0 - p)) * sin(p * 3.14159);
            if (s > 0.0 && s < 1.0) bow += hue(0.75 * s) * sin(s * 3.14159) * 0.38;
            float k = uBow * mix(0.5, 1.0, smoothstep(-0.06, 0.03, y));
            float lum = dot(col, vec3(0.3, 0.55, 0.15));
            col *= 1.0 + k * (0.1 * smoothstep(42.0, 26.0, ang) - 0.08 * smoothstep(42.6, 44.5, ang) * smoothstep(50.5, 48.5, ang));
            col += bow * k * (0.18 + 0.6 * lum);
          }
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(SKY_R, 32, 16), this.skyMat);
    this.sky.renderOrder = -10;
    this.sky.frustumCulled = false;
    this.group.add(this.sky);

    // stars
    const n = 1800;
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      pos[i * 3] = Math.cos(a) * r * (SKY_R - 20);
      pos[i * 3 + 1] = Math.abs(u) * (SKY_R - 20) * 0.9 + 30;
      pos[i * 3 + 2] = Math.sin(a) * r * (SKY_R - 20);
      seed[i] = Math.random();
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sg.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.starMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
      uniforms: { uNight: { value: 0 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        varying float vA;
        uniform float uTime;
        void main() {
          vA = (0.5 + 0.5 * sin(uTime * (1.0 + aSeed * 3.0) + aSeed * 60.0)) * (0.4 + aSeed * 0.6);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = 1.2 + aSeed * aSeed * 2.6;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uNight;
        varying float vA;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.0, length(c));
          gl_FragColor = vec4(vec3(0.85, 0.9, 1.0), a * vA * uNight);
        }`,
    });
    this.stars = new THREE.Points(sg, this.starMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -9;
    this.group.add(this.stars);

    // cloud sea under (and around) the island
    const cloudTex = makeCloudTexture();
    for (let i = 0; i < 30; i++) {
      const mat = new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, opacity: 0.85, fog: true });
      const s = new THREE.Sprite(mat);
      const ring = i < 30;
      const a = Math.random() * Math.PI * 2;
      const r = ring ? 40 + Math.random() * 240 : 200 + Math.random() * 140;
      s.position.set(center.x + Math.cos(a) * r, ring ? -45 - Math.random() * 35 : 20 + Math.random() * 50, center.z + Math.sin(a) * r);
      const size = ring ? 70 + Math.random() * 90 : 50 + Math.random() * 50;
      s.scale.set(size, size * 0.55, 1);
      s.userData.speed = 0.6 + Math.random() * 1.2;
      s.userData.baseOpacity = ring ? 0.42 : 0.3;
      this.clouds.push(s);
      this.group.add(s);
    }

    for (let i = 0; i < 18; i++) {
      const mat = new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, opacity: 0, fog: true });
      const s = new THREE.Sprite(mat);
      const a = Math.random() * Math.PI * 2, r = 40 + Math.random() * 280;
      s.position.set(center.x + Math.cos(a) * r, 135 + Math.random() * 55, center.z + Math.sin(a) * r);
      const size = 170 + Math.random() * 130;
      s.scale.set(size, size * 0.45, 1);
      s.userData.speed = 0.5 + Math.random();
      s.visible = false;
      this.deck.push(s);
      this.group.add(s);
    }

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -80; sc.right = 80; sc.top = 80; sc.bottom = -80; sc.near = 1; sc.far = 400;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.6;
    this.sun.shadow.radius = 3;
    this.sun.target.position.copy(center);
    this.fill.target.position.copy(center);
    scene.add(this.sun, this.sun.target, this.hemi, this.fill, this.fill.target, this.group);
    scene.fog = new THREE.Fog(0xbfe2f2, 220, 700);
  }

  update(dt: number, camera: THREE.Camera, elapsed: number) {
    if (this.running) this.time = (this.time + dt / this.dayLength) % 1;
    const th = (this.time - 0.25) * Math.PI * 2;
    const sunDir = this.sunDir.set(Math.cos(th) * 0.85, Math.sin(th), 0.42).normalize();
    const moonDir = sunDir.clone().multiplyScalar(-1);
    const elev = sunDir.y;
    const day = smooth(-0.15, 0.22, elev);
    const dusk = Math.max(0, 1 - Math.abs(elev) / 0.32) * smooth(-0.3, 0.0, elev);
    this.dayFactor = day;

    this.dayTop.lerp(this.wantTop, Math.min(1, dt * 1.2));
    this.dayHor.lerp(this.wantHor, Math.min(1, dt * 1.2));
    const top = lerpColor(lerpColor(NIGHT_TOP, this.dayTop, day), SET_TOP, dusk * 0.6);
    const hor = lerpColor(lerpColor(NIGHT_HOR, this.dayHor, day), SET_HOR, dusk * 0.85);
    // the weather: overcast and storm skies, dust storms, lightning flashes
    const ov = this.cloud;
    const lum = 0.16 + 0.84 * day;
    top.lerp(lerpColor(OVER_TOP, STORM_TOP, this.storm).multiplyScalar(lum), ov * 0.85);
    hor.lerp(lerpColor(OVER_HOR, STORM_HOR, this.storm).multiplyScalar(lum), ov * 0.8);
    if (this.dust > 0) {
      top.lerp(DUST_COL.clone().multiplyScalar(lum), this.dust * 0.6);
      hor.lerp(DUST_COL.clone().multiplyScalar(lum), this.dust * 0.85);
    }
    if (this.flash > 0) {
      top.lerp(FLASH_COL, this.flash * 0.3);
      hor.lerp(FLASH_COL, this.flash * 0.22);
    }
    // below the horizon: a soft pastel blue that warms toward the horizon
    const bot = lerpColor(lerpColor(hor, top, 0.5), C(0xa9d2f4), 0.6 * day * (1 - Math.min(1, ov * 0.9 + this.dust)));
    const sunCol = lerpColor(C(0xffb070), C(0xfff2dc), smooth(0.0, 0.4, elev));
    const u = this.skyMat.uniforms;
    u.uTop.value.copy(top);
    u.uHor.value.copy(hor);
    u.uBot.value.copy(bot);
    u.uSun.value.copy(sunDir);
    u.uMoon.value.copy(moonDir);
    u.uSunCol.value.copy(sunCol).multiplyScalar((day * 0.8 + 0.05) * (1 - ov * 0.92));
    u.uNight.value = 1 - day;
    u.uBow.value = this.bow;
    this.starMat.uniforms.uNight.value = Math.pow(1 - day, 1.5) * 1.3 * (1 - Math.min(1, ov * 1.3));
    this.starMat.uniforms.uTime.value = elapsed;

    // key light follows the sun by day and the moon by night
    const useSun = elev > -0.06;
    const dir = useSun ? sunDir : moonDir;
    const fade = useSun ? smooth(-0.06, 0.08, elev) : smooth(-0.06, -0.2, elev);
    this.sun.position.copy(this.center).addScaledVector(dir, 200);
    this.sun.target.position.copy(this.center);
    if (useSun) {
      this.sun.color.copy(sunCol);
      this.sun.intensity = 2.65 * fade * (1 - ov * 0.72);
    } else {
      this.sun.color.set(0xa8bcff);
      this.sun.intensity = 1.2 * fade * (1 - ov * 0.8);
    }
    this.hemi.color.copy(lerpColor(C(0x34406e), C(0xcfe2ff), day));
    this.hemi.groundColor.copy(lerpColor(C(0x1c1e30), C(0xb3a597), day)); // warm bounce light
    this.hemi.intensity = (0.75 + 0.75 * day) * (1 - ov * 0.2) + this.flash * 1.1;
    this.fill.position.copy(this.center).add(new THREE.Vector3(-sunDir.x * 120, -90, -sunDir.z * 120));
    this.fill.intensity = (0.25 + 0.75 * day) * (1 - ov * 0.3);
    this.fill.color.copy(lerpColor(C(0x6070a0), C(0xd2defa), day));

    this.fogColor.copy(hor);
    const fog = (camera.parent as THREE.Scene | null)?.fog as THREE.Fog | undefined;
    void fog;
    this.sky.position.copy(camera.position);
    this.stars.position.copy(camera.position);

    for (const s of this.clouds) {
      s.position.x += s.userData.speed * dt;
      if (s.position.x > this.center.x + 260) s.position.x -= 520;
      const m = s.material as THREE.SpriteMaterial;
      m.color.copy(lerpColor(lerpColor(C(0x2a3350), C(0xfffaf4), day), C(0xffc0a8), dusk * 0.7)).multiplyScalar(1 - ov * 0.3 - this.storm * 0.3);
      if (this.dust > 0) m.color.lerp(DUST_COL, this.dust * 0.6);
      m.opacity = s.userData.baseOpacity * (0.55 + 0.45 * day);
    }
    const deckA = smooth(0.3, 0.95, ov);
    const deckCol = lerpColor(C(0xf2f4f7), C(0x59626e), this.storm * 0.8 + this.dust * 0.2).multiplyScalar(lum);
    if (this.dust > 0) deckCol.lerp(DUST_COL.clone().multiplyScalar(lum), this.dust * 0.7);
    if (this.flash > 0) deckCol.lerp(FLASH_COL, this.flash * 0.7);
    for (const s of this.deck) {
      s.visible = deckA > 0.01;
      if (!s.visible) continue;
      s.position.x += s.userData.speed * dt * (1 + Math.abs(this.windX) * 0.6);
      if (s.position.x > this.center.x + 330) s.position.x -= 660;
      const m = s.material as THREE.SpriteMaterial;
      m.color.copy(deckCol);
      m.opacity = deckA * 0.85;
    }
  }
}

function makeCloudTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  for (let i = 0; i < 22; i++) {
    const x = 24 + Math.random() * 80, y = 56 + Math.random() * 22 - (Math.abs(x - 64) < 25 ? 10 : 0), r = 12 + Math.random() * 22;
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.55)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
