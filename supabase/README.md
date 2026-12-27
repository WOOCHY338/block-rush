# BLOCK RUSH × Supabase

Supabase (free plan) stores **accounts/profiles, room hearts, published user maps, likes, plays and
best records**. Multiplayer rooms are **P2P**: the host's browser runs the race, and Supabase
Realtime (presence/broadcast) is only used to find rooms and connect players to the host.
Without Supabase settings the game runs in offline mode (localStorage).
There is no game server. See the main [README](../README.md) (Korean) for the overview.

The live site (https://blockdash.kro.kr, also https://woochy338.github.io/block-rush/) already has
its Supabase project (Seoul) with this schema applied; the steps below are for a fork or a new project.

## 1. Create the project

1. Create a free project at https://supabase.com.
2. **SQL Editor → New query** → paste all of [`schema.sql`](./schema.sql) → **Run**.
   It is idempotent, so run it again after every update.
3. **Authentication → Sign In / Providers → "Allow anonymous sign-ins" = ON**
   (the "start as guest" flow uses anonymous sign-ins).
4. **Project Settings → API**: copy the *Project URL* and the *anon public* key.

## 2. Give the game the URL and key

Pick any of these:

- **GitHub Pages build** (what the live site uses): repository **Settings → Secrets and variables → Actions → Variables**,
  add `SUPABASE_URL` and `SUPABASE_ANON_KEY`. `pages.yml` passes them to the build as
  `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`, and `keepalive.yml` uses them too.
- **Local dev**: create `src/client/.env.local` (Vite's root is `src/client`):
  ```
  VITE_SUPABASE_URL=https://xxxx.supabase.co
  VITE_SUPABASE_ANON_KEY=eyJ...
  ```
- **In the game**: Settings → "온라인 서버 (Supabase)" → enter the URL and key → "연결 테스트" →
  "저장하고 연결". This is stored in the browser and overrides the build value.
- **Share link**: `https://…/block-rush/?sb=https://xxxx.supabase.co&key=eyJ...`

The anon key is meant to be public; the data is protected by RLS and column privileges.

## 3. Google login (optional)

1. **Google Cloud Console** → APIs & Services → **OAuth consent screen**: app name, support email,
   scopes `email`, `profile`, `openid`.
   - In **Testing** mode only the test users you add can sign in (100-user cap).
     Switch to **In production** (Publish app) to open it to everyone. With only the basic
     scopes, no Google review is needed.
2. **Credentials → Create credentials → OAuth client ID → Web application**
   - Authorized redirect URI: `https://<project-ref>.supabase.co/auth/v1/callback`
   - (Authorized JavaScript origins are optional: `https://blockdash.kro.kr`, `https://woochy338.github.io`, `http://localhost:5173`)
3. Supabase **Authentication → Sign In / Providers → Google**: enable it and paste the
   **Client ID** and **Client Secret**.
4. Supabase **Authentication → URL Configuration**
   - Site URL: `https://blockdash.kro.kr`
   - Redirect URLs: `https://blockdash.kro.kr/**`, `https://woochy338.github.io/block-rush/**`,
     `http://localhost:5173/**`
5. To let guests link their account to Google (keeping their progress and user id): turn ON
   **Authentication → Sign In / Providers → "Allow manual linking"**.

Flows in the game:
- Welcome screen → "Google로 로그인": the first time, after coming back from Google you choose a
  nickname (pre-filled from your Google name).
- Guest → Profile → "Google 계정 연결": the same account (same id, same profile row) gets a Google
  login. If that Google account already belongs to another BLOCK RUSH account, linking is refused
  with "이미 다른 BLOCK RUSH 계정에 연결된 구글 계정이에요".
- Profile → "로그아웃". A guest who logs out without linking cannot get the account back
  (the game warns before doing it).

## 4. Data model (schema.sql)

| Table / RPC | Purpose |
|---|---|
| `profiles` | public columns (nickname, level, xp, hearts, look, room, stats) readable by everyone; the full profile blob (`profile`) and `coins` only through `my_profile()`. Writes go through `save_profile(p, lvl)`. Unique nickname (case-insensitive), 2–12 chars, coins ≥ 0, size limits. |
| `room_hearts` + `send_heart(target)` | one heart per visitor per room owner per day (KST). |
| `maps` | **published maps only**. `data` = `z1:` + base64(deflate-raw(JSON)) under 48 KB; `mini` = tiny preview grid. Counters (`plays/likes/clears/best_ms`) can only be changed by RPCs/triggers. Max 30 per user (trigger). `updated_at` only moves when the content changes (it is the client cache key). `hot` is the stored "recommended" score. |
| `map_likes` + `toggle_like(map)` | likes; a trigger keeps `maps.likes` in sync. |
| `bump_plays(map, n)` | plays +1..8 (the room host reports one race at a time). |
| `records` + `submit_record(map, ms, inputs)` | best time per (map, user) with its input replay; returns `personal_best`, `first_today`. Official maps (`off-…`) get leaderboards too. |
| `top_creators(n)` | creator ranking. |
| `visits`, `activity` + `track(screen, ref, events, device)` | one row per player and day (time open, current screen, device) and what they started (rows kept 60 days, activity 14). The client reports about once a minute. The device is only a coarse label such as `phone/android` or `pc/windows`; the user agent, model and version are never sent. Not readable through the API. |
| `dashboard()` | the owner's dashboard; only for `br_admins` and the official account. |

**The economy is client-authoritative**: the browser runs the shared rules in `src/shared/profile.ts`
(check-in, missions, shop, look, room, race/solo rewards) and saves the result. The DB only checks
sanity limits. Leaderboards are protected by replays: viewers re-simulate the top runs and hide the
ones that don't reproduce their time.

## 5. Free-tier optimisations

- **Lists select summary columns only** (never `data`), page with `range()` fetching *limit + 1*
  rows instead of an exact `COUNT(*)`.
- **Partial indexes** for every sort (recommended `hot`, popular, new, plays) plus difficulty;
  trigram indexes for search when `pg_trgm` is available.
- **Map data is compressed** (deflate-raw + base64, typically 5–20× smaller) and **cached in
  localStorage keyed by id + updated_at** (LRU, about 1.5 MB), so replays and room races don't
  download it again. The first visit fetches summary + data in one request.
- **No image storage**: cards render a ~200-byte `mini` preview to a canvas in the browser.
- **Short in-memory caches**: lists 45 s, map detail 60 s, records 30 s, creators 60 s; my likes
  load once per browser.
- **Profile saves are debounced** (1.5 s) into a single RPC and flushed with `keepalive` when the
  page is hidden.
- **Counters go through RPCs** (`bump_plays`, `toggle_like`, `submit_record`), and solo plays are
  batched (one call per map every ~15 s).
- **Drafts stay in the browser**: only published maps are uploaded, and unpublishing deletes the
  row.
- **No `postgres_changes` Realtime**: rooms only use presence/broadcast (no database load).
- **Keep-alive**: `.github/workflows/keepalive.yml` pings the REST API every 3 days, because free
  projects pause after 7 idle days. It skips when the repository variables are not set.
