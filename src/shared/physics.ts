// Deterministic fixed-step platformer physics (60 ticks/s), shared by client prediction,
// local play and the authoritative host. Only + - * / and floor/abs/min/max are used so
// results are bit-identical across JS engines.
import { TILE, T, IS_DYN, hazardBox } from './tiles.ts';
import { Level, moverPos, MOVER_THICK } from './map.ts';

export const TICK_RATE = 60;
export const TICK_MS = 1000 / TICK_RATE;

export const IN_LEFT = 1;
export const IN_RIGHT = 2;
export const IN_JUMP = 4;
export const IN_DASH = 8;
/** All valid input bits (left/right/jump/dash). */
export const INPUT_MASK = 15;

export const EV_JUMP = 1;
export const EV_LAND = 2;
export const EV_PAD = 4;
export const EV_DIE = 8;
export const EV_RESPAWN = 16;
export const EV_CHECKPOINT = 32;
export const EV_FINISH = 64;
export const EV_AIRJUMP = 128;
export const EV_DASH = 256;
export const EV_BREAK = 512;
export const EV_ORB = 1024;
export const EV_SWITCH = 2048;
export const EV_PORTAL = 4096;
export const EV_BOOST = 8192;
export const EV_CRUMBLE = 16384;
/** Draft (slipstream) boost kicked in this tick (multiplayer races only). */
export const EV_DRAFT = 32768;
/** Start dash (출발 대시) kicked in. */
export const EV_START = 65536;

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
  // BLOCK RUSH gimmicks
  DASH_TICKS: 10,
  DASH_VEL: 6.4,
  OVER_DECAY_GROUND: 0.08,
  OVER_DECAY_AIR: 0.04,
  BOOST_VEL: 6.5,
  CONVEYOR: 1.0,
  CRUMBLE_SHAKE: 30,
  CRUMBLE_GONE: 150,
  ORB_GONE: 150,
  SWITCH_CD: 20,
  BEAT_PERIOD: 120,
  BEAT_WARN: 30,
};

/**
 * Draft (차지 대시) + catch-up (추격 부스트) for multiplayer races. Only active when step() gets a
 * DraftCtx (the race host / online client pass one; solo, records, verifyRun and the solver never do).
 */
export const DRAFT = {
  /** another racer must be ahead (+x) by MIN_DX..MAX_DX px and within MAX_DY px vertically */
  MIN_DX: 1.5 * TILE,
  MAX_DX: 7 * TILE,
  MAX_DY: 1.5 * TILE,
  /** the gauge only fills while actually running forward at least this fast */
  MIN_VX: 1.2,
  FULL: 1000,
  FILL: 19, // per tick → ~53 ticks (0.88 s) to fill
  FILL_CATCHUP: 13, // extra per tick at full catch-up → ~31 ticks (0.53 s)
  DECAY: 12, // per tick when out of the slipstream (short gaps don't wipe the gauge)
  TICKS: 72, // boost length (1.2 s)
  MULT: 1.35, // max run speed multiplier while boosted (2.75 → 3.71 px/tick)
  CD: 90, // cooldown after a boost (1.5 s) before the gauge can fill again
  /** catch-up: everyone behind the leader runs faster the further back they are, so beginners stay in the race */
  CATCHUP_FROM: 8 * TILE,
  CATCHUP_RANGE: 52 * TILE, // full strength at 60 tiles behind
  // +15 % max run speed at full strength; more makes players who time jumps by habit overshoot and die
  CATCHUP_SPEED: 0.15,
  CATCHUP_STEPS: 15, // strength moves in steps (1 % speed each), so client and host rarely disagree
};

/** Per-tick multiplayer context for the draft system, decided by whoever runs the race. */
export interface DraftCtx {
  /** another racer is in slipstream range ahead */
  near: boolean;
  /** catch-up strength 0..1 (0 for the leader and anyone close behind) */
  catchup: number;
}

/** Minimal racer view used to compute a DraftCtx (host states or client snapshot data). */
export interface DraftBody {
  x: number; // hitbox left
  y: number; // hitbox top
  dead: boolean;
  finished: boolean;
}

export const NO_DRAFT: DraftCtx = { near: false, catchup: 0 };

/**
 * Draft context for racer `me` given every other racer. Pure and deterministic: the race host
 * calls it with its authoritative states, the replay verifier with the replayed ones.
 */
export function draftContext(level: Level, me: DraftBody, others: DraftBody[]): DraftCtx {
  if (!others.length || me.finished) return NO_DRAFT;
  let near = false;
  const prog = (b: DraftBody) => (b.finished ? Math.max(level.finishX, b.x) : b.x);
  const mine = prog(me);
  let lead = mine;
  for (const o of others) {
    const p = prog(o);
    if (p > lead) lead = p;
    if (near || me.dead || o.dead || o.finished) continue;
    const dx = o.x - me.x;
    if (dx >= DRAFT.MIN_DX && dx <= DRAFT.MAX_DX && Math.abs(o.y - me.y) <= DRAFT.MAX_DY) near = true;
  }
  const k = (lead - mine - DRAFT.CATCHUP_FROM) / DRAFT.CATCHUP_RANGE;
  const catchup = k <= 0 ? 0 : k >= 1 ? 1 : Math.floor(k * DRAFT.CATCHUP_STEPS) / DRAFT.CATCHUP_STEPS;
  return near || catchup ? { near, catchup } : NO_DRAFT;
}

/**
 * Start dash (출발 대시): the charge 0..MAX collected during the countdown travels inside the first
 * two inputs of a run, so replays, ghosts and the race host need no extra data. Left + right
 * together never comes from real keys (they cancel out), so it marks such an input; its jump and
 * dash bits hold two bits of the charge (tick 0 = high, tick 1 = low). The speed is plain extra
 * momentum that bleeds off like that of a boost panel.
 */
export const START_DASH = { MAX: 15, STEP: 0.25 }; // full charge: 2.75 + 3.75 = 6.5 px/tick (= P.BOOST_VEL)
const IN_BOTH = IN_LEFT | IN_RIGHT;

/** Input bits for tick `tick` of a run started with `charge`, or null when the real keys apply. */
export function startDashBits(charge: number, tick: number): number | null {
  if (charge <= 0 || tick > 1) return null;
  const c = Math.min(START_DASH.MAX, Math.floor(charge));
  return IN_BOTH | ((tick === 0 ? c >> 2 : c & 3) << 2);
}
export function isStartDash(input: number, tick: number): boolean {
  return tick >= 0 && tick <= 1 && (input & IN_BOTH) === IN_BOTH;
}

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
  // --- BLOCK RUSH gimmick state (per player: every racer has their own world)
  dash: number; // RUSH dash charges
  dashT: number; // ticks left in the current dash (0 = not dashing)
  dashDir: number; // 1 / -1
  dheld: boolean; // dash held last tick (edge detection)
  sw: number; // ON/OFF switch state: 0 = red solid, 1 = blue solid
  cpSw: number; // switch state saved at the last checkpoint
  swCd: number; // switch toggle cooldown
  portalLock: number; // portal tile index the player must leave before it works again (-1 none)
  gone: number[]; // flat [tileIdx, untilTick(-1 = until respawn)] of broken/crumbled/collected tiles
  crumb: number[]; // flat [tileIdx, breakTick] of crumble blocks that are shaking
  // --- draft (multiplayer races only; stays 0 without a DraftCtx)
  draftG: number; // slipstream gauge 0..DRAFT.FULL
  draftT: number; // boost ticks left
  draftCd: number; // cooldown ticks left
}

export function spawnState(level: Level): PlayerState {
  return {
    x: level.startX - P.W / 2,
    y: level.startY - P.H,
    vx: 0, vy: 0, face: 1, grounded: false, coyote: 0, buf: 0, held: false,
    airJumps: 0, riding: -1, dead: 0,
    cpX: level.startX, cpY: level.startY, cpTile: -1, finished: false, airTicks: 0, boost: false,
    dash: 0, dashT: 0, dashDir: 1, dheld: false, sw: 0, cpSw: 0, swCd: 0, portalLock: -1, gone: [], crumb: [],
    draftG: 0, draftT: 0, draftCd: 0,
  };
}

export function cloneState(s: PlayerState): PlayerState {
  return { ...s, gone: s.gone ? s.gone.slice() : [], crumb: s.crumb ? s.crumb.slice() : [] };
}

/** Fill in gimmick fields missing from older serialised states (network resume). */
export function normalizeState(s: PlayerState): PlayerState {
  const d = s as Partial<PlayerState>;
  if (!Array.isArray(d.gone)) s.gone = [];
  if (!Array.isArray(d.crumb)) s.crumb = [];
  if (typeof d.dash !== 'number') s.dash = 0;
  if (typeof d.dashT !== 'number') s.dashT = 0;
  if (typeof d.dashDir !== 'number') s.dashDir = 1;
  if (typeof d.dheld !== 'boolean') s.dheld = false;
  if (typeof d.sw !== 'number') s.sw = 0;
  if (typeof d.cpSw !== 'number') s.cpSw = 0;
  if (typeof d.swCd !== 'number') s.swCd = 0;
  if (typeof d.portalLock !== 'number') s.portalLock = -1;
  if (typeof d.draftG !== 'number') s.draftG = 0;
  if (typeof d.draftT !== 'number') s.draftT = 0;
  if (typeof d.draftCd !== 'number') s.draftCd = 0;
  return s;
}

function approach(v: number, target: number, amt: number): number {
  return v < target ? Math.min(v + amt, target) : Math.max(v - amt, target);
}

const EPS = 0.001;

// ---------------------------------------------------------------------------
// Gimmick helpers (pure; also used by the renderer)

/** Beat block phase for a race tick: 0 = A solid, 1 = B solid. */
export function beatPhase(tick: number): number {
  const n = Math.floor(tick / P.BEAT_PERIOD);
  return ((n % 2) + 2) % 2;
}

/** Ticks until the beat blocks switch. */
export function beatLeft(tick: number): number {
  const r = ((tick % P.BEAT_PERIOD) + P.BEAT_PERIOD) % P.BEAT_PERIOD;
  return P.BEAT_PERIOD - r;
}

/** Is a tile removed from this player's world (broken / crumbled / collected)? */
export function isGone(s: PlayerState, idx: number): boolean {
  const g = s.gone;
  for (let i = 0; i < g.length; i += 2) if (g[i] === idx) return true;
  return false;
}

/** Tick at which a shaking crumble block breaks, or -1. */
export function crumbleAt(s: PlayerState, idx: number): number {
  const c = s.crumb;
  for (let i = 0; i < c.length; i += 2) if (c[i] === idx) return c[i + 1];
  return -1;
}

function addGone(s: PlayerState, idx: number, until: number): void {
  if (!isGone(s, idx)) s.gone.push(idx, until);
}

/** Would this dynamic tile be solid for the player (ignoring the overlap rule)? */
export function dynSolid(t: number, s: PlayerState | null, idx: number, tick: number): boolean {
  switch (t) {
    case T.CRUMBLE:
    case T.CRACKED:
      return !s || !isGone(s, idx);
    case T.SW_RED: return (s ? s.sw : 0) === 0;
    case T.SW_BLUE: return (s ? s.sw : 0) === 1;
    case T.BEAT_A: return beatPhase(tick) === 0;
    case T.BEAT_B: return beatPhase(tick) === 1;
  }
  return false;
}

// Per-step context (step() is synchronous, so module scratch state is safe and deterministic).
let cs: PlayerState = null as unknown as PlayerState;
let ctick = 0;
const ign: number[] = []; // dynamic solids the player overlapped at the start of this tick

function solidP(level: Level, tx: number, ty: number): boolean {
  if (level.solid(tx, ty)) return true;
  if (tx < 0 || tx >= level.w || ty < 0 || ty >= level.h) return false;
  const idx = ty * level.w + tx;
  const t = level.tiles[idx];
  if (!IS_DYN[t]) return false;
  if (!dynSolid(t, cs, idx, ctick)) return false;
  for (let i = 0; i < ign.length; i++) if (ign[i] === idx) return false;
  return true;
}

function hitsSolid(level: Level, x: number, y: number, w: number, h: number): boolean {
  const x0 = Math.floor(x / TILE), x1 = Math.floor((x + w - EPS) / TILE);
  const y0 = Math.floor(y / TILE), y1 = Math.floor((y + h - EPS) / TILE);
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) if (level.solid(tx, ty)) return true;
  return false;
}

function overlapsTile(s: PlayerState, level: Level, idx: number, inset: number): boolean {
  const tx = idx % level.w, ty = Math.floor(idx / level.w);
  const px = tx * TILE, py = ty * TILE;
  return s.x < px + TILE - inset && s.x + P.W > px + inset && s.y < py + TILE - inset && s.y + P.H > py + inset;
}

function toggleSwitch(s: PlayerState): number {
  if (s.swCd > 0) return 0;
  s.sw = s.sw ? 0 : 1;
  s.swCd = P.SWITCH_CD;
  return EV_SWITCH;
}

function resetWorld(s: PlayerState, dashesAllowed: number): void {
  s.gone.length = 0;
  s.crumb.length = 0;
  s.sw = s.cpSw;
  s.swCd = 0;
  s.dash = dashesAllowed;
  s.dashT = 0;
  s.portalLock = -1;
}

/**
 * Advance one player by one tick. `tick` is the race tick (drives moving platforms and beat blocks).
 * Returns event bit flags. `draft` (multiplayer races only) enables the slipstream / catch-up
 * system; without it the simulation is exactly the classic one.
 */
export function step(level: Level, s: PlayerState, input: number, tick: number, airJumpsAllowed: number, dashesAllowed = 0, draft?: DraftCtx): number {
  let ev = 0;
  cs = s;
  ctick = tick;
  ign.length = 0;
  if (s.finished) {
    // keep a little momentum, slow to a stop on the ground
    s.vx = approach(s.vx, 0, 0.12);
    input = 0;
    s.dashT = 0;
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
      resetWorld(s, dashesAllowed);
      s.draftG = 0; s.draftT = 0; s.draftCd = 0;
      ev |= EV_RESPAWN;
    }
    return ev;
  }

  // --- world timers (only maps with gimmicks ever fill these)
  if (s.swCd > 0) s.swCd--;
  if (s.crumb.length) {
    for (let i = 0; i < s.crumb.length; ) {
      if (tick >= s.crumb[i + 1]) {
        addGone(s, s.crumb[i], tick + P.CRUMBLE_GONE);
        s.crumb.splice(i, 2);
        ev |= EV_CRUMBLE;
      } else i += 2;
    }
  }
  if (s.gone.length) {
    for (let i = 0; i < s.gone.length; ) {
      const until = s.gone[i + 1];
      if (until >= 0 && tick >= until && !overlapsTile(s, level, s.gone[i], 0)) s.gone.splice(i, 2);
      else i += 2;
    }
  }
  if (level.gimmicks) {
    // dynamic solids already overlapping the player never trap it
    const x0 = Math.floor(s.x / TILE), x1 = Math.floor((s.x + P.W - EPS) / TILE);
    const y0 = Math.floor(s.y / TILE), y1 = Math.floor((s.y + P.H - EPS) / TILE);
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
      if (tx < 0 || tx >= level.w || ty < 0 || ty >= level.h) continue;
      const idx = ty * level.w + tx;
      const t = level.tiles[idx];
      if (IS_DYN[t] && dynSolid(t, s, idx, tick)) ign.push(idx);
    }
  }

  // --- ride moving platform
  if (s.riding >= 0) {
    const m = level.movers[s.riding];
    if (m) {
      const a = moverPos(m, tick - 1), b = moverPos(m, tick);
      const dx = b.x - a.x, dy = b.y - a.y;
      if (dx !== 0) ev |= moveX(level, s, dx, false);
      s.y += dy;
    }
  } else if (s.grounded && level.gimmicks) {
    // --- conveyor belts carry grounded players
    const ty = Math.floor((s.y + P.H + 0.5) / TILE);
    const x0 = Math.floor(s.x / TILE), x1 = Math.floor((s.x + P.W - EPS) / TILE);
    for (let tx = x0; tx <= x1; tx++) {
      const t = level.get(tx, ty);
      if (t === T.CONVEYOR_R || t === T.CONVEYOR_L) {
        ev |= moveX(level, s, t === T.CONVEYOR_R ? P.CONVEYOR : -P.CONVEYOR, false);
        break;
      }
    }
  }

  const start = isStartDash(input, tick) && !s.finished;
  if (start) {
    const part = input >> 2;
    s.vx = tick === 0 ? P.MAX_RUN + part * 4 * START_DASH.STEP : Math.min(P.BOOST_VEL, s.vx + part * START_DASH.STEP);
    s.face = 1;
    if (tick === 0) ev |= EV_START;
    input = IN_RIGHT;
  }

  const left = (input & IN_LEFT) !== 0, right = (input & IN_RIGHT) !== 0;
  const jump = (input & IN_JUMP) !== 0;
  const dashBtn = (input & IN_DASH) !== 0;
  const dir = (right ? 1 : 0) - (left ? 1 : 0);

  // --- RUSH dash
  if (dashBtn && !s.dheld && s.dash > 0 && s.dashT === 0) {
    const d = dir !== 0 ? dir : s.face;
    s.dash--;
    s.dashT = P.DASH_TICKS;
    s.dashDir = d;
    s.face = d;
    s.vy = 0;
    s.boost = false;
    ev |= EV_DASH;
  }
  s.dheld = dashBtn;

  // --- draft (slipstream) gauge / boost and catch-up top speed
  let maxRun = P.MAX_RUN;
  if (draft && !s.finished) {
    if (s.draftT === 0) {
      if (s.draftCd > 0) {
        s.draftCd--;
      } else if (draft.near && s.vx >= DRAFT.MIN_VX) {
        s.draftG += DRAFT.FILL + Math.floor(DRAFT.FILL_CATCHUP * draft.catchup);
        if (s.draftG >= DRAFT.FULL) {
          s.draftG = 0;
          s.draftT = DRAFT.TICKS;
          ev |= EV_DRAFT;
        }
      } else if (s.draftG > 0) {
        s.draftG = Math.max(0, s.draftG - DRAFT.DECAY);
      }
    }
    if (s.draftT > 0) {
      maxRun *= DRAFT.MULT;
      s.draftT--;
      if (s.draftT === 0) s.draftCd = DRAFT.CD;
    }
    if (draft.catchup > 0) maxRun *= 1 + DRAFT.CATCHUP_SPEED * draft.catchup;
  }

  // --- horizontal
  const over = Math.abs(s.vx) > maxRun;
  if (start) {
    // speed set above
  } else if (s.dashT > 0) {
    s.vx = s.dashDir * P.DASH_VEL;
  } else if (dir !== 0) {
    s.face = dir;
    if (over && Math.sign(s.vx) === dir) {
      // momentum overflow: keep the extra speed and bleed it off slowly
      s.vx = approach(s.vx, dir * maxRun, s.grounded ? P.OVER_DECAY_GROUND : P.OVER_DECAY_AIR);
    } else if (s.grounded) {
      const turning = s.vx !== 0 && Math.sign(s.vx) !== dir;
      s.vx = approach(s.vx, dir * maxRun, turning ? P.TURN_ACCEL : P.GROUND_ACCEL);
    } else {
      s.vx = approach(s.vx, dir * maxRun, Math.sign(s.vx) !== dir ? P.AIR_ACCEL * 1.4 : P.AIR_ACCEL);
    }
  } else if (over) {
    s.vx = approach(s.vx, Math.sign(s.vx) * maxRun, s.grounded ? P.OVER_DECAY_GROUND : P.OVER_DECAY_AIR);
  } else {
    s.vx = approach(s.vx, 0, s.grounded ? P.GROUND_DECEL : P.AIR_DECEL);
  }

  // --- jump buffering / coyote
  if (jump && !s.held) s.buf = P.BUFFER;
  else if (s.buf > 0) s.buf--;
  if (s.grounded) {
    s.coyote = P.COYOTE; s.airJumps = airJumpsAllowed;
    if (s.dashT === 0 && s.dash < dashesAllowed) s.dash = dashesAllowed;
  } else if (s.coyote > 0) s.coyote--;

  if (s.buf > 0) {
    if (s.coyote > 0) {
      s.vy = P.JUMP_VEL;
      s.buf = 0; s.coyote = 0; s.grounded = false; s.riding = -1; s.boost = false;
      s.dashT = 0; // dash-jump: keeps the dash speed as momentum
      ev |= EV_JUMP;
    } else if (s.airJumps > 0 && jump && !s.held) {
      s.vy = P.AIR_JUMP_VEL;
      s.airJumps--; s.buf = 0;
      s.dashT = 0;
      ev |= EV_AIRJUMP;
    }
  }

  // --- gravity (variable jump height, apex hang, fast fall); none while dashing
  if (s.dashT > 0) {
    s.vy = 0;
    s.dashT--;
  } else {
    let g = P.GRAVITY;
    if (s.vy > 0) g *= P.FALL_MULT;
    else if (s.vy < 0 && !jump && !s.boost) g *= P.CUT_MULT;
    if (s.vy >= 0) s.boost = false;
    if (jump && Math.abs(s.vy) < P.APEX_RANGE) g *= P.APEX_MULT;
    s.vy = Math.min(s.vy + g, P.MAX_FALL);
  }
  s.held = jump;

  // --- move & collide
  ev |= moveX(level, s, s.vx, true);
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
      if (solidP(level, tx, ty) || (level.oneWay(tx, ty) && prevBottom <= top + EPS)) {
        s.y = top - P.H; s.vy = 0; s.grounded = true;
        break;
      }
    }
    if (s.grounded && !wasGrounded && level.gimmicks) {
      for (let tx = x0; tx <= x1; tx++) if (level.get(tx, ty) === T.SWITCH) { ev |= toggleSwitch(s); break; }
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
      if (solidP(level, tx, ty)) {
        s.y = (ty + 1) * TILE; s.vy = 0;
        if (level.gimmicks) {
          for (let k = x0; k <= x1; k++) if (level.get(k, ty) === T.SWITCH) { ev |= toggleSwitch(s); break; }
        }
        break;
      }
    }
  } else {
    // vy == 0: check support below (walking off ledges / standing)
    const ty = Math.floor((s.y + P.H + 0.5) / TILE);
    for (let tx = x0; tx <= x1; tx++) {
      if ((solidP(level, tx, ty) || level.oneWay(tx, ty)) && Math.abs(s.y + P.H - ty * TILE) < 0.6) {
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

  // --- crumble blocks start shaking under the player's feet
  if (s.grounded && s.riding < 0 && level.gimmicks) {
    const ty = Math.floor((s.y + P.H + 0.5) / TILE);
    for (let tx = x0; tx <= x1; tx++) {
      if (level.get(tx, ty) !== T.CRUMBLE) continue;
      const idx = ty * level.w + tx;
      if (!isGone(s, idx) && crumbleAt(s, idx) < 0) s.crumb.push(idx, tick + P.CRUMBLE_SHAKE);
    }
  }

  // --- triggers (hazards, pads, checkpoints, finish, gimmick pickups)
  if (s.portalLock >= 0 && !overlapsTile(s, level, s.portalLock, 3)) s.portalLock = -1;
  const tx0 = Math.floor(s.x / TILE), tx1 = Math.floor((s.x + P.W - EPS) / TILE);
  const ty0 = Math.floor(s.y / TILE), ty1 = Math.floor((s.y + P.H - EPS) / TILE);
  let die = false;
  let teleported = false;
  for (let ty = ty0; ty <= ty1 && !die && !teleported; ty++) {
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
          s.airJumps = airJumpsAllowed; s.boost = true; s.dashT = 0;
          ev |= EV_PAD;
        }
      } else if (t === T.CHECKPOINT) {
        const idx = ty * level.w + tx;
        if (s.cpTile !== idx) {
          s.cpTile = idx;
          s.cpX = tx * TILE + TILE / 2;
          s.cpY = (ty + 1) * TILE;
          s.cpSw = s.sw;
          ev |= EV_CHECKPOINT;
        }
      } else if (t === T.FINISH && !s.finished) {
        s.finished = true;
        ev |= EV_FINISH;
      } else if (t === T.BOOST_R || t === T.BOOST_L) {
        if (s.grounded && s.y + P.H >= (ty + 1) * TILE - 2 && s.x + P.W > tx * TILE + 1 && s.x < tx * TILE + TILE - 1) {
          const d = t === T.BOOST_R ? 1 : -1;
          const target = d * P.BOOST_VEL;
          if (Math.abs(s.vx - target) > 0.5) ev |= EV_BOOST;
          s.vx = target; s.face = d; s.dashT = 0;
        }
      } else if (t === T.DASH_ORB) {
        const idx = ty * level.w + tx;
        if (s.dash === 0 && overlapsTile(s, level, idx, 3) && !isGone(s, idx)) {
          s.dash = 1;
          addGone(s, idx, tick + P.ORB_GONE);
          ev |= EV_ORB;
        }
      } else if (t === T.PORTAL_A || t === T.PORTAL_B) {
        const idx = ty * level.w + tx;
        const dest = level.portals.get(idx);
        if (dest !== undefined && idx !== s.portalLock && overlapsTile(s, level, idx, 3)) {
          const dx = dest % level.w, dy = Math.floor(dest / level.w);
          s.x = dx * TILE + TILE / 2 - P.W / 2;
          s.y = (dy + 1) * TILE - P.H;
          s.grounded = false; s.riding = -1;
          s.portalLock = dest;
          teleported = true;
          ev |= EV_PORTAL;
          break;
        }
      }
    }
  }
  if (!die && s.y > level.pxH + 24) die = true;
  if (die && !s.finished) {
    s.dead = P.DEAD_TICKS;
    s.vy = -3.2;
    s.vx = -s.face * 1.4;
    s.grounded = false; s.riding = -1; s.dashT = 0;
    s.draftT = 0; s.draftG = 0;
    ev |= EV_DIE;
  } else if (die && s.finished) {
    // finished players are safe; just stop falling forever
    if (s.y > level.pxH + 24) { s.vy = 0; s.y = level.pxH + 24; }
  }
  return ev;
}

/** Horizontal move with tile collision. `main` = the player's own velocity (dash can break/hit). */
function moveX(level: Level, s: PlayerState, dx: number, main: boolean): number {
  s.x += dx;
  let ev = 0;
  if (dx > 0) {
    const right = s.x + P.W;
    const tx = Math.floor((right - EPS) / TILE);
    const r = colHit(level, s, tx, main);
    ev = r & ~1;
    if (r & 1) { s.x = tx * TILE - P.W; s.vx = 0; if (main) s.dashT = 0; }
  } else if (dx < 0) {
    const tx = Math.floor(s.x / TILE);
    const r = colHit(level, s, tx, main);
    ev = r & ~1;
    if (r & 1) { s.x = (tx + 1) * TILE; s.vx = 0; if (main) s.dashT = 0; }
  }
  return ev;
}

/** bit 0 = blocked; other bits = events (dash breaking cracked blocks / hitting switches). */
function colHit(level: Level, s: PlayerState, tx: number, main: boolean): number {
  const y0 = Math.floor(s.y / TILE), y1 = Math.floor((s.y + P.H - EPS) / TILE);
  const dashing = main && s.dashT > 0 && level.gimmicks;
  let r = 0;
  for (let ty = y0; ty <= y1; ty++) {
    if (!solidP(level, tx, ty)) continue;
    if (dashing) {
      const t = level.get(tx, ty);
      if (t === T.CRACKED) {
        addGone(s, ty * level.w + tx, -1);
        r |= EV_BREAK;
        continue;
      }
      if (t === T.SWITCH) r |= toggleSwitch(s);
    }
    r |= 1;
  }
  return r;
}

export { hitsSolid };

/** Pack a state into a compact array for network snapshots. */
export function packFlags(s: PlayerState): number {
  return (s.grounded ? 1 : 0) | (s.face < 0 ? 2 : 0) | (s.dead > 0 ? 4 : 0) | (s.finished ? 8 : 0) | (s.held ? 16 : 0) | (s.dashT > 0 ? 32 : 0) | (s.draftT > 0 ? 64 : 0);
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
    if (!(v >= 0 && v <= INPUT_MASK) || !(n > 0)) return null;
    if (out.length + n > maxLen) return null;
    for (let k = 0; k < n; k++) out.push(v);
  }
  return out;
}

/** Re-simulate a solo run. Returns the finish tick (1-based count of steps) or -1. */
export function verifyRun(level: Level, inputs: number[], airJumps: number, dashes = 0): number {
  const s = spawnState(level);
  for (let t = 0; t < inputs.length; t++) {
    const ev = step(level, s, inputs[t], t, airJumps, dashes);
    if (ev & EV_FINISH) return t + 1;
  }
  return -1;
}
