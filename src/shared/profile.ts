// Player profile + economy operations. Pure functions over a plain object so the same rules run
// on the authoritative server and in the offline (GitHub Pages) client.
import {
  type Look, type RoomLayout, type MissionState, type MissionStat,
  defaultLook, defaultRoom, sanitizeLook, sanitizeRoom, getItem, DEFAULT_OWNED,
  dayKey, prevDayKey, ATTENDANCE_REWARDS, ATTENDANCE_ITEMS, missionsForDay, freshMissions,
  ALL_MISSIONS_BONUS, raceReward, levelFromXp,
} from './cosmetics.ts';

export interface Stats {
  races: number;
  wins: number;
  podiums: number;
  finishes: number;
  soloClears: number;
  mapsPublished: number;
  jumps: number;
}

export interface Profile {
  id: string;
  nickname: string;
  look: Look;
  coins: number;
  xp: number;
  owned: Record<string, number>; // item id -> count
  room: RoomLayout;
  roomHearts: number;
  attendance: { last: string | null; streak: number; total: number };
  missions: MissionState;
  stats: Stats;
  createdAt: number;
}

/** What other players may see. */
export interface PublicProfile {
  id: string;
  nickname: string;
  look: Look;
  level: number;
  stats: Stats;
  room: RoomLayout;
  roomHearts: number;
  createdAt: number;
}

export const NICK_MIN = 2;
export const NICK_MAX = 12;

export function sanitizeNickname(n: unknown): string | null {
  if (typeof n !== 'string') return null;
  const s = n.replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim();
  if (s.length < NICK_MIN || s.length > NICK_MAX) return null;
  return s;
}

export function newProfile(id: string, nickname: string, now: number, seed = 0): Profile {
  const owned: Record<string, number> = {};
  for (const id2 of DEFAULT_OWNED) owned[id2] = 1;
  return {
    id, nickname, look: defaultLook(seed), coins: 100, xp: 0, owned,
    room: defaultRoom(), roomHearts: 0,
    attendance: { last: null, streak: 0, total: 0 },
    missions: freshMissions(dayKey(now)),
    stats: { races: 0, wins: 0, podiums: 0, finishes: 0, soloClears: 0, mapsPublished: 0, jumps: 0 },
    createdAt: now,
  };
}

/** Fill in fields missing from older saves. */
export function normalizeProfile(p: Profile, now: number): Profile {
  const base = newProfile(p.id, p.nickname, now);
  const out: Profile = { ...base, ...p, stats: { ...base.stats, ...(p.stats ?? {}) }, attendance: { ...base.attendance, ...(p.attendance ?? {}) } };
  out.owned = { ...base.owned, ...(p.owned ?? {}) };
  if (!out.missions || out.missions.day !== dayKey(now)) out.missions = freshMissions(dayKey(now));
  const ownedSet = new Set(Object.keys(out.owned).filter((k) => out.owned[k] > 0));
  out.look = sanitizeLook(out.look, ownedSet);
  out.room = sanitizeRoom(out.room, ownedSet, new Map(Object.entries(out.owned)));
  return out;
}

export function toPublic(p: Profile): PublicProfile {
  return {
    id: p.id, nickname: p.nickname, look: p.look, level: levelFromXp(p.xp).level,
    stats: p.stats, room: p.room, roomHearts: p.roomHearts, createdAt: p.createdAt,
  };
}

export type OpResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };

function grantItem(p: Profile, id: string) {
  p.owned[id] = (p.owned[id] ?? 0) + 1;
}

// ---------------------------------------------------------------------------
// Attendance

export interface CheckInStatus {
  today: string;
  checkedToday: boolean;
  streak: number; // streak that will be shown (current if checked, else what it would continue from)
  nextDay: number; // 1..7 position in the reward cycle for the next check-in
  total: number;
}

export function attendanceStatus(p: Profile, now: number): CheckInStatus {
  const today = dayKey(now);
  const a = p.attendance;
  const checkedToday = a.last === today;
  const alive = a.last === today || a.last === prevDayKey(today);
  const streak = alive ? a.streak : 0;
  const nextDay = checkedToday ? ((streak) % 7) + 1 : ((streak) % 7) + 1;
  return { today, checkedToday, streak, nextDay, total: a.total };
}

export function checkIn(p: Profile, now: number): OpResult<{ reward: number; item?: string; streak: number }> {
  const today = dayKey(now);
  const a = p.attendance;
  if (a.last === today) return { ok: false, error: '오늘은 이미 출석했어요.' };
  const streak = a.last === prevDayKey(today) ? a.streak + 1 : 1;
  const cycleDay = ((streak - 1) % 7) + 1;
  const reward = ATTENDANCE_REWARDS[cycleDay - 1];
  p.attendance = { last: today, streak, total: a.total + 1 };
  p.coins += reward;
  p.xp += 10;
  let item: string | undefined;
  const special = ATTENDANCE_ITEMS[cycleDay];
  if (special && !(p.owned[special] > 0)) {
    grantItem(p, special);
    item = special;
  }
  return { ok: true, reward, item, streak };
}

// ---------------------------------------------------------------------------
// Missions

function ensureMissionDay(p: Profile, now: number) {
  const today = dayKey(now);
  if (!p.missions || p.missions.day !== today) p.missions = freshMissions(today);
}

export function addStat(p: Profile, stat: MissionStat, n: number, now: number): void {
  if (!(n > 0)) return;
  ensureMissionDay(p, now);
  p.missions.progress[stat] = Math.min(9999, (p.missions.progress[stat] ?? 0) + Math.floor(n));
}

export interface MissionView {
  id: string;
  text: string;
  goal: number;
  progress: number;
  reward: number;
  claimed: boolean;
}

export function missionView(p: Profile, now: number): { day: string; list: MissionView[]; bonusClaimed: boolean; bonus: number } {
  ensureMissionDay(p, now);
  const list = missionsForDay(p.missions.day).map((m) => ({
    id: m.id, text: m.text, goal: m.goal, reward: m.reward,
    progress: Math.min(m.goal, p.missions.progress[m.stat] ?? 0),
    claimed: p.missions.claimed.includes(m.id),
  }));
  return { day: p.missions.day, list, bonusClaimed: p.missions.claimed.includes('all'), bonus: ALL_MISSIONS_BONUS };
}

export function claimMission(p: Profile, id: string, now: number): OpResult<{ reward: number }> {
  ensureMissionDay(p, now);
  const view = missionView(p, now);
  if (id === 'all') {
    if (view.bonusClaimed) return { ok: false, error: '이미 받은 보상이에요.' };
    if (!view.list.every((m) => m.claimed)) return { ok: false, error: '오늘의 미션을 모두 완료해야 해요.' };
    p.missions.claimed.push('all');
    p.coins += ALL_MISSIONS_BONUS;
    p.xp += 30;
    // first ever full clear of the daily missions unlocks a special face sticker
    if (!(p.owned['f_star'] > 0)) grantItem(p, 'f_star');
    return { ok: true, reward: ALL_MISSIONS_BONUS };
  }
  const m = view.list.find((x) => x.id === id);
  if (!m) return { ok: false, error: '오늘의 미션이 아니에요.' };
  if (m.claimed) return { ok: false, error: '이미 받은 보상이에요.' };
  if (m.progress < m.goal) return { ok: false, error: '아직 미션을 완료하지 않았어요.' };
  p.missions.claimed.push(id);
  p.coins += m.reward;
  p.xp += 15;
  return { ok: true, reward: m.reward };
}

// ---------------------------------------------------------------------------
// Shop / equipment / room

export function buy(p: Profile, itemId: string): OpResult<{ coins: number }> {
  const it = getItem(itemId);
  if (!it) return { ok: false, error: '없는 아이템이에요.' };
  if (it.special) return { ok: false, error: '상점에서 팔지 않는 특별 아이템이에요.' };
  if (it.price <= 0) return { ok: false, error: '기본 아이템이에요.' };
  const stackable = it.slot === 'furniture';
  if (!stackable && p.owned[itemId] > 0) return { ok: false, error: '이미 가지고 있어요.' };
  if (stackable && (p.owned[itemId] ?? 0) >= 5) return { ok: false, error: '같은 가구는 5개까지 가질 수 있어요.' };
  if (p.coins < it.price) return { ok: false, error: '코인이 부족해요.' };
  p.coins -= it.price;
  grantItem(p, itemId);
  return { ok: true, coins: p.coins };
}

function ownedSet(p: Profile) {
  return new Set(Object.keys(p.owned).filter((k) => p.owned[k] > 0));
}

export function equip(p: Profile, look: Partial<Look>): Look {
  p.look = sanitizeLook({ ...p.look, ...look }, ownedSet(p));
  return p.look;
}

export function saveRoom(p: Profile, room: Partial<RoomLayout>): RoomLayout {
  p.room = sanitizeRoom(room, ownedSet(p), new Map(Object.entries(p.owned)));
  return p.room;
}

// ---------------------------------------------------------------------------
// Race / play rewards

export interface RaceReward {
  coins: number;
  xp: number;
  levelUp: boolean;
  item?: string;
}

export function applyRaceResult(p: Profile, rank: number, finished: boolean, humans: number, now: number): RaceReward {
  const before = levelFromXp(p.xp).level;
  const coins = raceReward(rank, finished, humans);
  const xp = humans >= 2 ? (finished ? 40 - Math.min(rank, 8) * 2 : 12) : finished ? 10 : 3;
  p.coins += coins;
  p.xp += xp;
  p.stats.races++;
  if (finished) p.stats.finishes++;
  if (finished && rank === 1 && humans >= 2) p.stats.wins++;
  if (finished && rank <= 3 && humans >= 2) p.stats.podiums++;
  if (humans >= 2) {
    addStat(p, 'race_play', 1, now);
    if (finished) addStat(p, 'race_finish', 1, now);
    if (finished && rank === 1) addStat(p, 'win', 1, now);
  }
  let item: string | undefined;
  if (p.stats.wins >= 10 && !(p.owned['r_trophy'] > 0)) {
    grantItem(p, 'r_trophy');
    item = 'r_trophy';
  }
  return { coins, xp, levelUp: levelFromXp(p.xp).level > before, item };
}

/** Gameplay counters reported at the end of a race or solo run (clamped). */
export function applyPlayCounters(p: Profile, c: { jumps?: number; pads?: number; checkpoints?: number }, now: number) {
  const j = Math.max(0, Math.min(2000, Math.floor(c.jumps ?? 0)));
  const pads = Math.max(0, Math.min(300, Math.floor(c.pads ?? 0)));
  const cps = Math.max(0, Math.min(200, Math.floor(c.checkpoints ?? 0)));
  p.stats.jumps += j;
  addStat(p, 'jump', j, now);
  addStat(p, 'pad', pads, now);
  addStat(p, 'checkpoint', cps, now);
}

export function applySoloClear(p: Profile, firstClearToday: boolean, now: number): RaceReward {
  const before = levelFromXp(p.xp).level;
  const coins = firstClearToday ? 15 : 3;
  p.coins += coins;
  p.xp += firstClearToday ? 20 : 4;
  p.stats.soloClears++;
  addStat(p, 'solo_clear', 1, now);
  return { coins, xp: firstClearToday ? 20 : 4, levelUp: levelFromXp(p.xp).level > before };
}

// ---------------------------------------------------------------------------

export interface MePayload {
  profile: Profile;
  level: { level: number; into: number; need: number };
  attendance: CheckInStatus;
  missions: ReturnType<typeof missionView>;
}

export function buildMe(p: Profile, now: number): MePayload {
  return { profile: p, level: levelFromXp(p.xp), attendance: attendanceStatus(p, now), missions: missionView(p, now) };
}
