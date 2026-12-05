// Photo mode: the game UI steps aside for a small panel of camera settings. Drag to swing the
// camera round (scroll to zoom), scrub the sun to any time of day, pick a colour filter, add a
// vignette or letterbox bars, then take the picture. Esc (or ✕) goes back to playing.

export const FILTERS = ['None', 'Warm', 'Cool', 'Vivid', 'Mono', 'Vintage', 'Dream'];

export interface PhotoHooks {
  /** photo mode starts / ends: hide the game UI, free the camera, freeze the sun */
  enter(): void;
  exit(): void;
  capture(): void;
  /** time of day, 0..1 (0.25 sunrise, 0.5 noon, 0.75 sunset) */
  getTime(): number;
  setTime(t: number): void;
  setLook(o: { filter: number; vignette: number; letterbox: boolean }): void;
  getTilt(): boolean;
  setTilt(on: boolean): void;
}

/** 0.25 -> "6:00 am" */
export function clockTime(t: number): string {
  const mins = Math.round(t * 24 * 60) % (24 * 60);
  const h = Math.floor(mins / 60), m = mins % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

export class PhotoMode {
  active = false;
  readonly panel: HTMLElement;
  filter = 0;
  vignette = 0.35;
  letterbox = false;
  private hooks: PhotoHooks;
  private time: HTMLInputElement;
  private timeLabel: HTMLElement;
  private chips: HTMLButtonElement[];
  private vig: HTMLInputElement;
  private bars: HTMLInputElement;
  private tilt: HTMLInputElement;
  private shot: HTMLButtonElement;
  private savedT = 0;

  constructor(parent: HTMLElement, hooks: PhotoHooks) {
    this.hooks = hooks;
    const p = document.createElement('div');
    p.id = 'photo';
    p.className = 'glass hidden';
    p.innerHTML = `
      <div class="ph-head"><b>Photo mode</b><span>Drag to look around · scroll to zoom · <kbd>Tab</kbd> hides this panel</span></div>
      <div class="ph-row"><label>Time of day</label><input type="range" id="ph-time" min="0" max="1" step="0.001"><span class="ph-clock"></span></div>
      <div class="ph-row"><label>Filter</label><div class="ph-chips">${FILTERS.map((f, i) => `<button class="chip" data-f="${i}">${f}</button>`).join('')}</div></div>
      <div class="ph-row"><label>Vignette</label><input type="range" id="ph-vig" min="0" max="1" step="0.01"></div>
      <div class="ph-row ph-toggles">
        <label><input type="checkbox" id="ph-bars"> Letterbox</label>
        <label><input type="checkbox" id="ph-tilt"> Tilt-shift</label>
        <span class="ph-gap"></span>
        <button class="btn" id="ph-exit">Done</button>
        <button class="btn primary" id="ph-shot">Take photo</button>
      </div>`;
    parent.appendChild(p);
    this.panel = p;
    this.time = p.querySelector('#ph-time')!;
    this.timeLabel = p.querySelector('.ph-clock')!;
    this.chips = [...p.querySelectorAll<HTMLButtonElement>('.chip')];
    this.vig = p.querySelector('#ph-vig')!;
    this.bars = p.querySelector('#ph-bars')!;
    this.tilt = p.querySelector('#ph-tilt')!;
    this.shot = p.querySelector('#ph-shot')!;
    this.time.addEventListener('input', () => {
      const t = parseFloat(this.time.value);
      hooks.setTime(t);
      this.timeLabel.textContent = clockTime(t);
    });
    for (const c of this.chips) c.addEventListener('click', () => this.setFilter(parseInt(c.dataset.f!, 10)));
    this.vig.addEventListener('input', () => { this.vignette = parseFloat(this.vig.value); this.apply(); });
    this.bars.addEventListener('change', () => { this.letterbox = this.bars.checked; this.apply(); });
    this.tilt.addEventListener('change', () => hooks.setTilt(this.tilt.checked));
    p.querySelector('#ph-exit')!.addEventListener('click', () => this.toggle(false));
    p.querySelector('#ph-shot')!.addEventListener('click', () => hooks.capture());
    // the panel's own keys shouldn't leak into the game (but Esc and Tab work from in here too)
    p.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') this.toggle(false);
      else if (e.key === 'Tab') { e.preventDefault(); this.tuck(); }
    });
    p.addEventListener('pointerdown', (e) => e.stopPropagation());
  }

  toggle(force?: boolean) {
    const on = force ?? !this.active;
    if (on === this.active) return;
    this.active = on;
    this.panel.classList.toggle('hidden', !on);
    this.panel.classList.remove('tucked');
    if (!on && this.panel.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (on) {
      this.hooks.enter();
      const t = this.hooks.getTime();
      this.time.value = String(t);
      this.timeLabel.textContent = clockTime(t);
      this.vig.value = String(this.vignette);
      this.bars.checked = this.letterbox;
      this.tilt.checked = this.hooks.getTilt();
      this.setFilter(this.filter);
    } else {
      this.hooks.setLook({ filter: 0, vignette: 0, letterbox: false });
      this.hooks.exit();
    }
  }

  /** Tab: tuck the panel out of the way (or bring it back) */
  tuck() {
    this.panel.classList.toggle('tucked');
  }

  /** the photo was taken: say so on the button for a moment */
  saved() {
    this.shot.textContent = 'Saved ✓';
    clearTimeout(this.savedT);
    this.savedT = window.setTimeout(() => { this.shot.textContent = 'Take photo'; }, 1400);
  }

  setFilter(i: number) {
    this.filter = Math.max(0, Math.min(FILTERS.length - 1, i));
    this.chips.forEach((c, k) => c.classList.toggle('on', k === this.filter));
    this.apply();
  }

  private apply() {
    if (this.active) this.hooks.setLook({ filter: this.filter, vignette: this.vignette, letterbox: this.letterbox });
  }
}
