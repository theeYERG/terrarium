// The journal: about thirty things to discover on your islands, as gentle goals with no pressure.
// Each one you haven't found yet shows a hint. Progress is kept in this browser (localStorage).
// The worker reports most discoveries as 'disc' events; the sky, the seasons, photo mode and walk
// mode report the rest from the main thread.

export interface Discovery {
  id: string;
  icon: string;
  name: string;
  /** what you found (shown once it's found) */
  desc: string;
  /** a nudge toward it (shown until then) */
  hint: string;
}

export const DISCOVERY_GROUPS: { name: string; list: Discovery[] }[] = [
  {
    name: 'Life',
    list: [
      { id: 'sprout', icon: '🌱', name: 'First sprout', desc: 'A seed took root and came up as a sapling.', hint: 'A seed needs soil, light and a little water.' },
      { id: 'phoenix-tree', icon: '🌳', name: 'Phoenix tree', desc: 'A new tree came up where a burnt one crumbled away.', hint: 'When a burnt tree finally falls apart, keep an eye on the spot.' },
      { id: 'flying-sheep', icon: '🎈', name: 'Flying sheep', desc: 'Launched sheep puff up their wool and float down.', hint: 'Sheep can\'t fly. Unless something gives them a push.' },
      { id: 'black-sheep', icon: '🐑', name: 'Black sheep', desc: 'Singed by fire. The wool grows back white in time.', hint: 'Sheep and fire don\'t mix.' },
      { id: 'leaping-fish', icon: '🐟', name: 'Leaping fish', desc: 'Fish jump clean out of the water now and then.', hint: 'Watch a lake for a while.' },
      { id: 'fireflies', icon: '✨', name: 'Fireflies', desc: 'Little lights drifting over the grass on a warm night.', hint: 'Stay up late in spring or summer.' },
      { id: 'island-hopper', icon: '🏝️', name: 'Island hopper', desc: 'You have stood on all five kinds of island.', hint: 'Meadow, desert, tundra, volcanic, tropical: visit them all.' },
    ],
  },
  {
    name: 'Fire and heat',
    list: [
      { id: 'forest-fire', icon: '🔥', name: 'Forest fire', desc: 'Five trees ablaze at once.', hint: 'Fire jumps from tree to tree.' },
      { id: 'glass', icon: '🔮', name: 'Glassmaker', desc: 'Sand melted into clear glass.', hint: 'Sand that gets hot enough turns into something you can see through.' },
      { id: 'obsidian', icon: '🌑', name: 'Obsidian', desc: 'Lava quenched by water sets into black volcanic glass.', hint: 'What happens when lava meets water?' },
      { id: 'brick', icon: '🧱', name: 'Kiln', desc: 'Clay baked hard into brick.', hint: 'Clay doesn\'t mind a campfire. It rather likes one.' },
      { id: 'chain-reaction', icon: '💥', name: 'Chain reaction', desc: 'Six blasts, one after another.', hint: 'Lay a trail of gunpowder and light one end.' },
      { id: 'fireworks', icon: '🎆', name: 'Fireworks', desc: 'A rocket burst into coloured sparks.', hint: 'Light the fuse and stand back.' },
    ],
  },
  {
    name: 'Sky and seasons',
    list: [
      { id: 'rainbow', icon: '🌈', name: 'Rainbow', desc: 'Sunlight on the last of the rain.', hint: 'Rain in the morning or evening, then sun.' },
      { id: 'thunderstorm', icon: '⛈️', name: 'Thunderstorm', desc: 'Dark clouds, rain and lightning.', hint: 'Wait for a dark sky, or ask for one in Settings.' },
      { id: 'fulgurite', icon: '⚡', name: 'Fulgurite', desc: 'Lightning struck sand and fused it into glass.', hint: 'Lightning that hits sand leaves something behind.' },
      { id: 'aurora', icon: '🌌', name: 'Aurora', desc: 'Curtains of green light over a cold night.', hint: 'Clear winter nights, best of all on the tundra.' },
      { id: 'shooting-star', icon: '🌠', name: 'Shooting star', desc: 'A streak of light across the night sky.', hint: 'Look up on a clear night.' },
      { id: 'frozen-lake', icon: '🧊', name: 'Frozen lake', desc: 'The lake froze over for the winter.', hint: 'Winter, and a little patience.' },
      { id: 'blizzard', icon: '🌨️', name: 'Blizzard', desc: 'Snow blowing sideways in a tundra gale.', hint: 'The far north in a winter storm.' },
      { id: 'full-year', icon: '🍂', name: 'A whole year', desc: 'Spring, summer, autumn and winter came round.', hint: 'See all four seasons.' },
    ],
  },
  {
    name: 'Earth',
    list: [
      { id: 'crystal', icon: '💎', name: 'Crystal garden', desc: 'Crystals grow slowly in damp, dark caves.', hint: 'Somewhere dark, somewhere wet, something glitters.' },
      { id: 'meteorite', icon: '☄️', name: 'Meteorite', desc: 'A lump of hot iron at the bottom of a fresh crater.', hint: 'Look inside a meteor\'s crater.' },
      { id: 'earthquake', icon: '🏚️', name: 'Earthquake', desc: 'The ground shook, cliffs crumbled and a crack opened.', hint: 'There\'s a god power for that.' },
      { id: 'volcano', icon: '🌋', name: 'Volcano', desc: 'A mountain of fire rose and erupted.', hint: 'There\'s a god power for that too.' },
    ],
  },
  {
    name: 'Wind and water',
    list: [
      { id: 'tornado', icon: '🌪️', name: 'Tornado', desc: 'A twister wandered the island.', hint: 'Call one up with the god powers.' },
      { id: 'sheepnado', icon: '🌀', name: 'Sheepnado', desc: 'Sheep, spinning through the sky.', hint: 'A twister in a field full of sheep.' },
      { id: 'swimmer', icon: '🏊', name: 'Swimmer', desc: 'You went for a dip.', hint: 'Walk into a lake on foot (press W).' },
      { id: 'summit', icon: '⛰️', name: 'Top of the world', desc: 'You stood on the highest point of an island.', hint: 'Climb the mountain on foot.' },
      { id: 'photographer', icon: '📷', name: 'Photographer', desc: 'You took a picture in photo mode.', hint: 'Photo mode is in the top bar (Shift K).' },
    ],
  },
];

export const DISCOVERIES: Discovery[] = DISCOVERY_GROUPS.flatMap((g) => g.list);
const BY_ID = new Map(DISCOVERIES.map((d) => [d.id, d]));
const KEY = 'terrarium-journal';

interface Saved {
  /** discovery id -> when it was found (ms since 1970) */
  found: Record<string, number>;
  seasons: number[];
  biomes: number[];
}

export class Journal {
  readonly panel: HTMLElement;
  private data: Saved;
  private body: HTMLElement;
  private countEl: HTMLElement;
  private barEl: HTMLElement;
  private button: HTMLElement | null = null;
  private fresh = new Set<string>();
  /** a discovery was just made (the UI shows a toast, the sound plays a chime) */
  onFind: (d: Discovery, first: boolean) => void = () => {};

  constructor(parent: HTMLElement, close: HTMLElement) {
    this.data = { found: {}, seasons: [], biomes: [] };
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Saved> | null;
      if (s && typeof s === 'object') {
        this.data.found = s.found && typeof s.found === 'object' ? s.found : {};
        this.data.seasons = Array.isArray(s.seasons) ? s.seasons : [];
        this.data.biomes = Array.isArray(s.biomes) ? s.biomes : [];
      }
    } catch { /* a broken save: start a new journal */ }
    const p = document.createElement('div');
    p.className = 'glass modal journal hidden';
    p.innerHTML = `
      <h2>Journal</h2>
      <p class="sub">Things to find on your islands. No rush: they turn up as you play. <span class="count"></span></p>
      <div class="prog"><i></i></div>
      <div class="body"></div>`;
    p.appendChild(close);
    this.panel = p;
    this.body = p.querySelector('.body')!;
    this.countEl = p.querySelector('.count')!;
    this.barEl = p.querySelector('.prog i')!;
    parent.appendChild(p);
    this.render();
  }

  /** the top bar button: it gets a dot while there's something new to read */
  attach(button: HTMLElement) {
    this.button = button;
  }

  get count() { return Object.keys(this.data.found).filter((id) => BY_ID.has(id)).length; }
  get total() { return DISCOVERIES.length; }
  has(id: string) { return !!this.data.found[id]; }
  /** the ids found so far (for the tests) */
  get foundIds() { return Object.keys(this.data.found); }
  get isOpen() { return !this.panel.classList.contains('hidden'); }

  /** something was discovered: true if it's new */
  find(id: string): boolean {
    const d = BY_ID.get(id);
    if (!d || this.data.found[id]) return false;
    const first = this.count === 0;
    this.data.found[id] = Date.now();
    this.fresh.add(id);
    this.save();
    this.render();
    this.button?.classList.add('badge');
    this.onFind(d, first);
    return true;
  }

  /** a season came round (0 spring .. 3 winter) */
  seeSeason(s: number) {
    if (s < 0 || s > 3 || this.data.seasons.includes(s)) return;
    this.data.seasons.push(s);
    this.save();
    if (this.data.seasons.length >= 4) this.find('full-year');
  }

  /** an island of this kind was raised (0..4) */
  seeBiome(b: number) {
    if (b < 0 || b > 4 || this.data.biomes.includes(b)) return;
    this.data.biomes.push(b);
    this.save();
    if (this.data.biomes.length >= 5) this.find('island-hopper');
  }

  toggle(force?: boolean) {
    const show = force ?? !this.isOpen;
    this.panel.classList.toggle('hidden', !show);
    if (show) {
      this.render();
      this.button?.classList.remove('badge');
    } else {
      this.fresh.clear();
    }
  }

  /** forget everything (for the tests) */
  reset() {
    this.data = { found: {}, seasons: [], biomes: [] };
    this.fresh.clear();
    this.save();
    this.render();
  }

  private save() {
    try { localStorage.setItem(KEY, JSON.stringify(this.data)); } catch { /* storage full: keep it for this visit */ }
  }

  private render() {
    const n = this.count, total = this.total;
    this.countEl.textContent = `${n} of ${total} found.`;
    this.barEl.style.width = `${(n / total) * 100}%`;
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    this.body.innerHTML = DISCOVERY_GROUPS.map((g) => {
      const got = g.list.filter((d) => this.data.found[d.id]).length;
      const cards = g.list.map((d) => {
        const found = !!this.data.found[d.id];
        const cls = `card${found ? '' : ' locked'}${this.fresh.has(d.id) ? ' new' : ''}`;
        return `<div class="${cls}" data-id="${d.id}"><span class="i">${found ? d.icon : '?'}</span>` +
          `<div><b>${esc(d.name)}</b><span>${esc(found ? d.desc : d.hint)}</span></div></div>`;
      }).join('');
      return `<h3>${esc(g.name)} <small>${got}/${g.list.length}</small></h3><div class="grid">${cards}</div>`;
    }).join('');
  }
}
