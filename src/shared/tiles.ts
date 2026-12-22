// Tile catalogue shared by the simulation, renderer and editor.
// A map is a grid of tile ids (Uint8). Moving platforms live in a separate object list.

export const TILE = 16;

export const T = {
  EMPTY: 0,
  GROUND: 1,
  PLATFORM: 2,
  SPIKE_UP: 3,
  SPIKE_DOWN: 4,
  SPIKE_LEFT: 5,
  SPIKE_RIGHT: 6,
  JUMP_PAD: 7,
  CHECKPOINT: 8,
  START: 9,
  FINISH: 10,
  BLOCK: 11,
  // decorations (no collision)
  DECO_GRASS: 20,
  DECO_FLOWER: 21,
  DECO_ROCK: 22,
  DECO_SIGN: 23,
  DECO_BUSH: 24,
  DECO_MUSHROOM: 25,
  DECO_LAMP: 26,
  DECO_CRYSTAL: 27,
} as const;

export type TileId = number;

export type TileCategory = 'terrain' | 'hazard' | 'gimmick' | 'marker' | 'deco';

export interface TileDef {
  id: TileId;
  key: string;
  name: string;
  category: TileCategory;
  solid?: boolean;
  oneWay?: boolean;
  hazard?: boolean;
  unique?: boolean;
}

export const TILE_DEFS: TileDef[] = [
  { id: T.GROUND, key: 'ground', name: '바닥 블록', category: 'terrain', solid: true },
  { id: T.BLOCK, key: 'block', name: '벽돌 블록', category: 'terrain', solid: true },
  { id: T.PLATFORM, key: 'platform', name: '발판', category: 'terrain', oneWay: true },
  { id: T.SPIKE_UP, key: 'spike_up', name: '가시 (위)', category: 'hazard', hazard: true },
  { id: T.SPIKE_DOWN, key: 'spike_down', name: '가시 (아래)', category: 'hazard', hazard: true },
  { id: T.SPIKE_LEFT, key: 'spike_left', name: '가시 (왼쪽)', category: 'hazard', hazard: true },
  { id: T.SPIKE_RIGHT, key: 'spike_right', name: '가시 (오른쪽)', category: 'hazard', hazard: true },
  { id: T.JUMP_PAD, key: 'jump_pad', name: '점프 발판', category: 'gimmick' },
  { id: T.CHECKPOINT, key: 'checkpoint', name: '체크포인트', category: 'marker' },
  { id: T.START, key: 'start', name: '시작 지점', category: 'marker', unique: true },
  { id: T.FINISH, key: 'finish', name: '결승선', category: 'marker' },
  { id: T.DECO_GRASS, key: 'deco_grass', name: '풀', category: 'deco' },
  { id: T.DECO_FLOWER, key: 'deco_flower', name: '꽃', category: 'deco' },
  { id: T.DECO_ROCK, key: 'deco_rock', name: '돌멩이', category: 'deco' },
  { id: T.DECO_SIGN, key: 'deco_sign', name: '표지판', category: 'deco' },
  { id: T.DECO_BUSH, key: 'deco_bush', name: '덤불', category: 'deco' },
  { id: T.DECO_MUSHROOM, key: 'deco_mushroom', name: '버섯', category: 'deco' },
  { id: T.DECO_LAMP, key: 'deco_lamp', name: '가로등', category: 'deco' },
  { id: T.DECO_CRYSTAL, key: 'deco_crystal', name: '수정', category: 'deco' },
];

const defById = new Map<number, TileDef>();
for (const d of TILE_DEFS) defById.set(d.id, d);
export function tileDef(id: number): TileDef | undefined {
  return defById.get(id);
}

// Fast lookup tables for the simulation.
export const IS_SOLID = new Uint8Array(256);
export const IS_ONEWAY = new Uint8Array(256);
export const IS_HAZARD = new Uint8Array(256);
export const IS_DECO = new Uint8Array(256);
for (const d of TILE_DEFS) {
  if (d.solid) IS_SOLID[d.id] = 1;
  if (d.oneWay) IS_ONEWAY[d.id] = 1;
  if (d.hazard) IS_HAZARD[d.id] = 1;
  if (d.category === 'deco') IS_DECO[d.id] = 1;
}

/** Hazard hit boxes inside a tile (px, relative to tile origin): [x, y, w, h]. Slightly forgiving. */
export function hazardBox(id: number): [number, number, number, number] {
  switch (id) {
    case T.SPIKE_UP: return [3, 8, 10, 8];
    case T.SPIKE_DOWN: return [3, 0, 10, 8];
    case T.SPIKE_LEFT: return [8, 3, 8, 10];
    case T.SPIKE_RIGHT: return [0, 3, 8, 10];
  }
  return [0, 0, 0, 0];
}

export const THEMES = ['meadow', 'cave', 'volcano', 'ice', 'factory', 'night'] as const;
export type ThemeId = (typeof THEMES)[number];
export const THEME_NAMES: Record<ThemeId, string> = {
  meadow: '초원',
  cave: '동굴',
  volcano: '화산',
  ice: '얼음',
  factory: '공장',
  night: '밤하늘',
};

export const BGMS = ['none', 'rush', 'breeze', 'drive', 'twilight'] as const;
export type BgmId = (typeof BGMS)[number];
export const BGM_NAMES: Record<BgmId, string> = {
  none: '없음',
  rush: 'Block Rush',
  breeze: 'Green Breeze',
  drive: 'Over Drive',
  twilight: 'Twilight Run',
};

export const DIFFICULTY_NAMES = ['', '쉬움', '보통', '어려움', '매우 어려움', '극악'];
