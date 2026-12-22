// Global app state (tiny external store + React hook), navigation and realtime event wiring.
import { useSyncExternalStore } from 'react';
import type { Backend } from '../net/backend.ts';
import type { MePayload } from '../../shared/profile.ts';
import type { RoomState, ChatMsg, RaceStartPayload, ResumePayload, RaceResult, RoomSummary } from '../../shared/protocol.ts';
import { net, type ConnState } from '../net/socket.ts';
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
  | { name: 'solo'; id: string }
  | { name: 'profile'; userId?: string }
  | { name: 'shop' }
  | { name: 'myroom'; userId?: string }
  | { name: 'settings' };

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
function subscribe(f: () => void) { subs.add(f); return () => { subs.delete(f); }; }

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
    while (prev && (prev.name === 'race' || prev.name === 'boot' || prev.name === 'welcome')) prev = h.pop();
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
}

export async function refreshMe() {
  const b = state.backend;
  if (!b || !b.hasAccount()) return;
  try { setMe(await b.me()); } catch { /* ignore */ }
}

// ---------------------------------------------------------------- realtime wiring

let wired = false;
export function wireRealtime() {
  if (wired) return;
  wired = true;
  net.subscribe(() => setState({ conn: net.state }));
  window.addEventListener('br:replaced', () => {
    toast('다른 창에서 접속해 이 창의 연결이 끊어졌어요.', 'bad');
    setState({ room: null, race: null });
    go({ name: 'menu' });
  });
}

/** Attach socket event handlers (call after every connect()). */
export function bindSocketEvents() {
  const s = net.socket;
  if (!s) return;
  s.on('room:joined', (p: { roomId: string; state: RoomState; chat: ChatMsg[] }) => {
    setState({ room: p.state, chat: p.chat });
    const cur = state.screen.name;
    if (cur !== 'race' && cur !== 'room') go({ name: 'room' });
  });
  s.on('room:state', (r: RoomState) => {
    if (state.room && state.room.id !== r.id) return;
    setState({ room: r });
  });
  s.on('room:chat', (m: ChatMsg) => {
    setState((st) => ({ chat: [...st.chat, m].slice(-80) }));
    if (m.fromId && m.fromId !== state.me?.profile.id) audio.play('chat', { vol: 0.6 });
  });
  s.on('room:kicked', () => {
    setState({ room: null, chat: [], race: null });
    toast('방장에 의해 강퇴되었어요.', 'bad');
    go({ name: 'lobby' }, { replace: true });
  });
  s.on('race:start', (start: RaceStartPayload) => {
    setState({ race: { start, resume: null }, result: null });
    go({ name: 'race' });
  });
  s.on('race:resume', (resume: ResumePayload) => {
    setState({ race: { start: resume.start, resume }, result: null });
    go({ name: 'race' });
  });
  s.on('race:result', (result: RaceResult) => {
    setState({ result });
  });
  s.on('profile:changed', () => { void refreshMe(); });
  s.on('lobby:rooms', (rooms: RoomSummary[]) => setState({ lobby: rooms }));
}

export function leaveRoom() {
  void net.call('room:leave');
  setState({ room: null, chat: [], race: null, result: null });
}
