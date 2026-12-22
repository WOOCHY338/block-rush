// REST API: accounts, profile economy, maps platform.
import express, { type Request, type Response, type NextFunction } from 'express';
import { Store } from './store.ts';
import {
  sanitizeNickname, checkIn, claimMission, buy, equip, saveRoom,
  addStat, applyPlayCounters, applySoloClear, buildMe, type Profile,
} from '../shared/profile.ts';
import { validateMapData, sanitizeSettings, Level } from '../shared/map.ts';
import { decodeInputs, verifyRun, TICK_MS } from '../shared/physics.ts';

type AuthedReq = Request & { user?: Profile };

export function mePayload(p: Profile) {
  return buildMe(p, Date.now());
}

/** Very small fixed-window rate limiter keyed by ip+bucket. */
function limiter(bucket: string, max: number, windowMs: number) {
  const hits = new Map<string, { n: number; reset: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const key = (req.ip ?? '?') + bucket;
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset < now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    if (++h.n > max) { res.status(429).json({ ok: false, error: '요청이 너무 많아요. 잠시 후 다시 시도해 주세요.' }); return; }
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    next();
  };
}

export function createApi(store: Store, hooks: { onProfileChanged: (p: Profile) => void }) {
  const r = express.Router();
  r.use(express.json({ limit: '1.5mb' }));

  const auth = (required: boolean) => (req: AuthedReq, res: Response, next: NextFunction) => {
    const h = req.headers.authorization ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    const user = token ? store.userByToken(token) : null;
    if (!user && required) { res.status(401).json({ ok: false, error: '로그인이 필요해요.' }); return; }
    if (user) req.user = user;
    next();
  };

  const ok = (res: Response, body: object = {}) => res.json({ ok: true, ...body });
  const fail = (res: Response, error: string, status = 400) => res.status(status).json({ ok: false, error });

  /** Mutate the caller's profile atomically and respond with the fresh "me" payload. */
  const mutateMe = (req: AuthedReq, res: Response, fn: (p: Profile) => { ok: boolean; error?: string; [k: string]: unknown } | void) => {
    const out = store.mutateProfile(req.user!.id, (p) => fn(p));
    if (!out) return fail(res, '계정을 찾을 수 없어요.', 404);
    const result = out.result as { ok?: boolean; error?: string } | undefined;
    if (result && result.ok === false) return fail(res, result.error ?? '실패했어요.');
    hooks.onProfileChanged(out.profile);
    ok(res, { result: result ?? {}, me: mePayload(out.profile) });
  };

  r.get('/health', (_req, res) => ok(res, { name: 'block-rush', time: Date.now() }));

  // ---------------------------------------------------------------- account
  r.post('/auth/guest', limiter('auth', 20, 3600_000), (req, res) => {
    const nick = sanitizeNickname(req.body?.nickname);
    if (!nick) return fail(res, '닉네임은 2~12자로 입력해 주세요.');
    if (store.nicknameTaken(nick)) return fail(res, '이미 사용 중인 닉네임이에요.');
    const { token, profile } = store.createUser(nick);
    ok(res, { token, me: mePayload(profile) });
  });

  r.get('/me', auth(true), (req: AuthedReq, res) => ok(res, { me: mePayload(req.user!) }));

  r.patch('/me', auth(true), (req: AuthedReq, res) => {
    const nick = sanitizeNickname(req.body?.nickname);
    if (!nick) return fail(res, '닉네임은 2~12자로 입력해 주세요.');
    if (store.nicknameTaken(nick, req.user!.id)) return fail(res, '이미 사용 중인 닉네임이에요.');
    mutateMe(req, res, (p) => { p.nickname = nick; });
  });

  r.post('/me/look', auth(true), (req: AuthedReq, res) => mutateMe(req, res, (p) => { equip(p, req.body?.look ?? {}); }));
  r.post('/me/room', auth(true), (req: AuthedReq, res) => mutateMe(req, res, (p) => { saveRoom(p, req.body?.room ?? {}); }));
  r.post('/me/checkin', auth(true), (req: AuthedReq, res) => mutateMe(req, res, (p) => checkIn(p, Date.now())));
  r.post('/me/missions/:id/claim', auth(true), (req: AuthedReq, res) => mutateMe(req, res, (p) => claimMission(p, String(req.params.id), Date.now())));
  r.post('/me/counters', auth(true), limiter('counters', 120, 60_000), (req: AuthedReq, res) =>
    mutateMe(req, res, (p) => { applyPlayCounters(p, req.body ?? {}, Date.now()); }));
  r.post('/shop/buy', auth(true), (req: AuthedReq, res) => mutateMe(req, res, (p) => buy(p, String(req.body?.itemId ?? ''))));

  r.get('/users/:id', auth(false), (req: AuthedReq, res) => {
    const p = store.publicProfile(String(req.params.id));
    if (!p) return fail(res, '사용자를 찾을 수 없어요.', 404);
    const maps = store.listMaps({ authorId: p.id, sort: 'new', limit: 30, viewerId: req.user?.id }).items;
    ok(res, { user: p, maps });
  });

  r.post('/users/:id/heart', auth(true), limiter('heart', 60, 60_000), (req: AuthedReq, res) => {
    const id = String(req.params.id);
    if (id === req.user!.id) return fail(res, '내 방에는 하트를 줄 수 없어요.');
    if (!store.getProfile(id)) return fail(res, '사용자를 찾을 수 없어요.', 404);
    const h = store.heartRoom(id, req.user!.id);
    if (!h.ok) return fail(res, '오늘은 이미 하트를 보냈어요.');
    ok(res, { hearts: h.hearts });
  });

  r.get('/creators', (_req, res) => ok(res, { creators: store.topCreators(20) }));

  // ---------------------------------------------------------------- maps
  r.get('/maps', auth(false), (req: AuthedReq, res) => {
    const q = req.query;
    const out = store.listMaps({
      sort: String(q.sort ?? 'recommended'),
      difficulty: q.difficulty ? Number(q.difficulty) : undefined,
      search: q.q ? String(q.q).trim() : undefined,
      authorId: q.author ? String(q.author) : undefined,
      limit: q.limit ? Number(q.limit) : 24,
      offset: q.offset ? Number(q.offset) : 0,
      viewerId: req.user?.id,
    });
    ok(res, out);
  });

  r.get('/maps/mine', auth(true), (req: AuthedReq, res) => {
    ok(res, store.listMaps({ authorId: req.user!.id, includePrivate: true, sort: 'updated', limit: 60 }));
  });

  const canView = (m: { status: string; isPublic: boolean; authorId: string }, userId?: string) =>
    m.authorId === userId || (m.status === 'published' && m.isPublic);

  r.get('/maps/:id', auth(false), (req: AuthedReq, res) => {
    const m = store.getMap(String(req.params.id), req.user?.id);
    if (!m || !canView(m, req.user?.id)) return fail(res, '맵을 찾을 수 없어요.', 404);
    ok(res, { map: m, records: store.records(m.id, 10) });
  });

  const readMapBody = (req: Request) => {
    const settings = sanitizeSettings(req.body?.settings);
    const v = validateMapData(req.body?.data, false);
    const thumb = typeof req.body?.thumbnail === 'string' && req.body.thumbnail.startsWith('data:image/png;base64,') && req.body.thumbnail.length < 200_000
      ? req.body.thumbnail as string : null;
    return { settings, v, thumb };
  };

  r.post('/maps', auth(true), limiter('mapcreate', 30, 3600_000), (req: AuthedReq, res) => {
    const { settings, v, thumb } = readMapBody(req);
    if (!v.ok || !v.map) return fail(res, v.errors.join(' '));
    if (store.listMaps({ authorId: req.user!.id, includePrivate: true, limit: 60 }).total >= 50) return fail(res, '맵은 최대 50개까지 만들 수 있어요.');
    const id = store.createMap(req.user!.id, settings, v.map, thumb);
    store.mutateProfile(req.user!.id, (p) => addStat(p, 'map_save', 1, Date.now()));
    ok(res, { map: store.getMap(id, req.user!.id) });
  });

  const ownMap = (req: AuthedReq, res: Response) => {
    const m = store.getMap(String(req.params.id), req.user!.id);
    if (!m) { fail(res, '맵을 찾을 수 없어요.', 404); return null; }
    if (m.authorId !== req.user!.id) { fail(res, '내가 만든 맵만 수정할 수 있어요.', 403); return null; }
    return m;
  };

  r.put('/maps/:id', auth(true), (req: AuthedReq, res) => {
    const m = ownMap(req, res);
    if (!m) return;
    const { settings, v, thumb } = readMapBody(req);
    if (!v.ok || !v.map) return fail(res, v.errors.join(' '));
    if (m.status === 'published') {
      const pv = validateMapData(v.map, true);
      if (!pv.ok) return fail(res, '게시된 맵은 시작 지점과 결승선이 있어야 해요. ' + pv.errors.join(' '));
    }
    store.updateMap(m.id, settings, v.map, thumb);
    store.mutateProfile(req.user!.id, (p) => addStat(p, 'map_save', 1, Date.now()));
    ok(res, { map: store.getMap(m.id, req.user!.id) });
  });

  r.post('/maps/:id/publish', auth(true), (req: AuthedReq, res) => {
    const m = ownMap(req, res);
    if (!m) return;
    const v = validateMapData(m.data, true);
    if (!v.ok) return fail(res, v.errors.join(' '));
    // Geometry-Dash style rule: the creator must prove the map can be finished.
    const inputs = decodeInputs(String(req.body?.verify ?? ''), 60 * 60 * 10);
    if (!inputs) return fail(res, '완주 기록이 올바르지 않아요.');
    const ticks = verifyRun(new Level(m.data), inputs, m.airJumps);
    if (ticks < 0) return fail(res, '게시하려면 테스트 플레이로 맵을 완주해야 해요.');
    store.setMapStatus(m.id, 'published');
    const first = m.status !== 'published';
    if (first) store.mutateProfile(req.user!.id, (p) => { p.stats.mapsPublished = store.countPublishedBy(p.id); p.coins += 30; p.xp += 30; });
    const prof = store.getProfile(req.user!.id)!;
    hooks.onProfileChanged(prof);
    ok(res, { map: store.getMap(m.id, req.user!.id), me: mePayload(prof), firstPublish: first });
  });

  r.post('/maps/:id/unpublish', auth(true), (req: AuthedReq, res) => {
    const m = ownMap(req, res);
    if (!m) return;
    store.setMapStatus(m.id, 'draft');
    ok(res, { map: store.getMap(m.id, req.user!.id) });
  });

  r.post('/maps/:id/visibility', auth(true), (req: AuthedReq, res) => {
    const m = ownMap(req, res);
    if (!m) return;
    store.setMapPublic(m.id, !!req.body?.isPublic);
    ok(res, { map: store.getMap(m.id, req.user!.id) });
  });

  r.delete('/maps/:id', auth(true), (req: AuthedReq, res) => {
    const m = ownMap(req, res);
    if (!m) return;
    store.deleteMap(m.id);
    ok(res);
  });

  r.post('/maps/:id/like', auth(true), limiter('like', 60, 60_000), (req: AuthedReq, res) => {
    const m = store.getMapSummary(String(req.params.id));
    if (!m || !(m.status === 'published' && m.isPublic)) return fail(res, '맵을 찾을 수 없어요.', 404);
    const out = store.toggleLike(req.user!.id, m.id);
    if (out.liked) store.mutateProfile(req.user!.id, (p) => addStat(p, 'like', 1, Date.now()));
    const prof = store.getProfile(req.user!.id)!;
    ok(res, { ...out, me: mePayload(prof) });
  });

  r.post('/maps/:id/play', auth(false), limiter('play', 60, 60_000), (req: AuthedReq, res) => {
    const m = store.getMapSummary(String(req.params.id));
    if (!m) return fail(res, '맵을 찾을 수 없어요.', 404);
    store.addPlays(m.id, 1);
    ok(res);
  });

  /** Solo clear: the server re-simulates the recorded inputs; the time is derived from the replay, not trusted from the client. */
  r.post('/maps/:id/runs', auth(true), limiter('runs', 30, 60_000), (req: AuthedReq, res) => {
    const m = store.getMap(String(req.params.id), req.user!.id);
    if (!m || !canView(m, req.user!.id)) return fail(res, '맵을 찾을 수 없어요.', 404);
    const inputs = decodeInputs(String(req.body?.inputs ?? ''), 60 * 60 * 10);
    if (!inputs) return fail(res, '기록 데이터가 올바르지 않아요.');
    const ticks = verifyRun(new Level(m.data), inputs, m.airJumps);
    if (ticks < 0) return fail(res, '기록을 검증하지 못했어요.');
    const ms = Math.round(ticks * TICK_MS);
    const isDraft = m.status !== 'published';
    let rec = { firstToday: false, personalBest: false };
    if (!isDraft) rec = store.recordClear(m.id, req.user!.id, ms, 'solo');
    const out = store.mutateProfile(req.user!.id, (p) => {
      applyPlayCounters(p, req.body?.counters ?? {}, Date.now());
      return isDraft ? null : applySoloClear(p, rec.firstToday, Date.now());
    })!;
    hooks.onProfileChanged(out.profile);
    ok(res, { ms, personalBest: rec.personalBest, reward: out.result, me: mePayload(out.profile), records: store.records(m.id, 10) });
  });

  r.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[api]', err);
    fail(res, '서버 오류가 발생했어요.', 500);
  });
  return r;
}
