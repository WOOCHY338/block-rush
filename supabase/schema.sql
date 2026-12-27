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
-- Anti-cheat note: the browser applies the shared rules (src/shared/profile.ts), but
-- save_profile() compares every save with the stored row: items must be paid for, daily
-- earnings are capped, attendance follows the server's clock, level comes from xp. Tables
-- are never writable directly. See supabase/ANTICHEAT.md. Owner tools (SQL Editor only):
--   select public.br_ban('<user id>');   select public.br_unban('<user id>');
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
-- no insert/update policies: every write goes through save_profile()
drop policy if exists profiles_insert_own on public.profiles;
drop policy if exists profiles_update_own on public.profiles;

-- column level privileges: everybody reads the public columns, nobody reads `profile`/`coins`
-- directly (owner uses my_profile()), and hearts can only change through send_heart().
revoke all on public.profiles from anon, authenticated;
grant select (id, nickname, level, xp, hearts, look, room, stats, created_at, updated_at)
  on public.profiles to anon, authenticated;

-- ---------------------------------------------------------------- game owner (admin) accounts
-- An account becomes admin by presenting the owner's secret key (kept only in the owner's browser).
-- Only the key's SHA-256 is stored here; keys are added from the SQL Editor (see ANTICHEAT.md).
create table if not exists public.br_admin_keys (
  key_hash text primary key check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
create table if not exists public.br_admins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.br_admin_keys enable row level security;
alter table public.br_admins enable row level security;
revoke all on public.br_admin_keys from anon, authenticated;
revoke all on public.br_admins from anon, authenticated;

-- the owner's full profile (+ authoritative heart count)
create or replace function public.my_profile() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('profile', p.profile, 'nickname', p.nickname, 'hearts', p.hearts,
                            'created_at', p.created_at, 'updated_at', p.updated_at,
                            'admin', exists (select 1 from public.br_admins a where a.user_id = p.id))
  from public.profiles p where p.id = auth.uid()
$$;

-- ---------------------------------------------------------------- anti-cheat bookkeeping
-- item catalogue: must match ITEMS in src/shared/cosmetics.ts (checked by tests/supabase-schema.test.ts)
create table if not exists public.br_items (
  id text primary key, slot text not null, price int not null, special boolean not null
);
insert into public.br_items (id, slot, price, special) values
  ('c_sky', 'color', 0, false),
  ('c_lemon', 'color', 0, false),
  ('c_mint', 'color', 0, false),
  ('c_coral', 'color', 0, false),
  ('c_grape', 'color', 120, false),
  ('c_orange', 'color', 120, false),
  ('c_snow', 'color', 150, false),
  ('c_coal', 'color', 150, false),
  ('c_pink', 'color', 200, false),
  ('c_lime', 'color', 200, false),
  ('c_navy', 'color', 260, false),
  ('c_gold', 'color', 800, false),
  ('h_none', 'hat', 0, false),
  ('h_cap', 'hat', 150, false),
  ('h_beanie', 'hat', 150, false),
  ('h_band', 'hat', 100, false),
  ('h_party', 'hat', 220, false),
  ('h_cat', 'hat', 300, false),
  ('h_bunny', 'hat', 300, false),
  ('h_helmet', 'hat', 450, false),
  ('h_tophat', 'hat', 500, false),
  ('h_wizard', 'hat', 650, false),
  ('h_horns', 'hat', 650, false),
  ('h_halo', 'hat', 1200, false),
  ('h_crown', 'hat', 0, true),
  ('f_none', 'face', 0, false),
  ('f_blush', 'face', 80, false),
  ('f_glasses', 'face', 160, false),
  ('f_band', 'face', 120, false),
  ('f_shades', 'face', 300, false),
  ('f_mask', 'face', 380, false),
  ('f_mustache', 'face', 260, false),
  ('f_visor', 'face', 900, false),
  ('f_star', 'face', 0, true),
  ('t_none', 'trail', 0, false),
  ('t_spark', 'trail', 350, false),
  ('t_leaf', 'trail', 350, false),
  ('t_bubble', 'trail', 450, false),
  ('t_flame', 'trail', 700, false),
  ('t_rainbow', 'trail', 1500, false),
  ('w_plain', 'wallpaper', 0, false),
  ('w_stripe', 'wallpaper', 120, false),
  ('w_brick', 'wallpaper', 200, false),
  ('w_wood', 'wallpaper', 200, false),
  ('w_star', 'wallpaper', 450, false),
  ('w_check', 'wallpaper', 300, false),
  ('fl_wood', 'floor', 0, false),
  ('fl_tile', 'floor', 150, false),
  ('fl_carpet', 'floor', 220, false),
  ('fl_grass', 'floor', 300, false),
  ('fl_neon', 'floor', 500, false),
  ('r_bed', 'furniture', 200, false),
  ('r_desk', 'furniture', 150, false),
  ('r_chair', 'furniture', 60, false),
  ('r_plant', 'furniture', 80, false),
  ('r_lamp', 'furniture', 90, false),
  ('r_shelf', 'furniture', 220, false),
  ('r_sofa', 'furniture', 280, false),
  ('r_tv', 'furniture', 350, false),
  ('r_arcade', 'furniture', 600, false),
  ('r_tank', 'furniture', 420, false),
  ('r_rug', 'furniture', 120, false),
  ('r_window', 'furniture', 100, false),
  ('r_poster', 'furniture', 90, false),
  ('r_clock', 'furniture', 110, false),
  ('r_shelfw', 'furniture', 130, false),
  ('r_trophy', 'furniture', 0, true),
  ('r_cake', 'furniture', 0, true)
on conflict (id) do update set slot = excluded.slot, price = excluded.price, special = excluded.special;
alter table public.br_items enable row level security;
revoke all on public.br_items from anon, authenticated;

-- what each player earned today (server clock), and the ban flag
create table if not exists public.profile_guard (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  day     date not null default public.br_today(),
  coins   int not null default 0,
  xp      int not null default 0,
  races   int not null default 0,
  solo    int not null default 0,
  jumps   int not null default 0,
  clamped int not null default 0,        -- how often a save claimed more than allowed
  banned  boolean not null default false
);
alter table public.profile_guard enable row level security;
revoke all on public.profile_guard from anon, authenticated;

create or replace function public.br_check_ban(p_uid uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if exists (select 1 from public.profile_guard where user_id = p_uid and banned) then
    raise exception 'banned' using errcode = 'P0001';
  end if;
end $$;

-- lenient integer read: anything that is not a number counts as 0
create or replace function public.br_int(j jsonb, k text) returns int
language sql immutable set search_path = public as $$
  select case when jsonb_typeof(j->k) = 'number'
    then greatest(-2000000000, least(2000000000, trunc((j->>k)::numeric)))::int else 0 end
$$;

-- same curve as levelFromXp() in src/shared/cosmetics.ts
create or replace function public.br_level(p_xp int) returns int
language plpgsql immutable set search_path = public as $$
declare l int := 1; rest int := greatest(0, p_xp);
begin
  while l < 99 and rest >= 80 + (l - 1) * 40 loop
    rest := rest - (80 + (l - 1) * 40);
    l := l + 1;
  end loop;
  return l;
end $$;

-- Create or update the caller's profile in ONE request (clients debounce calls to this).
-- The caller's numbers are a claim, checked against the stored row. Returns what was stored.
drop function if exists public.save_profile(jsonb, int);
create function public.save_profile(p jsonb, lvl int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  -- daily ceilings: far above a long real session, far below what a script would claim
  cap_coins constant int := 5000;
  cap_xp    constant int := 9000;
  cap_races constant int := 250;
  cap_solo  constant int := 500;
  cap_jumps constant int := 100000;
  uid    uuid := auth.uid();
  today  date := public.br_today();
  nick   text := btrim(coalesce(p->>'nickname', ''));
  old    public.profiles%rowtype;
  g      public.profile_guard%rowtype;
  fresh  boolean;
  op     jsonb;                      -- stored profile object
  it     record;
  owned  jsonb := '{}'::jsonb;
  oldc   int; newc int; cnt int;
  spent  int := 0;
  old_coins int; old_xp int;
  want   int; got int;
  f_coins int; f_xp int;
  att    jsonb; ol text; nl text; streak int;
  os     jsonb; ns jsonb; st jsonb;
  d_races int; d_solo int; d_jumps int;
  look   jsonb; room jsonb;
  clamped boolean := false;
  adm    boolean := exists (select 1 from public.br_admins where user_id = auth.uid());
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if jsonb_typeof(p) is distinct from 'object' then raise exception 'bad_profile' using errcode = '22023'; end if;
  if octet_length(p::text) > 40000 then raise exception 'profiles_size_chk' using errcode = '23514'; end if;
  perform public.br_check_ban(uid);
  -- one save at a time per player, including the very first one
  perform pg_advisory_xact_lock(hashtextextended(uid::text, 0));

  select * into old from public.profiles where id = uid for update;
  fresh := not found;
  op := coalesce(old.profile, '{}'::jsonb);
  old_coins := case when fresh then 100 else old.coins end;
  old_xp := case when fresh then 0 else old.xp end;
  select * into g from public.profile_guard where user_id = uid;
  if not found or g.day <> today then
    g.day := today; g.coins := 0; g.xp := 0; g.races := 0; g.solo := 0; g.jumps := 0;
  end if;
  g.clamped := coalesce(g.clamped, 0);

  -- attendance: one step per server day (yesterday is accepted for a save sent around midnight)
  att := coalesce(op->'attendance', '{"last": null, "streak": 0, "total": 0}'::jsonb);
  ol := att->>'last';
  nl := p->'attendance'->>'last';
  if nl is not null and nl is distinct from ol
     and nl in (today::text, (today - 1)::text) and (ol is null or nl > ol) then
    streak := case when ol = (nl::date - 1)::text then public.br_int(att, 'streak') + 1 else 1 end;
    att := jsonb_build_object('last', nl, 'streak', streak, 'total', public.br_int(att, 'total') + 1);
  end if;

  -- play statistics only go up, by a believable amount per day
  os := coalesce(old.stats, '{}'::jsonb);
  ns := case when jsonb_typeof(p->'stats') = 'object' then p->'stats' else '{}'::jsonb end;
  d_races := greatest(0, least(public.br_int(ns, 'races') - public.br_int(os, 'races'), cap_races - g.races));
  d_solo  := greatest(0, least(public.br_int(ns, 'soloClears') - public.br_int(os, 'soloClears'), cap_solo - g.solo));
  d_jumps := greatest(0, least(public.br_int(ns, 'jumps') - public.br_int(os, 'jumps'), cap_jumps - g.jumps));
  st := jsonb_build_object(
    'races',         public.br_int(os, 'races') + d_races,
    'finishes',      public.br_int(os, 'finishes') + greatest(0, least(public.br_int(ns, 'finishes') - public.br_int(os, 'finishes'), d_races)),
    'podiums',       public.br_int(os, 'podiums') + greatest(0, least(public.br_int(ns, 'podiums') - public.br_int(os, 'podiums'), d_races)),
    'wins',          public.br_int(os, 'wins') + greatest(0, least(public.br_int(ns, 'wins') - public.br_int(os, 'wins'), d_races)),
    'soloClears',    public.br_int(os, 'soloClears') + d_solo,
    'jumps',         public.br_int(os, 'jumps') + d_jumps,
    'mapsPublished', public.br_int(os, 'mapsPublished') + greatest(0, least(public.br_int(ns, 'mapsPublished') - public.br_int(os, 'mapsPublished'), 30)));

  -- items: new ones must be paid for (or their condition met); unknown ids are dropped
  for it in select * from public.br_items loop
    oldc := public.br_int(op->'owned', it.id);
    newc := public.br_int(p->'owned', it.id);
    if adm then  -- the game owner has everything
      cnt := case when it.slot = 'furniture' then 5 else 1 end;
    elsif it.special then
      cnt := case when oldc > 0 then 1
                  when newc > 0 and case it.id
                    when 'r_cake'   then public.br_int(att, 'streak') >= 3
                    when 'h_crown'  then public.br_int(att, 'streak') >= 7
                    when 'r_trophy' then public.br_int(st, 'wins') >= 10
                    when 'f_star'   then p->'missions'->'claimed' ? 'all'
                    else false end then 1
                  else 0 end;
    elsif it.price = 0 then
      cnt := 1;
    else
      cnt := greatest(oldc, least(newc, case when it.slot = 'furniture' then 5 else 1 end));
      spent := spent + it.price * (cnt - oldc);
    end if;
    if cnt > 0 then owned := owned || jsonb_build_object(it.id, cnt); end if;
  end loop;

  -- coins: stored + earned today (capped) - spent
  want := public.br_int(p, 'coins') - old_coins + spent;
  got := case when want <= 0 then want when fresh then 0 else greatest(0, least(want, cap_coins - g.coins)) end;
  if got < want then clamped := true; end if;
  f_coins := old_coins - spent + got;
  if adm then f_coins := 999999; got := 0; clamped := false; end if;
  if f_coins < 0 and public.br_int(p, 'coins') >= 0 then
    raise exception 'economy_rejected' using errcode = 'P0001';
  end if;
  g.coins := g.coins + greatest(0, got);
  -- xp never goes down
  want := greatest(0, public.br_int(p, 'xp') - old_xp);
  got := case when fresh then 0 else greatest(0, least(want, cap_xp - g.xp)) end;
  if got < want then clamped := true; end if;
  f_xp := old_xp + got;
  g.xp := g.xp + got;
  g.races := g.races + d_races; g.solo := g.solo + d_solo; g.jumps := g.jumps + d_jumps;
  if clamped then g.clamped := g.clamped + 1; end if;

  -- what others see: only things the player owns
  select jsonb_object_agg(x.slot, coalesce(
           (select i.id from public.br_items i where i.slot = x.slot and i.id = p->'look'->>x.slot and public.br_int(owned, i.id) > 0), x.def))
    into look
    from (values ('color', 'c_sky'), ('hat', 'h_none'), ('face', 'f_none'), ('trail', 't_none')) as x(slot, def);
  select jsonb_object_agg(x.slot, coalesce(
           (select i.id from public.br_items i where i.slot = x.slot and i.id = p->'room'->>x.slot and public.br_int(owned, i.id) > 0), x.def))
    into room
    from (values ('wallpaper', 'w_plain'), ('floor', 'fl_wood')) as x(slot, def);
  room := room || jsonb_build_object('items', coalesce((
    select jsonb_agg(z.e order by z.ord) from (
      select e, ord, e->>'id' as iid, row_number() over (partition by e->>'id' order by ord) as rn
      from jsonb_array_elements(case when jsonb_typeof(p->'room'->'items') = 'array' then p->'room'->'items' else '[]'::jsonb end)
           with ordinality as a(e, ord)
      where jsonb_typeof(e) = 'object'
    ) z join public.br_items i on i.id = z.iid and i.slot = 'furniture'
    where z.rn <= public.br_int(owned, z.iid) and z.ord <= 40), '[]'::jsonb));

  insert into public.profiles as t (id, nickname, level, xp, coins, look, room, stats, profile, updated_at)
  values (uid, nick, public.br_level(f_xp), f_xp, f_coins, look, room, st,
          (p - 'roomHearts' - 'id') || jsonb_build_object('coins', f_coins, 'xp', f_xp, 'owned', owned,
             'attendance', att, 'stats', st, 'look', look, 'room', room),
          now())
  on conflict (id) do update set
    nickname = excluded.nickname, level = excluded.level, xp = excluded.xp, coins = excluded.coins,
    look = excluded.look, room = excluded.room, stats = excluded.stats, profile = excluded.profile,
    updated_at = now();
  insert into public.profile_guard (user_id, day, coins, xp, races, solo, jumps, clamped)
  values (uid, g.day, g.coins, g.xp, g.races, g.solo, g.jumps, g.clamped)
  on conflict (user_id) do update set day = excluded.day, coins = excluded.coins, xp = excluded.xp,
    races = excluded.races, solo = excluded.solo, jumps = excluded.jumps, clamped = excluded.clamped;
  return jsonb_build_object('coins', f_coins, 'xp', f_xp, 'clamped', clamped);
end $$;

-- Turn the caller's account into an admin account (needs an existing profile).
create or replace function public.claim_admin(p_key text) returns boolean
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); pr jsonb;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform public.br_check_ban(uid);
  if p_key is null or not exists (select 1 from public.br_admin_keys
       where key_hash = encode(sha256(convert_to(p_key, 'UTF8')), 'hex')) then
    raise exception 'bad_admin_key' using errcode = '42501';
  end if;
  select profile || jsonb_build_object('nickname', nickname) into pr from public.profiles where id = uid;
  if pr is null then raise exception 'no_profile' using errcode = 'P0001'; end if;
  insert into public.br_admins (user_id) values (uid) on conflict do nothing;
  perform public.save_profile(pr, 1);  -- unlocks every item right away
  return true;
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
    perform public.br_check_ban(new.author_id);
    if (select count(*) from public.maps where author_id = new.author_id) >= 30 then
      raise exception 'map_limit' using errcode = 'P0001', hint = 'max 30 published maps per user';
    end if;
    select nickname into new.author_name from public.profiles where id = new.author_id;
    new.author_name := coalesce(new.author_name, '');
    new.plays := 0; new.likes := 0; new.clears := 0; new.clear_ms_total := 0; new.best_ms := null;
    new.created_at := now(); new.published_at := now(); new.updated_at := now();
  else
    if new.is_public and not old.is_public then perform public.br_check_ban(old.author_id); end if;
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
-- writes only through toggle_like()
drop policy if exists map_likes_insert_own on public.map_likes;
drop policy if exists map_likes_delete_own on public.map_likes;
revoke all on public.map_likes from anon, authenticated;
grant select on public.map_likes to authenticated;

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
  perform public.br_check_ban(uid);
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
-- per player, map and (Korean) day: how many plays / clears were already counted
create table if not exists public.play_log (
  user_id uuid not null references auth.users(id) on delete cascade,
  map_id  uuid not null references public.maps(id) on delete cascade,
  day     date not null default public.br_today(),
  plays   int not null default 0,
  clears  int not null default 0,
  primary key (user_id, map_id, day)
);
alter table public.play_log enable row level security;
revoke all on public.play_log from anon, authenticated;

drop function if exists public.bump_plays(uuid, int);
create function public.bump_plays(p_map uuid, p_n int default 1) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int := greatest(1, least(8, coalesce(p_n, 1))); had int;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.maps where id = p_map) then return; end if;
  insert into public.play_log (user_id, map_id, day) values (uid, p_map, public.br_today()) on conflict do nothing;
  select plays into had from public.play_log
    where user_id = uid and map_id = p_map and day = public.br_today() for update;
  n := least(n, 40 - had);           -- one account adds at most 40 plays per map and day
  if n <= 0 then return; end if;
  update public.play_log set plays = plays + n where user_id = uid and map_id = p_map and day = public.br_today();
  update public.maps set plays = plays + n where id = p_map;
  delete from public.play_log where user_id = uid and day < public.br_today() - 1;
end $$;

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

-- number of 60 Hz ticks in a replay ("<input><count base36>" joined by "."), or -1 when malformed
create or replace function public.br_replay_ticks(p_inputs text) returns int
language plpgsql immutable set search_path = public as $$
declare total bigint := 0; part text; n bigint; i int;
begin
  if p_inputs is null or p_inputs !~ '^[0-9a-f][0-9a-z]{1,4}(\.[0-9a-f][0-9a-z]{1,4})*$' then return -1; end if;
  foreach part in array string_to_array(p_inputs, '.') loop
    n := 0;
    for i in 2..length(part) loop
      n := n * 36 + strpos('0123456789abcdefghijklmnopqrstuvwxyz', substr(part, i, 1)) - 1;
    end loop;
    total := total + n;
  end loop;
  return least(total, 2000000000)::int;
end $$;

create or replace function public.submit_record(p_map text, p_ms int, p_inputs text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  today date := public.br_today();
  prev public.records%rowtype;
  pb boolean; is_first boolean; is_user_map boolean; counted int;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  perform public.br_check_ban(uid);
  if p_ms is null or p_ms <= 0 or p_ms >= 3600000 or p_inputs is null or octet_length(p_inputs) > 40000 then
    raise exception 'bad_record' using errcode = '22023';
  end if;
  -- the replay has to be long enough for the claimed time (viewers re-simulate it in full)
  if public.br_replay_ticks(p_inputs) < floor(p_ms * 60 / 1000.0) - 1 then
    raise exception 'bad_record' using errcode = '22023';
  end if;
  -- somebody else's replay cannot be handed in again
  if exists (select 1 from public.records where map_id = p_map and user_id <> uid and md5(inputs) = md5(p_inputs) and inputs = p_inputs) then
    raise exception 'copied_record' using errcode = 'P0001';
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
    -- clears feed the ranking: count at most 10 per player, map and day
    insert into public.play_log (user_id, map_id, day) values (uid, p_map::uuid, today) on conflict do nothing;
    update public.play_log set clears = clears + 1
      where user_id = uid and map_id = p_map::uuid and day = today and clears < 10;
    get diagnostics counted = row_count;
  end if;
  if is_user_map and (counted > 0 or pb) then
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
-- visits + activity: what the owner's dashboard shows (nobody else can read either table)
-- =====================================================================================
create table if not exists public.visits (
  day      date not null default public.br_today(),
  user_id  uuid not null references public.profiles(id) on delete cascade,
  first_at timestamptz not null default now(),
  last_at  timestamptz not null default now(),
  secs     int  not null default 0,      -- time with the game open and visible
  events   int  not null default 0,
  screen   text not null default 'menu',
  ref      text,                         -- map id for screens about one map
  primary key (day, user_id)
);
create table if not exists public.activity (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  kind    text not null,
  ref     text
);
create index if not exists activity_at_idx on public.activity (at desc);
create index if not exists activity_user_idx on public.activity (user_id);
create index if not exists visits_user_idx on public.visits (user_id);
-- coarse device label such as 'phone/android' (see track): the latest one, and all of that day's
alter table public.visits add column if not exists device text;
alter table public.visits add column if not exists devices text[] not null default '{}';
alter table public.visits enable row level security;     -- no policies: RPC only
alter table public.activity enable row level security;
revoke all on public.visits from anon, authenticated;
revoke all on public.activity from anon, authenticated;

-- The client calls this about once a minute while the game is visible: the current screen plus
-- what was started since the last call, as [[kind, ref], ...]. Unknown kinds are ignored.
-- Screen 'away' = the tab was hidden or closed: the time until the next call is not play time.
-- p_device: one of the labels below (src/client/state/device.ts), anything else is ignored. Older clients do not send it.
drop function if exists public.track(text, text, jsonb);  -- the version without p_device: two of them would make calls ambiguous
create or replace function public.track(p_screen text, p_ref text default null, p_events jsonb default '[]'::jsonb, p_device text default null) returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid(); today date := public.br_today(); had int; fresh boolean;
  dev text := case when p_device in ('phone/android', 'phone/iphone', 'phone/other', 'tablet/android', 'tablet/ipad', 'tablet/other',
    'pc/windows', 'pc/mac', 'pc/chromeos', 'pc/linux', 'pc/other') then p_device end;
begin
  if uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not exists (select 1 from public.profiles where id = uid) then return; end if;
  insert into public.visits as v (day, user_id, screen, ref, device, devices)
    values (today, uid, left(coalesce(p_screen, 'menu'), 16), left(p_ref, 40), dev, array_remove(array[dev], null))
    on conflict (day, user_id) do update set
      secs = v.secs + case when v.screen <> 'away' and now() - v.last_at < interval '150 seconds' then extract(epoch from now() - v.last_at)::int else 0 end,
      last_at = now(), screen = excluded.screen, ref = excluded.ref,
      device = coalesce(excluded.device, v.device),
      devices = case when excluded.device is null or excluded.device = any(v.devices) then v.devices else v.devices || excluded.device end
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
end $$;

-- who may open the dashboard: admin accounts and the official account (src/shared/official.ts)
create or replace function public.br_can_watch(p_uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_uid is not null and (p_uid = '12ea0bf2-dd29-4860-bd20-2dac33067ac7'::uuid
    or exists (select 1 from public.br_admins where user_id = p_uid))
$$;

-- name of a published map; refs come from clients, so anything that is not a uuid is just unknown
create or replace function public.br_map_name(p_ref text) returns text
language sql stable security definer set search_path = public as $$
  select name from public.maps
  where id = case when p_ref ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then p_ref::uuid end
$$;

create or replace function public.dashboard() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare today date := public.br_today(); t0 timestamptz;
begin
  if not public.br_can_watch(auth.uid()) then raise exception 'not_allowed' using errcode = '42501'; end if;
  t0 := today::timestamp at time zone 'Asia/Seoul';
  return jsonb_build_object(
    'now', now(),
    'since', (select min(day) from public.visits),
    'total', (select count(*) from public.profiles),
    'online', (select count(*) from (select distinct on (user_id) screen, last_at from public.visits
               where day >= today - 1 order by user_id, day desc) v  -- latest day only: leaving after midnight counts
               where screen <> 'away' and last_at > now() - interval '150 seconds'),
    'avg_secs', (select coalesce(avg(secs), 0)::int from public.visits where day = today),
    'days', (select jsonb_agg(jsonb_build_object('day', d::date,
        'visitors', (select count(*) from public.visits v where v.day = d::date),
        'fresh', (select count(*) from public.profiles p where p.created_at >= d::date::timestamp at time zone 'Asia/Seoul'
                                                         and p.created_at < (d::date + 1)::timestamp at time zone 'Asia/Seoul')) order by d)
      from generate_series(today - 13, today, interval '1 day') d),
    'kinds', (select coalesce(jsonb_object_agg(kind, n), '{}') from (select kind, count(*) n from public.activity where at >= t0 group by kind) k),
    'devices', (select jsonb_build_object(  -- players per kind; someone on two kinds is in both
        'phone', count(*) filter (where array_to_string(devices, ' ') like '%phone/%'),
        'tablet', count(*) filter (where array_to_string(devices, ' ') like '%tablet/%'),
        'pc', count(*) filter (where array_to_string(devices, ' ') like '%pc/%'),
        'known', count(*) filter (where devices <> '{}')) from public.visits where day = today),
    'users', (select coalesce(jsonb_agg(u order by u.last_at desc), '[]') from (
      select p.id, p.nickname, p.level, p.look, p.created_at >= t0 as fresh, v.first_at, v.last_at, v.secs, v.screen, v.ref, v.device, v.devices,
             v.screen <> 'away' and v.last_at > now() - interval '150 seconds' as online,
             public.br_map_name(v.ref) as map_name,
             (select count(*) from public.activity a where a.user_id = p.id and a.at >= t0 and a.kind in ('solo', 'ghost')) as solo,
             (select count(*) from public.activity a where a.user_id = p.id and a.at >= t0 and a.kind = 'race') as race,
             (select count(*) from public.activity a where a.user_id = p.id and a.at >= t0 and a.kind = 'clear') as clears,
             (select coalesce(jsonb_agg(t order by t.n desc), '[]') from (
                select a.ref, count(*) n, public.br_map_name(a.ref) as map_name
                from public.activity a where a.user_id = p.id and a.at >= t0 and a.ref is not null and a.kind in ('solo', 'ghost', 'race')
                group by a.ref order by 2 desc limit 8) t) as played
      from public.visits v join public.profiles p on p.id = v.user_id
      where v.day = today order by v.last_at desc limit 200) u),
    'feed', (select coalesce(jsonb_agg(f order by f.id desc), '[]') from (
      select a.id, a.at, a.kind, a.ref, p.nickname, public.br_map_name(a.ref) as map_name
      from public.activity a join public.profiles p on p.id = a.user_id order by a.id desc limit 60) f),
    'maps', (select coalesce(jsonb_agg(t order by t.n desc), '[]') from (
      select a.ref, count(*) n, public.br_map_name(a.ref) as map_name
      from public.activity a where a.at >= t0 and a.ref is not null and a.kind in ('solo', 'ghost', 'race')
      group by a.ref order by 2 desc limit 5) t));
end $$;

-- =====================================================================================
-- owner tools: run from the SQL Editor only (no API role may call them)
-- =====================================================================================
create or replace function public.br_ban(p_uid uuid) returns void
language plpgsql security definer set search_path = public as $$
declare touched uuid[];
begin
  insert into public.profile_guard (user_id, banned) values (p_uid, true)
    on conflict (user_id) do update set banned = true;
  select array_agg(m.id) into touched from public.maps m join public.records r on r.map_id = m.id::text where r.user_id = p_uid;
  delete from public.records where user_id = p_uid;
  update public.maps m set best_ms = (select min(r.ms) from public.records r where r.map_id = m.id::text) where m.id = any(touched);
  update public.maps set is_public = false where author_id = p_uid;
end $$;
create or replace function public.br_unban(p_uid uuid) returns void
language sql security definer set search_path = public as $$
  update public.profile_guard set banned = false where user_id = p_uid
$$;

-- =====================================================================================
-- function privileges
-- =====================================================================================
revoke execute on function public.my_profile() from public, anon;
revoke execute on function public.save_profile(jsonb, int) from public, anon;
revoke execute on function public.claim_admin(text) from public, anon;
revoke execute on function public.send_heart(uuid) from public, anon;
revoke execute on function public.toggle_like(uuid) from public, anon;
revoke execute on function public.bump_plays(uuid, int) from public, anon;
revoke execute on function public.submit_record(text, int, text) from public, anon;
revoke execute on function public.track(text, text, jsonb, text) from public, anon;
revoke execute on function public.dashboard() from public, anon;
grant execute on function public.track(text, text, jsonb, text) to authenticated;
grant execute on function public.dashboard() to authenticated;
grant execute on function public.my_profile() to authenticated;
grant execute on function public.save_profile(jsonb, int) to authenticated;
grant execute on function public.claim_admin(text) to authenticated;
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
revoke execute on function public.br_ban(uuid) from public, anon, authenticated;
revoke execute on function public.br_unban(uuid) from public, anon, authenticated;
revoke execute on function public.br_check_ban(uuid) from public, anon, authenticated;
revoke execute on function public.br_can_watch(uuid) from public, anon, authenticated;
revoke execute on function public.br_map_name(text) from public, anon, authenticated;
revoke execute on function public.br_replay_ticks(text) from public, anon, authenticated;
revoke execute on function public.br_int(jsonb, text) from public, anon, authenticated;
revoke execute on function public.br_level(int) from public, anon, authenticated;
