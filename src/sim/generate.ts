// Procedural floating islands in five biomes. Smooth layered terrain (fractional fill so
// surface nets gives soft slopes), a mountain (snowy peak, striped mesa, volcano or jungle
// hill), a lake (lake, oasis, frozen lake or lagoon), a waterfall channel off the edge, a cave
// with a lava pocket and glowing crystals, and trees / rocks / plants as separate low poly models.
// The meadow island is exactly the v2 island; the other biomes reshape the same layout.

import { DESERT, MEADOW, TROPICAL, TUNDRA, VOLCANIC } from './biomes.ts';
import { idx, inBounds, LAYER, SX, SY, SZ } from './constants.ts';
import { M, State, T_STATE } from './materials.ts';
import { mulberry32, Noise } from './noise.ts';
import { F_SETTLED, F_SOURCE, F_TRICKLE, World } from './world.ts';

/** Tree kinds: 0 oak, 1 pine, 2 round, 3 palm, 4 cactus, 5 dead tree */
export const TREE_OAK = 0, TREE_PINE = 1, TREE_ROUND = 2, TREE_PALM = 3, TREE_CACTUS = 4, TREE_DEAD = 5;

export interface TreeSpec {
  id: number;
  x: number; y: number; z: number; // base (on the ground)
  h: number; // height
  kind: number;
  seed: number;
}

/**
 * Decorations: 0 rock, 1 grass tuft, 2 flower, 3 bush. The variant picks the colour:
 * rocks 0-2 grey, 3 sandstone, 4 basalt, 5-6 coral, 7 icy; tufts 0-2 green, 3-4 dry, 5 jungle;
 * flowers 0-5; bushes 0-1 green, 2 dry, 3 jungle, 4 snowy.
 */
export interface DecorSpec {
  k: number;
  x: number; y: number; z: number;
  s: number; // scale
  r: number; // rotation
  v: number; // variant / colour
  cell: number; // the ground cell it sits on
}

export interface IslandInfo {
  biome: number;
  center: [number, number, number];
  lake: [number, number, number];
  mountain: [number, number, number];
  waterfall: [number, number, number];
  cave: [number, number, number];
  trees: TreeSpec[];
  decor: DecorSpec[];
  /** smoke / steam vents (volcano crater, fumaroles, hot springs): x, y, z, type (0 smoke, 1 steam) */
  vents: number[][];
}

function smoothstep(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function generateIsland(world: World, seed: number, biome = MEADOW): IslandInfo {
  world.setBiome(biome);
  world.clear();
  world.seed = seed;
  const n = new Noise(seed);
  const rnd = mulberry32(seed ^ 0xabcdef);
  // a second stream for v3 features, so the meadow layout stays exactly the same as v2
  const rnd2 = mulberry32(seed ^ 0x5eed);
  const { mat, fill, mass, temp, flags } = world;
  const IS_MEADOW = biome === MEADOW, IS_DESERT = biome === DESERT, IS_TUNDRA = biome === TUNDRA;
  const IS_VOLCANIC = biome === VOLCANIC, IS_TROPICAL = biome === TROPICAL;

  const cx = SX / 2, cz = SZ / 2;
  const WL = 34; // lake water level (top water cell)

  // Feature placement
  const aM = rnd() * Math.PI * 2;
  const mx = cx + Math.cos(aM) * 17, mz = cz + Math.sin(aM) * 17;
  const aL = aM + Math.PI + (rnd() - 0.5) * 0.9;
  const lx = cx + Math.cos(aL) * 19, lz = cz + Math.sin(aL) * 19;
  let lakeR = 12.5 + rnd() * 2;
  if (IS_DESERT) lakeR -= 5.5; // a small oasis
  if (IS_TROPICAL) lakeR += 2; // a wide lagoon
  const chA = aL + (rnd() - 0.5) * 0.5;
  const chDx = Math.cos(chA), chDz = Math.sin(chA);
  const hasChannel = !IS_DESERT;
  const lakeDepth = IS_DESERT ? 4.5 : IS_TROPICAL ? 4.2 : 6.5;
  // volcano crater
  const RC = 6.5;
  const coneH = (d: number) => 25 * Math.pow(Math.max(0, 1 - d / 24), 1.25);

  const topF = new Float32Array(SX * SZ).fill(-1);
  const botF = new Float32Array(SX * SZ).fill(-1);
  const kind = new Uint8Array(SX * SZ); // 0 land, 1 lake, 2 beach, 3 channel
  const lakeFloor = new Int16Array(SX * SZ);
  const zone = new Float32Array(SX * SZ); // biome-specific: mesa factor, volcano distance, edge ratio

  for (let z = 0; z < SZ; z++) {
    for (let x = 0; x < SX; x++) {
      const dx = x - cx, dz = z - cz;
      const dist = Math.hypot(dx, dz);
      const ang = Math.atan2(dz, dx);
      const R = 49 + 6 * n.noise2(Math.cos(ang) * 1.3 + 10, Math.sin(ang) * 1.3 + 10) + 3 * n.fbm2(x * 0.05, z * 0.05, 2);
      const rr = dist / R;
      if (rr > 1) continue;

      let h = 36 + 4 * n.fbm2(x * 0.022, z * 0.022, 4) + 1.2 * n.fbm2(x * 0.09 + 50, z * 0.09, 2);
      const dm = Math.hypot(x - mx, z - mz);
      if (IS_DESERT) {
        // a flat-topped mesa with steep cliffs, rolling dunes everywhere else
        const g = Math.exp(-(dm * dm) / (2 * 11 * 11));
        const mesa = smoothstep(0.36, 0.5, g + 0.06 * n.noise2(x * 0.15, z * 0.15));
        zone[x + z * SX] = mesa;
        h += 16 * mesa;
        const dune = Math.abs(Math.sin((x * 0.8 + z * 0.45) * 0.16 + 2.2 * n.noise2(x * 0.03, z * 0.03)));
        h += 2.6 * (1 - dune) * (1 - mesa) - 0.9;
      } else if (IS_VOLCANIC) {
        // a cone with a crater bowl on top (the rim is a little lip above the slope)
        let v = coneH(dm);
        if (dm < RC) v = coneH(RC) + 1.3 - (1 - (dm / RC) ** 2) * 6.2;
        h += v * (0.93 + 0.12 * n.noise2(x * 0.12, z * 0.12));
        zone[x + z * SX] = dm;
      } else if (IS_TROPICAL) {
        h += 14 * Math.exp(-(dm * dm) / (2 * 12 * 12)) * (0.8 + 0.3 * n.fbm2(x * 0.08, z * 0.08, 2));
        zone[x + z * SX] = rr;
      } else {
        h += (IS_TUNDRA ? 23 : 21) * Math.exp(-(dm * dm) / (2 * 10.5 * 10.5)) * (0.72 + 0.4 * n.ridge2(x * 0.07, z * 0.07, 3));
      }
      // tropical islands slope gently down into wide beaches
      h -= IS_TROPICAL ? smoothstep(0.6, 1.0, rr) * 9 : smoothstep(0.72, 1.0, rr) * 8;

      const dl = Math.hypot(x - lx, z - lz);
      const lr = lakeR + 1.6 * n.noise2(x * 0.12 + 7, z * 0.12);
      const rimW = smoothstep(lr * 1.8, lr * 1.1, dl);
      h = h * (1 - rimW) + Math.max(h, WL + 1.6 + 1.5 * n.noise2(x * 0.2, z * 0.2)) * rimW;
      let k = 0;
      if (dl < lr) {
        const floor = Math.floor(WL - 1 - lakeDepth * (1 - (dl / lr) ** 2) + n.noise2(x * 0.3, z * 0.3));
        lakeFloor[x + z * SX] = floor;
        h = floor + 0.4;
        k = 1;
      } else if (dl < lr + (IS_TROPICAL ? 4 : 2.8) && h < WL + 2.6) {
        k = 2;
      }

      const px = x - lx, pz = z - lz;
      const t = px * chDx + pz * chDz;
      const perp = Math.abs(-px * chDz + pz * chDx);
      if (hasChannel && k !== 1 && t > lr * 0.5 && perp < 2.3 + t * 0.02) {
        h = Math.min(h, WL - 1 + 0.4);
        k = 3;
      }

      h = Math.min(SY - 4, h);
      let b = 30 - Math.pow(Math.max(0, 1 - rr), 0.62) * 27 + 2.5 * n.fbm2(x * 0.09, z * 0.09, 2) - 3 * Math.max(0, n.noise2(x * 0.18, z * 0.18));
      b = Math.max(1, Math.min(h - 3, b));
      topF[x + z * SX] = h;
      botF[x + z * SX] = b;
      kind[x + z * SX] = k;
    }
  }

  // how steep each column is (powders only go where they can rest)
  const steep = (c: number) => {
    const h = topF[c];
    let s = 0;
    for (const o of [1, -1, SX, -SX]) { const hn = topF[c + o]; s = Math.max(s, hn < 0 ? 4 : Math.abs(hn - h)); }
    return s;
  };

  // Fill columns with fractional surfaces: fill = 0.5 + signed vertical distance (clamped)
  for (let z = 0; z < SZ; z++) {
    for (let x = 0; x < SX; x++) {
      const c = x + z * SX;
      const h = topF[c];
      if (h < 0) continue;
      const k = kind[c];
      const b = botF[c];
      const surf = h + 0.6; // surface height in world units
      const hi = Math.floor(h);
      const dirtDepth = 3 + Math.floor(1.5 + 1.5 * n.noise2(x * 0.1, z * 0.1));
      const gravelPatch = n.noise2(x * 0.11 + 30, z * 0.11) > 0.25 && hi > 41 && hi < 49;
      const st = IS_MEADOW ? 0 : steep(c);
      for (let y = Math.floor(b) - 1; y <= hi + 1; y++) {
        if (y < 0 || y >= SY) continue;
        const cyc = y + 0.5;
        const f = Math.max(0, Math.min(1, 0.5 + Math.min(surf - cyc, cyc - b)));
        if (f < 0.06) continue;
        const d = Math.max(0, hi - y);
        let m: number = M.STONE;
        if (k === 1) m = d < 2 ? M.SAND : d < 3 ? M.GRAVEL : M.STONE;
        else if (k === 2) m = d < 3 ? (IS_VOLCANIC && d < 1 ? M.GRAVEL : M.SAND) : M.STONE;
        else if (k === 3) m = d < 1 ? M.GRAVEL : M.STONE;
        else if (IS_DESERT) {
          if (zone[c] > 0.25 && y > 39) {
            // striped mesa cliffs: bands of sandstone and terracotta clay
            m = Math.floor(y * 0.55 + n.noise2(x * 0.05, z * 0.05) * 1.3) % 3 === 1 ? M.CLAY : M.SANDSTONE;
          } else if (st > 1.1 || (h - Math.floor(b)) < 4) m = d < dirtDepth + 3 ? M.SANDSTONE : M.STONE;
          else m = d < dirtDepth ? M.SAND : d < dirtDepth + 4 ? M.SANDSTONE : M.STONE;
        } else if (IS_VOLCANIC) {
          if (zone[c] < 25) {
            if (d === 0 && st < 1.1 && n.noise2(x * 0.2 + 3, z * 0.2) > 0.2) m = M.ASH;
            else if (d < 2 && n.noise2(x * 0.25 + 9, z * 0.25) > 0.55) m = M.OBSIDIAN;
            else m = d < 4 ? M.BASALT : M.STONE;
          } else {
            m = d === 0 ? (n.noise2(x * 0.15, z * 0.15 + 4) > -0.15 ? M.GRASS : M.DIRT) : d < dirtDepth ? M.DIRT : M.STONE;
          }
        } else if (IS_TROPICAL) {
          if (zone[c] > 0.78 && h < WL + 3.4) m = d < 3 ? (st > 1.3 ? M.SANDSTONE : M.SAND) : M.STONE;
          else m = d === 0 ? M.GRASS : d < dirtDepth ? (d < 3 && n.noise2(x * 0.13 + 20, z * 0.13) > 0.35 ? M.CLAY : M.DIRT) : M.STONE;
        } else if (hi >= 50) m = M.STONE;
        else if (gravelPatch && d < 2) m = M.GRAVEL;
        else if (hi >= 47) m = d === 0 && n.noise2(x * 0.3, z * 0.3) > 0 ? M.GRASS : d < 2 ? M.DIRT : M.STONE;
        else m = d === 0 ? M.GRASS : d < dirtDepth ? M.DIRT : M.STONE;
        if (m === M.STONE && n.fbm3(x * 0.11, y * 0.11, z * 0.11, 2) > 0.45) m = M.METAL;
        const i = idx(x, y, z);
        mat[i] = m;
        fill[i] = Math.round(f * 255);
        // generated powders start at rest (they only slide once something disturbs them)
        if (!IS_MEADOW && T_STATE[m] === State.POWDER) flags[i] |= F_SETTLED;
      }
      // snow caps (fractional too): the meadow peak, and all of the tundra
      const snowy = IS_MEADOW ? hi >= 50 : IS_TUNDRA ? (k === 0 || k === 2) && st < 1.6 : false;
      if (snowy) {
        // the tundra blanket is a full cell of snow plus a soft top (and it buries the thin top
        // layer of soil), so the surface reads white instead of grass-green
        const depth = IS_TUNDRA ? (hi >= 50 ? 2.0 : 1.5 + 0.5 * Math.max(0, n.noise2(x * 0.08, z * 0.08))) : hi >= 55 ? 1.6 : 0.9;
        const sTop = surf + depth;
        for (let y = hi; y <= Math.min(SY - 1, hi + 3); y++) {
          const i = idx(x, y, z);
          const f = Math.max(0, Math.min(1, 0.5 + (sTop - (y + 0.5))));
          if (f < 0.06) continue;
          if (mat[i] === M.AIR || fill[i] < f * 255) {
            if (mat[i] === M.AIR || mat[i] === M.STONE || (IS_TUNDRA && y > hi)) {
              mat[i] = M.SNOW; fill[i] = Math.round(Math.max(f, fill[i] / 255) * 255);
              if (!IS_MEADOW) flags[i] |= F_SETTLED;
            }
          }
        }
      }
      // water (the tundra lake is iced over, its channel frozen solid)
      if (k === 1) {
        for (let y = lakeFloor[c] + 1; y <= WL; y++) {
          const i = idx(x, y, z);
          if (IS_TUNDRA && y === WL) { mat[i] = M.ICE; fill[i] = 230; continue; }
          mat[i] = M.WATER; mass[i] = 1; fill[i] = 0;
        }
      }
      if (k === 3 && hi === WL - 1) {
        const i = idx(x, WL, z);
        if (IS_TUNDRA) { mat[i] = M.ICE; fill[i] = 170; } else { mat[i] = M.WATER; mass[i] = 0.7; fill[i] = 0; }
      }
    }
  }

  // Springs: a trickle on the mountain, the main one at the head of the waterfall channel
  if (!IS_TUNDRA && !IS_DESERT) {
    const steps = 60;
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const x = Math.round(lx + (mx - lx) * f), z = Math.round(lz + (mz - lz) * f);
      const hi = Math.floor(topF[x + z * SX]);
      if (hi >= WL + 7 && hi < 48) {
        const i = idx(x, hi, z);
        mat[i] = M.SPRING; fill[i] = 255; flags[i] = F_TRICKLE;
        break;
      }
    }
    for (let t = lakeR + 1; t < lakeR + 8; t += 1) {
      const x = Math.round(lx + chDx * t), z = Math.round(lz + chDz * t);
      if (x < 1 || z < 1 || x >= SX - 1 || z >= SZ - 1) break;
      if (kind[x + z * SX] === 3) {
        for (const [ox, oz] of [[0, 0], [-Math.round(chDz), Math.round(chDx)], [Math.round(chDz), -Math.round(chDx)]]) {
          const c = x + ox + (z + oz) * SX;
          if (kind[c] === 3) { const i = idx(x + ox, WL - 1, z + oz); mat[i] = M.SPRING; fill[i] = 255; }
        }
        break;
      }
    }
  }

  // Cave: chamber under the mountain with a lava pocket, tunnel climbing out to the cliff.
  // Carving lowers fill smoothly with distance so the walls come out round.
  const ccx = mx + (cx - mx) * 0.15, ccz = mz + (cz - mz) * 0.15, ccy = 21;
  const carve = (px: number, py: number, pz: number, r: number, floorY = -1) => {
    const R = r + 1;
    for (let y = Math.floor(py - R); y <= py + R; y++) {
      if (y < floorY) continue;
      for (let z = Math.floor(pz - R); z <= pz + R; z++) {
        for (let x = Math.floor(px - R); x <= px + R; x++) {
          if (!inBounds(x, y, z)) continue;
          const d = Math.sqrt((x + 0.5 - px) ** 2 + ((y + 0.5 - py) * 1.25) ** 2 + (z + 0.5 - pz) ** 2);
          const i = idx(x, y, z);
          const m = mat[i];
          if (m === M.AIR || m === M.WATER || m === M.SPRING) continue;
          const keep = Math.max(0, Math.min(1, 0.5 + (d - r)));
          const f = Math.min(fill[i], Math.round(keep * 255));
          if (f < 16) { mat[i] = M.AIR; fill[i] = 0; } else fill[i] = f;
        }
      }
    }
  };
  carve(ccx, ccy, ccz, 7, ccy - 4);
  const caveMouth: [number, number, number] = [ccx, ccy, ccz];
  {
    let ox = -(cx - mx), oz = -(cz - mz);
    const ol = Math.hypot(ox, oz) || 1;
    ox /= ol; oz /= ol;
    let px = ccx, py = ccy - 1, pz = ccz;
    let a = Math.atan2(oz, ox);
    let outside = 0;
    for (let s = 0; s < 140 && outside < 5; s++) {
      a += (n.noise2(s * 0.08, 3.3)) * 0.12;
      px += Math.cos(a) * 0.8;
      pz += Math.sin(a) * 0.8;
      py = Math.min(29, py + 0.07);
      carve(px, py, pz, 2.6 + 0.6 * n.noise2(s * 0.2, 9), py - 2);
      const rx = Math.round(px), rz = Math.round(pz);
      const ci = rx + rz * SX;
      if (rx < 0 || rx >= SX || rz < 0 || rz >= SZ || topF[ci] < 0 || botF[ci] > py) {
        if (outside === 0) { caveMouth[0] = px; caveMouth[1] = py; caveMouth[2] = pz; }
        outside++;
      }
    }
  }
  // the pocket at the bottom of the chamber: lava, or an underground pool in the tundra
  for (let y = ccy - 7; y <= ccy - 4; y++) {
    for (let z = Math.floor(ccz - 6); z <= ccz + 6; z++) {
      for (let x = Math.floor(ccx - 6); x <= ccx + 6; x++) {
        const d = Math.hypot(x - ccx, z - ccz);
        const r = 4.6 - (ccy - 4 - y) * 0.7;
        const i = idx(x, y, z);
        if (d < r) {
          if (IS_TUNDRA) { mat[i] = M.WATER; mass[i] = y === ccy - 4 ? 0.8 : 1; fill[i] = 0; }
          else { mat[i] = M.LAVA; mass[i] = y === ccy - 4 ? 0.8 : 1; fill[i] = 0; flags[i] = F_SOURCE; }
        } else if (d < r + 1.2 && mat[i] === M.STONE && rnd() < 0.7) {
          mat[i] = IS_TUNDRA ? M.ICE : M.OBSIDIAN;
        }
      }
    }
  }
  // glowing crystal clusters on the cave walls
  {
    let placed = 0;
    for (let attempt = 0; attempt < 400 && placed < 7; attempt++) {
      const x = Math.floor(ccx + (rnd2() - 0.5) * 16), y = Math.floor(ccy - 3 + rnd2() * 8), z = Math.floor(ccz + (rnd2() - 0.5) * 16);
      if (!inBounds(x, y, z) || y < 1) continue;
      const i = idx(x, y, z);
      if (mat[i] !== M.AIR) continue;
      // needs rock to grow from (below or beside)
      let host = -1;
      for (const o of [-LAYER, 1, -1, SX, -SX]) {
        const j = i + o;
        if (mat[j] === M.STONE || mat[j] === M.METAL || mat[j] === M.BASALT || mat[j] === M.OBSIDIAN) { host = j; break; }
      }
      if (host < 0) continue;
      mat[i] = M.CRYSTAL; fill[i] = 190 + Math.floor(rnd2() * 60);
      for (const o of [LAYER, 1, -1, SX, -SX]) {
        const j = i + o;
        if (mat[j] === M.AIR && rnd2() < 0.4) { mat[j] = M.CRYSTAL; fill[j] = 90 + Math.floor(rnd2() * 70); }
      }
      placed++;
    }
  }

  // ── biome set pieces
  const vents: number[][] = [];
  if (IS_VOLCANIC) {
    // lava lake in the crater (kept molten, like the cave pocket), a little below the lowest
    // point of the rim so it can't spill out
    let rimMin = 99;
    for (let a = 0; a < 64; a++) {
      const x = Math.round(mx + Math.cos(a / 64 * Math.PI * 2) * (RC + 0.8)), z = Math.round(mz + Math.sin(a / 64 * Math.PI * 2) * (RC + 0.8));
      if (x < 0 || z < 0 || x >= SX || z >= SZ) continue;
      const h = topF[x + z * SX];
      if (h > 0) rimMin = Math.min(rimMin, h);
    }
    const lavaTop = Math.floor(rimMin - 1.4);
    for (let z = Math.floor(mz - RC - 1); z <= mz + RC + 1; z++) {
      for (let x = Math.floor(mx - RC - 1); x <= mx + RC + 1; x++) {
        if (x < 0 || z < 0 || x >= SX || z >= SZ) continue;
        const d = Math.hypot(x - mx, z - mz);
        if (d > RC + 0.5) continue;
        for (let y = lavaTop; y >= lavaTop - 7 && y > 0; y--) {
          const i = idx(x, y, z);
          if (mat[i] === M.AIR || (fill[i] < 128 && T_STATE[mat[i]] !== State.LIQUID)) {
            mat[i] = M.LAVA; mass[i] = y === lavaTop ? 0.85 : 1; fill[i] = 0; flags[i] = F_SOURCE;
          } else if (mat[i] !== M.LAVA) {
            if (mat[i] === M.ASH) mat[i] = M.BASALT;
            break;
          }
        }
      }
    }
    vents.push([mx, lavaTop + 2, mz, 0]);
    // glowing cracks: little lava-filled pits on the flanks, walled in so they can't run
    let cracks = 0;
    for (let attempt = 0; attempt < 900 && cracks < 26; attempt++) {
      const a = rnd2() * Math.PI * 2, r = RC + 3 + rnd2() * 13;
      const x = Math.round(mx + Math.cos(a) * r), z = Math.round(mz + Math.sin(a) * r);
      if (x < 2 || z < 2 || x >= SX - 2 || z >= SZ - 2) continue;
      const c = x + z * SX;
      if (kind[c] !== 0 || topF[c] < 0) continue;
      // the top full cell of the column
      let y = Math.floor(topF[c]);
      while (y > 1 && (mat[idx(x, y, z)] === M.AIR || fill[idx(x, y, z)] < 128)) y--;
      const i = idx(x, y, z);
      let walled = fill[i - LAYER] >= 200 && T_STATE[mat[i - LAYER]] === State.SOLID;
      for (const o of [1, -1, SX, -SX]) if (fill[i + o] < 200 || (T_STATE[mat[i + o]] !== State.SOLID && mat[i + o] !== M.ASH)) walled = false;
      if (!walled) continue;
      mat[i] = M.LAVA; mass[i] = 0.7; fill[i] = 0; flags[i] = F_SOURCE;
      for (const o of [1, -1, SX, -SX, -LAYER]) { if (mat[i + o] === M.ASH || mat[i + o] === M.BASALT) mat[i + o] = M.OBSIDIAN; fill[i + o] = 255; }
      cracks++;
      if (cracks % 8 === 0) vents.push([x + 0.5, y + 1.5, z + 0.5, 1]);
    }
    // the lake steams a little (a hot spring)
    for (let k = 0; k < 3; k++) {
      const a = rnd2() * Math.PI * 2, r = rnd2() * lakeR * 0.6;
      vents.push([lx + Math.cos(a) * r, WL + 1.2, lz + Math.sin(a) * r, 1]);
    }
  }
  if (IS_TUNDRA) {
    // ice spikes: tall tapering pillars of ice
    let spikes = 0;
    for (let attempt = 0; attempt < 600 && spikes < 9; attempt++) {
      const x = 6 + Math.floor(rnd2() * (SX - 12)), z = 6 + Math.floor(rnd2() * (SZ - 12));
      const c = x + z * SX;
      if (kind[c] !== 0 || topF[c] < WL + 1 || topF[c] > 47 || steep(c) > 1) continue;
      if (Math.hypot(x - mx, z - mz) < 12) continue;
      const base = Math.floor(topF[c]) + 1;
      const hgt = 4 + Math.floor(rnd2() * 6);
      for (let k = 0; k < hgt && base + k < SY - 1; k++) {
        const taper = 1 - k / hgt;
        const r = 0.5 + 1.3 * taper;
        for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
          const dd = Math.hypot(dx, dz);
          if (dd > r) continue;
          const i = idx(x + dx, base + k, z + dz);
          if (mat[i] !== M.AIR && mat[i] !== M.SNOW) continue;
          mat[i] = M.ICE;
          fill[i] = Math.round(Math.max(70, Math.min(255, 255 * (1.15 - dd / (r + 0.5)))));
        }
      }
      spikes++;
    }
  }

  // Temperatures
  for (let y = 0; y < SY; y++) {
    const amb = world.ambient[y];
    for (let i = y * LAYER; i < (y + 1) * LAYER; i++) {
      const m = mat[i];
      temp[i] = m === M.LAVA ? 1200 : m === M.SNOW ? Math.min(amb, -2) : m === M.ICE ? Math.min(amb, -3) : amb;
    }
  }

  // ── Trees (models, not voxels)
  const surfaceY = (x: number, z: number) => {
    for (let y = SY - 1; y >= 0; y--) {
      const i = idx(x, y, z);
      if (mat[i] !== M.AIR && mat[i] !== M.WATER && fill[i] >= 128) {
        // fractional height inside the cell for a snug fit
        return y + Math.min(1, fill[i] / 255);
      }
    }
    return -1;
  };
  const topMat = (x: number, z: number) => {
    for (let y = SY - 1; y >= 0; y--) { const i = idx(x, y, z); if (mat[i] !== M.AIR) return [mat[i], i]; }
    return [0, -1];
  };
  const trees: TreeSpec[] = [];
  if (IS_MEADOW) {
    for (let attempt = 0; attempt < 500 && trees.length < 26; attempt++) {
      const x = 4 + Math.floor(rnd() * (SX - 8)), z = 4 + Math.floor(rnd() * (SZ - 8));
      const c = x + z * SX;
      const h = topF[c];
      if (h < WL + 1 || h > 49 || kind[c] !== 0) continue;
      const [tm] = topMat(x, z);
      if (tm !== M.GRASS && tm !== M.DIRT) continue;
      if (Math.hypot(x - cx, z - cz) > 41) continue;
      if (Math.hypot(x - lx, z - lz) < lakeR + 4) continue;
      if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < 6.5)) continue;
      let ok = true;
      for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (Math.abs(topF[x + ox + (z + oz) * SX] - h) > 1.2) ok = false;
      if (!ok) continue;
      const pine = h > 43 || rnd() < 0.3;
      const kindT = pine ? TREE_PINE : rnd() < 0.25 ? TREE_ROUND : TREE_OAK;
      trees.push({
        id: trees.length + 1, x: x + 0.5, y: surfaceY(x, z) - 0.15, z: z + 0.5,
        h: pine ? 8 + rnd() * 3 : 5.5 + rnd() * 2.5, kind: kindT, seed: Math.floor(rnd() * 1e6),
      });
    }
  } else {
    /** try to place up to `max` trees where `where` allows, with a minimum spacing */
    const place = (max: number, spacing: number, where: (x: number, z: number, h: number, tm: number) => boolean,
      make: (h: number) => { kind: number; h: number }) => {
      let placed = 0;
      for (let attempt = 0; attempt < 700 && placed < max; attempt++) {
        const x = 4 + Math.floor(rnd() * (SX - 8)), z = 4 + Math.floor(rnd() * (SZ - 8));
        const c = x + z * SX;
        const h = topF[c];
        if (h < WL + 0.6 || h > 52 || kind[c] === 1 || kind[c] === 3) continue;
        const [tm] = topMat(x, z);
        if (!where(x, z, h, tm)) continue;
        if (trees.some((t) => Math.hypot(t.x - x, t.z - z) < spacing)) continue;
        let ok = true;
        for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (Math.abs(topF[x + ox + (z + oz) * SX] - h) > 1.3) ok = false;
        if (!ok) continue;
        const t = make(h);
        trees.push({ id: trees.length + 1, x: x + 0.5, y: surfaceY(x, z) - 0.15, z: z + 0.5, h: t.h, kind: t.kind, seed: Math.floor(rnd() * 1e6) });
        placed++;
      }
    };
    const dLake = (x: number, z: number) => Math.hypot(x - lx, z - lz);
    if (IS_DESERT) {
      place(7, 4, (x, z, _h, tm) => tm === M.SAND && dLake(x, z) > lakeR + 0.5 && dLake(x, z) < lakeR + 6,
        () => ({ kind: TREE_PALM, h: 6 + rnd() * 2.5 }));
      place(13, 7, (x, z, _h, tm) => tm === M.SAND && dLake(x, z) > lakeR + 6 && zone[x + z * SX] < 0.15,
        () => ({ kind: TREE_CACTUS, h: 2.6 + rnd() * 2.2 }));
    } else if (IS_TUNDRA) {
      place(24, 5.5, (x, z, h, tm) => tm === M.SNOW && h < 49 && dLake(x, z) > lakeR + 2,
        () => ({ kind: TREE_PINE, h: 6.5 + rnd() * 4 }));
    } else if (IS_VOLCANIC) {
      place(11, 6, (x, z, _h, tm) => (tm === M.BASALT || tm === M.ASH) && Math.hypot(x - mx, z - mz) > RC + 3,
        () => ({ kind: TREE_DEAD, h: 4 + rnd() * 2.5 }));
      place(7, 6, (_x, _z, _h, tm) => tm === M.GRASS,
        () => ({ kind: TREE_PINE, h: 6.5 + rnd() * 2.5 }));
    } else if (IS_TROPICAL) {
      place(15, 4.5, (x, z, _h, tm) => (tm === M.SAND || tm === M.GRASS) && (zone[x + z * SX] > 0.7 || dLake(x, z) < lakeR + 6),
        () => ({ kind: TREE_PALM, h: 6 + rnd() * 3 }));
      place(18, 5.5, (_x, _z, _h, tm) => tm === M.GRASS,
        (h) => ({ kind: h > 44 || rnd() < 0.6 ? TREE_ROUND : TREE_OAK, h: 6 + rnd() * 3 }));
    }
  }

  // ── Decorations: rocks, grass tufts, flowers, bushes
  const decor: DecorSpec[] = [];
  const nearTree = (x: number, z: number, r: number) => trees.some((t) => Math.hypot(t.x - x, t.z - z) < r);
  const maxDecor = IS_MEADOW ? 520 : IS_TROPICAL ? 650 : IS_TUNDRA ? 220 : 330;
  for (let attempt = 0; attempt < 6000 && decor.length < maxDecor; attempt++) {
    const x = 2 + Math.floor(rnd() * (SX - 4)), z = 2 + Math.floor(rnd() * (SZ - 4));
    const c = x + z * SX;
    if (topF[c] < 0 || kind[c] === 1 || kind[c] === 3) continue;
    const [tm, ti] = topMat(x, z);
    if (ti < 0) continue;
    const y = surfaceY(x, z);
    if (y < 0) continue;
    const fx = x + 0.2 + rnd() * 0.6, fz = z + 0.2 + rnd() * 0.6;
    const roll = rnd();
    const rot = () => rnd() * 6.28;
    if (IS_MEADOW) {
      if ((tm === M.STONE || tm === M.GRAVEL || tm === M.SNOW || (tm === M.GRASS && roll < 0.04)) && rnd() < 0.18) {
        decor.push({ k: 0, x: fx, y: y - 0.2, z: fz, s: 0.5 + rnd() * 0.9, r: rnd() * 6.28, v: Math.floor(rnd() * 3), cell: ti });
      } else if (tm === M.GRASS && !nearTree(fx, fz, 1.2)) {
        if (roll < 0.62) decor.push({ k: 1, x: fx, y: y - 0.1, z: fz, s: 0.6 + rnd() * 0.6, r: rnd() * 6.28, v: Math.floor(rnd() * 3), cell: ti });
        else if (roll < 0.86) decor.push({ k: 2, x: fx, y: y - 0.05, z: fz, s: 0.5 + rnd() * 0.4, r: rnd() * 6.28, v: Math.floor(rnd() * 4), cell: ti });
        else if (rnd() < 0.5) decor.push({ k: 3, x: fx, y: y - 0.25, z: fz, s: 0.7 + rnd() * 0.6, r: rnd() * 6.28, v: Math.floor(rnd() * 2), cell: ti });
      } else if (tm === M.SAND && rnd() < 0.06) {
        decor.push({ k: 0, x: fx, y: y - 0.25, z: fz, s: 0.35 + rnd() * 0.4, r: rnd() * 6.28, v: 2, cell: ti });
      }
    } else if (IS_DESERT) {
      if ((tm === M.SANDSTONE || tm === M.CLAY) && rnd() < 0.25) {
        decor.push({ k: 0, x: fx, y: y - 0.2, z: fz, s: 0.5 + rnd() * 0.9, r: rot(), v: 3, cell: ti });
      } else if (tm === M.SAND) {
        if (roll < 0.05) decor.push({ k: 0, x: fx, y: y - 0.25, z: fz, s: 0.35 + rnd() * 0.5, r: rot(), v: 3, cell: ti });
        else if (roll < 0.16) decor.push({ k: 1, x: fx, y: y - 0.1, z: fz, s: 0.5 + rnd() * 0.5, r: rot(), v: 3 + Math.floor(rnd() * 2), cell: ti });
        else if (roll < 0.19) decor.push({ k: 3, x: fx, y: y - 0.25, z: fz, s: 0.5 + rnd() * 0.4, r: rot(), v: 2, cell: ti });
      }
    } else if (IS_TUNDRA) {
      if ((tm === M.SNOW || tm === M.STONE || tm === M.ICE) && roll < 0.07) {
        decor.push({ k: 0, x: fx, y: y - 0.25, z: fz, s: 0.5 + rnd() * 0.8, r: rot(), v: rnd() < 0.5 ? 7 : 0, cell: ti });
      } else if (tm === M.SNOW && roll < 0.11 && !nearTree(fx, fz, 1.5)) {
        decor.push({ k: 3, x: fx, y: y - 0.3, z: fz, s: 0.6 + rnd() * 0.5, r: rot(), v: 4, cell: ti });
      }
    } else if (IS_VOLCANIC) {
      if ((tm === M.BASALT || tm === M.OBSIDIAN || tm === M.ASH) && roll < 0.1) {
        decor.push({ k: 0, x: fx, y: y - 0.2, z: fz, s: 0.4 + rnd() * 0.9, r: rot(), v: 4, cell: ti });
      } else if (tm === M.ASH && roll < 0.14) {
        decor.push({ k: 1, x: fx, y: y - 0.1, z: fz, s: 0.4 + rnd() * 0.4, r: rot(), v: 4, cell: ti });
      } else if (tm === M.GRASS && !nearTree(fx, fz, 1.2)) {
        if (roll < 0.5) decor.push({ k: 1, x: fx, y: y - 0.1, z: fz, s: 0.6 + rnd() * 0.5, r: rot(), v: Math.floor(rnd() * 3), cell: ti });
        else if (roll < 0.62) decor.push({ k: 2, x: fx, y: y - 0.05, z: fz, s: 0.5 + rnd() * 0.4, r: rot(), v: 4 + Math.floor(rnd() * 2), cell: ti });
      }
    } else if (IS_TROPICAL) {
      if (tm === M.SAND) {
        if (roll < 0.07) decor.push({ k: 0, x: fx, y: y - 0.25, z: fz, s: 0.35 + rnd() * 0.5, r: rot(), v: 5 + Math.floor(rnd() * 2), cell: ti });
      } else if (tm === M.GRASS && !nearTree(fx, fz, 1.2)) {
        if (roll < 0.5) decor.push({ k: 1, x: fx, y: y - 0.1, z: fz, s: 0.7 + rnd() * 0.7, r: rot(), v: 5, cell: ti });
        else if (roll < 0.75) decor.push({ k: 2, x: fx, y: y - 0.05, z: fz, s: 0.5 + rnd() * 0.5, r: rot(), v: Math.floor(rnd() * 6), cell: ti });
        else if (roll < 0.92) decor.push({ k: 3, x: fx, y: y - 0.25, z: fz, s: 0.8 + rnd() * 0.7, r: rot(), v: 3, cell: ti });
      } else if ((tm === M.STONE || tm === M.SANDSTONE) && roll < 0.15) {
        decor.push({ k: 0, x: fx, y: y - 0.2, z: fz, s: 0.5 + rnd() * 0.8, r: rot(), v: Math.floor(rnd() * 3), cell: ti });
      }
    }
  }

  let fx = lx, fz = lz;
  for (let t = 0; t < 80; t++) {
    const x = Math.round(lx + chDx * t), z = Math.round(lz + chDz * t);
    if (x < 0 || z < 0 || x >= SX || z >= SZ || topF[x + z * SX] < 0) break;
    fx = x; fz = z;
  }
  world.changeT.fill(-10);
  world.markAllDirty();
  return {
    biome,
    waterfall: [fx, WL, fz],
    cave: caveMouth,
    center: [cx, WL, cz],
    lake: [lx, WL, lz],
    mountain: [mx, IS_VOLCANIC ? 54 : 50, mz],
    trees,
    decor,
    vents,
  };
}
