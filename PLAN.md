# Terrarium – Plan (v3: living worlds)

v1 (blocky voxels) and v2 (low poly + smooth motion) are in git history
(`git show c5ae228:PLAN.md`, `git show 7d5650e:PLAN.md`). v3 keeps everything from v2 and
turns the diorama into a small living world you can play god in.

## Where the ideas came from

| Idea | Inspired by |
| --- | --- |
| Many interacting elements (fireworks, thermite, liquid nitrogen, clay → brick, seeds) | The Powder Toy, Sandboxels (500+ elements, seeds that need soil) |
| God powers: lightning, meteor, tornado, earthquake, volcano, raise / lower land | WorldBox (disasters, the "shovel"), From Dust (terrain is the main tool) |
| Plants that spread, a forest that grows back after a fire | From Dust ("seed the soil with plant life"), Terra Nil (restoration) |
| Small animals that react to your edits, birds landing on things | Tiny Glade (sheep that react when the ground changes), Equilinox |
| Seasons and weather that change how creatures behave | Ecosystem Architect, EcoGenesis (rain, floods, storms) |
| Satisfying placement sounds, photo mode with a scrubbable sun | Townscaper, Tiny Glade |
| A journal of discoveries as gentle goals without pressure | alchemy-style discovery games, Islanders' calm goals |

All the art, models, names and rules here are our own; nothing is copied from those games.

## Features

### 1. New materials (10)
Seed · Ash · Clay · Brick · Coal · Thermite · Firework · Liquid nitrogen · Basalt · Crystal
- seeds sprout into saplings on soil with light and a little water
- fires leave ash, which makes grass and seeds grow faster and washes away in rain
- clay fires into brick in heat, coal burns long and hot, thermite burns at ~2500 °C and
  melts metal and stone
- fireworks launch rockets that burst into coloured sparks
- liquid nitrogen boils away into cold mist and flash-freezes water, fire and lava
- lava that cools on land becomes basalt (in water it still becomes obsidian)
- crystal slowly grows where water drips on it in the dark, and glows

### 2. Biomes (5 island types)
Meadow (the v2 island) · Desert (dunes, striped mesas, an oasis, cacti, palms) ·
Tundra (snow, an iced-over lake, pines, ice spikes, a frozen waterfall) ·
Volcanic (a crater with a lava lake, a lava river and lavafall, basalt, ash, dead trees,
hot springs) · Tropical (beaches, a turquoise lagoon, palms, coral rocks, jungle waterfall).
Each biome has its own climate, plants, animals and weather. Seeds and biomes are shareable
links (`?seed=123&biome=desert`).

### 3. Weather, seasons and sky
- seasons cycle (spring → summer → autumn → winter, 2 min each by default, or lock one):
  leaf colours, frost, snow cover, the lake freezes over in winter and thaws in spring
- weather: clear, cloudy, rain, thunderstorm, snow, fog (automatic per biome/season, or forced)
- rain fills dug pits, darkens and wets the ground, puts out fires, hisses on lava
- lightning strikes tall things: sets trees on fire, fuses sand into glass (fulgurite)
- wind drifts smoke, fire, rain, snow, clouds and makes trees sway harder
- rainbows after rain, aurora on cold nights, shooting stars, underwater caustics

Climate model: each biome sets the ambient temperature profile once (so the heat simulation
stays cheap). The season is a global offset that is only applied when checking phase changes
and in slow "random ticks" for exposed surfaces (lake freezes from the top, snow builds up,
spring melts it), never by re-heating the whole grid. Snowfall and rain pooling are batched
per region so only a couple of chunks remesh per tick.

### 4. Life
- grass and flowers spread and regrow with the seasons, sheep graze
- trees grow from seeds and saplings, mature trees drop seeds, burnt trees resprout
- animals per biome: sheep and ducks (meadow), lizards (desert, volcanic), penguins (tundra),
  crabs (tropical), fish in every lake. They wander, graze, flock, swim, sleep at night, flee
  from fire and blasts, fall when you dig under them (sheep puff up their wool and float down),
  get singed by fire (black sheep that regrow their wool), get flung by tornadoes
- birds (flocking, landing on trees, scattering at explosions), bats at night, butterflies,
  fireflies, falling autumn leaves

### 5. God powers (new tools)
Sculpt (raise, Shift to lower) · Grow (paint grass, flowers and saplings) · Spawn animal ·
Lightning · Meteor · Tornado · Earthquake · Volcano

### 6. Discoveries, music, photo and walk modes
- journal of ~30 discoveries (fulgurite, black sheep, forest fire, phoenix tree, aurora…)
  with a hint for each one you haven't found
- generative ambient music that follows time of day, season and weather; soft notes on
  placing material; rain, thunder, birdsong, crickets, animal sounds
- photo mode: time-of-day scrub, filters, vignette, letterbox, capture
- walk mode: explore the island in first person (WASD, mouse look, jump, swim), tools still
  work at the crosshair

## Architecture additions (as built)

```
worker                                         main thread
 biomes.ts    the five island types              render/weather.ts   rain, snow and sandstorm streaks,
 climate.ts   season clock, weather, wind,                           lightning bolts, auroras,
              rain pooling, snowfall, freeze /                       shooting stars, falling leaves
              thaw, evaporation, lightning       render/sky.ts       sky, sun, moon, stars, rainbow
 simulate.ts  + seeds, crystals, seasonal ice    render/animals.ts   animals (instanced, legs + head
 trees.ts     + growth, spreading, regrowth                          animated in the shader)
 animals.ts   sheep, ducks, lizards, penguins,   render/creatures.ts birds, bats, butterflies,
              crabs, fish                                            fireflies (visual only)
 powers.ts    sculpt, grow, spawn, lightning,    render/post.ts      + photo filters, vignette,
              meteor, tornado, quake, volcano                        letterbox, underwater tint
 world.ts     + discover(): journal events       audio/music.ts      generative music + ambience
                                                 walk.ts             first-person mode
                                                 ui/journal.ts       discoveries
                                                 ui/photo.ts         photo mode panel
```

Changed from the plan while building: seeds and growth went into `simulate.ts` and `trees.ts`
instead of a separate `ecology.ts`; the animals kept the name `animals.ts`; the per-column
height map texture (`render/surface.ts`) was left out. The ground darkens and shines in the
rain through a shared shader uniform instead, and there are no underwater caustics (walk mode
tints the view when your eyes go under water).

## Phases / checklist
- [x] materials: ids 24–33, tables, palettes, behaviours, tests
- [x] biomes: parametric generator, 5 biomes, new tree models, biome UI + share link
- [x] climate: seasons, weather, wind, sky extras, terrain/tree seasonal look, weather UI
- [x] life: ecology + growth, creatures (worker + renderer), birds / insects / leaves
- [x] powers: sculpt, grow, spawn, lightning, meteor, tornado, quake, volcano
- [x] journal, music, photo mode, walk mode
- [x] tests (sim + browser), profile to 60 fps, screenshots, README, commit
