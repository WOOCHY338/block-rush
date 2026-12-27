// Start dash (출발 대시): rhythm judging, the charge inside the replay, and the race host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StartCharge, BEATS } from '../src/client/game/startdash.ts';
import { ReplayRunner } from '../src/client/game/replay.ts';
import { Level, encodeTiles, defaultSettings, type MapData } from '../src/shared/map.ts';
import { T } from '../src/shared/tiles.ts';
import type { InputCmd } from '../src/shared/protocol.ts';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Race, verifyRaceResult } from '../src/shared/room/race.ts';
import { spawnState, step, startDashBits, encodeInputs, decodeInputs, verifyRun, START_DASH, P, IN_RIGHT, EV_FINISH, EV_START, TICK_MS } from '../src/shared/physics.ts';

const M = OFFICIAL_MAPS.find((m) => m.id === 'off-first-dash')!;
const L = new Level(M.data);

/** Flat corridor from x=2 to the finish at x=157. */
const FLAT_DATA: MapData = (() => {
  const w = 160, h = 8, t = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) t[(h - 1) * w + x] = T.GROUND;
  t[(h - 2) * w + 2] = T.START;
  t[(h - 2) * w + (w - 3)] = T.FINISH;
  return { v: 1, w, h, tiles: encodeTiles(t), movers: [] };
})();
const FLAT = new Level(FLAT_DATA);

test('judging: on the beat fills the gauge, off the beat drains it', () => {
  const tap = (times: number[]) => { const c = new StartCharge(); times.forEach((t) => c.press(t)); return c; };
  assert.equal(tap(BEATS).charge, START_DASH.MAX);
  assert.equal(tap(BEATS.map((b) => b + 120)).charge, 10);
  assert.equal(tap([]).charge, 0);
  assert.equal(tap([2900, 2800, 100, 5]).charge, 0, 'before the first and after the last beat nothing counts');
  assert.equal(tap([2500, 2000, 1750]).charge, 4, 'a tap between beats costs 2');
  assert.equal(tap([2500, 2000, 1900]).charge, 4, 'so does a second tap on the same beat');
  assert.equal(tap([2740, 2500]).charge, 3, 'never below empty');
  assert.equal(tap([...BEATS, 300, 100]).charge, START_DASH.MAX, 'holding a key ready for the start is free');
  assert.equal(tap(BEATS.flatMap((b) => [b + 4, b - 4])).charge, START_DASH.MAX, 'two keys at once are one tap');
  assert.equal(tap([3000, ...BEATS]).charge, START_DASH.MAX, 'tapping along with the "3" is free');
  const three = new StartCharge();
  three.press(3000);
  assert.equal(three.last, null, 'and says nothing');
  for (const every of [15, 40, 70, 100, 130]) {
    const c = tap(Array.from({ length: Math.floor(3000 / every) }, (_, i) => 3000 - i * every)).charge;
    assert.ok(c <= 3, `mashing every ${every} ms gives ${c}`);
  }
});

test('the charge sets the starting speed, more is faster, none changes nothing', () => {
  const run = (charge: number, ticks: number) => {
    const s = spawnState(L);
    let ev = 0, top = 0;
    for (let t = 0; t < ticks; t++) { ev |= step(L, s, startDashBits(charge, t) ?? IN_RIGHT, t, 0, 0); top = Math.max(top, s.vx); }
    return { x: s.x, ev, top };
  };
  let prev = run(0, 30);
  assert.equal(prev.ev & EV_START, 0);
  assert.ok(prev.top <= P.MAX_RUN);
  for (let c = 1; c <= START_DASH.MAX; c++) {
    const r = run(c, 30);
    assert.ok(r.x > prev.x, `charge ${c}`);
    assert.ok(r.ev & EV_START);
    assert.equal(r.top, P.MAX_RUN + c * START_DASH.STEP);
    prev = r;
  }
  // the marker means nothing later in the run
  const s = spawnState(L);
  for (let t = 0; t < 20; t++) step(L, s, 0, t, 0, 0);
  step(L, s, 15, 20, 0, 0);
  assert.equal(s.vx, 0);
});

test('a run with a start dash survives the replay format, the verifier and the ghost', () => {
  const inputs = Array.from({ length: 900 }, (_, t) => startDashBits(15, t) ?? IN_RIGHT);
  const text = encodeInputs(inputs), back = decodeInputs(text, 1e6)!;
  assert.deepEqual(back, inputs);
  assert.match(text, /^[0-9a-f][0-9a-z]{1,4}(\.[0-9a-f][0-9a-z]{1,4})*$/, 'accepted by submit_record');
  const s = spawnState(FLAT);
  const ghost = new ReplayRunner(FLAT, text, 0, 0);
  assert.equal(ghost.bits(), IN_RIGHT, 'the key viewer shows no phantom keys');
  let fin = -1;
  for (let t = 0; t < inputs.length && fin < 0; t++) {
    const ev = step(FLAT, s, inputs[t], t, 0, 0);
    ghost.step();
    assert.deepEqual(ghost.state, s);
    if (ev & EV_FINISH) fin = t + 1;
  }
  assert.ok(fin > 0);
  assert.equal(verifyRun(FLAT, back, 0, 0), fin);
  assert.ok(fin < verifyRun(FLAT, new Array(900).fill(IN_RIGHT), 0, 0) - 20, 'and it is faster');
});

/** Two racers holding right; `a` sends whatever `cmd` returns, delivered at host tick `at`. */
function duel(cmd: (t: number) => InputCmd, ticks: number, at = (t: number) => t) {
  let now = 0;
  const look = {} as never;
  const race = new Race('m', 'm', defaultSettings(), FLAT_DATA, [{ id: 'a', nickname: 'a', look }, { id: 'b', nickname: 'b', look }], () => now, { draft: false });
  assert.equal(race.startPayload().startDash, true);
  now = race.startAt;
  for (let t = 0; t < ticks; t++) {
    for (let k = 0; k <= t; k++) if (Math.max(k, at(k)) === t) race.pushInputs('a', [cmd(k)]);
    race.pushInputs('b', [[t + 1, t, startDashBits(15, t) ?? IN_RIGHT]]);
    race.update(t);
    now += TICK_MS;
  }
  return race;
}

test('race host: charged racers finish and the step log verifies', () => {
  const race = duel((t) => [t + 1, t, startDashBits(6, t) ?? IN_RIGHT], 900);
  const rows = race.rows();
  assert.ok(rows.every((r) => r.finished));
  assert.equal(rows.find((r) => r.rank === 1)!.userId, 'b', 'the fuller gauge wins');
  assert.ok(verifyRaceResult(race.level, defaultSettings(), ['a', 'b'], race.log, race.draft, rows));
});

test('race host: repeating the marker gives a modified client nothing', () => {
  const race = duel((t) => [t + 1, Math.min(t, 1), 15], 120);
  const [a, b] = race.order;
  assert.ok(a.state.x <= b.state.x + 1, `${a.state.x} vs ${b.state.x}`);
});

test('race host: a late start still gets its dash, and never a stray jump', () => {
  for (const late of [30, 91, 140]) {
    const race = duel((t) => [t + 1, t, startDashBits(15, t) ?? IN_RIGHT], late + 3, (t) => (t < 2 ? late : 1e9));
    const a = race.order[0];
    assert.equal(a.steps, 2);
    assert.equal(a.state.vx, P.BOOST_VEL, `${late} ticks late`);
    assert.equal(a.counters.jumps, 0);
  }
});
