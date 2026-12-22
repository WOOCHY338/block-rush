import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level, validateMapData } from '../src/shared/map.ts';
import { solve } from '../src/shared/solver.ts';
import { verifyRun, encodeInputs, decodeInputs } from '../src/shared/physics.ts';

for (const m of OFFICIAL_MAPS) {
  test(`official map "${m.settings.name}" is valid and completable`, () => {
    const v = validateMapData(m.data, true);
    assert.ok(v.ok, v.errors.join(', '));
    const level = new Level(m.data);
    const t0 = Date.now();
    const inputs = solve(level, m.settings.airJumps);
    assert.ok(inputs, 'bot could not finish the map');
    const ticks = verifyRun(level, decodeInputs(encodeInputs(inputs!), 1e6)!, m.settings.airJumps);
    assert.ok(ticks > 0, 'replay verification failed');
    console.log(`  ${m.settings.name}: bot finished in ${(ticks / 60).toFixed(2)}s (search ${Date.now() - t0}ms)`);
  });
}
