// Messages between the main thread and the simulation worker.

import type { DecorSpec } from './generate.ts';
import type { ChunkMesh } from './mesher.ts';
import type { ChunkSpawn } from './physics.ts';
import type { SimEvent } from './world.ts';

/** floats per tree in the frame message: id, state, burn, onFire, x, y, z, kind, h, seed, growth */
export const TREE_STRIDE = 11;

export type ToolName = 'add' | 'erase' | 'dig' | 'heat' | 'cool' | 'explode' | 'pour' | 'inspect'
  | 'sculpt' | 'grow' | 'spawn' | 'lightning' | 'meteor' | 'tornado' | 'quake' | 'volcano';

/** the god powers (see src/sim/powers.ts) */
export const POWER_TOOLS: ToolName[] = ['sculpt', 'grow', 'spawn', 'lightning', 'meteor', 'tornado', 'quake', 'volcano'];
/** the powers that last a while, sent with every frame */
export const P_METEOR = 0, P_TORNADO = 1, P_QUAKE = 2, P_VOLCANO = 3;
/** floats per power in the frame message: kind, x, y, z, then velocity (meteor) or strength, size, age, and the id */
export const POWER_STRIDE = 8;

export interface ToolApply {
  tool: ToolName;
  mat: number;
  x: number; y: number; z: number; // hit cell
  nx: number; ny: number; nz: number; // face normal
  r: number; // brush radius in cells
  /** Sculpt: lower the ground instead of raising it (Shift held) */
  alt?: boolean;
  /** which way the camera is from the spot (radians, atan2 of z then x): a meteor comes in from beyond it */
  view?: number;
  /** walk mode: where your feet are (x, y, z). Add leaves the cells your body takes up empty */
  body?: [number, number, number];
}

export interface IslandMsgInfo {
  biome: number;
  /** smoke / steam vents: x, y, z, type (0 smoke, 1 steam) */
  vents: number[][];
  center: number[];
  lake: number[];
  mountain: number[];
  waterfall: number[];
  cave: number[];
}

export interface FrameStats {
  tps: number; tickMs: number; meshMs: number; liquidMs: number; physicsMs: number;
  awake: number; heated: number; bodies: number; drops: number; gas: number; fire: number; flow: number;
}

export type ToMain =
  | { t: 'progress'; p: number; label: string }
  | { t: 'ready'; seed: number; biome: number; info: IslandMsgInfo | null; decor: DecorSpec[] }
  | { t: 'chunks'; list: ChunkMesh[]; full: boolean }
  | {
    t: 'frame';
    tick: number;
    bodies: Float32Array; // 12 per body
    drops: Float32Array; // 8 per droplet
    gas: Float32Array; // 9 per gas particle
    trees: Float32Array; // TREE_STRIDE per tree
    animals: Float32Array; // ANIMAL_STRIDE per animal
    powers: Float32Array; // POWER_STRIDE per lasting power (meteors, tornadoes, quakes, volcanoes)
    /** flowers and grass the Grow power just made */
    decor: DecorSpec[];
    newChunks: ChunkSpawn[];
    events: SimEvent[];
    lights: number[]; // x,y,z,intensity,fire * n
    /** weather and seasons: see Climate.pack() */
    climate: number[];
    simTime: number;
    stats: FrameStats;
  }
  | { t: 'inspect'; mat: number; temp: number; x: number; y: number; z: number; life: number; amount: number }
  | { t: 'saved'; data: Uint8Array }
  | { t: 'undoState'; depth: number }
  | { t: 'toast'; text: string };

export type ToWorker =
  | { t: 'init'; seed: number; biome: number; save?: Uint8Array | null }
  | { t: 'regen'; seed: number; biome: number }
  | { t: 'clear' }
  | { t: 'tool'; a: ToolApply }
  | { t: 'snapshot' }
  | { t: 'undo' }
  | { t: 'pause'; v: boolean }
  | { t: 'speed'; v: number }
  | { t: 'step' }
  | { t: 'inspect'; x: number; y: number; z: number }
  | { t: 'save' }
  | { t: 'load'; data: Uint8Array }
  | { t: 'bench'; ticks: number }
  /** how light it is (1 day .. 0 night): the animals sleep at night */
  | { t: 'daylight'; v: number }
  /** weather / season: -1 = automatic; yearLength in seconds */
  | { t: 'climate'; weather?: number; season?: number; yearLength?: number };
