// Focused deterministic tests for the BLOCK RUSH gimmick tiles and the RUSH dash.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { T, TILE } from '../src/shared/tiles.ts';
import { Level, encodeTiles, mapWarnings, type MapData } from '../src/shared/map.ts';
import {
  spawnState, step, cloneState, verifyRun, encodeInputs, decodeInputs, beatPhase, isGone, dynSolid, packFlags,
  IN_LEFT, IN_RIGHT, IN_JUMP, IN_DASH, P,
  EV_DASH, EV_BREAK, EV_CRUMBLE, EV_SWITCH, EV_PORTAL, EV_BOOST, EV_ORB, EV_DIE, EV_RESPAWN, EV_FINISH,
  type PlayerState,
} from '../src/shared/physics.ts';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';

const CH: Record<string, number> = {
  '.': T.EMPTY, '#': T.GROUND, S: T.START, F: T.FINISH, C: T.CRUMBLE, K: T.CRACKED, W: T.SWITCH,
  r: T.SW_RED, b: T.SW_BLUE, A: T.BEAT_A, B: T.BEAT_B, '>': T.BOOST_R, '<': T.BOOST_L,
  ')': T.CONVEYOR_R, '(': T.CONVEYOR_L, o: T.DASH_ORB, '1': T.PORTAL_A, '2': T.PORTAL_B, '^': T.SPIKE_UP, P: T.CHECKPOINT,
};

function mk(rows: string[]): Level {
  const h = rows.length, w = Math.max(...rows.map((r) => r.length));
  const t = new Uint8Array(w * h);
  rows.forEach((r, y) => { for (let x = 0; x < r.length; x++) t[y * w + x] = CH[r[x]] ?? 0; });
  const data: MapData = { v: 1, w, h, tiles: encodeTiles(t), movers: [] };
  return new Level(data);
}

/** Run `n` ticks with a fixed input (dash bit only pressed on the first tick). Returns OR of events. */
function run(level: Level, s: PlayerState, input: number, n: number, t0: { t: number }, dashes = 0, air = 0): number {
  let ev = 0;
  for (let i = 0; i < n; i++) {
    ev |= step(level, s, i === 0 ? input : input & ~IN_DASH, t0.t, air, dashes);
    t0.t++;
  }
  return ev;
}

test('tile pairing and editor warnings', () => {
  const L = mk(['1...2...1...2...1', '#################']);
  assert.equal(L.portals.get(0), 8);
  assert.equal(L.portals.get(8), 0);
  assert.equal(L.portals.get(4), 12);
  assert.equal(L.portals.has(16), false, 'odd leftover portal is inert');
  assert.equal(L.gimmicks, true);
  assert.equal(mapWarnings(L.tiles).length, 1);
});

test('RUSH dash breaks a cracked block; without a dash the block stops you', () => {
  const rows = ['..........', '.S...K....', '##########'];
  const L = mk(rows);
  const tk = { t: 0 };
  const s = spawnState(L);
  run(L, s, 0, 5, tk, 1);
  assert.equal(s.dash, 1, 'charge refilled on the ground');
  const ev = run(L, s, IN_RIGHT | IN_DASH, 24, tk, 1);
  assert.ok(ev & EV_DASH);
  assert.ok(ev & EV_BREAK);
  assert.ok(isGone(s, 1 * L.w + 5));
  assert.ok(s.x > 6 * TILE, 'passed through the broken block');

  const s2 = spawnState(L);
  const tk2 = { t: 0 };
  run(L, s2, IN_RIGHT, 60, tk2, 0);
  assert.ok(s2.x + P.W <= 5 * TILE + 0.01, 'blocked by the cracked block');
  assert.equal(s2.gone.length, 0);
});

test('dash: fixed speed, no gravity, then momentum overflow decays slowly', () => {
  const L = mk(['....................', '.S..................', '....................', '....................', '#...................']);
  const s = spawnState(L);
  const tk = { t: 0 };
  s.dash = 1;
  const y0 = s.y;
  step(L, s, IN_RIGHT | IN_DASH, tk.t++, 0, 0);
  assert.equal(s.dashT, P.DASH_TICKS - 1);
  assert.equal(s.vx, P.DASH_VEL);
  for (let i = 0; i < P.DASH_TICKS - 1; i++) step(L, s, IN_RIGHT, tk.t++, 0, 0);
  assert.equal(s.y, y0, 'no gravity during the dash');
  assert.equal(s.dashT, 0);
  const vx = s.vx;
  step(L, s, IN_RIGHT, tk.t++, 0, 0);
  assert.ok(Math.abs(vx - s.vx - P.OVER_DECAY_AIR) < 1e-9, 'air overflow decay');
  assert.ok(s.vx > P.MAX_RUN);
  // opposite input brakes normally
  step(L, s, IN_LEFT, tk.t++, 0, 0);
  assert.ok(s.vx < vx - 0.3);
});

test('crumble blocks shake, disappear and regenerate', () => {
  const L = mk(['......', '.S....', '.C....', '......', '......', '######']);
  const s = spawnState(L);
  const tk = { t: 0 };
  let crumbledAt = -1;
  for (let i = 0; i < 60; i++) {
    const ev = step(L, s, 0, tk.t++, 0);
    if (ev & EV_CRUMBLE) { crumbledAt = tk.t - 1; break; }
  }
  assert.ok(crumbledAt >= P.CRUMBLE_SHAKE - 2 && crumbledAt <= P.CRUMBLE_SHAKE + 3, `crumbled at ${crumbledAt}`);
  const idx = 2 * L.w + 1;
  assert.ok(isGone(s, idx));
  assert.equal(dynSolid(T.CRUMBLE, s, idx, tk.t), false);
  run(L, s, 0, 40, tk);
  assert.ok(s.y > 3 * TILE, 'fell through');
  run(L, s, 0, P.CRUMBLE_GONE, tk);
  assert.equal(isGone(s, idx), false, 'regenerated');
});

test('ON/OFF switch toggles on a head bonk, with a cooldown; colour blocks follow', () => {
  const L = mk(['......', '.W....', '......', '.S....', '######']);
  const s = spawnState(L);
  const tk = { t: 0 };
  run(L, s, 0, 3, tk);
  assert.equal(s.sw, 0);
  assert.equal(dynSolid(T.SW_RED, s, 0, 0), true);
  assert.equal(dynSolid(T.SW_BLUE, s, 0, 0), false);
  const ev = run(L, s, IN_JUMP, 20, tk);
  assert.ok(ev & EV_SWITCH);
  assert.equal(s.sw, 1);
  assert.equal(dynSolid(T.SW_RED, s, 0, 0), false);
  assert.equal(dynSolid(T.SW_BLUE, s, 0, 0), true);
  run(L, s, 0, 30, tk);
  run(L, s, IN_JUMP, 20, tk);
  assert.equal(s.sw, 0, 'toggled back on the second bonk');
});

test('a toggled colour block never traps a player standing inside it', () => {
  const L = mk(['......', '.W....', '......', '.S....', '.b....', '......', '######']);
  const s = spawnState(L);
  const tk = { t: 0 };
  run(L, s, 0, 2, tk);
  // blue is not solid at sw=0: the player falls through, then a bonk would make it solid around them
  s.sw = 1; // simulate toggling while overlapping
  const before = s.y;
  run(L, s, 0, 20, tk);
  assert.ok(s.y > before, 'kept falling through the block it overlapped');
});

test('beat blocks alternate every 120 ticks for everyone', () => {
  assert.equal(beatPhase(0), 0);
  assert.equal(beatPhase(119), 0);
  assert.equal(beatPhase(120), 1);
  assert.equal(beatPhase(239), 1);
  assert.equal(beatPhase(240), 0);
  const L = mk(['......', '.S....', '.A....', '......', '######']);
  const s = spawnState(L);
  const tk = { t: 0 };
  run(L, s, 0, 100, tk);
  assert.ok(s.grounded && s.y + P.H === 2 * TILE, 'standing on A');
  run(L, s, 0, 30, tk);
  assert.ok(s.y + P.H > 2 * TILE, 'A vanished at tick 120');
});

test('portals pair up and teleport (bottom-centre aligned, velocity kept, no ping-pong)', () => {
  const L = mk(['......................', '.S..1..........1......', '######################']);
  const s = spawnState(L);
  const tk = { t: 0 };
  let ev = 0;
  for (let i = 0; i < 60 && !(ev & EV_PORTAL); i++) ev = step(L, s, IN_RIGHT, tk.t++, 0);
  assert.ok(ev & EV_PORTAL);
  assert.equal(s.x, 15 * TILE + TILE / 2 - P.W / 2);
  assert.equal(s.y + P.H, 2 * TILE);
  assert.ok(s.vx > 0);
  assert.equal(s.portalLock, 1 * L.w + 15);
  const e2 = run(L, s, IN_RIGHT, 30, tk);
  assert.equal(e2 & EV_PORTAL, 0, 'did not bounce back');
  assert.equal(s.portalLock, -1);
});

test('conveyor carries a grounded player; boost panel launches with overflow speed', () => {
  const L = mk(['..........', '.S........', '))))))))))']);
  const s = spawnState(L);
  const tk = { t: 0 };
  run(L, s, 0, 3, tk);
  const x0 = s.x;
  run(L, s, 0, 20, tk);
  assert.ok(Math.abs(s.x - x0 - 20 * P.CONVEYOR) < 1e-6, `moved ${s.x - x0}`);

  const B = mk(['..............................', '.S.>..........................', '##############################']);
  const b = spawnState(B);
  const tb = { t: 0 };
  let ev = 0;
  for (let i = 0; i < 40 && !(ev & EV_BOOST); i++) ev = step(B, b, IN_RIGHT, tb.t++, 0);
  assert.ok(ev & EV_BOOST);
  assert.equal(b.vx, P.BOOST_VEL);
  run(B, b, IN_RIGHT, 4, tb); // leave the panel
  const v0 = b.vx;
  step(B, b, IN_RIGHT, tb.t++, 0);
  assert.ok(Math.abs(v0 - b.vx - P.OVER_DECAY_GROUND) < 1e-9, 'slow ground overflow decay');
  assert.ok(b.vx > P.MAX_RUN + 2);
});

test('dash orb refills a charge mid-air and respawns later', () => {
  const L = mk(['..............................', '.S...o........................', '#####.........................']);
  const s = spawnState(L);
  const tk = { t: 0 };
  let ev = 0;
  for (let i = 0; i < 40 && !(ev & EV_ORB); i++) ev |= step(L, s, IN_RIGHT, tk.t++, 0, 0);
  assert.ok(ev & EV_ORB);
  assert.equal(s.dash, 1);
  assert.ok(isGone(s, 1 * L.w + 5));
  const e2 = step(L, s, IN_RIGHT | IN_DASH, tk.t++, 0, 0);
  assert.ok(e2 & EV_DASH);
});

test('respawn resets broken blocks, switch state (to the checkpoint) and dash charges', () => {
  const L = mk(['..........................', '..W.......................', '..........................', '.S...K.....^..............', '##########################']);
  const s = spawnState(L);
  const tk = { t: 0 };
  run(L, s, 0, 3, tk, 1);
  run(L, s, IN_JUMP | IN_RIGHT, 6, tk, 1); // bonk the switch at x=2
  run(L, s, 0, 40, tk, 1);
  assert.equal(s.sw, 1);
  run(L, s, IN_RIGHT | IN_DASH, 12, tk, 1);
  assert.ok(s.gone.length > 0, 'cracked block broken');
  let ev = 0;
  for (let i = 0; i < 200 && !(ev & EV_RESPAWN); i++) ev |= step(L, s, IN_RIGHT, tk.t++, 0, 1);
  assert.ok(ev & EV_DIE);
  assert.ok(ev & EV_RESPAWN);
  assert.equal(s.gone.length, 0);
  assert.equal(s.sw, 0, 'switch restored to the checkpoint state');
  assert.equal(s.dash, 1);
});

test('cloneState deep-copies the world arrays; packFlags exposes dashing', () => {
  const L = mk(['......', '.S....', '######']);
  const s = spawnState(L);
  s.gone.push(1, -1);
  const c = cloneState(s);
  c.gone.push(2, -1);
  assert.equal(s.gone.length, 2);
  s.dashT = 3;
  assert.ok(packFlags(s) & 32);
});

test('verifyRun is deterministic with dash inputs and the encoder keeps dash bits', () => {
  const L = mk([
    '........................................',
    '........................................',
    '.S.......K.......o.......2.....F........',
    '############...........#####2.###.......',
    '########################################',
  ]);
  const inputs: number[] = [];
  for (let i = 0; i < 400; i++) {
    let b = IN_RIGHT;
    if (i % 37 === 3) b |= IN_DASH;
    if (i % 23 < 4) b |= IN_JUMP;
    inputs.push(b);
  }
  const dec = decodeInputs(encodeInputs(inputs), 1e6)!;
  assert.deepEqual(dec, inputs);
  const a = verifyRun(L, dec, 0, 1);
  const b = verifyRun(L, inputs, 0, 1);
  assert.equal(a, b);
  // full state determinism
  const s1 = spawnState(L), s2 = spawnState(L);
  for (let i = 0; i < inputs.length; i++) { step(L, s1, inputs[i], i, 0, 1); step(L, s2, inputs[i], i, 0, 1); }
  assert.deepEqual(s1, s2);
});

test('dash input is inert on classic maps (dashes 0, no orbs)', () => {
  for (const m of OFFICIAL_MAPS.filter((x) => x.settings.dashes === 0).slice(0, 3)) {
    const L = new Level(m.data);
    const s1 = spawnState(L), s2 = spawnState(L);
    for (let i = 0; i < 600; i++) {
      const b = i % 40 < 30 ? IN_RIGHT : IN_RIGHT | IN_JUMP;
      const e1 = step(L, s1, b, i, m.settings.airJumps, 0);
      const e2 = step(L, s2, b | (i % 7 === 0 ? IN_DASH : 0), i, m.settings.airJumps, 0);
      assert.equal(e1 & ~EV_FINISH, e2 & ~EV_FINISH);
    }
    assert.equal(s1.x, s2.x);
    assert.equal(s1.y, s2.y);
  }
});
