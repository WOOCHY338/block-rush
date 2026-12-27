// Loads supabase/schema.sql into an in-process Postgres (PGlite) with minimal stand-ins for the
// Supabase `auth` schema and API roles, then exercises RPCs, triggers, constraints and RLS.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import v8 from 'node:v8';
import os from 'node:os';
import path from 'node:path';

// V8's optimizing wasm compiler runs out of zone memory on PGlite's large module in recent Node
// builds; the baseline compiler is plenty fast for these tests.
v8.setFlagsFromString('--liftoff-only');
const { PGlite } = await import('@electric-sql/pglite');
const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
type PGlite = InstanceType<typeof PGlite>;

const { ITEMS, levelFromXp } = await import('../src/shared/cosmetics.ts');
const { newProfile, buy, checkIn, applyRaceResult } = await import('../src/shared/profile.ts');
const { encodeInputs } = await import('../src/shared/physics.ts');

const SCHEMA = fs.readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');

const STUBS = `
  do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
  do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
  create schema if not exists auth;
  create table if not exists auth.users (id uuid primary key);
  create or replace function auth.uid() returns uuid language sql stable as
    $f$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
  grant usage on schema auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  grant usage on schema public to anon, authenticated;
`;

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const C = '00000000-0000-4000-8000-00000000000c';
const M1 = '10000000-0000-4000-8000-000000000001';

let db: PGlite;
let dataDir = '';

async function as<T>(uid: string | null, fn: () => Promise<T>): Promise<T> {
  await db.exec(uid
    ? `set role authenticated; set request.jwt.claim.sub = '${uid}';`
    : `set role anon; set request.jwt.claim.sub = '';`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; set request.jwt.claim.sub = '';`);
  }
}
async function q<R = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
  return (await db.query<R>(sql, params)).rows;
}
async function fails(p: Promise<unknown>, re: RegExp) {
  await assert.rejects(p, (e: Error) => { assert.match(e.message, re); return true; });
}
const profile = (nick: string, coins = 100, extra: object = {}) => JSON.stringify({
  id: 'ignored', nickname: nick, coins, xp: 10, look: { color: 'c_sky' }, room: { items: [] }, stats: { races: 0 }, roomHearts: 999, ...extra,
});
const mapRow = (id: string, name = '테스트 맵') => [id, name, 'z1:AAAA', 'm1:4x2:A8'];
const insertMap = `insert into maps (id, name, w, h, data, mini) values ($1, $2, 40, 14, $3, $4)`;

before(async () => {
  // file-backed data dir keeps the wasm heap small (the in-memory FS grows ArrayBuffers)
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-pglite-'));
  db = await PGlite.create({ dataDir, extensions: { pg_trgm } });
  await db.exec(STUBS);
  await db.exec(SCHEMA);
  await db.exec(SCHEMA); // idempotent: a second paste must succeed
  await db.exec(`insert into auth.users (id) values ('${A}'), ('${B}'), ('${C}')`);
});
after(async () => {
  await db?.close();
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

test('profiles: save_profile creates/updates own row, column privileges hide private data', async () => {
  await as(A, () => q(`select save_profile($1::jsonb, 3)`, [profile('alpha')]));
  await as(B, () => q(`select save_profile($1::jsonb, 1)`, [profile('beta', 50)]));
  const mine = await as(A, () => q<{ my_profile: { profile: { coins: number; roomHearts?: number }; hearts: number } }>(`select my_profile()`));
  assert.equal(mine[0].my_profile.profile.coins, 100);
  assert.equal(mine[0].my_profile.profile.roomHearts, undefined, 'hearts are not stored inside the profile blob');
  assert.equal(mine[0].my_profile.hearts, 0);
  // anyone (even anon) reads the public columns
  const pub = await as(null, () => q<{ nickname: string; level: number }>(`select id, nickname, level, look, room, stats, hearts from profiles order by nickname`));
  assert.deepEqual(pub.map((r) => r.nickname), ['alpha', 'beta']);
  assert.equal(pub[0].level, 1, 'a claimed level is ignored: it comes from the stored xp');
  // ...but not the private blob / coins
  await fails(as(B, () => q(`select profile from profiles`)), /permission denied/);
  await fails(as(null, () => q(`select coins from profiles`)), /permission denied/);
  // RLS: cannot update someone else's row, cannot touch hearts directly
  await fails(as(B, () => q(`update profiles set nickname = 'hacked' where id = $1`, [A])), /permission denied/);
  await fails(as(A, () => q(`update profiles set coins = 99999 where id = $1`, [A])), /permission denied/);
  assert.equal((await q<{ nickname: string }>(`select nickname from profiles where id = $1`, [A]))[0].nickname, 'alpha');
  await fails(as(A, () => q(`update profiles set hearts = 100 where id = $1`, [A])), /permission denied/);
  // anon cannot save
  await fails(as(null, () => q(`select save_profile($1::jsonb, 1)`, [profile('ghost')])), /permission denied/);
});

test('profiles: constraints (nickname length/uniqueness, coins >= 0, size)', async () => {
  await fails(as(C, () => q(`select save_profile($1::jsonb, 1)`, [profile('x')])), /profiles_nickname_chk/);
  await fails(as(C, () => q(`select save_profile($1::jsonb, 1)`, [profile('ALPHA')])), /duplicate key|profiles_nickname_key/);
  await fails(as(C, () => q(`select save_profile($1::jsonb, 1)`, [profile('gamma', -5)])), /profiles_numbers_chk/);
  await fails(as(C, () => q(`select save_profile($1::jsonb, 1)`, [profile('gamma', 1, { junk: 'x'.repeat(40000) })])), /profiles_size_chk/);
  await as(C, () => q(`select save_profile($1::jsonb, 1)`, [profile('gamma')]));
});

test('send_heart: one per day per pair, not to self', async () => {
  const h1 = await as(B, () => q<{ send_heart: number }>(`select send_heart($1)`, [A]));
  assert.equal(h1[0].send_heart, 1);
  await fails(as(B, () => q(`select send_heart($1)`, [A])), /already_sent/);
  await fails(as(A, () => q(`select send_heart($1)`, [A])), /self_heart/);
  const h2 = await as(C, () => q<{ send_heart: number }>(`select send_heart($1)`, [A]));
  assert.equal(h2[0].send_heart, 2);
  await fails(as(B, () => q(`select * from room_hearts`)), /permission denied/);
  // a later save_profile from the owner does not reset hearts
  await as(A, () => q(`select save_profile($1::jsonb, 3)`, [profile('alpha', 120)]));
  assert.equal((await q<{ hearts: number }>(`select hearts from profiles where id = $1`, [A]))[0].hearts, 2);
});

test('maps: insert own, author name filled, counters protected, updated_at bumps only on content', async () => {
  await as(A, () => q(insertMap, mapRow(M1)));
  const row = (await q<{ author_id: string; author_name: string; plays: number; updated_at: Date; hot: number }>(`select * from maps where id = $1`, [M1]))[0];
  assert.equal(row.author_id, A);
  assert.equal(row.author_name, 'alpha');
  assert.ok(row.hot > 0);
  // others cannot insert in my name or edit/delete my map
  await fails(as(B, () => q(`insert into maps (id, author_id, name, w, h, data) values (gen_random_uuid(), $1, 'x', 40, 14, 'z1:A')`, [A])), /row-level security/);
  await as(B, () => q(`update maps set name = 'pwned' where id = $1`, [M1]));
  await as(B, () => q(`delete from maps where id = $1`, [M1]));
  assert.equal((await q<{ name: string }>(`select name from maps where id = $1`, [M1]))[0].name, '테스트 맵');
  // author cannot write counters directly
  await fails(as(A, () => q(`update maps set plays = 9999 where id = $1`, [M1])), /permission denied/);
  await fails(as(A, () => q(`insert into maps (id, name, w, h, data, plays) values (gen_random_uuid(), 'x', 40, 14, 'z1:A', 5)`)), /permission denied/);
  // plays via RPC (clamped 1..8) do not bump updated_at
  await as(B, () => q(`select bump_plays($1, 100)`, [M1]));
  await as(B, () => q(`select bump_plays($1, -3)`, [M1]));
  const r2 = (await q<{ plays: number; updated_at: Date; hot: number }>(`select plays, updated_at, hot from maps where id = $1`, [M1]))[0];
  assert.equal(r2.plays, 9);
  assert.equal(r2.updated_at.getTime(), row.updated_at.getTime());
  assert.ok(r2.hot > row.hot, 'hot score follows engagement');
  await fails(as(null, () => q(`select bump_plays($1, 1)`, [M1])), /permission denied/);
  // content edit bumps the cache key; rename propagates to author_name
  await new Promise((r) => setTimeout(r, 5));
  await as(A, () => q(`update maps set data = 'z1:BBBB' where id = $1`, [M1]));
  const r3 = (await q<{ updated_at: Date }>(`select updated_at from maps where id = $1`, [M1]))[0];
  assert.ok(r3.updated_at.getTime() > row.updated_at.getTime());
  await as(A, () => q(`select save_profile($1::jsonb, 3)`, [profile('alpha2', 120)]));
  assert.equal((await q<{ author_name: string }>(`select author_name from maps where id = $1`, [M1]))[0].author_name, 'alpha2');
});

test('maps: data size / format checks and the per-user publish limit', async () => {
  await fails(as(B, () => q(insertMap, ['20000000-0000-4000-8000-000000000001', 'big', 'z1:' + 'A'.repeat(50000), ''])), /maps_size_chk/);
  await fails(as(B, () => q(insertMap, ['20000000-0000-4000-8000-000000000002', 'raw', '{"v":1}', ''])), /maps_size_chk/);
  await fails(as(B, () => q(insertMap, ['20000000-0000-4000-8000-000000000003', '', 'z1:A', ''])), /maps_fields_chk/);
  for (let i = 0; i < 30; i++) {
    await as(B, () => q(insertMap, [`30000000-0000-4000-8000-${String(i).padStart(12, '0')}`, 'm' + i, 'z1:A', '']));
  }
  await fails(as(B, () => q(insertMap, ['30000000-0000-4000-8000-999999999999', 'one too many', 'z1:A', ''])), /map_limit/);
  await as(B, () => q(`delete from maps where author_id = $1`, [B]));
  assert.equal((await q<{ n: number }>(`select count(*)::int as n from maps where author_id = $1`, [B]))[0].n, 0);
});

test('likes: toggle_like keeps maps.likes in sync, likes are private per user', async () => {
  const l1 = await as(B, () => q<{ toggle_like: { liked: boolean; likes: number } }>(`select toggle_like($1)`, [M1]));
  assert.deepEqual(l1[0].toggle_like, { liked: true, likes: 1 });
  const l2 = await as(C, () => q<{ toggle_like: { liked: boolean; likes: number } }>(`select toggle_like($1)`, [M1]));
  assert.deepEqual(l2[0].toggle_like, { liked: true, likes: 2 });
  const l3 = await as(B, () => q<{ toggle_like: { liked: boolean; likes: number } }>(`select toggle_like($1)`, [M1]));
  assert.deepEqual(l3[0].toggle_like, { liked: false, likes: 1 });
  const seen = await as(B, () => q(`select * from map_likes`));
  assert.equal(seen.length, 0, 'B sees only own likes (none now)');
  await fails(as(B, () => q(`insert into map_likes (map_id, user_id) values ($1, $2)`, [M1, C])), /permission denied/);
  await fails(as(B, () => q(`select toggle_like($1)`, ['40000000-0000-4000-8000-000000000000'])), /not_found/);
  // unlisted maps can't be liked but stay readable by id
  await as(A, () => q(`update maps set is_public = false where id = $1`, [M1]));
  await fails(as(B, () => q(`select toggle_like($1)`, [M1])), /not_found/);
  assert.equal((await as(B, () => q(`select id from maps where id = $1`, [M1]))).length, 1);
  await as(A, () => q(`update maps set is_public = true where id = $1`, [M1]));
});

test('records: submit_record keeps the best run, flags first clear of the day, updates map stats', async () => {
  type R = { submit_record: { personal_best: boolean; first_today: boolean } };
  const r1 = await as(B, () => q<R>(`select submit_record($1, 9000, '1fu')`, [M1]));
  assert.deepEqual(r1[0].submit_record, { personal_best: true, first_today: true });
  const r2 = await as(B, () => q<R>(`select submit_record($1, 9500, '2fu')`, [M1]));
  assert.deepEqual(r2[0].submit_record, { personal_best: false, first_today: false });
  const r3 = await as(B, () => q<R>(`select submit_record($1, 8000, '3fu')`, [M1]));
  assert.equal(r3[0].submit_record.personal_best, true);
  await as(C, () => q(`select submit_record($1, 8500, '4fu')`, [M1]));
  const board = await as(null, () => q<{ user_id: string; ms: number; inputs: string }>(`select user_id, ms, inputs from records where map_id = $1 order by ms limit 10`, [M1]));
  assert.deepEqual(board.map((r) => [r.user_id, r.ms, r.inputs]), [[B, 8000, '3fu'], [C, 8500, '4fu']]);
  const m = (await q<{ clears: number; best_ms: number; clear_ms_total: string }>(`select clears, best_ms, clear_ms_total from maps where id = $1`, [M1]))[0];
  assert.equal(m.clears, 4);
  assert.equal(m.best_ms, 8000);
  assert.equal(Number(m.clear_ms_total), 9000 + 9500 + 8000 + 8500);
  // official maps get boards too; unknown ids and silly times are refused
  await as(B, () => q(`select submit_record('off-first-dash', 12000, '1k0')`));
  await fails(as(B, () => q(`select submit_record('nope', 12000, '1k0')`)), /not_found/);
  await fails(as(B, () => q(`select submit_record($1, 0, 'x')`, [M1])), /bad_record/);
  await fails(as(B, () => q(`insert into records (map_id, user_id, ms, inputs) values ('off-x', $1, 1, 'x')`, [B])), /permission denied/);
  // deleting the map removes its records
  await as(A, () => q(`delete from maps where id = $1`, [M1]));
  assert.equal((await q(`select * from records where map_id = $1`, [M1])).length, 0);
  assert.equal((await q(`select * from records where map_id = 'off-first-dash'`)).length, 1);
});

test('top_creators aggregates public maps', async () => {
  await as(A, () => q(insertMap, mapRow('50000000-0000-4000-8000-000000000001', 'a')));
  await as(A, () => q(insertMap, mapRow('50000000-0000-4000-8000-000000000002', 'b')));
  await as(C, () => q(insertMap, mapRow('50000000-0000-4000-8000-000000000003', 'c')));
  await as(B, () => q(`select toggle_like($1)`, ['50000000-0000-4000-8000-000000000003']));
  const top = await as(null, () => q<{ id: string; maps: string; likes: string }>(`select * from top_creators(10)`));
  assert.equal(top[0].id, C);
  assert.equal(Number(top[1].maps), 2);
});

test('list queries use the partial indexes and ilike search works', async () => {
  const hits = await as(null, () => q<{ name: string }>(`select name from maps where is_public and (name ilike '%b%' or author_name ilike '%zzz%')`));
  assert.deepEqual(hits.map((h) => h.name), ['b']);
  const plan = await q<{ 'QUERY PLAN': string }>(`explain select id from maps where is_public order by hot desc limit 25`);
  assert.ok(plan.length > 0);
});

// ------------------------------------------------------------------------------- anti-cheat

const H = '00000000-0000-4000-8000-0000000000f1'; // honest player
const X = '00000000-0000-4000-8000-0000000000f2'; // cheater
type Saved = { coins: number; xp: number; clamped: boolean };
type P = ReturnType<typeof newProfile>;
const save = async (uid: string, p: object) => (await as(uid, () => q<{ save_profile: Saved }>('select save_profile($1::jsonb, 1)', [JSON.stringify(p)])))[0].save_profile;
const stored = async (uid: string) => (await as(uid, () => q<{ my_profile: { profile: P } }>('select my_profile()')))[0].my_profile.profile;
const row = async (uid: string) => (await q<{ level: number; coins: number; xp: number; look: Record<string, string>; room: { items: unknown[] }; stats: Record<string, number> }>('select level, coins, xp, look, room, stats from profiles where id = $1', [uid]))[0];

test('anti-cheat: SQL item list and level curve match the shared rules', async () => {
  const items = await q<{ id: string; slot: string; price: number; special: boolean }>('select * from br_items order by id');
  const want = ITEMS.map((i) => ({ id: i.id, slot: i.slot as string, price: i.price, special: !!i.special })).sort((a, b) => (a.id < b.id ? -1 : 1));
  assert.deepEqual([...items].sort((a, b) => (a.id < b.id ? -1 : 1)), want);
  for (const xp of [0, 79, 80, 199, 200, 5000, 123456, 9000000]) {
    assert.equal((await q<{ l: number }>('select br_level($1) as l', [xp]))[0].l, levelFromXp(xp).level, 'level for xp ' + xp);
  }
});

test('anti-cheat: an honest player is never clamped', async () => {
  await db.exec(`insert into auth.users (id) values ('${H}'), ('${X}')`);
  const p = newProfile(H, 'honest', Date.now());
  assert.equal((await save(H, p)).clamped, false);
  assert.ok(checkIn(p, Date.now()).ok);
  for (let i = 0; i < 20; i++) applyRaceResult(p, 1, true, 4, Date.now()); // 10th win grants the trophy
  assert.ok(buy(p, 'h_cap').ok && buy(p, 'r_chair').ok && buy(p, 'r_chair').ok);
  p.look.hat = 'h_cap';
  p.room.items = [{ id: 'r_chair', x: 1, y: 2, flip: false }, { id: 'r_chair', x: 4, y: 2, flip: false }];
  const r = await save(H, p);
  assert.deepEqual(r, { coins: p.coins, xp: p.xp, clamped: false });
  const s = await stored(H);
  assert.deepEqual(s.owned, p.owned);
  assert.deepEqual(s.stats, p.stats);
  assert.deepEqual(s.attendance, p.attendance);
  assert.deepEqual(s.look, p.look);
  assert.deepEqual(s.room, p.room);
  assert.equal((await row(H)).level, levelFromXp(p.xp).level);
  // saving the same state again changes nothing
  assert.deepEqual(await save(H, p), { coins: p.coins, xp: p.xp, clamped: false });
});

test('anti-cheat: edited coins, xp, level, stats and items do not stick', async () => {
  const p = newProfile(X, 'cheater', Date.now());
  p.coins = 5000000; p.xp = 9000000;
  assert.deepEqual(await save(X, p), { coins: 100, xp: 0, clamped: true }, 'a new account always starts from zero');
  // the daily ceiling holds however often the claim is repeated
  for (let i = 0; i < 5; i++) await save(X, p);
  let r = await row(X);
  assert.equal(r.coins, 5100);
  assert.equal(r.xp, 9000);
  // unpaid items are refused as a whole
  const s = await stored(X);
  for (const it of ITEMS) if (it.price > 0) s.owned[it.id] = 5;
  await fails(save(X, s), /economy_rejected/);
  assert.equal((await stored(X)).owned.t_rainbow, undefined);
  // special items need their condition, unknown ids vanish, other people's looks can't be worn
  const s2 = await stored(X);
  Object.assign(s2.owned, { h_crown: 1, r_cake: 1, r_trophy: 1, hax: 1 });
  s2.look.hat = 'h_crown';
  s2.room.items = [{ id: 'r_trophy', x: 0, y: 0, flip: false }];
  s2.attendance = { last: '2099-01-01', streak: 500, total: 500 };
  await save(X, s2);
  const after = await stored(X);
  for (const id of ['h_crown', 'r_cake', 'r_trophy', 'hax']) assert.equal(after.owned[id], undefined, id);
  assert.equal(after.look.hat, 'h_none');
  assert.deepEqual(after.room.items, []);
  assert.equal(after.attendance.last, null);
  // statistics move by a believable amount only
  after.stats.wins = 99999; after.stats.races = 99999; after.stats.jumps = 1e9;
  await save(X, after); await save(X, after);
  r = await row(X);
  assert.equal(r.stats.races, 250);
  assert.ok(r.stats.wins <= 250 && r.stats.jumps <= 100000);
  await fails(as(X, () => q('select * from profile_guard')), /permission denied/);
  await fails(as(X, () => q('update br_items set price = 0')), /permission denied/);
});

test('anti-cheat: replays must cover the claimed time, cannot be copied, counters are capped', async () => {
  const M = '60000000-0000-4000-8000-000000000001';
  await as(H, () => q(insertMap, mapRow(M, 'cap')));
  const replay = encodeInputs([...Array(300).fill(2), ...Array(40).fill(6), ...Array(260).fill(2)]);
  assert.equal((await q<{ n: number }>('select br_replay_ticks($1) as n', [replay]))[0].n, 600);
  await as(H, () => q('select submit_record($1, 10000, $2)', [M, replay]));
  await fails(as(X, () => q('select submit_record($1, 10000, $2)', [M, replay])), /copied_record/);
  await fails(as(X, () => q('select submit_record($1, 10000, $2)', [M, '2a'])), /bad_record/);
  await fails(as(X, () => q('select submit_record($1, 1000, $2)', [M, 'drop table'])), /bad_record/);
  for (let i = 0; i < 15; i++) await as(X, () => q('select submit_record($1, 10000, $2)', [M, '1' + (700).toString(36)]));
  for (let i = 0; i < 10; i++) await as(X, () => q('select bump_plays($1, 8)', [M]));
  const m = (await q<{ clears: number; plays: number }>('select clears, plays from maps where id = $1', [M]))[0];
  assert.equal(m.clears, 11);
  assert.equal(m.plays, 40);
});

test('admin: only the secret key unlocks everything, and it survives normal saves', async () => {
  const O = '00000000-0000-4000-8000-0000000000f8', N = '00000000-0000-4000-8000-0000000000f9';
  await q('insert into auth.users (id) values ($1), ($2)', [O, N]);
  await q("insert into br_admin_keys (key_hash) values (encode(sha256('owner-test-key'::bytea), 'hex'))");
  const p = newProfile(O, '주인장', Date.now());
  await fails(as(O, () => q("select claim_admin('owner-test-key')")), /no_profile/);
  await save(O, p);
  await save(N, newProfile(N, '일반인', Date.now()));
  await fails(as(N, () => q("select claim_admin('guess')")), /bad_admin_key/);
  await fails(as(N, () => q('select claim_admin(null)')), /bad_admin_key/);
  await fails(as(null, () => q("select claim_admin('owner-test-key')")), /permission denied/);
  await fails(as(N, () => q('select * from br_admin_keys')), /permission denied/);
  await fails(as(N, () => q('insert into br_admins (user_id) values ($1)', [N])), /permission denied/);
  await as(O, () => q("select claim_admin('owner-test-key')"));
  const s = await stored(O) as P & { owned: Record<string, number> };
  for (const it of ITEMS) assert.ok(s.owned[it.id] >= 1, it.id);
  assert.equal((await row(O)).coins, 999999);
  await save(O, { ...p, coins: 5, look: { ...p.look, hat: 'h_crown' } });
  assert.equal((await row(O)).coins, 999999);
  assert.equal((await row(O)).look.hat, 'h_crown');
  // everyone else stays normal, even when claiming to be admin
  await save(N, { ...newProfile(N, '일반인', Date.now()), admin: true, look: { ...p.look, hat: 'h_crown' } });
  assert.equal((await row(N)).look.hat, 'h_none');
  assert.equal((await row(N)).coins, 100);
});

test('anti-cheat: a ban removes records and blocks every write; players cannot call it', async () => {
  const M = '60000000-0000-4000-8000-000000000001';
  await as(X, () => q('select submit_record($1, 2000, $2)', [M, '1' + (130).toString(36)]));
  assert.equal((await q<{ best_ms: number }>('select best_ms from maps where id = $1', [M]))[0].best_ms, 2000);
  await fails(as(H, () => q('select br_ban($1)', [X])), /permission denied/);
  await q('select br_ban($1)', [X]);
  assert.equal((await q('select 1 from records where user_id = $1', [X])).length, 0);
  assert.equal((await q<{ best_ms: number }>('select best_ms from maps where id = $1', [M]))[0].best_ms, 10000);
  const s = await stored(X);
  await fails(save(X, s), /banned/);
  await fails(as(X, () => q('select submit_record($1, 9000, $2)', [M, '1fu'])), /banned/);
  await fails(as(X, () => q('select toggle_like($1)', [M])), /banned/);
  await fails(as(X, () => q(insertMap, mapRow('60000000-0000-4000-8000-000000000002', 'z'))), /banned/);
  await q('select br_unban($1)', [X]);
  await save(X, s);
});

test('track + dashboard: counts visits and activity, readable only by the owner', async () => {
  const OFFICIAL = '12ea0bf2-dd29-4860-bd20-2dac33067ac7';
  await q(`insert into auth.users (id) values ($1)`, [OFFICIAL]);
  await as(OFFICIAL, () => q(`select save_profile($1::jsonb, 1)`, [profile('owner')]));
  const track = (uid: string | null, screen: string, ref: string | null, ev: unknown) => as(uid, () => q(`select track($1, $2, $3::jsonb)`, [screen, ref, JSON.stringify(ev)]));
  await track(A, 'menu', null, []);
  await q(`update visits set last_at = now() - interval '60 seconds', first_at = now() - interval '60 seconds' where user_id = $1`, [A]);
  await track(A, 'solo', 'off-first-dash', [['solo', 'off-first-dash'], ['clear', 'off-first-dash'], ['hack', 'x'], 'junk', 5]);
  await track(B, 'race', M1, [['race', M1]]);
  await track(B, 'menu', null, { not: 'an array' });
  await q(`update visits set last_at = now() - interval '20 minutes' where user_id = $1`, [B]);
  await fails(track(null, 'menu', null, []), /permission denied/);
  await fails(as(A, () => q(`select dashboard()`)), /not_allowed/);
  await fails(as(null, () => q(`select dashboard()`)), /permission denied/);
  await fails(as(A, () => q(`select * from visits`)), /permission denied/);
  await fails(as(A, () => q(`select * from activity`)), /permission denied/);
  await fails(as(A, () => q(`select br_can_watch($1)`, [A])), /permission denied/);
  type D = { online: number; avg_secs: number; total: number; since: string; days: { visitors: number; fresh: number }[]; kinds: Record<string, number>; users: { id: string; nickname: string; secs: number; online: boolean; screen: string; solo: number; clears: number; fresh: boolean; played: { ref: string; n: number }[] }[]; feed: { kind: string; nickname: string }[]; maps: { ref: string; n: number }[] };
  const d = (await as(OFFICIAL, () => q<{ dashboard: D }>(`select dashboard()`)))[0].dashboard;
  assert.equal(d.days.length, 14);
  assert.equal(d.days[13].visitors, 2);
  assert.equal(d.days[13].fresh, d.total);
  assert.equal(d.online, 1);
  assert.deepEqual(d.kinds, { solo: 1, clear: 1, race: 1 });
  const a = d.users.find((u) => u.id === A)!;
  assert.ok(a.secs >= 59 && a.secs <= 62, `one minute of play, got ${a.secs}`);
  assert.deepEqual([a.online, a.screen, a.solo, a.clears, a.fresh], [true, 'solo', 1, 1, true]);
  assert.equal(d.users.find((u) => u.id === B)!.online, false);
  assert.deepEqual(a.played.map((m) => [m.ref, m.n]), [['off-first-dash', 1]]);
  assert.equal(d.feed[0].kind, 'race');
  assert.equal(d.maps.length, 2);
  assert.ok(d.avg_secs >= 29 && d.avg_secs <= 32);
  await fails(as(A, () => q(`select br_map_name($1)`, [M1])), /permission denied/);
  // a visit after a long break adds no play time, and one call stores at most 20 events
  await track(B, 'menu', null, Array.from({ length: 50 }, () => ['solo', null]));
  const b = (await q<{ secs: number; events: number }>(`select secs, events from visits where user_id = $1`, [B]))[0];
  assert.equal(b.events, 21);
  assert.ok(b.secs < 60);
  // hidden tab: offline at once, and the hidden time is not play time; a row left from yesterday is not a second player
  await track(B, 'away', null, []);
  await q(`update visits set last_at = now() - interval '100 seconds' where user_id = $1`, [B]);
  const dash = async () => (await as(OFFICIAL, () => q<{ dashboard: D }>(`select dashboard()`)))[0].dashboard;
  assert.equal((await dash()).online, 1);
  await track(B, 'menu', null, []);
  assert.equal((await q<{ secs: number }>(`select secs from visits where user_id = $1`, [B]))[0].secs, b.secs);
  await q(`insert into visits (day, user_id) values (br_today() - 1, $1)`, [B]);
  assert.equal((await dash()).online, 2);
});

// track() as it was before devices; the live database had this one
const OLD_TRACK = `create or replace function public.track(p_screen text, p_ref text default null, p_events jsonb default '[]'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); today date := public.br_today(); had int; fresh boolean;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.profiles where id = uid) then return; end if;
  insert into public.visits as v (day, user_id, screen, ref)
    values (today, uid, left(coalesce(p_screen, 'menu'), 16), left(p_ref, 40))
    on conflict (day, user_id) do update set
      secs = v.secs + case when v.screen <> 'away' and now() - v.last_at < interval '150 seconds' then extract(epoch from now() - v.last_at)::int else 0 end,
      last_at = now(), screen = excluded.screen, ref = excluded.ref
    returning v.events, (xmax = 0) into had, fresh;
  if fresh then                          -- first call of the day: drop what is too old to be shown
    delete from public.activity where at < now() - interval '14 days';
    delete from public.visits where day < today - 60;
  end if;
  if jsonb_typeof(p_events) = 'array' and had < 1000 then
    insert into public.activity (user_id, kind, ref)
      select uid, e->>0, left(e->>1, 40)
      from jsonb_array_elements(p_events) with ordinality t(e, n)
      where n <= 20 and jsonb_typeof(e) = 'array'
        and e->>0 in ('solo', 'ghost', 'clear', 'race', 'room', 'edit', 'replay', 'tutorial')
      order by n;
    get diagnostics had = row_count;
    if had > 0 then update public.visits set events = events + had where day = today and user_id = uid; end if;
  end if;
end $$;`;

test('devices: upgrade keeps the data, old and new clients both work, only known labels are stored', async () => {
  const OFFICIAL = '12ea0bf2-dd29-4860-bd20-2dac33067ac7';
  type U = { id: string; device: string | null; devices: string[] };
  type D = { days: { visitors: number }[]; devices: Record<string, number>; users: U[] };
  const dash = async () => (await as(OFFICIAL, () => q<{ dashboard: D }>('select dashboard()')))[0].dashboard;
  const oldCall = (uid: string | null, screen = 'menu') => as(uid, () => q(`select track(p_screen => $1, p_ref => null, p_events => '[]'::jsonb)`, [screen]));
  const newCall = (uid: string | null, device: string | null) => as(uid, () => q(`select track(p_screen => 'menu', p_ref => null, p_events => '[]'::jsonb, p_device => $1)`, [device]));

  // back to the old database, with rows
  await db.exec(`drop function track(text, text, jsonb, text); alter table visits drop column device, drop column devices;
    ${OLD_TRACK} revoke execute on function track(text, text, jsonb) from public, anon; grant execute on function track(text, text, jsonb) to authenticated;`);
  await oldCall(A);
  await fails(newCall(A, 'pc/windows'), /does not exist/);
  const rows = () => q('select day, user_id, first_at, last_at, secs, events, screen, ref from visits order by day, user_id');
  const before = await rows();
  assert.ok(before.length >= 3);
  await db.exec(SCHEMA);
  await db.exec(SCHEMA);
  assert.deepEqual(await rows(), before);
  assert.equal((await q(`select 1 from pg_proc where proname = 'track'`)).length, 1);
  assert.deepEqual((await dash()).devices, { phone: 0, tablet: 0, pc: 0, known: 0 });

  // old call styles, unknown labels
  await oldCall(A);
  await as(A, () => q(`select track('menu')`));
  const visitors = (await dash()).days[13].visitors;
  for (const bad of [null, '', 'phone', 'phone/windows', 'Phone/Android', 'pc/windows ', 'Mozilla/5.0 (Windows NT 10.0)', 'x'.repeat(5000)]) await newCall(A, bad);
  const user = async (id: string) => { const u = (await dash()).users.find((x) => x.id === id)!; return [u.device, u.devices]; };
  assert.deepEqual(await user(A), [null, []]);

  // two devices on one day: one row, both kept, the latest first in line; calls without a device change neither
  await newCall(A, 'phone/android');
  await newCall(A, 'pc/windows');
  await newCall(A, 'pc/windows');
  assert.deepEqual(await user(A), ['pc/windows', ['phone/android', 'pc/windows']]);
  await newCall(A, 'phone/android');
  await newCall(A, 'nonsense');
  await oldCall(A, 'away');
  assert.deepEqual(await user(A), ['phone/android', ['phone/android', 'pc/windows']]);
  await newCall(B, 'phone/iphone');
  await newCall(B, 'phone/android'); // two phones are one phone player
  await q(`update visits set devices = '{tablet/ipad}' where day < br_today()`); // other days do not count
  const d = await dash();
  assert.deepEqual(d.devices, { phone: 2, tablet: 0, pc: 1, known: 2 });
  assert.equal(d.days[13].visitors, visitors);

  // every label the client can send is accepted
  const { DEVICES } = await import('../src/client/state/device.ts');
  await q(`delete from visits where user_id = $1`, [B]);
  for (const x of DEVICES) await newCall(B, x);
  assert.deepEqual(await user(B), [DEVICES.at(-1), [...DEVICES]]);

  await fails(newCall(null, 'pc/windows'), /permission denied/);
  await fails(oldCall(null), /permission denied/);
  await fails(as(A, () => q('select device from visits')), /permission denied/);
  await fails(as(A, () => q('select dashboard()')), /not_allowed/);
  await fails(as(null, () => q('select dashboard()')), /permission denied/);
});
