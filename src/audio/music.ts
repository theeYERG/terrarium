// Generative ambient music and the sounds of island life, made live with WebAudio (no audio files).
// A soft pad plays a slow chord progression, a bell-like melody wanders over it and a low note
// anchors each chord, all through a gentle echo. The key and the mood follow the season, the time
// of day and the weather: brighter by day and in summer, sparser and in a minor key at night, in
// autumn and winter and in the rain. Birds sing by day, crickets chirp on warm nights and an owl
// calls now and then; placing blocks plays notes that fit whatever the music is doing.

export interface Mood {
  /** 0 night .. 1 day */
  day: number;
  /** 0 spring .. 3 winter */
  season: number;
  /** 0..1: how hard it's raining (or snowing) where the camera is */
  rain: number;
  /** 0..1: how stormy it is */
  storm: number;
  /** 0 meadow, 1 desert, 2 tundra, 3 volcanic, 4 tropical */
  biome: number;
}

/** seconds per beat (75 beats a minute); a chord lasts eight beats */
const BEAT = 0.8;
/** the tonic of each season's key (MIDI note, melody octave): spring D, summer F, autumn A, winter E */
const KEYS = [62, 65, 57, 64];
const MAJOR_PENTA = [0, 2, 4, 7, 9];
const MINOR_PENTA = [0, 3, 5, 7, 10];
/** chord progressions as [root in semitones above the tonic, minor?] */
const MAJOR_PROGS: [number, boolean][][] = [
  [[0, false], [7, false], [9, true], [5, false]],
  [[0, false], [5, false], [9, true], [7, false]],
  [[9, true], [5, false], [0, false], [7, false]],
  [[0, false], [9, true], [5, false], [7, false]],
];
const MINOR_PROGS: [number, boolean][][] = [
  [[0, true], [8, false], [3, false], [10, false]],
  [[0, true], [5, true], [8, false], [7, true]],
  [[0, true], [10, false], [8, false], [10, false]],
];

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

export class Music {
  private ctx: AudioContext;
  /** the music itself (the on / off switch turns this down) */
  private bus: GainNode;
  private padFilter: BiquadFilterNode;
  private echoIn: GainNode;
  /** life sounds (birds, crickets) go straight out, not through the music switch */
  private life: GainNode;
  enabled = localStorage.getItem('terrarium-music') !== '0';
  private next = 0;
  private step = 0;
  private prog: [number, boolean][] = MAJOR_PROGS[0];
  private chordIdx = 0;
  private key = KEYS[0];
  private minor = false;
  private melody = 7;
  private mood: Mood = { day: 1, season: 0, rain: 0, storm: 0, biome: 0 };
  private birdT = 2;
  private cricketT = 1;
  private owlT = 30;
  /** notes played so far (read by the tests) */
  notes = 0;
  /** bird songs and cricket chirps so far (read by the tests) */
  calls = 0;

  constructor(ctx: AudioContext, out: GainNode) {
    this.ctx = ctx;
    this.bus = ctx.createGain();
    this.bus.gain.value = this.enabled ? 0.55 : 0;
    this.bus.connect(out);
    // a soft, warm echo shared by everything: two delays feeding back through low-pass filters
    this.echoIn = ctx.createGain();
    this.echoIn.gain.value = 0.42;
    const d1 = ctx.createDelay(2), d2 = ctx.createDelay(2);
    d1.delayTime.value = BEAT * 0.75;
    d2.delayTime.value = BEAT * 0.33;
    const fb1 = ctx.createGain(), fb2 = ctx.createGain();
    fb1.gain.value = 0.4;
    fb2.gain.value = 0.22;
    const lp1 = ctx.createBiquadFilter(), lp2 = ctx.createBiquadFilter();
    lp1.type = lp2.type = 'lowpass';
    lp1.frequency.value = 2200;
    lp2.frequency.value = 3200;
    this.echoIn.connect(d1).connect(lp1).connect(fb1).connect(d1);
    this.echoIn.connect(d2).connect(lp2).connect(fb2).connect(d2);
    lp1.connect(this.bus);
    lp2.connect(this.bus);
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = 'lowpass';
    this.padFilter.frequency.value = 1200;
    this.padFilter.Q.value = 0.4;
    this.padFilter.connect(this.bus);
    this.padFilter.connect(this.echoIn);
    this.life = ctx.createGain();
    this.life.gain.value = 1;
    this.life.connect(out);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    localStorage.setItem('terrarium-music', on ? '1' : '0');
    this.bus.gain.setTargetAtTime(on ? 0.55 : 0, this.ctx.currentTime, 0.6);
    if (on) this.next = 0;
  }

  /** the scale the music is in right now, as MIDI notes over two octaves from the tonic */
  private scale(): number[] {
    const steps = this.minor ? MINOR_PENTA : MAJOR_PENTA;
    const out: number[] = [];
    for (let o = 0; o < 2; o++) for (const s of steps) out.push(this.key + o * 12 + s);
    out.push(this.key + 24);
    return out;
  }

  /** called every frame */
  update(dt: number, mood: Mood) {
    this.mood = mood;
    const ctx = this.ctx;
    if (ctx.state !== 'running') return;
    // the key and mode follow the season and the mood (they change at the next chord)
    this.lifeSounds(dt, mood);
    if (!this.enabled) return;
    const now = ctx.currentTime;
    if (this.next < now) { this.next = now + 0.15; this.step = 0; }
    while (this.next < now + 0.3) {
      this.half(this.next);
      this.next += BEAT / 2;
      this.step++;
    }
    // darker and softer at night and in the rain
    const bright = 500 + 1300 * mood.day * (1 - 0.5 * Math.max(mood.rain, mood.storm));
    this.padFilter.frequency.setTargetAtTime(bright, now, 2);
  }

  /** one half beat */
  private half(t: number) {
    const m = this.mood, rng = Math.random;
    const inChord = this.step % 16;
    if (inChord === 0) this.nextChord(t);
    // the melody: sparse, sparser at night and in the rain, never on top of the chord change
    const night = 1 - m.day;
    const busy = (0.5 - 0.25 * night - 0.2 * Math.max(m.rain, m.storm)) * (m.season === 3 ? 0.7 : 1);
    const onBeat = this.step % 2 === 0;
    if (inChord !== 0 && rng() < (onBeat ? busy : busy * 0.25)) {
      const sc = this.scale();
      // wander up or down the scale, drifting back toward the middle
      const mid = sc.length / 2;
      const dir = rng() < 0.5 + (mid - this.melody) * 0.06 ? 1 : -1;
      this.melody = Math.max(0, Math.min(sc.length - 1, this.melody + dir * (rng() < 0.7 ? 1 : 2)));
      const lift = m.season === 3 ? 12 : 0; // winter: little glassy bells up high
      this.bell(t, hz(sc[this.melody] + lift), 0.05 * (0.75 + 0.25 * m.day), 1.6 + rng() * 1.4, m.season === 3);
    }
  }

  private nextChord(t: number) {
    const m = this.mood, rng = Math.random;
    // a new key / mode only at the start of a progression
    if (this.chordIdx % 4 === 0) {
      this.key = KEYS[m.season] ?? KEYS[0];
      this.minor = m.season >= 2 || m.day < 0.35 || m.storm > 0.5;
      const progs = this.minor ? MINOR_PROGS : MAJOR_PROGS;
      this.prog = progs[Math.floor(rng() * progs.length)];
    }
    const [root, minor] = this.prog[this.chordIdx % 4];
    this.chordIdx++;
    const len = BEAT * 8;
    // the pad, an octave below the melody: root, third, fifth and a colour note
    const base = this.key - 12 + root;
    const voices = minor ? [0, 3, 7, 10] : [0, 4, 7, 14];
    for (const v of voices) this.pad(t, hz(base + v), len);
    // a low note under it
    this.bassNote(t, hz(this.key - 24 + root), len);
  }

  private pad(t: number, f: number, len: number) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.016, t + 2.4);
    g.gain.setValueAtTime(0.016, t + len - 0.4);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len + 2.6);
    g.connect(this.padFilter);
    for (const [type, cents] of [['sine', -6], ['triangle', 5]] as [OscillatorType, number][]) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f;
      o.detune.value = cents;
      o.connect(g);
      o.start(t);
      o.stop(t + len + 2.7);
    }
    this.notes++;
  }

  private bassNote(t: number, f: number, len: number) {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = f;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.07, t + 0.5);
    g.gain.exponentialRampToValueAtTime(0.0001, t + len * 0.8);
    o.connect(g).connect(this.bus);
    o.start(t);
    o.stop(t + len);
  }

  /** a soft bell / kalimba note: a few sine partials that ring out */
  private bell(t: number, f: number, gain: number, decay: number, glassy = false, dest?: AudioNode) {
    const ctx = this.ctx;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
    const to = dest ?? this.bus;
    g.connect(to);
    if (to === this.bus) g.connect(this.echoIn);
    const partials: [number, number][] = glassy ? [[1, 1], [2.01, 0.35], [4.2, 0.12]] : [[1, 1], [2, 0.22], [3.01, 0.07]];
    for (const [mul, amp] of partials) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f * mul;
      const pg = ctx.createGain();
      pg.gain.value = amp;
      o.connect(pg).connect(g);
      o.start(t);
      o.stop(t + decay + 0.05);
    }
    this.notes++;
  }

  /** placing something: a soft note that fits the music (rounder and dropping for liquids) */
  pluck(liquid: boolean) {
    const sc = this.scale();
    const f = hz(sc[Math.floor(Math.random() * 8) + 2]);
    const t = this.ctx.currentTime;
    if (liquid) {
      const o = this.ctx.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(f * 2, t);
      o.frequency.exponentialRampToValueAtTime(f, t + 0.12);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.045, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g).connect(this.life);
      o.start(t);
      o.stop(t + 0.35);
    } else {
      this.bell(t, f, 0.045, 0.7, false, this.life);
    }
  }

  /** a discovery: a little rising arpeggio */
  chime() {
    const sc = this.scale();
    const t = this.ctx.currentTime + 0.02;
    [0, 2, 4, 5].forEach((k, n) => this.bell(t + n * 0.11, hz(sc[k] + 12), 0.05, 1.6, true, this.life));
  }

  // ───────────────────────── island life ─────────────────────────

  private lifeSounds(dt: number, m: Mood) {
    const wet = Math.max(m.rain, m.storm);
    // birdsong by day: none on the tundra or in the rain, little in winter and on the barren islands
    const birdy = m.biome === 2 ? 0 : (m.biome === 1 || m.biome === 3 ? 0.35 : 1) * (m.season === 3 ? 0.3 : 1);
    this.birdT -= dt * birdy * smooth(0.55, 0.85, m.day) * (1 - smooth(0.05, 0.3, wet));
    if (this.birdT <= 0) {
      this.birdT = 3 + Math.random() * 7;
      if (m.biome === 4 && Math.random() < 0.4) this.whistle(); else this.warble();
    }
    // crickets on warm, dry nights
    const crickety = m.biome === 2 || m.season === 3 ? 0 : smooth(0.6, 0.85, 1 - m.day) * (1 - smooth(0.05, 0.3, wet));
    if (crickety > 0) {
      this.cricketT -= dt;
      if (this.cricketT <= 0) {
        this.cricketT = 0.55 + Math.random() * 0.5;
        this.cricket(crickety);
      }
    }
    // an owl, now and then, on meadow and tundra nights
    if ((m.biome === 0 || m.biome === 2) && m.day < 0.2 && wet < 0.1) {
      this.owlT -= dt;
      if (this.owlT <= 0) { this.owlT = 25 + Math.random() * 40; this.owl(); }
    }
  }

  private voice(t: number, f0: number, f1: number, dur: number, gain: number, pan: number, type: OscillatorType = 'sine') {
    const ctx = this.ctx;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + Math.min(0.02, dur * 0.3));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    o.connect(g).connect(p).connect(this.life);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** a songbird: a quick run of chirps */
  private warble() {
    const t0 = this.ctx.currentTime + 0.05, rng = Math.random;
    const pan = (rng() - 0.5) * 1.4, base = 2600 + rng() * 1800, n = 3 + Math.floor(rng() * 5);
    let t = t0;
    for (let k = 0; k < n; k++) {
      const f = base * (0.85 + rng() * 0.35), up = rng() < 0.6;
      const dur = 0.05 + rng() * 0.06;
      this.voice(t, f, up ? f * 1.35 : f * 0.72, dur, 0.011 + rng() * 0.008, pan);
      t += dur + 0.03 + rng() * 0.07;
    }
    this.calls++;
  }

  /** a tropical bird: two clear whistled notes, the second lower */
  private whistle() {
    const t = this.ctx.currentTime + 0.05, rng = Math.random;
    const pan = (rng() - 0.5) * 1.4, f = 1500 + rng() * 700;
    this.voice(t, f, f * 1.06, 0.22, 0.014, pan);
    this.voice(t + 0.3, f * 0.8, f * 0.74, 0.32, 0.013, pan);
    this.calls++;
  }

  /** a cricket: three quick high pulses */
  private cricket(level: number) {
    const t = this.ctx.currentTime + 0.02, rng = Math.random;
    const f = 4300 + rng() * 500, pan = (rng() - 0.5) * 1.6;
    for (let k = 0; k < 3; k++) this.voice(t + k * 0.045, f, f * 0.98, 0.022, 0.006 * level, pan);
    this.calls++;
  }

  /** an owl: hoo... hoo-hoooo */
  private owl() {
    const t = this.ctx.currentTime + 0.05;
    const pan = (Math.random() - 0.5);
    this.voice(t, 410, 380, 0.45, 0.03, pan);
    this.voice(t + 0.75, 400, 385, 0.25, 0.025, pan);
    this.voice(t + 1.05, 405, 360, 0.7, 0.03, pan);
    this.calls++;
  }
}

function smooth(a: number, b: number, x: number) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
