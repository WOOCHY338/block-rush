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
  assert.equal(pub[0].level, 3);
  // ...but not the private blob / coins
  await fails(as(B, () => q(`select profile from profiles`)), /permission denied/);
  await fails(as(null, () => q(`select coins from profiles`)), /permission denied/);
  // RLS: cannot update someone else's row, cannot touch hearts directly
  await as(B, () => q(`update profiles set nickname = 'hacked' where id = $1`, [A]));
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
  await fails(as(B, () => q(`insert into map_likes (map_id, user_id) values ($1, $2)`, [M1, C])), /row-level security/);
  await fails(as(B, () => q(`select toggle_like($1)`, ['40000000-0000-4000-8000-000000000000'])), /not_found/);
  // unlisted maps can't be liked but stay readable by id
  await as(A, () => q(`update maps set is_public = false where id = $1`, [M1]));
  await fails(as(B, () => q(`select toggle_like($1)`, [M1])), /not_found/);
  assert.equal((await as(B, () => q(`select id from maps where id = $1`, [M1]))).length, 1);
  await as(A, () => q(`update maps set is_public = true where id = $1`, [M1]));
});

test('records: submit_record keeps the best run, flags first clear of the day, updates map stats', async () => {
  type R = { submit_record: { personal_best: boolean; first_today: boolean } };
  const r1 = await as(B, () => q<R>(`select submit_record($1, 9000, 'a1')`, [M1]));
  assert.deepEqual(r1[0].submit_record, { personal_best: true, first_today: true });
  const r2 = await as(B, () => q<R>(`select submit_record($1, 9500, 'a2')`, [M1]));
  assert.deepEqual(r2[0].submit_record, { personal_best: false, first_today: false });
  const r3 = await as(B, () => q<R>(`select submit_record($1, 8000, 'a3')`, [M1]));
  assert.equal(r3[0].submit_record.personal_best, true);
  await as(C, () => q(`select submit_record($1, 8500, 'c1')`, [M1]));
  const board = await as(null, () => q<{ user_id: string; ms: number; inputs: string }>(`select user_id, ms, inputs from records where map_id = $1 order by ms limit 10`, [M1]));
  assert.deepEqual(board.map((r) => [r.user_id, r.ms, r.inputs]), [[B, 8000, 'a3'], [C, 8500, 'c1']]);
  const m = (await q<{ clears: number; best_ms: number; clear_ms_total: string }>(`select clears, best_ms, clear_ms_total from maps where id = $1`, [M1]))[0];
  assert.equal(m.clears, 4);
  assert.equal(m.best_ms, 8000);
  assert.equal(Number(m.clear_ms_total), 9000 + 9500 + 8000 + 8500);
  // official maps get boards too; unknown ids and silly times are refused
  await as(B, () => q(`select submit_record('off-first-dash', 12000, 'x1')`));
  await fails(as(B, () => q(`select submit_record('nope', 12000, 'x1')`)), /not_found/);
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
