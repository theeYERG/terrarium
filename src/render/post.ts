// Post-processing chain: HDR scene -> bloom -> tilt-shift (miniature look) -> tone map.

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

// Tilt-shift: blur grows with distance from a horizontal focus band. Done in two
// separable passes. Strength fades to 0 for a clean image when disabled.
const TiltShift = (horizontal: boolean) => ({
  uniforms: {
    tDiffuse: { value: null },
    uAmount: { value: 1 },
    uFocus: { value: 0.52 },
    uTexel: { value: new THREE.Vector2(1 / 1024, 1 / 1024) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uAmount, uFocus;
    uniform vec2 uTexel;
    varying vec2 vUv;
    void main() {
      float d = abs(vUv.y - uFocus);
      float r = smoothstep(0.16, 0.6, d) * 2.4 * uAmount;
      vec2 dir = ${horizontal ? 'vec2(uTexel.x, 0.0)' : 'vec2(0.0, uTexel.y)'} * r;
      vec4 sum = texture2D(tDiffuse, vUv) * 0.2270270270;
      sum += texture2D(tDiffuse, vUv + dir * 1.3846153846) * 0.3162162162;
      sum += texture2D(tDiffuse, vUv - dir * 1.3846153846) * 0.3162162162;
      sum += texture2D(tDiffuse, vUv + dir * 3.2307692308) * 0.0702702703;
      sum += texture2D(tDiffuse, vUv - dir * 3.2307692308) * 0.0702702703;
      gl_FragColor = sum;
    }`,
});

// Replaces NaN / Inf pixels with black so one bad pixel can't be smeared over the
// whole frame by the bloom blur.
const Sanitize = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    // exponent bits all set => NaN or Inf (bit test survives fast-math compilers)
    bool bad(float x) { return (floatBitsToUint(x) & 0x7f800000u) == 0x7f800000u; }
    void main() {
      vec4 c = texture2D(tDiffuse, vUv);
      if (bad(c.r) || bad(c.g) || bad(c.b) || bad(c.a)) c = vec4(0.0, 0.0, 0.0, 1.0);
      gl_FragColor = min(c, vec4(64.0));
    }`,
};

// The last pass, used in photo mode and under water: a colour filter, a vignette, letterbox bars and a
// murky, wobbly blue-green under water. It works on the finished (tone mapped) picture.
const Grade = {
  uniforms: {
    tDiffuse: { value: null },
    uFilter: { value: 0 },
    uVignette: { value: 0 },
    uBars: { value: 0 },
    uWater: { value: 0 },
    uAspect: { value: 1 },
    uTime: { value: 0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uFilter, uVignette, uBars, uWater, uAspect, uTime;
    varying vec2 vUv;
    vec3 sat(vec3 c, float s) { return mix(vec3(dot(c, vec3(0.299, 0.587, 0.114))), c, s); }
    void main() {
      vec2 uv = vUv + vec2(sin(vUv.y * 23.0 + uTime * 2.1), cos(vUv.x * 19.0 + uTime * 1.7)) * 0.0022 * uWater;
      vec3 c = texture2D(tDiffuse, uv).rgb;
      int f = int(uFilter + 0.5);
      if (f == 1) { // warm: golden hour
        c = c * vec3(1.08, 1.0, 0.84) + vec3(0.025, 0.012, 0.0);
      } else if (f == 2) { // cool: crisp and blue
        c = c * vec3(0.88, 0.99, 1.12) + vec3(0.0, 0.006, 0.02);
      } else if (f == 3) { // vivid
        c = (sat(c, 1.45) - 0.5) * 1.1 + 0.5;
      } else if (f == 4) { // mono: black and white, a little punchy
        float l = dot(c, vec3(0.299, 0.587, 0.114));
        c = vec3((l - 0.5) * 1.18 + 0.5);
      } else if (f == 5) { // vintage: faded sepia film
        vec3 s = vec3(dot(c, vec3(0.393, 0.769, 0.189)), dot(c, vec3(0.349, 0.686, 0.168)), dot(c, vec3(0.272, 0.534, 0.131)));
        c = mix(c, s, 0.6) * 0.88 + vec3(0.06, 0.045, 0.02);
      } else if (f == 6) { // dream: a soft glow and pastel colours
        vec3 b = vec3(0.0);
        for (int k = 0; k < 8; k++) {
          float a = float(k) * 0.785398;
          b += texture2D(tDiffuse, uv + vec2(cos(a) / uAspect, sin(a)) * 0.007).rgb;
        }
        c = mix(c, max(c, b / 8.0), 0.65);
        c = sat(c, 0.78) * 0.9 + vec3(0.07, 0.05, 0.09);
      }
      if (uWater > 0.0) {
        float l = dot(c, vec3(0.3, 0.55, 0.15));
        c = mix(c, vec3(0.03, 0.2, 0.24) + l * vec3(0.2, 0.62, 0.58), 0.6 * uWater);
      }
      vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
      c *= 1.0 - uVignette * smoothstep(0.3, 1.05, length(q) * 1.1) * 0.9;
      if (vUv.y < uBars || vUv.y > 1.0 - uBars) c = vec3(0.0);
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};

export class PostFX {
  composer: EffectComposer;
  bloom: UnrealBloomPass;
  tiltH: ShaderPass;
  tiltV: ShaderPass;
  private renderer: THREE.WebGLRenderer;
  tiltShift = true;
  private tiltAmount = 1;
  grade: ShaderPass;
  /** photo mode's look: a filter (see FILTERS in photo.ts), a vignette 0..1 and letterbox bars */
  look = { filter: 0, vignette: 0, letterbox: false };
  /** 0..1: the camera is under water (walk mode) */
  underwater = 0;
  private aspect = 1;
  private time = 0;

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    this.renderer = renderer;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(renderer, rt);
    this.composer.addPass(new RenderPass(scene, camera));
    this.composer.addPass(new ShaderPass(Sanitize));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), 0.6, 0.5, 1.6);
    this.composer.addPass(this.bloom);
    this.tiltH = new ShaderPass(TiltShift(true));
    this.tiltV = new ShaderPass(TiltShift(false));
    this.composer.addPass(this.tiltH);
    this.composer.addPass(this.tiltV);
    this.composer.addPass(new OutputPass());
    this.grade = new ShaderPass(Grade);
    this.grade.enabled = false;
    this.composer.addPass(this.grade);
  }

  setSize(w: number, h: number) {
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    const pr = this.renderer.getPixelRatio();
    for (const p of [this.tiltH, this.tiltV]) p.uniforms.uTexel.value.set(1 / (w * pr), 1 / (h * pr));
    this.aspect = w / Math.max(1, h);
  }

  /** 0..1: how "miniature" the current view is (fades the effect out for close-ups). */
  closeness = 1;

  render(dt: number) {
    const target = this.tiltShift ? this.closeness : 0;
    this.tiltAmount += (target - this.tiltAmount) * Math.min(1, dt * 5);
    const on = this.tiltAmount > 0.01;
    this.tiltH.enabled = on;
    this.tiltV.enabled = on;
    this.tiltH.uniforms.uAmount.value = this.tiltAmount;
    this.tiltV.uniforms.uAmount.value = this.tiltAmount;
    // the grade pass only runs when something asks for it
    this.time += dt;
    const L = this.look, g = this.grade.uniforms;
    g.uFilter.value = L.filter;
    g.uVignette.value = L.vignette;
    // letterbox: cinema widescreen, 2.39 : 1
    g.uBars.value = L.letterbox ? Math.max(0, (1 - this.aspect / 2.39) / 2) : 0;
    g.uWater.value = this.underwater;
    g.uAspect.value = this.aspect;
    g.uTime.value = this.time;
    this.grade.enabled = L.filter > 0 || L.vignette > 0.001 || L.letterbox || this.underwater > 0.001;
    this.composer.render(dt);
  }
}
