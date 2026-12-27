// Online race client: client-side prediction + server reconciliation for the local player,
// smoothed snapshot playback for remote players (netsmooth.ts). The server decides finishes, ranks and the end.
import { Level } from '../../shared/map.ts';
import {
  spawnState, step, cloneState, normalizeState, draftContext, TICK_MS, EV_CHECKPOINT, EV_FINISH, EV_DRAFT, EV_PORTAL, EV_RESPAWN, DRAFT, P as PHYS, startDashBits,
  type PlayerState, type DraftCtx, type DraftBody,
} from '../../shared/physics.ts';
import type { RaceStartPayload, Snapshot, FinishEvent, ResumePayload, InputCmd } from '../../shared/protocol.ts';
import { GameView, type Actor } from './view.ts';
import { Input } from './input.ts';
import { audio } from './audio/audio.ts';
import { net } from '../net/socket.ts';
import { StartCharge, listenStartDash, playTap } from './startdash.ts';
import { RaceClock, RemoteTrack, errorDecay, MAX_SMOOTH_ERR } from './netsmooth.ts';

/** Latest inputs repeated on the unreliable channel, so one lost packet does not hold up the rest. */
const FAST_INPUTS = 12;
const MAX_CATCHUP = 10;

interface Hist { seq: number; tick: number; bits: number; s: PlayerState; d: DraftCtx | undefined }

/** HUD view of the local racer's draft (차지 대시) state. */
export interface DraftHud {
  enabled: boolean;
  gauge: number; // 0..1 while charging
  boost: boolean; // boost active
  cooldown: boolean;
  catchup: number; // 0..1 (추격 bonus)
  /** performance.now() of the last boost start (for the "차지 대시!" pop) */
  firedAt: number;
}

export interface LiveRow {
  id: string;
  nickname: string;
  rank: number | null; // official finish rank
  progress: number; // 0..1
  self: boolean;
  connected: boolean;
}

export class OnlineRace {
  readonly view: GameView;
  readonly level: Level;
  readonly start: RaceStartPayload;
  readonly selfId: string;
  readonly input = new Input();
  readonly idByIdx: string[];
  private me: PlayerState;
  private actor: Actor | null = null;
  private seq = 0;
  private localTick = 0;
  private hist: Hist[] = [];
  private outbox: InputCmd[] = [];
  private lastSnap: Snapshot | null = null;
  private errX = 0;
  private errY = 0;
  private prevX = 0;
  private prevY = 0;
  private alpha = 1; // where the last frame was between the previous tick and the current one
  private readonly clock = new RaceClock();
  private lastFrameT: number | null = null;
  private readonly tracks = new Map<string, RemoteTrack>();
  private ackSeq = 0;
  finishes: FinishEvent[] = [];
  endTick: number | null = null;
  private lastBeep = 99;
  private lastTickSfx = 99;
  corrections = 0;
  private offs: (() => void)[] = [];
  readonly spectator: boolean;
  private lastSnapAt = 0;
  /** draft (차지 대시) + catch-up race (decided by the host) */
  readonly draft: boolean;
  /** Start dash charge (null: spectating, rejoined, or the host's version has no start dash). */
  readonly charge: StartCharge | null = null;
  private lastCatchup = 0;
  private draftFiredAt = -1e9;

  constructor(view: GameView, start: RaceStartPayload, selfId: string, resume?: ResumePayload | null) {
    this.view = view;
    this.start = start;
    this.selfId = selfId;
    this.level = new Level(start.data);
    this.idByIdx = start.players.map((p) => p.id);
    this.spectator = !start.players.some((p) => p.id === selfId);
    this.draft = start.draft === true && start.players.length >= 2;
    this.me = spawnState(this.level);
    this.me.airJumps = start.settings.airJumps;
    view.dashCap = start.settings.dashes ?? 0;
    view.actors.clear();
    for (const p of start.players) {
      const a = view.addActor(p.id, p.look, p.nickname, p.id === selfId);
      if (p.id === selfId) this.actor = a;
    }
    view.follow = this.spectator ? start.players[0]?.id ?? null : selfId;
    for (const p of start.players) if (p.id !== selfId || this.spectator) this.tracks.set(p.id, new RemoteTrack(this.level));
    view.snapCamera();
    if (resume) {
      this.finishes = [...resume.finishes];
      this.endTick = resume.endTick;
      for (const f of this.finishes) { const a = view.actors.get(f.userId); if (a) a.rank = f.rank; }
      if (resume.self) {
        this.me = cloneState(normalizeState(resume.self.state));
        this.seq = this.ackSeq = resume.self.lastSeq;
        this.view.activeCheckpoint = this.me.cpTile;
      }
      this.localTick = Math.max(0, Math.floor(this.serverTickF()));
    }
    this.prevX = this.me.x; this.prevY = this.me.y;
    if (!this.spectator) this.input.attach();
    if (!this.spectator && !resume && start.startDash === true) {
      const charge = this.charge = new StartCharge();
      this.offs.push(listenStartDash((late) => {
        const left = this.countdownMs();
        if (left <= 0) return false;
        playTap(charge.press(left + late));
        return true;
      }));
    }
    this.offs.push(net.on<Snapshot | { seq: number; s: PlayerState } | null>('race:snap', (snap, ack) => this.onSnap(snap as Snapshot, ack as { seq: number; s: PlayerState } | null)));
    this.offs.push(net.on<FinishEvent>('race:finish', (f) => this.onFinish(f)));
  }

  destroy() {
    this.input.detach();
    this.offs.forEach((f) => f());
  }

  serverTickF(): number {
    return (net.serverNow() - this.start.startAt) / TICK_MS;
  }

  // ---------------------------------------------------------------- network events

  private onSnap(snap: Snapshot, ack: { seq: number; s: PlayerState } | null) {
    const at = performance.now();
    this.lastSnapAt = at;
    this.lastSnap = snap;
    const now = this.clock.peek(at) ?? this.serverTickF();
    for (const p of snap.p) this.tracks.get(this.idByIdx[p[0]])?.push(p, snap.t, now);
    if (ack && !this.spectator) {
      this.ackSeq = Math.max(this.ackSeq, ack.seq);
      this.reconcile(ack.seq, ack.s);
    }
  }

  private reconcile(seq: number, server: PlayerState) {
    while (this.hist.length && this.hist[0].seq < seq) this.hist.shift();
    const h = this.hist.length && this.hist[0].seq === seq ? this.hist[0] : null;
    if (h && same(h.s, server)) return; // prediction was right — the common case
    // Rewind to the authoritative state and replay unacknowledged inputs.
    const before = this.drawn();
    const beforeBoost = this.me.draftT > 0;
    const s = cloneState(normalizeState(server));
    this.prevX = s.x; this.prevY = s.y;
    for (const e of this.hist) {
      if (e.seq <= seq) continue;
      this.prevX = s.x; this.prevY = s.y;
      const ev = step(this.level, s, e.bits, e.tick, this.start.settings.airJumps, this.dashes(), e.d);
      if (ev & (EV_PORTAL | EV_RESPAWN)) { this.prevX = s.x; this.prevY = s.y; }
      e.s = cloneState(s);
    }
    this.me = s;
    this.corrections++;
    if (!beforeBoost && s.draftT > 0 && this.actor) {
      // the host granted a draft boost our prediction missed: still give the feedback
      this.draftFiredAt = performance.now();
      this.view.events(this.actor, EV_DRAFT, s);
    }
    // keep drawing the racer where it was and let the difference fade out
    this.errX = this.errY = 0;
    const after = this.drawn();
    const dx = before.x - after.x, dy = before.y - after.y;
    if (Math.abs(dx) < MAX_SMOOTH_ERR && Math.abs(dy) < MAX_SMOOTH_ERR) { this.errX = dx; this.errY = dy; }
    this.view.activeCheckpoint = s.cpTile;
  }

  /** Where the local racer is drawn: between its last two ticks, plus what is left of a correction. */
  private drawn() {
    return {
      x: this.prevX + (this.me.x - this.prevX) * this.alpha + this.errX,
      y: this.prevY + (this.me.y - this.prevY) * this.alpha + this.errY,
    };
  }

  private onFinish(f: FinishEvent) {
    if (this.finishes.some((x) => x.userId === f.userId)) return;
    this.finishes.push(f);
    this.endTick = f.endTick;
    const a = this.view.actors.get(f.userId);
    if (a) a.rank = f.rank;
    if (f.userId === this.selfId) {
      audio.play(f.rank === 1 ? 'win' : 'finish');
      this.view.flash(f.rank === 1 ? '#ffd65c' : '#ffffff', 0.25);
      if (a) this.view.confetti(a.x + PHYS.W / 2, a.y, f.rank === 1 ? 70 : 30);
    } else if (f.rank === 1) {
      audio.play('finish', { vol: 0.6 });
    }
  }

  // ---------------------------------------------------------------- per frame

  frame(_dt: number) {
    const st = this.clock.update(this.serverTickF(), performance.now());
    const ticks = this.lastFrameT === null ? 0 : st - this.lastFrameT;
    this.lastFrameT = st;
    // countdown beeps
    if (st < 0) {
      const n = Math.ceil(-st / 60);
      if (n !== this.lastBeep && n >= 1 && n <= 3) { audio.play('count'); this.lastBeep = n; }
      this.charge?.sound(-st * TICK_MS);
      this.view.tick = 0;
      this.renderRemotes(st);
      return;
    }
    if (this.lastBeep !== 0) { audio.play('go'); this.lastBeep = 0; }
    if (this.endTick !== null && !this.selfFinished()) {
      const left = Math.ceil((this.endTick - st) / 60);
      if (left !== this.lastTickSfx && left >= 1 && left <= 5) { audio.play('tick'); this.lastTickSfx = left; }
    }

    const target = Math.floor(st);
    if (!this.spectator) {
      // tab was asleep: jump ahead (but not past the start dash)
      if (target - this.localTick > 30 && (this.localTick > 1 || !this.charge?.charge)) this.localTick = target;
      let n = 0;
      const others = this.draft ? this.remoteBodies(st) : null;
      while (this.localTick <= target && n < MAX_CATCHUP) {
        const bits = this.me.finished ? 0 : startDashBits(this.charge?.charge ?? 0, this.localTick) ?? this.input.bits();
        const seq = ++this.seq;
        const wasFin = this.me.finished;
        // predicted draft context from the latest snapshot; the host's own decision wins on reconcile
        const d = others ? draftContext(this.level, { x: this.me.x, y: this.me.y, dead: this.me.dead > 0, finished: this.me.finished }, others) : undefined;
        if (d) this.lastCatchup = d.catchup;
        this.prevX = this.me.x; this.prevY = this.me.y;
        const ev = step(this.level, this.me, bits, this.localTick, this.start.settings.airJumps, this.dashes(), d);
        if (ev & (EV_PORTAL | EV_RESPAWN)) { this.prevX = this.me.x; this.prevY = this.me.y; }
        if (ev & EV_DRAFT) this.draftFiredAt = performance.now();
        this.hist.push({ seq, tick: this.localTick, bits, s: cloneState(this.me), d });
        this.outbox.push([seq, this.localTick, bits]);
        this.localTick++;
        n++;
        if (this.actor) {
          this.actor.vy = this.me.vy;
          // local finish effects are cosmetic; the rank comes from the server
          this.view.events(this.actor, wasFin ? ev & ~EV_FINISH : ev, this.me);
        }
        if (ev & EV_CHECKPOINT) this.view.activeCheckpoint = this.me.cpTile;
      }
      if (this.hist.length > 600) this.hist.splice(0, this.hist.length - 600);
      if (this.outbox.length) {
        net.emit('race:input', this.outbox);
        net.emitFast('race:fast', this.hist.filter((h) => h.seq > this.ackSeq).slice(-FAST_INPUTS).map((h): InputCmd => [h.seq, h.tick, h.bits]));
        this.outbox = [];
      }
      this.view.tick = this.localTick;
      // visual error smoothing
      const k = errorDecay(ticks);
      this.errX *= k; this.errY *= k;
      // the newest tick covers [localTick - 1, localTick)
      this.alpha = Math.max(0, Math.min(1, st - (this.localTick - 1)));
      if (Math.abs(this.errX) < 0.05) this.errX = 0;
      if (Math.abs(this.errY) < 0.05) this.errY = 0;
      const a = this.actor!;
      const s = this.me;
      const at = this.drawn();
      a.x = at.x; a.y = at.y; a.vx = s.vx; a.vy = s.vy;
      a.grounded = s.grounded; a.face = s.face; a.dead = s.dead > 0; a.finished = s.finished;
      a.dashing = s.dashT > 0;
      a.drafting = s.draftT > 0;
      this.view.world = s;
    } else {
      this.view.world = null;
      this.view.tick = target;
    }
    this.renderRemotes(st);
  }

  private renderRemotes(st: number) {
    for (const [id, track] of this.tracks) {
      const act = this.view.actors.get(id);
      const p = act && track.sample(st);
      if (!act || !p) continue;
      if (p.events) this.view.events(act, p.events & ~EV_FINISH);
      act.x = p.x; act.y = p.y; act.vx = p.vx; act.vy = p.vy;
      const fl = p.flags;
      act.grounded = (fl & 1) !== 0; act.face = fl & 2 ? -1 : 1; act.dead = (fl & 4) !== 0; act.finished = (fl & 8) !== 0;
      act.dashing = (fl & 32) !== 0;
      act.drafting = (fl & 64) !== 0;
    }
  }

  /** Current playback delay per remote racer in ticks (diagnostics). */
  delays(): number[] { return [...this.tracks.values()].map((t) => Math.round(t.delay * 10) / 10); }

  /** Other racers as of the latest snapshot, extrapolated to `st` (for draft prediction). */
  private remoteBodies(st: number): DraftBody[] {
    const out: DraftBody[] = [];
    const snap = this.lastSnap;
    if (!snap) {
      // before the first snapshot everyone is on the start line
      for (const p of this.start.players) {
        if (p.id === this.selfId) continue;
        out.push({ x: this.level.startX - PHYS.W / 2, y: this.level.startY - PHYS.H, dead: false, finished: false });
      }
      return out;
    }
    // the host applies this input one trip later than now, so look that much further ahead (~ the snapshot's age)
    const ahead = Math.max(0, Math.min(24, (st - snap.t) * 2 - 1));
    for (const p of snap.p) {
      if (this.idByIdx[p[0]] === this.selfId) continue;
      const dead = (p[5] & 4) !== 0, finished = (p[5] & 8) !== 0;
      out.push({ x: p[1] + (dead || finished ? 0 : p[3] * ahead), y: p[2], dead, finished });
    }
    return out;
  }

  /** Local racer's draft gauge / boost / catch-up for the HUD. */
  draftHud(): DraftHud {
    const s = this.me;
    const on = this.draft && !this.spectator;
    return {
      enabled: on,
      gauge: on && s.draftT === 0 && s.draftCd === 0 ? Math.min(1, (s.draftG ?? 0) / DRAFT.FULL) : 0,
      boost: on && s.draftT > 0,
      cooldown: on && s.draftCd > 0,
      catchup: on && !s.finished ? this.lastCatchup : 0,
      firedAt: this.draftFiredAt,
    };
  }

  private dashes(): number {
    return (this.start.settings as { dashes?: number }).dashes ?? 0;
  }

  selfFinished() {
    return this.finishes.some((f) => f.userId === this.selfId);
  }

  /** seconds until the end after the first finisher, or null */
  remaining(): number | null {
    if (this.endTick === null) return null;
    return Math.max(0, (this.endTick - this.serverTickF()) / 60);
  }

  elapsedMs(): number {
    // own clock stops at the finish line; everyone's stops when the race ends
    const mine = this.finishes.find((f) => f.userId === this.selfId);
    if (mine) return mine.ms;
    let t = this.serverTickF();
    if (this.endTick !== null) t = Math.min(t, this.endTick);
    return Math.max(0, t * TICK_MS);
  }

  /** ms until the start (negative once running). */
  countdownMs(): number { return -this.serverTickF() * TICK_MS; }

  countdown(): number {
    const st = this.serverTickF();
    return st < 0 ? Math.ceil(-st / 60) : 0;
  }

  stale(): boolean {
    return performance.now() - this.lastSnapAt > 1500 && this.serverTickF() > 30;
  }

  live(connected: Set<string>): LiveRow[] {
    const fx = Math.max(1, this.level.finishX);
    const rows: LiveRow[] = this.start.players.map((p) => {
      const a = this.view.actors.get(p.id);
      const f = this.finishes.find((x) => x.userId === p.id);
      // the others are drawn a little late: compare where they are now, or everyone sees themselves ahead
      const late = Math.min(12, this.tracks.get(p.id)?.delay ?? 0);
      const x = p.id === this.selfId ? this.me.x : a ? a.x + a.vx * late : 0;
      return { id: p.id, nickname: p.nickname, rank: f ? f.rank : null, progress: f ? 1 : Math.max(0, Math.min(0.999, (x - this.level.startX + 8) / Math.max(1, fx - this.level.startX))), self: p.id === this.selfId, connected: connected.has(p.id) };
    });
    rows.sort((p, q) => (p.rank ?? 99) - (q.rank ?? 99) || q.progress - p.progress);
    return rows;
  }
}

function same(a: PlayerState, b: PlayerState): boolean {
  return Math.abs(a.x - b.x) < 0.01 && Math.abs(a.y - b.y) < 0.01 && Math.abs(a.vx - b.vx) < 0.01 && Math.abs(a.vy - b.vy) < 0.01 &&
    a.grounded === b.grounded && a.dead === b.dead && a.finished === b.finished && a.riding === b.riding && a.coyote === b.coyote && a.buf === b.buf &&
    a.dash === (b.dash ?? 0) && a.dashT === (b.dashT ?? 0) && a.sw === (b.sw ?? 0) && a.swCd === (b.swCd ?? 0) &&
    a.portalLock === (b.portalLock ?? -1) && sameArr(a.gone, b.gone) && sameArr(a.crumb, b.crumb) &&
    a.draftG === (b.draftG ?? 0) && a.draftT === (b.draftT ?? 0) && a.draftCd === (b.draftCd ?? 0);
}

function sameArr(a: number[] | undefined, b: number[] | undefined): boolean {
  const x = a ?? [], y = b ?? [];
  if (x.length !== y.length) return false;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}
