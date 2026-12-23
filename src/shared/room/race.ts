// Authoritative race simulation run by the room host (ported from the old Node server).
import { Level, type MapData, type MapSettings } from '../map.ts';
import {
  spawnState, step, packFlags, TICK_MS, INPUT_MASK, EV_FINISH, EV_JUMP, EV_AIRJUMP, EV_PAD, EV_CHECKPOINT, type PlayerState,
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
  private readonly now: () => number;

  constructor(mapId: string, mapName: string, settings: MapSettings, data: MapData,
    members: { id: string; nickname: string; look: Look }[], now: () => number) {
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
    });
  }

  tickNow(): number {
    return Math.floor((this.now() - this.startAt) / TICK_MS);
  }

  startPayload(): RaceStartPayload {
    return {
      raceId: this.id, mapId: this.mapId, mapName: this.mapName, settings: this.settings, data: this.data,
      startAt: this.startAt, serverNow: this.now(),
      players: this.order.map((p) => ({ id: p.id, nickname: p.nickname, look: p.look })),
    };
  }

  pushInputs(userId: string, cmds: unknown) {
    const p = this.players.get(userId);
    if (!p || !Array.isArray(cmds)) return;
    for (const c of cmds.slice(0, 64)) {
      if (!Array.isArray(c) || c.length !== 3) continue;
      const [seq, tick, bits] = c as number[];
      if (!Number.isInteger(seq) || !Number.isInteger(tick) || !Number.isInteger(bits)) continue;
      if (seq <= p.lastSeq) continue;
      const last = p.queue.length ? p.queue[p.queue.length - 1][0] : p.lastSeq;
      if (seq <= last) continue;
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
        const [seq, tick, bits] = p.queue[0];
        if (tick > serverTick + 2) break; // from the future: wait for real time to catch up
        if (p.steps >= serverTick + 6) break; // speed-hack guard: never more steps than elapsed time
        p.queue.shift();
        const eff = Math.max(p.lastTick, Math.min(serverTick + 2, Math.max(tick, serverTick - 90)));
        p.lastTick = eff;
        p.lastSeq = seq;
        p.steps++;
        const wasFinished = p.state.finished;
        const ev = step(this.level, p.state, bits, eff, this.settings.airJumps, dashes);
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
      return [pl.idx, r2(s.x), r2(s.y), r2(s.vx), r2(s.vy), packFlags(s), pl.lastSeq, ev];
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
