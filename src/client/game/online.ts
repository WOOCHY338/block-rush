// Online race client: client-side prediction + server reconciliation for the local player,
// snapshot interpolation for remote players. The server decides finishes, ranks and the end.
import { Level } from '../../shared/map.ts';
import {
  spawnState, step, cloneState, normalizeState, draftContext, TICK_MS, EV_CHECKPOINT, EV_FINISH, EV_DRAFT, DRAFT, P as PHYS,
  type PlayerState, type DraftCtx, type DraftBody,
} from '../../shared/physics.ts';
import type { RaceStartPayload, Snapshot, FinishEvent, ResumePayload, InputCmd } from '../../shared/protocol.ts';
import { GameView, type Actor } from './view.ts';
import { Input } from './input.ts';
import { audio } from './audio/audio.ts';
import { net } from '../net/socket.ts';

const INTERP_TICKS = 7; // ~117 ms behind the server for remote players
const MAX_CATCHUP = 10;

interface Hist { seq: number; tick: number; bits: number; s: PlayerState; d: DraftCtx | undefined }

/** HUD view of the local racer's draft (슬립스트림) state. */
export interface DraftHud {
  enabled: boolean;
  gauge: number; // 0..1 while charging
  boost: boolean; // boost active
  cooldown: boolean;
  catchup: number; // 0..1 (추격 bonus)
  /** performance.now() of the last boost start (for the "드래프트!" pop) */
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
  private snaps: Snapshot[] = [];
  private errX = 0;
  private errY = 0;
  private prevX = 0;
  private prevY = 0;
  finishes: FinishEvent[] = [];
  endTick: number | null = null;
  private lastBeep = 99;
  private lastTickSfx = 99;
  corrections = 0;
  private offs: (() => void)[] = [];
  readonly spectator: boolean;
  private lastSnapAt = 0;
  /** draft (슬립스트림) + catch-up race (decided by the host) */
  readonly draft: boolean;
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
    view.snapCamera();
    if (resume) {
      this.finishes = [...resume.finishes];
      this.endTick = resume.endTick;
      for (const f of this.finishes) { const a = view.actors.get(f.userId); if (a) a.rank = f.rank; }
      if (resume.self) {
        this.me = cloneState(normalizeState(resume.self.state));
        this.seq = resume.self.lastSeq;
        this.view.activeCheckpoint = this.me.cpTile;
      }
      this.localTick = Math.max(0, Math.floor(this.serverTickF()));
    }
    if (!this.spectator) this.input.attach();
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
    this.lastSnapAt = performance.now();
    this.snaps.push(snap);
    if (this.snaps.length > 40) this.snaps.shift();
    if (ack && !this.spectator) this.reconcile(ack.seq, ack.s);
  }

  private reconcile(seq: number, server: PlayerState) {
    while (this.hist.length && this.hist[0].seq < seq) this.hist.shift();
    const h = this.hist.length && this.hist[0].seq === seq ? this.hist[0] : null;
    if (h && same(h.s, server)) return; // prediction was right — the common case
    // Rewind to the authoritative state and replay unacknowledged inputs.
    const beforeX = this.me.x, beforeY = this.me.y;
    const beforeBoost = this.me.draftT > 0;
    const s = cloneState(normalizeState(server));
    for (const e of this.hist) {
      if (e.seq <= seq) continue;
      step(this.level, s, e.bits, e.tick, this.start.settings.airJumps, this.dashes(), e.d);
      e.s = cloneState(s);
    }
    this.me = s;
    this.corrections++;
    if (!beforeBoost && s.draftT > 0 && this.actor) {
      // the host granted a draft boost our prediction missed: still give the feedback
      this.draftFiredAt = performance.now();
      this.view.events(this.actor, EV_DRAFT, s);
    }
    const dx = beforeX - s.x, dy = beforeY - s.y;
    if (Math.abs(dx) < 48 && Math.abs(dy) < 48) { this.errX += dx; this.errY += dy; }
    this.prevX = s.x; this.prevY = s.y;
    this.view.activeCheckpoint = s.cpTile;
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
    const st = this.serverTickF();
    // countdown beeps
    if (st < 0) {
      const n = Math.ceil(-st / 60);
      if (n !== this.lastBeep && n >= 1 && n <= 3) { audio.play('count'); this.lastBeep = n; }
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
      if (target - this.localTick > 30) this.localTick = target; // tab was asleep: jump ahead
      let n = 0;
      this.prevX = this.me.x; this.prevY = this.me.y;
      const others = this.draft ? this.remoteBodies(st) : null;
      while (this.localTick <= target && n < MAX_CATCHUP) {
        const bits = this.me.finished ? 0 : this.input.bits();
        const seq = ++this.seq;
        const wasFin = this.me.finished;
        // predicted draft context from the latest snapshot; the host's own decision wins on reconcile
        const d = others ? draftContext(this.level, { x: this.me.x, y: this.me.y, dead: this.me.dead > 0, finished: this.me.finished }, others) : undefined;
        if (d) this.lastCatchup = d.catchup;
        const ev = step(this.level, this.me, bits, this.localTick, this.start.settings.airJumps, this.dashes(), d);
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
        this.outbox = [];
      }
      this.view.tick = this.localTick;
      // visual error smoothing
      this.errX *= 0.82; this.errY *= 0.82;
      if (Math.abs(this.errX) < 0.05) this.errX = 0;
      if (Math.abs(this.errY) < 0.05) this.errY = 0;
      const a = this.actor!;
      const s = this.me;
      a.x = s.x + this.errX; a.y = s.y + this.errY; a.vx = s.vx; a.vy = s.vy;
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
    const rt = st - INTERP_TICKS;
    const snaps = this.snaps;
    if (!snaps.length) return;
    let a = snaps[0], b = snaps[snaps.length - 1];
    for (let i = 0; i < snaps.length - 1; i++) {
      if (snaps[i].t <= rt && snaps[i + 1].t >= rt) { a = snaps[i]; b = snaps[i + 1]; break; }
    }
    if (rt > b.t) a = b; // extrapolation is not attempted: hold the latest
    const k = b.t === a.t ? 1 : Math.max(0, Math.min(1, (rt - a.t) / (b.t - a.t)));
    // fire queued events for snapshots that have now been "reached"
    for (const s of snaps) {
      if ((s as Snapshot & { fired?: boolean }).fired || s.t > rt) continue;
      (s as Snapshot & { fired?: boolean }).fired = true;
      for (const p of s.p) {
        const id = this.idByIdx[p[0]];
        if (id === this.selfId || !p[7]) continue;
        const act = this.view.actors.get(id);
        if (act) this.view.events(act, p[7] & ~EV_FINISH);
      }
    }
    for (const pb of b.p) {
      const id = this.idByIdx[pb[0]];
      if (id === this.selfId && !this.spectator) continue;
      const act = this.view.actors.get(id);
      if (!act) continue;
      const pa = a.p.find((q) => q[0] === pb[0]) ?? pb;
      const jump = Math.abs(pb[1] - pa[1]) > 40 || Math.abs(pb[2] - pa[2]) > 40; // respawn teleport
      act.x = jump ? pb[1] : pa[1] + (pb[1] - pa[1]) * k;
      act.y = jump ? pb[2] : pa[2] + (pb[2] - pa[2]) * k;
      act.vx = pb[3]; act.vy = pb[4];
      const fl = pb[5];
      act.grounded = (fl & 1) !== 0; act.face = fl & 2 ? -1 : 1; act.dead = (fl & 4) !== 0; act.finished = (fl & 8) !== 0;
      act.dashing = (fl & 32) !== 0;
      act.drafting = (fl & 64) !== 0;
    }
  }

  /** Other racers as of the latest snapshot, extrapolated to `st` (for draft prediction). */
  private remoteBodies(st: number): DraftBody[] {
    const out: DraftBody[] = [];
    const snap = this.snaps[this.snaps.length - 1];
    if (!snap) {
      // before the first snapshot everyone is on the start line
      for (const p of this.start.players) {
        if (p.id === this.selfId) continue;
        out.push({ x: this.level.startX - PHYS.W / 2, y: this.level.startY - PHYS.H, dead: false, finished: false });
      }
      return out;
    }
    const ahead = Math.max(0, Math.min(12, st - snap.t));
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
      const x = p.id === this.selfId ? this.me.x : a?.x ?? 0;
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
