// Wire types for rooms (P2P: the room host's browser is authoritative) and maps.
import type { Look } from './cosmetics.ts';
import type { MapData, MapSettings } from './map.ts';
import type { RaceReward } from './profile.ts';
import type { PlayerState } from './physics.ts';

export const MAX_ROOM_PLAYERS = 8;
export const FINISH_GRACE_SEC = 10;
export const COUNTDOWN_MS = 3600;
export const MAX_RACE_SEC = 300;
export const SNAPSHOT_EVERY = 2; // server ticks per snapshot (30 Hz)
export const RECONNECT_GRACE_MS = 30_000;

export type MapStatus = 'draft' | 'published';

export interface MapSummary extends MapSettings {
  id: string;
  authorId: string;
  authorName: string;
  status: MapStatus;
  isPublic: boolean;
  official: boolean;
  plays: number;
  likes: number;
  clears: number;
  avgClearMs: number | null;
  bestMs: number | null;
  w: number;
  h: number;
  thumbnail: string | null;
  createdAt: number;
  updatedAt: number;
  likedByMe?: boolean;
}

export interface MapFull extends MapSummary {
  data: MapData;
}

export type RoomPhase = 'waiting' | 'countdown' | 'racing';
export type MapMode = 'host' | 'random';

export interface RoomSummary {
  id: string;
  name: string;
  locked: boolean;
  phase: RoomPhase;
  players: number;
  maxPlayers: number;
  mapId: string;
  mapName: string;
  mapDifficulty: number;
  mapTheme: string;
  mapMode: MapMode;
  hostName: string;
  /** signaling peer id of the current host (P2P) */
  hostPeer?: string;
  /** publish time, used to de-duplicate presence entries during host migration */
  at?: number;
}

export interface RoomMember {
  id: string;
  nickname: string;
  look: Look;
  level: number;
  ready: boolean;
  host: boolean;
  connected: boolean;
  inRace: boolean;
}

export interface RoomState {
  id: string;
  name: string;
  locked: boolean;
  phase: RoomPhase;
  maxPlayers: number;
  mapMode: MapMode;
  map: MapSummary;
  members: RoomMember[];
  hostId: string;
  lastResult: RaceResult | null;
}

export interface ChatMsg {
  id: number;
  at: number;
  from: string | null; // null = system
  fromId: string | null;
  text: string;
}

export interface RaceStartPayload {
  raceId: string;
  mapId: string;
  mapName: string;
  settings: MapSettings;
  data: MapData;
  startAt: number; // server epoch ms of tick 0
  /** The host's version understands the start dash. */
  startDash?: boolean;
  serverNow: number;
  players: { id: string; nickname: string; look: Look }[];
  /** draft (차지 대시) + catch-up active (multiplayer races; absent = off) */
  draft?: boolean;
}

/** Per-player snapshot tuple: [idIndex, x, y, vx, vy, flags, lastSeq, events, inputTick?]
 *  inputTick = tick of the player's last simulated input (absent when the host runs an older version) */
export type SnapPlayer = [number, number, number, number, number, number, number, number, number?];

export interface Snapshot {
  t: number; // server race tick
  p: SnapPlayer[];
}

export interface FinishEvent {
  userId: string;
  rank: number;
  ms: number;
  endTick: number; // server tick when the race will end
}

export interface RaceResultRow {
  userId: string;
  nickname: string;
  look: Look;
  rank: number; // 1-based; DNF share last rank
  finished: boolean;
  ms: number | null;
  reward?: RaceReward;
  /** gameplay counters measured by the host (missions) */
  counters?: { jumps: number; pads: number; checkpoints: number };
}

export interface RaceResult {
  raceId: string;
  mapId: string;
  mapName: string;
  rows: RaceResultRow[];
  endedAt: number;
}

export type Ack<T = object> = (res: ({ ok: true } & T) | { ok: false; error: string }) => void;

export interface CreateRoomReq {
  name: string;
  password?: string;
  mapId: string;
  maxPlayers: number;
  mapMode: MapMode;
}

/** Input command: [seq, tick, bits] */
export type InputCmd = [number, number, number];

export interface ResumePayload {
  start: RaceStartPayload;
  self: { state: PlayerState; lastSeq: number } | null;
  finishes: FinishEvent[];
  endTick: number | null;
}

// ---------------------------------------------------------------- P2P room protocol

/** First message a member sends to the host over the data channel (call `hello`). */
export interface Hello {
  userId: string;
  nickname: string;
  look: Look;
  level: number;
  password?: string;
}

/** Packets on the data channels (JSON). c = call id (expects a reply r), e = event name, a = args. */
export type Packet =
  | { c: number; e: string; a: unknown[] }
  | { e: string; a: unknown[] }
  | { r: number; v: unknown };

/** Everything a member needs to take over hosting a waiting room. */
export interface MigrateState {
  roomId: string;
  name: string;
  password: string | null;
  maxPlayers: number;
  mapMode: MapMode;
  map: MapSummary;
  chat: ChatMsg[];
  chatSeq: number;
  banned: [string, number][];
  lastResult: RaceResult | null;
  members: { id: string; nickname: string; look: Look; level: number; joinedAt: number }[];
}

export interface MigratePayload {
  newHostId: string;
  state: MigrateState;
}
