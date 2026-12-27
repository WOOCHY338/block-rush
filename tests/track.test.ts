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

test('device: coarse label from real browsers', async () => {
  const { detectDevice, deviceText } = await import('../src/client/state/device.ts');
  const wk = 'AppleWebKit/537.36 (KHTML, like Gecko)', ios = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
  const mac = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${ios} Version/18.1 Safari/605.1.15`;
  const x11 = `Mozilla/5.0 (X11; Linux x86_64) ${wk} Chrome/141.0.0.0 Safari/537.36`;
  const cases: [string, string | null, Parameters<typeof detectDevice>[0]][] = [
    ['Chrome Android', 'phone/android', { userAgent: `Mozilla/5.0 (Linux; Android 10; K) ${wk} Chrome/141.0.0.0 Mobile Safari/537.36`, uaMobile: true, uaPlatform: 'Android', maxTouchPoints: 5, width: 412, height: 915 }],
    ['Samsung Internet', 'phone/android', { userAgent: `Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921N) ${wk} SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36`, maxTouchPoints: 5 }],
    ['KakaoTalk Android', 'phone/android', { userAgent: `Mozilla/5.0 (Linux; Android 14; SM-S918N Build/UP1A; wv) ${wk} Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 KAKAOTALK 2410550`, maxTouchPoints: 5 }],
    ['Naver Android', 'phone/android', { userAgent: `Mozilla/5.0 (Linux; Android 13; SM-A536N; wv) ${wk} Version/4.0 Chrome/128.0.0.0 Whale/1.0.0.0 Crosswalk/28 Mobile Safari/537.36 NAVER(inapp; search; 2000; 12.8.5)` }],
    ['Android tablet', 'tablet/android', { userAgent: `Mozilla/5.0 (Linux; Android 13; SM-X700) ${wk} Chrome/141.0.0.0 Safari/537.36`, uaMobile: false, uaPlatform: 'Android', maxTouchPoints: 5, width: 800, height: 1280 }],
    ['Android tablet, desktop site', 'tablet/android', { userAgent: x11, uaMobile: false, uaPlatform: 'Linux', maxTouchPoints: 5, width: 800, height: 1280 }],
    ['Android phone, desktop site', 'phone/android', { userAgent: x11, uaMobile: false, maxTouchPoints: 5, width: 412, height: 915 }],
    ['iPhone Safari', 'phone/iphone', { userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) ${ios} Version/18.1 Mobile/15E148 Safari/604.1`, maxTouchPoints: 5, width: 390, height: 844 }],
    ['Instagram iPhone', 'phone/iphone', { userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) ${ios} Mobile/21G80 Instagram 350.0.0 (iPhone14,5; iOS 17_6; ko_KR)` }],
    ['iPhone, desktop site', 'phone/iphone', { userAgent: mac, maxTouchPoints: 5, width: 390, height: 844 }],
    ['iPad as a Mac', 'tablet/ipad', { userAgent: mac, maxTouchPoints: 5, width: 820, height: 1180 }],
    ['old iPad', 'tablet/ipad', { userAgent: `Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) ${ios} Version/12.1 Mobile/15E148 Safari/604.1` }],
    ['Mac', 'pc/mac', { userAgent: mac, maxTouchPoints: 0, width: 1440, height: 900 }],
    ['Windows', 'pc/windows', { userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${wk} Chrome/141.0.0.0 Safari/537.36 Edg/141.0.0.0`, uaMobile: false, uaPlatform: 'Windows', maxTouchPoints: 0 }],
    ['Windows touch laptop', 'pc/windows', { userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${wk} Chrome/141.0.0.0 Safari/537.36`, maxTouchPoints: 10 }],
    ['Chromebook', 'pc/chromeos', { userAgent: `Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) ${wk} Chrome/141.0.0.0 Safari/537.36`, uaPlatform: 'Chrome OS', maxTouchPoints: 10 }],
    ['Linux', 'pc/linux', { userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:143.0) Gecko/20100101 Firefox/143.0', maxTouchPoints: 0 }],
    ['something else', 'pc/other', { userAgent: 'Mozilla/5.0 (PlayStation 5) AppleWebKit/605.1.15' }],
    ['other phone', 'phone/other', { userAgent: 'Mozilla/5.0 (Mobile; rv:48.0) Gecko/48.0 Firefox/48.0 KAIOS/2.5' }],
    ['nothing', null, { userAgent: '' }],
  ];
  for (const [name, want, hints] of cases) assert.equal(detectDevice(hints), want, name);
  assert.deepEqual(['phone/android', 'pc/windows', 'tablet/ipad', 'pc/other', null, undefined, 'x/y'].map(deviceText), ['휴대폰 · Android', 'PC · Windows', '태블릿 · iPad', 'PC', '', '', '']);
});

test('track: a database without devices still gets the visit, and is asked again later', async () => {
  const { SupabaseBackend } = await import('../src/client/net/backend.ts');
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 0 } });
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const plain = { p_screen: 'menu', p_ref: null, p_events: [['solo', null]] }, full = { ...plain, p_device: 'pc/windows' };
  const calls: unknown[] = [], beacons: unknown[] = [];
  let answer = (_b: object): object | null => null;
  const b = Object.assign(Object.create(SupabaseBackend.prototype), {
    profile: {}, deviceOk: false, deviceRetryAt: 0, beacon: (_f: string, body: unknown) => beacons.push(body),
    sb: { rpc: async (_f: string, body: object) => { calls.push(body); return { data: null, error: answer(body) }; } },
  }) as { track(screen: string, ref: string | null, events: [string, string | null][]): Promise<void> };
  const send = (screen = 'menu') => b.track(screen, null, [['solo', null]]);
  const missing = { code: 'PGRST202', message: 'Could not find the function public.track(p_device, p_events, p_ref, p_screen) in the schema cache' };

  answer = (x) => ('p_device' in x ? missing : null);
  await send();
  await send();
  await send('away');
  assert.deepEqual(calls, [full, plain, plain], 'one failed try, then the old call');
  assert.deepEqual(beacons, [{ ...plain, p_screen: 'away' }]);

  // upgraded meanwhile
  answer = () => null;
  calls.length = 0;
  mock.timers.tick(11 * 60_000);
  await send();
  await send('away');
  assert.deepEqual(calls, [full]);
  assert.deepEqual(beacons[1], { ...full, p_screen: 'away' });

  // other errors are not retried without the device (the events would count twice); no track() at all still reports as missing
  answer = () => ({ code: '', message: 'Failed to fetch' });
  calls.length = 0;
  await assert.rejects(send(), /Failed to fetch/);
  assert.equal(calls.length, 1);
  answer = () => missing;
  await assert.rejects(send(), /Could not find/);
  mock.timers.reset();
});
