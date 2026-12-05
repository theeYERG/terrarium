// Low poly trees and decorations (rocks, grass tufts, flowers, bushes).
// Trees sway and lean in the wind, char and shrink while burning, and follow their physics body
// when they fall. The meadow's broadleaf trees turn with the seasons (blossom, summer green,
// autumn colours, bare winter crowns) and snow settles on everything's top.
// Decorations quietly shrink away when the ground under them changes.

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { DecorSpec } from '../sim/generate.ts';
import { M, State, T_STATE } from '../sim/materials.ts';
import { mulberry32 } from '../sim/noise.ts';
import { TREE_STRIDE } from '../sim/protocol.ts';
import type { TerrainManager } from './terrain.ts';
import { seasonal, type LeafUniforms } from './weather.ts';

const AUTUMN_COLS = [0xe8762c, 0xd2452c, 0xeab634, 0xdc8f2e, 0xc25a2a];
const BLOSSOM_COLS = [0xf7bcd4, 0xfde8f0, 0xf1a2c2];
const BARE = new THREE.Color(0x7d6b58);
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const TREE_FALLEN = 3, TREE_GONE = 4, TREE_BURNT = 2;

function ni(g: THREE.BufferGeometry) {
  return g.index ? g.toNonIndexed() : g;
}

function jitter(g: THREE.BufferGeometry, amt: number, rnd: () => number) {
  // move shared positions consistently so the low poly surface doesn't crack
  const p = g.attributes.position;
  const seen = new Map<string, [number, number, number]>();
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let d = seen.get(key);
    if (!d) { d = [(rnd() - 0.5) * amt, (rnd() - 0.5) * amt, (rnd() - 0.5) * amt]; seen.set(key, d); }
    p.setXYZ(i, p.getX(i) + d[0], p.getY(i) + d[1], p.getZ(i) + d[2]);
  }
}

function paint(g: THREE.BufferGeometry, base: THREE.Color, vary: number, rnd: () => number) {
  // one colour per triangle, slightly varied: the low poly look
  const ng = ni(g);
  const n = ng.attributes.position.count;
  const cols = new Float32Array(n * 3);
  const c = new THREE.Color();
  for (let t = 0; t < n; t += 3) {
    c.copy(base).multiplyScalar(1 - vary / 2 + rnd() * vary);
    for (let k = 0; k < 3; k++) { cols[(t + k) * 3] = c.r; cols[(t + k) * 3 + 1] = c.g; cols[(t + k) * 3 + 2] = c.b; }
  }
  ng.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  ng.computeVertexNormals();
  return ng;
}

function stripToPosColor(g: THREE.BufferGeometry) {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'color' && k !== 'normal') g.deleteAttribute(k);
  return g;
}

// tree kinds from the island generator (src/sim/generate.ts): 0 oak, 1 pine, 2 round, 3 palm, 4 cactus, 5 dead
const PALM = 3, CACTUS = 4, DEAD = 5;

/** a tapered cylinder from a to b (radius r0 at a, r1 at b) */
function limb(a: THREE.Vector3, b: THREE.Vector3, r0: number, r1: number, sides = 6) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  const g = new THREE.CylinderGeometry(r1, r0, len, sides, 1);
  g.translate(0, len / 2, 0);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
  g.translate(a.x, a.y, a.z);
  return stripToPosColor(ni(g));
}

/** a rounded cap (half a low poly sphere) */
function dome(at: THREE.Vector3, r: number) {
  const g = new THREE.SphereGeometry(r, 8, 3, 0, Math.PI * 2, 0, Math.PI / 2);
  g.translate(at.x, at.y, at.z);
  return stripToPosColor(ni(g));
}

/** one palm frond: a leaf that arches out from the top and droops at the tip */
function frond(len: number, width: number, droop: number, angle: number, at: THREE.Vector3) {
  const st = [[0, 0.03], [0.22, width * 0.75], [0.5, width], [0.78, width * 0.6], [1, 0.02]];
  const pt = (t: number, side: number, hw: number) => [t * len, len * 0.28 * t - droop * t * t + (side === 0 ? 0.05 : -0.04), side * hw];
  const pos: number[] = [];
  for (let i = 0; i < st.length - 1; i++) {
    const [t0, w0] = st[i], [t1, w1] = st[i + 1];
    const c0 = pt(t0, 0, 0), c1 = pt(t1, 0, 0);
    const l0 = pt(t0, 1, w0), l1 = pt(t1, 1, w1), r0 = pt(t0, -1, w0), r1 = pt(t1, -1, w1);
    pos.push(...c0, ...l0, ...l1, ...c0, ...l1, ...c1, ...c0, ...c1, ...r1, ...c0, ...r1, ...r0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.rotateY(angle);
  g.translate(at.x, at.y, at.z);
  return g;
}

/** palm: a curved, ringed trunk leaning to one side, drooping fronds and a few coconuts */
function palmTree(h: number, rnd: () => number) {
  const segs = 7;
  const lean = 0.8 + rnd() * 1.5;
  const pts: THREE.Vector3[] = [];
  for (let k = 0; k <= segs; k++) {
    const f = k / segs;
    pts.push(new THREE.Vector3(lean * f * f, -0.3 + f * (h * 0.86 + 0.3), 0));
  }
  const bark = new THREE.Color(0x9c7a52);
  const trunkParts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < segs; k++) {
    const r0 = 0.3 - 0.11 * (k / segs), r1 = 0.3 - 0.11 * ((k + 1) / segs);
    // each ring flares a little at its base
    trunkParts.push(paint(limb(pts[k], pts[k + 1], r0 * 1.1, r1 * 0.9, 6), bark.clone().multiplyScalar(k % 2 ? 0.86 : 1), 0.1, rnd));
  }
  const top = pts[segs];
  const leaf = new THREE.Color(0x5cae4a);
  const crownParts: THREE.BufferGeometry[] = [];
  const fronds = 7 + Math.floor(rnd() * 3);
  for (let k = 0; k < fronds; k++) {
    const a = (k / fronds) * Math.PI * 2 + rnd() * 0.45;
    const len = h * (0.4 + rnd() * 0.12);
    crownParts.push(paint(frond(len, 0.3 + rnd() * 0.1, len * (0.45 + rnd() * 0.25), a, top), leaf, 0.2, rnd));
  }
  const nuts = 2 + Math.floor(rnd() * 3);
  for (let k = 0; k < nuts; k++) {
    const a = rnd() * Math.PI * 2;
    const g = new THREE.IcosahedronGeometry(0.19, 0);
    g.translate(top.x + Math.cos(a) * 0.26, top.y - 0.22, top.z + Math.sin(a) * 0.26);
    crownParts.push(paint(stripToPosColor(ni(g)), new THREE.Color(0x6b4a2a), 0.15, rnd));
  }
  return { crownG: mergeGeometries(crownParts, false)!, trunkG: mergeGeometries(trunkParts, false)! };
}

/** cactus: a ribbed column with a rounded top and one to three arms (sometimes a pink flower) */
function cactusTree(h: number, rnd: () => number) {
  const green = new THREE.Color(0x5f9e4c);
  const r = 0.34 + h * 0.035;
  const parts: THREE.BufferGeometry[] = [];
  const add = (g: THREE.BufferGeometry, c = green) => parts.push(paint(g, c, 0.12, rnd));
  const bodyTop = new THREE.Vector3(0, h - r * 0.6, 0);
  add(limb(new THREE.Vector3(0, 0.1, 0), bodyTop, r, r * 0.97, 8));
  add(dome(bodyTop, r * 0.97));
  const arms = 1 + Math.floor(rnd() * 2.4);
  let a = rnd() * Math.PI * 2;
  for (let k = 0; k < arms; k++) {
    a += Math.PI * (0.7 + rnd() * 0.6);
    const y0 = h * (0.3 + rnd() * 0.25);
    const out = r + 0.35 + rnd() * 0.25;
    const ar = r * 0.6;
    const dx = Math.cos(a), dz = Math.sin(a);
    const elbow = new THREE.Vector3(dx * out, y0 + 0.15, dz * out);
    add(limb(new THREE.Vector3(dx * r * 0.4, y0, dz * r * 0.4), elbow, ar, ar, 7));
    const tip = new THREE.Vector3(elbow.x, y0 + 0.6 + rnd() * h * 0.3, elbow.z);
    add(limb(elbow, tip, ar, ar * 0.97, 7));
    add(dome(tip, ar * 0.97));
  }
  if (rnd() < 0.5) {
    const f = new THREE.IcosahedronGeometry(0.14, 0);
    f.translate(0, bodyTop.y + r * 0.9, 0);
    add(stripToPosColor(ni(f)), new THREE.Color(0xff7aa8));
  }
  // the trunk is just a short stub: all a cactus leaves behind when it burns
  const trunkG = paint(limb(new THREE.Vector3(0, -0.3, 0), new THREE.Vector3(0, 0.3, 0), r * 0.92, r * 0.92, 8), green.clone().multiplyScalar(0.8), 0.1, rnd);
  return { crownG: mergeGeometries(parts, false)!, trunkG };
}

/** dead tree: a grey, bare trunk with crooked branches and twigs */
function deadTree(h: number, rnd: () => number) {
  const bark = new THREE.Color(0x6b5a4a);
  const trunkH = h * 0.62;
  const base = new THREE.Vector3(0, -0.3, 0), top = new THREE.Vector3((rnd() - 0.5) * 0.4, trunkH, (rnd() - 0.5) * 0.4);
  const trunkG = paint(limb(base, top, 0.2 + h * 0.02, 0.08, 6), bark, 0.18, rnd);
  const parts: THREE.BufferGeometry[] = [];
  const branches = 4 + Math.floor(rnd() * 3);
  for (let k = 0; k < branches; k++) {
    const a = (k / branches) * Math.PI * 2 + rnd() * 0.8;
    const from = new THREE.Vector3().lerpVectors(base, top, 0.5 + 0.48 * (k / branches));
    const len = h * (0.22 + rnd() * 0.18);
    const to = new THREE.Vector3(from.x + Math.cos(a) * len, from.y + len * (0.45 + rnd() * 0.7), from.z + Math.sin(a) * len);
    parts.push(paint(limb(from, to, 0.085, 0.035, 5), bark, 0.2, rnd));
    if (rnd() < 0.75) {
      const b = a + (rnd() - 0.5) * 1.6;
      const twig = new THREE.Vector3(to.x + Math.cos(b) * len * 0.45, to.y + len * (0.2 + rnd() * 0.3), to.z + Math.sin(b) * len * 0.45);
      parts.push(paint(limb(to, twig, 0.035, 0.015, 4), bark.clone().multiplyScalar(0.9), 0.2, rnd));
    }
  }
  return { crownG: mergeGeometries(parts, false)!, trunkG };
}

interface TreeView {
  id: number;
  group: THREE.Group;
  crown: THREE.Mesh;
  trunk: THREE.Mesh;
  crownMat: THREE.MeshStandardMaterial;
  trunkMat: THREE.MeshStandardMaterial;
  seed: number;
  kind: number;
  h: number;
  base: THREE.Vector3;
  state: number;
  burn: number;
  onFire: boolean;
  vanish: number;
  /** seasonal look: leaf colour + how much of it, crown size (bare in winter), blossom tree? */
  leaf: LeafUniforms;
  seasonScale: number;
  autumn: THREE.Color;
  blossom: THREE.Color | null;
  /** how grown it is (0 sapling .. 1), eased toward what the worker says */
  growth: number;
  growthWant: number;
}

export class TreeRenderer {
  group = new THREE.Group();
  private trees = new Map<number, TreeView>();

  constructor(scene: THREE.Scene) {
    scene.add(this.group);
  }

  clear() {
    for (const t of this.trees.values()) this.removeView(t);
    this.trees.clear();
  }

  private removeView(t: TreeView) {
    this.group.remove(t.group);
    t.crown.geometry.dispose(); t.trunk.geometry.dispose();
    t.crownMat.dispose(); t.trunkMat.dispose();
  }

  private build(id: number, kind: number, h: number, seed: number, x: number, y: number, z: number): TreeView {
    const rnd = mulberry32(seed);
    let crownG: THREE.BufferGeometry, trunkG: THREE.BufferGeometry;
    if (kind === PALM || kind === CACTUS || kind === DEAD) {
      ({ crownG, trunkG } = kind === PALM ? palmTree(h, rnd) : kind === CACTUS ? cactusTree(h, rnd) : deadTree(h, rnd));
    } else {
      ({ crownG, trunkG } = this.classic(kind, h, rnd));
    }
    // palm fronds are single sheets: draw both sides
    const crownMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9, side: kind === PALM ? THREE.DoubleSide : THREE.FrontSide });
    const leaf: LeafUniforms = { uLeafCol: { value: new THREE.Color() }, uLeafMix: { value: 0 } };
    seasonal(crownMat, leaf);
    const si = Math.floor(Math.abs(seed));
    const autumn = new THREE.Color(AUTUMN_COLS[si % AUTUMN_COLS.length]);
    const blossom = si % 100 < 45 ? new THREE.Color(BLOSSOM_COLS[si % BLOSSOM_COLS.length]) : null;
    const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 });
    const crown = new THREE.Mesh(crownG, crownMat);
    const trunk = new THREE.Mesh(trunkG, trunkMat);
    for (const m of [crown, trunk]) { m.castShadow = true; m.receiveShadow = true; }
    const group = new THREE.Group();
    group.add(trunk, crown);
    group.position.set(x, y, z);
    group.rotation.y = rnd() * Math.PI * 2;
    this.group.add(group);
    return { id, group, crown, trunk, crownMat, trunkMat, seed, kind, h, base: new THREE.Vector3(x, y, z), state: 0, burn: 0, onFire: false, vanish: 0, leaf, seasonScale: 1, autumn, blossom, growth: 1, growthWant: 1 };
  }

  /** the v2 trees: oak (0), pine (1) and round (2) */
  private classic(kind: number, h: number, rnd: () => number) {
    const crownParts: THREE.BufferGeometry[] = [];
    let trunkH = h * 0.55;
    const leaf = new THREE.Color(kind === 1 ? 0x4f9a58 : kind === 2 ? 0x9bd06a : 0x6cb556);
    if (kind === 1) {
      // pine: stacked cones
      trunkH = h * 0.35;
      const layers = 3 + Math.floor(rnd() * 2);
      for (let k = 0; k < layers; k++) {
        const f = k / layers;
        const r = (1 - f * 0.65) * h * 0.26;
        const ch = h * 0.36;
        const g = new THREE.ConeGeometry(r, ch, 7, 1);
        g.translate(0, h * 0.3 + f * h * 0.55 + ch * 0.5, 0);
        g.rotateY(rnd() * 3);
        crownParts.push(g);
      }
    } else if (kind === 2) {
      const g = new THREE.IcosahedronGeometry(h * 0.3, 1);
      g.scale(1, 1.15, 1);
      g.translate(0, h * 0.7, 0);
      crownParts.push(g);
    } else {
      // oak: a few chunky blobs
      const blobs = 3 + Math.floor(rnd() * 2);
      for (let k = 0; k < blobs; k++) {
        const r = h * (0.2 + rnd() * 0.1);
        const g = new THREE.IcosahedronGeometry(r, 0);
        const a = rnd() * Math.PI * 2, d = k === 0 ? 0 : h * 0.17;
        g.translate(Math.cos(a) * d, h * (0.66 + rnd() * 0.14), Math.sin(a) * d);
        crownParts.push(g);
      }
    }
    let crownG = mergeGeometries(crownParts.map((g) => stripToPosColor(ni(g))), false)!;
    jitter(crownG, h * 0.045, rnd);
    crownG = paint(crownG, leaf, 0.22, rnd);
    let trunkG: THREE.BufferGeometry = new THREE.CylinderGeometry(0.16 + h * 0.012, 0.26 + h * 0.02, trunkH + 0.4, 6, 1);
    trunkG.translate(0, (trunkH + 0.4) / 2 - 0.3, 0);
    trunkG = paint(stripToPosColor(ni(trunkG)), new THREE.Color(kind === 2 ? 0xd8d0c0 : 0x7a5235), 0.2, rnd);
    return { crownG, trunkG };
  }

  /** id, state, burn, onFire, x, y, z, kind, h, seed per tree */
  set(data: Float32Array) {
    const seen = new Set<number>();
    for (let o = 0; o + TREE_STRIDE <= data.length; o += TREE_STRIDE) {
      const id = data[o];
      seen.add(id);
      let t = this.trees.get(id);
      if (!t) {
        t = this.build(id, data[o + 7], data[o + 8], data[o + 9], data[o + 4], data[o + 5], data[o + 6]);
        this.trees.set(id, t);
        t.growth = data[o + 10];
      }
      t.growthWant = data[o + 10];
      t.base.set(data[o + 4], data[o + 5], data[o + 6]);
      t.state = data[o + 1];
      t.burn = data[o + 2];
      t.onFire = data[o + 3] > 0.5;
    }
    for (const [id, t] of this.trees) if (!seen.has(id)) { this.removeView(t); this.trees.delete(id); }
  }

  /** the time of year (0 spring .. 1): only the meadow's broadleaf trees (oak, round) change */
  setSeason(yearT: number, biome: number) {
    const autumn = smooth(0.5, 0.6, yearT) * (1 - smooth(0.74, 0.8, yearT));
    const bare = smooth(0.74, 0.8, yearT) * (1 - smooth(0.96, 1, yearT));
    const s = yearT < 0.5 ? yearT : yearT - 1;
    const bloom = smooth(-0.04, 0.02, s) * (1 - smooth(0.16, 0.22, s));
    for (const t of this.trees.values()) {
      const u = t.leaf;
      if (biome !== 0 || (t.kind !== 0 && t.kind !== 2)) { u.uLeafMix.value = 0; t.seasonScale = 1; continue; }
      let mix = autumn * 0.9;
      u.uLeafCol.value.copy(t.autumn);
      if (bare > 0) { u.uLeafCol.value.lerp(BARE, bare); mix = Math.max(mix, 0.95 * bare); }
      if (t.blossom && bloom > 0.01) { u.uLeafCol.value.copy(t.blossom); mix = bloom * 0.88; }
      u.uLeafMix.value = mix;
      t.seasonScale = 1 - 0.45 * bare;
    }
  }

  update(dt: number, time: number, poses: Map<number, { p: THREE.Vector3; q: THREE.Quaternion }>, windX = 0, windZ = 0) {
    const char = new THREE.Color(0x2a2220);
    const windStr = Math.hypot(windX, windZ);
    for (const t of this.trees.values()) {
      if (t.state === TREE_GONE) {
        t.vanish = Math.min(1, t.vanish + dt * 2);
        t.group.scale.setScalar(Math.max(0.001, (1 - t.vanish) * (0.18 + 0.82 * t.growth)));
        t.group.visible = t.vanish < 1;
        continue;
      }
      if (t.state === TREE_FALLEN) {
        const pose = poses.get(t.id);
        if (pose) {
          t.group.position.copy(pose.p);
          t.group.quaternion.copy(pose.q);
        }
      } else {
        // sculpting moves the ground: a tree rides up or down with it
        t.group.position.lerp(t.base, Math.min(1, dt * 8));
        // a gentle sway from the wind, stronger at the top
        // (cacti are stiff, bare branches barely move, palm fronds swing the most)
        const amp = t.kind === CACTUS ? 0 : t.kind === DEAD ? 0.35 : t.kind === PALM ? 1.5 : 1;
        const s = (Math.sin(time * 0.9 + t.seed) * 0.025 + Math.sin(time * 2.1 + t.seed * 2) * 0.008) * amp * (1 + windStr * 0.18);
        // the whole tree leans away from the wind (turned into the tree's own frame), gusting
        const ry = t.group.rotation.y, c = Math.cos(ry), sn = Math.sin(ry);
        const lx = windX * c - windZ * sn, lz = windX * sn + windZ * c;
        const k = 0.0075 * amp * (1 + 0.35 * Math.sin(time * 1.7 + t.seed * 3));
        t.trunk.rotation.set(lz * k * 0.6, 0, -lx * k * 0.6);
        t.crown.rotation.set(s + lz * k, 0, s * 0.7 - lx * k);
      }
      // saplings grow up
      t.growth += (t.growthWant - t.growth) * Math.min(1, dt * 2);
      t.group.scale.setScalar(0.18 + 0.82 * t.growth);
      // charring: colours fade toward charcoal, the crown shrinks away as it burns
      const b = t.burn;
      t.crownMat.color.setRGB(1, 1, 1).lerp(char, Math.min(1, b * 1.6));
      t.trunkMat.color.setRGB(1, 1, 1).lerp(char, Math.min(1, b * 1.2));
      const crownScale = t.state === TREE_BURNT ? 0 : (1 - Math.max(0, b - 0.35) / 0.65 * 0.95) * t.seasonScale;
      // the trunk burns down to a short stump
      const stump = t.state === TREE_BURNT ? 0.32 : 1 - Math.max(0, b - 0.6) / 0.4 * 0.6;
      t.trunk.scale.y += (stump - t.trunk.scale.y) * Math.min(1, dt * 1.5);
      const cs = t.crown.scale.x + (Math.max(0.001, crownScale) - t.crown.scale.x) * Math.min(1, dt * 4);
      t.crown.scale.setScalar(cs);
      t.crown.visible = cs > 0.01;
      if (t.onFire) {
        const f = 0.35 + 0.25 * Math.sin(time * 11 + t.seed) * Math.sin(time * 5.3);
        t.crownMat.emissive.setRGB(0.9 * f, 0.3 * f, 0.05 * f);
        t.trunkMat.emissive.setRGB(0.5 * f, 0.15 * f, 0.02 * f);
      } else {
        t.crownMat.emissive.setRGB(0, 0, 0);
        t.trunkMat.emissive.multiplyScalar(0.95);
      }
    }
  }
}

// ───────────────────────────── decorations ─────────────────────────────

// colours by variant (see DecorSpec in src/sim/generate.ts)
const ROCK_COLORS = [0x9aa0a6, 0x8a8f96, 0xb4aa98, 0xd6b07a, 0x4b4744, 0xf2907f, 0xf6bd6a, 0xd6eef8];
const TUFT_COLORS = [0x86c95c, 0x74b84f, 0x96d468, 0xcdb46c, 0xb89c58, 0x3e9e44];
const FLOWER_COLORS = [0xf7e36a, 0xf08ab0, 0xffffff, 0xa98af0, 0xff8a4c, 0x6fcdf0];
const BUSH_COLORS = [0x5fa84c, 0x6fb757, 0xa39c5c, 0x3a8f3e, 0xe9f1f5];
/** the most decorations of one kind drawn at once */
const DECOR_CAP = 1600;
/** dry tufts grow on sand, dirt, ash and sandstone too */
const DRY_GROUND = new Set<number>([M.GRASS, M.DIRT, M.SAND, M.ASH, M.SANDSTONE]);

export class DecorRenderer {
  private meshes: THREE.InstancedMesh[] = [];
  private specs: DecorSpec[] = [];
  private scale = new Float32Array(0);
  private alive = new Uint8Array(0);
  /** how the ground looked when the decoration first appeared: fill under it, fill over it (-1 = not seen yet) */
  private baseFill = new Int16Array(0);
  private baseAbove = new Int16Array(0);
  /** new decorations wait a moment before their ground is checked (it may still be on its way) */
  private wait = new Float32Array(0);
  private dummy = new THREE.Object3D();
  private checkT = 0;
  private dirty = true;
  private terrain: TerrainManager;

  constructor(scene: THREE.Scene, terrain: TerrainManager) {
    this.terrain = terrain;
    const rnd = mulberry32(42);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.9 });
    seasonal(mat);
    // 0 rock
    let rock: THREE.BufferGeometry = new THREE.DodecahedronGeometry(0.6, 0);
    rock.scale(1, 0.7, 1);
    rock = stripToPosColor(ni(rock));
    jitter(rock, 0.25, rnd);
    rock = paint(rock, new THREE.Color(0xffffff), 0.18, rnd);
    // 1 grass tuft: a few thin blades
    const blades: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 4; k++) {
      const g = new THREE.ConeGeometry(0.07, 0.5 + rnd() * 0.3, 3, 1);
      g.translate(0, 0.25, 0);
      g.rotateZ((rnd() - 0.5) * 0.6);
      g.rotateX((rnd() - 0.5) * 0.6);
      g.translate((rnd() - 0.5) * 0.25, 0, (rnd() - 0.5) * 0.25);
      blades.push(stripToPosColor(ni(g)));
    }
    const tuft = paint(mergeGeometries(blades, false)!, new THREE.Color(0xffffff), 0.2, rnd);
    // 2 flower: stem + head
    const stem = new THREE.CylinderGeometry(0.02, 0.025, 0.45, 3);
    stem.translate(0, 0.22, 0);
    const stemP = paint(stripToPosColor(ni(stem)), new THREE.Color(0x4e8f3e), 0.1, rnd);
    const head = new THREE.IcosahedronGeometry(0.1, 0);
    head.translate(0, 0.47, 0);
    const headP = paint(stripToPosColor(ni(head)), new THREE.Color(0xffffff), 0.1, rnd);
    const flower = mergeGeometries([stemP, headP], false)!;
    // 3 bush
    let bush = stripToPosColor(ni(new THREE.IcosahedronGeometry(0.55, 0)));
    bush.scale(1, 0.75, 1);
    jitter(bush, 0.15, rnd);
    bush = paint(bush, new THREE.Color(0xffffff), 0.22, rnd);
    for (const g of [rock, tuft, flower, bush]) {
      const im = new THREE.InstancedMesh(g, mat, DECOR_CAP);
      im.castShadow = true;
      im.receiveShadow = true;
      im.count = 0;
      im.frustumCulled = false;
      im.setColorAt(0, new THREE.Color());
      scene.add(im);
      this.meshes.push(im);
    }
  }

  /** [still standing, total] (for the tests) */
  get aliveCount(): [number, number] {
    let n = 0;
    for (let k = 0; k < this.alive.length; k++) n += this.alive[k];
    return [n, this.alive.length];
  }

  set(specs: DecorSpec[]) {
    this.specs = specs;
    this.scale = new Float32Array(specs.length).fill(1);
    this.alive = new Uint8Array(specs.length).fill(1);
    this.baseFill = new Int16Array(specs.length).fill(-1);
    this.baseAbove = new Int16Array(specs.length).fill(-1);
    this.wait = new Float32Array(specs.length);
    this.dirty = true;
  }

  /** decorations that came up later (flowers from the Grow power): they sprout up out of the ground */
  add(specs: DecorSpec[]) {
    const keep: number[] = [];
    for (let k = 0; k < this.specs.length; k++) if (this.alive[k] || this.scale[k] > 0) keep.push(k);
    const n = keep.length + specs.length;
    const list: DecorSpec[] = [];
    const scale = new Float32Array(n), alive = new Uint8Array(n), baseFill = new Int16Array(n), baseAbove = new Int16Array(n), wait = new Float32Array(n);
    keep.forEach((k, j) => {
      list.push(this.specs[k]);
      scale[j] = this.scale[k]; alive[j] = this.alive[k]; baseFill[j] = this.baseFill[k]; baseAbove[j] = this.baseAbove[k]; wait[j] = this.wait[k];
    });
    for (let j = keep.length; j < n; j++) {
      list.push(specs[j - keep.length]);
      alive[j] = 1; baseFill[j] = -1; baseAbove[j] = -1; wait[j] = 1.2;
    }
    this.specs = list;
    this.scale = scale; this.alive = alive; this.baseFill = baseFill; this.baseAbove = baseAbove; this.wait = wait;
    this.dirty = true;
  }

  /** where the living decorations of one kind are (x, y, z, ...): 2 for flowers */
  spots(kind: number): number[] {
    const out: number[] = [];
    for (let k = 0; k < this.specs.length; k++) {
      const s = this.specs[k];
      if (s.k === kind && this.alive[k]) out.push(s.x, s.y, s.z);
    }
    return out;
  }

  update(dt: number) {
    this.checkT -= dt;
    if (this.checkT <= 0) {
      this.checkT = 0.4;
      const t = this.terrain;
      for (let k = 0; k < this.specs.length; k++) {
        if (!this.alive[k]) continue;
        if (this.wait[k] > 0) { this.wait[k] -= 0.4; continue; }
        const s = this.specs[k];
        const gx = s.cell & 127, gz = (s.cell >> 7) & 127, gy = s.cell >> 14;
        const ground = t.matAt(gx, gy, gz);
        const fill = t.fillAt(gx, gy, gz);
        const ax = Math.floor(s.x), ay = Math.floor(s.y + 0.4), az = Math.floor(s.z);
        const own = ax === gx && ay === gy && az === gz;
        const above = own ? M.AIR : t.matAt(ax, ay, az);
        const aboveFill = own || above === M.AIR ? 0 : t.fillAt(ax, ay, az);
        // compare with how it was at the start: soft fractional ground is fine, losing it
        // (dug, blasted, burnt) or getting buried or flooded is not
        if (this.baseFill[k] < 0) { this.baseFill[k] = fill; this.baseAbove[k] = aboveFill; }
        let ok = ground !== M.AIR && fill >= this.baseFill[k] * 0.6 && (above === M.AIR || aboveFill <= this.baseAbove[k] + 70);
        if (T_STATE[above] === State.LIQUID) ok = false;
        if (s.k === 2 && ground !== M.GRASS) ok = false;
        if (s.k === 1 && ((s.v === 3 || s.v === 4) ? !DRY_GROUND.has(ground) : ground !== M.GRASS)) ok = false;
        if (!ok) { this.alive[k] = 0; this.dirty = true; }
      }
    }
    let animating = false;
    for (let k = 0; k < this.specs.length; k++) {
      if (!this.alive[k] && this.scale[k] > 0) {
        this.scale[k] = Math.max(0, this.scale[k] - dt * 3);
        animating = true;
      } else if (this.alive[k] && this.scale[k] < 1) {
        this.scale[k] = Math.min(1, this.scale[k] + dt * 1.6);
        animating = true;
      }
    }
    if (!this.dirty && !animating) return;
    this.dirty = false;
    const counts = [0, 0, 0, 0];
    const c = new THREE.Color();
    for (let k = 0; k < this.specs.length; k++) {
      const s = this.specs[k];
      const sc = this.scale[k];
      if (sc <= 0) continue;
      const e = sc * sc * (3 - 2 * sc);
      this.dummy.position.set(s.x, s.y, s.z);
      this.dummy.rotation.set(0, s.r, 0);
      this.dummy.scale.setScalar(s.s * e);
      this.dummy.updateMatrix();
      const im = this.meshes[s.k];
      if (counts[s.k] >= DECOR_CAP) continue;
      const n = counts[s.k]++;
      im.setMatrixAt(n, this.dummy.matrix);
      if (s.k === 0) c.set(ROCK_COLORS[s.v % ROCK_COLORS.length]);
      else if (s.k === 1) c.set(TUFT_COLORS[s.v % TUFT_COLORS.length]);
      else if (s.k === 2) c.set(FLOWER_COLORS[s.v % FLOWER_COLORS.length]);
      else c.set(BUSH_COLORS[s.v % BUSH_COLORS.length]);
      im.setColorAt(n, c);
    }
    this.meshes.forEach((im, k) => {
      im.count = counts[k];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
    });
  }
}
