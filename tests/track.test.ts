// The activity reporter behind the owner's dashboard: one race is one race, nothing leaks between accounts.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

let visible = 'visible';
let onVis = () => {};
Object.assign(globalThis, { document: { get visibilityState() { return visible; }, addEventListener: (_: string, f: () => void) => { onVis = f; } } });

test('track: races, results, account switches and closing the page', async () => {
  const { setState, go, selfId } = await import('../src/client/state/app.ts');
  const { startTracking, note } = await import('../src/client/state/track.ts');
  mock.timers.enable({ apis: ['setTimeout'] });
  const calls: [string, string | null, [string, string | null][]][] = [];
  const backend = { mode: 'online', track: async (...a: (typeof calls)[number]) => { calls.push(a); } } as never;
  const me = (id: string) => ({ profile: { id, nickname: id, look: {} }, level: { level: 1 } }) as never;
  const events = () => calls.flatMap((c) => c[2]);
  startTracking();
  setState({ backend, me: me('a') });
  go({ name: 'room' });
  mock.timers.tick(5000);
  assert.deepEqual(calls.at(-1), ['room', null, [['room', null]]]);

  calls.length = 0;
  setState({ race: { start: { raceId: 'r1', mapId: 'off-x' }, resume: null } as never });
  go({ name: 'race' });
  setState({ result: { raceId: 'r1', mapId: 'off-x', rows: [{ userId: selfId(), finished: true }] } as never });
  setState({ race: null });
  go({ name: 'room' }, { replace: true });
  mock.timers.tick(5000);
  assert.deepEqual(events(), [['race', 'off-x'], ['clear', 'off-x']]);

  calls.length = 0;
  note('solo', 'm1');
  visible = 'hidden';
  onVis();
  assert.deepEqual(calls, [['away', null, [['solo', 'm1']]]]);
  mock.timers.tick(200_000);
  assert.equal(calls.length, 1, 'a hidden page stays quiet');

  visible = 'visible';
  calls.length = 0;
  note('clear', 'm1');
  setState({ me: null });
  setState({ me: me('b') });
  mock.timers.tick(5000);
  assert.deepEqual(events(), [['room', null]], "the other account's clear is dropped");
  mock.timers.reset();
});
