/*
 * BLOCK RUSH audio engine.
 * Everything is synthesized with the Web Audio API: no files, no dependencies.
 *
 *   sfx voices ─┐
 *               ├─> sfxBus ──┐
 *   music players -> musicBus ┴─> compressor/limiter ─> master ─> destination
 *
 * Music is an original procedural chiptune sequencer (2 pulse leads, triangle bass,
 * noise drums) driven by a lookahead scheduler (25 ms timer, 120 ms window on the
 * AudioContext clock) so timing never drifts with frame drops. If the timer falls
 * behind (background tab, long GC), the missed steps are skipped, never burst-played.
 */
import type { BgmId } from '../../../shared/tiles.ts';

export type Sfx =
  | 'jump' | 'airjump' | 'land' | 'pad' | 'die' | 'respawn' | 'checkpoint' | 'finish' | 'win'
  | 'count' | 'go' | 'tick' | 'click' | 'hover' | 'coin' | 'buy' | 'error' | 'chat' | 'join'
  | 'leave' | 'ready' | 'place' | 'erase' | 'undo' | 'levelup' | 'open'
  | 'dash' | 'break' | 'crumble' | 'switch' | 'orb' | 'portal' | 'boost' | 'draft';
export type MusicId = BgmId | 'menu' | 'results';

interface Volumes { master: number; sfx: number; music: number }

// ───────────────────────────── low-level synthesis ─────────────────────────────

type Wave = 'sine' | 'triangle' | 'square' | 'sawtooth' | 'p12' | 'p25' | 'p50';
const DUTY: Record<string, number> = { p12: 0.125, p25: 0.25, p50: 0.5 };

const waveCache = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>();
const noiseCache = new WeakMap<BaseAudioContext, AudioBuffer>();

/** Band-limited pulse wave with the given duty cycle (Fourier series of a centred pulse). */
function pulseWave(ctx: BaseAudioContext, key: string): PeriodicWave {
  let m = waveCache.get(ctx);
  if (!m) { m = new Map(); waveCache.set(ctx, m); }
  let w = m.get(key);
  if (!w) {
    const duty = DUTY[key] ?? 0.5;
    const N = 64;
    const real = new Float32Array(N);
    const imag = new Float32Array(N);
    for (let n = 1; n < N; n++) real[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * duty);
    w = ctx.createPeriodicWave(real, imag);
    m.set(key, w);
  }
  return w;
}

function setWave(ctx: BaseAudioContext, osc: OscillatorNode, w: Wave): void {
  if (w in DUTY) osc.setPeriodicWave(pulseWave(ctx, w));
  else osc.type = w as OscillatorType;
}

function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 2), ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    noiseCache.set(ctx, b);
  }
  return b;
}

const midi = (m: number): number => 440 * 2 ** ((m - 69) / 12);
const SILENT = 0.0008; // ~ -62 dB, end point of exponential decays

/** Synthesis context: where/when to play, plus pitch multiplier (freq ×p, time ÷p). */
interface Synth { ctx: BaseAudioContext; out: AudioNode; t: number; p: number }

interface ToneOpts {
  w: Wave; f: number; f2?: number; sd?: number; lin?: boolean;
  at?: number; d: number; v: number; a?: number; h?: number;
  lp?: number; vib?: [rate: number, cents: number];
}

/** One-shot oscillator voice: 0 → v (attack a) → hold h → exponential decay to silence at d. */
function tone(s: Synth, o: ToneOpts): void {
  const { ctx } = s;
  const R = 1 / s.p;
  const t0 = s.t + (o.at ?? 0) * R;
  const a = Math.max(0.0015, (o.a ?? 0.004) * R);
  const h = (o.h ?? 0) * R;
  const end = t0 + Math.max(o.d * R, a + h + 0.01);
  const osc = ctx.createOscillator();
  setWave(ctx, osc, o.w);
  const f = o.f * s.p;
  osc.frequency.setValueAtTime(f, t0);
  if (o.f2 !== undefined) {
    const f2 = o.f2 * s.p;
    const st = t0 + (o.sd ?? o.d) * R;
    if (o.lin) osc.frequency.linearRampToValueAtTime(f2, st);
    else osc.frequency.exponentialRampToValueAtTime(f2, st);
  }
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(o.v, t0 + a);
  if (h > 0) g.gain.setValueAtTime(o.v, t0 + a + h);
  g.gain.exponentialRampToValueAtTime(SILENT, end);
  let node: AudioNode = osc;
  if (o.lp) {
    const fl = ctx.createBiquadFilter();
    fl.type = 'lowpass';
    fl.frequency.value = o.lp;
    osc.connect(fl);
    node = fl;
  }
  node.connect(g);
  g.connect(s.out);
  if (o.vib) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = o.vib[0];
    const lg = ctx.createGain();
    lg.gain.value = f * (2 ** (o.vib[1] / 1200) - 1);
    lfo.connect(lg);
    lg.connect(osc.frequency);
    lfo.start(t0);
    lfo.stop(end + 0.02);
  }
  osc.start(t0);
  osc.stop(end + 0.02);
}

interface NoiseOpts {
  type: BiquadFilterType; f: number; f2?: number; q?: number;
  at?: number; d: number; v: number; a?: number; h?: number;
}

/** Filtered white-noise burst with the same envelope shape as tone(). */
function noise(s: Synth, o: NoiseOpts): void {
  const { ctx } = s;
  const R = 1 / s.p;
  const t0 = s.t + (o.at ?? 0) * R;
  const a = Math.max(0.0015, (o.a ?? 0.003) * R);
  const h = (o.h ?? 0) * R;
  const end = t0 + Math.max(o.d * R, a + h + 0.01);
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  const fl = ctx.createBiquadFilter();
  fl.type = o.type;
  fl.Q.value = o.q ?? 0.8;
  fl.frequency.setValueAtTime(o.f * s.p, t0);
  if (o.f2 !== undefined) fl.frequency.exponentialRampToValueAtTime(o.f2 * s.p, end);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(o.v, t0 + a);
  if (h > 0) g.gain.setValueAtTime(o.v, t0 + a + h);
  g.gain.exponentialRampToValueAtTime(SILENT, end);
  src.connect(fl);
  fl.connect(g);
  g.connect(s.out);
  src.start(t0, Math.random() * 1.5);
  src.stop(end + 0.02);
}

// ───────────────────────────────── SFX bank ─────────────────────────────────

type SfxDef = [len: number, fn: (s: Synth) => void];

const SFX: Record<Sfx, SfxDef> = {
  jump: [0.14, (s) => {
    tone(s, { w: 'p25', f: 250, f2: 640, sd: 0.09, d: 0.12, v: 0.17, a: 0.003 });
    tone(s, { w: 'triangle', f: 125, f2: 320, d: 0.08, v: 0.2 });
  }],
  airjump: [0.16, (s) => {
    tone(s, { w: 'p12', f: 520, f2: 1180, sd: 0.1, d: 0.13, v: 0.12 });
    tone(s, { w: 'sine', f: 1040, f2: 2000, at: 0.02, d: 0.09, v: 0.06 });
    noise(s, { type: 'highpass', f: 4000, d: 0.1, v: 0.07, a: 0.012 });
  }],
  land: [0.14, (s) => {
    noise(s, { type: 'lowpass', f: 1200, f2: 250, d: 0.1, v: 0.32, a: 0.002 });
    tone(s, { w: 'sine', f: 150, f2: 55, d: 0.11, v: 0.42, a: 0.002 });
  }],
  pad: [0.32, (s) => {
    tone(s, { w: 'triangle', f: 160, f2: 760, sd: 0.2, d: 0.28, v: 0.32, a: 0.003, vib: [22, 60] });
    tone(s, { w: 'p25', f: 320, f2: 1500, sd: 0.16, d: 0.18, v: 0.08 });
    noise(s, { type: 'bandpass', f: 900, f2: 3000, q: 2, d: 0.06, v: 0.1 });
  }],
  die: [0.42, (s) => {
    noise(s, { type: 'bandpass', f: 2400, f2: 180, q: 0.9, d: 0.34, v: 0.55, a: 0.002 });
    tone(s, { w: 'square', f: 420, f2: 55, d: 0.28, v: 0.12, lp: 2200 });
    tone(s, { w: 'sine', f: 110, f2: 38, at: 0.01, d: 0.2, v: 0.5 });
  }],
  respawn: [0.4, (s) => {
    [88, 91, 95, 100].forEach((m, i) => {
      tone(s, { w: 'triangle', f: midi(m), at: i * 0.045, d: 0.2, v: 0.09 });
      tone(s, { w: 'sine', f: midi(m + 12), at: i * 0.045 + 0.01, d: 0.12, v: 0.03 });
    });
  }],
  checkpoint: [0.48, (s) => {
    tone(s, { w: 'p25', f: midi(76), d: 0.16, h: 0.05, v: 0.13 });
    tone(s, { w: 'p25', f: midi(83), at: 0.09, d: 0.36, h: 0.08, v: 0.13 });
    tone(s, { w: 'triangle', f: midi(64), d: 0.3, v: 0.14 });
    tone(s, { w: 'sine', f: midi(95), at: 0.1, d: 0.25, v: 0.035 });
  }],
  finish: [0.95, (s) => {
    [72, 76, 79, 84].forEach((m, i) => tone(s, { w: 'p25', f: midi(m), at: i * 0.07, d: 0.18, h: 0.04, v: 0.12 }));
    tone(s, { w: 'p50', f: midi(84), at: 0.3, d: 0.55, h: 0.15, v: 0.09, vib: [6, 18] });
    tone(s, { w: 'p25', f: midi(88), at: 0.3, d: 0.55, h: 0.15, v: 0.07 });
    tone(s, { w: 'triangle', f: midi(48), d: 0.25, h: 0.08, v: 0.2 });
    tone(s, { w: 'triangle', f: midi(60), at: 0.3, d: 0.6, h: 0.2, v: 0.2 });
    tone(s, { w: 'sine', f: midi(96), at: 0.34, d: 0.18, v: 0.05 });
    tone(s, { w: 'sine', f: midi(100), at: 0.42, d: 0.18, v: 0.05 });
    tone(s, { w: 'sine', f: midi(103), at: 0.5, d: 0.25, v: 0.045 });
  }],
  win: [1.65, (s) => {
    [67, 72, 76, 79].forEach((m, i) => tone(s, { w: 'p25', f: midi(m), at: i * 0.065, d: 0.16, h: 0.04, v: 0.12 }));
    for (const m of [84, 79, 76]) tone(s, { w: m === 84 ? 'p25' : 'p50', f: midi(m), at: 0.27, d: 0.32, h: 0.14, v: m === 84 ? 0.1 : 0.05 });
    tone(s, { w: 'p25', f: midi(81), at: 0.62, d: 0.12, h: 0.04, v: 0.11 });
    tone(s, { w: 'p25', f: midi(83), at: 0.72, d: 0.12, h: 0.04, v: 0.11 });
    tone(s, { w: 'p25', f: midi(84), at: 0.82, d: 0.8, h: 0.35, v: 0.12, vib: [5.5, 22] });
    tone(s, { w: 'p50', f: midi(88), at: 0.82, d: 0.8, h: 0.35, v: 0.06 });
    tone(s, { w: 'p50', f: midi(91), at: 0.82, d: 0.8, h: 0.35, v: 0.05 });
    tone(s, { w: 'triangle', f: midi(48), d: 0.26, h: 0.1, v: 0.22 });
    tone(s, { w: 'triangle', f: midi(55), at: 0.27, d: 0.32, h: 0.12, v: 0.22 });
    tone(s, { w: 'triangle', f: midi(53), at: 0.62, d: 0.2, h: 0.06, v: 0.2 });
    tone(s, { w: 'triangle', f: midi(48), at: 0.82, d: 0.8, h: 0.35, v: 0.24 });
    noise(s, { type: 'highpass', f: 6000, at: 0.82, d: 0.4, v: 0.05, a: 0.02 });
    [96, 100, 103, 108].forEach((m, i) => tone(s, { w: 'sine', f: midi(m), at: 0.88 + i * 0.08, d: 0.2, v: 0.04 }));
  }],
  count: [0.18, (s) => {
    tone(s, { w: 'p50', f: midi(69), d: 0.15, h: 0.06, v: 0.14 });
    tone(s, { w: 'triangle', f: midi(57), d: 0.15, h: 0.06, v: 0.14 });
  }],
  go: [0.5, (s) => {
    tone(s, { w: 'p50', f: midi(81), d: 0.46, h: 0.2, v: 0.15 });
    tone(s, { w: 'p25', f: midi(93), d: 0.4, h: 0.15, v: 0.06 });
    tone(s, { w: 'triangle', f: midi(69), d: 0.46, h: 0.2, v: 0.17 });
  }],
  tick: [0.05, (s) => {
    tone(s, { w: 'sine', f: 1900, d: 0.03, v: 0.07, a: 0.001 });
    noise(s, { type: 'highpass', f: 6000, d: 0.015, v: 0.035, a: 0.001 });
  }],
  click: [0.05, (s) => {
    tone(s, { w: 'p12', f: 1400, f2: 900, d: 0.035, v: 0.06, a: 0.001 });
    tone(s, { w: 'sine', f: 700, d: 0.03, v: 0.05, a: 0.001 });
  }],
  hover: [0.03, (s) => {
    tone(s, { w: 'sine', f: 2600, d: 0.02, v: 0.022, a: 0.002 });
  }],
  coin: [0.38, (s) => {
    tone(s, { w: 'p25', f: midi(83), d: 0.075, h: 0.05, v: 0.11 });
    tone(s, { w: 'p25', f: midi(90), at: 0.065, d: 0.3, h: 0.04, v: 0.11 });
  }],
  buy: [0.5, (s) => {
    noise(s, { type: 'highpass', f: 3000, d: 0.08, v: 0.11 });
    noise(s, { type: 'bandpass', f: 5200, q: 1.5, at: 0.06, d: 0.14, v: 0.08 });
    tone(s, { w: 'p25', f: midi(84), d: 0.1, h: 0.03, v: 0.06 });
    tone(s, { w: 'p25', f: midi(91), d: 0.1, h: 0.03, v: 0.05 });
    [96, 100, 103].forEach((m, i) => tone(s, { w: 'sine', f: midi(m), at: 0.1 + i * 0.06, d: 0.22, v: 0.06 }));
  }],
  error: [0.3, (s) => {
    tone(s, { w: 'square', f: 110, d: 0.12, h: 0.07, v: 0.08, lp: 900 });
    tone(s, { w: 'square', f: 104, at: 0.13, d: 0.15, h: 0.08, v: 0.08, lp: 900 });
  }],
  chat: [0.1, (s) => {
    tone(s, { w: 'sine', f: 620, f2: 980, sd: 0.03, d: 0.07, v: 0.11 });
  }],
  join: [0.28, (s) => {
    tone(s, { w: 'p25', f: midi(72), d: 0.1, h: 0.04, v: 0.09 });
    tone(s, { w: 'p25', f: midi(79), at: 0.08, d: 0.19, h: 0.05, v: 0.09 });
  }],
  leave: [0.28, (s) => {
    tone(s, { w: 'p25', f: midi(79), d: 0.1, h: 0.04, v: 0.08 });
    tone(s, { w: 'p25', f: midi(72), at: 0.08, d: 0.19, h: 0.05, v: 0.08 });
  }],
  ready: [0.22, (s) => {
    tone(s, { w: 'p25', f: midi(76), d: 0.06, h: 0.02, v: 0.1 });
    tone(s, { w: 'p25', f: midi(88), at: 0.055, d: 0.15, h: 0.03, v: 0.1 });
    tone(s, { w: 'triangle', f: midi(64), d: 0.15, v: 0.09 });
  }],
  place: [0.04, (s) => {
    tone(s, { w: 'p12', f: 1600, f2: 1300, d: 0.025, v: 0.04, a: 0.001 });
    tone(s, { w: 'triangle', f: 300, d: 0.025, v: 0.06, a: 0.001 });
  }],
  erase: [0.05, (s) => {
    tone(s, { w: 'triangle', f: 380, f2: 220, d: 0.035, v: 0.07, a: 0.001 });
    noise(s, { type: 'lowpass', f: 1500, d: 0.02, v: 0.04, a: 0.001 });
  }],
  undo: [0.12, (s) => {
    tone(s, { w: 'p25', f: 900, f2: 450, lin: true, d: 0.09, v: 0.06 });
  }],
  levelup: [0.95, (s) => {
    [72, 76, 79, 84, 88, 91].forEach((m, i) => tone(s, { w: 'p25', f: midi(m), at: i * 0.055, d: 0.15, h: 0.03, v: 0.1 }));
    tone(s, { w: 'p50', f: midi(84), at: 0.33, d: 0.55, h: 0.2, v: 0.08, vib: [6, 20] });
    tone(s, { w: 'p25', f: midi(91), at: 0.33, d: 0.55, h: 0.2, v: 0.06 });
    tone(s, { w: 'triangle', f: midi(48), d: 0.3, h: 0.1, v: 0.18 });
    tone(s, { w: 'triangle', f: midi(60), at: 0.33, d: 0.55, h: 0.2, v: 0.18 });
    [100, 103, 108].forEach((m, i) => tone(s, { w: 'sine', f: midi(m), at: 0.36 + i * 0.08, d: 0.2, v: 0.04 }));
  }],
  dash: [0.24, (s) => {
    // whoosh: rising noise sweep + punchy pulse drop
    noise(s, { type: 'bandpass', f: 700, f2: 4200, q: 1.2, d: 0.2, v: 0.32, a: 0.004 });
    tone(s, { w: 'p12', f: 1400, f2: 380, sd: 0.1, d: 0.12, v: 0.09 });
    tone(s, { w: 'sine', f: 180, f2: 70, d: 0.1, v: 0.3, a: 0.002 });
  }],
  break: [0.42, (s) => {
    noise(s, { type: 'lowpass', f: 3200, f2: 200, d: 0.36, v: 0.6, a: 0.001 });
    noise(s, { type: 'bandpass', f: 1800, q: 3, at: 0.04, d: 0.12, v: 0.25 });
    noise(s, { type: 'bandpass', f: 1200, q: 3, at: 0.1, d: 0.1, v: 0.18 });
    tone(s, { w: 'sine', f: 120, f2: 40, d: 0.22, v: 0.55, a: 0.001 });
  }],
  crumble: [0.36, (s) => {
    noise(s, { type: 'lowpass', f: 900, f2: 160, d: 0.32, v: 0.35, a: 0.02 });
    for (let i = 0; i < 4; i++) noise(s, { type: 'bandpass', f: 600 + i * 220, q: 4, at: i * 0.05, d: 0.05, v: 0.12 });
  }],
  switch: [0.2, (s) => {
    tone(s, { w: 'square', f: 1200, d: 0.03, v: 0.06, a: 0.001, lp: 4000 });
    tone(s, { w: 'p25', f: midi(79), at: 0.03, d: 0.08, h: 0.02, v: 0.1 });
    tone(s, { w: 'p25', f: midi(74), at: 0.09, d: 0.1, h: 0.02, v: 0.1 });
  }],
  orb: [0.4, (s) => {
    [84, 88, 91, 96].forEach((m, i) => tone(s, { w: 'sine', f: midi(m), at: i * 0.035, d: 0.2, v: 0.08 }));
    tone(s, { w: 'p12', f: midi(96), at: 0.12, d: 0.25, v: 0.04, vib: [9, 30] });
  }],
  portal: [0.5, (s) => {
    tone(s, { w: 'triangle', f: 220, f2: 1400, sd: 0.25, d: 0.32, v: 0.2, vib: [14, 80] });
    tone(s, { w: 'sine', f: 1800, f2: 300, at: 0.18, d: 0.3, v: 0.06 });
    noise(s, { type: 'bandpass', f: 400, f2: 3000, q: 2, d: 0.3, v: 0.08, a: 0.05 });
  }],
  boost: [0.3, (s) => {
    tone(s, { w: 'sawtooth', f: 200, f2: 900, sd: 0.15, d: 0.2, v: 0.08, lp: 2500 });
    tone(s, { w: 'p25', f: midi(76), at: 0.02, d: 0.08, v: 0.08 });
    tone(s, { w: 'p25', f: midi(83), at: 0.07, d: 0.14, v: 0.08 });
    noise(s, { type: 'highpass', f: 2500, d: 0.18, v: 0.1, a: 0.01 });
  }],
  draft: [0.55, (s) => {
    // slipstream whoosh: long airy sweep up then away, with a bright rising chime
    noise(s, { type: 'bandpass', f: 500, f2: 5200, q: 0.9, d: 0.45, v: 0.34, a: 0.06 });
    noise(s, { type: 'highpass', f: 3000, at: 0.12, d: 0.3, v: 0.08, a: 0.02 });
    tone(s, { w: 'sawtooth', f: 160, f2: 620, sd: 0.3, d: 0.36, v: 0.07, lp: 1800 });
    tone(s, { w: 'p25', f: midi(81), at: 0.05, d: 0.08, v: 0.07 });
    tone(s, { w: 'p25', f: midi(88), at: 0.11, d: 0.16, v: 0.07, vib: [8, 15] });
  }],
  open: [0.2, (s) => {
    noise(s, { type: 'bandpass', f: 500, f2: 2800, q: 1.4, d: 0.17, a: 0.07, v: 0.09 });
    tone(s, { w: 'sine', f: 300, f2: 600, d: 0.1, v: 0.03, a: 0.02 });
  }],
};

/** Sfx that get ±3% random pitch so repeats don't sound machine-gunned. */
const VARY = new Set<Sfx>(['jump', 'airjump', 'land', 'pad', 'place', 'erase', 'hover', 'click', 'chat', 'coin', 'die', 'dash', 'break', 'crumble', 'boost', 'draft']);

// ───────────────────────────────── music ─────────────────────────────────

/** Melody alphabet: index = scale step above the channel's base note (7 = one octave). */
const SYM = '0123456789ABCDEFGH';
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MIXO = [0, 2, 4, 5, 7, 9, 10];
const HMINOR = [0, 2, 3, 5, 7, 8, 11];
const NMINOR = [0, 2, 3, 5, 7, 8, 10];
const ARP_OFS = [0, 2, 4, 7, 9, 11]; // chord-tone index -> scale steps above chord root

type Chord = number | [number, number]; // scale degree (0 = I) per bar, or two half-bar chords
type L2Mode = 'arp' | 'harm' | 'echo' | 'off';

interface Sec {
  ch: Chord[];          // one entry per bar (8)
  mel: string[];        // lead 1: 16 chars per bar
  bass: string;         // R root, T third, F fifth, O octave, L fifth below, '-' hold, '.' rest
  l2: L2Mode;
  arp?: string;         // lead 2 arp pattern: '0'-'5' chord tones
  dr: [kick: string, snare: string, hat: string]; // 'x' hit, hat 'o' = open
  fill?: boolean;       // snare fill on the last bar
}

interface TrackDef {
  bpm: number; scale: number[]; chordScale?: number[];
  lead: number; l2base: number; bassBase: number;
  w1: Wave; w2: Wave; secs: Sec[];
}

// All melodies below are original compositions written for BLOCK RUSH.

const MENU_A: Sec = {
  ch: [0, 5, 3, 4, 0, 5, 1, 4],
  mel: [
    '2-4-7-6-4---2---', '5-4-2-4-5---7---', '7---5-3-5---3-1-', '1-4-6-8-6---4---',
    '2-4-7-6-4---2---', '5-4-2-4-5---9---', '8-7-5-3-5-7-8---', '8-6-4---6---4---',
  ],
  bass: 'R-.-R-F-O-.-F-R-', l2: 'arp', arp: '0.1.2.1.0.1.2.1.',
  dr: ['x.......x.x.....', '....x.......x...', 'x.x.x.x.x.x.x.x.'],
};
const MENU_B: Sec = {
  ch: [3, 4, 2, 5, 3, 4, 0, 0],
  mel: [
    '9---7---A---9-7-', '8---6---4-6-8---', '9---B---9-8-6---', '7---5---7-9-7-5-',
    '9---A-9-7---5-7-', '8-9-A---B---8---', 'B---9---7-------', '4-------........',
  ],
  bass: 'R-.-R-F-O-.-F-T-', l2: 'harm',
  dr: ['x.....x...x.....', '....x.......x..x', 'x.xxx.x.x.xxx.x.'], fill: true,
};

const RES_A: Sec = {
  ch: [0, 5, 3, 4, 0, 5, 3, 4],
  mel: [
    '4-------2---0---', '2-------0---2---', '5-------3---5---', '4-----------....',
    '7-------6---4---', '5-------7---9---', '8-------7---5---', '6-------4-------',
  ],
  bass: 'R-------F-------', l2: 'arp', arp: '0.1.2.3.2.1.0.1.',
  dr: ['x.......x.......', '................', '..x...x...x...x.'],
};

const RUSH_A: Sec = {
  ch: [0, 6, 3, 0, 0, 6, 3, [3, 4]],
  mel: [
    '7.7.9.7.4.2.4---', '6.6.8.A.8.6.4---', '5.5.7.5.3.5.7.9.', 'B---9---7---....',
    '7.7.9.7.4.2.4.7.', '8.8.A.8.6.8.A.B.', 'A-9-7-5-7-9-A---', '9-8-7-..B-A-9-8-',
  ],
  bass: 'R.O.R.O.R.O.R.O.', l2: 'echo',
  dr: ['x...x...x...x...', '....x.......x...', '..x...x...x...x.'],
};
const RUSH_B: Sec = {
  ch: [5, 3, 0, 6, 5, 3, 4, 4],
  mel: [
    '9-----7-9---B---', 'A-----9-7---5---', '7-----9-B---C---', 'A-----8-6---4---',
    '9-----7-9---B---', 'A---C---A---9---', '8.8.8.6.8.8.A.B.', 'B-------A-9-8-6-',
  ],
  bass: 'R.R.O.R.F.R.O.R.', l2: 'harm',
  dr: ['x..x..x.x..x..x.', '....x.......x.x.', 'xxxxxxxxxxxxxxxx'], fill: true,
};

const BREEZE_A: Sec = {
  ch: [0, 3, 0, 4, 0, 3, 4, 0],
  mel: [
    '0-2-4-2-0-2-4---', '5-3-5-7-5-3-0---', '4-4-2-4-7---4---', '6-4-1-4-6-4-1---',
    '0-2-4-2-0-2-4-7-', '9-7-5-3-5-7-5-3-', '4-6-8-6-4-2-1---', '0-------..4-2-1-',
  ],
  bass: 'R...F.R.O...F.R.', l2: 'arp', arp: '0.1.2.1.3.1.2.1.',
  dr: ['x.....x.x.......', '....x.......x...', '..x...x...x...x.'],
};
const BREEZE_B: Sec = {
  ch: [5, 3, 0, 4, 5, 3, 4, 4],
  mel: [
    '7-9-7-5-7---9---', 'A---9---7---5---', '7-9-B-9-7---4---', '8---6---4---1---',
    '7-9-7-5-7---9---', 'A-9-A-9-7---5---', '6-8-6-4-6---8---', 'B-------8---6-4-',
  ],
  bass: 'R.R.F.F.O.O.F.F.', l2: 'harm',
  dr: ['x.....x.x.....x.', '....x.......x..x', 'x.x.x.x.x.x.x.x.'], fill: true,
};

const DRIVE_A: Sec = {
  ch: [0, 5, 3, 4, 0, 5, 3, 4],
  mel: [
    '0.0.2.0.4.0.5.4.', '5.5.7.5.2.0.2.5.', '3.3.5.3.7.5.3.2.', '4---6---8---6-4-',
    '0.0.2.0.4.0.5.4.', '5.5.7.5.9.7.5.7.', 'A-9-7-5-3-5-7-A-', '8---6---4---6---',
  ],
  bass: 'R.R.O.R.R.R.O.R.', l2: 'echo',
  dr: ['x.x...x.x.x...x.', '....x.......x...', 'x.x.x.x.x.x.x.x.'],
};
const DRIVE_B: Sec = {
  ch: [5, 3, 0, 4, 5, 3, 4, 4],
  mel: [
    '9-------7---5---', 'A-------9---7---', '7-------9---B---', 'B---------A-9-8-',
    '9-------7---5---', 'A---9---A---C---', 'B---D---B---8---', 'B-----------....',
  ],
  bass: 'R.RR.RR.O.OO.OO.', l2: 'arp', arp: '0.2.1.2.3.2.1.2.',
  dr: ['x...x...x...x...', '....x..x....x.x.', 'xxxxxxxxxxxxxxxx'], fill: true,
};

const TWI_A: Sec = {
  ch: [3, 0, 5, 2, 3, 0, 1, 4],
  mel: [
    '9-----------7---', '8-------7-------', '9-------B-------', '9-----------....',
    'A-----9-----7---', '8-----7-----4---', '5-----7-----8---', '6---------------',
  ],
  bass: 'R-------F---R---', l2: 'arp', arp: '0.1.2.3.4.3.2.1.',
  dr: ['x.........x.....', '........x.......', '..x...x...x...x.'],
};
const TWI_B: Sec = {
  ch: [5, 2, 3, 0, 5, 2, 1, 4],
  mel: [
    'C-----B-----9---', 'B-------9-------', 'A-----9-----7---', '7-------........',
    '9---B---C---B---', 'B-------9---8---', 'A-----8-----5---', '6-------8-------',
  ],
  bass: 'R-----R-F---O---', l2: 'arp', arp: '0123432101234321',
  dr: ['x.....x...x.....', '........x.......', 'x.x.x.x.x.x.x.x.'], fill: true,
};

const TRACKS: Record<Exclude<MusicId, 'none'>, TrackDef> = {
  menu: {
    bpm: 110, scale: MAJOR, lead: 65, l2base: 53, bassBase: 41, w1: 'p25', w2: 'p12',
    secs: [MENU_A, MENU_B, { ...MENU_A, l2: 'echo' }, MENU_B],
  },
  results: {
    bpm: 90, scale: MAJOR, lead: 72, l2base: 60, bassBase: 48, w1: 'p50', w2: 'p25',
    secs: [RES_A, { ...RES_A, l2: 'harm', dr: ['x.......x.......', '........x.......', '..x...x...x...x.'] }],
  },
  rush: {
    bpm: 150, scale: MIXO, lead: 67, l2base: 55, bassBase: 43, w1: 'p25', w2: 'p12',
    secs: [RUSH_A, RUSH_B, { ...RUSH_A, l2: 'arp', arp: '0.1.2.3.2.1.0.1.' }, RUSH_B],
  },
  breeze: {
    bpm: 128, scale: MAJOR, lead: 72, l2base: 60, bassBase: 48, w1: 'p50', w2: 'p25',
    secs: [BREEZE_A, BREEZE_B, { ...BREEZE_A, l2: 'echo' }, BREEZE_B],
  },
  drive: {
    bpm: 160, scale: HMINOR, chordScale: NMINOR, lead: 62, l2base: 62, bassBase: 38, w1: 'p25', w2: 'p12',
    secs: [DRIVE_A, DRIVE_B, { ...DRIVE_A, l2: 'harm' }, { ...DRIVE_B, l2: 'echo' }],
  },
  twilight: {
    bpm: 118, scale: MAJOR, lead: 65, l2base: 65, bassBase: 41, w1: 'p50', w2: 'p12',
    secs: [TWI_A, TWI_B, { ...TWI_A, arp: '0123432101234321', l2: 'arp' }, TWI_B],
  },
};

const CH_LEAD = 0, CH_L2 = 1, CH_BASS = 2, CH_KICK = 3, CH_SNARE = 4, CH_HAT = 5, CH_OHAT = 6;
const CH_NAMES = ['lead', 'lead2', 'bass', 'kick', 'snare', 'hat', 'ohat'];

interface Ev { c: number; m: number; d: number; v: number }
interface Compiled { bpm: number; stepDur: number; steps: number; ev: Ev[][]; w1: Wave; w2: Wave; noteCount: number }

function stepMidi(base: number, scale: number[], step: number): number {
  const oct = Math.floor(step / 7);
  const deg = ((step % 7) + 7) % 7;
  return base + 12 * oct + scale[deg];
}

const FILL_SN = '....x...x.x.xxxx';
const FILL_KI = 'x.......x.......';
const compiledCache = new Map<string, Compiled>();
const compileWarnings: string[] = [];

/** Turns compact pattern data into a flat list of note events per 16th step. */
function compile(id: Exclude<MusicId, 'none'>): Compiled {
  const hit = compiledCache.get(id);
  if (hit) return hit;
  const T = TRACKS[id];
  const bars = T.secs.reduce((n, s) => n + s.ch.length, 0);
  const steps = bars * 16;
  const ev: Ev[][] = Array.from({ length: steps }, () => []);
  const push = (step: number, e: Ev) => { ev[((step % steps) + steps) % steps].push(e); };
  const cs = T.chordScale ?? T.scale;
  let bar0 = 0;
  for (const sec of T.secs) {
    const nb = sec.ch.length;
    if (sec.mel.length !== nb) compileWarnings.push(`${id}: melody bars ${sec.mel.length} != chord bars ${nb}`);
    for (let b = 0; b < nb; b++) {
      const g0 = (bar0 + b) * 16;
      const chordAt = (st: number): number => { const c = sec.ch[b]; return typeof c === 'number' ? c : c[st < 8 ? 0 : 1]; };
      const last = b === nb - 1;
      // lead 1 (+ derived lead 2 for harm/echo)
      const mel = sec.mel[b] ?? '';
      if (mel.length !== 16) compileWarnings.push(`${id}: bar ${bar0 + b} melody has ${mel.length} chars`);
      for (let st = 0; st < 16; st++) {
        const k = SYM.indexOf(mel[st] ?? '.');
        if (k < 0) continue;
        let d = 1;
        while (st + d < 16 && mel[st + d] === '-') d++;
        const v = st % 4 === 0 ? 0.12 : 0.105;
        push(g0 + st, { c: CH_LEAD, m: stepMidi(T.lead, T.scale, k), d, v });
        if (sec.l2 === 'harm') push(g0 + st, { c: CH_L2, m: stepMidi(T.lead, T.scale, k - 2), d, v: 0.06 });
        else if (sec.l2 === 'echo') push(g0 + st + 3, { c: CH_L2, m: stepMidi(T.lead, T.scale, k), d: Math.min(d, 3), v: 0.045 });
      }
      // lead 2 arpeggio
      if (sec.l2 === 'arp' && sec.arp) {
        const ap = sec.arp;
        for (let st = 0; st < 16; st++) {
          const j = '012345'.indexOf(ap[st % ap.length]);
          if (j < 0) continue;
          let d = 1;
          while (st + d < 16 && ap[st + d] === '-') d++;
          const root = chordAt(st);
          const m = stepMidi(T.l2base, cs, root + ARP_OFS[j]);
          push(g0 + st, { c: CH_L2, m, d, v: 0.05 });
        }
      }
      // bass
      for (let st = 0; st < 16; st++) {
        const ch = sec.bass[st];
        const off = ({ R: 0, T: 2, F: 4, O: 7, L: -3 } as Record<string, number>)[ch];
        if (off === undefined) continue;
        let d = 1;
        while (st + d < 16 && sec.bass[st + d] === '-') d++;
        const c = chordAt(st);
        const r = c >= 4 ? c - 7 : c;
        push(g0 + st, { c: CH_BASS, m: stepMidi(T.bassBase, cs, r + off), d, v: st % 4 === 0 ? 0.3 : 0.26 });
      }
      // drums
      const fill = last && sec.fill;
      const kp = fill ? FILL_KI : sec.dr[0];
      const sp = fill ? FILL_SN : sec.dr[1];
      for (let st = 0; st < 16; st++) {
        if (kp[st] === 'x') push(g0 + st, { c: CH_KICK, m: 0, d: 1, v: 0.55 });
        if (sp[st] === 'x') push(g0 + st, { c: CH_SNARE, m: 0, d: 1, v: fill ? 0.12 + 0.12 * (st / 15) : 0.2 });
        const hc = sec.dr[2][st];
        if (hc === 'x') push(g0 + st, { c: CH_HAT, m: 0, d: 1, v: st % 2 === 0 ? 0.055 : 0.035 });
        else if (hc === 'o') push(g0 + st, { c: CH_OHAT, m: 0, d: 1, v: 0.05 });
      }
    }
    bar0 += nb;
  }
  const stepDur = 60 / T.bpm / 4;
  const noteCount = ev.reduce((n, e) => n + e.length, 0);
  const c: Compiled = { bpm: T.bpm, stepDur, steps, ev, w1: T.w1, w2: T.w2, noteCount };
  compiledCache.set(id, c);
  return c;
}

/** Sustained instrument note: attack → decay to sustain → release at t+len (all smooth ramps). */
function mNote(ctx: BaseAudioContext, out: AudioNode, w: Wave, f: number, t: number, len: number, v: number, sus: number, tau: number, vib: boolean): void {
  const osc = ctx.createOscillator();
  setWave(ctx, osc, w);
  osc.frequency.setValueAtTime(f, t);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + 0.005);
  g.gain.setTargetAtTime(v * sus, t + 0.005, tau);
  g.gain.setTargetAtTime(0, t + len, 0.022);
  osc.connect(g);
  g.connect(out);
  const stop = t + len + 0.15;
  if (vib && len > 0.38) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 5.5;
    const lg = ctx.createGain();
    lg.gain.setValueAtTime(0, t);
    lg.gain.setValueAtTime(0, t + 0.15);
    lg.gain.linearRampToValueAtTime(f * 0.006, t + 0.35);
    lfo.connect(lg);
    lg.connect(osc.frequency);
    lfo.start(t);
    lfo.stop(stop);
  }
  osc.start(t);
  osc.stop(stop);
}

function playEvent(ctx: BaseAudioContext, out: AudioNode, c: Compiled, e: Ev, t: number): void {
  const len = e.d * c.stepDur;
  switch (e.c) {
    case CH_LEAD: mNote(ctx, out, c.w1, midi(e.m), t, len * 0.9, e.v, 0.6, 0.12, true); break;
    case CH_L2: mNote(ctx, out, c.w2, midi(e.m), t, len * 0.85, e.v, 0.5, 0.09, false); break;
    case CH_BASS: mNote(ctx, out, 'triangle', midi(e.m), t, len * 0.88, e.v, 0.85, 0.15, false); break;
    case CH_KICK: {
      const s: Synth = { ctx, out, t, p: 1 };
      tone(s, { w: 'sine', f: 160, f2: 42, sd: 0.11, d: 0.18, v: e.v, a: 0.002 });
      noise(s, { type: 'lowpass', f: 3000, d: 0.015, v: e.v * 0.2, a: 0.001 });
      break;
    }
    case CH_SNARE: {
      const s: Synth = { ctx, out, t, p: 1 };
      noise(s, { type: 'bandpass', f: 1900, q: 0.7, d: 0.13, v: e.v, a: 0.002 });
      tone(s, { w: 'triangle', f: 200, f2: 150, d: 0.07, v: e.v * 0.6, a: 0.002 });
      break;
    }
    case CH_HAT: noise({ ctx, out, t, p: 1 }, { type: 'highpass', f: 7500, d: 0.035, v: e.v, a: 0.001 }); break;
    case CH_OHAT: noise({ ctx, out, t, p: 1 }, { type: 'highpass', f: 7000, d: 0.14, v: e.v, a: 0.002 }); break;
  }
}

interface Player {
  id: Exclude<MusicId, 'none'>; c: Compiled; gain: GainNode;
  step: number; next: number; stopAt: number; // stopAt = Infinity while playing
  notes: number; skipped: number; perCh: number[];
}

// ───────────────────────────────── engine state ─────────────────────────────────

const LS_KEY = 'br.audio';
const LOOKAHEAD = 0.12;
const TIMER_MS = 25;
const FADE = 0.6;
const RATE_LIMIT_MS = 25;
const MAX_VOICES = 40;

function loadVolumes(): Volumes {
  const def: Volumes = { master: 0.8, sfx: 0.8, music: 0.45 };
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_KEY) : null;
    if (raw) {
      const o = JSON.parse(raw) as Partial<Volumes>;
      for (const k of ['master', 'sfx', 'music'] as const) {
        const v = o[k];
        if (typeof v === 'number' && Number.isFinite(v)) def[k] = Math.min(1, Math.max(0, v));
      }
    }
  } catch { /* corrupted storage: keep defaults */ }
  return def;
}

const vol = loadVolumes();
let ctx: AudioContext | null = null;
let masterGain: GainNode | null = null;
let sfxBus: GainNode | null = null;
let musicBus: GainNode | null = null;
let current: Player | null = null;
const fading: Player[] = [];
let wanted: MusicId = 'none';
let timer: ReturnType<typeof setTimeout> | null = null;
let activeVoices = 0;
let suspendedByHide = false;
const lastPlayed = new Map<Sfx, number>();
let totalSfx = 0;

/** Exponential-ish volume curve so sliders feel linear to the ear. */
const curve = (x: number): number => x * x;
/** Bus trims, measured with __audioDebug.renderSfx/renderMusic: loud sfx (win/finish) peak ~0.6-0.7
 *  before the limiter, everyday sfx (jump/land) ~0.15-0.2, music peaks ~0.22 / RMS ~0.035 at defaults. */
const SFX_TRIM = 2.6;
const MUSIC_TRIM = 1.4;

function buildGraph(c: BaseAudioContext, dest: AudioNode, v: Volumes): { master: GainNode; sfx: GainNode; music: GainNode } {
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -8;
  comp.knee.value = 6;
  comp.ratio.value = 12;
  comp.attack.value = 0.003;
  comp.release.value = 0.18;
  const master = c.createGain();
  master.gain.value = curve(v.master);
  const sfx = c.createGain();
  sfx.gain.value = curve(v.sfx) * SFX_TRIM;
  const music = c.createGain();
  music.gain.value = curve(v.music) * MUSIC_TRIM;
  sfx.connect(comp);
  music.connect(comp);
  comp.connect(master);
  master.connect(dest);
  return { master, sfx, music };
}

function ensureContext(): boolean {
  if (ctx) return true;
  if (typeof window === 'undefined') return false;
  const W = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Ctor = W.AudioContext ?? W.webkitAudioContext;
  if (!Ctor) return false;
  try {
    ctx = new Ctor({ latencyHint: 'interactive' });
  } catch {
    return false;
  }
  const g = buildGraph(ctx, ctx.destination, vol);
  masterGain = g.master;
  sfxBus = g.sfx;
  musicBus = g.music;
  document.addEventListener('visibilitychange', onVisibility);
  return true;
}

function running(): boolean {
  return !!ctx && ctx.state === 'running';
}

function onVisibility(): void {
  if (!ctx) return;
  if (document.hidden) {
    if (ctx.state === 'running') {
      suspendedByHide = true;
      ctx.suspend().catch(() => {});
    }
  } else if (suspendedByHide) {
    suspendedByHide = false;
    ctx.resume().then(() => { applyWanted(); kick(); }).catch(() => {});
  }
}

function newPlayer(id: Exclude<MusicId, 'none'>, start: number): Player {
  const c = compile(id);
  const gain = ctx!.createGain();
  gain.gain.setValueAtTime(0, ctx!.currentTime);
  gain.gain.linearRampToValueAtTime(1, start + FADE);
  gain.connect(musicBus!);
  return { id, c, gain, step: 0, next: start, stopAt: Infinity, notes: 0, skipped: 0, perCh: [0, 0, 0, 0, 0, 0, 0] };
}

function fadeOut(p: Player, now: number): void {
  p.gain.gain.cancelScheduledValues(now);
  p.gain.gain.setValueAtTime(p.gain.gain.value, now);
  p.gain.gain.linearRampToValueAtTime(0, now + FADE);
  p.stopAt = now + FADE + 0.05;
  fading.push(p);
}

/** Schedules every step of player p that falls inside [now, now + LOOKAHEAD). */
function service(p: Player, now: number): void {
  const c = p.c;
  // Behind schedule (throttled timer / long hitch)? Skip missed steps instead of bursting them.
  if (p.next < now - 0.03) {
    const miss = Math.ceil((now - p.next) / c.stepDur);
    p.step += miss;
    p.next += miss * c.stepDur;
    p.skipped += miss;
  }
  const horizon = Math.min(now + LOOKAHEAD, p.stopAt);
  while (p.next < horizon) {
    const evs = c.ev[p.step % c.steps];
    for (const e of evs) {
      playEvent(ctx!, p.gain, c, e, p.next);
      p.perCh[e.c]++;
    }
    p.notes += evs.length;
    p.step++;
    p.next += c.stepDur;
  }
}

function tick(): void {
  timer = null;
  if (!ctx) return;
  if (ctx.state === 'running') {
    const now = ctx.currentTime;
    if (current) service(current, now);
    for (let i = fading.length - 1; i >= 0; i--) {
      const p = fading[i];
      if (now >= p.stopAt) {
        fading.splice(i, 1);
        const g = p.gain;
        setTimeout(() => g.disconnect(), 300); // let the last scheduled tails finish
      } else service(p, now);
    }
  }
  if (current || fading.length) timer = setTimeout(tick, TIMER_MS);
}

function kick(): void {
  if (timer === null && (current || fading.length)) timer = setTimeout(tick, 0);
}

function applyWanted(): void {
  if (!running()) return;
  const now = ctx!.currentTime;
  if (wanted === 'none') {
    if (current) { fadeOut(current, now); current = null; }
    kick();
    return;
  }
  if (current && current.id === wanted) return;
  if (current) { fadeOut(current, now); current = null; }
  current = newPlayer(wanted, now + 0.05);
  service(current, now);
  kick();
}

function unlock(): void {
  if (!ensureContext() || !ctx) return;
  if (ctx.state !== 'running' && !(document.hidden)) {
    // iOS needs a sound started inside the gesture to fully unlock.
    try {
      const b = ctx.createBuffer(1, 1, ctx.sampleRate);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      s.start(0);
    } catch { /* ignore */ }
    ctx.resume().then(() => { applyWanted(); }).catch(() => {});
  } else applyWanted();
}

function play(s: Sfx, opts?: { vol?: number; pitch?: number; pan?: number }): void {
  if (!running() || !sfxBus) return;
  const def = SFX[s];
  if (!def) return;
  const nowMs = performance.now();
  const last = lastPlayed.get(s);
  if (last !== undefined && nowMs - last < RATE_LIMIT_MS) return;
  if (activeVoices >= MAX_VOICES) return;
  lastPlayed.set(s, nowMs);
  const c = ctx!;
  let p = Math.min(4, Math.max(0.25, opts?.pitch ?? 1));
  if (VARY.has(s)) p *= 1 + (Math.random() * 2 - 1) * 0.03;
  const v = Math.min(2, Math.max(0, opts?.vol ?? 1));
  if (v <= 0.001) return;
  const bus = c.createGain();
  bus.gain.value = v;
  const out: AudioNode = bus;
  let pan: StereoPannerNode | null = null;
  if (opts?.pan && typeof c.createStereoPanner === 'function') {
    pan = c.createStereoPanner();
    pan.pan.value = Math.min(1, Math.max(-1, opts.pan));
    bus.connect(pan);
    pan.connect(sfxBus);
  } else bus.connect(sfxBus);
  try {
    def[1]({ ctx: c, out, t: c.currentTime + 0.003, p });
  } catch (err) {
    console.warn('[audio] sfx failed', s, err);
  }
  activeVoices++;
  totalSfx++;
  setTimeout(() => {
    activeVoices--;
    bus.disconnect();
    pan?.disconnect();
  }, (def[0] / p + 0.3) * 1000);
}

function music(id: MusicId): void {
  if (id !== 'none' && !(id in TRACKS)) return;
  wanted = id; // remembered even before unlock(); started as soon as audio is unlocked
  applyWanted();
}

function setVolumes(v: { master?: number; sfx?: number; music?: number }): void {
  for (const k of ['master', 'sfx', 'music'] as const) {
    const x = v[k];
    if (typeof x === 'number' && Number.isFinite(x)) vol[k] = Math.min(1, Math.max(0, x));
  }
  try { localStorage.setItem(LS_KEY, JSON.stringify(vol)); } catch { /* storage full / disabled */ }
  if (ctx && masterGain && sfxBus && musicBus) {
    const t = ctx.currentTime;
    masterGain.gain.setTargetAtTime(curve(vol.master), t, 0.02);
    sfxBus.gain.setTargetAtTime(curve(vol.sfx) * SFX_TRIM, t, 0.02);
    musicBus.gain.setTargetAtTime(curve(vol.music) * MUSIC_TRIM, t, 0.02);
  }
}

export const audio = {
  unlock,
  play,
  music,
  setVolumes,
  getVolumes: (): { master: number; sfx: number; music: number } => ({ ...vol }),
  get unlocked(): boolean { return running(); },
};

// Convenience: unlock on the first user gesture even if the integrator forgets.
if (typeof window !== 'undefined') {
  const first = (): void => {
    audio.unlock();
    if (running()) {
      window.removeEventListener('pointerdown', first, true);
      window.removeEventListener('keydown', first, true);
      window.removeEventListener('touchend', first, true);
    }
  };
  window.addEventListener('pointerdown', first, true);
  window.addEventListener('keydown', first, true);
  window.addEventListener('touchend', first, true);
}

// ─────────────────────── diagnostics (dev/test page only) ───────────────────────

export const __audioDebug = {
  sfxList: Object.keys(SFX) as Sfx[],
  musicList: Object.keys(TRACKS) as Exclude<MusicId, 'none'>[],
  channelNames: CH_NAMES,
  compileWarnings,
  stats() {
    return {
      state: ctx?.state ?? 'none',
      time: ctx?.currentTime ?? 0,
      wanted,
      current: current ? {
        id: current.id, step: current.step, loopSteps: current.c.steps, bar: Math.floor((current.step % current.c.steps) / 16),
        notes: current.notes, skipped: current.skipped, perCh: [...current.perCh], aheadSec: current.next - (ctx?.currentTime ?? 0),
      } : null,
      fading: fading.map((p) => p.id),
      activeVoices,
      totalSfx,
    };
  },
  trackInfo(id: Exclude<MusicId, 'none'>) {
    const c = compile(id);
    const perCh = [0, 0, 0, 0, 0, 0, 0];
    for (const evs of c.ev) for (const e of evs) perCh[e.c]++;
    return { bpm: c.bpm, bars: c.steps / 16, loopSec: c.steps * c.stepDur, notes: c.noteCount, perCh };
  },
  /** Renders one sfx offline through the real mix chain and measures it. */
  async renderSfx(s: Sfx, pitch = 1) {
    const len = SFX[s][0] / pitch + 0.3;
    const oc = new OfflineAudioContext(1, Math.ceil(44100 * len), 44100);
    const g = buildGraph(oc, oc.destination, vol);
    SFX[s][1]({ ctx: oc, out: g.sfx, t: 0.01, p: pitch });
    return measure(await oc.startRendering());
  },
  /** Renders the first `sec` seconds of a track offline (same event code as live playback). */
  async renderMusic(id: Exclude<MusicId, 'none'>, sec = 6) {
    const c = compile(id);
    const oc = new OfflineAudioContext(1, Math.ceil(44100 * (sec + 0.5)), 44100);
    const g = buildGraph(oc, oc.destination, vol);
    let n = 0;
    for (let st = 0; st * c.stepDur < sec; st++) {
      for (const e of c.ev[st % c.steps]) { playEvent(oc, g.music, c, e, 0.05 + st * c.stepDur); n++; }
    }
    return { ...measure(await oc.startRendering()), events: n };
  },
};

function measure(buf: AudioBuffer): { peak: number; rms: number; startAbs: number; tailAbs: number; sec: number } {
  const d = buf.getChannelData(0);
  let peak = 0, sum = 0;
  for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > peak) peak = a; sum += d[i] * d[i]; }
  // first 0.5 ms after the scheduled start (t = 0.01 s) — must be near zero (no onset click)
  const s0 = Math.floor(0.01 * buf.sampleRate);
  let startAbs = 0;
  for (let i = s0; i < s0 + 22 && i < d.length; i++) startAbs = Math.max(startAbs, Math.abs(d[i]));
  let tailAbs = 0;
  for (let i = Math.max(0, d.length - 441); i < d.length; i++) tailAbs = Math.max(tailAbs, Math.abs(d[i]));
  return { peak, rms: Math.sqrt(sum / d.length), startAbs, tailAbs, sec: buf.duration };
}
