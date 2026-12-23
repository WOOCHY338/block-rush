-- =====================================================================================
-- BLOCK RUSH - Supabase schema (free tier friendly)
--
-- Paste the whole file into Supabase Dashboard > SQL Editor > New query > Run.
-- It is idempotent: running it again upgrades functions/policies without losing data.
--
-- What lives here: player profiles, room hearts, PUBLISHED user maps (+ likes, plays,
-- best records). Drafts stay in the player's browser. Official maps are bundled in the
-- client and never stored here. Multiplayer rooms are P2P (host's browser); Supabase
-- Realtime presence/broadcast is only used for signalling - no tables needed for that.
--
-- Requirements: Authentication > Sign In / Providers > "Allow anonymous sign-ins" = ON.
--
-- Economy note: coins / xp / items are CLIENT-AUTHORITATIVE. The browser applies the
-- shared rules (src/shared/profile.ts) and saves the result via save_profile(). The DB
-- only enforces sanity limits (non-negative coins, sizes). Good enough for a casual game.
-- =====================================================================================

-- trigram search is optional; skip quietly where the extension is unavailable
do $$ begin
  create extension if not exists pg_trgm;
exception when others then
  raise notice 'pg_trgm unavailable - map search falls back to sequential ilike';
end $$;

-- Korean calendar day (matches dayKey() in src/shared/cosmetics.ts)
create or replace function public.br_today() returns date
language sql stable set search_path = public as $$
  select (now() at time zone 'Asia/Seoul')::date
$$;

-- =====================================================================================
-- profiles
-- =====================================================================================
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  nickname    text not null,
  level       int  not null default 1,
  xp          int  not null default 0,
  coins       int  not null default 0,
  hearts      int  not null default 0,
  look        jsonb not null default '{}'::jsonb,
  room        jsonb not null default '{}'::jsonb,
  stats       jsonb not null default '{}'::jsonb,
  profile     jsonb not null default '{}'::jsonb,   -- full shared Profile object (owner only)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.profiles drop constraint if exists profiles_nickname_chk;
alter table public.profiles add constraint profiles_nickname_chk
  check (char_length(nickname) between 2 and 12 and nickname !~ '[<>[:cntrl:]]');
alter table public.profiles drop constraint if exists profiles_numbers_chk;
alter table public.profiles add constraint profiles_numbers_chk
  check (coins >= 0 and coins <= 100000000 and xp >= 0 and hearts >= 0 and level between 1 and 999);
alter table public.profiles drop constraint if exists profiles_size_chk;
alter table public.profiles add constraint profiles_size_chk
  check (octet_length(look::text) <= 1024 and octet_length(room::text) <= 8192
     and octet_length(stats::text) <= 2048 and octet_length(profile::text) <= 32768);

create unique index if not exists profiles_nickname_key on public.profiles (lower(nickname));

alter table public.profiles enable row level security;
drop policy if exists profiles_read on public.profiles;
create policy profiles_read on public.profiles for select using (true);
drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles for insert with check (id = auth.uid());
drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());

-- column level privileges: everybody reads the public columns, nobody reads `profile`/`coins`
-- directly (owner uses my_profile()), and hearts can only change through send_heart().
revoke all on public.profiles from anon, authenticated;
grant select (id, nickname, level, xp, hearts, look, room, stats, created_at, updated_at)
  on public.profiles to anon, authenticated;
grant insert (id, nickname, level, xp, coins, look, room, stats, profile)
  on public.profiles to authenticated;
grant update (nickname, level, xp, coins, look, room, stats, profile, updated_at)
  on public.profiles to authenticated;

-- the owner's full profile (+ authoritative heart count)
create or replace function public.my_profile() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('profile', p.profile, 'nickname', p.nickname, 'hearts', p.hearts,
                            'created_at', p.created_at, 'updated_at', p.updated_at)
  from public.profiles p where p.id = auth.uid()
$$;

-- create or overwrite the caller's profile in ONE request (clients debounce calls to this)
create or replace function public.save_profile(p jsonb, lvl int) returns timestamptz
language plpgsql security definer set search_path = public as $$
declare
  uid  uuid := auth.uid();
  nick text := btrim(coalesce(p->>'nickname', ''));
  body jsonb := p - 'roomHearts' - 'id';
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'bad_profile' using errcode = '22023'; end if;
  insert into public.profiles as t (id, nickname, level, xp, coins, look, room, stats, profile, updated_at)
  values (uid, nick, greatest(1, least(999, coalesce(lvl, 1))),
          greatest(0, coalesce((p->>'xp')::int, 0)), coalesce((p->>'coins')::int, 0),
          coalesce(p->'look', '{}'::jsonb), coalesce(p->'room', '{}'::jsonb), coalesce(p->'stats', '{}'::jsonb),
          body, now())
  on conflict (id) do update set
    nickname = excluded.nickname, level = excluded.level, xp = excluded.xp, coins = excluded.coins,
    look = excluded.look, room = excluded.room, stats = excluded.stats, profile = excluded.profile,
    updated_at = now();
  return now();
end $$;

-- =====================================================================================
-- room hearts: one heart per visitor per owner per (Korean) day
-- =====================================================================================
create table if not exists public.room_hearts (
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  visitor_id uuid not null references public.profiles(id) on delete cascade,
  day        date not null default public.br_today(),
  primary key (owner_id, visitor_id, day)
);
alter table public.room_hearts enable row level security;   -- no policies: RPC only
revoke all on public.room_hearts from anon, authenticated;

create or replace function public.send_heart(p_target uuid) returns int
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int; h int;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_target = uid then raise exception 'self_heart' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.profiles where id = p_target) then raise exception 'not_found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.profiles where id = uid) then raise exception 'no_profile' using errcode = 'P0002'; end if;
  insert into public.room_hearts (owner_id, visitor_id, day) values (p_target, uid, public.br_today())
    on conflict do nothing;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'already_sent' using errcode = 'P0001'; end if;
  update public.profiles set hearts = hearts + 1 where id = p_target returning hearts into h;
  delete from public.room_hearts where day < public.br_today() - 2;   -- keep the table tiny
  return h;
end $$;

-- =====================================================================================
-- maps (published only)
-- =====================================================================================
create table if not exists public.maps (
  id             uuid primary key default gen_random_uuid(),
  author_id      uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  author_name    text not null default '',
  name           text not null,
  description    text not null default '',
  difficulty     smallint not null default 2,
  theme          text not null default 'meadow',
  bgm            text not null default 'rush',
  air_jumps      smallint not null default 0,
  dashes         smallint not null default 0,
  w              smallint not null,
  h              smallint not null,
  data           text not null,       -- 'z1:' + base64(deflate-raw(JSON MapData))
  mini           text not null default '', -- 'm1:' tiny preview grid, rendered client-side
  plays          int not null default 0,
  likes          int not null default 0,
  clears         int not null default 0,
  clear_ms_total bigint not null default 0,
  best_ms        int,
  hot            double precision not null default 0,
  is_public      boolean not null default true,  -- false = unlisted (playable by id / in rooms)
  created_at     timestamptz not null default now(),
  published_at   timestamptz not null default now(),
  updated_at     timestamptz not null default now()  -- bumps only when content changes (cache key)
);
alter table public.maps add column if not exists dashes smallint not null default 0;

alter table public.maps drop constraint if exists maps_fields_chk;
alter table public.maps add constraint maps_fields_chk check (
  char_length(name) between 1 and 32 and char_length(description) <= 200
  and difficulty between 1 and 5 and air_jumps between 0 and 1 and dashes between 0 and 1
  and char_length(theme) <= 16 and char_length(bgm) <= 16
  and w between 20 and 600 and h between 12 and 80
  and plays >= 0 and likes >= 0 and clears >= 0);
alter table public.maps drop constraint if exists maps_size_chk;
alter table public.maps add constraint maps_size_chk check (
  octet_length(data) < 49152 and octet_length(mini) < 4096
  and (data like 'z1:%' or data like 'j1:%'));

create index if not exists maps_author_idx  on public.maps (author_id, updated_at desc);
create index if not exists maps_hot_idx     on public.maps (hot desc)                   where is_public;
create index if not exists maps_likes_idx   on public.maps (likes desc, plays desc)     where is_public;
create index if not exists maps_new_idx     on public.maps (published_at desc)          where is_public;
create index if not exists maps_plays_idx   on public.maps (plays desc, likes desc)     where is_public;
create index if not exists maps_diff_hot_idx on public.maps (difficulty, hot desc)      where is_public;
do $$ begin
  create index if not exists maps_name_trgm on public.maps using gin (name gin_trgm_ops);
  create index if not exists maps_author_trgm on public.maps using gin (author_name gin_trgm_ops);
exception when others then
  raise notice 'trigram indexes skipped';
end $$;

-- content / counter bookkeeping, author name denormalisation and the per-user limit
create or replace function public.maps_before_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if (select count(*) from public.maps where author_id = new.author_id) >= 30 then
      raise exception 'map_limit' using errcode = 'P0001', hint = 'max 30 published maps per user';
    end if;
    select nickname into new.author_name from public.profiles where id = new.author_id;
    new.author_name := coalesce(new.author_name, '');
    new.plays := 0; new.likes := 0; new.clears := 0; new.clear_ms_total := 0; new.best_ms := null;
    new.created_at := now(); new.published_at := now(); new.updated_at := now();
  else
    new.id := old.id; new.author_id := old.author_id; new.created_at := old.created_at; new.published_at := old.published_at;
    if (new.data, new.name, new.description, new.difficulty, new.theme, new.bgm, new.air_jumps, new.dashes, new.w, new.h, new.mini)
       is distinct from
       (old.data, old.name, old.description, old.difficulty, old.theme, old.bgm, old.air_jumps, old.dashes, old.w, old.h, old.mini) then
      new.updated_at := now();
    else
      new.updated_at := old.updated_at;
    end if;
  end if;
  -- "recommended" ranking: engagement (log) + freshness, indexable because it is stored
  new.hot := ln(greatest(new.likes * 4 + new.plays + new.clears * 2 + 5, 1))
             + extract(epoch from new.published_at) / 259200.0;
  return new;
end $$;
drop trigger if exists maps_before_write on public.maps;
create trigger maps_before_write before insert or update on public.maps
  for each row execute function public.maps_before_write();

create or replace function public.profiles_after_rename() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.nickname is distinct from old.nickname then
    update public.maps set author_name = new.nickname where author_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists profiles_after_rename on public.profiles;
create trigger profiles_after_rename after update of nickname on public.profiles
  for each row execute function public.profiles_after_rename();

alter table public.maps enable row level security;
drop policy if exists maps_read on public.maps;
create policy maps_read on public.maps for select using (true);  -- every row is published; is_public only controls listing
drop policy if exists maps_insert_own on public.maps;
create policy maps_insert_own on public.maps for insert with check (author_id = auth.uid());
drop policy if exists maps_update_own on public.maps;
create policy maps_update_own on public.maps for update using (author_id = auth.uid()) with check (author_id = auth.uid());
drop policy if exists maps_delete_own on public.maps;
create policy maps_delete_own on public.maps for delete using (author_id = auth.uid());

-- counters (plays/likes/clears/best) are only writable through the RPCs below
revoke all on public.maps from anon, authenticated;
grant select on public.maps to anon, authenticated;
grant insert (id, author_id, name, description, difficulty, theme, bgm, air_jumps, dashes, w, h, data, mini, is_public)
  on public.maps to authenticated;
grant update (name, description, difficulty, theme, bgm, air_jumps, dashes, w, h, data, mini, is_public)
  on public.maps to authenticated;
grant delete on public.maps to authenticated;

-- =====================================================================================
-- likes
-- =====================================================================================
create table if not exists public.map_likes (
  map_id     uuid not null references public.maps(id) on delete cascade,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (map_id, user_id)
);
create index if not exists map_likes_user_idx on public.map_likes (user_id);
alter table public.map_likes enable row level security;
drop policy if exists map_likes_read_own on public.map_likes;
create policy map_likes_read_own on public.map_likes for select using (user_id = auth.uid());
drop policy if exists map_likes_insert_own on public.map_likes;
create policy map_likes_insert_own on public.map_likes for insert with check (user_id = auth.uid());
drop policy if exists map_likes_delete_own on public.map_likes;
create policy map_likes_delete_own on public.map_likes for delete using (user_id = auth.uid());
revoke all on public.map_likes from anon, authenticated;
grant select, insert, delete on public.map_likes to authenticated;

create or replace function public.map_likes_count() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    update public.maps set likes = likes + 1 where id = new.map_id;
  else
    update public.maps set likes = greatest(0, likes - 1) where id = old.map_id;
  end if;
  return null;
end $$;
drop trigger if exists map_likes_count on public.map_likes;
create trigger map_likes_count after insert or delete on public.map_likes
  for each row execute function public.map_likes_count();

create or replace function public.toggle_like(p_map uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int; c int;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.maps where id = p_map and is_public) then raise exception 'not_found' using errcode = 'P0002'; end if;
  delete from public.map_likes where map_id = p_map and user_id = uid;
  get diagnostics n = row_count;
  if n = 0 then
    insert into public.map_likes (map_id, user_id) values (p_map, uid);
  end if;
  select likes into c from public.maps where id = p_map;
  return jsonb_build_object('liked', n = 0, 'likes', c);
end $$;

-- =====================================================================================
-- plays
-- =====================================================================================
create or replace function public.bump_plays(p_map uuid, p_n int default 1) returns void
language sql security definer set search_path = public as $$
  update public.maps set plays = plays + greatest(1, least(8, coalesce(p_n, 1))) where id = p_map
$$;

-- =====================================================================================
-- records: best solo time per (map, user), with the input replay so viewers can re-verify
-- map_id is text so bundled official maps ('off-...') get leaderboards too
-- =====================================================================================
create table if not exists public.records (
  map_id     text not null,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  ms         int  not null,
  inputs     text not null,
  last_day   date not null default public.br_today(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (map_id, user_id)
);
alter table public.records drop constraint if exists records_chk;
alter table public.records add constraint records_chk
  check (ms > 0 and ms < 3600000 and char_length(map_id) <= 64 and octet_length(inputs) <= 40000);
create index if not exists records_board_idx on public.records (map_id, ms);
alter table public.records enable row level security;
drop policy if exists records_read on public.records;
create policy records_read on public.records for select using (true);
revoke all on public.records from anon, authenticated;
grant select on public.records to anon, authenticated;

create or replace function public.submit_record(p_map text, p_ms int, p_inputs text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  today date := public.br_today();
  prev public.records%rowtype;
  pb boolean; is_first boolean; is_user_map boolean;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_ms is null or p_ms <= 0 or p_ms >= 3600000 or p_inputs is null or octet_length(p_inputs) > 40000 then
    raise exception 'bad_record' using errcode = '22023';
  end if;
  is_user_map := p_map ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  if is_user_map then
    if not exists (select 1 from public.maps where id = p_map::uuid) then raise exception 'not_found' using errcode = 'P0002'; end if;
  elsif p_map !~ '^off-[a-z0-9-]{1,40}$' then
    raise exception 'not_found' using errcode = 'P0002';
  end if;
  select * into prev from public.records where map_id = p_map and user_id = uid for update;
  if not found then
    insert into public.records (map_id, user_id, ms, inputs, last_day) values (p_map, uid, p_ms, p_inputs, today);
    pb := true; is_first := true;
  else
    pb := p_ms < prev.ms;
    is_first := prev.last_day is distinct from today;
    update public.records set
      ms = case when pb then p_ms else prev.ms end,
      inputs = case when pb then p_inputs else prev.inputs end,
      last_day = today, updated_at = now()
    where map_id = p_map and user_id = uid;
  end if;
  if is_user_map then
    update public.maps set clears = clears + 1, clear_ms_total = clear_ms_total + p_ms,
      best_ms = least(coalesce(best_ms, p_ms), p_ms)
    where id = p_map::uuid;
  end if;
  return jsonb_build_object('personal_best', pb, 'first_today', is_first);
end $$;

-- records of a deleted map go with it
create or replace function public.maps_after_delete() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.records where map_id = old.id::text;
  return null;
end $$;
drop trigger if exists maps_after_delete on public.maps;
create trigger maps_after_delete after delete on public.maps
  for each row execute function public.maps_after_delete();

-- =====================================================================================
-- creators ranking
-- =====================================================================================
create or replace function public.top_creators(p_limit int default 20)
returns table (id uuid, nickname text, maps bigint, likes bigint, plays bigint)
language sql stable set search_path = public as $$
  select m.author_id, max(m.author_name), count(*), coalesce(sum(m.likes), 0), coalesce(sum(m.plays), 0)
  from public.maps m where m.is_public
  group by m.author_id
  order by 4 desc, 5 desc
  limit greatest(1, least(50, coalesce(p_limit, 20)))
$$;

-- =====================================================================================
-- function privileges
-- =====================================================================================
revoke execute on function public.my_profile() from public, anon;
revoke execute on function public.save_profile(jsonb, int) from public, anon;
revoke execute on function public.send_heart(uuid) from public, anon;
revoke execute on function public.toggle_like(uuid) from public, anon;
revoke execute on function public.bump_plays(uuid, int) from public, anon;
revoke execute on function public.submit_record(text, int, text) from public, anon;
grant execute on function public.my_profile() to authenticated;
grant execute on function public.save_profile(jsonb, int) to authenticated;
grant execute on function public.send_heart(uuid) to authenticated;
grant execute on function public.toggle_like(uuid) to authenticated;
grant execute on function public.bump_plays(uuid, int) to authenticated;
grant execute on function public.submit_record(text, int, text) to authenticated;
grant execute on function public.top_creators(int) to anon, authenticated;
grant execute on function public.br_today() to anon, authenticated;
revoke execute on function public.maps_before_write() from public, anon, authenticated;
revoke execute on function public.profiles_after_rename() from public, anon, authenticated;
revoke execute on function public.map_likes_count() from public, anon, authenticated;
revoke execute on function public.maps_after_delete() from public, anon, authenticated;
