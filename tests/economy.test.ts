// Retention systems: attendance streaks, missions, shop, look and room rules (shared logic),
// plus the same flows through the real HTTP API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newProfile, checkIn, addStat, missionView, claimMission, buy, equip, saveRoom, attendanceStatus } from '../src/shared/profile.ts';
import { ATTENDANCE_REWARDS, getItem } from '../src/shared/cosmetics.ts';
import { emptyMap, defaultSettings } from '../src/shared/map.ts';
import { startServer, api } from './helpers.ts';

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

test('HTTP API: register, check-in, shop, look, room, map save and visibility', async () => {
  const srv = await startServer(3290);
  try {
    const reg = await api(srv.url, 'POST', '/auth/guest', { nickname: '경제테스터' });
    assert.ok(reg.token, JSON.stringify(reg));
    const tok = reg.token;
    const dup = await api(srv.url, 'POST', '/auth/guest', { nickname: '경제테스터' });
    assert.ok(dup.error, 'duplicate nickname refused');
    const ci = await api(srv.url, 'POST', '/me/checkin', {}, tok);
    assert.ok(ci.me.profile.coins > 100);
    assert.ok((await api(srv.url, 'POST', '/me/checkin', {}, tok)).error, 'second check-in refused');
    const b = await api(srv.url, 'POST', '/shop/buy', { itemId: 'h_band' }, tok);
    assert.equal(b.me.profile.owned['h_band'], 1);
    const l = await api(srv.url, 'POST', '/me/look', { look: { hat: 'h_band' } }, tok);
    assert.equal(l.me.profile.look.hat, 'h_band');
    const unauth = await api(srv.url, 'POST', '/shop/buy', { itemId: 'h_band' });
    assert.ok(unauth.error, 'requires auth');
    // drafts: save, hide, delete
    const m = await api(srv.url, 'POST', '/maps', { settings: { ...defaultSettings(), name: '테스트 맵' }, data: emptyMap(40, 14), thumbnail: null }, tok);
    assert.equal(m.map.status, 'draft');
    const pub = await api(srv.url, 'POST', `/maps/${m.map.id}/publish`, { inputs: '0 3c' }, tok);
    assert.ok(pub.error, 'publishing without a verified clear is refused');
    const vis = await api(srv.url, 'POST', `/maps/${m.map.id}/visibility`, { isPublic: false }, tok);
    assert.equal(vis.map.isPublic, false);
    const del = await api(srv.url, 'DELETE', `/maps/${m.map.id}`, undefined, tok);
    assert.ok(!del.error);
    const gone = await api(srv.url, 'GET', `/maps/${m.map.id}`, undefined, tok);
    assert.ok(gone.error);
  } finally {
    await srv.stop();
  }
});
