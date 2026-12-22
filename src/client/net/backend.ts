// Data backend used by the UI. Online = REST game server. Offline = the same shared rules running
// against localStorage, so the static GitHub Pages build is fully playable solo (maps, editor, shop, room).
import type { MapData, MapSettings } from '../../shared/map.ts';
import { validateMapData, sanitizeSettings, Level } from '../../shared/map.ts';
import type { MapFull, MapSummary } from '../../shared/protocol.ts';
import type { Look, RoomLayout } from '../../shared/cosmetics.ts';
import { dayKey } from '../../shared/cosmetics.ts';
import {
  type MePayload, type Profile, type PublicProfile, type RaceReward, buildMe, newProfile, normalizeProfile,
  checkIn, claimMission, buy, equip, saveRoom, addStat, applyPlayCounters, applySoloClear, toPublic, sanitizeNickname,
} from '../../shared/profile.ts';
import { OFFICIAL_MAPS } from '../../shared/officialMaps.ts';
import { decodeInputs, verifyRun, TICK_MS } from '../../shared/physics.ts';

export interface MapQuery {
  sort?: 'recommended' | 'popular' | 'new' | 'plays';
  difficulty?: number;
  q?: string;
  author?: string;
  limit?: number;
  offset?: number;
}

export interface RecordRow { userId: string; nickname: string; ms: number; look: Look | null }
export interface RunResult { ms: number; personalBest: boolean; reward: RaceReward | null; me: MePayload; records: RecordRow[] }
export interface Counters { jumps?: number; pads?: number; checkpoints?: number }
export interface Creator { id: string; nickname: string; maps: number; likes: number; plays: number }

export interface Backend {
  readonly mode: 'online' | 'offline';
  readonly base: string;
  hasAccount(): boolean;
  token(): string | null;
  me(): Promise<MePayload>;
  register(nickname: string): Promise<MePayload>;
  rename(nickname: string): Promise<MePayload>;
  setLook(look: Partial<Look>): Promise<MePayload>;
  saveRoom(room: RoomLayout): Promise<MePayload>;
  checkIn(): Promise<{ me: MePayload; reward: number; item?: string; streak: number }>;
  claimMission(id: string): Promise<{ me: MePayload; reward: number }>;
  buy(itemId: string): Promise<MePayload>;
  counters(c: Counters): Promise<MePayload>;
  user(id: string): Promise<{ user: PublicProfile; maps: MapSummary[] }>;
  heart(userId: string): Promise<number>;
  creators(): Promise<Creator[]>;
  listMaps(q: MapQuery): Promise<{ items: MapSummary[]; total: number }>;
  myMaps(): Promise<MapSummary[]>;
  getMap(id: string): Promise<{ map: MapFull; records: RecordRow[] }>;
  createMap(settings: MapSettings, data: MapData, thumbnail: string | null): Promise<MapFull>;
  updateMap(id: string, settings: MapSettings, data: MapData, thumbnail: string | null): Promise<MapFull>;
  publish(id: string, verifyInputs: string): Promise<{ map: MapFull; firstPublish: boolean }>;
  unpublish(id: string): Promise<MapFull>;
  setVisibility(id: string, isPublic: boolean): Promise<MapFull>;
  deleteMap(id: string): Promise<void>;
  like(id: string): Promise<{ liked: boolean; likes: number; me: MePayload }>;
  play(id: string): Promise<void>;
  submitRun(id: string, inputs: string, counters: Counters): Promise<RunResult>;
}

export class ApiError extends Error {}

// ---------------------------------------------------------------------------
// Online

export class HttpBackend implements Backend {
  readonly mode = 'online' as const;
  readonly base: string;
  private tok: string | null;

  constructor(base: string) {
    this.base = base.replace(/\/+$/, '');
    this.tok = localStorage.getItem(this.tokenKey());
  }

  private tokenKey() { return 'br.token@' + (this.base || location.host); }
  hasAccount() { return !!this.tok; }
  token() { return this.tok; }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    let r: Response;
    try {
      r = await fetch(this.base + '/api' + path, {
        method,
        headers: { 'Content-Type': 'application/json', ...(this.tok ? { Authorization: 'Bearer ' + this.tok } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError('서버에 연결할 수 없어요.');
    }
    let j: { ok?: boolean; error?: string } & Record<string, unknown>;
    try {
      j = await r.json();
    } catch {
      throw new ApiError(`서버 응답 오류 (${r.status})`);
    }
    if (!j.ok) {
      if (r.status === 401) {
        this.tok = null;
        localStorage.removeItem(this.tokenKey());
      }
      throw new ApiError(j.error ?? '요청에 실패했어요.');
    }
    return j as T;
  }

  async me() { return (await this.req<{ me: MePayload }>('GET', '/me')).me; }
  async register(nickname: string) {
    const r = await this.req<{ token: string; me: MePayload }>('POST', '/auth/guest', { nickname });
    this.tok = r.token;
    localStorage.setItem(this.tokenKey(), r.token);
    return r.me;
  }
  async rename(nickname: string) { return (await this.req<{ me: MePayload }>('PATCH', '/me', { nickname })).me; }
  async setLook(look: Partial<Look>) { return (await this.req<{ me: MePayload }>('POST', '/me/look', { look })).me; }
  async saveRoom(room: RoomLayout) { return (await this.req<{ me: MePayload }>('POST', '/me/room', { room })).me; }
  async checkIn() {
    const r = await this.req<{ me: MePayload; result: { reward: number; item?: string; streak: number } }>('POST', '/me/checkin');
    return { me: r.me, ...r.result };
  }
  async claimMission(id: string) {
    const r = await this.req<{ me: MePayload; result: { reward: number } }>('POST', `/me/missions/${encodeURIComponent(id)}/claim`);
    return { me: r.me, reward: r.result.reward };
  }
  async buy(itemId: string) { return (await this.req<{ me: MePayload }>('POST', '/shop/buy', { itemId })).me; }
  async counters(c: Counters) { return (await this.req<{ me: MePayload }>('POST', '/me/counters', c)).me; }
  async user(id: string) { return this.req<{ user: PublicProfile; maps: MapSummary[] }>('GET', `/users/${encodeURIComponent(id)}`); }
  async heart(userId: string) { return (await this.req<{ hearts: number }>('POST', `/users/${encodeURIComponent(userId)}/heart`)).hearts; }
  async creators() { return (await this.req<{ creators: Creator[] }>('GET', '/creators')).creators; }
  async listMaps(q: MapQuery) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '' && v !== 0) p.set(k, String(v));
    return this.req<{ items: MapSummary[]; total: number }>('GET', '/maps?' + p.toString());
  }
  async myMaps() { return (await this.req<{ items: MapSummary[] }>('GET', '/maps/mine')).items; }
  async getMap(id: string) { return this.req<{ map: MapFull; records: RecordRow[] }>('GET', `/maps/${encodeURIComponent(id)}`); }
  async createMap(settings: MapSettings, data: MapData, thumbnail: string | null) {
    return (await this.req<{ map: MapFull }>('POST', '/maps', { settings, data, thumbnail })).map;
  }
  async updateMap(id: string, settings: MapSettings, data: MapData, thumbnail: string | null) {
    return (await this.req<{ map: MapFull }>('PUT', `/maps/${encodeURIComponent(id)}`, { settings, data, thumbnail })).map;
  }
  async publish(id: string, verify: string) {
    return this.req<{ map: MapFull; firstPublish: boolean }>('POST', `/maps/${encodeURIComponent(id)}/publish`, { verify });
  }
  async unpublish(id: string) { return (await this.req<{ map: MapFull }>('POST', `/maps/${encodeURIComponent(id)}/unpublish`)).map; }
  async setVisibility(id: string, isPublic: boolean) {
    return (await this.req<{ map: MapFull }>('POST', `/maps/${encodeURIComponent(id)}/visibility`, { isPublic })).map;
  }
  async deleteMap(id: string) { await this.req('DELETE', `/maps/${encodeURIComponent(id)}`); }
  async like(id: string) { return this.req<{ liked: boolean; likes: number; me: MePayload }>('POST', `/maps/${encodeURIComponent(id)}/like`); }
  async play(id: string) { await this.req('POST', `/maps/${encodeURIComponent(id)}/play`).catch(() => undefined); }
  async submitRun(id: string, inputs: string, counters: Counters) {
    return this.req<RunResult>('POST', `/maps/${encodeURIComponent(id)}/runs`, { inputs, counters });
  }
}

// ---------------------------------------------------------------------------
// Offline (localStorage)

interface LocalMap extends MapFull { }
interface LocalRun { mapId: string; ms: number; day: string }
interface LocalDb { profile: Profile | null; maps: LocalMap[]; likes: string[]; runs: LocalRun[]; stats: Record<string, { plays: number }> }

const LKEY = 'br.offline.v1';

function officialAsFull(): LocalMap[] {
  const base = Date.UTC(2026, 11, 1);
  return OFFICIAL_MAPS.map((m, i) => ({
    ...m.settings, id: m.id, authorId: 'u-system', authorName: 'BLOCK RUSH', status: 'published', isPublic: true, official: true,
    plays: 0, likes: 0, clears: 0, avgClearMs: null, bestMs: null, w: m.data.w, h: m.data.h, thumbnail: null,
    createdAt: base + i * 60_000, updatedAt: base + i * 60_000, data: m.data,
  }));
}

export class LocalBackend implements Backend {
  readonly mode = 'offline' as const;
  readonly base = '';
  private db: LocalDb;

  constructor() {
    let db: LocalDb | null = null;
    try { db = JSON.parse(localStorage.getItem(LKEY) ?? 'null'); } catch { db = null; }
    this.db = db ?? { profile: null, maps: [], likes: [], runs: [], stats: {} };
    this.db.stats ??= {};
  }

  private save() {
    try {
      localStorage.setItem(LKEY, JSON.stringify(this.db));
    } catch {
      throw new ApiError('브라우저 저장 공간이 부족해요. 사용하지 않는 맵을 삭제해 주세요.');
    }
  }
  private prof(): Profile {
    if (!this.db.profile) throw new ApiError('먼저 닉네임을 정해 주세요.');
    this.db.profile = normalizeProfile(this.db.profile, Date.now());
    return this.db.profile;
  }
  private meNow() { return buildMe(this.prof(), Date.now()); }
  private mut<T>(fn: (p: Profile) => T): T {
    const p = this.prof();
    const r = fn(p);
    const res = r as { ok?: boolean; error?: string } | undefined;
    if (res && typeof res === 'object' && res.ok === false) throw new ApiError(res.error ?? '실패했어요.');
    this.save();
    return r;
  }
  private allMaps(): LocalMap[] {
    const off = officialAsFull();
    for (const m of off) {
      const st = this.db.stats[m.id];
      if (st) m.plays = st.plays;
      this.decorate(m);
    }
    for (const m of this.db.maps) this.decorate(m);
    return [...off, ...this.db.maps];
  }
  private decorate(m: LocalMap) {
    const runs = this.db.runs.filter((r) => r.mapId === m.id);
    m.clears = runs.length;
    m.bestMs = runs.length ? Math.min(...runs.map((r) => r.ms)) : null;
    m.avgClearMs = runs.length ? Math.round(runs.reduce((a, r) => a + r.ms, 0) / runs.length) : null;
    m.likedByMe = this.db.likes.includes(m.id);
    m.likes = (m.official ? 0 : 0) + (m.likedByMe ? 1 : 0);
    if (this.db.profile && m.authorId === this.db.profile.id) m.authorName = this.db.profile.nickname;
  }
  private summary(m: LocalMap): MapSummary {
    const { data: _d, ...s } = m;
    void _d;
    return s;
  }
  private find(id: string): LocalMap {
    const m = this.allMaps().find((x) => x.id === id);
    if (!m) throw new ApiError('맵을 찾을 수 없어요.');
    return m;
  }
  private records(mapId: string): RecordRow[] {
    const p = this.db.profile;
    const runs = this.db.runs.filter((r) => r.mapId === mapId);
    if (!p || !runs.length) return [];
    return [{ userId: p.id, nickname: p.nickname, ms: Math.min(...runs.map((r) => r.ms)), look: p.look }];
  }

  hasAccount() { return !!this.db.profile; }
  token() { return null; }
  async me() { return this.meNow(); }
  async register(nickname: string) {
    const n = sanitizeNickname(nickname);
    if (!n) throw new ApiError('닉네임은 2~12자로 입력해 주세요.');
    this.db.profile = newProfile('u-local', n, Date.now(), Math.floor(Math.random() * 4));
    this.save();
    return this.meNow();
  }
  async rename(nickname: string) {
    const n = sanitizeNickname(nickname);
    if (!n) throw new ApiError('닉네임은 2~12자로 입력해 주세요.');
    this.mut((p) => { p.nickname = n; });
    return this.meNow();
  }
  async setLook(look: Partial<Look>) { this.mut((p) => equip(p, look)); return this.meNow(); }
  async saveRoom(room: RoomLayout) { this.mut((p) => saveRoom(p, room)); return this.meNow(); }
  async checkIn() {
    const r = this.mut((p) => checkIn(p, Date.now()));
    if (!r.ok) throw new ApiError(r.error);
    return { me: this.meNow(), reward: r.reward, item: r.item, streak: r.streak };
  }
  async claimMission(id: string) {
    const r = this.mut((p) => claimMission(p, id, Date.now()));
    if (!r.ok) throw new ApiError(r.error);
    return { me: this.meNow(), reward: r.reward };
  }
  async buy(itemId: string) { this.mut((p) => buy(p, itemId)); return this.meNow(); }
  async counters(c: Counters) { this.mut((p) => applyPlayCounters(p, c, Date.now())); return this.meNow(); }
  async user(id: string) {
    const p = this.prof();
    if (id !== p.id) throw new ApiError('오프라인 모드에서는 다른 유저를 볼 수 없어요.');
    return { user: toPublic(p), maps: this.allMaps().filter((m) => m.authorId === p.id && m.status === 'published').map((m) => this.summary(m)) };
  }
  async heart(): Promise<number> { throw new ApiError('오프라인 모드에서는 하트를 보낼 수 없어요.'); }
  async creators() { return []; }
  async listMaps(q: MapQuery) {
    let list = this.allMaps().filter((m) => m.status === 'published' && m.isPublic);
    if (q.author) list = list.filter((m) => m.authorId === q.author);
    if (q.difficulty) list = list.filter((m) => m.difficulty === q.difficulty);
    if (q.q) {
      const s = q.q.toLowerCase();
      list = list.filter((m) => (m.name + ' ' + m.description + ' ' + m.authorName).toLowerCase().includes(s));
    }
    const sorters: Record<string, (a: LocalMap, b: LocalMap) => number> = {
      new: (a, b) => b.createdAt - a.createdAt,
      plays: (a, b) => b.plays - a.plays,
      popular: (a, b) => b.likes - a.likes || b.plays - a.plays,
      recommended: (a, b) => Number(b.official) - Number(a.official) || a.difficulty - b.difficulty,
    };
    list.sort(sorters[q.sort ?? 'recommended'] ?? sorters.recommended);
    const off = q.offset ?? 0;
    return { items: list.slice(off, off + (q.limit ?? 24)).map((m) => this.summary(m)), total: list.length };
  }
  async myMaps() {
    const p = this.prof();
    return this.db.maps.filter((m) => m.authorId === p.id).sort((a, b) => b.updatedAt - a.updatedAt).map((m) => { this.decorate(m); return this.summary(m); });
  }
  async getMap(id: string) {
    const m = this.find(id);
    return { map: structuredClone(m), records: this.records(id) };
  }
  async createMap(settings: MapSettings, data: MapData, thumbnail: string | null) {
    const p = this.prof();
    const v = validateMapData(data, false);
    if (!v.ok || !v.map) throw new ApiError(v.errors.join(' '));
    if (this.db.maps.length >= 30) throw new ApiError('오프라인 모드에서는 맵을 30개까지 저장할 수 있어요.');
    const now = Date.now();
    const m: LocalMap = {
      ...sanitizeSettings(settings), id: 'lm-' + now.toString(36) + Math.random().toString(36).slice(2, 6), authorId: p.id, authorName: p.nickname,
      status: 'draft', isPublic: true, official: false, plays: 0, likes: 0, clears: 0, avgClearMs: null, bestMs: null,
      w: v.map.w, h: v.map.h, thumbnail, createdAt: now, updatedAt: now, data: v.map,
    };
    this.db.maps.push(m);
    addStat(p, 'map_save', 1, now);
    this.save();
    return structuredClone(m);
  }
  private own(id: string): LocalMap {
    const m = this.db.maps.find((x) => x.id === id);
    if (!m) throw new ApiError('맵을 찾을 수 없어요.');
    return m;
  }
  async updateMap(id: string, settings: MapSettings, data: MapData, thumbnail: string | null) {
    const m = this.own(id);
    const v = validateMapData(data, m.status === 'published');
    if (!v.ok || !v.map) throw new ApiError(v.errors.join(' '));
    Object.assign(m, sanitizeSettings(settings), { data: v.map, w: v.map.w, h: v.map.h, updatedAt: Date.now() });
    if (thumbnail) m.thumbnail = thumbnail;
    addStat(this.prof(), 'map_save', 1, Date.now());
    this.save();
    return structuredClone(m);
  }
  async publish(id: string, verify: string) {
    const m = this.own(id);
    const v = validateMapData(m.data, true);
    if (!v.ok) throw new ApiError(v.errors.join(' '));
    const inputs = decodeInputs(verify, 36000);
    if (!inputs || verifyRun(new Level(m.data), inputs, m.airJumps) < 0) throw new ApiError('게시하려면 테스트 플레이로 맵을 완주해야 해요.');
    const first = m.status !== 'published';
    m.status = 'published';
    m.updatedAt = Date.now();
    if (first) { m.createdAt = Date.now(); this.prof().coins += 30; this.prof().xp += 30; this.prof().stats.mapsPublished++; }
    this.save();
    return { map: structuredClone(m), firstPublish: first };
  }
  async unpublish(id: string) { const m = this.own(id); m.status = 'draft'; this.save(); return structuredClone(m); }
  async setVisibility(id: string, isPublic: boolean) { const m = this.own(id); m.isPublic = isPublic; this.save(); return structuredClone(m); }
  async deleteMap(id: string) {
    this.db.maps = this.db.maps.filter((m) => m.id !== id);
    this.db.runs = this.db.runs.filter((r) => r.mapId !== id);
    this.save();
  }
  async like(id: string) {
    this.find(id);
    const had = this.db.likes.includes(id);
    this.db.likes = had ? this.db.likes.filter((x) => x !== id) : [...this.db.likes, id];
    if (!had) addStat(this.prof(), 'like', 1, Date.now());
    this.save();
    return { liked: !had, likes: had ? 0 : 1, me: this.meNow() };
  }
  async play(id: string) {
    this.db.stats[id] = { plays: (this.db.stats[id]?.plays ?? 0) + 1 };
    const m = this.db.maps.find((x) => x.id === id);
    if (m) m.plays++;
    this.save();
  }
  async submitRun(id: string, inputs: string, counters: Counters): Promise<RunResult> {
    const m = this.find(id);
    const arr = decodeInputs(inputs, 36000);
    const ticks = arr ? verifyRun(new Level(m.data), arr, m.airJumps) : -1;
    if (ticks < 0) throw new ApiError('기록을 검증하지 못했어요.');
    const ms = Math.round(ticks * TICK_MS);
    const day = dayKey(Date.now());
    const mine = this.db.runs.filter((r) => r.mapId === id);
    const firstToday = !mine.some((r) => r.day === day);
    const personalBest = !mine.length || ms < Math.min(...mine.map((r) => r.ms));
    let reward: RaceReward | null = null;
    const p = this.prof();
    applyPlayCounters(p, counters, Date.now());
    if (m.status === 'published') {
      this.db.runs.push({ mapId: id, ms, day });
      reward = applySoloClear(p, firstToday, Date.now());
    }
    this.save();
    return { ms, personalBest, reward, me: this.meNow(), records: this.records(id) };
  }
}

// ---------------------------------------------------------------------------

export const SERVER_KEY = 'br.server';

export function configuredServer(): string {
  // shareable links: ?server=https://my-server.example.com remembers that game server
  try {
    const q = new URLSearchParams(location.search).get('server');
    if (q !== null && (q === '' || /^https?:\/\//.test(q))) {
      localStorage.setItem(SERVER_KEY, q.replace(/\/+$/, ''));
      history.replaceState(null, '', location.pathname + location.hash);
    }
  } catch { /* ignore */ }
  const s = localStorage.getItem(SERVER_KEY);
  if (s !== null) return s;
  return '';
}

/** Probe a game server. '' = same origin. */
export async function probeServer(base: string, timeoutMs = 2500): Promise<boolean> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(base.replace(/\/+$/, '') + '/api/health', { signal: ctl.signal });
    if (!r.ok) return false;
    const j = await r.json();
    return j?.name === 'block-rush';
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}
