// Authoritative race simulation run by the room host (ported from the old Node server).
import { Level, type MapData, type MapSettings } from '../map.ts';
import {
  spawnState, step, packFlags, draftContext, TICK_MS, INPUT_MASK, IN_LEFT, IN_RIGHT, EV_FINISH, EV_JUMP, EV_AIRJUMP, EV_PAD, EV_CHECKPOINT,
  type PlayerState, type DraftCtx, type DraftBody,
} from '../physics.ts';
import type { Look } from '../cosmetics.ts';
import {
  FINISH_GRACE_SEC, COUNTDOWN_MS,
  type RaceStartPayload, type Snapshot, type SnapPlayer, type FinishEvent, type InputCmd, type RaceResultRow,
} from '../protocol.ts';

export const GRACE_TICKS = FINISH_GRACE_SEC * 60;

export interface RacePlayer {
  id: string;
  idx: number;
  nickname: string;
  look: Look;
  state: PlayerState;
  queue: InputCmd[];
  lastSeq: number;
  lastTick: number;
  steps: number;
  events: number;
  finishTick: number | null;
  rank: number | null;
  counters: { jumps: number; pads: number; checkpoints: number };
}

export function randomId(prefix: string, len = 8): string {
  let s = '';
  while (s.length < len) s += Math.random().toString(36).slice(2);
  return prefix + s.slice(0, len);
}

/** Draft context for racer i of a field of authoritative states (undefined = draft off). */
export function raceDraftCtx(level: Level, states: PlayerState[], i: number): DraftCtx | undefined {
  if (states.length < 2) return undefined;
  const body = (s: PlayerState): DraftBody => ({ x: s.x, y: s.y, dead: s.dead > 0, finished: s.finished });
  const others: DraftBody[] = [];
  for (let j = 0; j < states.length; j++) if (j !== i) others.push(body(states[j]));
  return draftContext(level, body(states[i]), others);
}

/**
 * Re-run a whole race from the host's step log ([playerIdx, serverTick, effTick, bits] per step,
 * in the exact order the host executed them). Drafting depends on every racer's position, so a
 * race can't be verified per player like a solo record; replaying everyone together reproduces
 * the host's draft decisions bit-for-bit. Returns the finish server tick per racer (null = DNF).
 */
export function replayRace(level: Level, settings: Pick<MapSettings, 'airJumps' | 'dashes'>, players: number, log: ArrayLike<number>, draft: boolean): (number | null)[] {
  const states: PlayerState[] = [];
  for (let i = 0; i < players; i++) { const st = spawnState(level); st.airJumps = settings.airJumps; states.push(st); }
  const fin: (number | null)[] = new Array(players).fill(null);
  const useDraft = draft && players >= 2;
  for (let k = 0; k + 3 < log.length; k += 4) {
    const i = log[k], serverTick = log[k + 1], eff = log[k + 2], bits = log[k + 3] & INPUT_MASK;
    if (!(i >= 0 && i < players)) return fin.map(() => null);
    const s = states[i];
    const was = s.finished;
    const ev = step(level, s, bits, eff, settings.airJumps, settings.dashes ?? 0, useDraft ? raceDraftCtx(level, states, i) : undefined);
    if ((ev & EV_FINISH) && !was && fin[i] === null) fin[i] = serverTick;
  }
  return fin;
}

/**
 * Validate a reported race result against a step log: every finisher's time and the finish order
 * must be exactly what the replay produces, and DNFs must not have finished.
 */
export function verifyRaceResult(level: Level, settings: Pick<MapSettings, 'airJumps' | 'dashes'>, ids: string[], log: ArrayLike<number>, draft: boolean, rows: Pick<RaceResultRow, 'userId' | 'finished' | 'ms' | 'rank'>[]): boolean {
  const fin = replayRace(level, settings, ids.length, log, draft);
  if (rows.length !== ids.length) return false;
  for (const r of rows) {
    const i = ids.indexOf(r.userId);
    if (i < 0) return false;
    const t = fin[i];
    if (r.finished !== (t !== null)) return false;
    if (t !== null && r.ms !== Math.round(t * TICK_MS)) return false;
  }
  // finishers are ranked 1..n by finish tick
  const finRows = rows.filter((r) => r.finished).sort((a, b) => a.rank - b.rank);
  for (let k = 0; k < finRows.length; k++) {
    if (finRows[k].rank !== k + 1) return false;
    if (k > 0 && fin[ids.indexOf(finRows[k].userId)]! < fin[ids.indexOf(finRows[k - 1].userId)]!) return false;
  }
  return true;
}

export class Race {
  readonly id = randomId('r-');
  readonly level: Level;
  readonly players = new Map<string, RacePlayer>();
  readonly order: RacePlayer[] = [];
  readonly finishes: FinishEvent[] = [];
  endTick: number | null = null;
  lastSnapTick = -1;
  ended = false;
  readonly mapId: string;
  readonly mapName: string;
  readonly settings: MapSettings;
  readonly data: MapData;
  readonly startAt: number;
  /** draft (slipstream) + catch-up on: multiplayer races only */
  readonly draft: boolean;
  /** step log [playerIdx, serverTick, effTick, bits] in execution order (see replayRace) */
  readonly log: number[] = [];
  private readonly now: () => number;
  private readonly states: PlayerState[] = [];

  constructor(mapId: string, mapName: string, settings: MapSettings, data: MapData,
    members: { id: string; nickname: string; look: Look }[], now: () => number, opts: { draft?: boolean } = {}) {
    this.mapId = mapId;
    this.mapName = mapName;
    this.settings = settings;
    this.data = data;
    this.now = now;
    this.level = new Level(data);
    this.startAt = now() + COUNTDOWN_MS;
    members.forEach((m, idx) => {
      const st = spawnState(this.level);
      st.airJumps = settings.airJumps;
      const p: RacePlayer = {
        id: m.id, idx, nickname: m.nickname, look: m.look, state: st, queue: [],
        lastSeq: 0, lastTick: -1, steps: 0, events: 0, finishTick: null, rank: null,
        counters: { jumps: 0, pads: 0, checkpoints: 0 },
      };
      this.players.set(m.id, p);
      this.order.push(p);
      this.states.push(st);
    });
    this.draft = opts.draft !== false && members.length >= 2;
  }

  tickNow(): number {
    return Math.floor((this.now() - this.startAt) / TICK_MS);
  }

  startPayload(): RaceStartPayload {
    return {
      raceId: this.id, mapId: this.mapId, mapName: this.mapName, settings: this.settings, data: this.data,
      startAt: this.startAt, serverNow: this.now(), draft: this.draft, startDash: true,
      players: this.order.map((p) => ({ id: p.id, nickname: p.nickname, look: p.look })),
    };
  }

  /** `contiguous`: from the unreliable channel. Commands after a gap are ignored, the reliable copy fills it. */
  pushInputs(userId: string, cmds: unknown, contiguous = false) {
    const p = this.players.get(userId);
    if (!p || !Array.isArray(cmds)) return;
    for (const c of cmds.slice(0, 64)) {
      if (!Array.isArray(c) || c.length !== 3) continue;
      const [seq, tick, bits] = c as number[];
      if (!Number.isInteger(seq) || !Number.isInteger(tick) || !Number.isInteger(bits)) continue;
      if (seq <= p.lastSeq) continue;
      const last = p.queue.length ? p.queue[p.queue.length - 1][0] : p.lastSeq;
      if (seq <= last) continue;
      if (contiguous && seq !== last + 1) return;
      p.queue.push([seq, tick, bits & INPUT_MASK]);
    }
    if (p.queue.length > 240) p.queue.splice(0, p.queue.length - 240);
  }

  /** Advance the authoritative simulation. Returns finish events produced this update. */
  update(serverTick: number): FinishEvent[] {
    const out: FinishEvent[] = [];
    if (serverTick < 0) return out;
    const dashes = this.settings.dashes ?? 0;
    for (const p of this.order) {
      while (p.queue.length) {
        const [seq, tick, rawBits] = p.queue[0];
        let bits = rawBits;
        if (tick > serverTick + 2) break; // from the future: wait for real time to catch up
        if (p.steps >= serverTick + 6) break; // speed-hack guard: never more steps than elapsed time
        p.queue.shift();
        let eff = Math.max(p.lastTick, Math.min(serverTick + 2, Math.max(tick, serverTick - 90)));
        if ((bits & (IN_LEFT | IN_RIGHT)) === (IN_LEFT | IN_RIGHT)) {
          // start dash marker: only as a racer's very first two inputs, however late they arrive
          if (tick === p.steps && p.steps < 2) eff = tick;
          else bits = IN_RIGHT;
        }
        p.lastTick = eff;
        p.lastSeq = seq;
        p.steps++;
        const wasFinished = p.state.finished;
        this.log.push(p.idx, serverTick, eff, bits);
        const ctx = this.draft ? raceDraftCtx(this.level, this.states, p.idx) : undefined;
        const ev = step(this.level, p.state, bits, eff, this.settings.airJumps, dashes, ctx);
        p.events |= ev;
        if (ev & (EV_JUMP | EV_AIRJUMP)) p.counters.jumps++;
        if (ev & EV_PAD) p.counters.pads++;
        if (ev & EV_CHECKPOINT) p.counters.checkpoints++;
        if ((ev & EV_FINISH) && !wasFinished && p.finishTick === null) {
          p.finishTick = serverTick;
          p.rank = this.finishes.length + 1;
          if (this.endTick === null) this.endTick = serverTick + GRACE_TICKS;
          const fe: FinishEvent = { userId: p.id, rank: p.rank, ms: Math.round(serverTick * TICK_MS), endTick: this.endTick };
          this.finishes.push(fe);
          out.push(fe);
        }
      }
    }
    return out;
  }

  snapshot(serverTick: number): Snapshot {
    const r2 = (v: number) => Math.round(v * 100) / 100;
    const p: SnapPlayer[] = this.order.map((pl) => {
      const s = pl.state;
      const ev = pl.events;
      pl.events = 0;
      return [pl.idx, r2(s.x), r2(s.y), r2(s.vx), r2(s.vy), packFlags(s), pl.lastSeq, ev, pl.lastTick];
    });
    return { t: serverTick, p };
  }

  /** Final standings: finishers by rank, everyone else DNF sharing the last rank. */
  rows(): RaceResultRow[] {
    const finishers = this.order.filter((p) => p.finishTick !== null).sort((a, b) => a.rank! - b.rank!);
    const dnf = this.order.filter((p) => p.finishTick === null);
    const rows: RaceResultRow[] = [];
    for (const p of finishers) {
      rows.push({ userId: p.id, nickname: p.nickname, look: p.look, rank: p.rank!, finished: true, ms: Math.round(p.finishTick! * TICK_MS), counters: { ...p.counters } });
    }
    for (const p of dnf) {
      rows.push({ userId: p.id, nickname: p.nickname, look: p.look, rank: finishers.length + 1, finished: false, ms: null, counters: { ...p.counters } });
    }
    return rows;
  }
}
