// Data backend used by the UI.
//  - SupabaseBackend: profiles, published maps, likes, plays and records in Supabase (free tier).
//    Drafts stay in the browser; the economy rules (shared/profile.ts) run client-side and the
//    resulting profile is saved with a debounced RPC.
//  - LocalBackend: the same rules against localStorage only (no Supabase configured / unreachable),
//    so the static GitHub Pages build stays fully playable solo.
import type { MapData, MapSettings } from '../../shared/map.ts';
import { validateMapData, sanitizeSettings, Level } from '../../shared/map.ts';
import type { MapFull, MapSummary } from '../../shared/protocol.ts';
import type { Look, RoomLayout } from '../../shared/cosmetics.ts';
import { dayKey, defaultLook, defaultRoom, sanitizeLook, sanitizeRoom, ITEMS, levelFromXp } from '../../shared/cosmetics.ts';
import {
  type MePayload, type Profile, type PublicProfile, type RaceReward, type Stats, buildMe, newProfile, normalizeProfile,
  checkIn, claimMission, buy, equip, saveRoom, addStat, applyPlayCounters, applySoloClear, applyRaceResult, toPublic,
  sanitizeNickname,
} from '../../shared/profile.ts';
import { adminKey } from './admin.ts';
import { myDevice } from '../state/device.ts';
import { OFFICIAL_MAPS } from '../../shared/officialMaps.ts';
import { decodeInputs, verifyRun, TICK_MS } from '../../shared/physics.ts';
import type { ThemeId } from '../../shared/tiles.ts';
import { compressMap, decompressMap, encodeMini, miniDataURL } from './mapcodec.ts';
import { getSupabase, supabaseConfig, authRedirectUrl, takeAuthRedirectError } from './supabase.ts';
import type { SupabaseClient, User } from '@supabase/supabase-js';

export interface MapQuery {
  sort?: 'recommended' | 'popular' | 'new' | 'plays';
  difficulty?: number;
  q?: string;
  author?: string;
  limit?: number;
  offset?: number;
}

export interface MapPage {
  items: MapSummary[];
  /** Lower bound of the result count (no exact COUNT queries on the free tier). */
  total: number;
  /** Another page exists. */
  more: boolean;
}

export interface RecordRow { userId: string; nickname: string; ms: number; look: Look | null; /** Input replay, top REPLAY_RANKS only. */ inputs?: string }
/** Ranks whose replay can be watched and raced as a ghost. */
export const REPLAY_RANKS = 3;
export interface RunResult { ms: number; personalBest: boolean; reward: RaceReward | null; me: MePayload; records: RecordRow[] }
export interface Counters { jumps?: number; pads?: number; checkpoints?: number }
export interface Creator { id: string; nickname: string; maps: number; likes: number; plays: number }
export interface RaceReport { rank: number; finished: boolean; players: number; counters: Counters }
export interface AuthInfo {
  kind: 'guest' | 'google' | 'offline';
  /** Signed in (session exists) - may still lack a profile (nickname not chosen yet). */
  signedIn: boolean;
  email?: string;
  /** Google display name, already sanitised to the nickname rules ('' if unusable). */
  suggestedNickname?: string;
}

/** Result of the `dashboard` RPC in supabase/schema.sql. */
export interface Dashboard {
  now: string;
  /** First day visits were recorded, null before the first one. */
  since: string | null;
  total: number;
  online: number;
  avg_secs: number;
  days: { day: string; visitors: number; fresh: number }[];
  kinds: Record<string, number>;
  /** Today's players per device kind (someone on two kinds is in both); known = players whose device is known. Missing on an older database. */
  devices?: { phone: number; tablet: number; pc: number; known: number };
  users: { id: string; nickname: string; level: number; look: Look; fresh: boolean; first_at: string; last_at: string; secs: number; screen: string; ref: string | null; online: boolean; map_name: string | null; solo: number; race: number; clears: number; played: { ref: string; n: number; map_name: string | null }[]; /** latest device, and all of today's ('phone/android') */ device?: string | null; devices?: string[] }[];
  feed: { id: number; at: string; kind: string; ref: string | null; nickname: string; map_name: string | null }[];
  maps: { ref: string; n: number; map_name: string | null }[];
}

export interface Backend {
  readonly mode: 'online' | 'offline';
  hasAccount(): boolean;
  /** Auth user id (Supabase uuid) or the local profile id; null before sign-up. */
  userId(): string | null;
  me(): Promise<MePayload>;
  register(nickname: string): Promise<MePayload>;
  rename(nickname: string): Promise<MePayload>;
  setLook(look: Partial<Look>): Promise<MePayload>;
  saveRoom(room: RoomLayout): Promise<MePayload>;
  checkIn(): Promise<{ me: MePayload; reward: number; item?: string; streak: number }>;
  claimMission(id: string): Promise<{ me: MePayload; reward: number }>;
  buy(itemId: string): Promise<MePayload>;
  counters(c: Counters): Promise<MePayload>;
  /** A multiplayer race ended: apply my own reward (the host only reports ranks). */
  raceResult(r: RaceReport): Promise<{ me: MePayload; reward: RaceReward }>;
  user(id: string): Promise<{ user: PublicProfile; maps: MapSummary[] }>;
  heart(userId: string): Promise<number>;
  creators(): Promise<Creator[]>;
  listMaps(q: MapQuery): Promise<MapPage>;
  myMaps(): Promise<MapSummary[]>;
  getMap(id: string): Promise<{ map: MapFull; records: RecordRow[] }>;
  createMap(settings: MapSettings, data: MapData, thumbnail: string | null): Promise<MapFull>;
  updateMap(id: string, settings: MapSettings, data: MapData, thumbnail: string | null): Promise<MapFull>;
  publish(id: string, verifyInputs: string): Promise<{ map: MapFull; firstPublish: boolean }>;
  unpublish(id: string): Promise<MapFull>;
  setVisibility(id: string, isPublic: boolean): Promise<MapFull>;
  deleteMap(id: string): Promise<void>;
  like(id: string): Promise<{ liked: boolean; likes: number; me: MePayload }>;
  /** A solo run started (batched). */
  play(id: string): Promise<void>;
  /** Room host: a race with n players started on this map. */
  bumpPlays(mapId: string, n: number): Promise<void>;
  submitRun(id: string, inputs: string, counters: Counters): Promise<RunResult>;
  /** Write pending changes now (profile save, batched plays). */
  flush(): Promise<void>;
  /** Tell the owner's dashboard which screen is open and what was started since the last call ('away' = page hidden or closing). */
  track(screen: string, ref: string | null, events: [string, string | null][]): Promise<void>;
  /** Visitors and activity (the server allows only admins and the official account). */
  dashboard(): Promise<Dashboard>;
  /** The game owner's account (server-verified): every item unlocked. */
  isAdmin(): boolean;
  authInfo(): AuthInfo;
  /** Redirects to Google; the session is picked up by boot() when the browser comes back. */
  signInWithGoogle(): Promise<void>;
  /** Guest → Google: same user id and profile row; redirects to Google. */
  linkGoogle(): Promise<void>;
  signOut(): Promise<void>;
}

export class ApiError extends Error {}

const MAX_INPUT_TICKS = 60 * 60 * 10;
const MAX_DRAFTS = 50;

// ---------------------------------------------------------------------------
// shared helpers

const thumbMemo = new Map<string, string | null>();
/** Mini preview → small PNG data URL for list cards (drafts / local maps), memoised per version. */
function localThumb(m: { id: string; updatedAt: number; theme: ThemeId; data: MapData }): string | null {
  const key = m.id + '|' + m.updatedAt + '|' + m.theme;
  if (thumbMemo.has(key)) return thumbMemo.get(key)!;
  let url: string | null = null;
  try { url = miniDataURL(encodeMini(m.data), m.theme); } catch { url = null; }
  if (thumbMemo.size > 200) thumbMemo.clear();
  thumbMemo.set(key, url);
  return url;
}

function officialFull(i: number, plays = 0): MapFull {
  const m = OFFICIAL_MAPS[i];
  const base = Date.UTC(2026, 11, 1);
  return {
    ...sanitizeSettings(m.settings), id: m.id, authorId: 'u-system', authorName: 'BLOCK RUSH', status: 'published', isPublic: true, official: true,
    plays, likes: 0, clears: 0, avgClearMs: null, bestMs: null, w: m.data.w, h: m.data.h, thumbnail: null,
    createdAt: base + i * 60_000, updatedAt: base + i * 60_000, data: m.data,
  };
}
const officialIndex = (id: string) => OFFICIAL_MAPS.findIndex((m) => m.id === id);

function summaryOf(m: MapFull): MapSummary {
  const { data: _d, ...s } = m;
  void _d;
  return s;
}

function matchesQuery(m: MapSummary, q: MapQuery) {
  if (q.difficulty && m.difficulty !== q.difficulty) return false;
  if (q.q) {
    const s = q.q.toLowerCase();
    if (!(m.name + ' ' + m.description + ' ' + m.authorName).toLowerCase().includes(s)) return false;
  }
  return true;
}

/** Re-simulate a replay; returns the time in ms or -1. */
function replayMs(data: MapData, inputs: string, airJumps: number, dashes: number): number {
  const arr = decodeInputs(inputs, MAX_INPUT_TICKS);
  if (!arr) return -1;
  const ticks = verifyRun(new Level(data), arr, airJumps, dashes);
  return ticks < 0 ? -1 : Math.round(ticks * TICK_MS);
}

function rid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16));
  h[12] = '4'; h[16] = ((parseInt(h[16], 16) & 3) | 8).toString(16);
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

function lsGet<T>(key: string): T | null {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null; } catch { return null; }
}
function lsSet(key: string, v: unknown): boolean {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------
// Offline (localStorage)

interface LocalMap extends MapFull { remoteUpdatedAt?: string }
interface LocalRun { mapId: string; ms: number; day: string; inputs?: string }
interface LocalDb { profile: Profile | null; maps: LocalMap[]; likes: string[]; runs: LocalRun[]; stats: Record<string, { plays: number }> }

const LKEY = 'br.offline.v1';

export class LocalBackend implements Backend {
  readonly mode = 'offline' as const;
  private db: LocalDb;

  constructor() {
    const db = lsGet<LocalDb>(LKEY);
    this.db = db ?? { profile: null, maps: [], likes: [], runs: [], stats: {} };
    this.db.stats ??= {};
    for (const m of this.db.maps) { m.thumbnail = null; m.dashes ??= 0; }
  }

  private save() {
    if (!lsSet(LKEY, this.db)) throw new ApiError('브라우저 저장 공간이 부족해요. 사용하지 않는 맵을 삭제해 주세요.');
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
    const off: LocalMap[] = OFFICIAL_MAPS.map((m, i) => officialFull(i, this.db.stats[m.id]?.plays ?? 0));
    for (const m of off) this.decorate(m);
    for (const m of this.db.maps) this.decorate(m);
    return [...off, ...this.db.maps];
  }
  private decorate(m: LocalMap) {
    const runs = this.db.runs.filter((r) => r.mapId === m.id);
    m.clears = runs.length;
    m.bestMs = runs.length ? Math.min(...runs.map((r) => r.ms)) : null;
    m.avgClearMs = runs.length ? Math.round(runs.reduce((a, r) => a + r.ms, 0) / runs.length) : null;
    m.likedByMe = this.db.likes.includes(m.id);
    m.likes = m.likedByMe ? 1 : 0;
    if (this.db.profile && m.authorId === this.db.profile.id) m.authorName = this.db.profile.nickname;
  }
  private summary(m: LocalMap): MapSummary {
    const s = summaryOf(m);
    if (!m.official) s.thumbnail = localThumb(m);
    delete (s as Partial<LocalMap>).remoteUpdatedAt;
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
    const best = runs.reduce((a, r) => (r.ms < a.ms ? r : a));
    return [{ userId: p.id, nickname: p.nickname, ms: best.ms, look: p.look, inputs: best.inputs }];
  }

  hasAccount() { return !!this.db.profile; }
  userId() { return this.db.profile?.id ?? null; }
  async flush() { /* writes are synchronous */ }
  authInfo(): AuthInfo { return { kind: 'offline', signedIn: !!this.db.profile }; }
  async signInWithGoogle(): Promise<void> { throw new ApiError('온라인 서버(Supabase)가 설정되지 않아 구글 로그인을 쓸 수 없어요.'); }
  async linkGoogle(): Promise<void> { throw new ApiError('온라인 서버(Supabase)가 설정되지 않아 구글 계정을 연결할 수 없어요.'); }
  isAdmin() { return false; }
  async signOut(): Promise<void> { throw new ApiError('오프라인 모드에는 로그아웃이 없어요.'); }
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
  async raceResult(r: RaceReport) {
    const reward = this.mut((p) => {
      applyPlayCounters(p, r.counters, Date.now());
      return applyRaceResult(p, r.rank, r.finished, r.players, Date.now());
    });
    return { me: this.meNow(), reward };
  }
  async user(id: string) {
    const p = this.prof();
    if (id !== p.id) throw new ApiError('오프라인 모드에서는 다른 유저를 볼 수 없어요.');
    return { user: toPublic(p), maps: this.allMaps().filter((m) => m.authorId === p.id && m.status === 'published').map((m) => this.summary(m)) };
  }
  async heart(): Promise<number> { throw new ApiError('오프라인 모드에서는 하트를 보낼 수 없어요.'); }
  async creators() { return []; }
  async listMaps(q: MapQuery): Promise<MapPage> {
    let list = this.allMaps().filter((m) => m.status === 'published' && m.isPublic && matchesQuery(m, q));
    if (q.author) list = list.filter((m) => m.authorId === q.author);
    const sorters: Record<string, (a: LocalMap, b: LocalMap) => number> = {
      new: (a, b) => b.createdAt - a.createdAt,
      plays: (a, b) => b.plays - a.plays,
      popular: (a, b) => b.likes - a.likes || b.plays - a.plays,
      recommended: (a, b) => Number(b.official) - Number(a.official) || a.difficulty - b.difficulty,
    };
    list.sort(sorters[q.sort ?? 'recommended'] ?? sorters.recommended);
    const off = q.offset ?? 0;
    const lim = q.limit ?? 24;
    return { items: list.slice(off, off + lim).map((m) => this.summary(m)), total: list.length, more: off + lim < list.length };
  }
  async myMaps() {
    const p = this.prof();
    return this.db.maps.filter((m) => m.authorId === p.id).sort((a, b) => b.updatedAt - a.updatedAt).map((m) => { this.decorate(m); return this.summary(m); });
  }
  async getMap(id: string) {
    const m = this.find(id);
    const out = structuredClone(m);
    delete out.remoteUpdatedAt;
    return { map: out, records: this.records(id) };
  }
  async createMap(settings: MapSettings, data: MapData) {
    const p = this.prof();
    const v = validateMapData(data, false);
    if (!v.ok || !v.map) throw new ApiError(v.errors.join(' '));
    if (this.db.maps.length >= 30) throw new ApiError('오프라인 모드에서는 맵을 30개까지 저장할 수 있어요.');
    const now = Date.now();
    const m: LocalMap = {
      ...sanitizeSettings(settings), id: 'lm-' + now.toString(36) + Math.random().toString(36).slice(2, 6), authorId: p.id, authorName: p.nickname,
      status: 'draft', isPublic: true, official: false, plays: 0, likes: 0, clears: 0, avgClearMs: null, bestMs: null,
      w: v.map.w, h: v.map.h, thumbnail: null, createdAt: now, updatedAt: now, data: v.map,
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
  async updateMap(id: string, settings: MapSettings, data: MapData) {
    const m = this.own(id);
    const v = validateMapData(data, m.status === 'published');
    if (!v.ok || !v.map) throw new ApiError(v.errors.join(' '));
    Object.assign(m, sanitizeSettings(settings), { data: v.map, w: v.map.w, h: v.map.h, updatedAt: Date.now() });
    addStat(this.prof(), 'map_save', 1, Date.now());
    this.save();
    return structuredClone(m);
  }
  async publish(id: string, verify: string) {
    const m = this.own(id);
    const v = validateMapData(m.data, true);
    if (!v.ok) throw new ApiError(v.errors.join(' '));
    if (replayMs(m.data, verify, m.airJumps, m.dashes ?? 0) < 0) throw new ApiError('게시하려면 테스트 플레이로 맵을 완주해야 해요.');
    const first = m.status !== 'published';
    m.status = 'published';
    m.updatedAt = Date.now();
    if (first) { const p = this.prof(); m.createdAt = Date.now(); p.coins += 30; p.xp += 30; p.stats.mapsPublished++; }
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
  async track() { /* offline play is not recorded */ }
  async dashboard(): Promise<Dashboard> { throw new ApiError('온라인에서만 볼 수 있어요.'); }
  async play(id: string) { await this.bumpPlays(id, 1); }
  async bumpPlays(id: string, n: number) {
    const k = Math.max(1, Math.min(8, Math.floor(n) || 1));
    this.db.stats[id] = { plays: (this.db.stats[id]?.plays ?? 0) + k };
    const m = this.db.maps.find((x) => x.id === id);
    if (m) m.plays += k;
    this.save();
  }
  async submitRun(id: string, inputs: string, counters: Counters): Promise<RunResult> {
    const m = this.find(id);
    const ms = replayMs(m.data, inputs, m.airJumps, m.dashes ?? 0);
    if (ms < 0) throw new ApiError('기록을 검증하지 못했어요.');
    const day = dayKey(Date.now());
    const mine = this.db.runs.filter((r) => r.mapId === id);
    const firstToday = !mine.some((r) => r.day === day);
    const personalBest = !mine.length || ms < Math.min(...mine.map((r) => r.ms));
    let reward: RaceReward | null = null;
    const p = this.prof();
    applyPlayCounters(p, counters, Date.now());
    if (m.status === 'published') {
      const run: LocalRun = { mapId: id, ms, day };
      if (personalBest) { // only the best run keeps its replay
        for (const r of mine) delete r.inputs;
        run.inputs = inputs;
      }
      this.db.runs.push(run);
      reward = applySoloClear(p, firstToday, Date.now());
    }
    this.save();
    return { ms, personalBest, reward, me: this.meNow(), records: this.records(id) };
  }
}

// ---------------------------------------------------------------------------
// Map data cache (localStorage, keyed by id + updated_at) so replays never re-download.

const MC_INDEX = 'br.mc.index';
const MC_MAX_CHARS = 1_500_000;
const MC_MAX_ITEMS = 80;

class MapDataCache {
  private index: Record<string, { u: string; n: number; t: number }> = lsGet(MC_INDEX) ?? {};

  get(id: string, updatedAt: string): string | null {
    const e = this.index[id];
    if (!e || e.u !== updatedAt) return null;
    const d = localStorage.getItem('br.mc.' + id);
    if (!d) { delete this.index[id]; return null; }
    e.t = Date.now();
    lsSet(MC_INDEX, this.index);
    return d;
  }
  has(id: string) { return !!this.index[id]; }
  put(id: string, updatedAt: string, data: string) {
    this.index[id] = { u: updatedAt, n: data.length, t: Date.now() };
    const evict = () => {
      const ids = Object.keys(this.index).sort((a, b) => this.index[a].t - this.index[b].t);
      let total = ids.reduce((a, k) => a + this.index[k].n, 0);
      while (ids.length > 1 && (total > MC_MAX_CHARS || ids.length > MC_MAX_ITEMS)) {
        const k = ids.shift()!;
        if (k === id) continue;
        total -= this.index[k].n;
        delete this.index[k];
        try { localStorage.removeItem('br.mc.' + k); } catch { /* ignore */ }
      }
    };
    evict();
    try {
      localStorage.setItem('br.mc.' + id, data);
    } catch {
      // storage full: drop everything else and retry once
      for (const k of Object.keys(this.index)) if (k !== id) { delete this.index[k]; try { localStorage.removeItem('br.mc.' + k); } catch { /* */ } }
      try { localStorage.setItem('br.mc.' + id, data); } catch { delete this.index[id]; }
    }
    lsSet(MC_INDEX, this.index);
  }
  remove(id: string) {
    delete this.index[id];
    try { localStorage.removeItem('br.mc.' + id); } catch { /* ignore */ }
    lsSet(MC_INDEX, this.index);
  }
}

// ---------------------------------------------------------------------------
// Supabase

const SUMMARY_COLS = 'id,author_id,author_name,name,description,difficulty,theme,bgm,air_jumps,dashes,w,h,mini,plays,likes,clears,clear_ms_total,best_ms,is_public,published_at,updated_at';

interface MapRow {
  id: string; author_id: string; author_name: string; name: string; description: string; difficulty: number;
  theme: string; bgm: string; air_jumps: number; dashes: number; w: number; h: number; mini: string;
  plays: number; likes: number; clears: number; clear_ms_total: number | string; best_ms: number | null;
  is_public: boolean; published_at: string; updated_at: string; data?: string;
}
interface PgErr { message: string; code?: string; details?: string | null; hint?: string | null }

const LIST_TTL = 45_000;
const RECORDS_TTL = 30_000;
const SAVE_DEBOUNCE = 1500;
const PLAYS_FLUSH = 15_000;

function koreanError(e: PgErr | Error | null | undefined, fallback = '요청에 실패했어요.'): ApiError {
  const msg = (e && 'message' in e ? e.message : '') ?? '';
  const code = (e as PgErr | undefined)?.code ?? '';
  if (/identity_already_exists|already linked|already been linked|already registered|identity is already/i.test(msg + ' ' + code)) return new ApiError('이미 다른 BLOCK RUSH 계정에 연결된 구글 계정이에요.');
  if (/manual_linking_disabled|manual linking/i.test(msg + ' ' + code)) return new ApiError('Supabase 프로젝트에서 계정 연결(Manual Linking)이 꺼져 있어요. 관리자에게 알려 주세요.');
  if (/provider is not enabled|Unsupported provider|validation_failed/i.test(msg)) return new ApiError('Supabase 프로젝트에서 구글 로그인이 아직 설정되지 않았어요.');
  if (/\bbanned\b/.test(msg)) return new ApiError('이용이 제한된 계정이에요.');
  if (/economy_rejected/.test(msg)) return new ApiError('저장할 수 없는 변경이라 서버에 저장된 상태로 되돌렸어요.');
  if (/copied_record|bad_record/.test(msg)) return new ApiError('기록을 검증하지 못했어요.');
  if (/already_sent/.test(msg)) return new ApiError('오늘은 이미 하트를 보냈어요.');
  if (/self_heart/.test(msg)) return new ApiError('내 방에는 하트를 줄 수 없어요.');
  if (/map_limit/.test(msg)) return new ApiError('맵은 1인당 30개까지 출시할 수 있어요. 오래된 맵을 출시 취소해 주세요.');
  if (/maps_size_chk/.test(msg)) return new ApiError('맵 데이터가 너무 커요. 맵 크기나 장식을 줄여 주세요.');
  if (/maps_fields_chk/.test(msg)) return new ApiError('맵 정보(이름, 크기 등)가 올바르지 않아요.');
  if (/profiles_nickname_key/.test(msg) || (code === '23505' && /nickname/.test(msg + ((e as PgErr).details ?? '')))) return new ApiError('이미 사용 중인 닉네임이에요.');
  if (/profiles_nickname_chk/.test(msg)) return new ApiError('닉네임은 2~12자로 입력해 주세요.');
  if (/profiles_numbers_chk/.test(msg)) return new ApiError('코인이 부족해요.');
  if (/profiles_size_chk/.test(msg)) return new ApiError('저장할 데이터가 너무 커요.');
  if (/not_found/.test(msg) || code === 'PGRST116') return new ApiError('찾을 수 없어요.');
  if (/not_authenticated|JWT|jwt/.test(msg)) return new ApiError('로그인이 만료됐어요. 페이지를 새로고침해 주세요.');
  if (/Anonymous sign-ins are disabled|anonymous_provider_disabled/i.test(msg)) return new ApiError('Supabase 프로젝트에서 익명 로그인(Anonymous sign-ins)이 꺼져 있어요. 관리자에게 알려 주세요.');
  if (/rate limit|Too Many/i.test(msg)) return new ApiError('요청이 너무 많아요. 잠시 후 다시 시도해 주세요.');
  if (/Failed to fetch|NetworkError|fetch failed|Load failed/i.test(msg)) return new ApiError('서버에 연결할 수 없어요.');
  return new ApiError(fallback);
}

function ok<T>(r: { data: T | null; error: PgErr | null }, fallback?: string): T {
  if (r.error) throw koreanError(r.error, fallback);
  return r.data as T;
}

const ALL_ITEMS = new Set(ITEMS.map((i) => i.id));
const ALL_COUNTS = new Map(ITEMS.map((i) => [i.id, 99] as [string, number]));

interface SbLocal { maps: LocalMap[]; offPlays: Record<string, number> }

export class SupabaseBackend implements Backend {
  readonly mode = 'online' as const;
  private uid: string | null = null;
  private authUser: User | null = null;
  /** OAuth error from the last redirect (shown once by boot). */
  redirectError: string | null = null;
  private profile: Profile | null = null;
  private admin = false;
  private fetchedAt = 0;
  private dirty = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saving: Promise<void> | null = null;
  private accessToken: string | null = null;
  private local: SbLocal = { maps: [], offPlays: {} };
  private likes: Set<string> | null = null;
  private listCache = new Map<string, { at: number; page: MapPage }>();
  private creatorsCache: { at: number; list: Creator[] } | null = null;
  private fullCache = new Map<string, { at: number; map: MapFull }>();
  private recCache = new Map<string, { at: number; rows: RecordRow[] }>();
  private verified = new Map<string, boolean>();
  /** messages for the player that don't belong to a call they made (set by boot.ts) */
  onNotice: ((text: string) => void) | null = null;
  private pendingPlays = new Map<string, number>();
  private playsTimer: ReturnType<typeof setTimeout> | null = null;
  private cache = new MapDataCache();
  /** the database takes a device in track() (seen to work) */
  private deviceOk = false;
  /** an older database refused it: ask again after this time */
  private deviceRetryAt = 0;

  private sb: SupabaseClient;
  private cfg: { url: string; anonKey: string };
  private constructor(sb: SupabaseClient, cfg: { url: string; anonKey: string }) {
    this.sb = sb;
    this.cfg = cfg;
  }

  /** Restore the session + profile. Throws when the project is unreachable (caller falls back offline). */
  static async open(sb: SupabaseClient): Promise<SupabaseBackend> {
    const b = new SupabaseBackend(sb, supabaseConfig()!);
    const urlErr = takeAuthRedirectError();
    if (urlErr) b.redirectError = koreanError(new Error(urlErr), '구글 로그인에 실패했어요.').message;
    const { data } = await sb.auth.getSession();
    sb.auth.onAuthStateChange((_ev, session) => {
      b.accessToken = session?.access_token ?? null;
      if (session?.user && session.user.id === b.uid) b.authUser = session.user;
    });
    if (data.session) {
      b.accessToken = data.session.access_token;
      b.authUser = data.session.user;
      b.setUser(data.session.user.id);
      await b.loadProfile();
      await b.claimAdmin();
    } else {
      // reachability probe for first-time visitors (tiny response)
      ok(await sb.from('maps').select('id').limit(1), '서버에 연결할 수 없어요.');
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', () => b.beaconFlush());
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') b.beaconFlush(); });
    }
    return b;
  }

  get client() { return this.sb; }

  private setUser(uid: string) {
    this.uid = uid;
    this.local = lsGet<SbLocal>('br.sb.local.' + uid) ?? { maps: [], offPlays: {} };
    this.local.offPlays ??= {};
    const likes = lsGet<string[]>('br.sb.likes.' + uid);
    this.likes = likes ? new Set(likes) : null;
  }
  private saveLocal() {
    if (!this.uid) return;
    if (!lsSet('br.sb.local.' + this.uid, this.local)) throw new ApiError('브라우저 저장 공간이 부족해요. 사용하지 않는 임시저장 맵을 삭제해 주세요.');
  }
  private saveLikes() {
    if (this.uid && this.likes) lsSet('br.sb.likes.' + this.uid, [...this.likes]);
  }

  private async loadProfile() {
    const r = ok(await this.sb.rpc('my_profile')) as { profile: Partial<Profile>; nickname: string; hearts: number; created_at: string; admin?: boolean } | null;
    this.fetchedAt = Date.now();
    this.admin = !!r?.admin;
    if (!r) { this.profile = null; return; }
    if (this.dirty && this.profile) { this.profile.roomHearts = r.hearts; return; }
    const raw = { ...r.profile, id: this.uid!, nickname: r.nickname, roomHearts: r.hearts } as Profile;
    raw.createdAt ??= Date.parse(r.created_at) || Date.now();
    this.profile = normalizeProfile(raw, Date.now());
  }

  /** This browser holds the owner's key: make whatever account is signed in here an admin account. */
  private async claimAdmin() {
    const key = adminKey();
    if (!key || this.admin || !this.profile) return;
    const r = await this.sb.rpc('claim_admin', { p_key: key });
    if (r.error) { console.warn('[admin]', r.error.message); return; }
    await this.loadProfile();
  }
  isAdmin() { return this.admin; }

  // ------------------------------------------------------------- profile saving

  private prof(): Profile {
    if (!this.profile) throw new ApiError('먼저 닉네임을 정해 주세요.');
    this.profile = normalizeProfile(this.profile, Date.now());
    return this.profile;
  }
  private meNow() { return buildMe(this.prof(), Date.now()); }
  private touch() {
    this.dirty = true;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { void this.saveProfile().catch((e) => console.warn('[profile save]', e)); }, SAVE_DEBOUNCE);
  }
  private mut<T>(fn: (p: Profile) => T): T {
    const p = this.prof();
    const before = JSON.stringify(p);
    const r = fn(p);
    const res = r as { ok?: boolean; error?: string } | undefined;
    if (res && typeof res === 'object' && res.ok === false) {
      this.profile = JSON.parse(before) as Profile;
      throw new ApiError(res.error ?? '실패했어요.');
    }
    this.touch();
    return r;
  }
  private body(p: Profile) {
    return { p: { ...p }, lvl: levelFromXp(p.xp).level };
  }
  private async saveProfile(): Promise<void> {
    if (this.saving) await this.saving.catch(() => undefined);
    if (!this.dirty || !this.profile) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    this.dirty = false;
    const run = (async () => {
      const sent = this.body(this.profile!);
      const r = await this.sb.rpc('save_profile', sent);
      if (r.error) {
        const err = koreanError(r.error, '진행 상황을 저장하지 못했어요.');
        if (/economy_rejected/.test(r.error.message ?? '')) {
          // the server refused this state (see supabase/ANTICHEAT.md): go back to what it has stored
          await this.loadProfile().catch(() => undefined);
          this.dirty = false;
          throw err;
        }
        // keep trying in the background unless the row itself is invalid
        if (!/23505|23514/.test(r.error.code ?? '') && !/banned/.test(r.error.message ?? '')) { this.dirty = true; this.saveTimer = setTimeout(() => void this.saveProfile().catch(() => undefined), 8000); }
        throw err;
      }
      // the server caps daily earnings: adopt its numbers, keeping what was earned while saving
      const got = r.data as { coins: number; xp: number; clamped: boolean } | null;
      if (got && typeof got === 'object' && got.clamped && this.profile) {
        this.profile.coins = Math.max(0, this.profile.coins + got.coins - sent.p.coins);
        this.profile.xp = Math.max(0, this.profile.xp + got.xp - sent.p.xp);
        this.onNotice?.('오늘 받을 수 있는 코인·경험치 한도에 도달했어요. 내일 다시 받을 수 있어요.');
      }
    })();
    this.saving = run;
    try { await run; } finally { if (this.saving === run) this.saving = null; }
  }
  /** RPC that survives the page closing (supabase-js can't do keepalive). */
  private beacon(fn: string, body: unknown) {
    if (!this.accessToken) return;
    const headers = { apikey: this.cfg.anonKey, Authorization: 'Bearer ' + this.accessToken, 'Content-Type': 'application/json' };
    try { void fetch(`${this.cfg.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(body), keepalive: true }).catch(() => undefined); } catch { /* ignore */ }
  }
  /** Page is going away: send pending writes. */
  private beaconFlush() {
    if (!this.accessToken) return;
    if (this.dirty && this.profile) {
      this.dirty = false;
      if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
      this.beacon('save_profile', this.body(this.profile));
    }
    for (const [id, n] of this.pendingPlays) this.beacon('bump_plays', { p_map: id, p_n: n });
    this.pendingPlays.clear();
  }
  async flush() {
    await Promise.all([this.saveProfile().catch(() => undefined), this.flushPlays()]);
  }

  // ------------------------------------------------------------- account

  hasAccount() { return !!this.profile; }
  userId() { return this.uid; }

  authInfo(): AuthInfo {
    const u = this.authUser;
    if (!u) return { kind: 'guest', signedIn: false };
    const google = (u.identities ?? []).some((i) => i.provider === 'google') || u.app_metadata?.provider === 'google';
    if (!google) return { kind: 'guest', signedIn: true };
    const md = (u.user_metadata ?? {}) as Record<string, unknown>;
    const name = String(md.full_name ?? md.name ?? (u.email ?? '').split('@')[0] ?? '');
    return { kind: 'google', signedIn: true, email: u.email ?? undefined, suggestedNickname: sanitizeNickname(name.slice(0, 12)) ?? sanitizeNickname(name.replace(/\s+/g, '').slice(0, 12)) ?? '' };
  }

  async signInWithGoogle() {
    const r = await this.sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: authRedirectUrl() } });
    if (r.error) throw koreanError(r.error, '구글 로그인을 시작하지 못했어요.');
  }

  async linkGoogle() {
    if (!this.authUser) throw new ApiError('먼저 게스트로 시작해 주세요.');
    if (this.authInfo().kind === 'google') throw new ApiError('이미 구글 계정이 연결되어 있어요.');
    await this.flush(); // progress must be on the server before leaving the page
    const r = await this.sb.auth.linkIdentity({ provider: 'google', options: { redirectTo: authRedirectUrl() } });
    if (r.error) throw koreanError(r.error, '구글 계정을 연결하지 못했어요.');
  }

  async signOut() {
    await this.flush();
    const r = await this.sb.auth.signOut();
    if (r.error) throw koreanError(r.error, '로그아웃하지 못했어요.');
    this.uid = null; this.authUser = null; this.profile = null; this.admin = false; this.likes = null;
    this.local = { maps: [], offPlays: {} };
  }

  async me() {
    if (this.profile && Date.now() - this.fetchedAt > 120_000 && !this.dirty) {
      try { await this.loadProfile(); } catch { /* keep the cached copy */ }
    }
    return this.meNow();
  }

  async register(nickname: string) {
    const n = sanitizeNickname(nickname);
    if (!n) throw new ApiError('닉네임은 2~12자로 입력해 주세요.');
    const guest = async () => {
      const r = await this.sb.auth.signInAnonymously();
      if (r.error || !r.data.user) throw koreanError(r.error ?? null, '계정을 만들지 못했어요.');
      this.accessToken = r.data.session?.access_token ?? null;
      this.authUser = r.data.user;
      this.setUser(r.data.user.id);
    };
    if (!this.uid) await guest();
    let p = newProfile(this.uid!, n, Date.now(), Math.floor(Math.random() * 4));
    let r = await this.sb.rpc('save_profile', this.body(p));
    if (r.error?.code === '23503') {
      // This browser still holds a session of an account that was deleted on the server: drop it and start over.
      const google = this.authInfo().kind === 'google';
      await this.sb.auth.signOut({ scope: 'local' });
      this.uid = null; this.authUser = null;
      if (google) throw new ApiError('로그인 정보가 만료됐어요. 새로고침한 뒤 다시 로그인해 주세요.');
      await guest();
      p = newProfile(this.uid!, n, Date.now(), Math.floor(Math.random() * 4));
      r = await this.sb.rpc('save_profile', this.body(p));
    }
    if (r.error) throw koreanError(r.error, '계정을 만들지 못했어요.');
    this.profile = p;
    this.fetchedAt = Date.now();
    this.admin = false;
    await this.claimAdmin();
    return this.meNow();
  }

  async rename(nickname: string) {
    const n = sanitizeNickname(nickname);
    if (!n) throw new ApiError('닉네임은 2~12자로 입력해 주세요.');
    const p = this.prof();
    const old = p.nickname;
    p.nickname = n;
    this.dirty = true;
    try {
      await this.saveProfile();
    } catch (e) {
      p.nickname = old;
      this.dirty = true;
      throw e;
    }
    for (const m of this.local.maps) m.authorName = n;
    this.listCache.clear();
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
  async raceResult(r: RaceReport) {
    const reward = this.mut((p) => {
      applyPlayCounters(p, r.counters, Date.now());
      return applyRaceResult(p, Math.max(1, Math.floor(r.rank)), !!r.finished, Math.max(1, Math.min(8, Math.floor(r.players))), Date.now());
    });
    return { me: this.meNow(), reward };
  }

  // ------------------------------------------------------------- users

  async user(id: string) {
    if (id === this.uid && this.profile) {
      const h = await this.sb.from('profiles').select('hearts').eq('id', id).maybeSingle();
      if (!h.error && h.data) this.profile.roomHearts = (h.data as { hearts: number }).hearts;
      const maps = await this.authorMaps(id);
      return { user: toPublic(this.prof()), maps };
    }
    const r = ok(await this.sb.from('profiles').select('id,nickname,level,xp,hearts,look,room,stats,created_at').eq('id', id).maybeSingle()) as
      { id: string; nickname: string; level: number; hearts: number; look: Look; room: RoomLayout; stats: Stats; created_at: string } | null;
    if (!r) throw new ApiError('사용자를 찾을 수 없어요.');
    const base = newProfile(r.id, r.nickname, Date.now());
    const user: PublicProfile = {
      id: r.id, nickname: r.nickname, level: r.level,
      look: sanitizeLook({ ...defaultLook(), ...(r.look ?? {}) }, ALL_ITEMS),
      room: sanitizeRoom({ ...defaultRoom(), ...(r.room ?? {}) }, ALL_ITEMS, ALL_COUNTS),
      stats: { ...base.stats, ...(r.stats ?? {}) }, roomHearts: r.hearts, createdAt: Date.parse(r.created_at) || Date.now(),
    };
    return { user, maps: await this.authorMaps(id) };
  }
  private async authorMaps(id: string) {
    return (await this.listMaps({ author: id, sort: 'new', limit: 30 })).items;
  }

  async heart(userId: string) {
    const h = ok(await this.sb.rpc('send_heart', { p_target: userId })) as number;
    return h;
  }

  async creators() {
    if (this.creatorsCache && Date.now() - this.creatorsCache.at < 60_000) return this.creatorsCache.list;
    const rows = ok(await this.sb.rpc('top_creators', { p_limit: 20 })) as { id: string; nickname: string; maps: number; likes: number; plays: number }[];
    const list = (rows ?? []).map((r) => ({ id: r.id, nickname: r.nickname, maps: Number(r.maps), likes: Number(r.likes), plays: Number(r.plays) }));
    this.creatorsCache = { at: Date.now(), list };
    return list;
  }

  // ------------------------------------------------------------- maps: reading

  private async ensureLikes(): Promise<Set<string>> {
    if (this.likes) return this.likes;
    if (!this.uid) return new Set();
    const r = await this.sb.from('map_likes').select('map_id').eq('user_id', this.uid).limit(2000);
    this.likes = new Set(r.error ? [] : (r.data as { map_id: string }[]).map((x) => x.map_id));
    this.saveLikes();
    return this.likes;
  }

  private rowToSummary(r: MapRow): MapSummary {
    const clears = Number(r.clears);
    const local = this.local.maps.find((m) => m.id === r.id);
    return {
      id: r.id, authorId: r.author_id, authorName: r.author_name || '알 수 없음',
      ...sanitizeSettings({ name: r.name, description: r.description, difficulty: r.difficulty, theme: r.theme as ThemeId, bgm: r.bgm as MapSettings['bgm'], airJumps: r.air_jumps, dashes: r.dashes }),
      status: 'published', isPublic: r.is_public, official: false,
      plays: Number(r.plays) + (this.pendingPlays.get(r.id) ?? 0), likes: Number(r.likes), clears,
      avgClearMs: clears > 0 ? Math.round(Number(r.clear_ms_total) / clears) : null,
      bestMs: r.best_ms == null ? null : Number(r.best_ms),
      w: r.w, h: r.h,
      thumbnail: miniDataURL(r.mini, r.theme) ?? (local ? localThumb(local) : null),
      createdAt: Date.parse(r.published_at), updatedAt: Date.parse(r.updated_at),
      likedByMe: this.likes?.has(r.id) ?? false,
    };
  }

  private officialSummaries(q: MapQuery): MapSummary[] {
    return OFFICIAL_MAPS.map((_, i) => summaryOf(officialFull(i, this.local.offPlays[OFFICIAL_MAPS[i].id] ?? 0))).filter((m) => matchesQuery(m, q));
  }

  async listMaps(q: MapQuery): Promise<MapPage> {
    const limit = Math.max(1, Math.min(60, q.limit ?? 24));
    const offset = Math.max(0, Math.min(5000, q.offset ?? 0));
    const search = (q.q ?? '').replace(/[,()*%_\\:"'.]/g, ' ').trim().slice(0, 40);
    const key = JSON.stringify([q.sort ?? 'recommended', q.difficulty ?? 0, search, q.author ?? '', limit, offset]);
    const hit = this.listCache.get(key);
    if (hit && Date.now() - hit.at < LIST_TTL) return hit.page;
    await this.ensureLikes();
    let b = this.sb.from('maps').select(SUMMARY_COLS).eq('is_public', true);
    if (q.author) b = b.eq('author_id', q.author);
    if (q.difficulty && q.difficulty >= 1 && q.difficulty <= 5) b = b.eq('difficulty', q.difficulty);
    if (search) b = b.or(`name.ilike.*${search}*,author_name.ilike.*${search}*`);
    switch (q.author ? 'new' : q.sort) {
      case 'new': b = b.order('published_at', { ascending: false }); break;
      case 'plays': b = b.order('plays', { ascending: false }).order('likes', { ascending: false }); break;
      case 'popular': b = b.order('likes', { ascending: false }).order('plays', { ascending: false }); break;
      default: b = b.order('hot', { ascending: false });
    }
    // limit + 1 rows tells us whether another page exists without an exact COUNT(*)
    const rows = ok(await b.range(offset, offset + limit)) as unknown as MapRow[];
    const more = rows.length > limit;
    let items = rows.slice(0, limit).map((r) => this.rowToSummary(r));
    if (offset === 0 && !q.author && ((q.sort ?? 'recommended') === 'recommended' || search)) {
      items = [...this.officialSummaries({ ...q, q: search }), ...items];
    }
    const page: MapPage = { items, total: offset + items.length + (more ? 1 : 0), more };
    if (this.listCache.size > 40) this.listCache.clear();
    this.listCache.set(key, { at: Date.now(), page });
    return page;
  }

  async myMaps() {
    this.prof();
    await this.ensureLikes();
    const rows = ok(await this.sb.from('maps').select(SUMMARY_COLS).eq('author_id', this.uid!).order('updated_at', { ascending: false }).limit(60)) as unknown as MapRow[];
    const remote = new Map(rows.map((r) => [r.id, r]));
    const out: MapSummary[] = [];
    let changed = false;
    for (const m of this.local.maps) {
      const r = remote.get(m.id);
      if (r) {
        const s = this.rowToSummary(r);
        s.updatedAt = Math.max(s.updatedAt, m.updatedAt);
        out.push(s);
        remote.delete(m.id);
      } else {
        if (m.status === 'published') { m.status = 'draft'; changed = true; } // unpublished from another device
        const s = summaryOf(m);
        s.thumbnail = localThumb(m);
        delete (s as Partial<LocalMap>).remoteUpdatedAt;
        out.push(s);
      }
    }
    for (const r of remote.values()) out.push(this.rowToSummary(r)); // published from another browser
    if (changed) this.saveLocal();
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Fetch a published map, reusing cached data when updated_at matches. */
  private async fetchRemote(id: string): Promise<MapFull | null> {
    const known = this.cache.has(id) || this.local.maps.some((m) => m.id === id && m.remoteUpdatedAt);
    const sel = known ? SUMMARY_COLS : SUMMARY_COLS + ',data';
    const row = ok(await this.sb.from('maps').select(sel).eq('id', id).maybeSingle()) as unknown as MapRow | null;
    if (!row) return null;
    const s = this.rowToSummary(row);
    s.thumbnail = null; // full maps render the real pixel-art thumbnail from data
    let packed: string | null = row.data ?? null;
    let data: MapData | null = null;
    const local = this.local.maps.find((m) => m.id === id);
    if (!packed && local && local.remoteUpdatedAt === row.updated_at) data = local.data;
    if (!packed && !data) packed = this.cache.get(id, row.updated_at);
    if (!packed && !data) {
      const d = ok(await this.sb.from('maps').select('data').eq('id', id).maybeSingle()) as { data: string } | null;
      if (!d) return null;
      packed = d.data;
    }
    if (!data) {
      data = await decompressMap(packed!).catch(() => null);
      if (!data) throw new ApiError('맵 데이터가 손상되었어요.');
      if (row.data || !this.cache.get(id, row.updated_at)) this.cache.put(id, row.updated_at, packed!);
    }
    const v = validateMapData(data, false);
    if (!v.ok || !v.map) throw new ApiError('맵 데이터가 손상되었어요.');
    return { ...s, data: v.map };
  }

  private async loadFull(id: string): Promise<MapFull> {
    const oi = officialIndex(id);
    if (oi >= 0) return officialFull(oi, this.local.offPlays[id] ?? 0);
    const c = this.fullCache.get(id);
    if (c && Date.now() - c.at < 60_000) return c.map;
    const local = this.local.maps.find((m) => m.id === id);
    if (local && local.status === 'draft') {
      const m = structuredClone(local);
      delete m.remoteUpdatedAt;
      return m;
    }
    await this.ensureLikes();
    const remote = await this.fetchRemote(id);
    if (!remote) {
      if (local) { local.status = 'draft'; this.saveLocal(); const m = structuredClone(local); delete m.remoteUpdatedAt; return m; }
      throw new ApiError('맵을 찾을 수 없어요.');
    }
    this.fullCache.set(id, { at: Date.now(), map: remote });
    return remote;
  }

  private async records(map: MapFull, fresh = false): Promise<RecordRow[]> {
    if (map.status !== 'published') return [];
    const c = this.recCache.get(map.id);
    if (!fresh && c && Date.now() - c.at < RECORDS_TTL) return c.rows;
    type Row = { user_id: string; ms: number; inputs: string; profiles: { nickname: string; look: Look } | { nickname: string; look: Look }[] | null };
    const rows: RecordRow[] = [];
    // forged rows are skipped, so read on until the board is full (at most 5 pages)
    const found: Row[] = [];
    for (let page = 0; page < 5 && rows.length < 10; page++) {
      const r = await this.sb.from('records').select('user_id,ms,inputs,profiles(nickname,look)').eq('map_id', map.id)
        .order('ms', { ascending: true }).order('user_id', { ascending: true }).range(page * 10, page * 10 + 9);
      if (r.error) { if (page === 0) return c?.rows ?? []; break; }
      found.length = 0;
      found.push(...(r.data as unknown as Row[]));
      for (const x of found) {
        if (rows.length >= 10) break;
        // viewers re-simulate the replay: rows that don't reproduce their time are dropped
        const vk = `${map.id}|${map.updatedAt}|${x.user_id}|${x.ms}`;
        let good = this.verified.get(vk);
        if (good === undefined) {
          const ms = replayMs(map.data, x.inputs, map.airJumps, map.dashes ?? 0);
          good = ms > 0 && Math.abs(ms - x.ms) <= 1;
          this.verified.set(vk, good);
        }
        if (!good) continue;
        const pr = Array.isArray(x.profiles) ? x.profiles[0] : x.profiles;
        rows.push({ userId: x.user_id, nickname: pr?.nickname ?? '알 수 없음', ms: x.ms, look: pr?.look ? sanitizeLook(pr.look, ALL_ITEMS) : null, inputs: rows.length < REPLAY_RANKS ? x.inputs : undefined });
      }
      if (found.length < 10) break;
    }
    this.recCache.set(map.id, { at: Date.now(), rows });
    return rows;
  }

  async getMap(id: string) {
    const map = await this.loadFull(id);
    if (map.official) {
      map.bestMs = null;
    }
    const records = await this.records(map);
    if (records.length) map.bestMs = records[0].ms;
    return { map: structuredClone(map), records };
  }

  // ------------------------------------------------------------- maps: drafts (local) + publishing

  private async own(id: string): Promise<LocalMap> {
    let m = this.local.maps.find((x) => x.id === id);
    if (m) return m;
    // published from another browser: pull it in as a local mirror
    const remote = await this.fetchRemote(id);
    if (!remote || remote.authorId !== this.uid) throw new ApiError('내가 만든 맵만 수정할 수 있어요.');
    const row = ok(await this.sb.from('maps').select('updated_at').eq('id', id).maybeSingle()) as { updated_at: string } | null;
    m = { ...remote, remoteUpdatedAt: row?.updated_at };
    this.local.maps.push(m);
    this.saveLocal();
    return m;
  }

  private clone(m: LocalMap): MapFull {
    const out = structuredClone(m);
    delete out.remoteUpdatedAt;
    out.thumbnail = null;
    return out;
  }

  async createMap(settings: MapSettings, data: MapData) {
    const p = this.prof();
    const v = validateMapData(data, false);
    if (!v.ok || !v.map) throw new ApiError(v.errors.join(' '));
    if (this.local.maps.filter((m) => m.status === 'draft').length >= MAX_DRAFTS) throw new ApiError(`임시저장 맵은 ${MAX_DRAFTS}개까지 만들 수 있어요.`);
    const now = Date.now();
    const m: LocalMap = {
      ...sanitizeSettings(settings), id: rid(), authorId: this.uid!, authorName: p.nickname,
      status: 'draft', isPublic: true, official: false, plays: 0, likes: 0, clears: 0, avgClearMs: null, bestMs: null,
      w: v.map.w, h: v.map.h, thumbnail: null, createdAt: now, updatedAt: now, data: v.map,
    };
    this.local.maps.push(m);
    this.saveLocal();
    this.mut((pp) => addStat(pp, 'map_save', 1, now));
    return this.clone(m);
  }

  private async upload(m: LocalMap, insert: boolean): Promise<MapRow> {
    const packed = await compressMap(m.data);
    if (packed.length >= 49152) throw new ApiError('맵 데이터가 너무 커요. 맵 크기나 장식을 줄여 주세요.');
    const fields = {
      name: m.name, description: m.description, difficulty: m.difficulty, theme: m.theme, bgm: m.bgm,
      air_jumps: m.airJumps, dashes: m.dashes ?? 0, w: m.data.w, h: m.data.h, data: packed, mini: encodeMini(m.data), is_public: m.isPublic,
    };
    let r;
    if (insert) {
      r = await this.sb.from('maps').insert({ id: m.id, author_id: this.uid!, ...fields }).select(SUMMARY_COLS).single();
      if (r.error?.code === '23505') insert = false; // already there (another browser)
    }
    if (!insert) r = await this.sb.from('maps').update(fields).eq('id', m.id).select(SUMMARY_COLS).maybeSingle();
    const row = ok(r!, '맵을 업로드하지 못했어요.') as unknown as MapRow | null;
    if (!row) throw new ApiError('맵을 찾을 수 없어요.');
    m.remoteUpdatedAt = row.updated_at;
    this.cache.put(m.id, row.updated_at, packed);
    this.fullCache.delete(m.id);
    this.listCache.clear();
    return row;
  }

  private withRow(m: LocalMap, row: MapRow | null): MapFull {
    const out = this.clone(m);
    if (row) {
      const s = this.rowToSummary(row);
      Object.assign(out, { plays: s.plays, likes: s.likes, clears: s.clears, avgClearMs: s.avgClearMs, bestMs: s.bestMs, likedByMe: s.likedByMe });
    }
    return out;
  }

  async updateMap(id: string, settings: MapSettings, data: MapData) {
    const m = await this.own(id);
    const v = validateMapData(data, m.status === 'published');
    if (!v.ok || !v.map) throw new ApiError((m.status === 'published' ? '게시된 맵은 시작 지점과 결승선이 있어야 해요. ' : '') + v.errors.join(' '));
    Object.assign(m, sanitizeSettings(settings), { data: v.map, w: v.map.w, h: v.map.h, updatedAt: Date.now() });
    this.saveLocal();
    const row = m.status === 'published' ? await this.upload(m, false) : null;
    this.saveLocal();
    this.mut((p) => addStat(p, 'map_save', 1, Date.now()));
    return this.withRow(m, row);
  }

  async publish(id: string, verify: string) {
    const m = await this.own(id);
    const v = validateMapData(m.data, true);
    if (!v.ok) throw new ApiError(v.errors.join(' '));
    if (replayMs(m.data, verify, m.airJumps, m.dashes ?? 0) < 0) throw new ApiError('게시하려면 테스트 플레이로 맵을 완주해야 해요.');
    const first = m.status !== 'published';
    const row = await this.upload(m, first);
    m.status = 'published';
    m.updatedAt = Date.now();
    if (first) m.createdAt = Date.now();
    this.saveLocal();
    if (first) this.mut((p) => { p.coins += 30; p.xp += 30; p.stats.mapsPublished++; });
    return { map: this.withRow(m, row), firstPublish: first };
  }

  async unpublish(id: string) {
    const m = await this.own(id);
    // free-tier friendly: an unpublished map leaves the database entirely (likes/records go with it)
    ok(await this.sb.from('maps').delete().eq('id', id), '출시를 취소하지 못했어요.');
    m.status = 'draft';
    delete m.remoteUpdatedAt;
    this.saveLocal();
    this.cache.remove(id);
    this.fullCache.delete(id);
    this.listCache.clear();
    return this.clone(m);
  }

  async setVisibility(id: string, isPublic: boolean) {
    const m = await this.own(id);
    m.isPublic = isPublic;
    if (m.status === 'published') {
      ok(await this.sb.from('maps').update({ is_public: isPublic }).eq('id', id), '공개 설정을 바꾸지 못했어요.');
      this.listCache.clear();
    }
    this.saveLocal();
    return this.clone(m);
  }

  async deleteMap(id: string) {
    const m = this.local.maps.find((x) => x.id === id);
    if (!m || m.status === 'published' || m.remoteUpdatedAt) {
      ok(await this.sb.from('maps').delete().eq('id', id).eq('author_id', this.uid!), '맵을 삭제하지 못했어요.');
    }
    this.local.maps = this.local.maps.filter((x) => x.id !== id);
    this.saveLocal();
    this.cache.remove(id);
    this.fullCache.delete(id);
    this.listCache.clear();
  }

  // ------------------------------------------------------------- engagement

  async like(id: string) {
    if (officialIndex(id) >= 0) throw new ApiError('공식 맵에는 좋아요를 누를 수 없어요.');
    const r = ok(await this.sb.rpc('toggle_like', { p_map: id })) as { liked: boolean; likes: number };
    const likes = await this.ensureLikes();
    if (r.liked) likes.add(id); else likes.delete(id);
    this.saveLikes();
    if (r.liked) this.mut((p) => addStat(p, 'like', 1, Date.now()));
    const c = this.fullCache.get(id);
    if (c) { c.map.likes = r.likes; c.map.likedByMe = r.liked; }
    this.listCache.clear();
    return { liked: r.liked, likes: r.likes, me: this.meNow() };
  }

  async play(id: string) {
    if (officialIndex(id) >= 0) {
      this.local.offPlays[id] = (this.local.offPlays[id] ?? 0) + 1;
      try { this.saveLocal(); } catch { /* ignore */ }
      return;
    }
    if (this.local.maps.some((m) => m.id === id && m.status === 'draft')) return;
    // batched: one RPC per map every ~15 s (and on page hide) instead of one per attempt
    this.pendingPlays.set(id, Math.min(8, (this.pendingPlays.get(id) ?? 0) + 1));
    if (!this.playsTimer) this.playsTimer = setTimeout(() => void this.flushPlays(), PLAYS_FLUSH);
  }
  private async flushPlays() {
    if (this.playsTimer) { clearTimeout(this.playsTimer); this.playsTimer = null; }
    const list = [...this.pendingPlays];
    this.pendingPlays.clear();
    await Promise.all(list.map(([id, n]) => this.sb.rpc('bump_plays', { p_map: id, p_n: n }).then(() => undefined, () => undefined)));
  }
  async bumpPlays(mapId: string, n: number) {
    if (officialIndex(mapId) >= 0) { this.local.offPlays[mapId] = (this.local.offPlays[mapId] ?? 0) + Math.max(1, Math.min(8, n)); try { this.saveLocal(); } catch { /* */ } return; }
    if (this.local.maps.some((m) => m.id === mapId && m.status === 'draft')) return;
    await this.sb.rpc('bump_plays', { p_map: mapId, p_n: Math.max(1, Math.min(8, Math.floor(n) || 1)) }).then(() => undefined, () => undefined);
  }

  async track(screen: string, ref: string | null, events: [string, string | null][]) {
    if (!this.profile) return;
    const body = { p_screen: screen, p_ref: ref, p_events: events };
    const device = myDevice();
    // a beacon's answer is never seen, so it only names the device once that is known to work
    if (screen === 'away') { this.beacon('track', this.deviceOk && device ? { ...body, p_device: device } : body); return; }
    if (device && Date.now() >= this.deviceRetryAt) {
      const r = await this.sb.rpc('track', { ...body, p_device: device });
      if (!r.error) { this.deviceOk = true; return; }
      if (r.error.code !== 'PGRST202') throw new ApiError(r.error.message);
      this.deviceOk = false; // database not upgraded yet: go on without the device
      this.deviceRetryAt = Date.now() + 10 * 60_000;
    }
    const r = await this.sb.rpc('track', body);
    if (r.error) throw new ApiError(r.error.message);
  }
  async dashboard() {
    const r = await this.sb.rpc('dashboard');
    if (/not_allowed/.test(r.error?.message ?? '')) throw new ApiError('공식 계정과 관리자만 볼 수 있어요.');
    return ok(r, '대시보드를 불러오지 못했어요.') as Dashboard;
  }

  async submitRun(id: string, inputs: string, counters: Counters): Promise<RunResult> {
    const map = await this.loadFull(id);
    const ms = replayMs(map.data, inputs, map.airJumps, map.dashes ?? 0);
    if (ms < 0) throw new ApiError('기록을 검증하지 못했어요.');
    let reward: RaceReward | null = null;
    let personalBest = false;
    if (map.status === 'published') {
      const r = await this.sb.rpc('submit_record', { p_map: id, p_ms: ms, p_inputs: inputs });
      const res = ok(r, '기록을 저장하지 못했어요.') as { personal_best: boolean; first_today: boolean };
      personalBest = res.personal_best;
      reward = this.mut((p) => { applyPlayCounters(p, counters, Date.now()); return applySoloClear(p, res.first_today, Date.now()); });
    } else {
      this.mut((p) => applyPlayCounters(p, counters, Date.now()));
    }
    const records = await this.records(map, true);
    return { ms, personalBest, reward, me: this.meNow(), records };
  }
}

// ---------------------------------------------------------------------------

/** Pick the data backend: Supabase when configured and reachable, else offline. */
export async function openBackend(): Promise<{ backend: Backend; note: string | null }> {
  const sb = getSupabase();
  if (!sb) {
    return { backend: new LocalBackend(), note: '온라인 서버(Supabase)가 설정되지 않아 오프라인 모드로 실행 중이에요. 혼자 달리기, 맵 제작, 꾸미기는 그대로 즐길 수 있어요.' };
  }
  try {
    const backend = await Promise.race([
      SupabaseBackend.open(sb),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 8000)),
    ]);
    return { backend, note: backend.redirectError };
  } catch {
    return { backend: new LocalBackend(), note: '온라인 서버(Supabase)에 연결할 수 없어 오프라인 모드로 실행 중이에요. 프로젝트가 일시 중지되었는지 확인해 주세요.' };
  }
}
