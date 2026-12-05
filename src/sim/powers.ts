// God powers (v3). Two brushes and six events to call down on the island:
//   Sculpt     raise the ground under the brush, or hold Shift to lower it (grass and snow stay on top)
//   Grow       paint life: bare earth turns green, flowers and grass come up, saplings take root
//   Spawn      drop in an animal that belongs on this island (a fish or a duck in water)
//   Lightning  a bolt out of the sky, right where you click
//   Meteor     a burning rock falls from space: a crater, splashes of molten rock, a lump of iron
//   Tornado    a twister wanders the island: it lifts sand and water, rips up trees, carries sheep off
//   Quake      the ground shakes: slopes slide, cliff edges crumble, trees fall and a crack opens
//   Volcano    a cone rises out of the ground and erupts lava, bombs and ash, then smokes quietly
// The brushes act once per application like the other tools. The events live for a while and run
// every tick inside the simulation, so everything they do is real terrain, liquid, heat and physics
// that the rest of the world reacts to (lava sets trees alight, water drains into the crack...).

import { A_FISH, ANIMAL_NAMES } from './animals.ts';
import { VOLCANIC } from './biomes.ts';
import { F_SEASON } from './climate.ts';
import { LAYER, SX, SY, SZ } from './constants.ts';
import { GAS_SMOKE, GAS_SPARK, GAS_STEAM } from './gas.ts';
import type { DecorSpec } from './generate.ts';
import { M, State, T_STATE } from './materials.ts';
import { P_METEOR, P_QUAKE, P_TORNADO, P_VOLCANO, POWER_STRIDE, type ToolApply } from './protocol.ts';
import type { Simulator } from './simulate.ts';
import { sproutHeight, sproutKind, TREE_BURNING, TREE_BURNT, TREE_STANDING } from './trees.ts';
import { F_SETTLED, F_SOURCE, SOLID_FILL, type World } from './world.ts';

export interface Power {
  id: number;
  kind: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number;
  life: number;
  /** meteor: blast radius; tornado: funnel radius; quake: how far it reaches; volcano: cone height */
  r: number;
  /** how strong it is right now, 0..1 (it fades in and out) */
  s: number;
  /** quake: the crack's direction; volcano: the cone's base radius (and vx: the lava rivers' direction) */
  a: number;
  /** quake: how far the crack has opened; volcano: 1 once it has started erupting */
  b: number;
  /** volcano: the crater floor; quake: rocks broken off so far */
  top: number;
  /** volcano: the ground heights the cone is built on */
  base: Float32Array | null;
  done: boolean;
}

const isTerrain = (m: number) => { const st = T_STATE[m]; return st === State.SOLID || st === State.POWDER; };
const isLiquid = (m: number) => T_STATE[m] === State.LIQUID;
const isOpen = (m: number) => m === M.AIR || T_STATE[m] === State.GAS;

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
/** 1 in the middle of the brush, easing to 0 at its edge */
function soft(d: number, r: number) {
  const t = Math.min(1, Math.max(0, (d - r * 0.5) / (r * 0.5 + 0.8)));
  return 1 - t * t * (3 - 2 * t);
}
/** the smallest turn from angle b to angle a */
function turn(a: number, b: number) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
/** how long a volcano takes to rise before it erupts (seconds) */
const BUILD = 6;

export class Powers {
  list: Power[] = [];
  /** flowers, tufts and bushes Grow made since the last frame (the worker passes them on) */
  newDecor: DecorSpec[] = [];
  /** how many more decorations the island has room for (kept up to date by the worker) */
  decorRoom = 1000;
  /** short messages for the player ("no room for a volcano here") */
  toasts: string[] = [];
  private nextId = 1;
  private sim: Simulator;
  private w: World;
  /** liquid cells a rising volcano has pushed aside this tick */
  private displaced = 0;

  constructor(sim: Simulator) {
    this.sim = sim;
    this.w = sim.w;
  }

  clear(): void {
    this.list = [];
    this.newDecor = [];
  }

  count(kind: number): number {
    let n = 0;
    for (const p of this.list) if (p.kind === kind) n++;
    return n;
  }

  private add(kind: number, x: number, y: number, z: number, life: number, r: number): Power {
    const p: Power = { id: this.nextId++, kind, x, y, z, vx: 0, vy: 0, vz: 0, age: 0, life, r, s: 0, a: 0, b: 0, top: 0, base: null, done: false };
    this.list.push(p);
    return p;
  }

  /** one application of a power tool */
  apply(a: ToolApply): void {
    switch (a.tool) {
      case 'sculpt': this.sculpt(a); break;
      case 'grow': this.grow(a); break;
      case 'spawn': this.spawn(a); break;
      case 'lightning': this.sim.climate.strike(a.x + 0.5, a.z + 0.5); break;
      case 'meteor': this.meteor(a); break;
      case 'tornado': this.tornado(a); break;
      case 'quake': this.quake(a); break;
      case 'volcano': this.volcano(a); break;
    }
  }

  step(dt: number): void {
    if (!this.list.length) return;
    this.displaced = 0;
    for (const p of this.list) {
      p.age += dt;
      if (p.kind === P_METEOR) this.stepMeteor(p, dt);
      else if (p.kind === P_TORNADO) this.stepTornado(p, dt);
      else if (p.kind === P_QUAKE) this.stepQuake(p);
      else this.stepVolcano(p);
      if (p.age >= p.life && !p.done) {
        if (p.kind === P_VOLCANO) this.dormant(p);
        p.done = true;
      }
    }
    if (this.list.some((p) => p.done)) this.list = this.list.filter((p) => !p.done);
  }

  /** kind, x, y, z, then (meteor) velocity or (the rest) strength, size, age, and the id: POWER_STRIDE floats each */
  pack(): Float32Array {
    const out = new Float32Array(this.list.length * POWER_STRIDE);
    let o = 0;
    for (const p of this.list) {
      out[o] = p.kind; out[o + 1] = p.x; out[o + 2] = p.kind === P_VOLCANO ? p.top : p.y; out[o + 3] = p.z;
      if (p.kind === P_METEOR) { out[o + 4] = p.vx; out[o + 5] = p.vy; out[o + 6] = p.vz; }
      else { out[o + 4] = p.s; out[o + 5] = p.r; out[o + 6] = p.age; }
      out[o + 7] = p.id;
      o += POWER_STRIDE;
    }
    return out;
  }

  // ───────────────────────────── ground helpers ─────────────────────────────

  /** the top terrain cell of column (x, z) near height y0: climbs out of the ground or drops down to it (-1: none) */
  private surface(x: number, z: number, y0: number): number {
    const w = this.w;
    if (x < 0 || z < 0 || x >= SX || z >= SZ) return -1;
    const col = x + z * SX;
    let y = Math.max(0, Math.min(SY - 1, Math.round(y0)));
    if (isTerrain(w.mat[col + y * LAYER])) {
      for (let k = 0; k < 12 && y + 1 < SY && isTerrain(w.mat[col + (y + 1) * LAYER]); k++) y++;
      if (y + 1 < SY && isTerrain(w.mat[col + (y + 1) * LAYER])) return -1; // deep under an overhang
      return col + y * LAYER;
    }
    for (let k = 0; k < 16 && y > 0; k++) {
      y--;
      if (isTerrain(w.mat[col + y * LAYER])) return col + y * LAYER;
    }
    return -1;
  }

  /** the height of the ground (not water) under (x, z), looking down from fromY; -1 if there is none */
  private groundY(x: number, z: number, fromY: number): number {
    const w = this.w;
    if (x < 0 || z < 0 || x >= SX || z >= SZ) return -1;
    const col = x + z * SX;
    for (let y = Math.min(SY - 1, Math.floor(fromY)); y >= Math.max(0, Math.floor(fromY) - 24); y--) {
      const i = col + y * LAYER;
      if (isTerrain(w.mat[i]) && w.fill[i] >= 40) return y + w.fill[i] / 255 - 0.15;
    }
    return -1;
  }

  /** the top non-air cell (ground or water) of column (x, z), looking down from fromY; -1 if none */
  private topCell(x: number, z: number, fromY: number, depth = 14): number {
    const w = this.w;
    if (x < 0 || z < 0 || x >= SX || z >= SZ) return -1;
    const col = x + z * SX;
    for (let y = Math.min(SY - 1, Math.floor(fromY)); y >= Math.max(0, Math.floor(fromY) - depth); y--) {
      const i = col + y * LAYER;
      if (!isOpen(w.mat[i])) return i;
    }
    return -1;
  }

  // ───────────────────────────── Sculpt ─────────────────────────────

  private sculpt(a: ToolApply): void {
    const lower = !!a.alt;
    const r = a.r + 0.6;
    const cx = a.x + 0.5, cz = a.z + 0.5;
    const R = Math.ceil(r + 1);
    let changed = 0;
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const x = a.x + dx, z = a.z + dz;
        if (x < 1 || z < 1 || x >= SX - 1 || z >= SZ - 1) continue;
        const f = soft(Math.hypot(x + 0.5 - cx, z + 0.5 - cz), r);
        if (f < 0.03) continue;
        const i = this.surface(x, z, a.y);
        if (i < 0) continue;
        const amount = 255 * 0.075 * f;
        if (lower ? this.lowerCell(i, amount) : this.raiseCell(i, amount)) changed++;
      }
    }
    if (changed) {
      this.sim.trees.settle(cx, cz, r + 1.5);
      this.sim.animals.reground(cx, cz, r + 1.5);
    }
  }

  /** what is under a snow cover (the body a raised snowy column is made of) */
  private under(i: number): number {
    const b = i >= LAYER ? this.w.mat[i - LAYER] : M.STONE;
    if (b === M.GRASS) return M.DIRT;
    return isTerrain(b) ? b : M.DIRT;
  }

  /** raise one column: the top cell fills up, then a new cell grows on top (grass and snow stay on top) */
  private raiseCell(i: number, amount: number): boolean {
    const w = this.w;
    const m = w.mat[i];
    if (m === M.SPRING || (w.flags[i] & F_SOURCE)) return false;
    const y = i >> 14;
    const f = w.fill[i];
    if (f + amount <= 255) { w.setFill(i, f + amount); return true; }
    if (y + 1 >= SY - 4) {
      if (f >= 255) return false;
      w.setFill(i, 255);
      return true;
    }
    const j = i + LAYER;
    const above = w.mat[j];
    if (isTerrain(above)) return false;
    if (isLiquid(above)) {
      // the water on top is pushed up out of the way
      this.sim.liquids.spawnDrop(above, (j & 127) + 0.5, y + 1.7, ((j >> 7) & 127) + 0.5, 0, 2, 0, w.mass[j], w.temp[j]);
    }
    const skin = m === M.GRASS || m === M.SNOW;
    if (skin) w.set(i, m === M.GRASS ? M.DIRT : this.under(i), undefined, 0, 0, 255);
    else w.setFill(i, 255);
    w.set(j, m, w.temp[i], 0, m === M.SNOW ? w.flags[i] & F_SEASON : 0, Math.max(14, Math.round(f + amount - 255)));
    return true;
  }

  /** lower one column: the top cell thins out and goes, and the cell under it is the new top (grass moves down) */
  private lowerCell(i: number, amount: number): boolean {
    const w = this.w;
    const m = w.mat[i];
    if (m === M.SPRING || (w.flags[i] & F_SOURCE)) return false;
    if ((i >> 14) < 4) return false;
    const b = i - LAYER;
    // always leave a floor: never dig through the bottom of the island
    if (!isTerrain(w.mat[b]) || !isTerrain(w.mat[b - LAYER]) || w.fill[b - LAYER] < SOLID_FILL) return false;
    const f = w.fill[i];
    if (f - amount >= 14) { w.setFill(i, f - amount); return true; }
    const below = w.mat[b];
    w.set(i, M.AIR);
    if (m === M.GRASS && (below === M.DIRT || below === M.MUD)) w.set(b, M.GRASS, undefined, 0, 0, w.fill[b]);
    const rest = amount - f;
    if (rest > 0 && w.fill[b] - rest >= 40) w.setFill(b, w.fill[b] - rest);
    return true;
  }

  // ───────────────────────────── Grow ─────────────────────────────

  private grow(a: ToolApply): void {
    const w = this.w, rng = w.rng, sim = this.sim;
    const r = a.r + 0.6;
    const cx = a.x + 0.5, cz = a.z + 0.5;
    const R = Math.ceil(r);
    let greened = 0;
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const x = a.x + dx, z = a.z + dz;
        const d = Math.hypot(x + 0.5 - cx, z + 0.5 - cz);
        if (d > r || rng.next() > 0.25 + 0.5 * soft(d, r * 0.8)) continue;
        const i = this.surface(x, z, a.y);
        if (i < 0 || (i >> 14) >= SY - 1 || !isOpen(w.mat[i + LAYER])) continue; // under water or buried: nothing grows
        const m = w.mat[i];
        if (m === M.DIRT || m === M.MUD || m === M.ASH) {
          w.set(i, M.GRASS, undefined, 0, 0, Math.max(w.fill[i], 150));
          greened++;
          if (rng.next() < 0.1) this.flower(i, rng.next() < 0.55 ? 2 : 1);
        } else if (m === M.GRASS && rng.next() < 0.045) {
          const roll = rng.next();
          this.flower(i, roll < 0.6 ? 2 : roll < 0.9 ? 1 : 3);
        }
      }
    }
    // a sapling takes root now and then (in any weather: the magic does the work)
    if (rng.next() < 0.1 + r * 0.025) {
      const ang = rng.next() * Math.PI * 2, d = Math.sqrt(rng.next()) * r;
      const x = Math.floor(cx + Math.cos(ang) * d), z = Math.floor(cz + Math.sin(ang) * d);
      const i = this.surface(x, z, a.y);
      if (i >= 0) {
        const kind = sproutKind(w.biome, w.mat[i], rng.next());
        const y = kind >= 0 ? sim.trees.site(x, z, kind, true) : -1;
        if (y >= 0) {
          const t = sim.trees.plant(x + 0.5, y, z + 0.5, kind, sproutHeight(kind, rng.next()), rng.u32() % 1000000);
          t.growth = 0.15;
          w.event({ t: 'puff', x: x + 0.5, y: y + 0.4, z: z + 0.5, c: 0x9be07a });
        }
      }
    }
    // saplings under the brush shoot up
    for (const t of sim.trees.list) {
      if (t.state === TREE_STANDING && t.growth < 1 && (t.x - cx) ** 2 + (t.z - cz) ** 2 < (r + 1) ** 2) t.growth = Math.min(1, t.growth + 0.02);
    }
    if (greened && rng.next() < 0.3) w.event({ t: 'puff', x: cx, y: a.y + 1.2, z: cz, c: 0x8be06a });
  }

  /** a flower, a grass tuft or a bush comes up on this grass cell (the main thread draws it) */
  private flower(i: number, k: number): void {
    if (this.decorRoom <= 0) return;
    const w = this.w, rng = w.rng;
    const x = i & 127, z = (i >> 7) & 127, y = i >> 14;
    const sy = y + Math.min(1, w.fill[i] / 255);
    const fx = x + 0.2 + rng.next() * 0.6, fz = z + 0.2 + rng.next() * 0.6, rot = rng.next() * 6.28;
    if (k === 2) this.newDecor.push({ k, x: fx, y: sy - 0.05, z: fz, s: 0.5 + rng.next() * 0.45, r: rot, v: rng.int(6), cell: i });
    else if (k === 1) this.newDecor.push({ k, x: fx, y: sy - 0.1, z: fz, s: 0.6 + rng.next() * 0.6, r: rot, v: rng.int(3), cell: i });
    else this.newDecor.push({ k: 3, x: fx, y: sy - 0.25, z: fz, s: 0.6 + rng.next() * 0.5, r: rot, v: rng.int(2), cell: i });
    this.decorRoom--;
  }

  // ───────────────────────────── Spawn ─────────────────────────────

  private spawn(a: ToolApply): void {
    const name = this.sim.animals.spawnAt(a.x + 0.5, a.y + 1, a.z + 0.5, this.w.biome);
    if (!name) {
      if (this.sim.animals.list.length >= 90) this.toasts.push('The island has all the animals it can hold');
      return;
    }
    // the newcomer says hello
    this.w.event({ t: 'call', x: a.x + 0.5, y: a.y + 1.5, z: a.z + 0.5, c: ANIMAL_NAMES.indexOf(name) });
  }

  // ───────────────────────────── Meteor ─────────────────────────────

  private meteor(a: ToolApply): void {
    const w = this.w, rng = w.rng;
    if (this.count(P_METEOR) >= 4) return;
    const tx = a.x + 0.5, ty = a.y + 0.8, tz = a.z + 0.5;
    // it comes in from beyond the spot, as seen from the camera, so you watch it streak down toward you
    const ang = a.view !== undefined ? a.view + Math.PI + (rng.next() - 0.5) * 1.2 : rng.next() * Math.PI * 2;
    const T = 2.4; // seconds in the air
    const sx = tx + Math.cos(ang) * 85, sy = ty + 50, sz = tz + Math.sin(ang) * 85;
    const p = this.add(P_METEOR, sx, sy, sz, T + 4, Math.min(8.5, 3.4 + a.r * 0.7));
    p.vx = (tx - sx) / T; p.vy = (ty - sy) / T; p.vz = (tz - sz) / T;
    p.s = 1;
    // the main thread hears it coming (r: seconds until it lands)
    w.event({ t: 'meteor', x: tx, y: ty, z: tz, r: T });
  }

  private stepMeteor(p: Power, dt: number): void {
    const w = this.w;
    // small steps, so it can't skip through thin ground
    const n = 8;
    for (let k = 0; k < n; k++) {
      p.x += (p.vx * dt) / n; p.y += (p.vy * dt) / n; p.z += (p.vz * dt) / n;
      if (p.y < -15) { p.done = true; return; } // it missed the island and fell into the sky below
      const x = Math.floor(p.x), y = Math.floor(p.y), z = Math.floor(p.z);
      if (x < 0 || y < 0 || z < 0 || x >= SX || y >= SY || z >= SZ) continue;
      const i = x + z * SX + y * LAYER;
      const m = w.mat[i];
      if ((isTerrain(m) && w.fill[i] >= 90) || (isLiquid(m) && w.mass[i] > 0.3)) {
        this.impact(p, i);
        p.done = true;
        return;
      }
    }
  }

  /** the meteor hits: a crater, molten rock splashing out, glowing stones and a lump of hot iron */
  private impact(p: Power, i: number): void {
    const w = this.w, rng = w.rng, sim = this.sim;
    const x = (i & 127) + 0.5, y = (i >> 14) + 0.5, z = ((i >> 7) & 127) + 0.5;
    const wet = isLiquid(w.mat[i]);
    sim.explode(x, y, z, p.r);
    const n = Math.round(8 + p.r * 2.5);
    for (let k = 0; k < n; k++) {
      const a = rng.next() * Math.PI * 2, sp = 4 + rng.next() * 9;
      sim.liquids.spawnDrop(M.LAVA, x, y + 0.8, z, Math.cos(a) * sp, 7 + rng.next() * 9, Math.sin(a) * sp, 0.3, 1150);
    }
    for (let k = 0; k < 5; k++) {
      const a = rng.next() * Math.PI * 2, sp = 6 + rng.next() * 10;
      sim.physics.spawnRock(x, y + 1.2, z, Math.cos(a) * sp, 9 + rng.next() * 9, Math.sin(a) * sp, M.BASALT, 130 + rng.int(100), 1000);
    }
    if (wet) for (let k = 0; k < 30; k++) sim.gas.spawn(GAS_STEAM, x + (rng.next() - 0.5) * 6, y + 1, z + (rng.next() - 0.5) * 6, 0, 3 + rng.next() * 3, 0);
    // the meteorite itself rests at the bottom of the crater: a hot lump of iron with a crystal or two
    const fx = Math.floor(x), fz = Math.floor(z);
    for (let yy = Math.min(SY - 2, Math.floor(y + 2)); yy > 1; yy--) {
      const j = fx + fz * SX + yy * LAYER;
      if (!isTerrain(w.mat[j])) continue;
      // the blast leaves the crater floor ragged: thin rubble is pushed aside, firm ground carries the iron
      const k = w.fill[j] < SOLID_FILL ? j : j + LAYER;
      w.set(k, M.METAL, 1100, 0, 0, 230);
      for (const [dx, dz] of N4) {
        const c = k + dx + dz * SX;
        if (rng.next() < 0.5 && isOpen(w.mat[c])) w.set(c, M.CRYSTAL, 700, 0, 0, 110 + rng.int(90));
      }
      break;
    }
    sim.animals.frighten(x, z, 45);
    w.event({ t: 'disc', x, y, z, d: 'meteorite' });
  }

  // ───────────────────────────── Tornado ─────────────────────────────

  private tornado(a: ToolApply): void {
    const w = this.w, rng = w.rng;
    if (this.count(P_TORNADO) >= 3) { this.toasts.push('Three twisters at once is plenty'); return; }
    const g = this.groundY(a.x, a.z, a.y + 2);
    const p = this.add(P_TORNADO, a.x + 0.5, g >= 0 ? g : a.y + 1, a.z + 0.5, 20 + a.r * 1.2, 2.6 + a.r * 0.35);
    const ang = rng.next() * Math.PI * 2;
    p.vx = Math.cos(ang) * 2.6; p.vz = Math.sin(ang) * 2.6;
    w.event({ t: 'disc', x: p.x, y: p.y, z: p.z, d: 'tornado' });
  }

  private stepTornado(p: Power, dt: number): void {
    const w = this.w, rng = w.rng, sim = this.sim;
    p.s = smoothstep(0, 1.8, p.age) * (1 - smoothstep(p.life - 3, p.life, p.age));
    // it wanders, turning a little at random, and swings back when it nears the edge of the island
    let ang = Math.atan2(p.vz, p.vx) + (rng.next() - 0.5) * 0.3;
    const dx = 64 - p.x, dz = 64 - p.z;
    if (Math.hypot(dx, dz) > 34) ang += turn(Math.atan2(dz, dx), ang) * Math.min(1, dt * 1.5);
    p.vx = Math.cos(ang) * 2.6; p.vz = Math.sin(ang) * 2.6;
    p.x += p.vx * dt; p.z += p.vz * dt;
    // the foot of the funnel follows the ground
    const g = this.groundY(Math.floor(p.x), Math.floor(p.z), p.y + 6);
    if (g >= 0) p.y += (g - p.y) * Math.min(1, dt * 4);
    const s = p.s, R = p.r;
    if (s < 0.05) return;
    // it sucks up loose ground: sand, snow, ash and gravel fly up as grains, a lake makes a waterspout,
    // and grass gets torn off
    for (let k = 0; k < 3; k++) {
      if (rng.next() > s) continue;
      const a = rng.next() * Math.PI * 2, rr = Math.sqrt(rng.next()) * R * 1.3;
      const x = Math.floor(p.x + Math.cos(a) * rr), z = Math.floor(p.z + Math.sin(a) * rr);
      const i = this.topCell(x, z, p.y + 4, 10);
      if (i < 0) continue;
      const m = w.mat[i];
      const px = x + 0.5, py = (i >> 14) + 1, pz = z + 0.5;
      const ox = px - p.x, oz = pz - p.z, ol = Math.hypot(ox, oz) || 1;
      const vx = (-oz / ol) * 8 - (ox / ol) * 1.5, vz = (ox / ol) * 8 - (oz / ol) * 1.5, vy = 9 + rng.next() * 7;
      if (isLiquid(m)) {
        const take = Math.min(w.mass[i], 0.2);
        sim.liquids.spawnDrop(m, px, py + 0.2, pz, vx, vy + 3, vz, take, w.temp[i]);
        w.mass[i] -= take;
        if (w.mass[i] < 0.02) w.set(i, M.AIR); else w.wakeLiquid(i);
      } else if (T_STATE[m] === State.POWDER) {
        const take = Math.min(w.fill[i], 110);
        if (sim.physics.spawnGrain(px, py + 0.3, pz, vx, vy, vz, m, take, w.temp[i])) w.setFill(i, w.fill[i] - take);
      } else if (m === M.GRASS && rng.next() < 0.3) {
        w.set(i, M.DIRT, undefined, 0, 0, w.fill[i]);
        w.event({ t: 'puff', x: px, y: py, z: pz, c: 0x7bbf4f });
      }
    }
    // everything loose whirls round it and up: grains, rocks, fallen trees
    sim.physics.swirl(p.x, p.y, p.z, R * 2.4, s);
    // trees in its path are torn out
    for (const t of sim.trees.list) {
      if (t.state !== TREE_STANDING && t.state !== TREE_BURNING && t.state !== TREE_BURNT) continue;
      const tx = t.x - p.x, tz = t.z - p.z, d = Math.hypot(tx, tz) || 1;
      if (d > R * 1.25 || rng.next() > s * dt * 3) continue;
      sim.trees.topple(t, (-tz / d) * 9 + (tx / d) * 2, 6, (tx / d) * 9 + (tz / d) * 2);
    }
    // and the animals are picked up and carried round
    if (sim.animals.swirl(p.x, p.y, p.z, R * 1.7, s, dt, p.vx, p.vz)) w.event({ t: 'disc', x: p.x, y: p.y + 4, z: p.z, d: 'sheepnado' });
  }

  // ───────────────────────────── Quake ─────────────────────────────

  private quake(a: ToolApply): void {
    const w = this.w;
    if (this.count(P_QUAKE) >= 2) return;
    const r = 16 + a.r * 2.2;
    const p = this.add(P_QUAKE, a.x + 0.5, a.y + 1, a.z + 0.5, 5.5, r);
    p.a = w.rng.next() * Math.PI;
    w.event({ t: 'quake', x: p.x, y: p.y, z: p.z, r });
    w.event({ t: 'disc', x: p.x, y: p.y, z: p.z, d: 'earthquake' });
  }

  private stepQuake(p: Power): void {
    const w = this.w, rng = w.rng, sim = this.sim;
    p.s = smoothstep(0, 0.4, p.age) * (1 - smoothstep(p.life - 1.8, p.life, p.age));
    const s = p.s, R = p.r;
    // loose slopes slide, and the edges of cliffs crumble away
    const n = Math.round(70 * s);
    for (let k = 0; k < n; k++) {
      const a = rng.next() * Math.PI * 2, d = Math.sqrt(rng.next()) * R;
      const x = Math.floor(p.x + Math.cos(a) * d), z = Math.floor(p.z + Math.sin(a) * d);
      const i = this.topCell(x, z, SY - 2, SY - 2);
      if (i < 0) continue;
      const m = w.mat[i];
      if (T_STATE[m] === State.POWDER) {
        w.flags[i] &= ~F_SETTLED;
        w.disturb(i);
        w.keepAwake(i);
        continue;
      }
      if (T_STATE[m] !== State.SOLID || m === M.SPRING || (w.flags[i] & F_SOURCE) || p.top >= 60) continue;
      if (rng.next() > 0.3 * s || !this.ledge(i)) continue;
      if (sim.physics.spawnRock(x + 0.5, (i >> 14) + 0.5, z + 0.5, (rng.next() - 0.5) * 2, 1.5, (rng.next() - 0.5) * 2, m === M.GRASS ? M.DIRT : m, w.fill[i], w.temp[i])) {
        w.set(i, M.AIR);
        p.top++;
      }
    }
    // the ground cracks open along a line through the epicentre
    this.fissure(p);
    if (w.tick % 3 === 0) {
      // trees topple, animals hop and run, loose rocks rattle about
      for (const t of sim.trees.list) {
        if (t.state !== TREE_STANDING && t.state !== TREE_BURNING && t.state !== TREE_BURNT) continue;
        if (Math.hypot(t.x - p.x, t.z - p.z) > R || rng.next() > s * 0.035) continue;
        const a = rng.next() * Math.PI * 2;
        sim.trees.topple(t, Math.cos(a) * 5, 1, Math.sin(a) * 5);
      }
      sim.physics.jolt(p.x, p.z, R, s);
      for (const an of sim.animals.list) {
        if (an.air || an.kind === A_FISH || Math.hypot(an.x - p.x, an.z - p.z) > R || rng.next() > 0.15 * s) continue;
        sim.animals.fling(an, (rng.next() - 0.5) * 2, 3 + rng.next() * 2, (rng.next() - 0.5) * 2);
      }
    }
    if (w.tick % 15 === 0) sim.animals.frighten(p.x, p.z, R * 1.3);
    // lakes slosh: water jumps off the surface
    for (let k = 0; k < 4; k++) {
      if (rng.next() > s * 0.7) continue;
      const a = rng.next() * Math.PI * 2, d = Math.sqrt(rng.next()) * R;
      const x = Math.floor(p.x + Math.cos(a) * d), z = Math.floor(p.z + Math.sin(a) * d);
      const i = this.topCell(x, z, SY - 2, SY - 2);
      if (i < 0 || !isLiquid(w.mat[i]) || w.mass[i] < 0.3) continue;
      const take = 0.12;
      sim.liquids.spawnDrop(w.mat[i], x + 0.5, (i >> 14) + 1.1, z + 0.5, (rng.next() - 0.5) * 2, 3 + rng.next() * 3, (rng.next() - 0.5) * 2, take, w.temp[i]);
      w.mass[i] -= take;
      w.wakeLiquid(i);
    }
  }

  /** a ground cell at the top of a drop: open on one side with nothing under that side */
  private ledge(i: number): boolean {
    const w = this.w;
    const x = i & 127, z = (i >> 7) & 127, y = i >> 14;
    if (y < 2) return false;
    for (const [dx, dz] of N4) {
      const xx = x + dx, zz = z + dz;
      if (xx < 0 || zz < 0 || xx >= SX || zz >= SZ) continue;
      const j = xx + zz * SX + y * LAYER;
      if (isOpen(w.mat[j]) && isOpen(w.mat[j - LAYER])) return true;
    }
    return false;
  }

  /** the crack runs out from the epicentre both ways at 7 blocks a second while the ground shakes */
  private fissure(p: Power): void {
    const len = p.r * 0.75;
    const want = Math.min(len, p.age * 7);
    const dx = Math.cos(p.a), dz = Math.sin(p.a);
    while (p.b < want) {
      p.b += 0.5;
      for (const side of [-1, 1]) {
        const t = p.b * side;
        const wob = Math.sin(t * 0.55 + p.id) * 1.3;
        const x = Math.floor(p.x + dx * t - dz * wob), z = Math.floor(p.z + dz * t + dx * wob);
        this.crack(x, z, Math.round(2 + 3.5 * (1 - p.b / len)), p.b < 1);
      }
    }
  }

  /** open one column of the crack, `depth` cells deep (never through the bottom of the island) */
  private crack(x: number, z: number, depth: number, dust: boolean): void {
    const w = this.w;
    const i = this.topCell(x, z, SY - 2, SY - 2);
    if (i < 0) return;
    // dig under water too: the lake drains into the crack
    let top = i;
    while (top >= LAYER && isLiquid(w.mat[top])) top -= LAYER;
    if (!isTerrain(w.mat[top])) return;
    const col = x + z * SX;
    const y = top >> 14;
    let floor = y;
    while (floor > 0 && isTerrain(w.mat[col + (floor - 1) * LAYER])) floor--;
    const bottom = Math.max(floor + 3, y - depth + 1);
    if (bottom > y) return;
    for (let yy = y; yy >= bottom; yy--) {
      const j = col + yy * LAYER;
      const m = w.mat[j];
      if (!isTerrain(m) || m === M.SPRING || (w.flags[j] & F_SOURCE)) continue;
      w.set(j, M.AIR);
    }
    if (dust || w.rng.next() < 0.3) w.event({ t: 'puff', x: x + 0.5, y: y + 1, z: z + 0.5, c: 0x8a7560 });
    // a volcanic island bleeds lava into its cracks
    if (w.biome === VOLCANIC && w.rng.next() < 0.5) w.set(col + bottom * LAYER, M.LAVA, 1150, 0, 0, 0.7);
  }

  // ───────────────────────────── Volcano ─────────────────────────────

  private volcano(a: ToolApply): void {
    const w = this.w, sim = this.sim;
    if (this.count(P_VOLCANO) >= 2) { this.toasts.push('Two volcanoes at once is plenty'); return; }
    const base = this.groundY(a.x, a.z, a.y + 1);
    if (base < 0) return;
    const H = Math.min(9 + a.r * 1.6, SY - 7 - base);
    if (H < 5) { this.toasts.push('No room for a volcano up here: try lower ground'); return; }
    const Rb = H * 1.5 + 2;
    const p = this.add(P_VOLCANO, a.x + 0.5, base, a.z + 0.5, 34, H);
    p.a = Rb;
    p.vx = w.rng.next() * Math.PI * 2; // which way the lava rivers will run
    const rc = 1.6 + H * 0.12;
    p.top = base + this.cone(0, H, Rb, rc);
    // remember the ground the cone is built on
    const R = Math.ceil(Rb), n = R * 2 + 1;
    const ground = new Float32Array(n * n).fill(-1);
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        if (Math.hypot(dx, dz) <= Rb + 0.5) ground[dx + R + (dz + R) * n] = this.groundY(a.x + dx, a.z + dz, base + H + 2);
      }
    }
    p.base = ground;
    // everything standing where it rises is pushed aside
    for (const t of sim.trees.list) {
      if (t.state !== TREE_STANDING && t.state !== TREE_BURNING && t.state !== TREE_BURNT) continue;
      const tx = t.x - p.x, tz = t.z - p.z, d = Math.hypot(tx, tz) || 1;
      if (d < Rb * 0.85) sim.trees.topple(t, (tx / d) * 8, 4, (tz / d) * 8);
    }
    for (const an of sim.animals.list) {
      const ax = an.x - p.x, az = an.z - p.z, d = Math.hypot(ax, az) || 1;
      if (an.kind !== A_FISH && d < Rb) sim.animals.fling(an, (ax / d) * 7, 7, (az / d) * 7);
    }
    w.event({ t: 'quake', x: p.x, y: base, z: p.z, r: Rb * 1.5 });
  }

  /** how high the cone stands above its base at distance d from the middle (with the crater dip) */
  private cone(d: number, H: number, Rb: number, rc: number): number {
    const flank = (dd: number) => H * Math.pow(Math.max(0, 1 - dd / Rb), 1.35);
    if (d >= rc) return flank(d);
    const depth = 2.4 + H * 0.08;
    return flank(rc) - (1 - (d / rc) ** 2) * depth;
  }

  private stepVolcano(p: Power): void {
    const w = this.w, rng = w.rng, sim = this.sim;
    const H = p.r, Rb = p.a, rc = 1.6 + H * 0.12;
    const cx = p.x, cz = p.z;
    // 1. the cone rises out of the ground over a few seconds
    if (p.age < BUILD + 0.2 && p.base) {
      const q = smoothstep(0, BUILD, p.age);
      const R = Math.ceil(Rb), n = R * 2 + 1;
      const x0 = Math.floor(cx), z0 = Math.floor(cz);
      for (let dz = -R; dz <= R; dz++) {
        for (let dx = -R; dx <= R; dx++) {
          // a third of the columns each tick (all of them on the last tick)
          if (p.age < BUILD && (((dx + dz * 3 + w.tick) % 3) + 3) % 3 !== 0) continue;
          const g = p.base[dx + R + (dz + R) * n];
          if (g < 0) continue;
          const x = x0 + dx, z = z0 + dz;
          if (x < 1 || z < 1 || x >= SX - 1 || z >= SZ - 1) continue;
          const d = Math.hypot(x + 0.5 - cx, z + 0.5 - cz);
          if (d > Rb) continue;
          // the summit stands level with the ground at the middle; toward the foot the cone settles onto
          // the ground around it, so on a slope it doesn't end in a cliff
          const target = Math.min(SY - 5, g + ((p.y - g) * (1 - smoothstep(Rb * 0.2, Rb * 0.85, d)) + this.cone(d, H, Rb, rc)) * q);
          if (target > g) this.rockTo(x, z, target, d < rc + 2 ? 950 : d < rc + 6 ? 700 : -1);
        }
      }
      if (w.tick % 6 === 0) {
        sim.trees.settle(cx, cz, Rb + 1);
        sim.animals.reground(cx, cz, Rb + 1);
      }
      p.s = q * 0.35;
      return;
    }
    // 2. it erupts
    const e = smoothstep(BUILD, BUILD + 1.5, p.age) * (1 - smoothstep(p.life - 7, p.life - 1, p.age));
    p.s = Math.max(0.15, e);
    if (!p.b) {
      p.b = 1;
      this.ashSkirt(p);
      w.event({ t: 'disc', x: cx, y: p.top + 1, z: cz, d: 'volcano' });
      w.event({ t: 'boom', x: cx, y: p.top + 1.5, z: cz, r: 3 });
    }
    if (e < 0.02) return;
    const fy = p.top + 1;
    const rim = p.y + this.cone(rc, H, Rb, rc);
    // the highest row the lake may fill: one above the rim's own rock, so it spills over
    const brim = Math.floor(rim + 0.15) + 1;
    // the crater holds a lake of lava: the vent's heat melts any crust or plug that forms on it, and
    // fresh lava wells up until it brims over the rim and runs down the flanks
    for (let k = 0; k < 3; k++) {
      const a = rng.next() * Math.PI * 2, d = Math.sqrt(rng.next()) * (rc + 0.3);
      const x = Math.floor(cx + Math.cos(a) * d), z = Math.floor(cz + Math.sin(a) * d);
      if (x < 1 || z < 1 || x >= SX - 1 || z >= SZ - 1) continue;
      // the top cell of the crater's own rock in this column (anything above it is lava, or a crust of it)
      const bowl = Math.floor(p.y + this.cone(Math.hypot(x + 0.5 - cx, z + 0.5 - cz), H, Rb, rc) + 0.1);
      const col = x + z * SX;
      // all the lava in the column is kept hot, and any crust or plug of cooled rock melts back
      let top = -1;
      for (let y = Math.min(SY - 3, brim + 3); y >= bowl; y--) {
        const i = col + y * LAYER;
        const m = w.mat[i];
        if (isOpen(m)) continue;
        if (top < 0) top = y;
        if (m === M.LAVA) {
          w.temp[i] = Math.max(w.temp[i], 1180);
          w.markHot(i);
        } else if (y > bowl && isTerrain(m)) {
          w.set(i, M.LAVA, 1180, 0, 0, Math.max(0.3, w.fill[i] / 255));
        }
      }
      if (top < 0) continue;
      // and fresh lava wells up at the surface
      const i = col + top * LAYER;
      if (w.mat[i] === M.LAVA) {
        if (top <= brim && rng.next() < 0.4 * e) { w.mass[i] = Math.min(1, w.mass[i] + 0.25); w.wakeLiquid(i); }
      } else if (top + 1 <= brim && isOpen(w.mat[i + LAYER]) && rng.next() < e) {
        w.set(i + LAYER, M.LAVA, 1180, 0, 0, 0.5);
      }
    }
    // a lava fountain
    if (rng.next() < e) {
      sim.liquids.spawnDrop(M.LAVA, cx + (rng.next() - 0.5) * 1.5, fy + 0.8, cz + (rng.next() - 0.5) * 1.5,
        (rng.next() - 0.5) * 6, 12 + rng.next() * 12, (rng.next() - 0.5) * 6, 0.15, 1180);
    }
    // rivers of lava run down the flanks, fed from the crater so they keep flowing (they crust over
    // into dark ridges once the eruption stops)
    const L = Math.min(Rb * 0.7, rc + 1 + (p.age - BUILD) * 1.2);
    const rivers = H > 12 ? 3 : 2;
    for (let k = 0; k < rivers; k++) {
      if (rng.next() > e) continue;
      const ang = p.vx + (k * Math.PI * 2) / rivers + Math.sin(p.age * 0.4 + k * 2) * 0.12;
      const d = rc + 0.6 + rng.next() * Math.max(0, L - rc - 0.6), side = (rng.next() - 0.5) * 1.2;
      const x = Math.floor(cx + Math.cos(ang) * d - Math.sin(ang) * side), z = Math.floor(cz + Math.sin(ang) * d + Math.cos(ang) * side);
      const i = this.topCell(x, z, p.y + H + 3, Math.ceil(H) + 6);
      if (i < 0 || (i >> 14) >= SY - 2) continue;
      if (w.mat[i] === M.LAVA) {
        w.temp[i] = Math.max(w.temp[i], 1120);
        w.markHot(i);
        if (w.mass[i] < 0.6) { w.mass[i] += 0.12; w.wakeLiquid(i); }
      } else if (isTerrain(w.mat[i]) && isOpen(w.mat[i + LAYER]) && rng.next() < 0.35) {
        w.set(i + LAYER, M.LAVA, 1150, 0, 0, 0.3);
      }
    }
    // lava bombs: glowing rocks thrown high, that land far down the slopes
    if (rng.next() < 0.06 * e) {
      sim.physics.spawnRock(cx, fy + 1.5, cz, (rng.next() - 0.5) * 22, 16 + rng.next() * 12, (rng.next() - 0.5) * 22, M.BASALT, 90 + rng.int(110), 1100);
    }
    // a column of ash and sparks
    for (let k = 0; k < 2; k++) {
      sim.gas.spawnScenery(GAS_SMOKE, cx + (rng.next() - 0.5) * 2.5, fy + 1 + rng.next() * 2, cz + (rng.next() - 0.5) * 2.5,
        (rng.next() - 0.5) * 1.2, 4 + rng.next() * 4, (rng.next() - 0.5) * 1.2, 6 + rng.next() * 4);
    }
    if (rng.next() < 0.3 * e) sim.gas.spawn(GAS_SPARK, cx, fy + 1.5, cz, (rng.next() - 0.5) * 8, 8 + rng.next() * 8, (rng.next() - 0.5) * 8);
    // ash drifts down over the island
    if (rng.next() < 0.08 * e) {
      sim.physics.spawnGrain(cx + (rng.next() - 0.5) * 16, Math.min(SY + 6, fy + 10), cz + (rng.next() - 0.5) * 16, (rng.next() - 0.5) * 6, 0, (rng.next() - 0.5) * 6, M.ASH, 70, 120);
    }
    // now and then it blows its top
    if (rng.next() < 0.012 * e) w.event({ t: 'boom', x: cx, y: fy + 1, z: cz, r: 2.5 });
    if (w.tick % 20 === 0) sim.animals.frighten(cx, cz, Rb * 1.4);
  }

  /** the lower slopes of a new volcano are dusted with ash: lighter than the bare rock of the summit */
  private ashSkirt(p: Power): void {
    const w = this.w, Rb = p.a, R = Math.ceil(Rb);
    const x0 = Math.floor(p.x), z0 = Math.floor(p.z);
    for (let dz = -R; dz <= R; dz++) {
      for (let dx = -R; dx <= R; dx++) {
        const d = Math.hypot(dx, dz);
        if (d < Rb * 0.4 || d > Rb) continue;
        const x = x0 + dx, z = z0 + dz;
        // in patches and streaks, more of it further down
        const n = 0.5 + 0.25 * Math.sin(x * 0.45 + z * 0.21 + p.id) + 0.25 * Math.sin(z * 0.52 - x * 0.31);
        if (n > smoothstep(Rb * 0.4, Rb * 0.8, d) * 0.9) continue;
        const i = this.topCell(x, z, p.y + p.r + 2, Math.ceil(p.r) + 14);
        if (i >= 0 && w.mat[i] === M.BASALT) w.set(i, M.ASH, w.temp[i], 0, F_SETTLED, w.fill[i]);
      }
    }
  }

  /** build a column of rock up to height `top` (fresh rock near the crater is still hot: temp, or -1 for cold) */
  private rockTo(x: number, z: number, top: number, temp: number): void {
    const w = this.w;
    const cur = this.groundY(x, z, Math.ceil(top) + 2);
    if (cur >= top - 0.02) return;
    const col = x + z * SX;
    const from = Math.max(1, cur < 0 ? Math.floor(top) - 1 : Math.floor(cur + 0.15));
    for (let y = from; y < SY - 3; y++) {
      const want = Math.min(255, Math.round((top + 0.15 - y) * 255));
      if (want < 14) break;
      const j = col + y * LAYER;
      const m = w.mat[j];
      if (isTerrain(m) && w.fill[j] >= want) continue;
      if (isLiquid(m) && this.displaced++ < 40) {
        // the lake is pushed aside
        this.sim.liquids.spawnDrop(m, x + 0.5, y + 1.5, z + 0.5, (w.rng.next() - 0.5) * 3, 4, (w.rng.next() - 0.5) * 3, w.mass[j], w.temp[j]);
      }
      w.set(j, M.BASALT, temp >= 0 ? temp : w.defaultTemp(M.BASALT, y), 0, 0, isTerrain(m) ? Math.max(w.fill[j], want) : want);
    }
  }

  /** the eruption is over: a lava pocket stays in the crater and keeps it smoking */
  private dormant(p: Power): void {
    const w = this.w;
    const x = Math.floor(p.x), z = Math.floor(p.z);
    const i = this.topCell(x, z, p.top + 8, 14);
    if (i < 0) return;
    // the surface of the crater lake stays molten (the rest of it crusts over)
    const j = isLiquid(w.mat[i]) ? i : i + LAYER;
    if ((j >> 14) < SY - 1) w.set(j, M.LAVA, 1200, 0, F_SOURCE, 1);
    this.sim.vents.push([p.x, (j >> 14) + 1.5, p.z, 0, 1]);
  }
}
