// Beam-search "bot" used by tests to prove official maps are completable,
// and to produce realistic input streams for the multiplayer load test.
import { Level } from './map.ts';
import { spawnState, step, cloneState, EV_DIE, EV_FINISH, IN_LEFT, IN_RIGHT, IN_JUMP, type PlayerState } from './physics.ts';

interface Node {
  s: PlayerState;
  parent: Node | null;
  action: number;
  best: number;
}

const ACTIONS = [IN_RIGHT, IN_RIGHT | IN_JUMP, 0, IN_JUMP, IN_LEFT, IN_LEFT | IN_JUMP];
const HOLD = 4;

export function solve(level: Level, airJumps: number, opts: { beam?: number; maxTicks?: number } = {}): number[] | null {
  const beam = opts.beam ?? 500;
  const maxTicks = opts.maxTicks ?? 60 * 240;
  let frontier: Node[] = [{ s: spawnState(level), parent: null, action: 0, best: 0 }];
  let tick = 0;
  while (tick < maxTicks && frontier.length) {
    const next = new Map<string, Node>();
    for (const n of frontier) {
      for (const a of ACTIONS) {
        const s = cloneState(n.s);
        let dead = false;
        let fin = false;
        for (let k = 0; k < HOLD; k++) {
          const ev = step(level, s, a, tick + k, airJumps);
          if (ev & EV_DIE) { dead = true; break; }
          if (ev & EV_FINISH) { fin = true; break; }
        }
        if (dead) continue;
        const node: Node = { s, parent: n, action: a, best: Math.max(n.best, s.x) };
        if (fin) return unroll(node);
        const key = `${Math.round(s.x / 5)},${Math.round(s.y / 5)},${s.grounded ? 1 : 0},${s.vy < -1 ? 1 : s.vy > 1 ? 2 : 0},${s.airJumps}`;
        const prev = next.get(key);
        if (!prev || prev.best < node.best) next.set(key, node);
      }
    }
    tick += HOLD;
    const arr = [...next.values()];
    arr.sort((p, q) => q.s.x + q.best * 0.5 - (p.s.x + p.best * 0.5));
    frontier = arr.slice(0, beam);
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
  for (const a of acts) for (let k = 0; k < HOLD; k++) out.push(a);
  return out;
}
