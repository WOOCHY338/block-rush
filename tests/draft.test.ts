// Draft (차지 대시) + catch-up: deterministic gauge/boost rules, multiplayer-only activation,
// and whole-race replay validation of results that include drafting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { T, TILE } from '../src/shared/tiles.ts';
import { Level, encodeTiles, defaultSettings, type MapData } from '../src/shared/map.ts';
import {
  spawnState, step, cloneState, draftContext, verifyRun, packFlags, DRAFT, P, IN_RIGHT, EV_DRAFT, TICK_MS,
  type PlayerState, type DraftBody,
} from '../src/shared/physics.ts';
import { Race, raceDraftCtx, replayRace, verifyRaceResult } from '../src/shared/room/race.ts';
import { defaultLook } from '../src/shared/cosmetics.ts';
import { COUNTDOWN_MS } from '../src/shared/protocol.ts';

/** Flat corridor: start at x=2, finish at x=len-2, floor underneath. */
function flatData(len = 160): MapData {
  const w = len, h = 8;
  const t = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) t[(h - 1) * w + x] = T.GROUND;
  t[(h - 2) * w + 2] = T.START;
  t[(h - 2) * w + (w - 2)] = T.FINISH;
  return { v: 1, w, h, tiles: encodeTiles(t), movers: [] };
}
const flat = (len?: number) => new Level(flatData(len));

const body = (x: number, y = 100, o: Partial<DraftBody> = {}): DraftBody => ({ x, y, dead: false, finished: false, ...o });

/** Step a field in lockstep with host draft contexts. inputs(i, tick) → bits. Returns events per racer. */
function sim(L: Level, states: PlayerState[], ticks: number, inputs: (i: number, t: number) => number, t0 = 0): number[][] {
  const evs: number[][] = states.map(() => []);
  for (let t = t0; t < t0 + ticks; t++) {
    for (let i = 0; i < states.length; i++) {
      evs[i].push(step(L, states[i], inputs(i, t), t, 0, 0, raceDraftCtx(L, states, i)));
    }
  }
  return evs;
}

test('slipstream range: ahead by 1.5–7 tiles and roughly level', () => {
  const L = flat();
  const me = body(100);
  assert.equal(draftContext(L, me, [body(100 + 3 * TILE)]).near, true, '3 tiles ahead');
  assert.equal(draftContext(L, me, [body(100 + 3 * TILE, 100 + TILE)]).near, true, 'one tile higher still counts');
  assert.equal(draftContext(L, me, [body(100 - 3 * TILE)]).near, false, 'the other is behind');
  assert.equal(draftContext(L, me, [body(100 + 10 * TILE)]).near, false, 'too far ahead');
  assert.equal(draftContext(L, me, [body(100 + 0.5 * TILE)]).near, false, 'too close (overlapping)');
  assert.equal(draftContext(L, me, [body(100 + 3 * TILE, 100 - 3 * TILE)]).near, false, 'height mismatch');
  assert.equal(draftContext(L, me, [body(100 + 3 * TILE, 100, { dead: true })]).near, false, 'dead racers give no draft');
  assert.equal(draftContext(L, me, [body(100 + 3 * TILE, 100, { finished: true })]).near, false, 'finished racers give no draft');
  assert.equal(draftContext(L, body(100, 100, { dead: true }), [body(100 + 3 * TILE)]).near, false, 'dead racers do not draft');
  assert.equal(draftContext(L, me, []).near, false, 'nobody else: no draft');
});

test('gauge fills only for the trailing racer, then a boost faster than max run, then cooldown', () => {
  const L = flat(200);
  const a = spawnState(L), b = spawnState(L);
  a.x += 3 * TILE; // b starts 3 tiles behind a, same height
  const states = [a, b];
  // both hold right: same speed, so b stays in a's slipstream
  const evs = sim(L, states, 40, () => IN_RIGHT);
  assert.equal(a.draftG, 0, 'the leader never fills');
  assert.ok(b.draftG > 0, 'the trailing racer fills');
  assert.ok(!evs[1].some((e) => e & EV_DRAFT), 'not full yet after 40 ticks');

  let fired = -1, maxVx = 0;
  for (let t = 40; t < 200 && fired < 0; t++) {
    step(L, a, IN_RIGHT, t, 0, 0, raceDraftCtx(L, states, 0));
    const ev = step(L, b, IN_RIGHT, t, 0, 0, raceDraftCtx(L, states, 1));
    if (ev & EV_DRAFT) fired = t;
  }
  assert.ok(fired > 0 && fired < 70, `draft fires within ~1 s (tick ${fired})`);
  assert.equal(b.draftT, DRAFT.TICKS - 1);
  assert.ok(packFlags(b) & 64, 'snapshot flag bit 64 = drafting');
  let t = fired + 1;
  for (; b.draftT > 0; t++) {
    step(L, a, IN_RIGHT, t, 0, 0, raceDraftCtx(L, states, 0));
    step(L, b, IN_RIGHT, t, 0, 0, raceDraftCtx(L, states, 1));
    maxVx = Math.max(maxVx, b.vx);
  }
  assert.ok(maxVx > P.MAX_RUN * 1.3, `boosted speed ${maxVx.toFixed(2)} > normal ${P.MAX_RUN}`);
  assert.ok(b.x > a.x, 'the boost is enough to overtake');
  assert.equal(b.draftCd, DRAFT.CD, 'cooldown starts when the boost ends');
  // during cooldown the gauge cannot fill even when in a slipstream again
  const c = spawnState(L);
  c.x = b.x + 3 * TILE; c.vx = b.vx; // put a racer right in front of b
  const field = [c, b];
  for (let k = 0; k < DRAFT.CD - 1; k++, t++) {
    step(L, c, IN_RIGHT, t, 0, 0, raceDraftCtx(L, field, 0));
    step(L, b, IN_RIGHT, t, 0, 0, raceDraftCtx(L, field, 1));
    assert.equal(b.draftG, 0, 'no fill during cooldown');
  }
  assert.ok(b.draftCd <= 1);
});

test('gauge decays out of the slipstream; no fill when standing still; death resets it', () => {
  const L = flat();
  const s = spawnState(L);
  s.vx = 2; s.draftG = 500;
  step(L, s, IN_RIGHT, 0, 0, 0, { near: false, catchup: 0 });
  assert.equal(s.draftG, 500 - DRAFT.DECAY);
  const still = spawnState(L);
  for (let t = 0; t < 30; t++) step(L, still, 0, t, 0, 0, { near: true, catchup: 0 });
  assert.equal(still.draftG, 0, 'standing behind someone does not charge');
  const d = spawnState(L);
  d.draftG = 800; d.draftT = 10;
  d.y = L.pxH + 100; // fell out of the map
  step(L, d, 0, 0, 0, 0, { near: true, catchup: 0 });
  assert.ok(d.dead > 0);
  assert.equal(d.draftG, 0); assert.equal(d.draftT, 0);
});

test('solo: no draft context means the classic simulation, bit for bit', () => {
  const L = flat();
  assert.equal(raceDraftCtx(L, [spawnState(L)], 0), undefined, 'a field of one has no draft');
  const a = spawnState(L), b = spawnState(L);
  for (let t = 0; t < 120; t++) {
    step(L, a, IN_RIGHT, t, 0, 0);
    step(L, b, IN_RIGHT, t, 0, 0, undefined);
  }
  assert.deepEqual(a, b);
  assert.equal(a.draftG + a.draftT + a.draftCd, 0);
  assert.ok(Math.abs(a.vx) <= P.MAX_RUN, 'never faster than max run');
  // a 1-player race is not a draft race
  const race = new Race('m', 'm', defaultSettings(), flatData(), [{ id: 'solo', nickname: 's', look: defaultLook() }], () => 0);
  assert.equal(race.draft, false);
  assert.equal(race.startPayload().draft, false);
  // records: verifyRun replays without drafting
  const inputs = new Array(2000).fill(IN_RIGHT);
  const ticks = verifyRun(L, inputs, 0, 0);
  assert.ok(ticks > 0);
});

test('catch-up for everyone behind the leader, growing with the distance, capped', () => {
  const L = flat(400);
  const lead = body(4000), second = body(200), third = body(150), last = body(100);
  const ctx = (me: DraftBody, others: DraftBody[]) => draftContext(L, me, others);
  assert.equal(ctx(lead, [second, third, last]).catchup, 0, 'the leader gets nothing');
  assert.equal(ctx(second, [lead, third, last]).catchup, 1, 'second place far behind gets it too');
  const c3 = ctx(third, [lead, second, last]).catchup, c4 = ctx(last, [lead, second, third]).catchup;
  assert.ok(c3 > 0 && c4 > 0, 'far behind gets catch-up');
  assert.ok(c4 >= c3 && c4 <= 1, 'scales with distance, capped at 1');
  // close behind: nothing
  assert.equal(ctx(body(100), [body(100 + 8 * TILE)]).catchup, 0, '8 tiles behind is a close race');
  let prev = 0;
  for (let d = 12; d <= 60; d += 4) {
    const c = ctx(body(100), [body(100 + d * TILE)]).catchup;
    assert.ok(c > prev, `${d} tiles behind is faster than ${d - 4}`);
    prev = c;
  }
  const mid = ctx(body(100), [body(100 + 40 * TILE)]).catchup;
  assert.ok(mid > 0 && mid < 1, `40 tiles behind: partial (${mid})`);
  assert.equal(ctx(body(100), [body(100 + 200 * TILE)]).catchup, 1, 'capped');
  // the speed bonus is capped
  const s = spawnState(L);
  for (let t = 0; t < 120; t++) step(L, s, IN_RIGHT, t, 0, 0, { near: false, catchup: 1 });
  assert.ok(s.vx > P.MAX_RUN && s.vx <= P.MAX_RUN * (1 + DRAFT.CATCHUP_SPEED) + 1e-9, `catch-up top speed ${s.vx.toFixed(3)}`);
  // and the catch-up racer fills the draft gauge faster
  const f0 = spawnState(L), f1 = spawnState(L);
  f0.vx = f1.vx = 2.75;
  step(L, f0, IN_RIGHT, 0, 0, 0, { near: true, catchup: 0 });
  step(L, f1, IN_RIGHT, 0, 0, 0, { near: true, catchup: 1 });
  assert.ok(f1.draftG > f0.draftG);
});

test('catch-up closes a big gap but does not hand over the win', () => {
  const L = flat(400);
  const a = spawnState(L), b = spawnState(L);
  a.x += 60 * TILE;
  sim(L, [a, b], 60 * 15, () => IN_RIGHT);
  const gap = (a.x - b.x) / TILE;
  assert.ok(gap < 45, `60 tiles behind became ${gap.toFixed(1)}`);
  assert.ok(gap > 0, 'still behind after running equally well');
});

/** Drive a host Race with a fake clock; b starts `lag` ticks late. */
function runRace(lag: number, draft = true) {
  let now = 0;
  const data = flatData(160);
  const members = [{ id: 'a', nickname: 'A', look: defaultLook() }, { id: 'b', nickname: 'B', look: defaultLook() }];
  const race = new Race('flat', 'flat', defaultSettings(), data, members, () => now, { draft });
  now = race.startAt;
  let seq = 0;
  for (let t = 0; t < 3000 && race.finishes.length < 2; t++) {
    now = race.startAt + t * TICK_MS;
    race.pushInputs('a', [[++seq, t, IN_RIGHT]]);
    race.pushInputs('b', [[++seq, t, t < lag ? 0 : IN_RIGHT]]);
    race.update(t);
  }
  return race;
}

test('race results with drafting replay exactly; forged results are rejected', () => {
  const race = runRace(18);
  assert.equal(race.draft, true);
  assert.equal(race.finishes.length, 2);
  const rows = race.rows();
  const ids = race.order.map((p) => p.id);
  const L = race.level;
  assert.ok(verifyRaceResult(L, race.settings, ids, race.log, true, rows), 'legit drafted result verifies');

  // drafting really mattered: without it b is slower
  const plain = runRace(18, false);
  const msB = rows.find((r) => r.userId === 'b')!.ms!;
  const msBPlain = plain.rows().find((r) => r.userId === 'b')!.ms!;
  assert.ok(msB < msBPlain, `drafted ${msB} ms < plain ${msBPlain} ms`);
  assert.equal(verifyRaceResult(L, race.settings, ids, race.log, false, rows), false, 'replaying without draft does not match');
  assert.deepEqual(replayRace(L, race.settings, 2, race.log, true), race.order.map((p) => p.finishTick));

  // forged: a faster time for b
  const fast = rows.map((r) => (r.userId === 'b' ? { ...r, ms: r.ms! - Math.round(30 * TICK_MS) } : r));
  assert.equal(verifyRaceResult(L, race.settings, ids, race.log, true, fast), false, 'forged time rejected');
  // forged: swapped ranks
  const swapped = rows.map((r) => ({ ...r, rank: r.rank === 1 ? 2 : 1, ms: rows.find((x) => x.rank !== r.rank)!.ms }));
  assert.equal(verifyRaceResult(L, race.settings, ids, race.log, true, swapped), false, 'forged order rejected');
  // forged: a draft boost that the positions never allowed (b's late inputs replaced by an earlier start would change everything)
  const forgedLog = race.log.slice();
  for (let k = 0; k < forgedLog.length; k += 4) if (forgedLog[k] === 1 && forgedLog[k + 2] < 18) forgedLog[k + 3] = IN_RIGHT;
  assert.equal(verifyRaceResult(L, race.settings, ids, forgedLog, true, rows), false, 'tampered inputs do not reproduce the result');
  // DNF claimed as finished
  const dnf = rows.map((r) => (r.userId === 'b' ? { ...r, finished: false, ms: null } : r));
  assert.equal(verifyRaceResult(L, race.settings, ids, race.log, true, dnf), false);
});

test('host race: the state carried in snapshots/acks includes the draft fields', () => {
  const race = runRace(18);
  const b = race.players.get('b')!.state;
  const c = cloneState(b);
  assert.equal(typeof c.draftG, 'number');
  assert.equal(typeof c.draftCd, 'number');
  assert.equal(race.startAt, COUNTDOWN_MS, 'fake clock: tick 0 after the countdown');
});
