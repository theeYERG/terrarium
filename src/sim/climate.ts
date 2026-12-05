// Weather, seasons and wind (v3). Part of the simulation, so it runs in the worker.
//  - A year clock with four seasons. The season warms or cools the whole island: the air and
//    every cell move together, so nothing "wakes up" just because the season changed.
//  - A weather machine (clear, cloudy, rain, storm, snow, sandstorm) with odds set by the
//    biome and the season. Rain and snow fade in and out.
//  - Wind that pushes smoke and steam (and, on screen, rain, snow, leaves and trees).
//  - Rain puts out fires (burning trees too), tops up lakes and fills the holes you dig.
//  - Snow: the ground turns white above the snow line (a cover the renderer draws, so it
//    costs nothing to simulate) and melts back uphill when it warms up.
//  - Lakes freeze over in a cold winter and thaw in spring; small puddles dry in the sun.
//  - Lightning in storms: strikes the tallest things, sets trees alight, fuses sand into glass.

import { DESERT, TUNDRA } from './biomes.ts';
import { LAYER, SX, SY, SZ, VOLUME } from './constants.ts';
import { GAS_SPARK, GAS_STEAM, type Gas } from './gas.ts';
import { M, State, T_STATE } from './materials.ts';
import { TREE_BURNING, TREE_FALLEN, TREE_STANDING, type Trees } from './trees.ts';
import { F_BURNING, F_SOURCE, SOLID_FILL, type World } from './world.ts';

export const WX_CLEAR = 0, WX_CLOUDY = 1, WX_RAIN = 2, WX_STORM = 3, WX_SNOW = 4, WX_SANDSTORM = 5;
export const WEATHER_NAMES = ['Clear', 'Cloudy', 'Rain', 'Storm', 'Snow', 'Sandstorm'];
export const SEASON_NAMES = ['Spring', 'Summer', 'Autumn', 'Winter'];
/** ice that froze with the season: it thaws again when it warms up (the island's own ice doesn't) */
export const F_SEASON = 16;

/** season swing per biome, °C added to the air: [middle, amplitude] (summer = mid + amp, winter = mid - amp) */
const SWING: [number, number][] = [[-6, 12], [-4, 8], [-2, 3.5], [-3, 8], [0, 2]];
/** weather odds per biome: clear, cloudy, rain, storm, snow, sandstorm */
const ODDS: number[][] = [
  [40, 22, 26, 12, 0, 0], // meadow
  [62, 14, 5, 4, 0, 15], // desert
  [35, 25, 0, 0, 40, 0], // tundra
  [40, 30, 16, 14, 0, 0], // volcanic
  [45, 12, 28, 15, 0, 0], // tropical
];
/** odds multipliers by season: spring, summer, autumn, winter */
const SEASON_ODDS: number[][] = [
  [1, 1, 1.3, 0.8, 1, 0.8],
  [1.25, 0.8, 0.75, 1.6, 1, 1.4],
  [0.9, 1.3, 1.2, 0.9, 1, 1],
  [0.9, 1.2, 1, 0.5, 1.5, 0.6],
];
const DURATION: [number, number][] = [[50, 110], [30, 60], [35, 70], [30, 55], [45, 90], [25, 45]];
const CLOUD = [0.08, 0.62, 0.82, 1, 0.75, 0.45];
const WIND = [1.2, 2.2, 2.6, 6.5, 1.6, 8];
/** the island's footprint */
const CX = SX / 2, CZ = SZ / 2, R = 54;

export interface ClimateSave {
  yearT: number; yearLength: number; applied: number; seasonLock: number; forced: number;
  weather: number; wxTime: number; wxDur: number; windA: number; blizzard: boolean;
  snowAmt: number; snowFloor: number;
}

export class Climate {
  /** off in the headless tests unless a test turns it on */
  enabled = false;
  yearT = 0.2; // 0 spring, 0.25 summer, 0.5 autumn, 0.75 winter
  yearLength = 720; // seconds of simulated time per year
  seasonLock = -1; // -1: the seasons turn; 0-3: hold that season
  forced = -1; // -1: the weather changes by itself; otherwise that weather, until changed
  weather = WX_CLEAR;
  wxTime = 0;
  wxDur = 40;
  intensity = 0; // how hard it rains / snows / blows (0..1)
  cloud = CLOUD[0];
  windA = 0.6;
  windStr = WIND[0];
  windX = 0;
  windZ = 0;
  blizzard = false;
  /** season offset (°C) currently added to the air and to every cell */
  applied = 0;
  /** snow lying on the ground: how much (0..1) and the lowest height it reaches */
  snowAmt = 0;
  snowFloor = SY + 8;
  /** the lowest height where it's freezing right now */
  snowLine = SY + 8;
  strikes = 0;
  /** called after every lightning strike (the animals take fright) */
  onStrike: ((x: number, z: number) => void) | null = null;
  /** rain that went into lakes and holes, put-out fires (for the tests) */
  rained = 0;
  doused = 0;
  private lightningT = 3;
  private scanCol = 0;
  private w: World;
  private gas: Gas;
  private trees: Trees;

  constructor(w: World, gas: Gas, trees: Trees) {
    this.w = w;
    this.gas = gas;
    this.trees = trees;
  }

  season(): number {
    return Math.floor((((this.yearT % 1) + 1) % 1) * 4) % 4;
  }

  /** the season offset for the current point in the year */
  private target(): number {
    const [mid, amp] = SWING[this.w.biome] ?? SWING[0];
    return mid + amp * Math.cos((this.yearT - 0.375) * Math.PI * 2);
  }

  /** a freshly made island sits at the biome's base temperatures: bring it to the season */
  islandReady(): void {
    this.applied = 0;
    this.weather = this.forced >= 0 ? this.forced : WX_CLEAR;
    this.wxTime = 0;
    this.wxDur = this.forced >= 0 ? Infinity : 40; // a calm first look at every new island
    this.intensity = 0;
    this.cloud = CLOUD[this.weather];
    this.blizzard = false;
    this.shift(this.target());
    this.findSnowLine();
    // the tundra is snowbound all year; elsewhere a winter island starts white above the snow line
    const s = this.season();
    this.snowAmt = this.w.biome === TUNDRA ? 1 : s === 3 && this.snowLine < SY ? 0.8 : 0;
    this.snowFloor = this.snowAmt > 0 ? this.snowLine : SY + 8;
  }

  /** warm or cool the whole island by d °C: the air and every cell together */
  private shift(d: number): void {
    if (d === 0) return;
    const w = this.w;
    const { temp, mat, flags } = w;
    for (let y = 0; y < SY; y++) w.ambient[y] += d;
    for (let i = 0; i < VOLUME; i++) {
      const t = temp[i] + d;
      if (d > 0 && t > -1) {
        // the island's own snowfields and glaciers never warm past freezing
        const m = mat[i];
        if ((m === M.SNOW || m === M.ICE) && !(flags[i] & F_SEASON)) { temp[i] = Math.min(temp[i], -1); continue; }
      }
      temp[i] = t;
    }
    this.applied += d;
  }

  private findSnowLine(): void {
    const a = this.w.ambient;
    let y = 0;
    while (y < SY && a[y] > 0.5) y++;
    if (y > 0 && y < SY) {
      // between two rows: interpolate for a smooth line
      const t0 = a[y - 1], t1 = a[y];
      this.snowLine = y - 1 + (t0 - 0.5) / Math.max(1e-3, t0 - t1);
    } else this.snowLine = y >= SY ? SY + 8 : 0;
  }

  set(o: { weather?: number; season?: number; yearLength?: number }): void {
    if (o.yearLength !== undefined) this.yearLength = Math.max(60, o.yearLength);
    if (o.season !== undefined) {
      this.seasonLock = o.season;
      if (o.season >= 0) this.yearT = o.season * 0.25 + 0.125;
    }
    if (o.weather !== undefined) {
      this.forced = o.weather;
      if (o.weather >= 0) this.begin(o.weather);
      else this.wxDur = this.wxTime + 20; // back to automatic: this weather winds down soon
    }
  }

  /** is rain falling right now? (seeds take it as water) */
  raining(): boolean {
    return this.intensity > 0.2 && (this.weather === WX_RAIN || this.weather === WX_STORM);
  }

  save(): ClimateSave {
    return {
      yearT: this.yearT, yearLength: this.yearLength, applied: this.applied, seasonLock: this.seasonLock, forced: this.forced,
      weather: this.weather, wxTime: this.wxTime, wxDur: Number.isFinite(this.wxDur) ? this.wxDur : 1e9, windA: this.windA,
      blizzard: this.blizzard, snowAmt: this.snowAmt, snowFloor: this.snowFloor,
    };
  }

  /**
   * After a save or an undo snapshot was loaded. The cells already carry that moment's season
   * offset, so the air gets it too. A loaded save also brings back its time of year and weather;
   * an undo keeps the clock running (undoing a sand pile shouldn't rewind the weather).
   */
  restore(s: Partial<ClimateSave> | undefined, keepClock: boolean): void {
    const w = this.w;
    this.applied = s?.applied ?? 0;
    for (let y = 0; y < SY; y++) w.ambient[y] += this.applied;
    this.findSnowLine();
    if (!s || keepClock) return;
    this.yearT = s.yearT ?? this.yearT;
    this.yearLength = s.yearLength ?? this.yearLength;
    this.seasonLock = s.seasonLock ?? -1;
    this.forced = s.forced ?? -1;
    this.weather = s.weather ?? WX_CLEAR;
    this.wxTime = s.wxTime ?? 0;
    this.wxDur = (s.wxDur ?? 40) >= 1e9 ? Infinity : s.wxDur ?? 40;
    this.windA = s.windA ?? 0.6;
    this.blizzard = s.blizzard ?? false;
    this.snowAmt = s.snowAmt ?? 0;
    this.snowFloor = s.snowFloor ?? SY + 8;
  }

  /** yearT, weather, intensity, cloud, windX, windZ, air °C at the lake, blizzard, seasonLock,
   *  forced, snowAmt, snowFloor, snowLine, yearLength */
  pack(): number[] {
    return [this.yearT, this.weather, this.intensity, this.cloud, this.windX, this.windZ, this.w.ambient[38],
      this.blizzard ? 1 : 0, this.seasonLock, this.forced, this.snowAmt, this.snowFloor, this.snowLine, this.yearLength];
  }

  private begin(wx: number): void {
    this.weather = wx;
    this.wxTime = 0;
    const [a, b] = DURATION[wx];
    this.wxDur = this.forced >= 0 ? Infinity : a + this.w.rng.next() * (b - a);
    if (wx !== WX_SNOW) this.blizzard = false;
    if (wx === WX_STORM) this.lightningT = 4 + this.w.rng.next() * 3;
  }

  private pick(): void {
    const w = this.w, r = w.rng;
    const odds = (ODDS[w.biome] ?? ODDS[0]).map((o, k) => o * SEASON_ODDS[this.season()][k]);
    if (this.weather === WX_STORM) odds[WX_STORM] *= 0.3; // storms rarely come back to back
    if (this.weather === WX_CLEAR) odds[WX_CLEAR] *= 0.6; // nor do long dry spells
    let sum = 0;
    for (const o of odds) sum += o;
    let pick = r.next() * sum, wx = 0;
    for (; wx < odds.length - 1; wx++) { pick -= odds[wx]; if (pick <= 0) break; }
    // rain falls as snow when it's freezing at the lake, and snow as rain when it's warm
    const cold = w.ambient[38] < 0.5;
    let blizzard = false;
    if (cold && (wx === WX_RAIN || wx === WX_STORM)) { blizzard = wx === WX_STORM; wx = WX_SNOW; }
    else if (!cold && wx === WX_SNOW) wx = WX_RAIN;
    this.begin(wx);
    this.blizzard = wx === WX_SNOW && (blizzard || r.next() < 0.2);
  }

  step(dt: number): void {
    if (!this.enabled) return;
    const w = this.w, r = w.rng;
    // the year turns
    if (this.seasonLock < 0) this.yearT = (this.yearT + dt / this.yearLength) % 1;
    if (w.tick % 30 === 0) {
      const d = this.target() - this.applied;
      if (Math.abs(d) >= 0.25) this.shift(Math.round(d * 4) / 4);
      this.findSnowLine();
    }
    // the weather machine
    this.wxTime += dt;
    if (this.forced >= 0 && this.weather !== this.forced) this.begin(this.forced);
    const wet = this.weather === WX_RAIN || this.weather === WX_STORM || this.weather === WX_SNOW || this.weather === WX_SANDSTORM;
    const want = wet && this.wxTime < this.wxDur - 7 ? 1 : 0;
    this.intensity += (want - this.intensity) * Math.min(1, dt / 4);
    if (this.wxTime >= this.wxDur && this.intensity < 0.05) this.pick();
    this.cloud += (CLOUD[this.weather] - this.cloud) * Math.min(1, dt / 7);
    const windWant = WIND[this.weather] * (this.blizzard ? 3.2 : 1);
    this.windStr += (windWant - this.windStr) * Math.min(1, dt / 5);
    this.windA += (r.next() - 0.5) * dt * 0.25;
    this.windX = Math.cos(this.windA) * this.windStr;
    this.windZ = Math.sin(this.windA) * this.windStr;
    this.gas.windX = this.windX;
    this.gas.windZ = this.windZ;

    const precip = this.weather === WX_RAIN || this.weather === WX_STORM || this.weather === WX_SNOW;
    if (precip && this.intensity > 0.02) this.precipitation(dt);
    // snow on the ground melts back uphill as the snow line rises
    if (this.snowAmt > 0 && this.snowLine > this.snowFloor) {
      this.snowFloor = Math.min(this.snowLine, this.snowFloor + dt * 0.35);
      if (this.snowFloor >= SY) { this.snowAmt = 0; this.snowFloor = SY + 8; }
    }
    if (this.weather === WX_STORM && this.intensity > 0.5) {
      this.lightningT -= dt;
      if (this.lightningT <= 0) {
        this.strike();
        this.lightningT = 2.5 + r.next() * 7;
      }
    }
    if (w.tick % 4 === 0) this.seasonScan();
  }

  /** the top non-air cell of a column (or -1) */
  private top(x: number, z: number): number {
    const { mat } = this.w;
    for (let y = SY - 1; y >= 0; y--) {
      const i = x + z * SX + y * LAYER;
      const m = mat[i];
      if (m !== M.AIR && T_STATE[m] !== State.GAS) return i;
    }
    return -1;
  }

  /** is the air cell at (x, y, z) inside a hollow (walls within a few cells on all four sides)? */
  private enclosed(x: number, y: number, z: number): boolean {
    const { mat, fill } = this.w;
    for (let d = 0; d < 4; d++) {
      const dx = d === 0 ? 1 : d === 1 ? -1 : 0, dz = d === 2 ? 1 : d === 3 ? -1 : 0;
      let wall = false;
      for (let s = 1; s <= 6 && !wall; s++) {
        const xx = x + dx * s, zz = z + dz * s;
        if (xx < 0 || zz < 0 || xx >= SX || zz >= SZ) return false;
        const i = xx + zz * SX + y * LAYER;
        const m = mat[i], st = T_STATE[m];
        if ((st === State.SOLID || st === State.POWDER) && fill[i] >= SOLID_FILL) wall = true;
        else if (st !== State.LIQUID && m !== M.AIR) return false;
        // a gap in the floor along the way that drops off a ledge would let the water run out
        else if (y > 0 && mat[i - LAYER] === M.AIR && (y < 2 || mat[i - 2 * LAYER] === M.AIR)) return false;
      }
      if (!wall) return false;
    }
    return true;
  }

  /** rain and snow reaching the ground: sample random columns across the island */
  private precipitation(dt: number): void {
    const w = this.w, r = w.rng;
    const storm = this.weather === WX_STORM;
    const n = Math.round(this.intensity * (storm ? 60 : 40));
    for (let k = 0; k < n; k++) {
      const a = r.next() * Math.PI * 2, d = Math.sqrt(r.next()) * R;
      const x = Math.floor(CX + Math.cos(a) * d), z = Math.floor(CZ + Math.sin(a) * d);
      const i = this.top(x, z);
      if (i < 0) continue;
      const y = i >> 14;
      const m = w.mat[i];
      // the top of the column is freezing: this falls as snow
      const snow = w.ambient[Math.min(SY - 1, y + 1)] <= 0.5;
      if (w.flags[i] & F_BURNING) {
        w.flags[i] &= ~F_BURNING;
        w.temp[i] = Math.min(w.temp[i], 60);
        w.markHot(i);
        this.gas.spawn(GAS_STEAM, x + 0.5, y + 1, z + 0.5, 0, 1.5);
        this.gas.douse(x + 0.5, y + 1, z + 0.5, 2);
        this.doused++;
        continue;
      }
      if (snow) continue;
      if (m === M.LAVA) {
        // rain on lava hisses into steam
        if (r.next() < 0.5) this.gas.spawn(GAS_STEAM, x + 0.5, y + 1, z + 0.5, 0, 2);
      } else if (m === M.WATER) {
        if (w.flags[i] & F_SOURCE) continue;
        // ponds in hollows collect the rain running in from all around and fill up to the brim;
        // big lakes just top up their surface layer
        const hollow = y < SY - 2 && this.enclosed(x, y + 1, z);
        if (w.mass[i] < 0.95) {
          const add = Math.min(0.95 - w.mass[i], hollow ? 0.15 : 0.03);
          w.mass[i] += add;
          w.wakeLiquid(i);
          this.rained += add;
        } else if (hollow && w.mat[i + LAYER] === M.AIR) {
          w.set(i + LAYER, M.WATER, w.ambient[y + 1], 0, 0, 0.15);
          this.rained += 0.15;
        }
      } else if (y < SY - 2 && w.fill[i] >= SOLID_FILL && T_STATE[m] !== State.LIQUID && w.mat[i + LAYER] === M.AIR && this.enclosed(x, y + 1, z)) {
        // a hollow collects the rain running into it from all around
        const j = i + LAYER;
        w.set(j, M.WATER, w.ambient[y + 1], 0, 0, 0.15);
        this.rained += 0.15;
      }
    }
    // the trees: rain puts burning crowns out
    if (w.tick % 15 === 0) {
      for (const t of this.trees.list) {
        if (!t.onFire || t.state === TREE_FALLEN || r.next() > 0.2 * this.intensity) continue;
        t.onFire = false;
        if (t.state === TREE_BURNING && t.burn < 1) t.state = TREE_STANDING;
        // the soaked crown and the air around it cool right down, so it doesn't flare up again
        const cx = Math.floor(t.x), cz = Math.floor(t.z), cy = Math.floor(t.y + t.h * 0.6);
        for (let dy = -Math.ceil(t.h * 0.6); dy <= Math.ceil(t.h * 0.5); dy++) for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
          const xx = cx + dx, yy = cy + dy, zz = cz + dz;
          if (xx < 0 || zz < 0 || yy < 0 || xx >= SX || zz >= SZ || yy >= SY) continue;
          const j = xx + zz * SX + yy * LAYER;
          if (w.temp[j] > w.ambient[yy] + 20) { w.temp[j] = w.ambient[yy] + 20; w.markHot(j); }
          w.flags[j] &= ~F_BURNING;
        }
        this.gas.douse(t.x, t.y + t.h * 0.6, t.z, t.h * 0.8 + 2);
        for (let k = 0; k < 4; k++) this.gas.spawn(GAS_STEAM, t.x + (r.next() - 0.5) * 2, t.y + t.h * 0.6, t.z + (r.next() - 0.5) * 2, 0, 2);
        this.doused++;
      }
    }
    // snow builds up wherever it's freezing
    if (this.snowLine < SY) {
      this.snowAmt = Math.min(1, this.snowAmt + dt * this.intensity / (this.weather === WX_SNOW ? 30 : 60));
      this.snowFloor = Math.min(this.snowFloor, this.snowLine);
    }
  }

  /** one chunk column at a time: calm water freezes over in the cold, seasonal ice thaws when
   *  it warms up, and shallow puddles dry up in the sun */
  private seasonScan(): void {
    const w = this.w, r = w.rng;
    const { mat, temp, mass, flags, fill } = w;
    this.scanCol = (this.scanCol + 37) % 64;
    const ox = (this.scanCol % 8) * 16, oz = Math.floor(this.scanCol / 8) * 16;
    const wet = this.intensity > 0.2 && (this.weather === WX_RAIN || this.weather === WX_STORM || this.weather === WX_SNOW);
    const evap = wet ? 0 : (w.biome === DESERT ? 0.09 : 0.035) * (this.cloud < 0.5 ? 1 : 0.4);
    for (let y = 1; y < SY - 1; y++) {
      for (let z = oz; z < oz + 16; z++) {
        let i = ox + z * SX + y * LAYER;
        for (let x = ox; x < ox + 16; x++, i++) {
          const m = mat[i];
          if (m === M.WATER) {
            if (mat[i + LAYER] !== M.AIR || (flags[i] & F_SOURCE)) continue;
            const t = temp[i];
            if (t < -0.5) {
              // calm water freezes over from the top; running water keeps flowing
              if (mass[i] > 0.5 && Math.abs(w.fluxX[i]) + Math.abs(w.fluxZ[i]) < 0.05 && r.next() < 0.35) {
                w.set(i, M.ICE, t, 0, F_SEASON, Math.max(40, Math.round(Math.min(1, mass[i]) * 255)));
              }
            } else if (evap > 0 && t > 4 && mat[i - LAYER] !== M.WATER && mass[i] < 0.7) {
              const nm = mass[i] - evap;
              if (nm < 0.03) w.set(i, M.AIR);
              else { mass[i] = nm; w.wakeLiquid(i); }
            }
          } else if (m === M.ICE && (flags[i] & F_SEASON) && temp[i] > 0.5) {
            w.set(i, M.WATER, Math.max(1, temp[i]), 0, 0, Math.max(0.05, fill[i] / 255));
          }
        }
      }
    }
  }

  /**
   * A lightning strike: the tallest of a few trees, or high ground. The Lightning power aims it at
   * (tx, tz): a tree right there takes the hit, otherwise the ground (or the lake) under the cursor.
   */
  strike(tx = -1, tz = -1): void {
    const w = this.w, r = w.rng;
    let x = -1, y = -1, z = -1;
    const list = this.trees.list;
    let tree = -1;
    if (tx >= 0) {
      let best = 2.5 * 2.5;
      for (let j = 0; j < list.length; j++) {
        const t = list[j];
        const d = (t.x - tx) ** 2 + (t.z - tz) ** 2;
        if ((t.state === TREE_STANDING || t.state === TREE_BURNING) && d < best) { best = d; tree = j; }
      }
    } else if (list.length && r.next() < 0.45) {
      let best = -1;
      for (let k = 0; k < 4; k++) {
        const j = r.int(list.length);
        const t = list[j];
        if ((t.state === TREE_STANDING || t.state === TREE_BURNING) && t.y + t.h > best) { best = t.y + t.h; tree = j; }
      }
    }
    if (tree >= 0) {
      const t = list[tree];
      x = t.x; y = t.y + t.h; z = t.z;
      if (!t.onFire) {
        t.onFire = true;
        if (t.state === TREE_STANDING) t.state = TREE_BURNING;
        w.event({ t: 'ignite', x, y: t.y + t.h * 0.6, z });
      }
    }
    if (y < 0) {
      if (tx >= 0) {
        const xi = Math.floor(tx), zi = Math.floor(tz);
        const i = xi >= 0 && zi >= 0 && xi < SX && zi < SZ ? this.top(xi, zi) : -1;
        if (i >= 0) { y = (i >> 14) + 1; x = xi + 0.5; z = zi + 0.5; }
      } else {
        // high ground draws the strike: the highest of three spots
        for (let k = 0; k < 3; k++) {
          const a = r.next() * Math.PI * 2, d = Math.sqrt(r.next()) * (R - 6);
          const xi = Math.floor(CX + Math.cos(a) * d), zi = Math.floor(CZ + Math.sin(a) * d);
          const i = this.top(xi, zi);
          if (i >= 0 && (i >> 14) + 1 > y) { y = (i >> 14) + 1; x = xi + 0.5; z = zi + 0.5; }
        }
      }
      if (y < 0) return;
      const xi = Math.floor(x), zi = Math.floor(z), yi = y - 1;
      let glass = false;
      for (let dy = -2; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const xx = xi + dx, yy = yi + dy, zz = zi + dz;
        if (xx < 0 || zz < 0 || yy < 0 || xx >= SX || zz >= SZ || yy >= SY) continue;
        const i = xx + zz * SX + yy * LAYER;
        const m = w.mat[i];
        if (m === M.SAND && dy <= 0 && Math.abs(dx) + Math.abs(dz) <= 1) {
          // a fulgurite: lightning fuses sand into glass
          w.set(i, M.GLASS, 900, 0, 0, w.fill[i]);
          glass = true;
        } else if (m === M.AIR) {
          w.temp[i] = Math.max(w.temp[i], 900);
          w.markHot(i);
        } else if (T_STATE[m] !== State.LIQUID) {
          w.temp[i] = Math.max(w.temp[i], 650);
          w.markHot(i);
          w.keepAwake(i);
        } else if (dy === 0 && dx === 0 && dz === 0) {
          // a bolt into a lake: a burst of steam
          for (let k = 0; k < 6; k++) this.gas.spawn(GAS_STEAM, x + (r.next() - 0.5) * 2, y + 0.3, z + (r.next() - 0.5) * 2, 0, 2.5, 0);
        }
      }
      if (glass) w.event({ t: 'disc', x, y, z, d: 'fulgurite' });
    }
    for (let k = 0; k < 8; k++) this.gas.spawn(GAS_SPARK, x, y + 0.5, z, (r.next() - 0.5) * 9, 3 + r.next() * 5, (r.next() - 0.5) * 9);
    w.event({ t: 'thunder', x, y, z });
    this.onStrike?.(x, z);
    this.strikes++;
  }
}
