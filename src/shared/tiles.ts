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
  // BLOCK RUSH gimmicks (per-player world state lives in PlayerState, see physics.ts).
  // NOTE: id 33 (and 69, 105, ...) must never be used: its base-36 form contains 'x', the
  // separator of the tile RLE format (map.ts encodeTiles).
  CRUMBLE: 30,
  CRACKED: 31,
  SWITCH: 32,
  SW_RED: 34,
  SW_BLUE: 35,
  BEAT_A: 36,
  BEAT_B: 37,
  BOOST_R: 38,
  BOOST_L: 39,
  CONVEYOR_R: 40,
  CONVEYOR_L: 41,
  DASH_ORB: 42,
  PORTAL_A: 43,
  PORTAL_B: 44,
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
  /** Solid only depending on per-player / timed state (never in Level.solid()). */
  dynamic?: boolean;
  /** One-line Korean explanation for editor tooltips. */
  desc?: string;
}

export const TILE_DEFS: TileDef[] = [
  { id: T.GROUND, key: 'ground', name: '바닥 블록', category: 'terrain', solid: true, desc: '기본 지형 블록.' },
  { id: T.BLOCK, key: 'block', name: '벽돌 블록', category: 'terrain', solid: true, desc: '단단한 벽돌. 벽이나 계단에 쓰세요.' },
  { id: T.PLATFORM, key: 'platform', name: '발판', category: 'terrain', oneWay: true, desc: '아래에서 통과해 올라설 수 있는 발판.' },
  { id: T.SPIKE_UP, key: 'spike_up', name: '가시 (위)', category: 'hazard', hazard: true, desc: '닿으면 체크포인트로 돌아가요.' },
  { id: T.SPIKE_DOWN, key: 'spike_down', name: '가시 (아래)', category: 'hazard', hazard: true, desc: '닿으면 체크포인트로 돌아가요.' },
  { id: T.SPIKE_LEFT, key: 'spike_left', name: '가시 (왼쪽)', category: 'hazard', hazard: true, desc: '닿으면 체크포인트로 돌아가요.' },
  { id: T.SPIKE_RIGHT, key: 'spike_right', name: '가시 (오른쪽)', category: 'hazard', hazard: true, desc: '닿으면 체크포인트로 돌아가요.' },
  { id: T.JUMP_PAD, key: 'jump_pad', name: '점프 발판', category: 'gimmick', desc: '밟으면 높이 튀어 올라요.' },
  { id: T.CHECKPOINT, key: 'checkpoint', name: '체크포인트', category: 'marker', desc: '죽으면 여기서 다시 시작해요.' },
  { id: T.START, key: 'start', name: '시작 지점', category: 'marker', unique: true, desc: '모두가 여기서 출발해요. (맵에 하나)' },
  { id: T.FINISH, key: 'finish', name: '결승선', category: 'marker', desc: '닿으면 완주!' },
  { id: T.CRUMBLE, key: 'crumble', name: '붕괴 블록', category: 'gimmick', dynamic: true, desc: '밟으면 흔들리다 무너지고, 잠시 뒤 다시 생겨요.' },
  { id: T.CRACKED, key: 'cracked', name: '금간 블록', category: 'gimmick', dynamic: true, desc: '러시 대시로 들이받으면 부서져요. (리스폰 시 복구)' },
  { id: T.SWITCH, key: 'switch', name: 'ON/OFF 스위치', category: 'gimmick', solid: true, desc: '머리로 치거나, 위에 착지하거나, 대시로 박으면 빨강/파랑이 바뀌어요.' },
  { id: T.SW_RED, key: 'sw_red', name: '빨강 블록', category: 'gimmick', dynamic: true, desc: '스위치가 빨강(OFF)일 때만 단단해요.' },
  { id: T.SW_BLUE, key: 'sw_blue', name: '파랑 블록', category: 'gimmick', dynamic: true, desc: '스위치가 파랑(ON)일 때만 단단해요.' },
  { id: T.BEAT_A, key: 'beat_a', name: '비트 블록 A', category: 'gimmick', dynamic: true, desc: '2초마다 B와 번갈아 나타나요. 사라지기 전 깜빡여요.' },
  { id: T.BEAT_B, key: 'beat_b', name: '비트 블록 B', category: 'gimmick', dynamic: true, desc: '2초마다 A와 번갈아 나타나요. 모두에게 같은 박자.' },
  { id: T.BOOST_R, key: 'boost_r', name: '대시 패널 (→)', category: 'gimmick', desc: '밟고 지나가면 오른쪽으로 초고속 가속! 바닥 위에 두세요.' },
  { id: T.BOOST_L, key: 'boost_l', name: '대시 패널 (←)', category: 'gimmick', desc: '밟고 지나가면 왼쪽으로 초고속 가속! 바닥 위에 두세요.' },
  { id: T.CONVEYOR_R, key: 'conveyor_r', name: '컨베이어 (→)', category: 'terrain', solid: true, desc: '위에 선 플레이어를 오른쪽으로 실어 날라요.' },
  { id: T.CONVEYOR_L, key: 'conveyor_l', name: '컨베이어 (←)', category: 'terrain', solid: true, desc: '위에 선 플레이어를 왼쪽으로 실어 날라요.' },
  { id: T.DASH_ORB, key: 'dash_orb', name: '러시 오브', category: 'gimmick', desc: '대시가 없을 때 먹으면 대시 1회 충전. 공중 연속 대시의 핵심!' },
  { id: T.PORTAL_A, key: 'portal_a', name: '포털 (주황)', category: 'gimmick', desc: '같은 색 포털끼리 두 개씩 짝지어 순간이동. (왼→오, 위→아래 순서대로 짝)' },
  { id: T.PORTAL_B, key: 'portal_b', name: '포털 (보라)', category: 'gimmick', desc: '같은 색 포털끼리 두 개씩 짝지어 순간이동. 속도는 그대로 유지돼요.' },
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
/** Tiles whose solidity depends on per-player or timed state. */
export const IS_DYN = new Uint8Array(256);
/** Tiles drawn every frame (never baked into the renderer's chunk cache). */
export const IS_ANIM = new Uint8Array(256);
for (const d of TILE_DEFS) {
  if (d.dynamic) IS_DYN[d.id] = 1;
  if (d.id >= 30 && d.id < 50) IS_ANIM[d.id] = 1;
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

export const THEMES = ['meadow', 'cave', 'volcano', 'ice', 'factory', 'night', 'sakura', 'neon', 'desert', 'abyss', 'outskirts'] as const;
export type ThemeId = (typeof THEMES)[number];
export const THEME_NAMES: Record<ThemeId, string> = {
  meadow: '초원',
  cave: '동굴',
  volcano: '화산',
  ice: '얼음',
  factory: '공장',
  night: '밤하늘',
  sakura: '벚꽃',
  neon: '사이버펑크',
  desert: '사막',
  abyss: '심해',
  outskirts: '도시 외곽',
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
