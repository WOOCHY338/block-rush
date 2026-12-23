// Beam-search "bot" used by tests to prove official maps are completable,
// and to produce realistic input streams for the multiplayer load test.
import { Level } from './map.ts';
import { spawnState, step, cloneState, beatPhase, EV_DIE, EV_FINISH, IN_LEFT, IN_RIGHT, IN_JUMP, IN_DASH, type PlayerState } from './physics.ts';

interface Node {
  s: PlayerState;
  parent: Node | null;
  action: number;
  best: number;
}

const BASE_ACTIONS = [IN_RIGHT, IN_RIGHT | IN_JUMP, 0, IN_JUMP, IN_LEFT, IN_LEFT | IN_JUMP];
const DASH_ACTIONS = [IN_RIGHT | IN_DASH, IN_RIGHT | IN_JUMP | IN_DASH, IN_LEFT | IN_DASH];
const HOLD = 4;

/** The dash bit is an edge trigger: only the first tick of a held action presses it. */
function bitsAt(a: number, k: number): number {
  return k === 0 ? a : a & ~IN_DASH;
}

export function solve(level: Level, airJumps: number, opts: { beam?: number; maxTicks?: number; dashes?: number; stats?: { bestX: number; ticks: number } } = {}): number[] | null {
  const beam = opts.beam ?? 500;
  const maxTicks = opts.maxTicks ?? 60 * 240;
  const dashes = opts.dashes ?? 0;
  const gim = level.gimmicks || dashes > 0;
  const actions = gim ? [...BASE_ACTIONS, ...DASH_ACTIONS] : BASE_ACTIONS;
  // same initial state as verifyRun(): charges refill on the first grounded tick
  const start = spawnState(level);
  let frontier: Node[] = [{ s: start, parent: null, action: 0, best: 0 }];
  let tick = 0;
  while (tick < maxTicks && frontier.length) {
    const next = new Map<string, Node>();
    for (const n of frontier) {
      for (const a of actions) {
        if ((a & IN_DASH) && n.s.dash <= 0) continue;
        const s = cloneState(n.s);
        let dead = false;
        let fin = false;
        for (let k = 0; k < HOLD; k++) {
          const ev = step(level, s, bitsAt(a, k), tick + k, airJumps, dashes);
          if (ev & EV_DIE) { dead = true; break; }
          if (ev & EV_FINISH) { fin = true; break; }
        }
        if (dead) continue;
        const node: Node = { s, parent: n, action: a, best: Math.max(n.best, s.x) };
        if (fin) return unroll(node);
        let key = `${Math.round(s.x / 5)},${Math.round(s.y / 5)},${s.grounded ? 1 : 0},${s.vy < -1 ? 1 : s.vy > 1 ? 2 : 0},${s.airJumps}`;
        if (gim) {
          key += `|${s.dash},${s.dashT > 0 ? 1 : 0},${s.sw},${beatPhase(tick + HOLD)},${Math.round(s.vx)},${s.gone.length},${s.crumb.length}`;
        }
        const prev = next.get(key);
        if (!prev || prev.best < node.best) next.set(key, node);
      }
    }
    tick += HOLD;
    const arr = [...next.values()];
    arr.sort((p, q) => q.s.x + q.best * 0.5 - (p.s.x + p.best * 0.5));
    frontier = arr.slice(0, beam);
    if (opts.stats && frontier.length) { opts.stats.bestX = Math.max(opts.stats.bestX, frontier[0].best); opts.stats.ticks = tick; }
  }
  return null;
}

function unroll(n: Node): number[] {
  const acts: number[] = [];
  let c: Node | null = n;
  while (c && c.parent) {
    acts.push(c.action);
    c = c.parent;
  }
  acts.reverse();
  const out: number[] = [];
  for (const a of acts) for (let k = 0; k < HOLD; k++) out.push(bitsAt(a, k));
  return out;
}
