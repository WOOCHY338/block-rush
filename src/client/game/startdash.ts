// Start dash (출발 대시): tap any key to the beat during the 3 second countdown; every beat hit fills
// the gauge, every tap off the beat drains it, and the run starts with that much speed. Only the charge matters to the simulation
// (see START_DASH in physics.ts); everything here is input, timing and sound.
import { START_DASH } from '../../shared/physics.ts';
import { audio } from './audio/audio.ts';

/** Beats, in ms before the start (the numbers 3, 2, 1 fall on 3000, 2000, 1000). */
export const BEATS = [2500, 2000, 1500, 1000, 500];
export const PERFECT = 80, GOOD = 150; // ms around the beat
const CHORD = 60;
export type Judge = 'perfect' | 'good' | 'off';
const POINTS: Record<Judge, number> = { perfect: 3, good: 2, off: -2 }; // 5 perfect beats = START_DASH.MAX
/** Keys with their own job on the race screens. */
const RESERVED = new Set(['Escape', 'KeyP', 'KeyR', 'Tab', 'ContextMenu', 'PrintScreen']);

export class StartCharge {
  charge = 0; // 0..START_DASH.MAX
  readonly hits: (Judge | null)[] = BEATS.map(() => null);
  /** The latest tap, for the pop-up text (`n` counts taps). */
  last: { judge: Judge; n: number } | null = null;
  private lastSound = -1;
  private lastTap = Infinity;

  /** One tap `left` ms before the start. Taps between beats, or twice on one beat, cost gauge. */
  press(left: number): Judge | null {
    if (left < BEATS[BEATS.length - 1] - GOOD) return null; // getting the fingers ready for the start is free
    if (left > BEATS[0] + 250) return null; // so is tapping along with the "3"
    if (this.lastTap - left < CHORD) return null; // two keys pressed together are one tap
    this.lastTap = left;
    const i = Math.max(0, Math.round((BEATS[0] - left) / (BEATS[0] - BEATS[1]))); // nearest beat
    const d = Math.abs(BEATS[i] - left);
    const j: Judge = d > GOOD || this.hits[i] ? 'off' : d <= PERFECT ? 'perfect' : 'good';
    if (j !== 'off') this.hits[i] = j;
    this.charge = Math.max(0, Math.min(START_DASH.MAX, this.charge + POINTS[j]));
    this.last = { judge: j, n: (this.last?.n ?? 0) + 1 };
    return j;
  }

  /** The beats between the counted numbers get a soft tick, so the rhythm can be heard. */
  sound(left: number) {
    const i = BEATS.findIndex((b, k) => k > this.lastSound && left <= b && left > b - 100);
    if (i < 0) return;
    this.lastSound = i;
    if (BEATS[i] % 1000) audio.play('tick', { vol: 0.7 });
  }
}

/** Any key or a tap anywhere (except on buttons). `late`: ms between the press and this call
 *  (slow frames). Returns the detach function. */
export function listenStartDash(tap: (late: number) => boolean): () => void {
  const late = (e: Event) => Math.max(0, Math.min(250, performance.now() - e.timeStamp));
  const key = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || RESERVED.has(e.code) || /^F\d+$/.test(e.code)) return;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (tap(late(e))) e.preventDefault(); // Enter must not press the button that started the run
  };
  const ptr = (e: PointerEvent) => { if (!(e.target as HTMLElement | null)?.closest?.('button')) tap(late(e)); };
  window.addEventListener('keydown', key);
  window.addEventListener('pointerdown', ptr, true);
  return () => { window.removeEventListener('keydown', key); window.removeEventListener('pointerdown', ptr, true); };
}

export function playTap(j: Judge | null) {
  if (j) audio.play(j === 'perfect' ? 'coin' : j === 'good' ? 'click' : 'error', { vol: j === 'off' ? 0.5 : 0.7 });
}
