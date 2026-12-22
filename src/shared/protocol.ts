// Wire types shared by the server and the client.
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
  serverNow: number;
  players: { id: string; nickname: string; look: Look }[];
}

/** Per-player snapshot tuple: [idIndex, x, y, vx, vy, flags, lastSeq, events] */
export type SnapPlayer = [number, number, number, number, number, number, number, number];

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
