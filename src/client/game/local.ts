// Single-player run (solo time attack and editor test play): fixed 60 Hz simulation with an
// input recording, so the server can verify a clear by replaying the exact same inputs.
import { Level } from '../../shared/map.ts';
import {
  spawnState, step, encodeInputs, TICK_MS, EV_FINISH, EV_JUMP, EV_AIRJUMP, EV_PAD, EV_CHECKPOINT, EV_DIE, EV_PORTAL, startDashBits, type PlayerState, type DraftCtx,
} from '../../shared/physics.ts';
import type { Look } from '../../shared/cosmetics.ts';
import { GameView, type Actor } from './view.ts';
import { Input } from './input.ts';
import { ReplayRunner, type Recording } from './replay.ts';
import { StartCharge, listenStartDash, playTap } from './startdash.ts';
import { audio } from './audio/audio.ts';

export interface RunStats {
  ticks: number;
  deaths: number;
  jumps: number;
  pads: number;
  checkpoints: number;
}

export interface LocalRunOpts {
  airJumps: number;
  /** RUSH dash charges refilled on the ground (map setting, 0 or 1). */
  dashes: number;
  look: Look;
  name: string;
  /** 3-2-1 with the start dash before the clock runs. */
  countdown: boolean;
  /** Start position override (editor "test from here"); disables recording validity. */
  startAt?: { x: number; y: number } | null;
  /** Tutorial: draft context for this tick (the coach running ahead). Never set for recorded runs. */
  draft?: (s: PlayerState) => DraftCtx;
  /** Recorded run to race against: runs in lockstep, never touches the player. */
  ghost?: Recording | null;
  /** Called with every tick's simulation events. */
  onEvents?: (ev: number, s: PlayerState) => void;
  onFinish: (r: { inputs: string; ticks: number; stats: RunStats; valid: boolean }) => void;
}

export const SOLO_COUNTDOWN_MS = 3000;

export class LocalRun {
  readonly view: GameView;
  readonly level: Level;
  readonly input = new Input();
  private opts: LocalRunOpts;
  state!: PlayerState;
  private actor!: Actor;
  readonly ghost: ReplayRunner | null;
  private ghostActor: Actor | null = null;
  private prev = { x: 0, y: 0 };
  private acc = 0;
  tick = 0;
  /** -ms before go during countdown */
  countdownLeft = 0;
  /** Start dash of this run (null = this mode has no countdown). */
  start: StartCharge | null = null;
  private frameAt = 0;
  private readonly unlisten: () => void;
  private lastCount = 4;
  private rec: number[] = [];
  finished = false;
  paused = false;
  stats: RunStats = { ticks: 0, deaths: 0, jumps: 0, pads: 0, checkpoints: 0 };

  constructor(view: GameView, level: Level, opts: LocalRunOpts) {
    this.view = view;
    this.level = level;
    this.opts = opts;
    this.ghost = opts.ghost ? new ReplayRunner(level, opts.ghost.inputs, opts.airJumps, opts.dashes ?? 0) : null;
    this.input.attach();
    this.unlisten = opts.countdown ? listenStartDash((late) => this.tap(late)) : () => undefined;
    this.reset();
  }

  destroy() { this.input.detach(); this.unlisten(); }

  private tap(late: number): boolean {
    if (!this.start || this.paused || this.countdownLeft <= 0) return false;
    playTap(this.start.press(this.countdownLeft - (performance.now() - this.frameAt) + late));
    return true;
  }

  reset() {
    this.state = spawnState(this.level);
    this.state.airJumps = this.opts.airJumps;
    if (this.opts.startAt) {
      this.state.x = this.opts.startAt.x - 5;
      this.state.y = this.opts.startAt.y - 13;
      this.state.cpX = this.opts.startAt.x;
      this.state.cpY = this.opts.startAt.y;
    }
    this.view.actors.clear();
    if (this.ghost && this.opts.ghost) {
      const g = this.opts.ghost;
      this.ghost.reset();
      this.ghostActor = this.view.addActor('ghost:' + g.userId, g.look, `고스트 ${g.nickname}`, false);
    }
    this.actor = this.view.addActor('self', this.opts.look, this.ghost ? '' : this.opts.name, true);
    this.view.follow = 'self';
    this.view.world = this.state;
    this.view.dashCap = this.opts.dashes ?? 0;
    this.view.activeCheckpoint = -1;
    this.tick = 0;
    this.acc = 0;
    this.rec = [];
    this.finished = false;
    this.stats = { ticks: 0, deaths: 0, jumps: 0, pads: 0, checkpoints: 0 };
    this.countdownLeft = this.opts.countdown ? SOLO_COUNTDOWN_MS : 0;
    this.start = this.opts.countdown ? new StartCharge() : null;
    this.frameAt = performance.now();
    this.lastCount = 4;
    this.sync(1);
    this.view.snapCamera();
  }

  private sync(alpha: number) {
    const s = this.state, a = this.actor;
    a.x = this.prev.x + (s.x - this.prev.x) * alpha;
    a.y = this.prev.y + (s.y - this.prev.y) * alpha;
    a.vx = s.vx; a.vy = s.vy; a.grounded = s.grounded; a.face = s.face; a.dead = s.dead > 0; a.finished = s.finished;
    a.dashing = s.dashT > 0;
    a.drafting = s.draftT > 0;
    this.view.world = s;
    if (this.ghost && this.ghostActor) this.ghost.sync(this.ghostActor, alpha);
  }

  frame(dt: number) {
    this.frameAt = performance.now();
    if (this.paused) return;
    if (this.countdownLeft > 0) {
      this.countdownLeft -= dt * 1000;
      const n = Math.ceil(this.countdownLeft / 1000);
      this.start?.sound(this.countdownLeft);
      if (n !== this.lastCount && n > 0 && n <= 3) { audio.play('count'); this.lastCount = n; }
      if (this.countdownLeft <= 0) { audio.play('go'); this.lastCount = 0; }
      this.view.tick = 0;
      return;
    }
    this.acc += Math.min(0.1, dt) * 1000;
    while (this.acc >= TICK_MS) {
      this.acc -= TICK_MS;
      this.prev = { x: this.state.x, y: this.state.y };
      const bits = this.finished ? 0 : startDashBits(this.start?.charge ?? 0, this.tick) ?? this.input.bits();
      if (!this.finished) this.rec.push(bits);
      const ev = step(this.level, this.state, bits, this.tick, this.opts.airJumps, this.opts.dashes ?? 0, this.opts.draft?.(this.state));
      this.ghost?.step();
      this.tick++;
      this.view.tick = this.tick;
      if (!this.finished) this.stats.ticks = this.tick;
      if (ev & (EV_JUMP | EV_AIRJUMP)) this.stats.jumps++;
      if (ev & EV_PAD) this.stats.pads++;
      if (ev & EV_CHECKPOINT) { this.stats.checkpoints++; this.view.activeCheckpoint = this.state.cpTile; }
      if (ev & EV_DIE) this.stats.deaths++;
      this.actor.vy = this.state.vy;
      this.view.events(this.actor, ev, this.state);
      if (ev) this.opts.onEvents?.(ev, this.state);
      if (ev & EV_PORTAL) this.prev = { x: this.state.x, y: this.state.y };
      if ((ev & EV_FINISH) && !this.finished) {
        this.finished = true;
        audio.play('win');
        this.opts.onFinish({ inputs: encodeInputs(this.rec), ticks: this.tick, stats: { ...this.stats }, valid: !this.opts.startAt });
      }
    }
    this.sync(this.acc / TICK_MS);
  }

  elapsedMs() { return this.stats.ticks * TICK_MS; }
}
