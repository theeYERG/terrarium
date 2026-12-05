// Walk mode: explore the island on foot, in first person. WASD or the arrow keys to walk, the mouse
// to look around (the pointer is locked to the window), Space to jump or to swim up, Shift to run.
// The tools still work: they act where the crosshair points, and the mouse wheel picks the tool.
// Esc leaves walk mode. You stand on the same smooth ground the island is drawn with, step up
// ledges about a block high, float in water and bounce straight back out of lava.

import * as THREE from 'three';
import { LAYER, SX, SY, SZ } from './sim/constants.ts';
import { M, State, T_STATE } from './sim/materials.ts';
import { TREE_STRIDE } from './sim/protocol.ts';

/** the grid as the main thread sees it (materials and fill / liquid mass, 0..255) */
export interface Grid {
  mats: Uint8Array;
  fills: Uint8Array;
}

const EYE = 1.62; // eye height above the feet
const RADIUS = 0.3; // half your width
const STEP = 1.05; // the highest ledge you can walk straight up
const HEAD = 1.75; // how tall you are
const WALK = 5.5, RUN = 9.5, SWIM = 3.4;
const JUMP = 8.4, GRAVITY = 24;
const LOOK = 0.0022; // radians per pixel of mouse movement

/** the keys walk mode uses (the rest of the game leaves them alone while you walk) */
export const WALK_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight']);

const solidish = (m: number) => {
  const st = T_STATE[m];
  return st === State.SOLID || st === State.POWDER;
};

export class Walker {
  active = false;
  /** the mouse pointer is locked to the window (mouse look) */
  locked = false;
  /** where your feet are */
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  onGround = false;
  inWater = false;
  /** your eyes are under water (the screen turns murky blue-green) */
  underwater = false;
  /** blocks walked since you set off */
  walked = 0;
  /** the highest ground on the island (looked up now and then) */
  peak = 0;
  /** things that happen: 'swim', 'summit', 'fell', 'hot', 'acid', 'cold' */
  onEvent: (what: string) => void = () => {};
  /** Esc let go of the mouse: walk mode should end */
  onLeave: () => void = () => {};
  /** the trees, as the worker sends them (TREE_STRIDE floats each): you can't walk through a trunk */
  trees: Float32Array = new Float32Array(0);
  private keys = new Set<string>();
  private camera: THREE.PerspectiveCamera;
  private dom: HTMLElement;
  private g: Grid;
  private eyeY = 0;
  private bob = 0;
  private bobAmt = 0;
  private fov = 38;
  private near = 0.5;
  private home = new THREE.Vector3();
  private peakT = 0;
  private wasIn = false;
  private ouchT = 0;
  private shakeOff = new THREE.Vector3();

  constructor(dom: HTMLElement, camera: THREE.PerspectiveCamera, grid: Grid) {
    this.dom = dom;
    this.camera = camera;
    this.g = grid;
    window.addEventListener('keydown', (e) => {
      if (!this.active || !WALK_KEYS.has(e.code)) return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'SELECT') return;
      this.keys.add(e.code);
      e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('pointerlockchange', () => {
      const locked = document.pointerLockElement === this.dom;
      if (locked) { this.locked = true; return; }
      if (!this.locked) return;
      this.locked = false;
      // Esc (or switching away) let go of the mouse: stop walking
      if (this.active) this.onLeave();
    });
    dom.addEventListener('mousemove', (e) => {
      if (!this.active || !this.locked) return;
      this.yaw -= e.movementX * LOOK;
      this.pitch = Math.max(-1.45, Math.min(1.45, this.pitch - e.movementY * LOOK));
    });
  }

  /** set off on foot near (x, z), facing yaw (0 = toward -z) */
  enter(x: number, z: number, yaw: number) {
    const spot = this.findGround(x, z);
    this.pos.set(spot[0], spot[1] + 0.02, spot[2]);
    this.home.copy(this.pos);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = -0.12;
    this.walked = 0;
    this.wasIn = false;
    this.fov = this.camera.fov;
    this.near = this.camera.near;
    this.camera.fov = 70;
    this.camera.near = 0.1;
    this.camera.rotation.order = 'YXZ';
    this.camera.updateProjectionMatrix();
    this.eyeY = this.pos.y + EYE;
    this.peak = this.findPeak();
    this.peakT = 0;
    this.active = true;
    this.lock();
    this.place(0);
  }

  /** catch the mouse for looking around (needs a click or key press; fine if it's refused) */
  lock() {
    if (!this.active || this.locked || !this.dom.requestPointerLock) return;
    try {
      const r = this.dom.requestPointerLock() as unknown;
      if (r instanceof Promise) r.catch(() => {});
    } catch { /* no pointer lock here: the keys still work */ }
  }

  leave() {
    if (!this.active) return;
    this.active = false;
    this.keys.clear();
    this.underwater = false;
    this.camera.fov = this.fov;
    this.camera.near = this.near;
    this.camera.rotation.order = 'XYZ';
    this.camera.updateProjectionMatrix();
    if (document.pointerLockElement === this.dom) document.exitPointerLock();
  }

  /** hold a key down (for the tests) */
  press(code: string, down: boolean) {
    if (down) this.keys.add(code); else this.keys.delete(code);
  }

  /** where you look: a unit vector */
  get forward(): THREE.Vector3 {
    return new THREE.Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
  }

  /** shake: how hard the camera shakes (from blasts and quakes) */
  update(dt: number, shake = 0) {
    if (!this.active) return;
    dt = Math.min(dt, 0.05);
    const k = this.keys;
    const ahead = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const side = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const jump = k.has('Space');
    // buried (the ground was raised or rebuilt around you): climb out on top
    if (this.blocked(this.pos.x, this.pos.y + 0.6, this.pos.z) && this.blocked(this.pos.x, this.pos.y + 1.3, this.pos.z)) {
      const top = this.support(this.pos.x, this.pos.z, SY - 1);
      if (top > this.pos.y) { this.pos.y = top; this.vel.y = 0; this.eyeY = top + EYE; }
    }
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
    // forward is where you look (flattened), right is 90° clockwise from it
    let wx = -sy * ahead + cy * side, wz = -cy * ahead - sy * side;
    const len = Math.hypot(wx, wz);
    const speed = this.inWater ? SWIM * (run ? 1.5 : 1) : run ? RUN : WALK;
    if (len > 0) { wx = (wx / len) * speed; wz = (wz / len) * speed; }
    const grip = Math.min(1, (this.onGround ? 12 : this.inWater ? 3 : 2.5) * dt);
    this.vel.x += (wx - this.vel.x) * grip;
    this.vel.z += (wz - this.vel.z) * grip;
    if (this.inWater) {
      // you float: a slow sink, Space swims up
      this.vel.y += (jump ? 16 : -3) * dt;
      this.vel.y *= Math.max(0, 1 - 2.2 * dt);
      this.vel.y = Math.min(this.vel.y, 4.5);
    } else {
      this.vel.y -= GRAVITY * dt;
      if (jump && this.onGround) { this.vel.y = JUMP; this.onGround = false; }
    }
    // across: one axis at a time, so you slide along walls instead of sticking to them
    const ox = this.pos.x, oz = this.pos.z;
    const step = this.inWater ? 1.6 : STEP; // swimming, you can haul yourself up onto a bank
    this.tryMove(this.vel.x * dt, 0, step);
    this.tryMove(0, this.vel.z * dt, step);
    this.trunks();
    this.walked += Math.hypot(this.pos.x - ox, this.pos.z - oz);
    // up and down
    const floor = this.support(this.pos.x, this.pos.z, this.pos.y + step);
    this.pos.y += this.vel.y * dt;
    if (this.pos.y <= floor) {
      this.pos.y = floor;
      if (this.vel.y < 0) this.vel.y = 0;
      this.onGround = true;
    } else {
      this.onGround = this.pos.y - floor < 0.04;
    }
    if (this.vel.y > 0 && this.blocked(this.pos.x, this.pos.y + HEAD, this.pos.z)) this.vel.y = 0;
    this.liquids(dt);
    // off the edge of the world: back to where you started
    if (this.pos.y < -30) {
      const g = this.findGround(this.home.x, this.home.z);
      this.home.set(g[0], g[1] + 0.02, g[2]);
      this.pos.copy(this.home);
      this.vel.set(0, 0, 0);
      this.eyeY = this.pos.y + EYE;
      this.onEvent('fell');
    }
    // the highest point of the island (the terrain changes, so look again now and then)
    this.peakT += dt;
    if (this.peakT > 8) { this.peakT = 0; this.peak = this.findPeak(); }
    if (this.onGround && this.pos.y > this.peak - 1.2) this.onEvent('summit');
    this.place(dt, shake);
  }

  /** step around tree trunks: standing, burning or burnt ones (not fallen trees or small saplings) */
  private trunks() {
    const t = this.trees, p = this.pos;
    // id, state, burn, onFire, x, y, z, kind, h, seed, growth
    for (let o = 0; o + TREE_STRIDE <= t.length; o += TREE_STRIDE) {
      const state = t[o + 1], growth = t[o + 10];
      if (state > 2 || growth < 0.3) continue;
      const tx = t[o + 4], ty = t[o + 5], tz = t[o + 6], h = t[o + 8];
      const dx = p.x - tx, dz = p.z - tz;
      if (Math.abs(dx) > 1.6 || Math.abs(dz) > 1.6) continue;
      // a burnt tree is a short stump; you can't get past the lower part of a living trunk
      if (p.y + HEAD < ty || p.y > ty + (state === 2 ? 1.1 : h * 0.6)) continue;
      const r = RADIUS + (0.16 + h * 0.02) * (0.18 + 0.82 * growth);
      const d = Math.hypot(dx, dz);
      if (d >= r) continue;
      const nx = d > 1e-4 ? dx / d : 1, nz = d > 1e-4 ? dz / d : 0;
      p.x = tx + nx * r;
      p.z = tz + nz * r;
      const into = this.vel.x * nx + this.vel.z * nz;
      if (into < 0) { this.vel.x -= into * nx; this.vel.z -= into * nz; }
    }
  }

  /** put the camera at your eyes (smoothed over steps, with a little bob as you walk) */
  private place(dt: number, shake = 0) {
    const want = this.pos.y + EYE;
    if (this.onGround && want > this.eyeY) this.eyeY += (want - this.eyeY) * Math.min(1, dt * 14);
    else this.eyeY = want;
    const sp = Math.hypot(this.vel.x, this.vel.z);
    const moving = this.onGround && sp > 0.6;
    this.bobAmt += ((moving ? 1 : 0) - this.bobAmt) * Math.min(1, dt * 6);
    this.bob += dt * sp * 1.7;
    const s = shake * shake * 0.5;
    this.shakeOff.set((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s);
    this.camera.position.set(this.pos.x, this.eyeY + Math.sin(this.bob * 2) * 0.05 * this.bobAmt, this.pos.z).add(this.shakeOff);
    this.camera.rotation.set(this.pitch, this.yaw, Math.sin(this.bob) * 0.006 * this.bobAmt, 'YXZ');
    this.camera.updateMatrixWorld();
  }

  private tryMove(dx: number, dz: number, step: number) {
    if (dx === 0 && dz === 0) return;
    const nx = this.pos.x + dx, nz = this.pos.z + dz;
    const ground = this.support(nx, nz, this.pos.y + step);
    // a wall too high to step up (unless it's no higher than where you already stand)
    if (ground > this.pos.y + step - 0.02 && ground > this.support(this.pos.x, this.pos.z, this.pos.y + step) + 0.01) return;
    // something at head height
    if (this.blocked(nx, this.pos.y + 1.1, nz) || this.blocked(nx, this.pos.y + HEAD - 0.05, nz)) return;
    this.pos.x = nx;
    this.pos.z = nz;
  }

  private liquids(dt: number) {
    const x = Math.floor(this.pos.x), z = Math.floor(this.pos.z);
    const feet = this.liquidAt(x, Math.floor(this.pos.y + 0.25), z);
    const waist = this.liquidAt(x, Math.floor(this.pos.y + 0.8), z);
    const eyes = this.liquidAt(x, Math.floor(this.eyeY - 0.05), z);
    const swim = (m: number) => m === M.WATER || m === M.OIL;
    this.inWater = swim(waist);
    this.underwater = swim(eyes);
    if (this.inWater && !this.wasIn) this.onEvent('swim');
    this.wasIn = this.inWater;
    // lava, acid and liquid nitrogen throw you straight back out
    this.ouchT -= dt;
    const bad = feet === M.LAVA || feet === M.ACID || feet === M.NITROGEN ? feet : 0;
    if (bad) {
      this.vel.y = 10;
      this.vel.x *= -0.6;
      this.vel.z *= -0.6;
      this.pos.y += 0.3;
      this.onGround = false;
      if (this.ouchT <= 0) {
        this.ouchT = 2;
        this.onEvent(bad === M.LAVA ? 'hot' : bad === M.ACID ? 'acid' : 'cold');
      }
    }
  }

  /** the drawn ground surface in a column: the highest point at or below y0 (-100 if there is none) */
  surface(x: number, z: number, y0: number): number {
    if (x < 0 || z < 0 || x >= SX || z >= SZ) return -100;
    const { mats, fills } = this.g;
    const col = x + z * SX;
    for (let y = Math.min(SY - 1, Math.floor(y0)); y >= 0; y--) {
      const i = col + y * LAYER;
      if (!solidish(mats[i])) continue;
      const d = fills[i] / 255;
      if (d < 0.5) continue;
      // the surface is drawn where the fill crosses one half between this cell and the one above
      const j = i + LAYER;
      const above = y + 1 < SY && solidish(mats[j]) ? fills[j] / 255 : 0;
      return y + 0.5 + (d - 0.5) / Math.max(0.001, d - above);
    }
    return -100;
  }

  /** the highest ground under your footprint, no higher than top */
  private support(x: number, z: number, top: number): number {
    let best = -100;
    for (const [ox, oz] of [[-RADIUS, -RADIUS], [RADIUS, -RADIUS], [-RADIUS, RADIUS], [RADIUS, RADIUS]]) {
      best = Math.max(best, this.surface(Math.floor(x + ox), Math.floor(z + oz), top));
    }
    return best;
  }

  /** is there solid ground at height y anywhere in your footprint? */
  private blocked(x: number, y: number, z: number): boolean {
    const iy = Math.floor(y);
    if (iy < 0 || iy >= SY) return false;
    const { mats, fills } = this.g;
    for (const [ox, oz] of [[-RADIUS, -RADIUS], [RADIUS, -RADIUS], [-RADIUS, RADIUS], [RADIUS, RADIUS]]) {
      const ix = Math.floor(x + ox), iz = Math.floor(z + oz);
      if (ix < 0 || iz < 0 || ix >= SX || iz >= SZ) continue;
      const i = ix + iz * SX + iy * LAYER;
      if (solidish(mats[i]) && fills[i] >= 128) return true;
    }
    return false;
  }

  private liquidAt(x: number, y: number, z: number): number {
    if (x < 0 || z < 0 || y < 0 || x >= SX || z >= SZ || y >= SY) return 0;
    const i = x + z * SX + y * LAYER;
    const m = this.g.mats[i];
    return T_STATE[m] === State.LIQUID && this.g.fills[i] > 50 ? m : 0;
  }

  /** the nearest column with ground to stand on, searching outward from (x, z) */
  private findGround(x: number, z: number): [number, number, number] {
    for (let r = 0; r < 64; r += 2) {
      for (let a = 0; a < (r === 0 ? 1 : 16); a++) {
        const px = x + Math.cos((a / 16) * Math.PI * 2) * r, pz = z + Math.sin((a / 16) * Math.PI * 2) * r;
        const s = this.surface(Math.floor(px), Math.floor(pz), SY - 1);
        if (s > -50 && !this.liquidAt(Math.floor(px), Math.floor(s + 0.3), Math.floor(pz))) return [Math.floor(px) + 0.5, s, Math.floor(pz) + 0.5];
      }
    }
    return [SX / 2, SY - 2, SZ / 2];
  }

  private findPeak(): number {
    let best = 0;
    for (let z = 0; z < SZ; z++) for (let x = 0; x < SX; x++) best = Math.max(best, this.surface(x, z, SY - 1));
    return best;
  }
}
