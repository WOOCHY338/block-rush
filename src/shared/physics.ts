// Deterministic fixed-step platformer physics (60 ticks/s), shared by client prediction,
// local play and the authoritative server. Only + - * / and floor/abs/min/max are used so
// results are bit-identical across JS engines.
import { TILE, T, hazardBox } from './tiles.ts';
import { Level, moverPos, MOVER_THICK } from './map.ts';

export const TICK_RATE = 60;
export const TICK_MS = 1000 / TICK_RATE;

export const IN_LEFT = 1;
export const IN_RIGHT = 2;
export const IN_JUMP = 4;

export const EV_JUMP = 1;
export const EV_LAND = 2;
export const EV_PAD = 4;
export const EV_DIE = 8;
export const EV_RESPAWN = 16;
export const EV_CHECKPOINT = 32;
export const EV_FINISH = 64;
export const EV_AIRJUMP = 128;

export const P = {
  W: 10,
  H: 13,
  MAX_RUN: 2.75,
  GROUND_ACCEL: 0.42,
  GROUND_DECEL: 0.5,
  TURN_ACCEL: 0.8,
  AIR_ACCEL: 0.3,
  AIR_DECEL: 0.1,
  GRAVITY: 0.23,
  FALL_MULT: 1.55,
  CUT_MULT: 2.1,
  APEX_MULT: 0.55,
  APEX_RANGE: 0.65,
  JUMP_VEL: -4.9,
  AIR_JUMP_VEL: -4.3,
  PAD_VEL: -8.2,
  MAX_FALL: 6.2,
  COYOTE: 6,
  BUFFER: 7,
  DEAD_TICKS: 40,
};

export interface PlayerState {
  x: number; // hitbox left (px)
  y: number; // hitbox top (px)
  vx: number;
  vy: number;
  face: number; // 1 right, -1 left
  grounded: boolean;
  coyote: number;
  buf: number;
  held: boolean; // jump held last tick
  airJumps: number;
  riding: number; // mover index or -1
  dead: number; // ticks left in death state
  cpX: number; // respawn (bottom-centre px)
  cpY: number;
  cpTile: number; // tile index of last checkpoint (-1 = start)
  finished: boolean;
  airTicks: number;
  boost: boolean; // launched by a pad: jump-cut gravity disabled while rising
}

export function spawnState(level: Level): PlayerState {
  return {
    x: level.startX - P.W / 2,
    y: level.startY - P.H,
    vx: 0, vy: 0, face: 1, grounded: false, coyote: 0, buf: 0, held: false,
    airJumps: 0, riding: -1, dead: 0,
    cpX: level.startX, cpY: level.startY, cpTile: -1, finished: false, airTicks: 0, boost: false,
  };
}

export function cloneState(s: PlayerState): PlayerState {
  return { ...s };
}

function approach(v: number, target: number, amt: number): number {
  return v < target ? Math.min(v + amt, target) : Math.max(v - amt, target);
}

const EPS = 0.001;

function hitsSolid(level: Level, x: number, y: number, w: number, h: number): boolean {
  const x0 = Math.floor(x / TILE), x1 = Math.floor((x + w - EPS) / TILE);
  const y0 = Math.floor(y / TILE), y1 = Math.floor((y + h - EPS) / TILE);
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) if (level.solid(tx, ty)) return true;
  return false;
}

/**
 * Advance one player by one tick. `tick` is the race tick (drives moving platforms).
 * Returns event bit flags.
 */
export function step(level: Level, s: PlayerState, input: number, tick: number, airJumpsAllowed: number): number {
  let ev = 0;
  if (s.finished) {
    // keep a little momentum, slow to a stop on the ground
    s.vx = approach(s.vx, 0, 0.12);
    input = 0;
  }

  if (s.dead > 0) {
    s.dead--;
    s.vy = Math.min(s.vy + P.GRAVITY, P.MAX_FALL);
    s.x += s.vx;
    s.y += s.vy;
    s.vx *= 0.92;
    if (s.dead === 0) {
      s.x = s.cpX - P.W / 2;
      s.y = s.cpY - P.H;
      s.vx = 0; s.vy = 0; s.grounded = false; s.riding = -1; s.coyote = 0; s.buf = 0;
      s.airJumps = airJumpsAllowed; s.boost = false;
      ev |= EV_RESPAWN;
    }
    return ev;
  }

  // --- ride moving platform
  if (s.riding >= 0) {
    const m = level.movers[s.riding];
    if (m) {
      const a = moverPos(m, tick - 1), b = moverPos(m, tick);
      const dx = b.x - a.x, dy = b.y - a.y;
      if (dx !== 0) moveX(level, s, dx);
      s.y += dy;
    }
  }

  const left = (input & IN_LEFT) !== 0, right = (input & IN_RIGHT) !== 0;
  const jump = (input & IN_JUMP) !== 0;
  const dir = (right ? 1 : 0) - (left ? 1 : 0);

  // --- horizontal
  if (dir !== 0) {
    s.face = dir;
    if (s.grounded) {
      const turning = s.vx !== 0 && Math.sign(s.vx) !== dir;
      s.vx = approach(s.vx, dir * P.MAX_RUN, turning ? P.TURN_ACCEL : P.GROUND_ACCEL);
    } else {
      s.vx = approach(s.vx, dir * P.MAX_RUN, Math.sign(s.vx) !== dir ? P.AIR_ACCEL * 1.4 : P.AIR_ACCEL);
    }
  } else {
    s.vx = approach(s.vx, 0, s.grounded ? P.GROUND_DECEL : P.AIR_DECEL);
  }

  // --- jump buffering / coyote
  if (jump && !s.held) s.buf = P.BUFFER;
  else if (s.buf > 0) s.buf--;
  if (s.grounded) { s.coyote = P.COYOTE; s.airJumps = airJumpsAllowed; }
  else if (s.coyote > 0) s.coyote--;

  if (s.buf > 0) {
    if (s.coyote > 0) {
      s.vy = P.JUMP_VEL;
      s.buf = 0; s.coyote = 0; s.grounded = false; s.riding = -1; s.boost = false;
      ev |= EV_JUMP;
    } else if (s.airJumps > 0 && jump && !s.held) {
      s.vy = P.AIR_JUMP_VEL;
      s.airJumps--; s.buf = 0;
      ev |= EV_AIRJUMP;
    }
  }

  // --- gravity (variable jump height, apex hang, fast fall)
  let g = P.GRAVITY;
  if (s.vy > 0) g *= P.FALL_MULT;
  else if (s.vy < 0 && !jump && !s.boost) g *= P.CUT_MULT;
  if (s.vy >= 0) s.boost = false;
  if (jump && Math.abs(s.vy) < P.APEX_RANGE) g *= P.APEX_MULT;
  s.vy = Math.min(s.vy + g, P.MAX_FALL);
  s.held = jump;

  // --- move & collide
  moveX(level, s, s.vx);
  const wasGrounded = s.grounded;
  const prevBottom = s.y + P.H;
  s.y += s.vy;
  s.grounded = false;
  s.riding = -1;
  const x0 = Math.floor(s.x / TILE), x1 = Math.floor((s.x + P.W - EPS) / TILE);
  if (s.vy > 0) {
    const bottom = s.y + P.H;
    const ty = Math.floor((bottom - EPS) / TILE);
    for (let tx = x0; tx <= x1; tx++) {
      const top = ty * TILE;
      if (level.solid(tx, ty) || (level.oneWay(tx, ty) && prevBottom <= top + EPS)) {
        s.y = top - P.H; s.vy = 0; s.grounded = true;
        break;
      }
    }
    // moving platforms (top surface only)
    if (!s.grounded) {
      for (let i = 0; i < level.movers.length; i++) {
        const m = level.movers[i];
        const b = moverPos(m, tick), a = moverPos(m, tick - 1);
        const mw = m.w * TILE;
        if (s.x + P.W <= b.x + 0.5 || s.x >= b.x + mw - 0.5) continue;
        const bottomNow = s.y + P.H;
        if (prevBottom <= a.y + EPS + 0.5 && bottomNow >= b.y) {
          s.y = b.y - P.H; s.vy = 0; s.grounded = true; s.riding = i;
          break;
        }
      }
    }
  } else if (s.vy < 0) {
    const ty = Math.floor(s.y / TILE);
    for (let tx = x0; tx <= x1; tx++) {
      if (level.solid(tx, ty)) {
        s.y = (ty + 1) * TILE; s.vy = 0;
        break;
      }
    }
  } else {
    // vy == 0: check support below (walking off ledges / standing)
    const ty = Math.floor((s.y + P.H + 0.5) / TILE);
    for (let tx = x0; tx <= x1; tx++) {
      if ((level.solid(tx, ty) || level.oneWay(tx, ty)) && Math.abs(s.y + P.H - ty * TILE) < 0.6) {
        s.grounded = true; break;
      }
    }
    if (!s.grounded) {
      for (let i = 0; i < level.movers.length; i++) {
        const m = level.movers[i];
        const b = moverPos(m, tick);
        if (s.x + P.W <= b.x + 0.5 || s.x >= b.x + m.w * TILE - 0.5) continue;
        if (Math.abs(s.y + P.H - b.y) < 1.5) { s.y = b.y - P.H; s.grounded = true; s.riding = i; break; }
      }
    }
  }
  if (s.grounded && !wasGrounded && s.airTicks > 2) ev |= EV_LAND;
  s.airTicks = s.grounded ? 0 : s.airTicks + 1;

  // --- triggers (hazards, pads, checkpoints, finish)
  const tx0 = Math.floor(s.x / TILE), tx1 = Math.floor((s.x + P.W - EPS) / TILE);
  const ty0 = Math.floor(s.y / TILE), ty1 = Math.floor((s.y + P.H - EPS) / TILE);
  let die = false;
  for (let ty = ty0; ty <= ty1 && !die; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const t = level.get(tx, ty);
      if (t === 0) continue;
      if (t >= T.SPIKE_UP && t <= T.SPIKE_RIGHT) {
        const [hx, hy, hw, hh] = hazardBox(t);
        const ax = tx * TILE + hx, ay = ty * TILE + hy;
        if (s.x + 1 < ax + hw && s.x + P.W - 1 > ax && s.y + 1 < ay + hh && s.y + P.H - 1 > ay) { die = true; break; }
      } else if (t === T.JUMP_PAD) {
        const padTop = ty * TILE + TILE - 5;
        if (s.vy >= 0 && s.y + P.H >= padTop && s.x + P.W > tx * TILE + 1 && s.x < tx * TILE + TILE - 1) {
          s.vy = P.PAD_VEL; s.grounded = false; s.riding = -1; s.coyote = 0; s.buf = 0;
          s.airJumps = airJumpsAllowed; s.boost = true;
          ev |= EV_PAD;
        }
      } else if (t === T.CHECKPOINT) {
        const idx = ty * level.w + tx;
        if (s.cpTile !== idx) {
          s.cpTile = idx;
          s.cpX = tx * TILE + TILE / 2;
          s.cpY = (ty + 1) * TILE;
          ev |= EV_CHECKPOINT;
        }
      } else if (t === T.FINISH && !s.finished) {
        s.finished = true;
        ev |= EV_FINISH;
      }
    }
  }
  if (!die && s.y > level.pxH + 24) die = true;
  if (die && !s.finished) {
    s.dead = P.DEAD_TICKS;
    s.vy = -3.2;
    s.vx = -s.face * 1.4;
    s.grounded = false; s.riding = -1;
    ev |= EV_DIE;
  } else if (die && s.finished) {
    // finished players are safe; just stop falling forever
    if (s.y > level.pxH + 24) { s.vy = 0; s.y = level.pxH + 24; }
  }
  return ev;
}

function moveX(level: Level, s: PlayerState, dx: number): void {
  s.x += dx;
  if (dx > 0) {
    const right = s.x + P.W;
    const tx = Math.floor((right - EPS) / TILE);
    if (hitsSolidCol(level, tx, s.y)) { s.x = tx * TILE - P.W; s.vx = 0; }
  } else if (dx < 0) {
    const tx = Math.floor(s.x / TILE);
    if (hitsSolidCol(level, tx, s.y)) { s.x = (tx + 1) * TILE; s.vx = 0; }
  }
}

function hitsSolidCol(level: Level, tx: number, y: number): boolean {
  const y0 = Math.floor(y / TILE), y1 = Math.floor((y + P.H - EPS) / TILE);
  for (let ty = y0; ty <= y1; ty++) if (level.solid(tx, ty)) return true;
  return false;
}

export { hitsSolid };

/** Pack a state into a compact array for network snapshots. */
export function packFlags(s: PlayerState): number {
  return (s.grounded ? 1 : 0) | (s.face < 0 ? 2 : 0) | (s.dead > 0 ? 4 : 0) | (s.finished ? 8 : 0) | (s.held ? 16 : 0);
}

// ---------------------------------------------------------------------------
// Input recording (run-length) for replay verification of solo records.

export function encodeInputs(bits: number[]): string {
  const out: string[] = [];
  let i = 0;
  while (i < bits.length) {
    const v = bits[i];
    let n = 1;
    while (i + n < bits.length && bits[i + n] === v) n++;
    out.push(v.toString(36) + n.toString(36));
    i += n;
  }
  return out.join('.');
}

export function decodeInputs(s: string, maxLen: number): number[] | null {
  const out: number[] = [];
  if (!s) return out;
  for (const part of s.split('.')) {
    if (part.length < 2) return null;
    const v = parseInt(part[0], 36);
    const n = parseInt(part.slice(1), 36);
    if (!(v >= 0 && v <= 7) || !(n > 0)) return null;
    if (out.length + n > maxLen) return null;
    for (let k = 0; k < n; k++) out.push(v);
  }
  return out;
}

/** Re-simulate a solo run. Returns the finish tick (1-based count of steps) or -1. */
export function verifyRun(level: Level, inputs: number[], airJumps: number): number {
  const s = spawnState(level);
  for (let t = 0; t < inputs.length; t++) {
    const ev = step(level, s, inputs[t], t, airJumps);
    if (ev & EV_FINISH) return t + 1;
  }
  return -1;
}
