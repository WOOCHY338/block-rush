// The tutorial course must be beatable, must really require the skill each step teaches,
// and the coach must reliably trigger a draft boost for someone who simply keeps running.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tutorialMap, tutorialStepAt, coachStep, TUTORIAL_STEPS, TUTORIAL_DASHES, COACH, COACH_Y } from '../src/shared/tutorial.ts';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { Level, validateMapData } from '../src/shared/map.ts';
import { solve } from '../src/shared/solver.ts';
import { verifyRun, spawnState, step, draftContext, EV_DRAFT, EV_DIE, IN_RIGHT } from '../src/shared/physics.ts';
import { TILE, T } from '../src/shared/tiles.ts';

const data = tutorialMap();
const level = new Level(data);

test('tutorial is valid, short and completable', () => {
  const v = validateMapData(data, true);
  assert.ok(v.ok, v.errors.join(', '));
  const run = solve(level, 0, { dashes: TUTORIAL_DASHES });
  assert.ok(run, 'bot could not finish');
  const ticks = verifyRun(level, run!, 0, TUTORIAL_DASHES);
  assert.ok(ticks > 0 && ticks < 60 * 45, `took ${ticks} ticks`);
});

test('the dash steps cannot be skipped: without a dash nobody passes the cracked wall', () => {
  const stats = { bestX: 0, ticks: 0 };
  assert.equal(solve(level, 0, { dashes: 0, beam: 200, maxTicks: 60 * 40, stats }), null);
  assert.ok(stats.bestX / TILE < 133 && stats.bestX / TILE > 120, `stopped at ${stats.bestX / TILE}`);
});

test('the wide gap needs jump + dash', () => {
  const s = tutorialMap();
  const open = new Level(s);
  for (let i = 0; i < open.tiles.length; i++) if (open.tiles[i] === T.CRACKED) open.tiles[i] = T.EMPTY;
  const stats = { bestX: 0, ticks: 0 };
  assert.equal(solve(open, 0, { dashes: 0, beam: 200, maxTicks: 60 * 40, stats }), null);
  assert.ok(stats.bestX / TILE > 150 && stats.bestX / TILE < 169, `stopped at ${stats.bestX / TILE}`);
});

test('every step after the first starts with its own checkpoint', () => {
  TUTORIAL_STEPS.forEach((st, i) => {
    assert.equal(tutorialStepAt(st.x * TILE), i);
    if (!i) return;
    const end = TUTORIAL_STEPS[i + 1]?.x ?? level.w;
    assert.ok(level.checkpoints.some((c) => c.tx >= st.x && c.tx <= st.x + 3 && c.tx < end), st.id);
  });
});

test('running behind the coach triggers the draft boost and an overtake', () => {
  const s = spawnState(level);
  s.x = 173 * TILE; s.y = COACH_Y;
  let coach = COACH.from * TILE;
  let fired = -1;
  let passed = false;
  for (let t = 0; t < 60 * 8 && s.x < 256 * TILE; t++) {
    coach = coachStep(coach, s.x);
    const ev = step(level, s, IN_RIGHT, t, 0, TUTORIAL_DASHES, draftContext(level, s2(s), [{ x: coach, y: COACH_Y, dead: false, finished: false }]));
    assert.ok(!(ev & EV_DIE));
    if (ev & EV_DRAFT && fired < 0) fired = s.x / TILE;
    if (fired > 0 && s.x > coach) passed = true;
  }
  assert.ok(fired > 0 && fired < 215, `boost at tile ${fired}`);
  assert.ok(passed, 'never overtook the coach');
});

test('the tutorial is not an official map', () => {
  assert.ok(!OFFICIAL_MAPS.some((m) => m.data.tiles === data.tiles));
});

function s2(s: { x: number; y: number; dead: number; finished: boolean }) { return { x: s.x, y: s.y, dead: s.dead > 0, finished: s.finished }; }
