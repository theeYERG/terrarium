// The five island types. Each biome has its own terrain, plants, animals and climate.
// The climate is an ambient air temperature per height, set once when the island is made
// (the seasons add an offset on top of it later, without re-heating the grid).

export const BIOMES = ['meadow', 'desert', 'tundra', 'volcanic', 'tropical'] as const;
export type BiomeId = typeof BIOMES[number];

export const MEADOW = 0, DESERT = 1, TUNDRA = 2, VOLCANIC = 3, TROPICAL = 4;

export interface BiomeInfo {
  id: BiomeId;
  name: string;
  desc: string;
  color: string; // chip colour in the UI
}

export const BIOME_INFO: BiomeInfo[] = [
  { id: 'meadow', name: 'Meadow', desc: 'Green hills, a lake, a waterfall and a snowy peak.', color: '#7cc35a' },
  { id: 'desert', name: 'Desert', desc: 'Dunes, a striped mesa, an oasis with palms, cacti. Hot, and water dries up.', color: '#e2c27a' },
  { id: 'tundra', name: 'Tundra', desc: 'Deep snow, a frozen lake and waterfall, ice spikes, pines. Freezing cold.', color: '#cfe6f5' },
  { id: 'volcanic', name: 'Volcanic', desc: 'A smoking volcano with a lava lake, black basalt, ash, dead trees, hot springs.', color: '#e0643c' },
  { id: 'tropical', name: 'Tropical', desc: 'White beaches, a turquoise lagoon, palms and a jungle waterfall. Warm and rainy.', color: '#3fc0a8' },
];

export function biomeIndex(name: string | null | undefined): number {
  const i = BIOMES.indexOf((name ?? '').toLowerCase() as BiomeId);
  return i < 0 ? MEADOW : i;
}

/** Ambient air temperature (°C) at height y for a biome: falls with altitude. */
export function biomeAmbient(biome: number, y: number): number {
  const up = Math.max(0, y - 30);
  switch (biome) {
    case DESERT: return 34 - up * 0.8;
    // below freezing at every height, so snow never melts just because a spot warms up
    case TUNDRA: return Math.max(-18, -2 - up * 1.8);
    case VOLCANIC: return 26 - up * 0.75;
    case TROPICAL: return 28 - up * 0.9;
    default: return 20 - up * 0.95;
  }
}
