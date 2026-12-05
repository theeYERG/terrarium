// Soft procedural sound effects with WebAudio (no audio files). Nothing plays until the
// first user click starts the AudioContext. Mute state is remembered.
// The weather adds a rain bed, a gusting wind bed and thunder that arrives after the flash.
// The music (and the birds, crickets and owls) live in music.ts.

import { Music, type Mood } from './music.ts';

export class Sound {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private ambience: GainNode | null = null;
  private fireGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private tornadoGain: GainNode | null = null;
  private rumbleGain: GainNode | null = null;
  private rainAmt = 0;
  private music: Music | null = null;
  private lastPlay: Record<string, number> = {};
  muted = localStorage.getItem('terrarium-muted') === '1';

  /** Call from a user gesture. */
  start() {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.7;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    this.master.connect(comp).connect(ctx.destination);
    // 2 s of white noise, reused by every effect
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;
    this.startAmbience();
    this.music = new Music(ctx, this.master);
  }

  setMuted(m: boolean) {
    this.muted = m;
    localStorage.setItem('terrarium-muted', m ? '1' : '0');
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.7, this.ctx.currentTime, 0.05);
  }

  private noise(dur: number, filterType: BiquadFilterType, freq: number, q: number, gain: number, attack = 0.005, freqEnd?: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = filterType;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    if (freqEnd) f.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = 'sine', freqEnd?: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    if (freqEnd) o.frequency.exponentialRampToValueAtTime(freqEnd, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private ok(key: string, gapMs: number) {
    if (!this.ctx || this.muted) return false;
    const now = performance.now();
    if (now - (this.lastPlay[key] ?? 0) < gapMs) return false;
    this.lastPlay[key] = now;
    return true;
  }

  place(liquid: boolean) {
    // a soft note in the music's key (when the music is on)
    if (this.music?.enabled && this.ok('pluck', 150)) this.music.pluck(liquid);
    if (!this.ok('place', 70)) return;
    if (liquid) this.tone(520 + Math.random() * 200, 0.12, 0.06, 'sine', 260);
    else {
      this.noise(0.07, 'bandpass', 900 + Math.random() * 500, 1.2, 0.18);
      this.tone(180 + Math.random() * 40, 0.08, 0.05, 'triangle');
    }
  }

  dig() {
    if (!this.ok('dig', 80)) return;
    this.noise(0.12, 'lowpass', 700 + Math.random() * 300, 0.7, 0.22);
  }

  heat() {
    if (!this.ok('heat', 120)) return;
    this.noise(0.25, 'bandpass', 2400, 0.6, 0.03);
  }

  cool() {
    if (!this.ok('cool', 120)) return;
    this.noise(0.25, 'highpass', 5000, 0.5, 0.025);
  }

  boom(size: number, distance: number) {
    if (!this.ok('boom', 60)) return;
    const v = Math.min(1, (0.6 + size * 0.08) * Math.max(0.25, 1 - distance / 400));
    this.noise(1.4 + size * 0.1, 'lowpass', 1800, 0.8, 0.55 * v, 0.004, 90);
    this.tone(70, 0.9, 0.5 * v, 'sine', 32);
  }

  sizzle() {
    if (!this.ok('sizzle', 140)) return;
    this.noise(0.6, 'highpass', 3200, 0.7, 0.08);
  }

  splash() {
    if (!this.ok('splash', 100)) return;
    this.noise(0.25, 'bandpass', 1200, 1, 0.08, 0.005, 500);
  }

  /** a firework rocket whistling up */
  launch() {
    if (!this.ok('launch', 90)) return;
    this.tone(500 + Math.random() * 200, 0.9, 0.025, 'sine', 1900 + Math.random() * 500);
    this.noise(0.5, 'highpass', 4000, 0.5, 0.04);
  }

  /** a shell bursting: a soft thump and a crackle */
  firework(distance: number) {
    if (!this.ok('firework', 70)) return;
    const v = Math.max(0.25, 1 - distance / 420);
    this.tone(110 + Math.random() * 30, 0.5, 0.22 * v, 'sine', 45);
    this.noise(0.35, 'lowpass', 1400, 0.7, 0.3 * v, 0.003, 200);
    if (this.ctx) {
      const at = this.ctx.currentTime;
      // a few delayed crackles
      for (let i = 0; i < 4; i++) {
        setTimeout(() => { if (this.ctx && this.ctx.currentTime - at < 2) this.noise(0.05, 'highpass', 3500 + Math.random() * 2000, 0.8, 0.08 * v); }, 350 + i * 90 + Math.random() * 120);
      }
    }
  }

  click() {
    if (!this.ok('click', 30)) return;
    this.tone(1400, 0.04, 0.035, 'sine', 900);
  }

  /** Called each frame with the amount of fire on the island. */
  setFire(amount: number) {
    if (!this.ctx || !this.fireGain) return;
    const target = Math.min(0.16, amount / 1500);
    this.fireGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.4);
    if (amount > 5 && Math.random() < Math.min(0.5, amount / 400) && this.ok('crackle', 40)) {
      this.noise(0.03, 'highpass', 2500 + Math.random() * 3000, 1, 0.05 + Math.random() * 0.05);
    }
  }

  private startAmbience() {
    const ctx = this.ctx!;
    // breeze: slowly swept band-passed noise
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 400;
    f.Q.value = 0.6;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0.07;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 220;
    lfo.connect(lfoGain).connect(f.frequency);
    const g = ctx.createGain();
    g.gain.value = 0.035;
    src.connect(f).connect(g).connect(this.master!);
    // distant waterfall rumble
    const w = ctx.createBiquadFilter();
    w.type = 'lowpass';
    w.frequency.value = 650;
    const wg = ctx.createGain();
    wg.gain.value = 0.03;
    src.connect(w).connect(wg).connect(this.master!);
    // fire roar bed (volume follows the amount of fire)
    const ff = ctx.createBiquadFilter();
    ff.type = 'lowpass';
    ff.frequency.value = 300;
    this.fireGain = ctx.createGain();
    this.fireGain.gain.value = 0;
    src.connect(ff).connect(this.fireGain).connect(this.master!);
    // rain: hiss plus a softer low patter layer (volume follows the rain at the camera)
    const rh = ctx.createBiquadFilter();
    rh.type = 'highpass';
    rh.frequency.value = 1100;
    const rl = ctx.createBiquadFilter();
    rl.type = 'lowpass';
    rl.frequency.value = 7000;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    src.connect(rh).connect(rl).connect(this.rainGain).connect(this.master!);
    // wind: low band-passed noise, swept and gusting on its own slow LFOs
    const wf = ctx.createBiquadFilter();
    wf.type = 'bandpass';
    wf.frequency.value = 260;
    wf.Q.value = 1.4;
    const wl = ctx.createOscillator();
    wl.frequency.value = 0.13;
    const wlg = ctx.createGain();
    wlg.gain.value = 140;
    wl.connect(wlg).connect(wf.frequency);
    const gust = ctx.createGain();
    gust.gain.value = 0.7;
    const gl = ctx.createOscillator();
    gl.frequency.value = 0.09;
    const glg = ctx.createGain();
    glg.gain.value = 0.3;
    gl.connect(glg).connect(gust.gain);
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    src.connect(wf).connect(gust).connect(this.windGain).connect(this.master!);
    // a tornado's roar: band-passed noise swept quickly up and down
    const tf = ctx.createBiquadFilter();
    tf.type = 'bandpass';
    tf.frequency.value = 520;
    tf.Q.value = 0.9;
    const tl = ctx.createOscillator();
    tl.frequency.value = 0.8;
    const tlg = ctx.createGain();
    tlg.gain.value = 260;
    tl.connect(tlg).connect(tf.frequency);
    this.tornadoGain = ctx.createGain();
    this.tornadoGain.gain.value = 0;
    src.connect(tf).connect(this.tornadoGain).connect(this.master!);
    // the ground rumbling (earthquakes, volcanoes): very low noise
    const rf = ctx.createBiquadFilter();
    rf.type = 'lowpass';
    rf.frequency.value = 110;
    rf.Q.value = 1.2;
    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = 0;
    src.connect(rf).connect(this.rumbleGain).connect(this.master!);
    tl.start();
    src.start();
    lfo.start();
    wl.start();
    gl.start();
    this.ambience = g;
  }

  /** Called each frame: how loud the twisters roar and the ground rumbles (0..1 each). */
  setPowers(tornado: number, rumble: number) {
    if (!this.ctx || !this.tornadoGain || !this.rumbleGain) return;
    const t = this.ctx.currentTime;
    this.tornadoGain.gain.setTargetAtTime(Math.min(0.32, tornado * 0.32), t, 0.3);
    this.rumbleGain.gain.setTargetAtTime(Math.min(0.7, rumble * 0.7), t, 0.15);
  }

  /** a meteor screaming in for `seconds` (the boom comes with the impact) */
  meteor(seconds: number) {
    if (!this.ok('meteor', 300)) return;
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.1;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    f.frequency.setValueAtTime(2600, t);
    f.frequency.exponentialRampToValueAtTime(240, t + seconds);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.24, t + seconds * 0.95);
    g.gain.exponentialRampToValueAtTime(0.0001, t + seconds + 0.25);
    src.connect(f).connect(g).connect(this.master!);
    src.start(t);
    src.stop(t + seconds + 0.3);
  }

  /** the Sculpt brush: a soft earthy scrape (lower for digging down) */
  sculpt(lower: boolean) {
    if (!this.ok('sculpt', 110)) return;
    this.noise(0.14, 'lowpass', lower ? 300 : 480, 0.9, 0.07);
    this.tone(lower ? 80 : 100, 0.15, 0.04, 'sine', lower ? 55 : 130);
  }

  /** the Grow brush: a little sparkle */
  grow() {
    if (!this.ok('grow', 160)) return;
    this.tone(1100 + Math.random() * 500, 0.24, 0.028, 'sine', 1700 + Math.random() * 400);
  }

  /** Called each frame: how hard it's raining where the camera is (0..1) and the wind speed. */
  setWeather(rain: number, wind: number) {
    if (!this.ctx || !this.rainGain || !this.windGain) return;
    const t = this.ctx.currentTime;
    this.rainAmt = rain;
    this.rainGain.gain.setTargetAtTime(rain * 0.11, t, 0.6);
    this.windGain.gain.setTargetAtTime(Math.min(0.14, Math.max(0, wind - 1) * 0.016), t, 0.8);
    // a few individual drops on leaves and puddles
    if (rain > 0.15 && Math.random() < rain * 0.5 && this.ok('drop', 25)) {
      this.noise(0.04, 'bandpass', 1800 + Math.random() * 2600, 2, 0.02 + Math.random() * 0.03 * this.rainAmt);
    }
  }

  /** a lightning strike `distance` blocks away: a sharp crack (close) then a long rumble */
  thunder(distance: number) {
    if (!this.ok('thunder', 150)) return;
    const v = Math.max(0.2, 1 - distance / 500);
    const delay = Math.max(0.12, distance / 220) * 1000;
    setTimeout(() => {
      if (!this.ctx || this.muted) return;
      if (distance < 160) this.noise(0.35, 'highpass', 1600, 0.6, 0.32 * v * v, 0.002, 500);
      this.noise(3.6 + Math.random(), 'lowpass', 520, 0.7, 0.5 * v, 0.06, 55);
      this.tone(48 + Math.random() * 12, 2.6, 0.3 * v, 'sine', 28);
      // a second roll a moment later
      setTimeout(() => { if (this.ctx && !this.muted) this.noise(2.4, 'lowpass', 300, 0.8, 0.25 * v, 0.3, 50); }, 500 + Math.random() * 600);
    }, delay);
  }

  /** an animal call `distance` blocks away: a sheep's bleat, a duck's quack or a penguin's squawk */
  animal(kind: number, distance: number) {
    const v = Math.max(0, 1 - distance / 130);
    if (v < 0.06 || !this.ok('animal' + kind, 400)) return;
    const ctx = this.ctx!, t0 = ctx.currentTime;
    const voice = (f0: number, f1: number, dur: number, type: OscillatorType, band: number, q: number, gain: number, vib: number, at = 0) => {
      const t = t0 + at;
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 6.5 + Math.random() * 2;
      const lg = ctx.createGain();
      lg.gain.value = vib;
      lfo.connect(lg).connect(o.frequency);
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = band;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(f).connect(g).connect(this.master!);
      o.start(t); lfo.start(t);
      o.stop(t + dur + 0.05); lfo.stop(t + dur + 0.05);
    };
    const p = 0.9 + Math.random() * 0.25;
    if (kind === 0) voice(290 * p, 240 * p, 0.6, 'sawtooth', 950, 1.6, 0.05 * v, 14);
    else if (kind === 1) {
      voice(230 * p, 190 * p, 0.13, 'square', 1250, 3, 0.035 * v, 0);
      voice(240 * p, 180 * p, 0.15, 'square', 1250, 3, 0.03 * v, 0, 0.19);
    } else if (kind === 3) voice(520 * p, 360 * p, 0.32, 'sawtooth', 1500, 2.2, 0.03 * v, 22);
  }

  setDay(day: number) {
    if (this.ambience && this.ctx) this.ambience.gain.setTargetAtTime(0.02 + 0.025 * day, this.ctx.currentTime, 1);
  }

  /** the music is switched on (remembered in this browser) */
  get musicOn(): boolean {
    return this.music ? this.music.enabled : localStorage.getItem('terrarium-music') !== '0';
  }
  setMusic(on: boolean) {
    if (this.music) this.music.setEnabled(on);
    else localStorage.setItem('terrarium-music', on ? '1' : '0');
  }
  /** every frame: the music, the birds and the crickets follow the time of day, the season and the weather */
  updateMusic(dt: number, mood: Mood) {
    if (this.music && !this.muted) this.music.update(dt, mood);
  }
  /** a discovery: a little rising chime */
  chime() {
    if (this.music && !this.muted) this.music.chime();
  }
  /** notes played and animal calls heard so far (for the tests) */
  get musicStats() {
    return { notes: this.music?.notes ?? 0, calls: this.music?.calls ?? 0, on: this.musicOn, running: this.ctx?.state === 'running' };
  }
}
