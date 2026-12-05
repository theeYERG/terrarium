// Animals (v3): sheep and ducks on the meadow, lizards in the desert and on the volcano,
// penguins on the tundra, crabs on tropical beaches and fish in the lakes. They wander, graze,
// keep to their flock, swim and sleep at night. They run from fire and blasts, fall when the
// ground under them is dug away (a sheep's wool slows its fall), get singed (a black sheep slowly
// regrows its wool) and get flung by explosions and tornadoes. It all runs in the worker on the
// same grid as everything else, so the animals always stand on the real terrain.

import { DESERT, MEADOW, TROPICAL, TUNDRA, VOLCANIC } from './biomes.ts';
import { LAYER, SX, SY, SZ } from './constants.ts';
import { M, State, T_STATE } from './materials.ts';
import type { World } from './world.ts';

export const A_SHEEP = 0, A_DUCK = 1, A_LIZARD = 2, A_PENGUIN = 3, A_CRAB = 4, A_FISH = 5;
export const ANIMAL_KINDS = 6;
export const ANIMAL_NAMES = ['sheep', 'duck', 'lizard', 'penguin', 'crab', 'fish'];
/** what an animal is doing; the renderer poses it to match */
export const ACT_IDLE = 0, ACT_WALK = 1, ACT_GRAZE = 2, ACT_SLEEP = 3, ACT_SWIM = 4, ACT_AIR = 5, ACT_RUN = 6, ACT_FLOP = 7;
/** floats per animal in the frame message: id, kind, x, y, z, yaw, act, wool */
export const ANIMAL_STRIDE = 8;
export const MAX_ANIMALS = 90;

export interface Animal {
  id: number;
  kind: number;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number;
  /** where it's heading */
  tx: number; ty: number; tz: number;
  act: number;
  /** seconds left in the current activity */
  timer: number;
  /** falling or flung */
  air: boolean;
  /** sheep: 1 = fluffy, 0 = singed bare */
  wool: number;
  /** seconds left running away, and which way */
  fear: number;
  fx: number; fz: number;
  /** herd number (sheep, penguins), 0 = a loner */
  flock: number;
  /** fish: seconds spent out of the water */
  land: number;
  /** seconds spent in deadly heat */
  hurt: number;
}

interface KindSpec {
  speed: number;
  run: number;
  /** the highest step it can climb */
  climb: number;
  /** avoid: keeps out of the water (and paddles back to shore if it falls in); swim: happy on or in
   *  the water; walk: walks along the bottom */
  water: 'avoid' | 'swim' | 'walk';
  /** how hot (°C) it can bear before it runs, gets singed or worse */
  burn: number;
  /** seconds between calls (0 = silent) */
  call: number;
}

const SPEC: KindSpec[] = [
  { speed: 1.0, run: 3.4, climb: 1.15, water: 'avoid', burn: 75, call: 28 }, // sheep
  { speed: 0.8, run: 2.6, climb: 0.9, water: 'swim', burn: 60, call: 24 }, // duck
  { speed: 1.7, run: 4.6, climb: 1.6, water: 'avoid', burn: 140, call: 0 }, // lizard: likes the heat
  { speed: 0.65, run: 1.7, climb: 0.9, water: 'swim', burn: 45, call: 34 }, // penguin
  { speed: 0.9, run: 2.5, climb: 1.0, water: 'walk', burn: 70, call: 0 }, // crab: walks along the bottom
  { speed: 1.1, run: 2.8, climb: 9, water: 'swim', burn: 50, call: 0 }, // fish
];

/** the land animal each biome gets from the spawn tool */
const LAND_ANIMAL = [A_SHEEP, A_LIZARD, A_PENGUIN, A_LIZARD, A_CRAB];
const PUFF = [0xf4f1ea, 0xd9d2c2, 0x9bb86a, 0x3a3f4a, 0xe0603a, 0x9fc4dc];

const isTerrain = (st: number) => st === State.SOLID || st === State.POWDER;

export class Animals {
  list: Animal[] = [];
  /** 1 = day, 0 = night (the main thread knows the time of day and sends it over) */
  daylight = 1;
  private w: World;
  private nextId = 1;
  /** the column under a spot: ground height, the liquid surface above it (-1: dry) and what's there */
  private p = { ground: -1, water: -1, mat: 0, liquid: 0 };
  /** the hottest spot found by heatAt: its temperature and direction */
  private hx = 0;
  private hz = 0;

  constructor(w: World) {
    this.w = w;
  }

  // ───────────────────────────── looking around ─────────────────────────────

  /** what's under (x, z), scanning down from height fromY */
  look(x: number, z: number, fromY: number) {
    const w = this.w, p = this.p;
    p.ground = -1; p.water = -1; p.mat = M.AIR; p.liquid = M.AIR;
    const xi = Math.floor(x), zi = Math.floor(z);
    if (xi < 0 || zi < 0 || xi >= SX || zi >= SZ) return p;
    const col = xi + zi * SX;
    for (let y = Math.min(SY - 1, Math.floor(fromY)); y >= 0; y--) {
      const i = col + y * LAYER;
      const m = w.mat[i];
      const st = T_STATE[m];
      if (st === State.LIQUID) {
        if (p.water < 0 && w.mass[i] > 0.08) { p.water = y + Math.min(1, w.mass[i]) - 0.1; p.liquid = m; }
        continue;
      }
      if (isTerrain(st) && w.fill[i] >= 40) {
        p.ground = y + w.fill[i] / 255 - 0.15;
        p.mat = m;
        return p;
      }
    }
    return p;
  }

  /** the highest temperature around a spot (body height and the ground under it) */
  private heatAt(x: number, y: number, z: number): number {
    const w = this.w;
    const xi = Math.floor(x), yi = Math.floor(y + 0.4), zi = Math.floor(z);
    let best = -300;
    this.hx = 0; this.hz = 0;
    for (let dy = -1; dy <= 0; dy++) {
      const yy = yi + dy;
      if (yy < 0 || yy >= SY) continue;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const xx = xi + dx, zz = zi + dz;
        if (xx < 0 || zz < 0 || xx >= SX || zz >= SZ) continue;
        const i = xx + zz * SX + yy * LAYER;
        const t = w.mat[i] === M.LAVA || w.mat[i] === M.FIRE ? Math.max(w.temp[i], 400) : w.temp[i];
        if (t > best) { best = t; this.hx = dx; this.hz = dz; }
      }
    }
    return best;
  }

  private isWater(x: number, y: number, z: number, min = 0.45): boolean {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    if (xi < 0 || yi < 0 || zi < 0 || xi >= SX || yi >= SY || zi >= SZ) return false;
    const i = xi + zi * SX + yi * LAYER;
    return this.w.mat[i] === M.WATER && this.w.mass[i] > min;
  }

  // ───────────────────────────── birth and death ─────────────────────────────

  spawn(kind: number, x: number, y: number, z: number, flock = 0): Animal | null {
    if (this.list.length >= MAX_ANIMALS) return null;
    const r = this.w.rng;
    const a: Animal = {
      id: this.nextId++, kind, x, y, z, vx: 0, vy: 0, vz: 0, yaw: r.next() * Math.PI * 2, tx: x, ty: y, tz: z,
      act: ACT_IDLE, timer: r.next() * 2, air: false, wool: 1, fear: 0, fx: 0, fz: 0, flock, land: 0, hurt: 0,
    };
    this.list.push(a);
    return a;
  }

  /** the spawn tool: drop an animal at a spot (a fish or a duck in water). Returns its name. */
  spawnAt(x: number, y: number, z: number, biome: number): string | null {
    const w = this.w, r = w.rng;
    const p = this.look(x, z, y + 2.5);
    if (p.ground < 0 && p.water < 0) return null;
    const wet = p.water >= 0 && p.liquid === M.WATER && p.water > p.ground + 0.7;
    if (p.liquid === M.LAVA && p.water > p.ground) return null;
    let kind = LAND_ANIMAL[biome] ?? A_SHEEP;
    if (wet) kind = biome === MEADOW && r.next() < 0.5 ? A_DUCK : biome === TUNDRA && r.next() < 0.4 ? A_PENGUIN : A_FISH;
    const flockMate = this.list.find((o) => o.kind === kind && o.flock > 0 && Math.hypot(o.x - x, o.z - z) < 14);
    let a: Animal | null;
    if (kind === A_FISH) {
      const depth = p.water - Math.max(p.ground, -1);
      a = this.spawn(kind, x, p.water - Math.min(depth * 0.5, 1.2), z);
    } else {
      // it drops in from a little above, with a puff
      const top = wet ? p.water - 0.2 : p.ground;
      a = this.spawn(kind, x, top + 2.2, z, flockMate ? flockMate.flock : 0);
      if (a) a.air = true;
    }
    if (!a) return null;
    w.event({ t: 'puff', x, y: (wet ? p.water : p.ground) + 1, z, c: PUFF[kind] });
    return ANIMAL_NAMES[kind];
  }

  private kill(k: number, c = 0x6b6b6b) {
    const a = this.list[k];
    this.w.event({ t: 'puff', x: a.x, y: a.y + 0.5, z: a.z, c });
    this.list.splice(k, 1);
  }

  /** an explosion: animals near it are flung, the ones right at it are lost */
  blast(x: number, y: number, z: number, r: number): void {
    for (let k = this.list.length - 1; k >= 0; k--) {
      const a = this.list[k];
      const dx = a.x - x, dy = a.y + 0.4 - y, dz = a.z - z;
      const d = Math.hypot(dx, dy, dz);
      if (d > r * 2.4) {
        if (d < r * 6) this.scare(a, x, z);
        continue;
      }
      if (d < r * 0.55) { this.kill(k); continue; }
      const pow = (1 - d / (r * 2.4)) * 16 + 4, l = Math.hypot(dx, dz) || 1;
      this.fling(a, dx / l * pow, 6 + pow * 0.7, dz / l * pow);
    }
  }

  /** throw an animal through the air (blasts, tornadoes) */
  fling(a: Animal, vx: number, vy: number, vz: number) {
    a.air = true;
    a.vx = vx; a.vy = vy; a.vz = vz;
    a.fear = 4;
    a.fx = vx; a.fz = vz;
    if (a.kind === A_SHEEP && vy > 6) this.w.event({ t: 'disc', x: a.x, y: a.y, z: a.z, d: 'flying-sheep' });
  }

  /** run away from a spot */
  scare(a: Animal, x: number, z: number) {
    if (a.air || a.kind === A_FISH && a.fear > 0) return;
    const dx = a.x - x, dz = a.z - z, l = Math.hypot(dx, dz) || 1;
    a.fear = 2.5 + this.w.rng.next() * 2;
    a.fx = dx / l; a.fz = dz / l;
  }

  /** a loud noise (thunder, a meteor) frightens everything within r blocks */
  frighten(x: number, z: number, r: number) {
    for (const a of this.list) if (Math.hypot(a.x - x, a.z - z) < r) this.scare(a, x, z);
  }

  /** a tornado: animals near the funnel are lifted and carried round it. True if it picked up a sheep. */
  swirl(x: number, y: number, z: number, r: number, s: number, dt: number, fvx = 0, fvz = 0): boolean {
    const rng = this.w.rng;
    let sheep = false;
    for (const a of this.list) {
      if (a.kind === A_FISH) continue;
      const dx = a.x - x, dz = a.z - z, d = Math.hypot(dx, dz) || 0.01;
      if (d > r) continue;
      const tx = -dz / d, tz = dx / d;
      if (!a.air) {
        if (rng.next() < s * 0.08) {
          this.fling(a, tx * 6 - dx / d, 7 + rng.next() * 4, tz * 6 - dz / d);
          if (a.kind === A_SHEEP) sheep = true;
        }
        continue;
      }
      // carried round and up while it's in the funnel (it falls again once it's thrown clear)
      a.vy += (a.y - y < 14 ? 30 : 18) * s * dt;
      const k = Math.min(1, dt * 2) * s;
      a.vx += (tx * 10 + fvx - a.vx) * k - (dx / d) * 4 * dt * s;
      a.vz += (tz * 10 + fvz - a.vz) * k - (dz / d) * 4 * dt * s;
    }
    return sheep;
  }

  /** sculpting raised the ground: animals standing on it ride up with it */
  reground(x: number, z: number, r: number) {
    for (const a of this.list) {
      if (a.air || a.kind === A_FISH || Math.hypot(a.x - x, a.z - z) > r) continue;
      const p = this.look(a.x, a.z, a.y + 2.5);
      if (p.ground > a.y && p.ground < a.y + 2.5) a.y = p.ground;
    }
  }

  /** the eraser takes animals away too */
  removeNear(x: number, y: number, z: number, r: number) {
    for (let k = this.list.length - 1; k >= 0; k--) {
      const a = this.list[k];
      if (Math.hypot(a.x - x, a.y + 0.4 - y, a.z - z) < r + 0.8) this.kill(k, PUFF[a.kind]);
    }
  }

  // ───────────────────────────── a new island ─────────────────────────────

  /** a fresh island gets the animals of its biome */
  populate(biome: number) {
    this.list = [];
    this.nextId = 1;
    const herd = (kind: number, groups: number, size: number, ok: (m: number) => boolean) => {
      for (let g = 0; g < groups; g++) {
        const c = this.findLand(64, 64, 40, ok);
        if (!c) continue;
        for (let k = 0; k < size; k++) {
          const s = k === 0 ? c : this.findLand(c[0], c[2], 4, ok);
          if (s) this.spawn(kind, s[0], s[1], s[2], size > 1 ? g + 1 : 0);
        }
      }
    };
    switch (biome) {
      case MEADOW: herd(A_SHEEP, 2, 4, (m) => m === M.GRASS); this.onWater(A_DUCK, 3); this.inWater(6); break;
      case DESERT: herd(A_LIZARD, 5, 1, (m) => m === M.SAND || m === M.SANDSTONE); this.inWater(4); break;
      case TUNDRA: herd(A_PENGUIN, 2, 3, (m) => m === M.SNOW || m === M.ICE); this.inWater(4); break;
      case VOLCANIC: herd(A_LIZARD, 4, 1, (m) => m === M.BASALT || m === M.ASH || m === M.STONE || m === M.OBSIDIAN); break;
      case TROPICAL: herd(A_CRAB, 6, 1, (m) => m === M.SAND); this.inWater(8); break;
    }
  }

  /** a dry, gentle, cool spot of the right ground within r blocks of (cx, cz) */
  private findLand(cx: number, cz: number, r: number, ok: (m: number) => boolean): [number, number, number] | null {
    const w = this.w, rng = w.rng;
    for (let tries = 0; tries < 160; tries++) {
      const a = rng.next() * Math.PI * 2, d = Math.sqrt(rng.next()) * r;
      const x = Math.floor(cx + Math.cos(a) * d) + 0.5, z = Math.floor(cz + Math.sin(a) * d) + 0.5;
      const p = this.look(x, z, SY - 1);
      if (p.ground < 0 || (p.water >= 0 && p.water > p.ground + 0.2) || !ok(p.mat)) continue;
      const g = p.ground;
      let flat = true;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const q = this.look(x + dx, z + dz, g + 3);
        if (q.ground < 0 || Math.abs(q.ground - g) > 1.1) { flat = false; break; }
      }
      if (!flat) continue;
      const i = Math.floor(x) + Math.floor(z) * SX + Math.min(SY - 1, Math.floor(g) + 1) * LAYER;
      if (w.temp[i] > 40) continue;
      return [x, g, z];
    }
    return null;
  }

  /** ducks on open water */
  private onWater(kind: number, n: number) {
    const rng = this.w.rng;
    for (let tries = 0, made = 0; tries < 300 && made < n; tries++) {
      const x = 14 + Math.floor(rng.next() * (SX - 28)) + 0.5, z = 14 + Math.floor(rng.next() * (SZ - 28)) + 0.5;
      const p = this.look(x, z, SY - 1);
      if (p.water < 0 || p.liquid !== M.WATER || p.water - p.ground < 1.2) continue;
      if (this.spawn(kind, x, p.water - 0.12, z, 9)) made++;
    }
  }

  /** fish anywhere there's water two cells deep (under the ice too) */
  private inWater(n: number) {
    const w = this.w, rng = w.rng;
    for (let tries = 0, made = 0; tries < 400 && made < n; tries++) {
      const xi = 10 + Math.floor(rng.next() * (SX - 20)), zi = 10 + Math.floor(rng.next() * (SZ - 20));
      for (let y = SY - 2; y >= 1; y--) {
        const i = xi + zi * SX + y * LAYER;
        if (w.mat[i] !== M.WATER || w.mass[i] < 0.6) continue;
        if (w.mat[i - LAYER] !== M.WATER) break;
        if (this.spawn(A_FISH, xi + 0.5, y - 0.4, zi + 0.5)) made++;
        break;
      }
    }
  }

  // ───────────────────────────── every tick ─────────────────────────────

  step(dt: number, fires: { x: number; z: number; onFire: boolean }[]) {
    for (let k = this.list.length - 1; k >= 0; k--) {
      const a = this.list[k];
      const alive = a.kind === A_FISH ? this.fish(a, dt) : this.walker(a, dt, fires);
      if (!alive) this.kill(k, a.kind === A_FISH ? 0xdfe8ee : 0x555555);
      else if (a.y < -12) this.list.splice(k, 1); // fell off the island
    }
  }

  private walker(a: Animal, dt: number, fires: { x: number; z: number; onFire: boolean }[]): boolean {
    const w = this.w, r = w.rng, sp = SPEC[a.kind];
    if (a.kind === A_SHEEP && a.wool < 1) a.wool = Math.min(1, a.wool + dt / 90); // the wool grows back

    // ── heat: lava is the end, fire singes, warm ground makes it run ──
    const heat = this.heatAt(a.x, a.y, a.z);
    if (heat > sp.burn) {
      if (a.kind === A_SHEEP && a.wool > 0.3) {
        a.wool = 0;
        w.event({ t: 'puff', x: a.x, y: a.y + 0.7, z: a.z, c: 0x3b3632 });
        w.event({ t: 'disc', x: a.x, y: a.y, z: a.z, d: 'black-sheep' });
      }
      // a moment in the flames is survivable, staying in them is not
      a.hurt += dt * (heat > sp.burn * 2.4 ? 1 : 0.25);
      if (a.hurt > 1.5) return false;
    } else a.hurt = Math.max(0, a.hurt - dt * 0.5);
    if (heat > Math.min(45, sp.burn * 0.7) && a.fear <= 0 && !a.air) {
      const l = Math.hypot(this.hx, this.hz);
      if (l > 0) { a.fear = 2.5; a.fx = -this.hx / l; a.fz = -this.hz / l; } else this.scare(a, a.x + r.next() - 0.5, a.z + r.next() - 0.5);
    }
    if (a.fear <= 0 && !a.air && (w.tick + a.id) % 15 === 0) {
      for (const t of fires) if (t.onFire && Math.abs(t.x - a.x) < 6 && Math.abs(t.z - a.z) < 6) { this.scare(a, t.x, t.z); break; }
    }

    // ── falling or flying ──
    if (a.air) {
      a.vy -= 24 * dt;
      if (a.kind === A_SHEEP && a.wool > 0.5 && a.vy < -2.4) a.vy += (-2.4 - a.vy) * Math.min(1, dt * 6); // the wool slows its fall
      const drag = Math.exp(-dt * 0.5);
      a.vx *= drag; a.vz *= drag;
      let nx = a.x + a.vx * dt, nz = a.z + a.vz * dt;
      const ny = a.y + a.vy * dt;
      if (this.look(nx, nz, a.y + 0.6).ground > a.y + 0.3) { nx = a.x; nz = a.z; a.vx *= -0.3; a.vz *= -0.3; } // bumped into a wall
      a.x = Math.min(SX - 1, Math.max(1, nx));
      a.z = Math.min(SZ - 1, Math.max(1, nz));
      const p = this.look(a.x, a.z, Math.max(a.y, ny) + 0.5);
      if (p.liquid === M.LAVA && p.water >= 0 && ny <= p.water) return false;
      const floats = p.water >= 0 && p.water > p.ground + 0.5 && sp.water !== 'walk';
      const surface = floats ? p.water - 0.25 : p.ground;
      if (p.ground >= 0 && ny <= surface) {
        if (p.water >= 0 && p.water > p.ground + 0.3) w.event({ t: 'splash', x: a.x, y: p.water, z: a.z });
        a.y = surface;
        a.air = false;
        a.vx = a.vy = a.vz = 0;
        a.act = ACT_IDLE;
        a.timer = 0.5 + r.next() * 0.8;
      } else a.y = ny;
      if (a.air) a.act = ACT_AIR;
      return true;
    }

    // ── standing on the ground, or afloat ──
    const p = this.look(a.x, a.z, a.y + 1.4);
    if (p.liquid === M.LAVA && p.water >= 0 && p.water > a.y - 0.3) return false;
    const water = p.water >= 0 && p.liquid !== M.LAVA && p.water > p.ground + 0.25 ? p.water : -1;
    const swimming = water >= 0 && water - p.ground > 0.55 && sp.water !== 'walk';
    if (!swimming && (p.ground < 0 || p.ground < a.y - 0.45)) { a.air = true; a.vy = 0; return true; } // the ground went away
    a.y = swimming ? water - (a.kind === A_DUCK ? 0.12 : 0.3) : p.ground;

    // ── what to do ──
    let speed = 0, dx = 0, dz = 0;
    a.timer -= dt;
    if (a.fear > 0) {
      a.fear -= dt;
      speed = sp.run * (swimming ? 0.5 : 1);
      dx = a.fx; dz = a.fz;
      a.act = swimming ? ACT_SWIM : ACT_RUN;
    } else if (swimming && sp.water === 'avoid') {
      // fell in: paddle back to the nearest shore
      if (a.timer <= 0 || a.act !== ACT_SWIM) { this.shore(a); a.act = ACT_SWIM; a.timer = 4; }
      speed = sp.speed * 0.7;
      dx = a.tx - a.x; dz = a.tz - a.z;
    } else {
      if (a.timer <= 0) this.decide(a, swimming);
      if (a.act === ACT_WALK || (a.act === ACT_SWIM && Math.hypot(a.tx - a.x, a.tz - a.z) > 0.3)) {
        dx = a.tx - a.x; dz = a.tz - a.z;
        if (Math.hypot(dx, dz) < 0.3) { a.act = swimming ? ACT_SWIM : ACT_IDLE; a.timer = Math.min(a.timer, 0.5 + r.next() * 2); dx = dz = 0; }
        else speed = sp.speed * (a.kind === A_LIZARD ? 1.6 : 1);
      }
      if (a.act === ACT_SLEEP && this.daylight > 0.3) a.timer = Math.min(a.timer, r.next() * 2); // morning
    }

    if (speed > 0) {
      const l = Math.hypot(dx, dz) || 1;
      dx /= l; dz /= l;
      const nx = Math.min(SX - 1.5, Math.max(1.5, a.x + dx * speed * dt)), nz = Math.min(SZ - 1.5, Math.max(1.5, a.z + dz * speed * dt));
      const q = this.look(nx, nz, a.y + sp.climb + 0.6);
      const qWater = q.water >= 0 && q.liquid === M.WATER && q.water > q.ground + 0.25;
      let ok = q.ground >= 0 && q.ground <= a.y + sp.climb + (swimming ? 0.6 : 0);
      if (q.liquid === M.LAVA && q.water >= 0) ok = false;
      if (ok && !swimming && a.fear <= 0 && q.ground < a.y - 2.2) ok = false; // won't step off a cliff unless it panics
      if (ok && qWater && !swimming && sp.water === 'avoid' && a.fear <= 0) ok = false; // keeps its feet dry
      if (ok && this.heatAt(nx, q.ground, nz) > Math.min(45, sp.burn * 0.7) && a.fear <= 0) ok = false;
      if (ok) {
        a.x = nx; a.z = nz;
        a.yaw = Math.atan2(-dz, dx);
        if (!swimming && a.act !== ACT_RUN && a.act !== ACT_SWIM) a.act = ACT_WALK;
      } else if (a.fear > 0) {
        // blocked while running: veer off to one side
        const s = r.next() < 0.5 ? 1 : -1;
        const fx = a.fx;
        a.fx = -a.fz * s; a.fz = fx * s;
      } else {
        a.act = swimming ? ACT_SWIM : ACT_IDLE;
        a.timer = 0.3 + r.next() * 0.8;
      }
    } else if (a.act === ACT_RUN) a.act = ACT_IDLE;

    // the odd bleat, quack or squawk (not at night)
    if (sp.call > 0 && this.daylight > 0.3 && r.next() < dt / sp.call) w.event({ t: 'call', x: a.x, y: a.y + 0.6, z: a.z, c: a.kind });
    return true;
  }

  /** pick the next thing to do */
  private decide(a: Animal, swimming: boolean) {
    const r = this.w.rng, sp = SPEC[a.kind];
    if (this.daylight < 0.22) { a.act = ACT_SLEEP; a.timer = 3 + r.next() * 4; return; }
    const roll = r.next();
    const grazes = a.kind === A_SHEEP && !swimming;
    if (grazes && roll < 0.35) { a.act = ACT_GRAZE; a.timer = 2 + r.next() * 4; return; }
    const walkChance = a.kind === A_LIZARD ? 0.3 : a.kind === A_SHEEP ? 0.75 : 0.55;
    if (roll > walkChance) { a.act = swimming ? ACT_SWIM : ACT_IDLE; a.timer = 1 + r.next() * (a.kind === A_LIZARD ? 5 : 3); return; }
    // somewhere nearby, drawn toward the rest of the flock
    let cx = a.x, cz = a.z;
    if (a.flock > 0) {
      let n = 0, sx = 0, sz = 0;
      for (const o of this.list) if (o !== a && o.flock === a.flock && o.kind === a.kind) { sx += o.x; sz += o.z; n++; }
      if (n > 0 && Math.hypot(sx / n - a.x, sz / n - a.z) > 4) { cx = sx / n; cz = sz / n; }
    }
    for (let tries = 0; tries < 6; tries++) {
      const ang = r.next() * Math.PI * 2, d = (cx === a.x ? 2 : 0) + r.next() * (a.kind === A_LIZARD ? 4 : 5);
      const tx = Math.min(SX - 2, Math.max(2, cx + Math.cos(ang) * d)), tz = Math.min(SZ - 2, Math.max(2, cz + Math.sin(ang) * d));
      const q = this.look(tx, tz, a.y + 4);
      if (q.ground < 0 || q.liquid === M.LAVA && q.water >= 0) continue;
      const wet = q.water >= 0 && q.water > q.ground + 0.25;
      if (wet && sp.water === 'avoid') continue;
      a.tx = tx; a.tz = tz;
      a.act = swimming && wet ? ACT_SWIM : ACT_WALK;
      a.timer = Math.hypot(tx - a.x, tz - a.z) / sp.speed + 1.5;
      return;
    }
    a.act = swimming ? ACT_SWIM : ACT_IDLE;
    a.timer = 1;
  }

  /** the nearest dry land, for an animal that fell in the water */
  private shore(a: Animal) {
    let best = 1e9;
    a.tx = a.x; a.tz = a.z;
    for (let d = 2; d <= 14; d += 2) {
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2;
        const x = a.x + Math.cos(ang) * d, z = a.z + Math.sin(ang) * d;
        const q = this.look(x, z, a.y + 3);
        if (q.ground < 0 || (q.water >= 0 && q.water > q.ground + 0.25) || q.ground > a.y + 1.6) continue;
        if (d < best) { best = d; a.tx = x; a.tz = z; }
      }
      if (best < 1e9) return;
    }
  }

  private fish(a: Animal, dt: number): boolean {
    const w = this.w, r = w.rng;
    const xi = Math.floor(a.x), yi = Math.floor(a.y), zi = Math.floor(a.z);
    const inside = xi >= 0 && yi >= 0 && zi >= 0 && xi < SX && yi < SY && zi < SZ;
    const i = inside ? xi + zi * SX + yi * LAYER : -1;
    const m = i >= 0 ? w.mat[i] : M.AIR;

    if (a.air) {
      a.vy -= 20 * dt;
      a.x = Math.min(SX - 1, Math.max(1, a.x + a.vx * dt));
      a.z = Math.min(SZ - 1, Math.max(1, a.z + a.vz * dt));
      a.y += a.vy * dt;
      a.act = ACT_AIR;
      if (a.vy < 0 && this.isWater(a.x, a.y, a.z, 0.2)) {
        a.air = false; a.vx = a.vy = a.vz = 0;
        w.event({ t: 'splash', x: a.x, y: a.y + 0.5, z: a.z });
        a.ty = a.y - 1; a.tx = a.x; a.tz = a.z;
        return true;
      }
      const p = this.look(a.x, a.z, a.y + 0.5);
      if (p.ground >= 0 && a.y <= p.ground) { a.y = p.ground; a.air = false; a.vx = a.vy = a.vz = 0; }
      return true;
    }

    if (m === M.WATER && w.mass[i] > 0.3) {
      a.land = 0;
      if (w.temp[i] > 55) return false; // the water got too hot
      a.timer -= dt;
      const dx = a.tx - a.x, dy = a.ty - a.y, dz = a.tz - a.z, d = Math.hypot(dx, dy, dz);
      if (d < 0.3 || a.timer <= 0) this.fishTarget(a);
      else {
        const s = SPEC[A_FISH].speed * (a.fear > 0 ? 2.4 : 1);
        const nx = a.x + dx / d * s * dt, ny = a.y + dy / d * s * dt, nz = a.z + dz / d * s * dt;
        if (this.isWater(nx, ny, nz, 0.3)) {
          a.x = nx; a.y = ny; a.z = nz;
          if (Math.abs(dx) + Math.abs(dz) > 0.01) a.yaw = Math.atan2(-dz, dx);
        } else this.fishTarget(a);
      }
      if (a.fear > 0) a.fear -= dt;
      a.act = ACT_SWIM;
      // now and then one leaps out of the water
      const above = i + LAYER;
      if (yi < SY - 1 && w.mat[above] === M.AIR && r.next() < dt / 35) {
        a.air = true;
        a.vy = 5 + r.next() * 2;
        a.vx = Math.cos(a.yaw) * 1.4; a.vz = -Math.sin(a.yaw) * 1.4;
        a.y = yi + 0.9;
        w.event({ t: 'splash', x: a.x, y: a.y, z: a.z });
        w.event({ t: 'disc', x: a.x, y: a.y, z: a.z, d: 'leaping-fish' });
      }
      return true;
    }
    if (m === M.ICE) { a.act = ACT_IDLE; return true; } // frozen in: it waits for the thaw

    // out of the water: it flops about and wriggles back in if water is right there
    a.act = ACT_FLOP;
    a.land += dt;
    const p = this.look(a.x, a.z, a.y + 0.3);
    if (p.ground >= 0 && p.ground < a.y - 0.3) { a.air = true; a.vy = 0; return true; }
    if (p.ground >= 0) a.y = p.ground;
    if (r.next() < dt * 1.5) {
      for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (this.isWater(a.x + ox, a.y + 0.2, a.z + oz, 0.3) || this.isWater(a.x + ox, a.y - 0.8, a.z + oz, 0.3)) {
          a.air = true; a.vx = ox * 2; a.vz = oz * 2; a.vy = 3.5;
          return true;
        }
      }
    }
    return a.land < 12;
  }

  private fishTarget(a: Animal) {
    const r = this.w.rng;
    a.timer = 2 + r.next() * 4;
    for (let tries = 0; tries < 8; tries++) {
      const tx = a.x + (r.next() - 0.5) * 8, ty = a.y + (r.next() - 0.5) * 2.4, tz = a.z + (r.next() - 0.5) * 8;
      if (this.isWater(tx, ty, tz, 0.55)) { a.tx = tx; a.ty = ty; a.tz = tz; return; }
    }
    a.tx = a.x; a.ty = a.y; a.tz = a.z;
  }

  // ───────────────────────────── out ─────────────────────────────

  pack(): Float32Array {
    const out = new Float32Array(this.list.length * ANIMAL_STRIDE);
    let o = 0;
    for (const a of this.list) {
      out[o++] = a.id; out[o++] = a.kind; out[o++] = a.x; out[o++] = a.y; out[o++] = a.z;
      out[o++] = a.yaw; out[o++] = a.act; out[o++] = a.wool;
    }
    return out;
  }

  restore(list: Animal[]) {
    this.list = list.map((a) => ({ ...a, hurt: a.hurt ?? 0 }));
    this.nextId = 1 + this.list.reduce((m, a) => Math.max(m, a.id), 0);
  }

  get counts(): number[] {
    const c = new Array(ANIMAL_KINDS).fill(0);
    for (const a of this.list) c[a.kind]++;
    return c;
  }
}
