// Retention systems: attendance streaks, missions, shop, look and room rules (shared logic),
// plus the compact map encodings used for Supabase storage.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newProfile, checkIn, addStat, missionView, claimMission, buy, equip, saveRoom, attendanceStatus } from '../src/shared/profile.ts';
import { ATTENDANCE_REWARDS, getItem } from '../src/shared/cosmetics.ts';
import { emptyMap, decodeTiles, encodeTiles } from '../src/shared/map.ts';
import { T } from '../src/shared/tiles.ts';
import { OFFICIAL_MAPS } from '../src/shared/officialMaps.ts';
import { compressMap, decompressMap, encodeMini, decodeMini, buildMini, MC, MINI_W, MINI_H } from '../src/client/net/mapcodec.ts';
import { applyRaceResult, applyPlayCounters } from '../src/shared/profile.ts';

const DAY = 86400_000;
const T0 = Date.UTC(2026, 11, 1, 3); // noon in Korea

test('attendance streak rewards, day-3 / day-7 items and streak reset', () => {
  const p = newProfile('u1', 'tester', T0);
  const coins0 = p.coins;
  let total = 0;
  for (let d = 0; d < 7; d++) {
    const r = checkIn(p, T0 + d * DAY);
    assert.ok(r.ok);
    if (r.ok) { assert.equal(r.streak, d + 1); assert.equal(r.reward, ATTENDANCE_REWARDS[d]); total += r.reward; }
    assert.equal(checkIn(p, T0 + d * DAY + 1000).ok, false, 'second check-in on the same day is refused');
  }
  assert.equal(p.coins, coins0 + total);
  assert.equal(p.owned['r_cake'], 1, 'cake on day 3');
  assert.equal(p.owned['h_crown'], 1, 'crown on day 7');
  // skip a day: streak restarts
  const r = checkIn(p, T0 + 9 * DAY);
  assert.ok(r.ok && r.streak === 1);
  assert.equal(attendanceStatus(p, T0 + 9 * DAY).checkedToday, true);
});

test('daily missions progress, claim once, all-clear bonus grants the star sticker', () => {
  const p = newProfile('u2', 'tester2', T0);
  const view = missionView(p, T0);
  assert.equal(view.list.length, 3);
  assert.equal(claimMission(p, view.list[0].id, T0).ok, false, 'cannot claim before completing');
  for (const m of view.list) addStat(p, (getMissionStat(m.id)), m.goal, T0);
  const before = p.coins;
  for (const m of view.list) assert.ok(claimMission(p, m.id, T0).ok);
  assert.equal(claimMission(p, view.list[0].id, T0).ok, false, 'cannot claim twice');
  assert.ok(claimMission(p, 'all', T0).ok);
  assert.equal(p.owned['f_star'], 1);
  assert.ok(p.coins > before);
  // next day the missions reset
  const next = missionView(p, T0 + DAY);
  assert.ok(next.list.every((m) => m.progress === 0 && !m.claimed));
});

import { MISSION_POOL } from '../src/shared/cosmetics.ts';
function getMissionStat(id: string) { return MISSION_POOL.find((m) => m.id === id)!.stat; }

test('shop: prices, duplicates, specials, furniture stacking and equip ownership', () => {
  const p = newProfile('u3', 'tester3', T0);
  p.coins = 1000;
  assert.equal(buy(p, 'h_crown').ok, false, 'special items are not sold');
  assert.equal(buy(p, 'c_sky').ok, false, 'default items are not sold');
  const r = buy(p, 'h_cap');
  assert.ok(r.ok);
  assert.equal(p.coins, 1000 - getItem('h_cap')!.price);
  assert.equal(buy(p, 'h_cap').ok, false, 'no duplicate cosmetics');
  equip(p, { hat: 'h_wizard' }); // not owned → ignored
  assert.equal(p.look.hat, 'h_none');
  equip(p, { hat: 'h_cap' });
  assert.equal(p.look.hat, 'h_cap');
  p.coins = 10_000;
  for (let i = 0; i < 5; i++) assert.ok(buy(p, 'r_chair').ok);
  assert.equal(buy(p, 'r_chair').ok, false, 'furniture capped at 5');
  p.coins = 0;
  assert.equal(buy(p, 'r_bed').ok, false, 'not enough coins');
});

test('room layout is sanitized against owned items and room bounds', () => {
  const p = newProfile('u4', 'tester4', T0);
  p.owned['r_chair'] = 1;
  p.owned['r_clock'] = 1;
  const room = saveRoom(p, {
    wallpaper: 'w_star', // not owned → default
    floor: 'fl_wood',
    items: [
      { id: 'r_chair', x: 99, y: 0 },
      { id: 'r_chair', x: 2, y: 0 }, // only one owned
      { id: 'r_bed', x: 1, y: 1 }, // not owned
      { id: 'r_clock', x: 3, y: 50 },
    ],
  });
  assert.equal(room.wallpaper, 'w_plain');
  assert.equal(room.items.length, 2);
  const chair = room.items.find((i) => i.id === 'r_chair')!;
  assert.ok(chair.x <= 13 && chair.y === 5, 'floor item clamped and standing on the floor');
  const clock = room.items.find((i) => i.id === 'r_clock')!;
  assert.ok(clock.y <= 5, 'wall item stays on the wall');
});

test('race rewards are applied by each client to its own profile', () => {
  const p = newProfile('u5', 'racer', T0);
  const c0 = p.coins;
  applyPlayCounters(p, { jumps: 30, pads: 2, checkpoints: 1 }, T0);
  const r = applyRaceResult(p, 1, true, 4, T0);
  assert.ok(r.coins > 0 && p.coins === c0 + r.coins);
  assert.equal(p.stats.wins, 1);
  assert.equal(p.stats.jumps, 30);
  const solo = applyRaceResult(newProfile('u6', 'solo', T0), 1, true, 1, T0);
  assert.ok(solo.xp < r.xp, 'single-player races give less');
});

test('map data compression round trip (deflate-raw + base64) is much smaller than JSON', async () => {
  for (const m of OFFICIAL_MAPS) {
    const z = await compressMap(m.data);
    assert.ok(z.startsWith('z1:'));
    assert.ok(z.length < JSON.stringify(m.data).length, 'compressed is smaller');
    assert.ok(z.length < 49152, 'fits the DB size check');
    assert.deepEqual(await decompressMap(z), m.data);
  }
  const plain = emptyMap(40, 14);
  assert.deepEqual(await decompressMap('j1:' + JSON.stringify(plain)), plain);
});

test('mini preview encodes a 64x28 tile-class window around the start and decodes back', () => {
  for (const m of OFFICIAL_MAPS) {
    const s = encodeMini(m.data);
    assert.match(s, /^m1:\d+x\d+:/);
    assert.ok(s.length < 4096, `mini is tiny (${s.length})`);
    const d = decodeMini(s)!;
    const b = buildMini(m.data);
    assert.equal(d.w, b.w);
    assert.equal(d.h, b.h);
    assert.deepEqual([...d.cells], [...b.cells]);
    assert.ok(d.cells.includes(MC.START), 'start is inside the window');
    assert.ok(d.cells.includes(MC.SOLID));
  }
  // small map: window shrinks to the map
  const small = emptyMap(30, 12);
  const d = decodeMini(encodeMini(small))!;
  assert.equal(d.w, 30);
  assert.equal(d.h, 12);
  // big map: window is clamped inside the map and follows the start point
  const big = emptyMap(300, 60);
  const tiles = decodeTiles(big.tiles, 300 * 60);
  tiles.fill(0, 0);
  tiles[40 * 300 + 200] = T.START;
  big.tiles = encodeTiles(tiles);
  const bm = buildMini(big);
  assert.equal(bm.w, MINI_W);
  assert.equal(bm.h, MINI_H);
  assert.equal(bm.cells.indexOf(MC.START) % MINI_W, 12);
  assert.equal(decodeMini('m1:2x2:A5'), null, 'overflow rejected');
  assert.equal(decodeMini('garbage'), null);
});
