// Cosmetic / room item catalogue, character look, and the coin economy rules.
// Shared by server (authoritative) and client (offline mode + UI).

export type Slot = 'color' | 'hat' | 'face' | 'trail' | 'furniture' | 'wallpaper' | 'floor';

export interface Item {
  id: string;
  slot: Slot;
  name: string;
  price: number; // 0 = free/default owned
  rarity: 'common' | 'rare' | 'epic' | 'legend';
  /** Not sold in shop (attendance / mission reward). */
  special?: string;
  /** For furniture: footprint in room cells and placement layer. */
  size?: [number, number];
  layer?: 'floor' | 'wall';
}

export const BODY_COLORS: { id: string; name: string; base: string; light: string; dark: string; price: number }[] = [
  { id: 'c_sky', name: '하늘', base: '#55ddf5', light: '#b4f4ff', dark: '#2a8fb8', price: 0 },
  { id: 'c_lemon', name: '레몬', base: '#ffd65c', light: '#fff2b0', dark: '#c98f2a', price: 0 },
  { id: 'c_mint', name: '민트', base: '#58e6a5', light: '#b8ffdb', dark: '#2a9a6c', price: 0 },
  { id: 'c_coral', name: '코랄', base: '#ff6475', light: '#ffb3ba', dark: '#b8304a', price: 0 },
  { id: 'c_grape', name: '포도', base: '#a77bff', light: '#d9c4ff', dark: '#6a3fc2', price: 120 },
  { id: 'c_orange', name: '오렌지', base: '#ff9a3d', light: '#ffd0a0', dark: '#c05a14', price: 120 },
  { id: 'c_snow', name: '눈송이', base: '#e8eef7', light: '#ffffff', dark: '#9aa8bf', price: 150 },
  { id: 'c_coal', name: '숯', base: '#4a5468', light: '#7c879c', dark: '#262c3a', price: 150 },
  { id: 'c_pink', name: '체리', base: '#ff7ad1', light: '#ffc4ec', dark: '#b8388f', price: 200 },
  { id: 'c_lime', name: '라임', base: '#b6f04a', light: '#e4ffae', dark: '#6e9e1c', price: 200 },
  { id: 'c_navy', name: '심해', base: '#3d6cf2', light: '#9bb5ff', dark: '#1f3a9e', price: 260 },
  { id: 'c_gold', name: '황금', base: '#f2c230', light: '#fff0a6', dark: '#a8771a', price: 800 },
];

export const ITEMS: Item[] = [
  ...BODY_COLORS.map((c): Item => ({ id: c.id, slot: 'color', name: c.name, price: c.price, rarity: c.price >= 800 ? 'epic' : c.price >= 200 ? 'rare' : 'common' })),
  // hats
  { id: 'h_none', slot: 'hat', name: '없음', price: 0, rarity: 'common' },
  { id: 'h_cap', slot: 'hat', name: '야구모자', price: 150, rarity: 'common' },
  { id: 'h_beanie', slot: 'hat', name: '비니', price: 150, rarity: 'common' },
  { id: 'h_band', slot: 'hat', name: '헤어밴드', price: 100, rarity: 'common' },
  { id: 'h_party', slot: 'hat', name: '파티 모자', price: 220, rarity: 'rare' },
  { id: 'h_cat', slot: 'hat', name: '고양이 귀', price: 300, rarity: 'rare' },
  { id: 'h_bunny', slot: 'hat', name: '토끼 귀', price: 300, rarity: 'rare' },
  { id: 'h_helmet', slot: 'hat', name: '레이서 헬멧', price: 450, rarity: 'rare' },
  { id: 'h_tophat', slot: 'hat', name: '신사 모자', price: 500, rarity: 'epic' },
  { id: 'h_wizard', slot: 'hat', name: '마법사 모자', price: 650, rarity: 'epic' },
  { id: 'h_horns', slot: 'hat', name: '작은 뿔', price: 650, rarity: 'epic' },
  { id: 'h_halo', slot: 'hat', name: '천사 고리', price: 1200, rarity: 'legend' },
  { id: 'h_crown', slot: 'hat', name: '출석 왕관', price: 0, rarity: 'legend', special: '7일 연속 출석 보상' },
  // face
  { id: 'f_none', slot: 'face', name: '없음', price: 0, rarity: 'common' },
  { id: 'f_blush', slot: 'face', name: '볼터치', price: 80, rarity: 'common' },
  { id: 'f_glasses', slot: 'face', name: '동그란 안경', price: 160, rarity: 'common' },
  { id: 'f_band', slot: 'face', name: '반창고', price: 120, rarity: 'common' },
  { id: 'f_shades', slot: 'face', name: '선글라스', price: 300, rarity: 'rare' },
  { id: 'f_mask', slot: 'face', name: '닌자 두건', price: 380, rarity: 'rare' },
  { id: 'f_mustache', slot: 'face', name: '콧수염', price: 260, rarity: 'rare' },
  { id: 'f_visor', slot: 'face', name: '사이버 바이저', price: 900, rarity: 'epic' },
  { id: 'f_star', slot: 'face', name: '별 스티커', price: 0, rarity: 'rare', special: '일일 미션 3개 첫 올클리어 보상' },
  // trails
  { id: 't_none', slot: 'trail', name: '기본 먼지', price: 0, rarity: 'common' },
  { id: 't_spark', slot: 'trail', name: '반짝이', price: 350, rarity: 'rare' },
  { id: 't_leaf', slot: 'trail', name: '나뭇잎', price: 350, rarity: 'rare' },
  { id: 't_bubble', slot: 'trail', name: '비눗방울', price: 450, rarity: 'rare' },
  { id: 't_flame', slot: 'trail', name: '불꽃', price: 700, rarity: 'epic' },
  { id: 't_rainbow', slot: 'trail', name: '무지개', price: 1500, rarity: 'legend' },
  // room: wallpaper / floor
  { id: 'w_plain', slot: 'wallpaper', name: '기본 벽지', price: 0, rarity: 'common' },
  { id: 'w_stripe', slot: 'wallpaper', name: '줄무늬 벽지', price: 120, rarity: 'common' },
  { id: 'w_brick', slot: 'wallpaper', name: '벽돌 벽', price: 200, rarity: 'common' },
  { id: 'w_wood', slot: 'wallpaper', name: '나무 벽', price: 200, rarity: 'common' },
  { id: 'w_star', slot: 'wallpaper', name: '별빛 벽지', price: 450, rarity: 'rare' },
  { id: 'w_check', slot: 'wallpaper', name: '체크 벽지', price: 300, rarity: 'rare' },
  { id: 'fl_wood', slot: 'floor', name: '원목 바닥', price: 0, rarity: 'common' },
  { id: 'fl_tile', slot: 'floor', name: '타일 바닥', price: 150, rarity: 'common' },
  { id: 'fl_carpet', slot: 'floor', name: '카펫', price: 220, rarity: 'common' },
  { id: 'fl_grass', slot: 'floor', name: '인조 잔디', price: 300, rarity: 'rare' },
  { id: 'fl_neon', slot: 'floor', name: '격자 바닥', price: 500, rarity: 'epic' },
  // furniture (size in 16px cells: [w, h])
  { id: 'r_bed', slot: 'furniture', name: '침대', price: 200, rarity: 'common', size: [3, 2], layer: 'floor' },
  { id: 'r_desk', slot: 'furniture', name: '책상', price: 150, rarity: 'common', size: [2, 2], layer: 'floor' },
  { id: 'r_chair', slot: 'furniture', name: '의자', price: 60, rarity: 'common', size: [1, 2], layer: 'floor' },
  { id: 'r_plant', slot: 'furniture', name: '화분', price: 80, rarity: 'common', size: [1, 2], layer: 'floor' },
  { id: 'r_lamp', slot: 'furniture', name: '스탠드', price: 90, rarity: 'common', size: [1, 2], layer: 'floor' },
  { id: 'r_shelf', slot: 'furniture', name: '책장', price: 220, rarity: 'common', size: [2, 3], layer: 'floor' },
  { id: 'r_sofa', slot: 'furniture', name: '소파', price: 280, rarity: 'rare', size: [3, 2], layer: 'floor' },
  { id: 'r_tv', slot: 'furniture', name: '게임 모니터', price: 350, rarity: 'rare', size: [2, 2], layer: 'floor' },
  { id: 'r_arcade', slot: 'furniture', name: '아케이드 기기', price: 600, rarity: 'epic', size: [2, 3], layer: 'floor' },
  { id: 'r_tank', slot: 'furniture', name: '어항', price: 420, rarity: 'rare', size: [2, 2], layer: 'floor' },
  { id: 'r_rug', slot: 'furniture', name: '러그', price: 120, rarity: 'common', size: [3, 1], layer: 'floor' },
  { id: 'r_window', slot: 'furniture', name: '창문', price: 100, rarity: 'common', size: [2, 2], layer: 'wall' },
  { id: 'r_poster', slot: 'furniture', name: '레이스 포스터', price: 90, rarity: 'common', size: [2, 2], layer: 'wall' },
  { id: 'r_clock', slot: 'furniture', name: '벽시계', price: 110, rarity: 'common', size: [1, 1], layer: 'wall' },
  { id: 'r_shelfw', slot: 'furniture', name: '벽 선반', price: 130, rarity: 'common', size: [2, 1], layer: 'wall' },
  { id: 'r_trophy', slot: 'furniture', name: '우승 트로피', price: 0, rarity: 'epic', special: '레이스 1등 10회 달성', size: [1, 2], layer: 'floor' },
  { id: 'r_cake', slot: 'furniture', name: '출석 케이크', price: 0, rarity: 'rare', special: '3일 연속 출석 보상', size: [1, 1], layer: 'floor' },
];

const itemById = new Map(ITEMS.map((i) => [i.id, i]));
export function getItem(id: string): Item | undefined {
  return itemById.get(id);
}

export const DEFAULT_OWNED = ITEMS.filter((i) => i.price === 0 && !i.special).map((i) => i.id);

export interface Look {
  color: string;
  hat: string;
  face: string;
  trail: string;
}

export function defaultLook(seed = 0): Look {
  const free = BODY_COLORS.filter((c) => c.price === 0);
  return { color: free[Math.abs(seed) % free.length].id, hat: 'h_none', face: 'f_none', trail: 't_none' };
}

export function sanitizeLook(l: Partial<Look> | undefined, owned: Set<string>): Look {
  const d = defaultLook();
  const pick = (v: unknown, slot: Slot, def: string) => {
    if (typeof v !== 'string') return def;
    const it = getItem(v);
    return it && it.slot === slot && owned.has(v) ? v : def;
  };
  return {
    color: pick(l?.color, 'color', d.color),
    hat: pick(l?.hat, 'hat', 'h_none'),
    face: pick(l?.face, 'face', 'f_none'),
    trail: pick(l?.trail, 'trail', 't_none'),
  };
}

export function colorOf(id: string) {
  return BODY_COLORS.find((c) => c.id === id) ?? BODY_COLORS[0];
}

// ---------------------------------------------------------------------------
// My Room

export const ROOM_W = 14; // cells
export const ROOM_H = 8;
export const ROOM_FLOOR_ROW = 6; // floor-layer items sit with bottom at this row (rows 6..7 are floor)

export interface PlacedItem {
  id: string;
  x: number; // cell
  y: number; // cell (top)
  flip?: boolean;
}

export interface RoomLayout {
  wallpaper: string;
  floor: string;
  items: PlacedItem[];
}

export function defaultRoom(): RoomLayout {
  return { wallpaper: 'w_plain', floor: 'fl_wood', items: [] };
}

export function sanitizeRoom(r: Partial<RoomLayout> | undefined, owned: Set<string>, ownedCounts: Map<string, number>): RoomLayout {
  const out = defaultRoom();
  if (!r) return out;
  if (typeof r.wallpaper === 'string' && owned.has(r.wallpaper) && getItem(r.wallpaper)?.slot === 'wallpaper') out.wallpaper = r.wallpaper;
  if (typeof r.floor === 'string' && owned.has(r.floor) && getItem(r.floor)?.slot === 'floor') out.floor = r.floor;
  const used = new Map<string, number>();
  for (const p of Array.isArray(r.items) ? r.items.slice(0, 40) : []) {
    const it = p && getItem(p.id);
    if (!it || it.slot !== 'furniture' || !it.size) continue;
    const n = (used.get(it.id) ?? 0) + 1;
    if (n > (ownedCounts.get(it.id) ?? 0)) continue;
    const [w, h] = it.size;
    const x = Math.max(0, Math.min(ROOM_W - w, Math.round(Number(p.x) || 0)));
    let y = Math.max(0, Math.min(ROOM_H - h, Math.round(Number(p.y) || 0)));
    if (it.layer === 'floor') y = Math.max(0, ROOM_FLOOR_ROW + 1 - h); // floor items stand on the floor line
    else y = Math.max(0, Math.min(ROOM_FLOOR_ROW - h, y));
    used.set(it.id, n);
    out.items.push({ id: it.id, x, y, flip: !!p.flip });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Economy rules

/** Korean calendar day key (UTC+9), e.g. "2026-12-22". */
export function dayKey(ms: number): string {
  const d = new Date(ms + 9 * 3600_000);
  return d.toISOString().slice(0, 10);
}

export function prevDayKey(key: string): string {
  const d = new Date(key + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export const ATTENDANCE_REWARDS = [30, 40, 50, 60, 80, 100, 150];
export const ATTENDANCE_ITEMS: Record<number, string> = { 3: 'r_cake', 7: 'h_crown' };

export function raceReward(rank: number, finished: boolean, humanPlayers: number): number {
  if (humanPlayers < 2) return finished ? 8 : 2;
  if (!finished) return 6;
  return [0, 60, 40, 30][rank] ?? 20;
}

export function xpForLevel(level: number): number {
  return 80 + (level - 1) * 40;
}

export function levelFromXp(xp: number): { level: number; into: number; need: number } {
  let level = 1;
  let rest = xp;
  while (rest >= xpForLevel(level) && level < 99) {
    rest -= xpForLevel(level);
    level++;
  }
  return { level, into: rest, need: xpForLevel(level) };
}

// Daily missions --------------------------------------------------------------

export type MissionStat = 'race_finish' | 'race_play' | 'win' | 'pad' | 'checkpoint' | 'solo_clear' | 'like' | 'map_save' | 'jump';

export interface MissionDef {
  id: string;
  stat: MissionStat;
  goal: number;
  reward: number;
  text: string;
}

export const MISSION_POOL: MissionDef[] = [
  { id: 'm_play3', stat: 'race_play', goal: 3, reward: 60, text: '멀티 레이스 3판 참가' },
  { id: 'm_finish2', stat: 'race_finish', goal: 2, reward: 70, text: '멀티 레이스 2회 완주' },
  { id: 'm_win1', stat: 'win', goal: 1, reward: 100, text: '레이스 1등 1회' },
  { id: 'm_pad15', stat: 'pad', goal: 15, reward: 40, text: '점프 발판 15회 밟기' },
  { id: 'm_cp8', stat: 'checkpoint', goal: 8, reward: 40, text: '체크포인트 8개 통과' },
  { id: 'm_solo2', stat: 'solo_clear', goal: 2, reward: 50, text: '유저맵 2개 혼자 완주' },
  { id: 'm_like1', stat: 'like', goal: 1, reward: 30, text: '마음에 드는 맵에 좋아요' },
  { id: 'm_save1', stat: 'map_save', goal: 1, reward: 40, text: '맵 에디터에서 맵 저장' },
  { id: 'm_jump150', stat: 'jump', goal: 150, reward: 40, text: '점프 150회' },
];

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Three missions for a given day (same for everyone). */
export function missionsForDay(day: string): MissionDef[] {
  const pool = MISSION_POOL.slice();
  const out: MissionDef[] = [];
  let h = hashStr(day);
  while (out.length < 3 && pool.length) {
    const i = h % pool.length;
    out.push(pool.splice(i, 1)[0]);
    h = Math.imul(h ^ (h >>> 13), 2654435761) >>> 0;
  }
  return out;
}

export interface MissionState {
  day: string;
  progress: Record<string, number>; // by stat
  claimed: string[]; // mission ids
}

export function freshMissions(day: string): MissionState {
  return { day, progress: {}, claimed: [] };
}

/** Bonus for clearing all three dailies. */
export const ALL_MISSIONS_BONUS = 80;
