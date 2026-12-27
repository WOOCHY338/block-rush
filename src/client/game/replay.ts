// Plays a recorded run back through the simulation: the leaderboard replay viewer and the ghost.
import type { Level } from '../../shared/map.ts';
import { spawnState, step, decodeInputs, EV_CHECKPOINT, EV_FINISH, EV_PORTAL, TICK_MS, IN_RIGHT, isStartDash, type PlayerState } from '../../shared/physics.ts';
import type { Look } from '../../shared/cosmetics.ts';
import type { GameView, Actor } from './view.ts';

const MAX_TICKS = 60 * 60 * 10;

/** Somebody's run to show or race against. */
export interface Recording { userId: string; nickname: string; look: Look; ms: number; inputs: string }

export class ReplayRunner {
  readonly level: Level;
  readonly inputs: number[];
  private airJumps: number;
  private dashes: number;
  state!: PlayerState;
  prev = { x: 0, y: 0 };
  tick = 0;

  constructor(level: Level, inputs: string, airJumps: number, dashes: number) {
    this.level = level;
    this.inputs = decodeInputs(inputs, MAX_TICKS) ?? [];
    this.airJumps = airJumps;
    this.dashes = dashes;
    this.reset();
  }

  reset() {
    this.state = spawnState(this.level); // exactly as verifyRun starts
    this.prev = { x: this.state.x, y: this.state.y };
    this.tick = 0;
  }

  /** Keys held in the current tick. */
  bits(): number { const b = this.raw(); return isStartDash(b, this.tick) ? IN_RIGHT : b; }
  private raw(): number { return this.state.finished ? 0 : this.inputs[this.tick] ?? 0; }

  step(): number {
    this.prev = { x: this.state.x, y: this.state.y };
    const ev = step(this.level, this.state, this.raw(), this.tick, this.airJumps, this.dashes);
    this.tick++;
    if (ev & EV_PORTAL) this.prev = { x: this.state.x, y: this.state.y };
    return ev;
  }

  sync(a: Actor, alpha: number) {
    const s = this.state;
    a.x = this.prev.x + (s.x - this.prev.x) * alpha;
    a.y = this.prev.y + (s.y - this.prev.y) * alpha;
    a.vx = s.vx; a.vy = s.vy; a.grounded = s.grounded; a.face = s.face; a.dead = s.dead > 0; a.finished = s.finished;
    a.dashing = s.dashT > 0;
    a.drafting = s.draftT > 0;
  }
}

/** The replay viewer: one recorded run with pause, speed and seeking. */
export class ReplayPlayer {
  readonly view: GameView;
  readonly runner: ReplayRunner;
  private rec: Recording;
  private actor!: Actor;
  private acc = 0;
  private endTick = 0;
  readonly total: number;
  paused = false;
  speed = 1;

  constructor(view: GameView, level: Level, rec: Recording, airJumps: number, dashes: number) {
    this.view = view;
    this.rec = rec;
    this.runner = new ReplayRunner(level, rec.inputs, airJumps, dashes);
    this.total = this.runner.inputs.length;
    view.dashCap = dashes;
    this.seek(0);
  }

  get ended() { return this.endTick > 0; }
  /** Ticks shown on the clock (stops at the finish). */
  get tick() { return this.endTick || Math.min(this.runner.tick, this.total); }

  seek(tick: number) {
    const to = Math.max(0, Math.min(this.total - 1, Math.floor(tick)));
    this.runner.reset();
    this.endTick = 0;
    this.acc = 0;
    while (this.runner.tick < to && !this.runner.state.finished) this.runner.step();
    this.view.actors.clear();
    this.actor = this.view.addActor(this.rec.userId, this.rec.look, this.rec.nickname, true);
    this.view.follow = this.rec.userId;
    this.view.activeCheckpoint = this.runner.state.cpTile;
    this.show(1);
    this.view.snapCamera();
  }

  private show(alpha: number) {
    this.runner.sync(this.actor, alpha);
    this.view.world = this.runner.state;
    this.view.tick = this.runner.tick;
  }

  frame(dt: number) {
    if (this.paused) return;
    this.acc += Math.min(0.1, dt) * 1000 * this.speed;
    while (this.acc >= TICK_MS) {
      this.acc -= TICK_MS;
      const ev = this.runner.step();
      this.actor.vy = this.runner.state.vy;
      if (ev & EV_CHECKPOINT) this.view.activeCheckpoint = this.runner.state.cpTile;
      this.view.events(this.actor, ev, this.runner.state);
      if ((ev & EV_FINISH) && !this.endTick) this.endTick = this.runner.tick;
    }
    this.show(this.acc / TICK_MS);
  }
}
