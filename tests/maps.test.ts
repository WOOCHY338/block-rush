import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level, validateMapData, emptyMap, MAP_LIMITS, OFFICIAL_MAX_W } from '../src/shared/map.ts';
import { solve } from '../src/shared/solver.ts';
import { verifyRun, encodeInputs, decodeInputs } from '../src/shared/physics.ts';

for (const m of OFFICIAL_MAPS) {
  test(`official map "${m.settings.name}" is valid and completable`, () => {
    const v = validateMapData(m.data, true);
    assert.ok(v.ok, v.errors.join(', '));
    const level = new Level(m.data);
    const t0 = Date.now();
    const inputs = solve(level, m.settings.airJumps, { dashes: m.settings.dashes });
    assert.ok(inputs, 'bot could not finish the map');
    const ticks = verifyRun(level, decodeInputs(encodeInputs(inputs!), 1e6)!, m.settings.airJumps, m.settings.dashes);
    assert.ok(ticks > 0, 'replay verification failed');
    if (level.gimmicks || m.settings.dashes) assert.ok(level.gimmicks, 'gimmick maps use gimmick tiles');
    console.log(`  ${m.settings.name}: bot finished in ${(ticks / 60).toFixed(2)}s (search ${Date.now() - t0}ms)`);
  });
}

test('official map ids are unique and include the gimmick showcase maps', () => {
  const ids = OFFICIAL_MAPS.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ['off-rush-intro', 'off-switch-factory', 'off-portal-cave', 'off-rush-hour']) assert.ok(ids.includes(id), id);
  for (const m of OFFICIAL_MAPS) assert.equal(typeof m.settings.dashes, 'number');
});

test('only the bundled official maps may exceed the user map width limit', () => {
  for (const m of OFFICIAL_MAPS) assert.ok(m.data.w <= OFFICIAL_MAX_W, `${m.id} is ${m.data.w} wide`);
  const wide = emptyMap(MAP_LIMITS.maxW + 50, 24);
  assert.equal(validateMapData(wide, true).ok, false, 'user maps keep the 600 tile limit');
  assert.ok(validateMapData(emptyMap(MAP_LIMITS.maxW, 24), true).ok);
});
