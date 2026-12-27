import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level } from '../src/shared/map.ts';
import { encodeInputs, verifyRun, spawnState, step, EV_FINISH, IN_RIGHT, IN_JUMP, IN_DASH } from '../src/shared/physics.ts';
import { ReplayRunner } from '../src/client/game/replay.ts';

test('replay runner reproduces a recorded run tick by tick, also after a reset', () => {
  const m = OFFICIAL_MAPS[0];
  const level = new Level(m.data);
  const air = m.settings.airJumps, dashes = m.settings.dashes ?? 0;
  // not a clear, just a busy input stream: jumps, dashes, deaths and respawns included
  const rec = Array.from({ length: 1500 }, (_, t) => IN_RIGHT | (t % 47 < 18 ? IN_JUMP : 0) | (t % 120 < 4 ? IN_DASH : 0));
  const live = spawnState(level);
  const run = new ReplayRunner(level, encodeInputs(rec), air, dashes);
  for (let pass = 0; pass < 2; pass++) {
    const s = pass ? spawnState(level) : live;
    let fin = -1;
    for (let t = 0; t < rec.length; t++) {
      assert.equal(run.bits(), run.state.finished ? 0 : rec[t]);
      const ev = step(level, s, s.finished ? 0 : rec[t], t, air, dashes);
      assert.equal(run.step(), ev);
      assert.deepEqual([run.state.x, run.state.y], [s.x, s.y]);
      if (ev & EV_FINISH) fin = t + 1;
    }
    assert.equal(fin, verifyRun(level, rec, air, dashes));
    run.reset();
  }
  assert.equal(run.tick, 0);
});
