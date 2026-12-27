// Smoothing for online races (pure logic, no DOM): a race clock that never jumps, and a per-racer
// timeline that hides network jitter. Purely visual: the host's simulation is not affected.
import type { Level } from '../../shared/map.ts';
import type { SnapPlayer } from '../../shared/protocol.ts';
import { hitsSolid, P as PHYS, TICK_MS, EV_PORTAL, EV_RESPAWN } from '../../shared/physics.ts';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Farther than this (ticks) from the host clock: jump there (the tab slept, or a first bad sync). */
const CLOCK_SNAP = 15;
/** Most the clock may run fast or slow while it catches up with a new sync result. */
const CLOCK_SLEW = 0.1;

/** Race time in ticks. Runs on the local monotonic clock and drifts gently towards the host's. */
export class RaceClock {
  private v = 0;
  private at: number | null = null;

  /** `target`: the raw host time estimate in ticks, `now`: performance.now(). */
  update(target: number, now: number): number {
    if (this.at === null) { this.v = target; this.at = now; return target; }
    const el = Math.max(0, now - this.at) / TICK_MS;
    this.at = now;
    const free = this.v + el;
    const d = target - free;
    this.v = Math.abs(d) > CLOCK_SNAP ? target : free + clamp(d * (1 - Math.exp(-el / 30)), -CLOCK_SLEW * el, CLOCK_SLEW * el);
    return this.v;
  }

  /** Time between two updates (packets arrive between frames). */
  peek(now: number): number | null {
    return this.at === null ? null : this.v + Math.max(0, now - this.at) / TICK_MS;
  }
}

/** What is left of a visual error after `ticks` (gone in about a quarter of a second). */
export const errorDecay = (ticks: number) => Math.pow(0.82, Math.max(0, ticks));

/** Corrections larger than this (px) are shown at once instead of being smoothed. */
export const MAX_SMOOTH_ERR = 48;

const DELAY_START = 6, DELAY_MIN = 3, DELAY_MAX = 30;
/** Arrival gaps remembered for the delay estimate (3 s at 30 Hz). */
const GAPS = 90;
const DELAY_GROW = 0.2, DELAY_SHRINK = 0.02;
/** How long a racer keeps moving on its own when data is late (ticks), slowing down towards the end. */
const EXTRAPOLATE = 8;
const FL_GROUND = 1, FL_DEAD = 4, FL_FINISHED = 8;

interface Sample { t: number; x: number; y: number; vx: number; vy: number; fl: number; ev: number; fired: boolean }
export interface RemotePose { x: number; y: number; vx: number; vy: number; flags: number; events: number }

/**
 * One remote racer. Samples are placed on that racer's own input timeline (when the host tells it),
 * so uneven delivery to the host does not show up as uneven movement. Playback runs just far enough
 * behind to have the next sample in time, measured from the arrivals themselves.
 */
export class RemoteTrack {
  private readonly level: Level;
  private s: Sample[] = [];
  private gaps: number[] = [];
  private target = DELAY_START;
  delay = DELAY_START;
  private lastNow: number | null = null;
  private head = -Infinity;
  private errX = 0;
  private errY = 0;

  constructor(level: Level) { this.level = level; }

  /** `now`: race clock at arrival, `snapT`: the snapshot's tick (used when the host sends no input tick). */
  push(p: SnapPlayer, snapT: number, now: number) {
    const t = p[8] ?? snapT;
    const last = this.s[this.s.length - 1];
    const next: Sample = { t, x: p[1], y: p[2], vx: p[3], vy: p[4], fl: p[5], ev: p[7], fired: false };
    if (!last) { this.s.push(next); return; }
    if (t > last.t) {
      this.gaps.push(now - last.t);
      if (this.gaps.length > GAPS) this.gaps.shift();
      const sorted = [...this.gaps].sort((a, b) => a - b);
      this.target = clamp(sorted[Math.floor((sorted.length - 1) * 0.97)] + 0.5, DELAY_MIN, DELAY_MAX);
    }
    const shown = this.head > last.t ? this.at(this.head) : null; // was guessing ahead of the data
    if (t > last.t) this.s.push(next);
    else {
      // no new input processed (or late inputs squeezed into one tick): refresh the newest sample
      const pending = last.fired ? 0 : last.ev;
      Object.assign(last, next, { t: last.t, ev: pending | next.ev, fired: last.fired && !next.ev });
    }
    if (shown) {
      const real = this.at(this.head);
      const dx = shown.x - real.x, dy = shown.y - real.y;
      const smooth = t > last.t && !isJump(last, next) && Math.abs(dx) < MAX_SMOOTH_ERR && Math.abs(dy) < MAX_SMOOTH_ERR;
      this.errX = smooth ? this.errX + dx : 0;
      this.errY = smooth ? this.errY + dy : 0;
    }
  }

  /** Position to draw at race time `now`, plus the events reached since the last call. */
  sample(now: number): RemotePose | null {
    if (!this.s.length) return null;
    const el = this.lastNow === null ? 0 : Math.max(0, now - this.lastNow);
    this.lastNow = now;
    this.delay += clamp(this.target - this.delay, -DELAY_SHRINK * el, DELAY_GROW * el);
    this.head = el > 60 ? now - this.delay : Math.max(this.head, now - this.delay);
    let events = 0;
    for (const x of this.s) {
      if (x.fired || x.t > this.head) continue;
      x.fired = true;
      if (this.head - x.t < 60) events |= x.ev; // not a burst of old effects after the tab slept
    }
    while (this.s.length > 2 && this.s[1].t <= this.head) this.s.shift();
    const k = errorDecay(el);
    this.errX = Math.abs(this.errX) < 0.05 ? 0 : this.errX * k;
    this.errY = Math.abs(this.errY) < 0.05 ? 0 : this.errY * k;
    const r = this.at(this.head);
    if (events & (EV_PORTAL | EV_RESPAWN)) this.errX = this.errY = 0;
    return { x: r.x + this.errX, y: r.y + this.errY, vx: r.s.vx, vy: r.s.vy, flags: r.s.fl, events };
  }

  private at(t: number): { x: number; y: number; s: Sample } {
    const s = this.s;
    const last = s[s.length - 1];
    if (t >= last.t) return this.ahead(last, t - last.t);
    if (t <= s[0].t) return { x: s[0].x, y: s[0].y, s: s[0] };
    let i = s.length - 2;
    while (s[i].t > t) i--;
    const a = s[i], b = s[i + 1];
    if (isJump(a, b)) return { x: a.x, y: a.y, s: a }; // stay until the racer really is there
    const n = b.t - a.t, k = (t - a.t) / n;
    let y = a.y + (b.y - a.y) * k;
    if (!((a.fl | b.fl) & FL_GROUND)) {
      // in the air: follow the arc between the samples
      const k2 = k * k, k3 = k2 * k;
      y = clamp((2 * k3 - 3 * k2 + 1) * a.y + (k3 - 2 * k2 + k) * n * a.vy + (3 * k2 - 2 * k3) * b.y + (k3 - k2) * n * b.vy, Math.min(a.y, b.y), Math.max(a.y, b.y));
    }
    return { x: a.x + (b.x - a.x) * k, y, s: b };
  }

  /** Data is late: carry on for a moment, without entering solid tiles. */
  private ahead(l: Sample, ticks: number): { x: number; y: number; s: Sample } {
    let { x, y } = l;
    if (l.fl & (FL_DEAD | FL_FINISHED)) return { x, y, s: l };
    const end = Math.min(ticks, EXTRAPOLATE);
    let vy = l.vy;
    for (let d = 0; d < end; d++) {
      const part = Math.min(1, end - d) * (1 - d / EXTRAPOLATE);
      const nx = x + l.vx * part;
      if (!hitsSolid(this.level, nx, y, PHYS.W, PHYS.H)) x = nx;
      if (l.fl & FL_GROUND) continue;
      vy = Math.min(vy + PHYS.GRAVITY, PHYS.MAX_FALL);
      const ny = y + vy * part;
      if (hitsSolid(this.level, x, ny, PHYS.W, PHYS.H)) vy = 0;
      else y = ny;
    }
    return { x, y, s: l };
  }
}

/** Respawn or portal between two samples (nobody runs that far in the time between them). */
function isJump(a: Sample, b: Sample): boolean {
  if (b.ev & (EV_PORTAL | EV_RESPAWN)) return true;
  const far = Math.max(40, (b.t - a.t) * 10);
  return Math.abs(b.x - a.x) > far || Math.abs(b.y - a.y) > far;
}
