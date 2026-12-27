// Online race smoothing: race clock, remote racer timelines and the redundant input channel.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level } from '../src/shared/map.ts';
import { spawnState, step, packFlags, hitsSolid, P, TICK_MS, EV_JUMP, EV_DIE, EV_RESPAWN, IN_RIGHT, IN_LEFT, IN_JUMP } from '../src/shared/physics.ts';
import { Race } from '../src/shared/room/race.ts';
import { defaultLook } from '../src/shared/cosmetics.ts';
import type { SnapPlayer } from '../src/shared/protocol.ts';
import { RaceClock, RemoteTrack } from '../src/client/game/netsmooth.ts';

const m = OFFICIAL_MAPS[0];
const level = new Level(m.data);
let seed = 5;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

test('race clock: a sync change is slewed, never backwards; a long sleep snaps', () => {
  const c = new RaceClock();
  let now = 1000, v = c.update(0, now);
  for (let i = 1; i <= 1200; i++) {
    now += 1000 / 144;
    const off = i > 300 ? -4 : 0; // the host clock turns out to be 4 ticks behind
    const n = c.update((now - 1000) / TICK_MS + off, now);
    const speed = (n - v) / (1000 / 144 / TICK_MS);
    assert.ok(speed > 0.89 && speed < 1.11, 'speed ' + speed);
    v = n;
  }
  assert.ok(Math.abs(v - ((now - 1000) / TICK_MS - 4)) < 0.1, 'converged');
  assert.equal(c.update(5000, now + 16), 5000);
});

/** Truth of a run back and forth with jumps, one entry per tick. */
function truth(n: number) {
  const s = spawnState(level);
  const out: { x: number; y: number; p: (t: number) => SnapPlayer }[] = [];
  for (let t = 0; t < n; t++) {
    const ev = step(level, s, (t % 150 < 90 ? IN_RIGHT : IN_LEFT) | (t % 50 < 12 ? IN_JUMP : 0), t, 0, 0);
    const v: SnapPlayer = [1, s.x, s.y, s.vx, s.vy, packFlags(s), t + 1, ev, t];
    out.push({ x: s.x, y: s.y, p: () => [...v] as SnapPlayer });
  }
  return out;
}

test('remote racer: uneven, lossy delivery is played back along the true path', () => {
  const N = 1500, tr = truth(N);
  const track = new RemoteTrack(level);
  // snapshot every 2 ticks holding the newest input that reached the host 2-6 ticks late; 5 % lost
  const arrivals: { at: number; p: SnapPlayer; t: number }[] = [];
  let newest = 0;
  for (let t = 8; t < N; t += 2) {
    newest = Math.max(newest, t - 2 - Math.floor(rnd() * 5));
    if (rnd() > 0.05) arrivals.push({ at: t + 1 + rnd() * 3, p: tr[newest].p(t), t });
  }
  arrivals.sort((a, b) => a.at - b.at);
  let i = 0, lastT = -1, far = 0, frames = 0, px = 0, worst = 0, maxErr = 0;
  for (let now = 0; now < N; now += 0.42) { // 144 Hz
    for (; i < arrivals.length && arrivals[i].at <= now; i++) if (arrivals[i].t > lastT) { lastT = arrivals[i].t; track.push(arrivals[i].p, arrivals[i].t, arrivals[i].at); }
    const p = track.sample(now);
    if (!p || now < 200) { if (p) px = p.x; continue; }
    const at = now - track.delay, k = Math.floor(at), a = tr[k], b = tr[k + 1];
    const step = Math.abs(p.x - px);
    px = p.x;
    // a respawn is shown when its snapshot is reached (never as a slide), so skip the ticks around it
    if (tr.slice(Math.max(0, k - 12), k + 12).some((q) => q.p(0)[7] & (EV_DIE | EV_RESPAWN))) continue;
    frames++;
    const err = Math.hypot(p.x - (a.x + (b.x - a.x) * (at - k)), p.y - (a.y + (b.y - a.y) * (at - k)));
    if (err > 4) far++;
    maxErr = Math.max(maxErr, err);
    worst = Math.max(worst, step);
  }
  assert.ok(far / frames < 0.03, `off the true path in ${(far / frames * 100).toFixed(1)} % of frames`);
  assert.ok(maxErr < 10, 'largest error ' + maxErr.toFixed(1));
  assert.ok(frames > 1500, 'frames ' + frames);
  assert.ok(worst < P.MAX_RUN * 0.42 * 2.5, 'largest step per frame ' + worst.toFixed(2));
  assert.ok(track.delay < 14, 'delay ' + track.delay);
});

test('remote racer: delay grows on a bad link and shrinks again', () => {
  const track = new RemoteTrack(level);
  const feed = (from: number, to: number, late: number, every: number) => {
    for (let now = from; now < to; now++) {
      if (now % every === 0) track.push([1, 100 + now, 100, 1, 0, 1, now, 0, now - late], now, now);
      track.sample(now);
    }
  };
  feed(10, 300, 3, 2); assert.ok(track.delay <= 6.1, 'good link ' + track.delay);
  feed(300, 900, 10, 6); assert.ok(track.delay >= 15, 'bad link ' + track.delay);
  feed(900, 2400, 3, 2); assert.ok(track.delay <= 7, 'recovered ' + track.delay);
});

test('remote racer: missing data carries on briefly, stops, and never enters walls', () => {
  const s = spawnState(level);
  const track = new RemoteTrack(level);
  track.push([1, s.x, s.y, 2, 0, 1, 1, 0, 100], 100, 103);
  const xs: number[] = [];
  for (let now = 103; now < 160; now++) { const p = track.sample(now)!; xs.push(p.x); assert.equal(hitsSolid(level, p.x, p.y, P.W, P.H), false); }
  const moved = xs[xs.length - 1] - s.x;
  assert.ok(moved > 4 && moved < 16, 'moved ' + moved);
  assert.equal(xs[xs.length - 1], xs[xs.length - 20]);
  // falling onto the ground from just above it: lands instead of sinking in
  const f = new RemoteTrack(level);
  f.push([1, s.x, s.y - 6, 0, 5, 0, 1, 0, 100], 100, 103);
  for (let now = 103; now < 130; now++) { const p = f.sample(now)!; assert.equal(hitsSolid(level, p.x, p.y, P.W, P.H), false); }
});

test('remote racer: events fire once, respawns are not slid across', () => {
  const track = new RemoteTrack(level);
  let jumps = 0, respawns = 0;
  const seen = new Set<number>();
  for (let now = 10; now < 120; now += 0.5) {
    if (now % 2 === 0) {
      const t = now - 3, back = t >= 61;
      track.push([1, back ? 30 : 400, 100, 0, 0, 1, t, t === 31 ? EV_JUMP : t === 61 ? EV_RESPAWN : 0, t], now, now);
      if (t === 31) track.push([1, 400, 100, 0, 0, 1, t, 0, t], now + 1, now); // same input tick again
    }
    const p = track.sample(now)!;
    seen.add(p.x);
    if (p.events & EV_JUMP) jumps++;
    if (p.events & EV_RESPAWN) respawns++;
  }
  assert.deepEqual([jumps, respawns], [1, 1]);
  assert.deepEqual([...seen], [400, 30]);
});

test('remote racer: snapshots from an older host (no input tick) still play', () => {
  const track = new RemoteTrack(level);
  let last = 0;
  for (let now = 10; now < 200; now++) {
    if (now % 2 === 0) track.push([1, now * 2, 100, 2, 0, 1, now, 0], now, now + 0.5);
    const p = track.sample(now + 0.5)!;
    if (now > 60) { assert.ok(p.x > last); assert.ok(Math.abs(p.x - (now + 0.5 - track.delay) * 2) < 0.5); }
    last = p.x;
  }
});

test('host: unreliable inputs must be contiguous, the reliable copy fills gaps, nothing runs twice', () => {
  let clock = 0;
  const race = new Race(m.id, 'm', { ...m.settings } as never, m.data, ['a', 'b'].map((id) => ({ id, nickname: id, look: defaultLook(0) })), () => clock);
  const p = race.players.get('a')!;
  const cmd = (seq: number) => [seq, seq - 1, IN_RIGHT];
  race.pushInputs('a', [cmd(1), cmd(2)], true);
  race.pushInputs('a', [cmd(5), cmd(6)], true); // 3 and 4 were lost
  assert.deepEqual(p.queue.map((q) => q[0]), [1, 2]);
  race.pushInputs('a', [cmd(1), cmd(2), cmd(3)]);
  race.pushInputs('a', [cmd(2), cmd(3), cmd(4), cmd(5)], true);
  assert.deepEqual(p.queue.map((q) => q[0]), [1, 2, 3, 4, 5]);
  clock = race.startAt + 20 * TICK_MS;
  race.update(20);
  race.pushInputs('a', [cmd(4), cmd(5)], true);
  assert.equal(p.steps, 5);
  assert.equal(p.queue.length, 0);
  race.pushInputs('a', 'junk', true);
  // speed-hack guard: a flood on the fast channel cannot run ahead of real time
  for (let s = 6; s < 200; s += 12) race.pushInputs('a', Array.from({ length: 12 }, (_, i) => cmd(s + i)), true);
  race.update(20);
  assert.ok(p.steps <= 26, 'steps ' + p.steps);
  assert.equal(race.snapshot(20).p[0][8], p.lastTick);
});
