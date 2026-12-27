// Global app state (tiny external store + React hook), navigation and P2P room event wiring.
import { useSyncExternalStore } from 'react';
import type { Backend } from '../net/backend.ts';
import type { MePayload } from '../../shared/profile.ts';
import type { RoomState, ChatMsg, RaceStartPayload, ResumePayload, RaceResult, RoomSummary, MapSummary } from '../../shared/protocol.ts';
import type { RaceReward } from '../../shared/profile.ts';
import { net, type ConnState } from '../net/socket.ts';
import type { LoadedMap } from '../../shared/room/host.ts';
import { validateMapData, type MapSettings } from '../../shared/map.ts';
import { OFFICIAL_MAPS } from '../../shared/officialMaps.ts';
import { audio } from '../game/audio/audio.ts';

export type Screen =
  | { name: 'boot' }
  | { name: 'welcome' }
  | { name: 'menu' }
  | { name: 'lobby' }
  | { name: 'room' }
  | { name: 'race' }
  | { name: 'maps' }
  | { name: 'map'; id: string }
  | { name: 'editor'; id?: string | null }
  | { name: 'solo'; id: string; ghost?: string }
  | { name: 'replay'; id: string; userId: string }
  | { name: 'profile'; userId?: string }
  | { name: 'tutorial' }
  | { name: 'shop' }
  | { name: 'myroom'; userId?: string }
  | { name: 'settings' }
  | { name: 'dashboard' };

export interface Toast { id: number; text: string; kind: 'info' | 'good' | 'bad' | 'coin' }

export interface AppState {
  backend: Backend | null;
  me: MePayload | null;
  conn: ConnState;
  screen: Screen;
  history: Screen[];
  toasts: Toast[];
  room: RoomState | null;
  chat: ChatMsg[];
  race: { start: RaceStartPayload; resume: ResumePayload | null } | null;
  result: RaceResult | null;
  lobby: RoomSummary[];
  modal: null | 'attendance' | 'missions' | 'nickname';
  serverNote: string | null;
}

let state: AppState = {
  backend: null, me: null, conn: 'offline', screen: { name: 'boot' }, history: [], toasts: [], room: null, chat: [],
  race: null, result: null, lobby: [], modal: null, serverNote: null,
};
const subs = new Set<() => void>();

export function getState() { return state; }
export function setState(p: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  const patch = typeof p === 'function' ? p(state) : p;
  state = { ...state, ...patch };
  subs.forEach((f) => f());
}
export function subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }

export function useApp<T>(sel: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}

// ---------------------------------------------------------------- navigation

const ROOT_SCREENS = new Set(['menu', 'welcome', 'boot']);

export function go(screen: Screen, opts: { replace?: boolean } = {}) {
  setState((s) => {
    if (ROOT_SCREENS.has(screen.name)) return { screen, history: [] };
    if (opts.replace) return { screen };
    return { screen, history: [...s.history, s.screen].slice(-20) };
  });
}

export function back() {
  setState((s) => {
    const h = [...s.history];
    let prev = h.pop();
    // never go back into transient screens
    while (prev && (prev.name === 'race' || prev.name === 'boot' || prev.name === 'welcome' || prev.name === 'tutorial')) prev = h.pop();
    return { screen: prev ?? { name: 'menu' }, history: h };
  });
}

// ---------------------------------------------------------------- toasts

let toastId = 1;
export function toast(text: string, kind: Toast['kind'] = 'info') {
  const id = toastId++;
  setState((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, kind }] }));
  if (kind === 'bad') audio.play('error');
  setTimeout(() => setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'bad' ? 3600 : 2800);
}

export function errText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export function setMe(me: MePayload) {
  const prev = state.me;
  if (prev && me.level.level > prev.level.level) {
    toast(`레벨 업! Lv.${me.level.level}`, 'good');
    audio.play('levelup');
  }
  setState({ me });
  if (prev && net.roomId && (prev.profile.nickname !== me.profile.nickname || JSON.stringify(prev.profile.look) !== JSON.stringify(me.profile.look) || prev.level.level !== me.level.level)) {
    syncRoomProfile();
  }
}

export async function refreshMe() {
  const b = state.backend;
  if (!b || !b.hasAccount()) return;
  try { setMe(await b.me()); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- P2P room wiring

/** Per-tab suffix so two tabs of one browser (same local profile) can test rooms against each other. */
function tabSuffix(): string {
  if (net.mode() !== 'local') return '';
  try {
    let t = sessionStorage.getItem('br.tab');
    if (!t) { t = Math.random().toString(36).slice(2, 6); sessionStorage.setItem('br.tab', t); }
    return '~' + t;
  } catch { return ''; }
}

/** The id this player uses inside rooms and races. */
export function selfId(): string {
  const me = state.me;
  return me ? me.profile.id + tabSuffix() : '';
}

async function loadRoomMap(mapId: string): Promise<LoadedMap | string> {
  const b = state.backend;
  const me = state.me;
  if (!b || !me) return '계정을 찾을 수 없어요.';
  try {
    const { map } = await b.getMap(mapId);
    const visible = map.official || map.authorId === me.profile.id || (map.status === 'published' && map.isPublic);
    if (!visible) return '사용할 수 없는 맵이에요.';
    const v = validateMapData(map.data, true);
    if (!v.ok || !v.map) return '시작 지점과 결승선이 있는 맵만 쓸 수 있어요.';
    const { data: _d, ...rest } = map;
    void _d;
    const summary: MapSummary = rest;
    const settings: MapSettings = {
      name: map.name, description: map.description, difficulty: map.difficulty, theme: map.theme, bgm: map.bgm,
      airJumps: map.airJumps, dashes: map.dashes ?? 0,
    };
    return { map: summary, data: v.map, settings };
  } catch (e) {
    return errText(e) || '맵을 불러오지 못했어요.';
  }
}

async function randomRoomMap(): Promise<LoadedMap | null> {
  const ids = new Set(OFFICIAL_MAPS.map((m) => m.id));
  try {
    const r = await state.backend?.listMaps({ sort: 'popular', limit: 30 });
    for (const m of r?.items ?? []) if (m.status === 'published' && m.isPublic) ids.add(m.id);
  } catch { /* official maps only */ }
  const list = [...ids].sort(() => Math.random() - 0.5);
  for (const id of list.slice(0, 4)) {
    const m = await loadRoomMap(id);
    if (typeof m !== 'string') return m;
  }
  return null;
}

/** Optional backend methods (Supabase backend); missing on older/offline backends. */
interface RaceBackend {
  raceResult?: (r: { rank: number; finished: boolean; players: number; counters: { jumps: number; pads: number; checkpoints: number }; mapId?: string; ms?: number | null }) => Promise<{ me: MePayload; reward: RaceReward | null }>;
  bumpPlays?: (mapId: string, n: number) => Promise<unknown>;
}

async function claimRaceReward(result: RaceResult) {
  const mine = result.rows.find((r) => r.userId === selfId());
  const b = state.backend as (Backend & RaceBackend) | null;
  if (!mine || !b || typeof b.raceResult !== 'function') return;
  try {
    const r = await b.raceResult({
      rank: mine.rank, finished: mine.finished, players: result.rows.length,
      counters: mine.counters ?? { jumps: 0, pads: 0, checkpoints: 0 }, mapId: result.mapId, ms: mine.ms,
    });
    if (r?.me) setMe(r.me);
    if (r?.reward) {
      const reward = r.reward;
      setState((s) => {
        if (!s.result || s.result.raceId !== result.raceId) return {};
        return { result: { ...s.result, rows: s.result.rows.map((x) => (x.userId === mine.userId ? { ...x, reward } : x)) } };
      });
    }
  } catch (e) {
    toast('보상 저장 실패: ' + errText(e), 'bad');
  }
}

net.configure({
  identity: () => {
    const me = state.me;
    if (!me) return null;
    const tab = tabSuffix();
    return { userId: me.profile.id + tab, nickname: me.profile.nickname, look: me.profile.look, level: me.level.level };
  },
  loadMap: loadRoomMap,
  randomMap: randomRoomMap,
  onRaceStart: (mapId, n) => {
    const b = state.backend as (Backend & RaceBackend) | null;
    if (b && typeof b.bumpPlays === 'function') void b.bumpPlays(mapId, n).catch(() => undefined);
  },
});

function backToLobby(msg: string) {
  setState({ room: null, chat: [], race: null });
  toast(msg, 'bad');
  if (state.screen.name === 'room' || state.screen.name === 'race') go({ name: 'lobby' }, { replace: true });
}

let wired = false;
export function wireRealtime() {
  if (wired) return;
  wired = true;
  net.connect(); // P2P needs no login: idle state = 'online' whenever signaling is usable
  setState({ conn: net.state });
  net.subscribe(() => setState({ conn: net.state }));
  net.on('room:joined', (p: { roomId: string; state: RoomState; chat: ChatMsg[] }) => {
    setState({ room: p.state, chat: p.chat });
    const cur = state.screen.name;
    if (cur === 'race' && p.state.phase === 'waiting' && !(state.result && state.result.raceId === state.race?.start.raceId)) {
      // reconnected after the race ended without us (race:result was missed): leave the frozen race screen
      setState({ race: null });
      toast('연결이 끊긴 사이 경기가 끝났어요.', 'info');
      go({ name: 'room' }, { replace: true });
    } else if (cur !== 'race' && cur !== 'room') go({ name: 'room' });
  });
  net.on('room:state', (r: RoomState) => {
    if (state.room && state.room.id !== r.id) return;
    setState({ room: r });
  });
  net.on('room:chat', (m: ChatMsg) => {
    setState((st) => ({ chat: [...st.chat, m].slice(-80) }));
    if (m.fromId && m.fromId !== selfId()) audio.play('chat', { vol: 0.6 });
  });
  net.on('room:kicked', () => backToLobby('방장에 의해 강퇴되었어요.'));
  net.on('room:closed', (p: { reason?: string }) => backToLobby(p?.reason ?? '방이 닫혔어요.'));
  net.on('session:replaced', () => backToLobby('다른 창에서 같은 계정으로 이 방에 들어가 이 창의 연결이 끊어졌어요.'));
  net.on('race:start', (start: RaceStartPayload) => {
    setState({ race: { start, resume: null }, result: null });
    go({ name: 'race' });
  });
  net.on('race:resume', (resume: ResumePayload) => {
    setState({ race: { start: resume.start, resume }, result: null });
    if (state.screen.name !== 'race') go({ name: 'race' });
  });
  net.on('race:result', (result: RaceResult) => {
    setState({ result });
    void claimRaceReward(result);
  });
}

/** Kept for boot.ts compatibility: handlers are registered once in wireRealtime(). */
export function bindSocketEvents() {
  wireRealtime();
}

/** Tell the host about a changed nickname/look/level (shop, profile). */
export function syncRoomProfile() {
  const me = state.me;
  if (!me || !net.roomId) return;
  net.emit('room:profile', { nickname: me.profile.nickname, look: me.profile.look, level: me.level.level });
}

export function leaveRoom() {
  void net.leave();
  setState({ room: null, chat: [], race: null, result: null });
}

