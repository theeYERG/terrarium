// Trees are separate low poly models now, not voxels. The worker keeps their state:
// standing → burning → burnt, or knocked over into a tumbling physics body.
// Trees are alive too: seeds sprout into saplings that grow up over a minute or so, grown trees
// now and then drop a seed nearby so forests creep outward, and burnt snags crumble after a
// while, which leaves room for the forest to grow back.

import { LAYER, SX, SY, SZ } from './constants.ts';
import { GAS_FIRE, GAS_SMOKE, GAS_SPARK, type Gas } from './gas.ts';
import { TREE_CACTUS, TREE_DEAD, TREE_OAK, TREE_PALM, TREE_PINE, TREE_ROUND, type TreeSpec } from './generate.ts';
import type { Physics } from './physics.ts';
import { SOLID_FILL, World } from './world.ts';
import { M, State, T_STATE } from './materials.ts';
import { TREE_STRIDE } from './protocol.ts';

export const TREE_STANDING = 0, TREE_BURNING = 1, TREE_BURNT = 2, TREE_FALLEN = 3, TREE_GONE = 4;

/** how big a tree is (drawn and as a body): a fresh sapling is about a fifth of its full size */
export const treeSize = (growth: number) => 0.18 + 0.82 * growth;

/** the ground each kind of tree can take root in */
function soilFor(kind: number, m: number): boolean {
  if (kind === TREE_CACTUS) return m === M.SAND;
  if (kind === TREE_PALM) return m === M.SAND || m === M.GRASS;
  if (kind === TREE_PINE) return m === M.GRASS || m === M.DIRT || m === M.SNOW || m === M.ASH;
  if (kind === TREE_DEAD) return false;
  return m === M.GRASS || m === M.DIRT || m === M.MUD || m === M.ASH;
}

/** what a seed grows into on this ground in this biome (-1: nothing grows here) */
export function sproutKind(biome: number, ground: number, roll: number): number {
  const soil = ground === M.GRASS || ground === M.DIRT || ground === M.MUD || ground === M.ASH;
  switch (biome) {
    case 1: return ground === M.SAND ? TREE_CACTUS : soil ? TREE_PALM : -1; // desert: cacti, palms at an oasis
    case 2: return soil || ground === M.SNOW ? TREE_PINE : -1; // tundra
    case 3: return soil ? TREE_PINE : -1; // volcanic: hardy pines on the ash
    case 4: return ground === M.SAND ? TREE_PALM : soil ? (roll < 0.6 ? TREE_ROUND : TREE_PALM) : -1; // tropical
    default: return soil ? (roll < 0.45 ? TREE_OAK : roll < 0.65 ? TREE_PINE : TREE_ROUND) : -1; // meadow
  }
}

/** how tall a new tree of this kind will grow */
export function sproutHeight(kind: number, roll: number): number {
  return kind === TREE_CACTUS ? 2.6 + roll * 2.2 : kind === TREE_PINE ? 6.5 + roll * 3.5 : 5.5 + roll * 3;
}

export interface TreeState extends TreeSpec {
  state: number;
  burn: number; // 0..1 how much has burned
  onFire: boolean;
  bodyId: number;
  growth: number; // 0 sapling .. 1 full grown
  deadT: number; // seconds since it burnt out (or vanished)
}

export class Trees {
  list: TreeState[] = [];
  private w: World;
  private gas: Gas;
  private physics: Physics;
  private tickN = 0;
  private nextId = 1;
  /** natural spreading stops at this many living trees */
  private cap = 120;

  constructor(w: World, gas: Gas, physics: Physics) {
    this.w = w;
    this.gas = gas;
    this.physics = physics;
    physics.onTreeSettled = () => {};
  }

  set(specs: TreeSpec[]) {
    this.list = specs.map((s) => ({ ...s, state: TREE_STANDING, burn: 0, onFire: false, bodyId: 0, growth: 1, deadT: 0 }));
    this.counted();
  }

  restore(list: TreeState[]) {
    this.list = list.map((t) => ({ ...t, state: t.state === TREE_FALLEN ? TREE_GONE : t.state, bodyId: 0, growth: t.growth ?? 1, deadT: t.deadT ?? 0 }));
    this.counted();
  }

  /** fresh ids for new saplings, and how far the forest may spread */
  private counted() {
    let max = 0;
    for (const t of this.list) max = Math.max(max, t.id);
    this.nextId = max + 1;
    this.cap = Math.min(400, Math.max(60, Math.round(this.list.length * 1.5)));
  }

  /** a young tree takes root (from a seed, or dropped by a grown tree nearby) */
  plant(x: number, y: number, z: number, kind: number, h: number, seed: number): TreeState {
    const t: TreeState = { id: this.nextId++, x, y, z, h, kind, seed, state: TREE_STANDING, burn: 0, onFire: false, bodyId: 0, growth: 0.06, deadT: 0 };
    this.list.push(t);
    return t;
  }

  /** is there a tree (living, or a burnt snag) within r blocks of (x, z)? */
  crowded(x: number, z: number, r: number): boolean {
    for (const t of this.list) {
      if (t.state !== TREE_STANDING && t.state !== TREE_BURNING && t.state !== TREE_BURNT) continue;
      if ((t.x - x) ** 2 + (t.z - z) ** 2 < r * r) return true;
    }
    return false;
  }

  /** can a young tree of this kind take root in column (x, z)? Its base height, or -1 */
  site(x: number, z: number, kind: number, anyWeather = false): number {
    const w = this.w;
    if (x < 1 || z < 1 || x >= SX - 1 || z >= SZ - 1) return -1;
    const open = (m: number) => m === M.AIR || T_STATE[m] === State.GAS;
    let y = SY - 2;
    while (y > 0 && open(w.mat[x + z * SX + y * LAYER])) y--;
    const i = x + z * SX + y * LAYER;
    if (y <= 0 || !soilFor(kind, w.mat[i]) || w.fill[i] < 150) return -1;
    for (let k = 1; k <= 8 && y + k < SY; k++) if (!open(w.mat[i + k * LAYER])) return -1;
    const temp = w.temp[i + LAYER];
    if (!anyWeather && (temp < 3 || temp > 40)) return -1;
    if (this.crowded(x + 0.5, z + 0.5, kind === TREE_CACTUS ? 2.5 : 3.2)) return -1;
    return y + w.fill[i] / 255 - 0.15;
  }

  /** now and then a grown tree drops a seed nearby: forests creep outward and grow back after fires */
  private spread() {
    // trees that are long gone leave the list
    if (this.list.some((t) => t.state === TREE_GONE && t.deadT > 3)) this.list = this.list.filter((t) => !(t.state === TREE_GONE && t.deadT > 3));
    const w = this.w, r = w.rng;
    if (!this.list.length || r.next() > 0.6) return;
    let living = 0;
    for (const t of this.list) if (t.state === TREE_STANDING || t.state === TREE_BURNING) living++;
    if (living >= this.cap) return;
    const p = this.list[r.int(this.list.length)];
    if (p.state !== TREE_STANDING || p.growth < 1 || p.onFire || p.kind === TREE_DEAD) return;
    const a = r.next() * Math.PI * 2, d = 3 + r.next() * 6;
    const x = Math.floor(p.x + Math.cos(a) * d), z = Math.floor(p.z + Math.sin(a) * d);
    const y = this.site(x, z, p.kind);
    if (y < 0) return;
    this.plant(x + 0.5, y, z + 0.5, p.kind, p.h * (0.85 + r.next() * 0.3), r.u32() % 1000000);
    w.event({ t: 'puff', x: x + 0.5, y: y + 0.4, z: z + 0.5, c: 0x9be07a });
  }

  private tempAt(x: number, y: number, z: number) {
    const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= SX || iy >= SY || iz >= SZ) return 20;
    return this.w.temp[ix + iz * SX + iy * LAYER];
  }

  private fall(t: TreeState, ix: number, iy: number, iz: number) {
    t.bodyId = this.physics.spawnTree(t.id, t.x, t.y, t.z, t.h * treeSize(t.growth), t.kind, ix, iy, iz);
    t.state = TREE_FALLEN;
  }

  knock(x: number, y: number, z: number, r: number) {
    for (const t of this.list) {
      if (t.state !== TREE_STANDING && t.state !== TREE_BURNING && t.state !== TREE_BURNT) continue;
      const dx = t.x - x, dy = t.y + 1.5 - y, dz = t.z - z;
      const d = Math.hypot(dx, dy, dz);
      if (d > r * 1.8) continue;
      const p = (1 - d / (r * 1.8)) * 26 + 6;
      const l = Math.hypot(dx, dz) || 1;
      this.fall(t, dx / l * p, p * 0.4, dz / l * p);
      if (d < r) t.onFire = true;
    }
  }

  /** knock one tree over (a tornado, an earthquake, a volcano rising under it) */
  topple(t: TreeState, ix: number, iy: number, iz: number) {
    if (t.state !== TREE_STANDING && t.state !== TREE_BURNING && t.state !== TREE_BURNT) return;
    this.fall(t, ix, iy, iz);
  }

  /** the ground moved under the trees around (x, z) (sculpting): standing trees ride up or down with it */
  settle(x: number, z: number, r: number) {
    const w = this.w;
    for (const t of this.list) {
      if (t.state !== TREE_STANDING && t.state !== TREE_BURNING && t.state !== TREE_BURNT) continue;
      if ((t.x - x) ** 2 + (t.z - z) ** 2 > r * r) continue;
      const ix = Math.floor(t.x), iz = Math.floor(t.z);
      if (ix < 0 || iz < 0 || ix >= SX || iz >= SZ) continue;
      const col = ix + iz * SX;
      for (let y = Math.min(SY - 1, Math.floor(t.y) + 3); y >= Math.max(0, Math.floor(t.y) - 4); y--) {
        const i = col + y * LAYER;
        const st = T_STATE[w.mat[i]];
        if ((st === State.SOLID || st === State.POWDER) && w.fill[i] >= 60) {
          const g = y + w.fill[i] / 255 - 0.15;
          if (Math.abs(g - t.y) < 3.5) t.y = g;
          break;
        }
      }
    }
  }

  /** a burnt snag crumbled away: a new sapling comes up from its roots, if the ground still suits it */
  private resprout(t: TreeState) {
    const w = this.w;
    const kind = t.kind === TREE_DEAD ? TREE_PINE : t.kind;
    const x = Math.floor(t.x), z = Math.floor(t.z);
    const y = this.site(x, z, kind, true);
    if (y < 0) return;
    this.plant(x + 0.5, y, z + 0.5, kind, sproutHeight(kind, w.rng.next()), w.rng.u32() % 1000000);
    w.event({ t: 'puff', x: x + 0.5, y: y + 0.4, z: z + 0.5, c: 0x9be07a });
    w.discover('phoenix-tree', x + 0.5, y + 1, z + 0.5);
  }

  update(dt: number) {
    const w = this.w;
    this.tickN++;
    if (this.tickN % 45 === 0) this.spread();
    let ablaze = 0, fx = 0, fy = 0, fz = 0;
    for (const t of this.list) {
      if (t.onFire) { ablaze++; fx = t.x; fy = t.y; fz = t.z; }
      if (t.state === TREE_GONE) { t.deadT += dt; continue; }
      // a burnt snag stands a while, then crumbles away and leaves room for new trees
      if (t.state === TREE_BURNT) {
        t.deadT += dt;
        if (t.deadT > 100 + (t.seed % 60)) { t.state = TREE_GONE; t.deadT = 0; this.resprout(t); continue; }
      }
      let x = t.x, y = t.y, z = t.z;
      if (t.state === TREE_FALLEN) {
        const b = this.physics.bodies.find((bb) => bb.id === t.bodyId);
        if (!b) { t.state = TREE_GONE; t.deadT = 0; continue; }
        x = b.px; y = b.py; z = b.pz;
      }
      // footing: the ground under a standing tree has to stay solid
      if ((t.state === TREE_STANDING || t.state === TREE_BURNT) && (this.tickN + t.id) % 8 === 0) {
        const ix = Math.floor(x), iy = Math.floor(y - 0.4), iz = Math.floor(z);
        let solid = false;
        if (iy >= 0 && ix >= 0 && iz >= 0 && ix < SX && iz < SZ) {
          for (let yy = iy; yy >= Math.max(0, iy - 1) && !solid; yy--) {
            const i = ix + iz * SX + yy * LAYER;
            const st = T_STATE[w.mat[i]];
            solid = (st === State.SOLID || st === State.POWDER) && w.fill[i] >= SOLID_FILL - 30;
          }
        }
        if (!solid) { this.fall(t, (w.rng.next() - 0.5) * 4, 0, (w.rng.next() - 0.5) * 4); continue; }
      }
      // saplings grow up while it's mild (not in a winter freeze or a heatwave)
      if (t.state === TREE_STANDING && t.growth < 1 && (this.tickN + t.id) % 15 === 0) {
        const temp = this.tempAt(x, y + 0.6, z);
        if (temp > 3 && temp < 45) t.growth = Math.min(1, t.growth + (15 * dt) / (t.kind === TREE_CACTUS ? 110 : 70));
      }
      const hh = t.h * treeSize(t.growth);
      // catching fire from hot air around the crown or trunk
      if (!t.onFire && t.state !== TREE_BURNT && (this.tickN + t.id) % 3 === 0) {
        const hot = Math.max(this.tempAt(x, y + 1, z), this.tempAt(x, y + hh * 0.6, z), this.tempAt(x + 1, y + hh * 0.6, z), this.tempAt(x - 1, y + hh * 0.6, z));
        if (hot > 260) { t.onFire = true; if (t.state === TREE_STANDING) t.state = TREE_BURNING; w.event({ t: 'ignite', x, y: y + hh * 0.6, z }); }
      }
      if (t.onFire) {
        t.burn = Math.min(1, t.burn + dt / 16);
        const strength = Math.sin(Math.min(1, t.burn) * Math.PI) * 0.8 + 0.2;
        const crownY = t.state === TREE_FALLEN ? y + 0.8 : y + hh * (t.kind === 1 ? 0.55 : 0.68);
        const spread = t.state === TREE_FALLEN ? hh * 0.4 : hh * 0.28;
        const n = w.rng.next() < strength * 0.9 ? 2 : 1;
        for (let k = 0; k < n; k++) {
          this.gas.spawn(GAS_FIRE, x + (w.rng.next() - 0.5) * spread * 2, crownY + (w.rng.next() - 0.5) * spread * 1.4, z + (w.rng.next() - 0.5) * spread * 2, 0, 1.5);
        }
        if (w.rng.next() < 0.25 * strength) this.gas.spawn(GAS_SMOKE, x, crownY + spread, z, 0, 2);
        if (w.rng.next() < 0.03 * strength) this.gas.spawn(GAS_SPARK, x, crownY + spread, z, (w.rng.next() - 0.5) * 4, 1, (w.rng.next() - 0.5) * 4);
        if (t.burn >= 1) {
          t.onFire = false;
          if (t.state === TREE_BURNING) t.state = TREE_BURNT;
        }
      }
    }
    // five trees ablaze at once: a forest fire
    if (ablaze >= 5) w.discover('forest-fire', fx, fy + 4, fz);
  }

  /** id, state, burn, onFire, x, y, z, kind, h, seed, growth: TREE_STRIDE floats per tree */
  pack(): Float32Array {
    const out = new Float32Array(this.list.length * TREE_STRIDE);
    let o = 0;
    for (const t of this.list) {
      out[o] = t.id; out[o + 1] = t.state; out[o + 2] = t.burn; out[o + 3] = t.onFire ? 1 : 0;
      out[o + 4] = t.x; out[o + 5] = t.y; out[o + 6] = t.z; out[o + 7] = t.kind; out[o + 8] = t.h; out[o + 9] = t.seed; out[o + 10] = t.growth;
      o += TREE_STRIDE;
    }
    return out;
  }
}
